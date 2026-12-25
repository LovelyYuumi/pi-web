import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import { validPredecessors } from "../../extensions/multi-agent.mjs";
import { LSP_BRIDGE_TITLE } from "../../extensions/lsp-tool.mjs";
import { CODEBASE_INTEL_BRIDGE_TITLE } from "../../extensions/codebase-intel.mjs";
import { TASK_BOARD_BRIDGE_TITLE } from "../../extensions/task-board.mjs";
import type { LspBridgeRequest, LspManager } from "./lsp-manager.js";
import { readCodebaseIntelSettings, type RepoMapIndexManager } from "./repo-map-index.js";
import type { TaskBoardStore } from "./task-board-store.js";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listAgentRoles } from "../pi/agents-store.js";
import { recordEphemeralAssistantMessage } from "../pi/ephemeral-usage.js";
import { PiRpcProcess, type PiRpcProcessOptions } from "../pi/rpc-process.js";
import { isToolListStrictlyReadOnly, supportsPiToolGuard } from "../shared/provider-capabilities.js";
import { isSensitiveAttachmentPath } from "../shared/secret-file-guard.js";
import type {
  AgentRoleEntry,
  SubagentRunDetail,
  SubagentRunSummary,
  ThinkingLevel,
  TurnToolCall
} from "../shared/types.js";

const permissionGuardExtension = fileURLToPath(new URL("../../extensions/permission-guard.mjs", import.meta.url));
const lspToolExtension = fileURLToPath(new URL("../../extensions/lsp-tool.mjs", import.meta.url));
const codebaseIntelExtension = fileURLToPath(new URL("../../extensions/codebase-intel.mjs", import.meta.url));
const taskBoardExtension = fileURLToPath(new URL("../../extensions/task-board.mjs", import.meta.url));

export const MAX_CONCURRENT_SUBAGENTS = 4;
export const MAX_BATCH_TASKS = 8;
const MAX_STORED_RUNS_PER_SESSION = 40;
/** Idle/stall timeout: triggers only when no RPC events arrive for this long. */
export const DEFAULT_SUBAGENT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** Generous wall-clock safety cap so active multi-file tasks don't die prematurely at 10m. */
export const DEFAULT_SUBAGENT_HARD_TIMEOUT_MS = 25 * 60 * 1000;
/** Send a graceful RPC steer wrap-up reminder this far before the hard wall-clock cap. */
export const DEFAULT_SUBAGENT_WRAP_UP_LEAD_MS = 75 * 1000;
export const MIN_SUBAGENT_TIMEOUT_MINUTES = 2;
export const MAX_SUBAGENT_TIMEOUT_MINUTES = 60;
const PROGRESS_THROTTLE_MS = 100;
const MAX_OUTPUT_CHARS = 128 * 1024;
const MAX_THINKING_CHARS = 64 * 1024;

export interface SubagentDispatchTask {
  role: string;
  task: string;
  model?: string;
  thinking?: ThinkingLevel;
  timeoutMinutes?: number;
  dependsOn?: number[];
  workspace?: "inherit" | "worktree";
  keepSession?: boolean;
}

export interface SubagentWorktreeProvision {
  worktreeId: string;
  worktreePath: string;
  branch: string;
}

export interface SubagentDispatchOptions {
  sessionKey: string;
  turnId?: string;
  cwd: string;
  agentDir?: string;
  piBin: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  extraSystemPrompt?: string;
  parentModel?: { provider: string; id: string };
  execution?: import("./execution-policy.js").ExecutionPolicy;
  parentAllocation?: import("./execution-policy.js").Allocation;
  lock?: string;
  readOnlyOnly?: boolean;
  lspManager?: LspManager;
  repoMapIndex?: RepoMapIndexManager;
  taskBoards?: TaskBoardStore;
  onTaskBoardMutated?: (boardId: string) => void;
  projectTrusted?: boolean;
  authorizedRoots?: readonly string[];
  subagentSessionsDir?: string;
  createSubagentWorktree?: (opts: { role: string; taskLabel: string }) => Promise<SubagentWorktreeProvision>;
  tasks: SubagentDispatchTask[];
  onUpdate?: (summary: SubagentRunSummary) => void;
}

interface InternalRunRecord {
  sessionKey: string;
  detail: SubagentRunDetail;
  depth?: number;
  rpc?: PiRpcProcess;
  sessionFile?: string;
  effectiveCwd?: string;
  roleSpec?: AgentRoleEntry;
  dispatchEnv?: {
    agentDir?: string;
    piBin: string;
    offline?: boolean;
    approveMode?: "approve" | "no-approve";
    extraSystemPrompt?: string;
    readOnlyOnly?: boolean;
    lspManager?: LspManager;
    repoMapIndex?: RepoMapIndexManager;
    taskBoards?: TaskBoardStore;
    onTaskBoardMutated?: (boardId: string) => void;
    projectTrusted?: boolean;
    authorizedRoots?: readonly string[];
  };
  lastEmittedAt: number;
  idleTimer?: NodeJS.Timeout;
  wrapUpTimer?: NodeJS.Timeout;
  hardTimer?: NodeJS.Timeout;
  resolveDone?: () => void;
  cancelQueued?: () => void;
  onUpdate?: SubagentDispatchOptions["onUpdate"];
  stopping?: Promise<void>;
}

type FinishedRunStatus = Exclude<SubagentRunDetail["status"], "queued" | "running">;

function isActiveRun(record: InternalRunRecord): boolean {
  return record.detail.status === "queued" || record.detail.status === "running";
}

function stripMarkdownFences(raw: string): string {
  // CommonMark fenced-code state machine: tracks opening fence char (` or ~) and length (>= 3),
  // closes only on matching char with length >= openLen, and drops any unclosed trailing fence.
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    if (fenceChar === null) {
      const open = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open) {
        const marker = open[1]!;
        const char = marker[0] as "`" | "~";
        const info = open[2] ?? "";
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (char === "`" && info.includes("`")) {
          out.push(line);
          continue;
        }
        fenceChar = char;
        fenceLen = marker.length;
        out.push("");
        continue;
      }
      out.push(line);
    } else {
      const close = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1]![0] === fenceChar && close[1]!.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
        out.push("");
      }
    }
  }
  return out.join("\n");
}

function cleanPreviewText(raw: string): string {
  return stripMarkdownFences(raw)
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*•]\s+|\d+\.\s+)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

const OPENING_FILLER_RE =
  /^(?:[^\s，,：:]{1,16}\s*老弟[，,：:\s]*)?(?:我(?:会|将|来)?先|好的|收到|明白|了解|让我先|先(?:检查|查看|定位|复现|阅读)|I(?:'ll| will) first|Let me first|Sure[,!.]?\s*(?:I(?:'ll| will))?)/i;

/**
 * Extracts a concise, high-signal preview from subagent output:
 * skips opening pleasantries ("I'll inspect...") once substantive conclusions exist,
 * preferring the concluding paragraph instead of the initial preamble.
 */
export function summarizeSubagentOutput(raw: string, status: SubagentRunDetail["status"], maxLen = 220): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Strip complete and unclosed fenced code blocks BEFORE paragraph splitting so code fences
  // are never mistaken for the concluding prose paragraph.
  const withoutFences = stripMarkdownFences(trimmed).trim();
  const paragraphs = withoutFences
    .split(/\n\s*\n+/)
    .map((p) => cleanPreviewText(p))
    .filter((p) => p.length > 0);
  if (paragraphs.length === 0) {
    const flat = cleanPreviewText(trimmed);
    if (!flat) return "";
    return flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat;
  }

  let chosen = paragraphs[paragraphs.length - 1]!;
  if (status === "completed" || paragraphs.length > 1) {
    const substantive = paragraphs.filter((p) => !OPENING_FILLER_RE.test(p));
    if (substantive.length > 0) {
      // Prefer the last substantive paragraph unless it is a tiny sign-off, in which case join the last two.
      const last = substantive[substantive.length - 1]!;
      if (last.length < 36 && substantive.length >= 2) {
        chosen = `${substantive[substantive.length - 2]!} ${last}`;
      } else {
        chosen = last;
      }
    }
  }
  return chosen.length > maxLen ? `${chosen.slice(0, maxLen - 1)}…` : chosen;
}

