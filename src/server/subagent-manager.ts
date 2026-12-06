import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { listAgentRoles } from "../pi/agents-store.js";
import { PiRpcProcess, type PiRpcProcessOptions } from "../pi/rpc-process.js";
import { isToolListStrictlyReadOnly, supportsPiToolGuard } from "../shared/provider-capabilities.js";
import type {
  AgentRoleEntry,
  SubagentRunDetail,
  SubagentRunSummary,
  ThinkingLevel,
  TurnToolCall
} from "../shared/types.js";

const permissionGuardExtension = fileURLToPath(new URL("../../extensions/permission-guard.mjs", import.meta.url));

export const MAX_CONCURRENT_SUBAGENTS = 4;
export const MAX_BATCH_TASKS = 8;
const MAX_STORED_RUNS_PER_SESSION = 40;
const SUBAGENT_TIMEOUT_MS = 10 * 60 * 1000;
const PROGRESS_THROTTLE_MS = 100;
const MAX_OUTPUT_CHARS = 128 * 1024;
const MAX_THINKING_CHARS = 64 * 1024;

export interface SubagentDispatchTask {
  role: string;
  task: string;
  model?: string;
  thinking?: ThinkingLevel;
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
  readOnlyOnly?: boolean;
  tasks: SubagentDispatchTask[];
  onUpdate?: (summary: SubagentRunSummary) => void;
}

interface InternalRunRecord {
  detail: SubagentRunDetail;
  rpc?: PiRpcProcess;
  lastEmittedAt: number;
  timer?: NodeJS.Timeout;
  resolveDone?: () => void;
  onUpdate?: SubagentDispatchOptions["onUpdate"];
  stopping?: Promise<void>;
}

type FinishedRunStatus = Exclude<SubagentRunDetail["status"], "queued" | "running">;

function isActiveRun(record: InternalRunRecord): boolean {
  return record.detail.status === "queued" || record.detail.status === "running";
}

function summarizeText(raw: string, maxLen = 280): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (!clean) return "";
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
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
    ...(detail.model ? { model: detail.model } : {}),
    ...(detail.thinking ? { thinking: detail.thinking } : {}),
    tools: [...detail.tools],
    status: detail.status,
    startedAt: detail.startedAt,
    ...(detail.endedAt !== undefined ? { endedAt: detail.endedAt } : {}),
    ...(detail.currentTool ? { currentTool: detail.currentTool } : {}),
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
    "- Cite exact file paths, symbol names, and observed command/test results.",
    "- Never ask interactive questions (`ask_question`) or invoke subagents (`run_subagent`/`run_subagents`)."
  ];
  if (extraSystemPrompt?.trim()) {
    parts.push("", extraSystemPrompt.trim());
  }
  return parts.join("\n");
}

export class SubagentManager {
  private readonly runsBySession = new Map<string, Map<string, InternalRunRecord>>();
  private readonly sessionOrder = new Map<string, string[]>();
  private readonly rpcFactory: (opts: PiRpcProcessOptions) => PiRpcProcess;

  constructor(options?: { rpcFactory?: (opts: PiRpcProcessOptions) => PiRpcProcess }) {
    this.rpcFactory = options?.rpcFactory ?? ((opts) => new PiRpcProcess(opts));
  }

  private storeRun(sessionKey: string, record: InternalRunRecord): void {
    let map = this.runsBySession.get(sessionKey);
    if (!map) {
      map = new Map();
      this.runsBySession.set(sessionKey, map);
    }
    let order = this.sessionOrder.get(sessionKey);
    if (!order) {
      order = [];
      this.sessionOrder.set(sessionKey, order);
    }
    map.set(record.detail.runId, record);
    order.push(record.detail.runId);

    // Evict oldest finished runs beyond per-session cap
    while (order.length > MAX_STORED_RUNS_PER_SESSION) {
      const oldestId = order[0]!;
      const oldest = map.get(oldestId);
      if (oldest && (isActiveRun(oldest) || oldest.stopping)) {
        break;
      }
      order.shift();
      map.delete(oldestId);
    }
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
    rec.detail.status = status;
    rec.detail.endedAt = Date.now();
    rec.detail.currentTool = undefined;
    if (errorMessage) rec.detail.errorMessage = errorMessage;
    rec.detail.outputPreview = summarizeText(rec.detail.outputText);
    clearTimeout(rec.timer);
    rec.timer = undefined;

    rec.stopping = Promise.resolve().then(async () => {
      const rpc = rec.rpc;
      if (abort && rpc?.isAlive) await rpc.sendCommand({ type: "abort" }, 2000).catch(() => {});
      await rpc?.shutdown(1000);
    }).finally(() => {
      rec.stopping = undefined;
      rec.rpc = undefined;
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
    const map = this.runsBySession.get(sessionKey);
    if (!map) return;
    const active = Array.from(map.values()).filter((r) => isActiveRun(r) || r.stopping);
    await Promise.allSettled(active.map((r) => this.cancelRun(sessionKey, r.detail.runId)));
  }

  async shutdownAll(): Promise<void> {
    const keys = Array.from(this.runsBySession.keys());
    await Promise.allSettled(keys.map((k) => this.cancelSessionRuns(k)));
    this.runsBySession.clear();
    this.sessionOrder.clear();
  }

  async dispatchBatch(opts: SubagentDispatchOptions): Promise<{
    batchId: string;
    runs: Array<{ summary: SubagentRunSummary; outputText: string }>;
  }> {
    const rolesPayload = listAgentRoles(opts.agentDir, opts.cwd, opts.approveMode);
    const activeRoles = rolesPayload.activeRoles;
    const batchId = crypto.randomUUID().slice(0, 10);
    const tasks = opts.tasks.slice(0, MAX_BATCH_TASKS);

    const records: InternalRunRecord[] = tasks.map((taskSpec) => {
      const matchedRole = resolveRole(taskSpec.role, activeRoles);
      const runId = crypto.randomUUID().slice(0, 12);
      const effectiveModel =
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
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveThinking ? { thinking: effectiveThinking } : {}),
        tools,
        status: rejectionReason ? "error" : "queued",
        startedAt: Date.now(),
        ...(rejectionReason ? { endedAt: Date.now(), errorMessage: rejectionReason } : {}),
        thinkingText: "",
        outputText: "",
        toolCount: 0,
        toolCalls: []
      };

      const record: InternalRunRecord = {
        detail,
        ...(rejectionReason ? {} : { onUpdate: opts.onUpdate }),
        lastEmittedAt: 0
      };
      this.storeRun(opts.sessionKey, record);
      opts.onUpdate?.(toSummary(detail));
      return record;
    });

    const queue = records
      .map((rec, idx) => ({ rec, matchedRole: resolveRole(tasks[idx]!.role, activeRoles) }))
      .filter(
        (item): item is { rec: InternalRunRecord; matchedRole: AgentRoleEntry } =>
          Boolean(item.matchedRole) && item.rec.detail.status === "queued"
      );

    let nextIdx = 0;
    const workerCount = Math.min(MAX_CONCURRENT_SUBAGENTS, Math.max(1, queue.length));

    const runSingle = async (record: InternalRunRecord, role: AgentRoleEntry): Promise<void> => {
      if (record.detail.status !== "queued") return;

      const emitProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - record.lastEmittedAt < PROGRESS_THROTTLE_MS) return;
        record.lastEmittedAt = now;
        opts.onUpdate?.(toSummary(record.detail));
      };