const FILE_TARGET_TOOLS = new Set(["read", "edit", "write", "grep", "find", "ls"]);

/**
 * Validates and shortens a tool target hint for BOTH live subagent events and historical JSONL
 * restoration. Enforces the same file-tool allowlist, relative-path boundary, and shared
 * `secret-file-guard` sensitive-file check everywhere so secrets (e.g. `.pi/mcp-auth.json`)
 * and non-file tool args (e.g. `bash`) can never leak into chat summaries or history.
 */
export function sanitizeSubagentToolTarget(toolName: string, rawTarget: unknown, cwd?: string): string | undefined {
  if (!FILE_TARGET_TOOLS.has(toolName.trim().toLowerCase())) return undefined;
  if (typeof rawTarget !== "string") return undefined;
  const clean = rawTarget.trim();
  if (!clean || /[\r\n\x00]/.test(clean)) return undefined;

  let rel = clean;
  if (cwd) {
    const root = resolve(cwd);
    const resolved = resolve(root, clean);
    rel = relative(root, resolved);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  } else {
    if (isAbsolute(clean) || clean.startsWith("~/") || /(?:^|[\\/])\.\.(?:$|[\\/])/.test(clean)) {
      return undefined;
    }
  }
  if (isSensitiveAttachmentPath(rel)) return undefined;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return undefined;
  const base = parts[parts.length - 1]!;
  if (isSensitiveAttachmentPath(base)) return undefined;
  const short = parts.length >= 2 ? `${parts[parts.length - 2]}/${base}` : base;
  return short.length > 64 ? `${short.slice(0, 63)}…` : short;
}

/**
 * Extracts ONLY an allowlisted, sanitized project-relative path hint for file tools.
 * Never exposes shell commands, scripts, regex patterns, queries, outside-workspace paths,
 * or sensitive credential filenames to chat summaries, session history, or parent models.
 */
export function extractSafeSubagentToolTarget(toolName: string, args: unknown, cwd: string): string | undefined {
  if (!FILE_TARGET_TOOLS.has(toolName.trim().toLowerCase())) return undefined;
  if (!args || typeof args !== "object") return undefined;
  const rec = args as Record<string, unknown>;
  const raw =
    typeof rec.path === "string"
      ? rec.path
      : typeof rec.filePath === "string"
        ? rec.filePath
        : undefined;
  return sanitizeSubagentToolTarget(toolName, raw, cwd);
}

/**
 * Maps raw upstream provider/runtime failure text into concise, safe status text so
 * raw HTTP response bodies, headers, account/org IDs, or upstream diagnostics never enter
 * parent model context, chat summaries, or persisted session history.
 */
export function sanitizeSubagentProviderError(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "子 Agent 模型请求失败";
  if (/429|rate.?limit|quota|allowance|too many requests|resource_exhausted/i.test(text)) {
    return "子 Agent 触发模型限流或额度上限";
  }
  if (/401|403|unauth|invalid.?api.?key|forbidden|permission denied/i.test(text)) {
    return "子 Agent 模型鉴权失败或无权限";
  }
  if (/context.?length|maximum context|too many tokens|prompt is too long|token limit/i.test(text)) {
    return "子 Agent 上下文长度超出模型上限";
  }
  if (/500|502|503|504|overloaded|service unavailable|bad gateway|internal server error/i.test(text)) {
    return "子 Agent 上游模型服务暂时不可用";
  }
  if (/econnrefused|econnreset|etimedout|enotfound|fetch failed|network|socket hang up|timeout/i.test(text)) {
    return "子 Agent 网络连接失败或请求超时";
  }
  if (/abort|cancel/i.test(text)) {
    return "子 Agent 请求已中断";
  }
  return "子 Agent 模型请求失败";
}

/**
 * Sanitizes persisted `errorMessage` values when rehydrating historical session JSONL files so
 * older sessions that recorded raw upstream HTTP/provider diagnostics never expose them to the UI,
 * while preserving safe localized Pi Studio status strings.
 */
const SAFE_SUBAGENT_LOCAL_ERROR_RE =
  /^(?:子 Agent (?:长时间无响应|达到总时长上限|执行超时|已中断|已取消|意外退出|模型请求失败|触发模型限流或额度上限|模型鉴权失败或无权限|上下文长度超出模型上限|上游模型服务暂时不可用|网络连接失败或请求超时|请求已中断|请求失败)|未知 Agent 角色「|只读模式下禁止派发)/;

export function sanitizeRestoredSubagentError(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  if (text === "前置任务未完成，已跳过此任务。" || text === "子任务输出未完成，请核对后重试。") return text;
  if (SAFE_SUBAGENT_LOCAL_ERROR_RE.test(text) && text.length <= 160 && !/[\r\n]/.test(text)) {
    return text;
  }
  return sanitizeSubagentProviderError(text);
}

function clampTimeoutMinutes(raw?: number): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.max(MIN_SUBAGENT_TIMEOUT_MINUTES, Math.min(MAX_SUBAGENT_TIMEOUT_MINUTES, Math.round(raw)));
}

function formatMinutesLabel(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  return `${mins} 分钟`;
}

function clipTail(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}\n\n...(truncated)`;
}

function extractTextFromBlocks(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out: string[] = [];
  for (const item of content) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") {
        out.push(rec.text);
      }
    }
  }
  return out.join("\n");
}

function toSummary(detail: SubagentRunDetail): SubagentRunSummary {
  return {
    runId: detail.runId,
    batchId: detail.batchId,
    ...(detail.turnId ? { turnId: detail.turnId } : {}),
    role: detail.role,
    ...(detail.roleDescription ? { roleDescription: detail.roleDescription } : {}),
    task: detail.task,
    ...(detail.skipped ? {skipped:true} : {}),
    ...(detail.taskNumber ? {taskNumber:detail.taskNumber, dependsOn:detail.dependsOn} : {}),
    ...(detail.model ? { model: detail.model } : {}),
    ...(detail.thinking ? { thinking: detail.thinking } : {}),
    tools: [...detail.tools],
    status: detail.status,
    startedAt: detail.startedAt,
    ...(detail.endedAt !== undefined ? { endedAt: detail.endedAt } : {}),
    ...(detail.currentTool ? { currentTool: detail.currentTool } : {}),
    ...(detail.lastTool ? { lastTool: detail.lastTool } : {}),
    ...(detail.sharedWriteTarget ? { sharedWriteTarget: detail.sharedWriteTarget } : {}),
    ...(detail.lastToolTarget ? { lastToolTarget: detail.lastToolTarget } : {}),
    ...(detail.wrappingUp ? { wrappingUp: true } : {}),
    ...(detail.timeoutMinutes !== undefined ? { timeoutMinutes: detail.timeoutMinutes } : {}),
    ...(detail.workspaceMode ? { workspaceMode: detail.workspaceMode } : {}),
    ...(detail.worktreeId ? { worktreeId: detail.worktreeId } : {}),
    ...(detail.worktreeBranch ? { worktreeBranch: detail.worktreeBranch } : {}),
    ...(detail.worktreePath ? { worktreePath: detail.worktreePath } : {}),
    ...(detail.resumable ? { resumable: true } : {}),
    ...(detail.turnCount !== undefined ? { turnCount: detail.turnCount } : {}),
    toolCount: detail.toolCount,
    ...(detail.outputPreview ? { outputPreview: detail.outputPreview } : {}),
    ...(detail.errorMessage ? { errorMessage: detail.errorMessage } : {})
  };
}

function resolveRole(roleName: string, activeRoles: AgentRoleEntry[]): AgentRoleEntry | undefined {
  const clean = roleName.trim().toLowerCase();
  return activeRoles.find((r) => r.name.toLowerCase() === clean);
}

function buildSubagentSystemPrompt(role: AgentRoleEntry, extraSystemPrompt?: string): string {
  const parts: string[] = [
    `[Pi Studio · Subagent Role: ${role.name}]`,
    `Role description: ${role.description}`,
    role.body.trim(),
    "",
    "Subagent discipline:",
    "- Focus strictly on the assigned subtask and return a concise, verified answer.",
    "- Lead or end with a crisp conclusion paragraph summarizing verified changes/findings; avoid lengthy opening filler.",
    "- Cite exact file paths, symbol names, and observed command/test results.",
    "- When working alongside peer coder subagents in the same repository, stay strictly inside your assigned files and run targeted checks (specific unit tests / typecheck) instead of heavy full-repo production builds that contend on shared build outputs.",
    "- If you receive a time-limit wrap-up notice, stop starting new work immediately and return a clean summary of completed edits, verified checks, and remaining items.",
    "- Never ask interactive questions (`ask_question`) or invoke subagents (`run_subagent`/`run_subagents`)."
  ];
  if (extraSystemPrompt?.trim()) {
    parts.push("", extraSystemPrompt.trim());
  }
  return parts.join("\n");
}

export interface SubagentManagerOptions {
  rpcFactory?: (opts: PiRpcProcessOptions) => PiRpcProcess;
  idleTimeoutMs?: number;
  hardTimeoutMs?: number;
  wrapUpLeadMs?: number;
}

interface SessionQueue {
  active: number;
  pending: Map<InternalRunRecord, () => void>;
}

export class SubagentManager {
  private readonly queues = new Map<string, SessionQueue>();
  private readonly runsBySession = new Map<string, Map<string, InternalRunRecord>>();
  private readonly writers = new Map<string, {turnId: string; paths: Map<string, string>}>();
  private readonly rpcFactory: (opts: PiRpcProcessOptions) => PiRpcProcess;
  private readonly idleTimeoutMs: number;
  private readonly hardTimeoutMs: number;
  private readonly wrapUpLeadMs: number;

  constructor(options?: SubagentManagerOptions) {
    this.rpcFactory = options?.rpcFactory ?? ((opts) => new PiRpcProcess(opts));
    this.idleTimeoutMs = Math.max(10, options?.idleTimeoutMs ?? DEFAULT_SUBAGENT_IDLE_TIMEOUT_MS);
    this.hardTimeoutMs = Math.max(20, options?.hardTimeoutMs ?? DEFAULT_SUBAGENT_HARD_TIMEOUT_MS);
    this.wrapUpLeadMs = Math.max(0, options?.wrapUpLeadMs ?? DEFAULT_SUBAGENT_WRAP_UP_LEAD_MS);
  }

  private storeRun(sessionKey: string, record: InternalRunRecord): void {
    let map = this.runsBySession.get(sessionKey);
    if (!map) {
      map = new Map();
      this.runsBySession.set(sessionKey, map);
    }
    map.set(record.detail.runId, record);
    this.pruneFinished(sessionKey);
  }

  private pruneFinished(sessionKey: string) {
    const runs = this.runsBySession.get(sessionKey);
    if (!runs || runs.size <= MAX_STORED_RUNS_PER_SESSION) return;
    // Pending records must remain addressable for cancellation, even in a burst.
    for (const [id, run] of runs) {
      if (runs.size <= MAX_STORED_RUNS_PER_SESSION) break;
      if (!isActiveRun(run) && !run.stopping) runs.delete(id);
    }
  }

  private turnWriters(sessionKey: string, turnId?: string) {
    // Without an identified parent, only compare writes within this dispatch.
    if (!turnId) return new Map<string, string>();
    const current = this.writers.get(sessionKey);
    if (current?.turnId === turnId) return current.paths;
    const paths = new Map<string, string>();
    this.writers.set(sessionKey, { turnId, paths });
    return paths;
  }

  endTurn(sessionKey: string, turnId: string) {
    if (this.writers.get(sessionKey)?.turnId === turnId) this.writers.delete(sessionKey);
  }

  getRunDetail(sessionKey: string, runId: string): SubagentRunDetail | null {
    const rec = this.runsBySession.get(sessionKey)?.get(runId);
    if (!rec) return null;
    return {
      ...rec.detail,
      tools: [...rec.detail.tools],
      toolCalls: rec.detail.toolCalls.map((t) => ({ ...t }))
    };
  }

  listSessionRuns(sessionKey: string): SubagentRunSummary[] {
    const map = this.runsBySession.get(sessionKey);
    if (!map) return [];
    return Array.from(map.values()).map((r) => toSummary(r.detail));
  }

  private finishRun(rec: InternalRunRecord, status: FinishedRunStatus, errorMessage?: string, abort = false): Promise<void> {
    if (rec.stopping) return rec.stopping;
    if (!isActiveRun(rec)) return Promise.resolve();
    rec.cancelQueued?.();
    rec.cancelQueued = undefined;
    rec.detail.status = status;
    rec.detail.endedAt = Date.now();
    rec.detail.currentTool = undefined;
    rec.detail.wrappingUp = undefined;
    if (errorMessage) rec.detail.errorMessage = errorMessage;
    rec.detail.outputPreview = summarizeSubagentOutput(rec.detail.outputText, status);
    clearTimeout(rec.idleTimer);
    clearTimeout(rec.wrapUpTimer);
    clearTimeout(rec.hardTimer);
    rec.idleTimer = undefined;
    rec.wrapUpTimer = undefined;
    rec.hardTimer = undefined;

    rec.stopping = Promise.resolve().then(async () => {
      const rpc = rec.rpc;
      if (abort && rpc?.isAlive) await rpc.sendCommand({ type: "abort" }, 2000).catch(() => {});
      await rpc?.shutdown(1000);
    }).finally(() => {
      rec.stopping = undefined;
      rec.rpc = undefined;
      this.pruneFinished(rec.sessionKey);
      rec.resolveDone?.();
      rec.resolveDone = undefined;
      const onUpdate = rec.onUpdate;
      rec.onUpdate = undefined;
      onUpdate?.(toSummary(rec.detail));
    });
    return rec.stopping;
  }

  async cancelRun(sessionKey: string, runId: string): Promise<boolean> {
    const rec = this.runsBySession.get(sessionKey)?.get(runId);
    if (!rec || (!isActiveRun(rec) && !rec.stopping)) return false;
    await this.finishRun(rec, "cancelled", "已取消该子 Agent 执行", true);
    return true;
  }

  async cancelSessionRuns(sessionKey: string): Promise<void> {
    this.writers.delete(sessionKey);
    const map = this.runsBySession.get(sessionKey);
    if (!map) return;
    const active = Array.from(map.values()).filter((r) => isActiveRun(r) || r.stopping);
    await Promise.allSettled(active.map((r) => this.cancelRun(sessionKey, r.detail.runId)));
  }

  async shutdownAll(): Promise<void> {
    const keys = Array.from(this.runsBySession.keys());
    await Promise.allSettled(keys.map((k) => this.cancelSessionRuns(k)));
    this.runsBySession.clear();
    this.writers.clear();
  }

  private releaseSlot(session: string, slots: SessionQueue) {
    slots.active--;
    // Preserve the first waiting batch's place. Within that batch, choose
    // the longest ready chain; insertion order breaks ties.
    let next: InternalRunRecord | undefined;
    for (const candidate of slots.pending.keys()) {
      if (!next || (candidate.detail.batchId === next.detail.batchId &&
          (candidate.depth ?? 0) > (next.depth ?? 0))) next = candidate;
    }
    if (next) {
      const start = slots.pending.get(next)!;
      slots.pending.delete(next);
      start();
    } else if (!slots.active) {
      this.queues.delete(session);
    }
  }

  // Pi can dispatch multiple tool calls concurrently. Hold each session slot
  // through child shutdown, including cancellation, without blocking other chats.
  private schedule(session: string, record: InternalRunRecord, limit: number, run: () => Promise<void>) {
    let queue = this.queues.get(session);
    if (!queue) {
      queue = {active:0, pending:new Map()};
      this.queues.set(session,queue);
    }
    const slots = queue;
    return new Promise<void>((resolve, reject) => {
      const start = () => {
        record.cancelQueued = undefined;
        if (record.detail.status !== "queued") return resolve();
        slots.active++;
        void run().catch(async () => {
          await this.finishRun(record, "error", "无法启动子 Agent", true);
        }).finally(() => {
          // Resolve the parent first so newly unblocked dependents join the
          // ready queue before a waiting task consumes this slot.
          if (slots.pending.size) setImmediate(() => this.releaseSlot(session,slots));
          else this.releaseSlot(session,slots);
        }).then(resolve, reject);
      };
      if (slots.active < limit) return start();
      slots.pending.set(record,start);
      record.cancelQueued = () => {
        slots.pending.delete(record);
        resolve();
      };
    });
  }

  async dispatchBatch(opts: SubagentDispatchOptions): Promise<{
    batchId: string;
    runs: Array<{ summary: SubagentRunSummary; outputText: string }>;
  }> {
    const rolesPayload = listAgentRoles(opts.agentDir, opts.cwd, opts.approveMode);
    const activeRoles = rolesPayload.activeRoles;
    const batchId = crypto.randomUUID().slice(0, 10);
    const linked = opts.tasks.some(task => task.dependsOn !== undefined);
    if (linked && (opts.tasks.length > MAX_BATCH_TASKS ||
        opts.tasks.some((task,i) => task.dependsOn !== undefined && !validPredecessors(task.dependsOn,i)))) {
      throw new Error("子任务依赖无效。");
    }
    const tasks = opts.tasks.slice(0, MAX_BATCH_TASKS);

    // Compare complete paths in memory. The UI and history receive only the existing sanitized hint.
    const firstWriter = this.turnWriters(opts.sessionKey, opts.turnId);
    const records: InternalRunRecord[] = tasks.map((taskSpec, index) => {
      const matchedRole = resolveRole(taskSpec.role, activeRoles);
      const runId = crypto.randomUUID().slice(0, 12);
      const effectiveModel = opts.lock ||
        taskSpec.model?.trim() ||
        matchedRole?.model?.trim() ||
        (opts.parentModel ? `${opts.parentModel.provider}/${opts.parentModel.id}` : undefined);
      const effectiveThinking = taskSpec.thinking || matchedRole?.thinking;
      const tools = matchedRole ? [...matchedRole.tools] : ["read", "grep", "find", "ls"];
      const resolvedProvider =
        effectiveModel && effectiveModel.includes("/")
          ? effectiveModel.slice(0, effectiveModel.indexOf("/")).trim()
          : opts.parentModel?.provider;

      let rejectionReason: string | undefined;
      if (!matchedRole) {
        rejectionReason = `未知 Agent 角色「${taskSpec.role}」。可用角色：${activeRoles.map((r) => r.name).join(", ")}`;
      } else if (opts.readOnlyOnly) {
        if (!isToolListStrictlyReadOnly(matchedRole.tools)) {
          rejectionReason = `只读模式下禁止派发包含非只读或未验证工具的角色「${matchedRole.name}」（工具：${matchedRole.tools.join(", ") || "无"}）`;
        } else if (!supportsPiToolGuard(resolvedProvider)) {
          rejectionReason = `只读模式下禁止派发不支持 Pi 工具守卫的模型供应商「${resolvedProvider}」`;
        }
      }

      const detail: SubagentRunDetail = {
        runId,
        batchId,
        ...(opts.turnId ? { turnId: opts.turnId } : {}),
        role: matchedRole?.name ?? taskSpec.role.trim(),
        roleDescription: matchedRole?.description,
        task: taskSpec.task,
        ...(linked ? {taskNumber:index+1, dependsOn:taskSpec.dependsOn?.slice()} : {}),
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveThinking ? { thinking: effectiveThinking } : {}),
        ...(clampTimeoutMinutes(taskSpec.timeoutMinutes) !== undefined
          ? { timeoutMinutes: clampTimeoutMinutes(taskSpec.timeoutMinutes) }
          : {}),
        workspaceMode: taskSpec.workspace === "worktree" && !opts.readOnlyOnly ? "worktree" : "inherit",
        ...(opts.subagentSessionsDir && taskSpec.keepSession !== false ? { resumable: true, turnCount: 1 } : {}),
        tools,
        status: rejectionReason ? "error" : "queued",
        startedAt: Date.now(),
        ...(rejectionReason ? { endedAt: Date.now(), errorMessage: rejectionReason } : {}),
        thinkingText: "",
        outputText: "",
        toolCount: 0,
        toolCalls: []
      };

      const sessionBucket = opts.subagentSessionsDir
        ? join(
            opts.subagentSessionsDir,
            crypto.createHash("sha256").update(opts.sessionKey).digest("hex").slice(0, 16)
          )
        : undefined;
      const sessionFile =
        sessionBucket && taskSpec.keepSession !== false ? join(sessionBucket, `${runId}.jsonl`) : undefined;

      const record: InternalRunRecord = {
        sessionKey: opts.sessionKey,
        detail,
        ...(sessionFile ? { sessionFile } : {}),
        effectiveCwd: opts.cwd,
        ...(matchedRole ? { roleSpec: matchedRole } : {}),
        dispatchEnv: {
          agentDir: opts.agentDir,
          piBin: opts.piBin,
          offline: opts.offline,
          approveMode: opts.approveMode,
          extraSystemPrompt: opts.extraSystemPrompt,
          readOnlyOnly: opts.readOnlyOnly,
          lspManager: opts.lspManager,
          repoMapIndex: opts.repoMapIndex,
          taskBoards: opts.taskBoards,
          onTaskBoardMutated: opts.onTaskBoardMutated,
          projectTrusted: opts.projectTrusted,
          authorizedRoots: opts.authorizedRoots
        },
        ...(rejectionReason ? {} : { onUpdate: opts.onUpdate }),
        lastEmittedAt: 0
      };
      this.storeRun(opts.sessionKey, record);
      opts.onUpdate?.(toSummary(detail));
      return record;
    });

    const maxWorkers = opts.execution?.enabled && opts.execution.settings.mode === "economy" ? 2 : MAX_CONCURRENT_SUBAGENTS;

    const runSingle = async (record: InternalRunRecord, role: AgentRoleEntry): Promise<void> => {
      if (record.detail.status !== "queued") return;

      const emitProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - record.lastEmittedAt < PROGRESS_THROTTLE_MS) return;
        record.lastEmittedAt = now;
        if (record.detail.outputText) {
          record.detail.outputPreview = summarizeSubagentOutput(record.detail.outputText, record.detail.status);
        }
        opts.onUpdate?.(toSummary(record.detail));
      };

      record.detail.status = "running";

      let runCwd = opts.cwd;
      let runAuthorizedRoots = opts.authorizedRoots && opts.authorizedRoots.length > 0 ? opts.authorizedRoots : [opts.cwd];
      if (record.detail.workspaceMode === "worktree" && opts.createSubagentWorktree) {
        try {
          const wt = await opts.createSubagentWorktree({
            role: role.name,
            taskLabel: `${role.name}-${record.detail.runId.slice(0, 6)}`
          });
          runCwd = wt.worktreePath;
          runAuthorizedRoots = [wt.worktreePath];
          record.effectiveCwd = wt.worktreePath;
          record.detail.worktreeId = wt.worktreeId;
          record.detail.worktreeBranch = wt.branch;
          record.detail.worktreePath = wt.worktreePath;
          if (record.dispatchEnv) record.dispatchEnv.authorizedRoots = runAuthorizedRoots;
          emitProgress(true);
        } catch (err) {
          await this.finishRun(
            record,
            "error",
            err instanceof Error ? err.message : "创建子 Agent 隔离 Worktree 失败"
          );
          return;
        }
      }

      if (record.sessionFile) {
        mkdirSync(join(record.sessionFile, ".."), { recursive: true, mode: 0o700 });
      }

      const extraArgs: string[] = [
        ...(record.sessionFile ? [] : ["--no-session"]),
        "--tools",
        role.tools.join(","),
        ...(opts.readOnlyOnly ? ["--extension", permissionGuardExtension] : []),
        ...(opts.lspManager ? ["--extension", lspToolExtension] : []),
        ...(opts.repoMapIndex ? ["--extension", codebaseIntelExtension] : []),
        ...(opts.taskBoards ? ["--extension", taskBoardExtension] : []),
        "--append-system-prompt",
        buildSubagentSystemPrompt(role, opts.extraSystemPrompt)
      ];
      if (record.detail.model) {
        extraArgs.push("--model", record.detail.model);
      }
      if (record.detail.thinking) {
        extraArgs.push("--thinking", record.detail.thinking);
      }

      const rpc = this.rpcFactory({
        piBin: opts.piBin,
        cwd: runCwd,
        ...(record.sessionFile ? { sessionFile: record.sessionFile } : {}),
        agentDir: opts.agentDir,
        offline: opts.offline,
        approveMode: opts.approveMode,
        extraArgs,
        ephemeralUsageSource: "subagent",
        ephemeralRunId: record.detail.runId,
        // Never pass PI_STUDIO_SUBAGENT to children — physically prevents recursive subagent calls.
        extraEnv: {
          PI_STUDIO_IS_SUBAGENT: "1",
          ...(opts.readOnlyOnly ? { PI_STUDIO_FORCE_READ_ONLY: "1" } : {}),
          ...(opts.lspManager ? { PI_STUDIO_LSP: "1" } : {}),
          ...(opts.repoMapIndex ? { PI_STUDIO_CODEBASE_INTEL: "1" } : {}),
          ...(opts.taskBoards ? { PI_STUDIO_TASK_BOARD: "1" } : {})
        }
      });
      record.rpc = rpc;

      await new Promise<void>((resolveDone) => {
        const finish = (status: FinishedRunStatus, errorMessage?: string, abort?: boolean) => {
          void this.finishRun(record, status, errorMessage, abort).catch(() => {});
        };
        record.resolveDone = resolveDone;

        const effectiveHardMs =
          record.detail.timeoutMinutes !== undefined
            ? record.detail.timeoutMinutes * 60 * 1000
            : this.hardTimeoutMs;
        const effectiveIdleMs = Math.min(this.idleTimeoutMs, effectiveHardMs);
        const effectiveWrapUpLeadMs =
          this.wrapUpLeadMs > 0 && effectiveHardMs > this.wrapUpLeadMs + 10
            ? this.wrapUpLeadMs
            : 0;

        const armIdleTimer = () => {
          clearTimeout(record.idleTimer);
          record.idleTimer = setTimeout(() => {
            finish("error", `子 Agent 长时间无响应（${formatMinutesLabel(effectiveIdleMs)}无新活动）`, true);
          }, effectiveIdleMs);
        };

        armIdleTimer();

        if (effectiveWrapUpLeadMs > 0) {
          record.wrapUpTimer = setTimeout(() => {
            if (!isActiveRun(record) || !rpc.isAlive) return;
            // Keep idleTimer armed and wrappingUp false until Pi acknowledges the steer command.
            void rpc
              .sendCommand(
                {
                  type: "prompt",
                  message:
                    "[Pi Studio · Time Limit Approaching] Remaining wall-clock budget is under 1 minute. Stop starting new explorations or edits immediately. Summarize: (1) exact files modified and verified checks so far, (2) remaining unfinished work or blockers, then finish your response cleanly.",
                  streamingBehavior: "steer"
                },
                10_000
              )
              .then(() => {
                if (!isActiveRun(record)) return;
                record.detail.wrappingUp = true;
                // Give the subagent the full remaining grace window to deliver its wrap-up summary.
                clearTimeout(record.idleTimer);
                record.idleTimer = undefined;
                emitProgress(true);
              })
              .catch(() => {
                // Steer rejected — keep normal active state and idle timeout intact.
              });
          }, effectiveHardMs - effectiveWrapUpLeadMs);
        }

        record.hardTimer = setTimeout(() => {
          finish("error", `子 Agent 达到总时长上限（${formatMinutesLabel(effectiveHardMs)}）`, true);
        }, effectiveHardMs);

        const activeToolMap = new Map<string, TurnToolCall>();
        let lastAssistantStopReason: string | undefined;
        let lastAssistantError: string | undefined;

        rpc.on("extension_ui_request", (req) => {
          if (req.method === "input" && req.title === LSP_BRIDGE_TITLE && opts.lspManager && req.id) {
            let parsed: LspBridgeRequest;
            try {
              parsed = JSON.parse(String(req.placeholder || "")) as LspBridgeRequest;
            } catch {
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
              return;
            }
            const reqId = req.id;
            const roots = runAuthorizedRoots;
            void opts.lspManager
              .handleBridgeRequest(parsed, { cwd: runCwd, authorizedRoots: roots })
              .then((result) => {
                if (!rpc.isAlive) return;
                rpc.sendExtensionUIResponse({
                  type: "extension_ui_response",
                  id: reqId,
                  value: JSON.stringify(result)
                });
              })
              .catch(() => {
                if (!rpc.isAlive) return;
                rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
              });
            return;
          }
          if (req.method === "input" && req.title === CODEBASE_INTEL_BRIDGE_TITLE && opts.repoMapIndex && req.id) {
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(String(req.placeholder || "")) as Record<string, unknown>;
            } catch {
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
              return;
            }
            const reqId = req.id;
            const repoMapIndex = opts.repoMapIndex;
            const roots = runAuthorizedRoots;
            const op = String(parsed.op ?? "");
            const runOp = async () => {
              if (op === "mark_dirty") {
                if (typeof parsed.path === "string" && parsed.path) repoMapIndex.markFileDirty(runCwd, parsed.path);
                return { ok: true };
              }
              if (op === "tool_search") {
                return repoMapIndex.searchTools({
                  query: typeof parsed.query === "string" ? parsed.query : "",
                  scope: parsed.scope === "mcp" || parsed.scope === "skill" ? parsed.scope : "all",
                  limit: typeof parsed.limit === "number" ? parsed.limit : undefined,
                  agentDirOverride: opts.agentDir,
                  projectCwd: runCwd,
                  projectTrusted: opts.projectTrusted
                });
              }
              if (!readCodebaseIntelSettings(opts.agentDir).enabled) {
                return { ok: false, error: "代码库结构索引已在设置中关闭。" };
              }
              if (op === "repo_map") {
                return await repoMapIndex.renderRepoMap({
                  workspaceRoot: runCwd,
                  authorizedRoots: roots,
                  path: typeof parsed.path === "string" ? parsed.path : undefined,
                  focus: typeof parsed.focus === "string" ? parsed.focus : undefined,
                  maxTokens: typeof parsed.maxTokens === "number" ? parsed.maxTokens : undefined,
                  agentDirOverride: opts.agentDir
                });
              }
              if (op === "codebase_search") {
                return await repoMapIndex.searchCodebase({
                  workspaceRoot: runCwd,
                  authorizedRoots: roots,
                  query: typeof parsed.query === "string" ? parsed.query : "",
                  path: typeof parsed.path === "string" ? parsed.path : undefined,
                  kind: parsed.kind === "symbol" || parsed.kind === "file" ? parsed.kind : "all",
                  limit: typeof parsed.limit === "number" ? parsed.limit : undefined
                });
              }
              return { ok: false, error: `Unknown op: ${op}` };
            };
            void runOp()
              .then((result) => {
                if (!rpc.isAlive) return;
                rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, value: JSON.stringify(result) });
              })
              .catch(() => {
                if (!rpc.isAlive) return;
                rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
              });
            return;
          }
          if (req.method === "input" && req.title === TASK_BOARD_BRIDGE_TITLE && opts.taskBoards && req.id) {
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(String(req.placeholder || "")) as Record<string, unknown>;
            } catch {
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
              return;
            }
            const reqId = req.id;
            const subReadOnly = Boolean(opts.readOnlyOnly || isToolListStrictlyReadOnly(role.tools));
            void opts.taskBoards
              .executeBridgeRequest({
                workspaceRoot: runCwd,
                authorizedRoots: runAuthorizedRoots,
                readOnly: subReadOnly,
                sessionId: record.detail.runId,
                payload: parsed,
                onMutated: opts.onTaskBoardMutated
              })
              .then((result) => {
                if (!rpc.isAlive) return;
                rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, value: JSON.stringify(result) });
              })
              .catch(() => {
                if (!rpc.isAlive) return;
                rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
              });
            return;
          }
          if (req.id) {
            rpc.sendExtensionUIResponse({
              type: "extension_ui_response",
              id: req.id,
              cancelled: true
            });
          }
        });

        rpc.on("event", (event) => {
          if (!isActiveRun(record)) return;
          if (!record.detail.wrappingUp) {
            armIdleTimer();
          }
          const type = String(event.type || "");

          if (type === "message_update" && event.assistantMessageEvent && typeof event.assistantMessageEvent === "object") {
            const ame = event.assistantMessageEvent as Record<string, unknown>;
            const subType = String(ame.type || "");
            if (subType === "text_delta" && typeof ame.delta === "string") {
              record.detail.outputText = clipTail(record.detail.outputText + ame.delta, MAX_OUTPUT_CHARS);
              emitProgress(false);
            } else if (subType === "thinking_delta" && typeof ame.delta === "string") {
              record.detail.thinkingText = clipTail(record.detail.thinkingText + ame.delta, MAX_THINKING_CHARS);
            }
            return;
          }

          if (type === "message_end" && event.message && typeof event.message === "object") {
            const msg = event.message as Record<string, unknown>;
            if (msg.role === "assistant") {
              recordEphemeralAssistantMessage(msg, {
                agentDir: opts.agentDir,
                source: "subagent",
                runId: record.detail.runId
              });
              const txt = extractTextFromBlocks(msg.content);
              if (txt && txt.length >= record.detail.outputText.length) {
                record.detail.outputText = clipTail(txt, MAX_OUTPUT_CHARS);
              }
              lastAssistantStopReason = typeof msg.stopReason === "string" ? msg.stopReason : undefined;
              if (lastAssistantStopReason === "error") {
                lastAssistantError = sanitizeSubagentProviderError(msg.errorMessage);
                record.detail.errorMessage = lastAssistantError;
              } else {
                // A subsequent retry succeeded — clear any earlier transient error.
                lastAssistantError = undefined;
                record.detail.errorMessage = undefined;
              }
              emitProgress(false);
            }
            return;
          }

          if (type === "tool_execution_start") {
            const toolCallId = String(event.toolCallId || `tc-${record.detail.toolCalls.length + 1}`);
            const toolName = String(event.toolName || "tool");
            const targetHint = extractSafeSubagentToolTarget(toolName, event.args, opts.cwd);
            if (targetHint && (toolName === "edit" || toolName === "write")) {
              const args = event.args as {path?: unknown; filePath?: string};
              const absolute = resolve(opts.cwd, (typeof args.path === "string" ? args.path : args.filePath!).trim());
              const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
              const firstId = firstWriter.get(key);
              if (!firstId) firstWriter.set(key, record.detail.runId);
              else if (firstId !== record.detail.runId) {
                record.detail.sharedWriteTarget ??= targetHint;
                const previous = this.runsBySession.get(opts.sessionKey)?.get(firstId)?.detail;
                if (previous && !previous.sharedWriteTarget) {
                  previous.sharedWriteTarget = targetHint;
                  opts.onUpdate?.(toSummary(previous));
                }
              }
            }
            const rawArgs =
              event.args && typeof event.args === "object"
                ? JSON.stringify(event.args).slice(0, 140)
                : typeof event.args === "string"
                  ? event.args.slice(0, 140)
                  : "";
            const tc: TurnToolCall = {
              toolCallId,
              toolName,
              argsPreview: rawArgs,
              status: "running",
              position: { offset: record.detail.outputText.length, order: record.detail.toolCalls.length },
              previewText: "",
              totalBytes: 0,
              bufferedBytes: 0,
              truncated: false,
              isError: false
            };
            activeToolMap.set(toolCallId, tc);
            record.detail.toolCalls.push(tc);
            record.detail.toolCount = record.detail.toolCalls.length;
            record.detail.currentTool = toolName;
            record.detail.lastTool = toolName;
            record.detail.lastToolTarget = targetHint;
            emitProgress(true);
            return;
          }

          if (type === "tool_execution_end") {
            const toolCallId = String(event.toolCallId || "");
            const tc = activeToolMap.get(toolCallId);
            if (tc) {
              tc.status = event.isError ? "error" : "completed";
              tc.isError = Boolean(event.isError);
              tc.durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
              const resultObj =
                event.result && typeof event.result === "object" ? (event.result as Record<string, unknown>) : {};
              const txt = extractTextFromBlocks(resultObj.content);
              tc.previewText = txt.slice(0, 2000);
              tc.totalBytes = Buffer.byteLength(txt, "utf8");
              tc.bufferedBytes = Buffer.byteLength(tc.previewText, "utf8");
            }
            record.detail.currentTool = undefined;
            emitProgress(true);
            return;
          }

          if (type === "agent_settled") {
            const final = Array.isArray(event.messages)
              ? [...event.messages].reverse().find(m => m?.role === "assistant") : undefined;
            const stop = final?.stopReason ?? lastAssistantStopReason;
            if (event.aborted || stop === "aborted") {
              finish("cancelled", "子 Agent 已中断");
            } else if (stop === "length" || stop === "toolUse") {
              finish("error", "子任务输出未完成，请核对后重试。");
            } else if (stop === "error" || lastAssistantError) {
              finish("error", lastAssistantError || "子 Agent 请求失败");
            } else {
              finish("completed");
            }
          }
        });

        rpc.on("exit", ({ code, expected }) => {
          if (!isActiveRun(record)) return;
          if (expected) {
            finish("cancelled", "子 Agent 已取消");
          } else {
            finish("error", `子 Agent 意外退出 (code=${code ?? "null"})`);
          }
        });

        rpc.on("error", (err) => {
          if (!isActiveRun(record)) return;
          finish("error", err.message);
        });

        emitProgress(true);
        if (!isActiveRun(record)) return;
        void rpc
          .start()
          .then(async () => {
            if (!isActiveRun(record)) return;
            if (opts.execution?.enabled && !opts.parentAllocation) throw new Error("子任务缺少有效的父任务授权。");
            const requested = opts.lock || role.model?.trim();
            const key = requested && !requested.includes("/") && opts.parentModel
              ? opts.parentModel.provider + "/" + requested : requested;
            const route = await opts.execution?.prepareAuxiliary(rpc, record.detail.task, key, opts.parentAllocation);
            if (route) record.detail.model = route.model.provider + "/" + route.model.id;
            if (!isActiveRun(record)) return;
            return rpc.sendCommand({ type: "prompt", message: record.detail.task }, 15_000);
          })
          .catch((err) => {
            finish("error", err instanceof Error ? err.message : String(err));
          });
      });
    };

    // Waiting on prerequisites must not occupy a worker or reserve a model budget.
    const jobs: Promise<void>[] = [];
    const dispatch = async (rec: InternalRunRecord, index: number) => {
      if (rec.detail.status !== "queued") return;
      const parents = rec.detail.dependsOn;
      if (parents?.length) {
        await Promise.all(parents.map(n => jobs[n-1]));
        if (rec.detail.status !== "queued") return;
        if (parents.some(n => records[n-1]!.detail.status !== "completed")) {
          rec.detail.skipped = true;
          return this.finishRun(rec, "cancelled", "前置任务未完成，已跳过此任务。");
        }
      }
      const role = resolveRole(tasks[index]!.role, activeRoles)!;
      await this.schedule(opts.sessionKey, rec, maxWorkers, () => runSingle(rec,role));
    };
    const order = records.map((_,i) => i);
    if (linked && records.length > maxWorkers) {
      // Parents always have smaller indices. Descending remaining depth is
      // topological, so each dependency promise exists before a child reads it.
      const depth = records.map(() => 0);
      for (let i=records.length-1;i>=0;i--) {
        for (const n of records[i].detail.dependsOn ?? []) {
          depth[n-1] = Math.max(depth[n-1],depth[i]+1);
        }
      }
      records.forEach((record,i) => { record.depth = depth[i]; });
      order.sort((a,b)=>depth[b]-depth[a]);
    }
    for (const index of order) jobs[index] = dispatch(records[index],index);
    await Promise.all(jobs);

    return {
      batchId,
      runs: records.map((rec) => ({
        summary: toSummary(rec.detail),
        outputText: opts.execution?.enabled && rec.detail.status === "completed" && rec.detail.outputText.length > 12000
          ? rec.detail.outputText.slice(0, 5000) + "\n[… middle omitted · full output in subagent details …]\n" + rec.detail.outputText.slice(-6500)
          : rec.detail.outputText
      }))
    };
  }

  /**
   * Sends a follow-up instruction to an existing resumable subagent run, preserving its
   * persistent Pi session JSONL history and isolated worktree directory.
   */
  async messageRun(
    sessionKey: string,
    runId: string,
    message: string,
    opts?: {
      timeoutMinutes?: number;
      onUpdate?: (summary: SubagentRunSummary) => void;
    }
  ): Promise<{ summary: SubagentRunSummary; outputText: string }> {
    const cleanMsg = typeof message === "string" ? message.trim() : "";
    if (!cleanMsg) {
      throw new Error("请填写发送给子 Agent 的续跑指令。");
    }
    const record = this.runsBySession.get(sessionKey)?.get(runId);
    if (!record) {
      throw new Error(`找不到指定的子 Agent 运行记录：${runId}`);
    }
    if (isActiveRun(record) || record.stopping) {
      throw new Error("该子 Agent 正在运行中，请等待其结束后再发送续跑指令。");
    }
    if (!record.sessionFile || !record.roleSpec || !record.dispatchEnv) {
      throw new Error("该子 Agent 未保留可续跑会话句柄。");
    }

    const env = record.dispatchEnv;
    const role = record.roleSpec;
    const runCwd = record.effectiveCwd || process.cwd();
    const runAuthorizedRoots = env.authorizedRoots && env.authorizedRoots.length > 0 ? env.authorizedRoots : [runCwd];
    const startOutputOffset = record.detail.outputText.length;

    record.detail.status = "running";
    record.detail.endedAt = undefined;
    record.detail.errorMessage = undefined;
    record.detail.turnCount = (record.detail.turnCount ?? 1) + 1;
    record.detail.outputText = clipTail(
      `${record.detail.outputText}\n\n---\n\n**[Follow-up #${record.detail.turnCount}]** ${cleanMsg}\n\n`,
      MAX_OUTPUT_CHARS
    );
    record.onUpdate = opts?.onUpdate;

    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - record.lastEmittedAt < PROGRESS_THROTTLE_MS) return;
      record.lastEmittedAt = now;
      const tailSlice = record.detail.outputText.slice(startOutputOffset);
      if (tailSlice.trim()) {
        record.detail.outputPreview = summarizeSubagentOutput(tailSlice, record.detail.status);
      }
      opts?.onUpdate?.(toSummary(record.detail));
    };

    const extraArgs: string[] = [
      "--tools",
      role.tools.join(","),
      ...(env.readOnlyOnly ? ["--extension", permissionGuardExtension] : []),
      ...(env.lspManager ? ["--extension", lspToolExtension] : []),
      ...(env.repoMapIndex ? ["--extension", codebaseIntelExtension] : []),
      ...(env.taskBoards ? ["--extension", taskBoardExtension] : []),
      "--append-system-prompt",
      buildSubagentSystemPrompt(role, env.extraSystemPrompt)
    ];
    if (record.detail.model) extraArgs.push("--model", record.detail.model);
    if (record.detail.thinking) extraArgs.push("--thinking", record.detail.thinking);

    const rpc = this.rpcFactory({
      piBin: env.piBin,
      cwd: runCwd,
      sessionFile: record.sessionFile,
      agentDir: env.agentDir,
      offline: env.offline,
      approveMode: env.approveMode,
      extraArgs,
      ephemeralUsageSource: "subagent",
      ephemeralRunId: record.detail.runId,
      extraEnv: {
        PI_STUDIO_IS_SUBAGENT: "1",
        ...(env.readOnlyOnly ? { PI_STUDIO_FORCE_READ_ONLY: "1" } : {}),
        ...(env.lspManager ? { PI_STUDIO_LSP: "1" } : {}),
        ...(env.repoMapIndex ? { PI_STUDIO_CODEBASE_INTEL: "1" } : {}),
        ...(env.taskBoards ? { PI_STUDIO_TASK_BOARD: "1" } : {})
      }
    });
    record.rpc = rpc;

    let replyText = "";
    await new Promise<void>((resolveDone) => {
      const finish = (status: FinishedRunStatus, errorMessage?: string, abort?: boolean) => {
        void this.finishRun(record, status, errorMessage, abort).catch(() => {});
      };
      record.resolveDone = resolveDone;

      const clamped = clampTimeoutMinutes(opts?.timeoutMinutes);
      const effectiveHardMs = clamped !== undefined ? clamped * 60 * 1000 : this.hardTimeoutMs;
      const effectiveIdleMs = Math.min(this.idleTimeoutMs, effectiveHardMs);
      const armIdle = () => {
        clearTimeout(record.idleTimer);
        record.idleTimer = setTimeout(() => {
          finish("error", `子 Agent 长时间无响应（${formatMinutesLabel(effectiveIdleMs)}无新活动）`, true);
        }, effectiveIdleMs);
      };
      armIdle();
      record.hardTimer = setTimeout(() => {
        finish("error", `子 Agent 达到总时长上限（${formatMinutesLabel(effectiveHardMs)}）`, true);
      }, effectiveHardMs);

      const activeToolMap = new Map<string, TurnToolCall>();
      let lastStop: string | undefined;
      let lastErr: string | undefined;

      rpc.on("extension_ui_request", (req) => {
        if (req.method === "input" && req.title === LSP_BRIDGE_TITLE && env.lspManager && req.id) {
          let parsed: LspBridgeRequest;
          try {
            parsed = JSON.parse(String(req.placeholder || "")) as LspBridgeRequest;
          } catch {
            rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
            return;
          }
          const reqId = req.id;
          void env.lspManager
            .handleBridgeRequest(parsed, { cwd: runCwd, authorizedRoots: runAuthorizedRoots })
            .then((result) => {
              if (!rpc.isAlive) return;
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, value: JSON.stringify(result) });
            })
            .catch(() => {
              if (!rpc.isAlive) return;
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
            });
          return;
        }
        if (req.method === "input" && req.title === CODEBASE_INTEL_BRIDGE_TITLE && env.repoMapIndex && req.id) {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(String(req.placeholder || "")) as Record<string, unknown>;
          } catch {
            rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
            return;
          }
          const reqId = req.id;
          const repoMapIndex = env.repoMapIndex;
          const op = String(parsed.op ?? "");
          const runOp = async () => {
            if (op === "mark_dirty") {
              if (typeof parsed.path === "string" && parsed.path) repoMapIndex.markFileDirty(runCwd, parsed.path);
              return { ok: true };
            }
            if (op === "tool_search") {
              return repoMapIndex.searchTools({
                query: typeof parsed.query === "string" ? parsed.query : "",
                scope: parsed.scope === "mcp" || parsed.scope === "skill" ? parsed.scope : "all",
                limit: typeof parsed.limit === "number" ? parsed.limit : undefined,
                agentDirOverride: env.agentDir,
                projectCwd: runCwd,
                projectTrusted: env.projectTrusted
              });
            }
            if (!readCodebaseIntelSettings(env.agentDir).enabled) {
              return { ok: false, error: "代码库结构索引已在设置中关闭。" };
            }
            if (op === "repo_map") {
              return await repoMapIndex.renderRepoMap({
                workspaceRoot: runCwd,
                authorizedRoots: runAuthorizedRoots,
                path: typeof parsed.path === "string" ? parsed.path : undefined,
                focus: typeof parsed.focus === "string" ? parsed.focus : undefined,
                maxTokens: typeof parsed.maxTokens === "number" ? parsed.maxTokens : undefined,
                agentDirOverride: env.agentDir
              });
            }
            if (op === "codebase_search") {
              return await repoMapIndex.searchCodebase({
                workspaceRoot: runCwd,
                authorizedRoots: runAuthorizedRoots,
                query: typeof parsed.query === "string" ? parsed.query : "",
                path: typeof parsed.path === "string" ? parsed.path : undefined,
                kind: parsed.kind === "symbol" || parsed.kind === "file" ? parsed.kind : "all",
                limit: typeof parsed.limit === "number" ? parsed.limit : undefined
              });
            }
            return { ok: false, error: `Unknown op: ${op}` };
          };
          void runOp()
            .then((result) => {
              if (!rpc.isAlive) return;
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, value: JSON.stringify(result) });
            })
            .catch(() => {
              if (!rpc.isAlive) return;
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
            });
          return;
        }
        if (req.method === "input" && req.title === TASK_BOARD_BRIDGE_TITLE && env.taskBoards && req.id) {
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(String(req.placeholder || "")) as Record<string, unknown>;
          } catch {
            rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
            return;
          }
          const reqId = req.id;
          const subReadOnly = Boolean(env.readOnlyOnly || isToolListStrictlyReadOnly(role.tools));
          void env.taskBoards
            .executeBridgeRequest({
              workspaceRoot: runCwd,
              authorizedRoots: runAuthorizedRoots,
              readOnly: subReadOnly,
              sessionId: record.detail.runId,
              payload: parsed,
              onMutated: env.onTaskBoardMutated
            })
            .then((result) => {
              if (!rpc.isAlive) return;
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, value: JSON.stringify(result) });
            })
            .catch(() => {
              if (!rpc.isAlive) return;
              rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
            });
          return;
        }
        if (req.id) {
          rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
        }
      });

      rpc.on("event", (event) => {
        if (!isActiveRun(record)) return;
        armIdle();
        const type = String(event.type || "");
        if (type === "message_update" && event.assistantMessageEvent && typeof event.assistantMessageEvent === "object") {
          const ame = event.assistantMessageEvent as Record<string, unknown>;
          if (ame.type === "text_delta" && typeof ame.delta === "string") {
            replyText += ame.delta;
            record.detail.outputText = clipTail(record.detail.outputText + ame.delta, MAX_OUTPUT_CHARS);
            emitProgress(false);
          } else if (ame.type === "thinking_delta" && typeof ame.delta === "string") {
            record.detail.thinkingText = clipTail(record.detail.thinkingText + ame.delta, MAX_THINKING_CHARS);
          }
          return;
        }
        if (type === "message_end" && event.message && typeof event.message === "object") {
          const msg = event.message as Record<string, unknown>;
          if (msg.role === "assistant") {
            recordEphemeralAssistantMessage(msg, {
              agentDir: env.agentDir,
              source: "subagent",
              runId: record.detail.runId
            });
            const txt = extractTextFromBlocks(msg.content);
            if (txt && !replyText) {
              replyText = txt;
              record.detail.outputText = clipTail(record.detail.outputText + txt, MAX_OUTPUT_CHARS);
            }
            if (typeof msg.stopReason === "string") lastStop = msg.stopReason;
            if (msg.stopReason === "error" || typeof msg.errorMessage === "string") {
              lastErr = sanitizeSubagentProviderError(msg.errorMessage);
            } else {
              lastErr = undefined;
            }
            emitProgress(false);
          }
          return;
        }
        if (type === "tool_execution_start") {
          const toolCallId = String(event.toolCallId || `tc-${record.detail.toolCalls.length + 1}`);
          const toolName = String(event.toolName || "tool");
          const targetHint = extractSafeSubagentToolTarget(toolName, event.args, runCwd);
          const tc: TurnToolCall = {
            toolCallId,
            toolName,
            argsPreview: event.args ? JSON.stringify(event.args).slice(0, 140) : "",
            status: "running",
            position: { offset: record.detail.outputText.length, order: record.detail.toolCalls.length },
            previewText: "",
            totalBytes: 0,
            bufferedBytes: 0,
            truncated: false,
            isError: false
          };
          activeToolMap.set(toolCallId, tc);
          record.detail.toolCalls.push(tc);
          record.detail.toolCount = record.detail.toolCalls.length;
          record.detail.currentTool = toolName;
          record.detail.lastTool = toolName;
          record.detail.lastToolTarget = targetHint;
          emitProgress(true);
          return;
        }
        if (type === "tool_execution_end") {
          const tc = activeToolMap.get(String(event.toolCallId || ""));
          if (tc) {
            tc.status = event.isError ? "error" : "completed";
            tc.isError = Boolean(event.isError);
            tc.durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
            const resObj = event.result && typeof event.result === "object" ? (event.result as Record<string, unknown>) : {};
            const txt = extractTextFromBlocks(resObj.content);
            tc.previewText = txt.slice(0, 2000);
            tc.totalBytes = Buffer.byteLength(txt, "utf8");
            tc.bufferedBytes = Buffer.byteLength(tc.previewText, "utf8");
          }
          record.detail.currentTool = undefined;
          emitProgress(true);
          return;
        }
        if (type === "agent_settled") {
          const final = Array.isArray(event.messages)
            ? [...event.messages].reverse().find((m) => m?.role === "assistant")
            : undefined;
          const stop = final?.stopReason ?? lastStop;
          if (event.aborted || stop === "aborted") finish("cancelled", "子 Agent 已中断");
          else if (stop === "error" || lastErr) finish("error", lastErr || "子 Agent 请求失败");
          else finish("completed");
        }
      });

      rpc.on("exit", ({ code, expected }) => {
        if (!isActiveRun(record)) return;
        finish(expected ? "cancelled" : "error", expected ? "子 Agent 已取消" : `子 Agent 意外退出 (code=${code ?? "null"})`);
      });
      rpc.on("error", (err) => {
        if (!isActiveRun(record)) return;
        finish("error", err.message);
      });

      emitProgress(true);
      void rpc
        .start()
        .then(() => {
          if (!isActiveRun(record)) return;
          return rpc.sendCommand({ type: "prompt", message: cleanMsg }, 15_000);
        })
        .catch((err) => {
          finish("error", err instanceof Error ? err.message : String(err));
        });
    });

    return {
      summary: toSummary(record.detail),
      outputText: replyText || record.detail.outputText.slice(startOutputOffset)
    };
  }
}