      record.detail.status = "running";

      const extraArgs: string[] = [
        "--no-session",
        "--tools",
        role.tools.join(","),
        ...(opts.readOnlyOnly ? ["--extension", permissionGuardExtension] : []),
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
        cwd: opts.cwd,
        agentDir: opts.agentDir,
        offline: opts.offline,
        approveMode: opts.approveMode,
        extraArgs,
        // Never pass PI_STUDIO_SUBAGENT to children — physically prevents recursive subagent calls.
        extraEnv: {
          PI_STUDIO_IS_SUBAGENT: "1",
          ...(opts.readOnlyOnly ? { PI_STUDIO_FORCE_READ_ONLY: "1" } : {})
        }
      });
      record.rpc = rpc;

      await new Promise<void>((resolveDone) => {
        const finish = (status: FinishedRunStatus, errorMessage?: string, abort?: boolean) => {
          void this.finishRun(record, status, errorMessage, abort).catch(() => {});
        };
        record.resolveDone = resolveDone;

        record.timer = setTimeout(() => {
          finish("error", "子 Agent 执行超时（10 分钟）", true);
        }, SUBAGENT_TIMEOUT_MS);

        const activeToolMap = new Map<string, TurnToolCall>();

        rpc.on("extension_ui_request", (req) => {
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
          const type = String(event.type || "");

          if (type === "message_update" && event.assistantMessageEvent && typeof event.assistantMessageEvent === "object") {
            const ame = event.assistantMessageEvent as Record<string, unknown>;
            const subType = String(ame.type || "");
            if (subType === "text_delta" && typeof ame.delta === "string") {
              record.detail.outputText = clipTail(record.detail.outputText + ame.delta, MAX_OUTPUT_CHARS);
              record.detail.outputPreview = summarizeText(record.detail.outputText);
              emitProgress(false);
            } else if (subType === "thinking_delta" && typeof ame.delta === "string") {
              record.detail.thinkingText = clipTail(record.detail.thinkingText + ame.delta, MAX_THINKING_CHARS);
            }
            return;
          }

          if (type === "message_end" && event.message && typeof event.message === "object") {
            const msg = event.message as Record<string, unknown>;
            if (msg.role === "assistant") {
              const txt = extractTextFromBlocks(msg.content);
              if (txt && txt.length >= record.detail.outputText.length) {
                record.detail.outputText = clipTail(txt, MAX_OUTPUT_CHARS);
                record.detail.outputPreview = summarizeText(record.detail.outputText);
              }
              if (msg.stopReason === "error" && typeof msg.errorMessage === "string") {
                record.detail.errorMessage = msg.errorMessage;
              }
              emitProgress(false);
            }
            return;
          }

          if (type === "tool_execution_start") {
            const toolCallId = String(event.toolCallId || `tc-${record.detail.toolCalls.length + 1}`);
            const toolName = String(event.toolName || "tool");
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
            if (event.aborted) {
              finish("cancelled", "子 Agent 已中断");
            } else if (record.detail.errorMessage && !record.detail.outputText.trim()) {
              finish("error", record.detail.errorMessage);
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
          .then(() => {
            if (!isActiveRun(record)) return;
            return rpc.sendCommand({ type: "prompt", message: record.detail.task }, 15_000);
          })
          .catch((err) => {
            finish("error", err instanceof Error ? err.message : String(err));
          });
      });
    };

    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIdx < queue.length) {
        const idx = nextIdx++;
        const item = queue[idx]!;
        await runSingle(item.rec, item.matchedRole);
      }
    });
    await Promise.all(workers);

    return {
      batchId,
      runs: records.map((rec) => ({
        summary: toSummary(rec.detail),
        outputText: rec.detail.outputText
      }))
    };
  }
}
