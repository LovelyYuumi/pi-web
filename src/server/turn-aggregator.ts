import { validPredecessors, MAX_SUBAGENT_TASKS } from "../../extensions/multi-agent.mjs";
import { GOAL_CONTINUE_CUSTOM_TYPE, GOAL_NOTICE_CUSTOM_TYPE } from "../../extensions/goal-mode.mjs";
import { EXPORT_CUSTOM_TYPE } from "../../extensions/session-export.mjs";
import { ACP_FILE_CHANGES_ENTRY } from "../../extensions/turn-file-tracker.mjs";
import { REPLY_TIMING_ENTRY } from "../../extensions/reply-timing.mjs";
import { WORKFLOW_SKILLS_ENTRY } from "../../extensions/multi-skill.mjs";
import { sanitizeRestoredSubagentError, sanitizeSubagentToolTarget } from "./subagent-manager.js";
import { normalizeAskQuestionAnswers, normalizeAskQuestionParams } from "../../extensions/ask-question.mjs";
import type { RecordedEditTarget } from "./workspace-inspector.js";
import { isGeneratedImagePath } from "../shared/generated-images.js";
import {
  compactSkillPrompt,
  imageCommandPrompt,
  normalizeGrillMeDisplayPrompt,
  parseExportInvocation
} from "../shared/prompt-invocations.js";
import { join } from "node:path";
import { toolPath, windowsShellPath, workspacePathKey, workspaceRelative } from "../shared/workspace-path.js";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { addCacheUsage } from "../shared/execution.js";
import { isDeepStrictEqual } from "node:util";
import type {
  AskQuestionSummary,
  ContextReuse,
  ImageContent,
  NestedToolCallSummary,
  SafeModelInfo,
  SubagentRunSummary,
  ThinkingLevel,
  Turn,
  TurnFileChangeSummary,
  TurnHookEvent,
  TurnMetrics,
  TurnModelInfo,
  TurnStatus,
  TurnThinkingBlock,
  TurnToolCall
} from "../shared/types.js";

const MAX_TOOL_BUFFER_BYTES = 256 * 1024;
const PREVIEW_BYTES = 4 * 1024;
const MAX_NESTED_TOOL_CALLS = 256;

type CallModel = Pick<SafeModelInfo, "provider" | "id" | "name" | "contextWindow" | "maxTokens">;

const KNOWN_THINKING_LEVELS: ReadonlySet<unknown> = new Set<ThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

const PI_IMAGE_DIM_NOTE_RE =
  /\r?\n?\[Image:\s*original\s+\d+x\d+,\s*displayed\s+at\s+\d+x\d+\.\s*Multiply\s+coordinates\s+by\s+[\d.]+\s+to\s+map\s+to\s+original\s+image\.\]/g;

/**
 * Removes Pi's internal resized-image coordinate instruction note from displayed user text.
 */
export function stripPiImageDimensionNotes(text: string): string {
  return text
    .replace(PI_IMAGE_DIM_NOTE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractUsageNumbers(rawUsage: unknown): { output: number; reasoning: number } {
  if (!rawUsage || typeof rawUsage !== "object") return { output: 0, reasoning: 0 };
  const rec = rawUsage as Record<string, unknown>;
  const rawOut = typeof rec.output === "number" && Number.isFinite(rec.output) && rec.output > 0 ? Math.round(rec.output) : 0;
  const rawReas =
    typeof rec.reasoning === "number" && Number.isFinite(rec.reasoning) && rec.reasoning > 0
      ? Math.round(rec.reasoning)
      : 0;
  return { output: rawOut, reasoning: rawReas };
}

type ReplyTiming = { llmMs: number; ttftMs?: number };
type ReplyModelParameters = Omit<TurnModelInfo, "provider" | "id">;
type ReplyDetails = ReplyTiming & { model?: ReplyModelParameters; context?: ContextReuse };

function readContext(raw: unknown): ContextReuse | undefined {
  if (!raw || typeof raw !== "object") return;
  const {bytes = 0,repeats = 0,readReferences = 0,systemChanged,toolsChanged,modelChanged} = raw as Record<string,unknown>;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1e9 ||
      typeof repeats !== "number" || !Number.isSafeInteger(repeats) || repeats < 0 || repeats > bytes ||
      typeof readReferences !== "number" || !Number.isSafeInteger(readReferences) || readReferences < 0 || readReferences > bytes) return;
  const compared = [systemChanged,toolsChanged,modelChanged].every(flag => typeof flag === "boolean");
  if (!compared && !repeats && !readReferences) return;
  return { bytes,repeats,...(readReferences ? {readReferences} : {}),comparisons:compared ? 1 : 0, systemChanged:compared && systemChanged === true,
    toolsChanged:compared && toolsChanged === true, modelChanged:compared && modelChanged === true };
}
type TrackedReply = { key?: string; output: number; reasoning: number; model?: TurnModelInfo };
type TimingTotals = { decodeDurationMs: number; llmDurationMs: number; ttftMs?: number };

// get_messages projects messages without their entry IDs. These fields survive
// projection (including context edits); ambiguous matches are discarded below.
function replyTimingKey(message: Record<string, unknown>, output: number): string | undefined {
  const { timestamp, provider, model } = message;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp) ||
      typeof provider !== "string" || typeof model !== "string") return;
  return JSON.stringify([timestamp, provider, model, output]);
}

function accumulateReplyTiming(total: TimingTotals, { llmMs, ttftMs }: ReplyTiming): void {
  if (total.ttftMs === undefined && ttftMs !== undefined) total.ttftMs = Math.round(ttftMs);
  const decodeMs = ttftMs === undefined ? 0 : llmMs - ttftMs;
  // Fall back to call time when the provider delivers a burst or no deltas.
  total.decodeDurationMs += decodeMs >= 50 ? decodeMs : llmMs;
  total.llmDurationMs += llmMs;
}

function timingMetrics({ decodeDurationMs, llmDurationMs, ttftMs }: TimingTotals, output: number): Partial<TurnMetrics> {
  return {
    ...(decodeDurationMs >= 50 ? {
      decodeDurationMs: Math.round(decodeDurationMs), decodeTps: Number((1000 * output / decodeDurationMs).toFixed(1))
    } : {}),
    ...(llmDurationMs >= 50 ? {
      llmDurationMs: Math.round(llmDurationMs), e2eTps: Number((1000 * output / llmDurationMs).toFixed(1))
    } : {}),
    ...(ttftMs !== undefined ? { ttftMs } : {})
  };
}

function readReplyModelParameters(raw: unknown): ReplyModelParameters | undefined {
  if (!raw || typeof raw !== "object") return;
  const { name, thinkingLevel, contextWindow, maxTokens } = raw as Record<string, unknown>;
  const params: ReplyModelParameters = {};
  if (typeof name === "string" && name) params.name = name.slice(0, 256);
  if (KNOWN_THINKING_LEVELS.has(thinkingLevel)) params.thinkingLevel = thinkingLevel as ThinkingLevel;
  if (typeof contextWindow === "number" && Number.isSafeInteger(contextWindow) && contextWindow > 0) params.contextWindow = contextWindow;
  if (typeof maxTokens === "number" && Number.isSafeInteger(maxTokens) && maxTokens > 0) params.maxTokens = maxTokens;
  return Object.keys(params).length ? params : undefined;
}

function replyModelInfo(message: Record<string, unknown>, configured?: CallModel): TurnModelInfo | undefined {
  const { provider, model: id, thinkingLevel } = message;
  if (typeof provider !== "string" || !provider || typeof id !== "string" || !id) return;

  const info: TurnModelInfo = { provider, id };
  if (KNOWN_THINKING_LEVELS.has(thinkingLevel)) info.thinkingLevel = thinkingLevel as ThinkingLevel;
  if (configured?.provider === provider && configured.id === id) {
    info.name = configured.name;
    if (Number.isSafeInteger(configured.contextWindow) && configured.contextWindow > 0) info.contextWindow = configured.contextWindow;
    if (Number.isSafeInteger(configured.maxTokens) && configured.maxTokens > 0) info.maxTokens = configured.maxTokens;
  }

  return info;
}

function addDistinctModel(models: TurnModelInfo[], model: TurnModelInfo): void {
  if (!models.some(existing => isDeepStrictEqual(existing, model))) models.push(model);
}

export function extractTextContent(content: unknown, separator = "\n"): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") {
        parts.push(rec.text);
      }
    }
  }
  return parts.join(separator);
}

export function extractDisplayedUserText(content: unknown): string {
  return normalizeGrillMeDisplayPrompt(compactSkillPrompt(stripPiImageDimensionNotes(extractTextContent(content))));
}

export function extractImagesContent(content: unknown): ImageContent[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const images: ImageContent[] = [];
  for (const item of content) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (rec.type === "image" && typeof rec.data === "string" && typeof rec.mimeType === "string") {
        images.push({ type: "image", data: rec.data, mimeType: rec.mimeType });
      }
    }
  }
  return images.length > 0 ? images : undefined;
}

function extractFilePath(args: unknown, literalPaths = false): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const p = (args as Record<string, unknown>).path;
  if (typeof p !== "string") return undefined;
  // Pi 1.11+ preserves leading `@` and Unicode spaces verbatim (#12758); older Pi 1.x stripped them.
  const path = literalPaths ? p : p.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/^@/, "");
  if (path === "~") return homedir();
  if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) return join(homedir(), path.slice(2));
  if (path.startsWith("file://")) {
    try { return fileURLToPath(path); } catch { return undefined; }
  }
  return (process.platform === "win32" ? windowsShellPath(path) : path) || undefined;
}

function formatArgsPreview(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  try {
    const entries = Object.entries(args as Record<string, unknown>);
    if (entries.length === 0) return "";
    const parts = entries.slice(0, 3).map(([k, v]) => {
      const raw = typeof v === "string" ? v : JSON.stringify(v);
      const compact = (raw ?? "").replace(/\s+/g, " ");
      const clipped = compact.length > 60 ? `${compact.slice(0, 60)}…` : compact;
      return `${k}=${clipped}`;
    });
    return parts.join(" ");
  } catch {
    return "";
  }
}

export function describeToolAction(toolName: string, args?: unknown): string {
  const rec = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  switch (toolName) {
    case "read":
      return typeof rec.path === "string" ? `正在读取 ${rec.path}` : "正在读取文件";
    case "edit":
      return typeof rec.path === "string" ? `正在编辑 ${rec.path}` : "正在编辑文件";
    case "write":
      return typeof rec.path === "string" ? `正在写入 ${rec.path}` : "正在写入文件";
    case "bash":
    case "powershell":
      return "正在运行命令";
    case "grep":
      return "正在搜索代码";
    case "codemode":
      return "正在执行 Codemode 脚本";
    case "generate_image":
      return "正在生成图片";
    case "goal_complete":
      return "完成目标验收";
    case "goal_blocked":
      return "暂停目标并报告阻塞";
    case "ask_question":
      return "等待你的选择";
    case "find":
    case "ls":
      return "正在浏览目录";
    default:
      return `正在执行 ${toolName}`;
  }
}

function clipUtf8(str: string, maxBytes: number): { text: string; totalBytes: number; truncated: boolean } {
  const buf = Buffer.from(str, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text: str, totalBytes: buf.byteLength, truncated: false };
  }
  const sliced = buf.subarray(0, maxBytes).toString("utf8");
  return { text: sliced, totalBytes: buf.byteLength, truncated: true };
}

function imageOutputs(details: unknown): string[] {
  if (!details || typeof details !== "object" || !("piStudioImages" in details) || !Array.isArray(details.piStudioImages)) return [];
  return details.piStudioImages.filter((item): item is string => typeof item === "string" && isGeneratedImagePath(item)).slice(0, 4);
}

function normalizeAskQuestionSummary(raw: unknown): AskQuestionSummary | undefined {
  const base = normalizeAskQuestionParams(raw);
  if (!base || !raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  const cancelled = Boolean(rec.cancelled);
  const answers = cancelled
    ? []
    : normalizeAskQuestionAnswers(base.questions, rec.answers) ?? [];
  return {
    title: base.title,
    questions: base.questions,
    answers,
    cancelled
  };
}

function countTextLines(text: string): number {
  if (!text) return 0;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

// On POSIX, JSONL `Date.now()` is integer ms while `ctimeMs` can have sub-ms fractions.
// On Windows/NTFS, `ctimeMs` uses kernel precise time while V8 `Date.now()` can lag
// by up to one 15.625ms coarse timer tick (`GetSystemTimeAsFileTime`).
export function isHistoricalCtimeVerified(
  recordedAt: number | undefined,
  unchangedSince: number,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (recordedAt === undefined) return false;
  const skewMs = platform === "win32" ? 50 : 0;
  return recordedAt + skewMs >= Math.floor(unchangedSince);
}

/** Pi's display diff prefixes changed lines with a sign, a line number and a space. */
function recordedFileChange(tool: string, diff: string | undefined, writeLines?: number): TurnToolCall["fileChange"] {
  if (tool !== "edit" && tool !== "write") return undefined;
  if (tool === "write") {
    return writeLines !== undefined ? { lines: { added: writeLines, removed: 0 } } : {};
  }
  if (diff) {
    let added = 0;
    let removed = 0;
    for (const match of diff.matchAll(/(?:^|\n)([+-])[ \t]*\d+ /g)) {
      if (match[1] === "+") added++;
      else removed++;
    }
    if (added || removed) return { lines: { added, removed } };
  }
  return {};
}

function computeSummaryLabel(turn: Turn): string {
  const { toolCallCount, toolErrorCount, thinkingBlockCount } = turn.stats;
  if (turn.status === "waiting_input") {
    return "等待确认输入";
  }
  if (turn.status === "running") {
    return turn.liveStatusText || "正在处理";
  }
  const parts: string[] = [];
  if (toolCallCount > 0) {
    parts.push(toolErrorCount > 0 ? `调用 ${toolCallCount} 次工具（${toolErrorCount} 次出错）` : `调用 ${toolCallCount} 次工具`);
  }
  if (thinkingBlockCount > 0) {
    parts.push("含思考摘要");
  }
  if (turn.status === "interrupted") {
    parts.push("已中断");
  } else if (turn.status === "error") {
    parts.push("出错");
  }
  if (parts.length === 0) {
    return turn.status === "completed" ? "直接回答" : "无过程记录";
  }
  return parts.join(" · ");
}

function recomputeStats(turn: Turn): void {
  turn.stats = {
    toolCallCount: turn.toolCalls.length,
    toolErrorCount: turn.toolCalls.filter((t) => t.isError).length,
    thinkingBlockCount: turn.thinkingBlocks.filter((b) => b.text.trim().length > 0).length
  };
  turn.summaryLabel = computeSummaryLabel(turn);
}

/**
 * Aggregates Pi `AgentMessage[]` history and live `JsonAgentSessionEvent` records
 * into result-first `Turn` objects grouped by user question.
 * - Caps per-tool-call buffered output at 256 KB to prevent unbounded memory growth.
 * - Only exposes thinking blocks actually provided by Pi (never synthesizes hidden thinking).
 */
export class TurnAggregator {
  private readonly nowMs: () => number;
  private readonly waits = new WeakMap<Turn, { key: "inputWaitMs" | "retryWaitMs"; start: number }>();

  private timeWait(turn: Turn, key?: "inputWaitMs" | "retryWaitMs") {
    const previous = this.waits.get(turn);
    if (previous?.key === key) return;
    const now = this.nowMs();
    if (previous) {
      turn[previous.key] = (turn[previous.key] ?? 0) + Math.max(0,Math.round(now-previous.start));
      this.waits.delete(turn);
    }
    if (key) this.waits.set(turn,{key,start:now});
  }
  private turns: Turn[] = [];
  private toolOutputs = new Map<string, { fullBuffered: string; totalBytes: number; truncated: boolean }>();
  private readonly pathsByTarget = new WeakMap<Turn, Map<string, string>>();
  private readonly callsByTurn = new WeakMap<Turn, Map<string, TurnToolCall>>();
  private readonly nestedByTurn = new WeakMap<Turn, Map<string, NestedToolCallSummary>>();
  private readonly usedOutputKeys = new Set<string>();
  private toolKeySequence = 0;
  private readonly startedEditTargets = new WeakMap<TurnToolCall, string>();
  private readonly toolGeneratedImages = new WeakMap<TurnToolCall, string[]>();
  private readonly extraGeneratedImages = new WeakMap<Turn, string[]>();
  private readonly resolveEditTarget?: (path: string) => string | undefined;
  private readonly editPreviews = new WeakMap<TurnToolCall, {
    text: string; truncated: boolean; target?: string; recordedAt?: number
  }>();
  private readonly writePreviews = new WeakMap<TurnToolCall, {
    text: string; truncated: boolean; totalLines: number; target?: string; recordedAt?: number
  }>();
  private turnSeq = 0;
  private activeTurnId: string | null = null;
  private awaitingOptimisticUserMessage = false;
  private activeStepTiming: {
    startMs: number;
    firstTokenMs: number | null;
    model?: CallModel;
  } | null = null;
  private readonly repliesByTurn = new WeakMap<Turn, TrackedReply[]>();
  private turnTimingAccum = new Map<
    string,
    {
      outputTokens: number;
      reasoningTokens: number;
      decodeDurationMs: number;
      llmDurationMs: number;
      ttftMs?: number;
      llmCallCount: number;
    }
  >();
  private streamingTextBlocks = new Map<number, string>();
  private currentThinking = new Map<number, TurnThinkingBlock>();
  private redactedThinking = new Set<number>();
  private declaredToolOffsets = new Map<string, number>();
  private completedTextPrefix = "";
  private activeMessageHasFinalized = false;

  private readonly literalPaths: boolean;

  constructor(options?: { nowMs?: () => number; resolveEditTarget?: (path: string) => string | undefined; literalPaths?: boolean }) {
    this.resolveEditTarget = options?.resolveEditTarget;
    this.nowMs = options?.nowMs ?? (() => performance.now());
    this.literalPaths = Boolean(options?.literalPaths);
  }

  get hasTurns(): boolean {
    return this.turns.length > 0;
  }

  get isImageCommandRunning(): boolean {
    const turn = this.getActiveTurn();
    return turn?.status === "running" && turn.userMessage.kind === "command"
      && imageCommandPrompt(turn.userMessage.text) !== undefined;
  }

  get lastTurn() {
    return this.turns.at(-1);
  }

  get lastStatus(): TurnStatus | undefined {
    return this.turns.at(-1)?.status;
  }

  // Find the newest matching calls on this branch without cloning a long transcript.
  goalMutationTurns(callIds: string[]) {
    const calls = new Set(callIds);
    const turns: {id:string; paths:(string | undefined)[]}[] = [];
    for (let i=this.turns.length-1;i>=0 && calls.size;i--) {
      const turn=this.turns[i];
      const paths = [];
      for (const tool of turn.toolCalls) {
        if ((tool.toolName==="write" || tool.toolName==="edit") && calls.delete(tool.toolCallId)) {
          paths.push(tool.fileChange?.groupPath ?? tool.filePath);
        }
        if (tool.nestedCalls) {
          for (const nested of tool.nestedCalls) {
            if ((nested.toolName==="write" || nested.toolName==="edit") && calls.delete(nested.toolCallId)) {
              paths.push(nested.fileChange?.groupPath ?? nested.filePath);
            }
          }
        }
      }
      if (paths.length) turns.push({id:turn.id,paths});
    }
    return {turns:turns.reverse(), incomplete:calls.size>0};
  }

  /** Looks up a top-level or nested tool call inside a turn by toolCallId. */
  findToolCall(turn: Turn, toolCallId: string): { filePath?: string; toolName: string; isNested: boolean } | undefined {
    const nested = this.nestedByTurn.get(turn)?.get(toolCallId);
    if (nested) return { filePath: nested.filePath, toolName: nested.toolName, isNested: true };
    const top = this.callsByTurn.get(turn)?.get(toolCallId);
    if (top) return { filePath: top.filePath, toolName: top.toolName, isNested: false };
    for (let i = turn.toolCalls.length - 1; i >= 0; i--) {
      const c = turn.toolCalls[i]!;
      if (c.toolCallId === toolCallId) return { filePath: c.filePath, toolName: c.toolName, isNested: false };
      const nc = c.nestedCalls?.find((n) => n.toolCallId === toolCallId);
      if (nc) return { filePath: nc.filePath, toolName: nc.toolName, isNested: true };
    }
    return undefined;
  }

  getTurns(): Turn[] {
    return this.turns.map((t) => ({
      ...t,
      thinkingBlocks: t.thinkingBlocks.map((b) => ({ ...b })),
      toolCalls: t.toolCalls.map((tc) => ({
        ...tc,
        ...(tc.nestedCalls ? { nestedCalls: tc.nestedCalls.map((nc) => ({ ...nc })) } : {})
      })),
      ...(t.hookEvents?.length ? { hookEvents: t.hookEvents.map((he) => ({ ...he })) } : {}),
      ...(t.fileChanges !== undefined ? { fileChanges: t.fileChanges.map((fc) => ({ ...fc })) } : {}),
      stats: { ...t.stats },
      ...(t.metrics ? { metrics: { ...t.metrics } } : {})
    }));
  }

  getTurnById(turnId: string): Turn | undefined {
    const last = this.turns.at(-1);
    return last?.id === turnId ? last : this.turns.find(t => t.id === turnId);
  }

  setTurnFileChanges(turnId: string, changes: TurnFileChangeSummary[] | undefined): Turn | undefined {
    const turn = this.getTurnById(turnId);
    if (!turn) return undefined;
    turn.fileChanges = changes !== undefined ? changes.map((c) => ({ ...c })) : undefined;
    return turn;
  }

  rehydrateFileChanges(lookup: (turn: Turn) => TurnFileChangeSummary[] | undefined): void {
    for (const turn of this.turns) {
      const found = lookup(turn);
      if (found !== undefined) {
        turn.fileChanges = found.map((c) => ({ ...c }));
      }
    }
  }

  getActiveTurn(): Turn | undefined {
    if (!this.activeTurnId) return undefined;
    return this.getTurnById(this.activeTurnId);
  }

  hasActiveTurn(): boolean {
    return this.activeTurnId !== null;
  }

  getToolOutputSlice(
    toolCallId: string,
    offset = 0,
    limit = 16 * 1024
  ): { chunk: string; offset: number; nextOffset: number; bufferedBytes: number; totalBytes: number; truncated: boolean; hasMore: boolean } | null {
    const entry = this.toolOutputs.get(toolCallId);
    if (!entry) return null;
    const safeOffset = Math.max(0, offset);
    const safeLimit = Math.min(64 * 1024, Math.max(256, limit));
    const buf = Buffer.from(entry.fullBuffered, "utf8");
    const end = Math.min(buf.byteLength, safeOffset + safeLimit);
    const chunk = buf.subarray(safeOffset, end).toString("utf8");
    return {
      chunk,
      offset: safeOffset,
      nextOffset: end,
      bufferedBytes: buf.byteLength,
      totalBytes: entry.totalBytes,
      truncated: entry.truncated,
      hasMore: end < buf.byteLength
    };
  }

  getFileEdits(turnId: string, absolutePath: string, cwd: string, target: RecordedEditTarget) {
    const turn = this.turns.find((item) => item.id === turnId);
    if (!turn) return null;
    const parts: string[] = [];
    let incomplete = false;
    let bytes = 0;
    let truncated = false;
    for (const call of turn.toolCalls) {
      if (!call.fileChange || !call.filePath || workspacePathKey(toolPath(cwd, call.fileChange.groupPath ?? call.filePath)) !== workspacePathKey(absolutePath)) continue;
      const preview = this.editPreviews.get(call);
      const verified = preview?.target ? workspacePathKey(preview.target) === workspacePathKey(target.path)
        : isHistoricalCtimeVerified(preview?.recordedAt, target.unchangedSince);
      if (!preview || !verified) {
        incomplete = true;
        continue;
      }
      const clipped = clipUtf8(preview.text, Math.max(0, 64 * 1024 - bytes));
      if (clipped.text) parts.push(clipped.text);
      bytes += Buffer.byteLength(clipped.text) + 2;
      truncated ||= preview.truncated || clipped.truncated;
    }
    return parts.length ? { diff: parts.join("\n\n"), truncated, incomplete } : null;
  }

  /**
   * Returns recorded Pi session `write` content / `edit` display diffs for historical
   * turns that lack live in-memory pre/post snapshots (e.g. after daemon restart).
   * Enforces the same recorded path verification as `getFileEdits`.
   */
  getHistoricalFilePreview(
    turnId: string,
    canonicalAbsPath: string,
    cwd: string,
    canonicalCwd: string,
    verifiedTarget?: RecordedEditTarget
  ): {
    kind: "created" | "edited";
    source: "write" | "edit";
    writeContent?: string;
    editDiffs: string[];
    added: number;
    removed: number;
    truncated: boolean;
    unverified: boolean;
  } | null {
    const turn = this.turns.find((item) => item.id === turnId);
    if (!turn) return null;

    const targetKey = workspacePathKey(canonicalAbsPath);
    let matched = false;
    let sawWrite = false;
    let sawEdit = false;
    let unverified = false;
    let writeContent: string | undefined;
    const editDiffs: string[] = [];
    let added = 0;
    let removed = 0;
    let truncated = false;

    const isPreviewVerified = (lexicalKey: string, preview: { target?: string; recordedAt?: number }): boolean => {
      if (!verifiedTarget) return false;
      if (preview.target) {
        return workspacePathKey(preview.target) === workspacePathKey(verifiedTarget.path);
      }
      // A newly added symlink must not bind an old transcript to its current destination.
      return lexicalKey === targetKey && isHistoricalCtimeVerified(preview.recordedAt, verifiedTarget.unchangedSince);
    };

    for (const call of turn.toolCalls) {
      if (!call.fileChange || !call.filePath || call.status !== "completed" || call.isError) continue;
      const rawRef = call.fileChange.groupPath ?? call.filePath;
      const lexicalPath = toolPath(cwd, rawRef);
      // Normalize the verified working-directory prefix, including Windows short names.
      // Keep the remainder lexical so a symlink created later cannot remap the record.
      const relativeToCwd = workspaceRelative(cwd, lexicalPath);
      const lexicalKey = workspacePathKey(relativeToCwd ? toolPath(canonicalCwd, relativeToCwd) : lexicalPath);
      const resolvedRef = this.resolveEditTarget?.(rawRef);
      const resolvedKey = resolvedRef ? workspacePathKey(resolvedRef) : undefined;
      if (lexicalKey !== targetKey && resolvedKey !== targetKey) continue;

      matched = true;
      if (call.toolName === "write") {
        sawWrite = true;
        const wp = this.writePreviews.get(call);
        if (wp) {
          if (isPreviewVerified(lexicalKey, wp)) {
            writeContent = wp.text;
            truncated ||= wp.truncated;
          } else {
            unverified = true;
          }
        }
      } else if (call.toolName === "edit") {
        sawEdit = true;
        const ep = this.editPreviews.get(call);
        if (ep?.text) {
          if (isPreviewVerified(lexicalKey, ep)) {
            editDiffs.push(ep.text);
            truncated ||= ep.truncated;
          } else {
            unverified = true;
          }
        }
        if (call.fileChange.lines) {
          added += call.fileChange.lines.added;
          removed += call.fileChange.lines.removed;
        }
      }
    }

    if (!matched) return null;
    return {
      kind: sawWrite && !sawEdit ? "created" : "edited",
      source: sawWrite && !sawEdit ? "write" : "edit",
      ...(writeContent !== undefined ? { writeContent } : {}),
      editDiffs,
      added,
      removed,
      truncated,
      unverified
    };
  }

  /**
   * Rebuild turns from authoritative Pi `get_messages` array (e.g., on session resume or crash recovery).
   */
  loadFromAgentMessages(messages: Array<Record<string, unknown>>): void {
    this.turns = [];
    this.toolOutputs.clear();
    this.usedOutputKeys.clear();
    this.toolKeySequence = 0;
    this.activeTurnId = null;
    this.awaitingOptimisticUserMessage = false;
    this.activeStepTiming = null;
    this.turnTimingAccum.clear();
    this.streamingTextBlocks.clear();
    this.currentThinking.clear();
    this.redactedThinking.clear();
    this.declaredToolOffsets.clear();
    this.completedTextPrefix = "";
    this.turnSeq = 0;

    let current: Turn | null = null;

    const finalizePrevious = () => {
      if (!current) return;
      if (current.status === "running" || current.status === "waiting_input") {
        current.status = "completed";
        current.completedAt = current.completedAt ?? Date.now();
        current.liveStatusText = "";
      }
      recomputeStats(current);
    };

    for (const msg of messages) {
      const role = typeof msg.role === "string" ? msg.role : "";
      const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();

      if (role === "user") {
        finalizePrevious();
        const cleanedText = extractDisplayedUserText(msg.content);
        current = this.createTurn(
          cleanedText,
          extractImagesContent(msg.content),
          ts,
          "user"
        );
        const parsedExport = parseExportInvocation(cleanedText);
        if (parsedExport && !parsedExport.raw) {
          current.exportMeta = { mode: "handoff" };
        }
        current.status = "completed";
        this.turns.push(current);
        continue;
      }

      if (role === "compactionSummary") {
        finalizePrevious();
        const summaryTurn = this.createTurn("上下文压缩摘要", undefined, ts, "compaction");
        summaryTurn.assistantText = typeof msg.summary === "string" ? msg.summary : "";
        summaryTurn.status = "completed";
        summaryTurn.completedAt = ts;
        recomputeStats(summaryTurn);
        this.turns.push(summaryTurn);
        current = null;
        continue;
      }

      if (role === "branchSummary") {
        finalizePrevious();
        const branchTurn = this.createTurn("分支摘要", undefined, ts, "branch_summary");
        branchTurn.assistantText = typeof msg.summary === "string" ? msg.summary : "";
        branchTurn.status = "completed";
        branchTurn.completedAt = ts;
        recomputeStats(branchTurn);
        this.turns.push(branchTurn);
        current = null;
        continue;
      }

      if (role === "custom") {
        if (msg.customType === GOAL_CONTINUE_CUSTOM_TYPE) {
          finalizePrevious();
          const details = msg.details && typeof msg.details === "object" ? (msg.details as Record<string, unknown>) : {};
          const round = typeof details.round === "number" ? details.round : 2;
          const maxRounds = typeof details.maxRounds === "number" ? details.maxRounds : 20;
          const goal = typeof details.goal === "string" ? details.goal : undefined;
          current = this.createTurn(`目标续跑 · 第 ${round}/${maxRounds} 轮`, undefined, ts, "goal_continue");
          current.goalMeta = { round, maxRounds, ...(goal ? { goal } : {}) };
          current.status = "completed";
          current.completedAt = ts;
          this.turns.push(current);
          continue;
        }
        if (msg.customType === GOAL_NOTICE_CUSTOM_TYPE) {
          finalizePrevious();
          const noticeTurn = this.createTurn("目标模式", undefined, ts, "custom");
          noticeTurn.assistantText = extractTextContent(msg.content);
          noticeTurn.status = "completed";
          noticeTurn.completedAt = ts;
          recomputeStats(noticeTurn);
          this.turns.push(noticeTurn);
          current = null;
          continue;
        }
        if (msg.customType === EXPORT_CUSTOM_TYPE) {
          finalizePrevious();
          const details = msg.details && typeof msg.details === "object" ? (msg.details as Record<string, unknown>) : {};
          const rawPrompt = details.save
            ? `/export --raw --save${typeof details.savePath === "string" && details.savePath ? ` ${details.savePath}` : ""}`
            : "/export --raw";
          const exportTurn = this.createTurn(rawPrompt, undefined, ts, "command");
          exportTurn.assistantText = extractTextContent(msg.content);
          exportTurn.exportMeta = {
            mode: details.mode === "handoff" ? "handoff" : "raw",
            ...(typeof details.filename === "string" ? { filename: details.filename } : {})
          };
          exportTurn.status = "completed";
          exportTurn.completedAt = ts;
          recomputeStats(exportTurn);
          this.turns.push(exportTurn);
          current = null;
          continue;
        }
        if (msg.display === false) continue;
        if (msg.customType === "pi-studio-image-result") {
          if (current) this.addExtraGeneratedImages(current, msg.details);
          continue;
        }
        if (msg.customType === "pi-studio-image") {
          finalizePrevious();
          const image = this.imageCommandTurn(msg, ts);
          if (current?.userMessage.text === image.userMessage.text && !current.assistantText && !current.toolCalls.length) {
            this.turns.pop();
          }
          this.turns.push(image);
          current = null;
          continue;
        }
        if (!current) {
          current = this.createTurn("扩展消息", undefined, ts, "custom");
          current.status = "completed";
          current.completedAt = ts;
          this.turns.push(current);
        }
        const text = extractTextContent(msg.content);
        if (text) {
          current.assistantText = current.assistantText ? `${current.assistantText}\n\n${text}` : text;
        }
        recomputeStats(current);
        continue;
      }

      if (role === "bashExecution") {
        if (!current) {
          current = this.createTurn(`$ ${String(msg.command || "")}`, undefined, ts, "command");
          current.status = "completed";
          this.turns.push(current);
        }
        const toolCallId = `bash_${ts}_${current.toolCalls.length}`;
        const rawOut = typeof msg.output === "string" ? msg.output : "";
        this.storeToolResult(current, toolCallId, "bash", { command: msg.command }, rawOut, Boolean(msg.cancelled || (msg.exitCode && msg.exitCode !== 0)),
          undefined, {exitCode:msg.exitCode, truncated:msg.truncated}, typeof msg.timestamp === "number" ? msg.timestamp : -Infinity);
        recomputeStats(current);
        continue;
      }

      if (role === "assistant") {
        if (!current) {
          current = this.createTurn("(续接记录)", undefined, ts, "user");
          current.status = "completed";
          this.turns.push(current);
        }
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        let firstText = true;
        for (const block of blocks) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string" && b.text) {
            if (firstText && current.assistantText && !current.assistantText.endsWith("\n")) {
              current.assistantText += "\n\n";
            }
            current.assistantText += b.text;
            firstText = false;
          } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim() && !b.redacted) {
            current.thinkingBlocks.push({
              index: current.thinkingBlocks.length,
              text: b.thinking,
              position: { offset: current.assistantText.length, order: current.thinkingBlocks.length + current.toolCalls.length }
            });
          } else if (b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string") {
            this.addToolCall(current, b.id, b.name, b.arguments, "completed");
          }
        }
        const { output: histOut, reasoning: histReas } = extractUsageNumbers(msg.usage);
        this.trackReply(current, msg, histOut, histReas);
        if (histOut > 0) {
          const prevMetrics: TurnMetrics = current.metrics ?? {
            outputTokens: 0,
            llmCallCount: 0
          };
          const nextReasoning = (prevMetrics.reasoningTokens ?? 0) + histReas;
          current.metrics = {
            ...prevMetrics,
            outputTokens: prevMetrics.outputTokens + histOut,
            ...(nextReasoning > 0 ? { reasoningTokens: nextReasoning } : {}),
            llmCallCount: prevMetrics.llmCallCount + 1
          };
        }
        const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : "stop";
        if (stopReason === "aborted") {
          current.status = "interrupted";
        } else if (stopReason === "error") {
          current.status = "error";
          current.errorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : undefined;
        } else {
          current.status = "completed";
        }
        recomputeStats(current);
        continue;
      }

      if (role === "toolResult") {
        if (!current) continue;
        const toolCallId = typeof msg.toolCallId === "string" ? msg.toolCallId : `tool_${ts}`;
        const toolName = typeof msg.toolName === "string" ? msg.toolName : "tool";
        const resultText = extractTextContent(msg.content);
        this.storeToolResult(
          current,
          toolCallId,
          toolName,
          undefined,
          resultText,
          Boolean(msg.isError),
          undefined,
          msg.details,
          typeof msg.timestamp === "number" ? msg.timestamp : -Infinity,
          msg.nestedCalls
        );
        recomputeStats(current);
      }
    }

    finalizePrevious();
  }

  private trackReply(turn: Turn, message: Record<string, unknown>, output: number, reasoning: number, configured?: CallModel): void {
    const model = replyModelInfo(message, configured);
    if (!model && output <= 0) return;
    const replies = this.repliesByTurn.get(turn) ?? [];
    // One missing input breakdown makes the whole turn's percentage unknown.
    if (!replies.length || turn.cacheUsage) turn.cacheUsage = addCacheUsage(turn.cacheUsage,message.usage);
    replies.push({ key: replyTimingKey(message, output), output, reasoning, model });
    this.repliesByTurn.set(turn, replies);
    if (model) {
      const models = [...(turn.modelsUsed ?? [])];
      addDistinctModel(models, model);
      turn.modelsUsed = models;
    }
  }

  private createTurn(
    text: string,
    images: ImageContent[] | undefined,
    timestamp: number,
    kind: NonNullable<Turn["userMessage"]["kind"]> = "user"
  ): Turn {
    const turn: Turn = {
      id: `turn-${++this.turnSeq}`,
      userMessage: {
        text,
        images,
        timestamp,
        kind
      },
      status: "running",
      assistantText: "",
      thinkingBlocks: [],
      toolCalls: [],
      summaryLabel: "正在处理",
      liveStatusText: "正在思考",
      startedAt: timestamp,
      stats: {
        toolCallCount: 0,
        toolErrorCount: 0,
        thinkingBlockCount: 0
      }
    };
    return turn;
  }

  private addToolCall(turn: Turn, id: string, name: string, args: unknown, status: TurnToolCall["status"],
    offset = turn.assistantText.length) {
    // Some providers reuse IDs across assistant steps. Keep their original ID for
    // correlation and reserve a separate lookup key only when an ID collides.
    let outputKey = id;
    while (this.usedOutputKeys.has(outputKey)) outputKey = `${id}~${++this.toolKeySequence}`;
    this.usedOutputKeys.add(outputKey);
    const call: TurnToolCall = {
      toolCallId: id, ...(outputKey !== id && { outputKey }), toolName: name, status,
      argsPreview: formatArgsPreview(args), filePath: extractFilePath(args, this.literalPaths),
      position: { offset, order: turn.thinkingBlocks.length + turn.toolCalls.length },
      previewText: "", totalBytes: 0, bufferedBytes: 0, truncated: false, isError: false
    };
    turn.toolCalls.push(call);
    if (name === "write" && args && typeof args === "object" && typeof (args as Record<string, unknown>).content === "string") {
      const content = (args as Record<string, unknown>).content as string;
      const clipped = clipUtf8(content, 64 * 1024);
      this.writePreviews.set(call, {
        text: clipped.text,
        truncated: clipped.truncated,
        totalLines: countTextLines(content)
      });
    }
    const latest = this.callsByTurn.get(turn) ?? new Map<string, TurnToolCall>();
    latest.set(id, call);
    this.callsByTurn.set(turn, latest);
    return call;
  }

  private normalizeNestedCallsRecord(raw: unknown): { calls: NestedToolCallSummary[]; incomplete: boolean } | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const rec = raw as Record<string, unknown>;
    if (!Array.isArray(rec.calls) || rec.calls.length === 0) return undefined;
    const calls: NestedToolCallSummary[] = [];
    for (const item of rec.calls.slice(0, MAX_NESTED_TOOL_CALLS)) {
      if (!item || typeof item !== "object") continue;
      const entry = item as Record<string, unknown>;
      const id = typeof entry.id === "string" ? entry.id : "";
      const name = typeof entry.name === "string" ? entry.name : "";
      if (!id || !name) continue;
      const status: NestedToolCallSummary["status"] =
        entry.status === "error" ? "error" : entry.status === "unfinished" ? "running" : "completed";
      const isError = status === "error";
      const argsObj = entry.arguments && typeof entry.arguments === "object" ? entry.arguments : undefined;
      const argsPreview = argsObj
        ? formatArgsPreview(argsObj)
        : typeof entry.argumentsBytes === "number" && Number.isFinite(entry.argumentsBytes)
          ? `(${Math.round(entry.argumentsBytes)} bytes)`
          : "";
      const filePath = extractFilePath(argsObj, this.literalPaths);
      const durationMs = typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs) ? entry.durationMs : undefined;
      const errorMessage = typeof entry.error === "string" && entry.error.trim() ? entry.error.trim().slice(0, 300) : undefined;
      const writeLines =
        status === "completed" &&
        name === "write" &&
        argsObj &&
        typeof (argsObj as Record<string, unknown>).content === "string"
          ? countTextLines((argsObj as Record<string, unknown>).content as string)
          : undefined;
      calls.push({
        toolCallId: id,
        toolName: name,
        argsPreview,
        ...(filePath ? { filePath } : {}),
        ...(status === "completed" && (name === "edit" || name === "write") && filePath
          ? { fileChange: recordedFileChange(name, undefined, writeLines) ?? {} }
          : {}),
        status,
        isError,
        ...(errorMessage ? { errorMessage } : {}),
        ...(durationMs !== undefined ? { durationMs } : {})
      });
    }
    if (calls.length === 0) return undefined;
    return { calls, incomplete: rec.complete === false };
  }

  private upsertNestedToolStart(
    turn: Turn,
    parentToolCallId: string,
    toolCallId: string,
    toolName: string,
    args: unknown
  ): NestedToolCallSummary | undefined {
    const parent = this.callsByTurn.get(turn)?.get(parentToolCallId);
    if (!parent) return undefined;
    const map = this.nestedByTurn.get(turn) ?? new Map<string, NestedToolCallSummary>();
    const existing = map.get(toolCallId);
    if (existing) return existing;
    const list = parent.nestedCalls ?? (parent.nestedCalls = []);
    if (list.length >= MAX_NESTED_TOOL_CALLS) {
      parent.nestedCallsIncomplete = true;
      return undefined;
    }
    const filePath = extractFilePath(args, this.literalPaths);
    const entry: NestedToolCallSummary = {
      toolCallId,
      toolName,
      argsPreview: formatArgsPreview(args),
      ...(filePath ? { filePath } : {}),
      status: "running",
      isError: false,
      startedAt: this.nowMs()
    };
    list.push(entry);
    map.set(toolCallId, entry);
    this.nestedByTurn.set(turn, map);
    return entry;
  }

  private finishNestedToolCall(
    turn: Turn,
    parentToolCallId: string,
    toolCallId: string,
    toolName: string,
    args: unknown,
    resultText: string,
    isError: boolean,
    durationMs?: number,
    details?: unknown
  ): void {
    const entry =
      this.nestedByTurn.get(turn)?.get(toolCallId) ??
      this.upsertNestedToolStart(turn, parentToolCallId, toolCallId, toolName, args);
    if (!entry) return;
    entry.status = isError ? "error" : "completed";
    entry.isError = isError;
    const completedAt = this.nowMs();
    entry.completedAt = completedAt;
    if (durationMs !== undefined && Number.isFinite(durationMs)) {
      entry.durationMs = durationMs;
    } else if (entry.startedAt !== undefined) {
      entry.durationMs = Math.max(0, Math.round(completedAt - entry.startedAt));
    }
    if (isError && resultText.trim()) {
      entry.errorMessage = resultText.trim().split(/\r?\n/)[0]!.slice(0, 300);
    }
    if (!isError && entry.filePath && (toolName === "edit" || toolName === "write")) {
      const diff = details && typeof details === "object" && "diff" in details && typeof (details as Record<string, unknown>).diff === "string"
        ? ((details as Record<string, unknown>).diff as string)
        : undefined;
      const writeLines =
        toolName === "write" && args && typeof args === "object" && typeof (args as Record<string, unknown>).content === "string"
          ? countTextLines((args as Record<string, unknown>).content as string)
          : undefined;
      entry.fileChange = recordedFileChange(toolName, diff, writeLines);
    }
  }

  private storeToolResult(
    turn: Turn,
    toolCallId: string,
    toolName: string,
    args: unknown,
    rawText: string,
    isError: boolean,
    durationMs?: number,
    details?: unknown,
    recordedAt?: number,
    rawNestedCalls?: unknown
  ): void {
    const buffered = clipUtf8(rawText, MAX_TOOL_BUFFER_BYTES);
    const preview = clipUtf8(buffered.text, PREVIEW_BYTES);
    const tc = this.callsByTurn.get(turn)?.get(toolCallId)
      ?? this.addToolCall(turn, toolCallId, toolName, args, "running");
    this.toolOutputs.set(tc.outputKey ?? tc.toolCallId, {
      fullBuffered: buffered.text, totalBytes: buffered.totalBytes, truncated: buffered.truncated
    });
    tc.status = isError ? "error" : "completed";
    tc.previewText = preview.text;
    tc.totalBytes = buffered.totalBytes;
    tc.bufferedBytes = Buffer.byteLength(buffered.text, "utf8");
    tc.truncated = buffered.truncated;
    tc.isError = isError;
    if ((toolName === "bash" || toolName === "powershell") && details && typeof details === "object") {
      if ("exitCode" in details && typeof details.exitCode === "number" && Number.isSafeInteger(details.exitCode)) tc.exitCode = details.exitCode;
      if ("truncated" in details && details.truncated === true) tc.truncated = true;
    }
    if (toolName === "write" && !this.writePreviews.has(tc) && args && typeof args === "object"
      && typeof (args as Record<string, unknown>).content === "string") {
      const content = (args as Record<string, unknown>).content as string;
      const clipped = clipUtf8(content, 64 * 1024);
      this.writePreviews.set(tc, {
        text: clipped.text,
        truncated: clipped.truncated,
        totalLines: countTextLines(content)
      });
    }
    if (!isError && (toolName === "generate_image" || toolName.endsWith("_generate_image"))) {
      const outputs = imageOutputs(details);
      if (outputs.length > 0) {
        this.toolGeneratedImages.set(tc, outputs);
        this.rebuildTurnGeneratedImages(turn);
      }
    }
    if (toolName === "goal_complete" && !isError && details && typeof details === "object" && "goalAcceptance" in details) {
      const receipt = details.goalAcceptance as TurnToolCall["goalAcceptance"];
      const hasBrowser = receipt?.browserChecks && Number.isSafeInteger(receipt.browserChecks.total) && receipt.browserChecks.total > 0;
      if (receipt && [receipt.commands,receipt.manual,receipt.requirements].every(n => Number.isSafeInteger(n) && n >= 0) &&
          (receipt.commands + receipt.manual > 0 || hasBrowser)) {
        tc.goalAcceptance = {
          commands: receipt.commands,
          manual: receipt.manual,
          requirements: receipt.requirements,
          ...(hasBrowser ? { browserChecks: receipt.browserChecks } : {})
        };
        if ([receipt.reviewed,receipt.outside,receipt.repairs].every(n => typeof n==="number" && Number.isSafeInteger(n) && n>=0)) {
          Object.assign(tc.goalAcceptance,{reviewed:receipt.reviewed,outside:receipt.outside,repairs:receipt.repairs,partial:receipt.partial===true});
        }
      }
    }
    if (toolName === "browser_verify" && details && typeof details === "object" && "browserVerify" in details) {
      const bv = (details as Record<string, unknown>).browserVerify as TurnToolCall["browserVerify"];
      if (bv && typeof bv.id === "string" && typeof bv.origin === "string" && typeof bv.passed === "boolean") {
        tc.browserVerify = bv;
      }
    }
    if (toolName === "bash" && details && typeof details === "object" && "osSandbox" in details) {
      const sb = (details as Record<string, unknown>).osSandbox as TurnToolCall["osSandbox"];
      if (sb && typeof sb.sandboxed === "boolean" && typeof sb.engine === "string") {
        tc.osSandbox = sb;
      }
    }
    if (toolName === "ask_question" && details && typeof details === "object" && "askQuestion" in details) {
      const aq = normalizeAskQuestionSummary((details as Record<string, unknown>).askQuestion);
      if (aq) tc.askQuestion = aq;
    }
    if (
      (toolName === "run_subagent" || toolName === "run_subagents" || toolName === "message_subagent") &&
      details &&
      typeof details === "object" &&
      Array.isArray((details as Record<string, unknown>).runs)
    ) {
      const rawRuns = (details as Record<string, unknown>).runs as unknown[];
      for (const [index,item] of rawRuns.entries()) {
        if (!item || typeof item !== "object") continue;
        const r = item as Record<string, unknown>;
        if (typeof r.runId !== "string" || typeof r.role !== "string") continue;
        const summary: SubagentRunSummary = {
          runId: r.runId,
          batchId: typeof r.batchId === "string" ? r.batchId : "batch",
          turnId: turn.id,
          role: r.role,
          ...(r.status === "cancelled" && r.skipped === true ? {skipped:true} : {}),
          ...(r.taskNumber === index+1 && index < MAX_SUBAGENT_TASKS ? {taskNumber:index+1,
            ...(validPredecessors(r.dependsOn,index) ? {dependsOn:r.dependsOn} : {})
          } : {}),
          ...(typeof r.roleDescription === "string" ? { roleDescription: r.roleDescription } : {}),
          task: typeof r.task === "string" ? r.task : "",
          ...(typeof r.model === "string" ? { model: r.model } : {}),
          ...(KNOWN_THINKING_LEVELS.has(r.thinking) ? { thinking: r.thinking as ThinkingLevel } : {}),
          ...(r.workspaceMode === "worktree" || r.workspaceMode === "inherit" ? { workspaceMode: r.workspaceMode } : {}),
          ...(typeof r.worktreeId === "string" ? { worktreeId: r.worktreeId } : {}),
          ...(typeof r.worktreeBranch === "string" ? { worktreeBranch: r.worktreeBranch } : {}),
          ...(typeof r.worktreePath === "string" ? { worktreePath: r.worktreePath } : {}),
          ...(r.resumable === true ? { resumable: true } : {}),
          ...(typeof r.turnCount === "number" && Number.isInteger(r.turnCount) ? { turnCount: r.turnCount } : {}),
          tools: Array.isArray(r.tools) ? r.tools.map(String) : [],
          status:
            r.status === "queued" ||
            r.status === "running" ||
            r.status === "completed" ||
            r.status === "error" ||
            r.status === "cancelled"
              ? r.status
              : isError
                ? "error"
                : "completed",
          startedAt: typeof r.startedAt === "number" ? r.startedAt : turn.startedAt,
          ...(typeof r.endedAt === "number" ? { endedAt: r.endedAt } : {}),
          ...(() => {
            const safeTool = typeof r.lastTool === "string" && r.lastTool.trim() ? r.lastTool.trim().slice(0, 48) : undefined;
            const shared = sanitizeSubagentToolTarget("write",r.sharedWriteTarget);
            const safeTarget = safeTool ? sanitizeSubagentToolTarget(safeTool, r.lastToolTarget) : undefined;
            return {
              ...(safeTool ? { lastTool: safeTool } : {}),
              ...(shared ? { sharedWriteTarget: shared } : {}),
              ...(safeTarget ? { lastToolTarget: safeTarget } : {})
            };
          })(),
          toolCount: typeof r.toolCount === "number" ? r.toolCount : 0,
          ...(typeof r.outputPreview === "string" ? { outputPreview: r.outputPreview } : {}),
          ...(() => {
            const safeError = sanitizeRestoredSubagentError(r.errorMessage);
            return safeError ? { errorMessage: safeError } : {};
          })()
        };
        const existingRuns = turn.subagentRuns ?? [];
        const idx = existingRuns.findIndex((x) => x.runId === summary.runId);
        if (idx >= 0) {
          existingRuns[idx] = { ...existingRuns[idx], ...summary };
          turn.subagentRuns = [...existingRuns];
        } else {
          turn.subagentRuns = [...existingRuns, summary];
        }
      }
    }
    if (durationMs !== undefined) tc.durationMs = durationMs;
    const hydratedNested = this.normalizeNestedCallsRecord(rawNestedCalls);
    if (hydratedNested) {
      const existingById = new Map((tc.nestedCalls ?? []).map((n) => [n.toolCallId, n]));
      const merged = hydratedNested.calls.map((nc) => {
        const prev = existingById.get(nc.toolCallId);
        if (!prev) return nc;
        return {
          ...nc,
          ...(prev.fileChange?.lines ? { fileChange: prev.fileChange } : {}),
          ...(prev.startedAt !== undefined ? { startedAt: prev.startedAt } : {}),
          ...(prev.completedAt !== undefined ? { completedAt: prev.completedAt } : {})
        };
      });
      tc.nestedCalls = merged;
      if (hydratedNested.incomplete) tc.nestedCallsIncomplete = true;
      const map = this.nestedByTurn.get(turn) ?? new Map<string, NestedToolCallSummary>();
      for (const nc of merged) map.set(nc.toolCallId, nc);
      this.nestedByTurn.set(turn, map);
    }
    if (recordedAt === undefined) tc.recordedAt = Date.now();
    else if (Number.isFinite(recordedAt) && recordedAt > 0) tc.recordedAt = recordedAt;
    if (recordedAt === undefined) {
      const completedAt = this.nowMs();
      tc.completedAt = completedAt;
      if (tc.startedAt === undefined && durationMs !== undefined && Number.isFinite(durationMs)) {
        tc.startedAt = Math.max(0, completedAt - Math.max(0, durationMs));
      } else if (durationMs === undefined && tc.startedAt !== undefined) {
        tc.durationMs = Math.max(0, completedAt - tc.startedAt);
      }
    }
    const diff = details && typeof details === "object" && "diff" in details && typeof details.diff === "string"
      ? details.diff : undefined;
    tc.fileChange = !isError && tc.filePath
      ? recordedFileChange(tc.toolName, diff, this.writePreviews.get(tc)?.totalLines)
      : undefined;
    if (tc.fileChange && tc.filePath) {
      // Historical results contain only the supplied path. Live results can also
      // identify aliases without exposing their resolved filesystem paths.
      const resolved = recordedAt === undefined ? this.resolveEditTarget?.(tc.filePath) : undefined;
      const initial = this.startedEditTargets.get(tc);
      const target = initial === resolved || tc.toolName === "write" ? resolved : undefined;
      if (target) {
        const paths = this.pathsByTarget.get(turn) ?? new Map<string, string>();
        const key = workspacePathKey(target);
        const first = paths.get(key);
        if (first && first !== tc.filePath) tc.fileChange.groupPath = first;
        paths.set(key, first ?? tc.filePath);
        this.pathsByTarget.set(turn, paths);
      }
      if (tc.toolName === "write") {
        const wp = this.writePreviews.get(tc);
        if (wp) {
          wp.target = target;
          wp.recordedAt = recordedAt;
        }
      }
      if (tc.fileChange.lines && diff) {
        this.editPreviews.set(tc, { ...clipUtf8(diff, 32 * 1024), target, recordedAt });
      }
    }
    this.startedEditTargets.delete(tc);
  }

  /**
   * Create a turn immediately for locally handled extension commands (e.g. /fast)
   * where Pi returns disposition: "handled" and never emits agent_start/agent_settled.
   */
  recordHandledCommand(commandText: string, feedbackText: string, optimisticTurnId?: string): Turn {
    const now = Date.now();
    const active = this.getActiveTurn();
    const turn = active && active.id === optimisticTurnId ? active : this.createTurn(commandText, undefined, now, "command");
    turn.status = "completed";
    turn.completedAt = now;
    turn.assistantText = feedbackText;
    turn.liveStatusText = "";
    recomputeStats(turn);
    if (turn === active) {
      this.activeTurnId = null;
      this.awaitingOptimisticUserMessage = false;
    } else {
      this.turns.push(turn);
    }
    return turn;
  }

  /**
   * Ensure an active running turn exists when prompt() is started.
   */
  beginOptimisticTurn(promptText: string, images?: ImageContent[], kind: "user" | "command" = "user"): Turn {
    const existing = this.getActiveTurn();
    if (
      existing &&
      existing.status === "running" &&
      this.awaitingOptimisticUserMessage &&
      existing.userMessage.text === promptText
    ) {
      return existing;
    }
    const now = Date.now();
    const turn = this.createTurn(promptText, images, now, kind);
    if (kind === "command") {
      turn.liveStatusText = "正在生成图片";
      recomputeStats(turn);
    }
    this.turns.push(turn);
    this.activeTurnId = turn.id;
    this.awaitingOptimisticUserMessage = true;
    this.activeStepTiming = null;
    this.streamingTextBlocks.clear();
    this.currentThinking.clear();
    this.redactedThinking.clear();
    this.declaredToolOffsets.clear();
    this.completedTextPrefix = "";
    this.activeMessageHasFinalized = false;
    return turn;
  }

  recordHookEvent(event: TurnHookEvent): Turn | undefined {
    const turn = this.getActiveTurn() ?? this.turns.at(-1);
    if (!turn) return undefined;
    const prev = turn.hookEvents ?? [];
    if (prev.length >= 32) return turn;
    turn.hookEvents = [...prev, { ...event }];
    return turn;
  }

  upsertSubagentRun(turnId: string | undefined, run: SubagentRunSummary): Turn | undefined {
    const turn = turnId ? this.getTurnById(turnId) : this.getActiveTurn();
    if (!turn) return undefined;
    const prev = turn.subagentRuns ?? [];
    const idx = prev.findIndex((item) => item.runId === run.runId);
    const nextRun: SubagentRunSummary = { ...run, turnId: turn.id };
    if (idx >= 0) {
      const nextList = [...prev];
      nextList[idx] = nextRun;
      turn.subagentRuns = nextList;
    } else {
      turn.subagentRuns = [...prev, nextRun];
    }
    return turn;
  }

  markWaitingInput(waiting: boolean, title?: string): Turn | undefined {
    const turn = this.getActiveTurn();
    if (!turn) return undefined;
    if (waiting) {
      this.timeWait(turn,"inputWaitMs");
      turn.status = "waiting_input";
      turn.liveStatusText = title ? `等待确认：${title}` : "等待确认输入";
    } else if (turn.status === "waiting_input") {
      this.timeWait(turn);
      turn.status = "running";
      turn.liveStatusText = "继续执行中";
    }
    recomputeStats(turn);
    return turn;
  }

  markProcessCrashed(message: string): Turn | undefined {
    const turn = this.getActiveTurn();
    if (!turn) return undefined;
    this.timeWait(turn);
    turn.status = "interrupted";
    turn.errorMessage = message;
    turn.liveStatusText = "";
    turn.completedAt = Date.now();
    recomputeStats(turn);
    this.activeTurnId = null;
    this.awaitingOptimisticUserMessage = false;
    this.activeStepTiming = null;
    return turn;
  }

  private finalizeActiveTurnForNext(): Turn | undefined {
    const active = this.getActiveTurn();
    if (!active || active.status !== "running") return undefined;
    active.status = "completed";
    active.completedAt = Date.now();
    active.liveStatusText = "";
    recomputeStats(active);
    return {
      ...active,
      thinkingBlocks: active.thinkingBlocks.map((b) => ({ ...b })),
      toolCalls: active.toolCalls.map((tc) => ({ ...tc })),
      stats: { ...active.stats },
      ...(active.metrics ? { metrics: { ...active.metrics } } : {})
    };
  }

  private activateNewTurn(turn: Turn): void {
    this.turns.push(turn);
    this.activeTurnId = turn.id;
    this.activeStepTiming = null;
    this.streamingTextBlocks.clear();
    this.currentThinking.clear();
    this.redactedThinking.clear();
    this.declaredToolOffsets.clear();
    this.completedTextPrefix = "";
    this.activeMessageHasFinalized = false;
  }

  /**
   * Process one Pi `JsonAgentSessionEvent`. Returns an optional incremental delta, updated turn,
   * and/or finalized previous turn when a mid-run steer/followUp starts a new turn.
   */
  applyPiEvent(event: Record<string, unknown>, configuredModel?: CallModel): {
    textDelta?: { turnId: string; delta: string };
    thinkingDelta?: { turnId: string; blockIndex: number; delta: string };
    updatedTurn?: Turn;
    finalizedTurn?: Turn;
  } {
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "message_start" && event.message && typeof event.message === "object") {
      const msg = event.message as Record<string, unknown>;
      if (msg.role === "user") {
        const cleanedText = extractDisplayedUserText(msg.content);
        const images = extractImagesContent(msg.content);
        const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
        const active = this.getActiveTurn();
        // Reuse optimistic turn for the current run even if Pi normalized/resized image metadata
        const canBindOptimistic =
          active &&
          active.status === "running" &&
          active.assistantText === "" &&
          active.toolCalls.length === 0 &&
          active.thinkingBlocks.length === 0 &&
          (this.awaitingOptimisticUserMessage || active.userMessage.text === cleanedText);
        if (canBindOptimistic) {
          this.awaitingOptimisticUserMessage = false;
          active.userMessage.timestamp = ts;
          active.startedAt = ts;
          if (!active.userMessage.text.trim() && cleanedText) {
            active.userMessage.text = cleanedText;
          }
          if (images?.length) {
            active.userMessage.images = images;
          }
          return { updatedTurn: active };
        }
        // New turn (e.g. from steer/followUp queued message)
        this.awaitingOptimisticUserMessage = false;
        const finalizedTurn = this.finalizeActiveTurnForNext();
        const turn = this.createTurn(cleanedText, images, ts, "user");
        const parsedExport = parseExportInvocation(cleanedText);
        if (parsedExport && !parsedExport.raw) {
          turn.exportMeta = { mode: "handoff" };
        }
        this.activateNewTurn(turn);
        return { finalizedTurn, updatedTurn: turn };
      }

      if (msg.role === "custom") {
        if (msg.customType === GOAL_CONTINUE_CUSTOM_TYPE) {
          const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
          const details = msg.details && typeof msg.details === "object" ? (msg.details as Record<string, unknown>) : {};
          const round = typeof details.round === "number" ? details.round : 2;
          const maxRounds = typeof details.maxRounds === "number" ? details.maxRounds : 20;
          const goal = typeof details.goal === "string" ? details.goal : undefined;
          const finalizedTurn = this.finalizeActiveTurnForNext();
          const turn = this.createTurn(`目标续跑 · 第 ${round}/${maxRounds} 轮`, undefined, ts, "goal_continue");
          turn.goalMeta = { round, maxRounds, ...(goal ? { goal } : {}) };
          this.awaitingOptimisticUserMessage = false;
          this.activateNewTurn(turn);
          return { finalizedTurn, updatedTurn: turn };
        }
      }

      if (msg.role === "assistant") {
        const turn = this.getActiveTurn() ?? this.beginOptimisticTurn("(恢复的运行)");
        this.awaitingOptimisticUserMessage = false;
        if (this.waits.get(turn)?.key === "retryWaitMs") this.timeWait(turn);
        this.activeStepTiming = {
          startMs: this.nowMs(),
          firstTokenMs: null,
          model: configuredModel
        };
        this.streamingTextBlocks.clear();
        this.currentThinking.clear();
        this.redactedThinking.clear();
        this.declaredToolOffsets.clear();
        this.completedTextPrefix = turn.assistantText;
        this.activeMessageHasFinalized = false;
        turn.liveStatusText = "正在生成回复";
        recomputeStats(turn);
        return { updatedTurn: turn };
      }
      return {};
    }

    if (type === "message_update" && event.assistantMessageEvent && typeof event.assistantMessageEvent === "object") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      const ame = event.assistantMessageEvent as Record<string, unknown>;
      const subType = typeof ame.type === "string" ? ame.type : "";
      const contentIndex = typeof ame.contentIndex === "number" ? ame.contentIndex : 0;
      const partial = ame.partial && typeof ame.partial === "object" && "content" in ame.partial
        && Array.isArray(ame.partial.content) ? ame.partial.content[contentIndex] : undefined;
      const redacted = Boolean(ame.redacted || partial?.redacted);

      if (subType.startsWith("thinking_") && redacted) {
        this.redactedThinking.add(contentIndex);
        const previous = this.currentThinking.get(contentIndex);
        if (previous) {
          this.currentThinking.delete(contentIndex);
          turn.thinkingBlocks = turn.thinkingBlocks.filter(block => block !== previous);
          recomputeStats(turn);
          return { updatedTurn: turn };
        }
        return {};
      }

      const isTokenArrival =
        (subType === "text_delta" && typeof ame.delta === "string" && ame.delta.length > 0) ||
        (subType === "thinking_delta" && typeof ame.delta === "string" && ame.delta.length > 0) ||
        (subType === "toolcall_delta" && typeof ame.delta === "string" && ame.delta.length > 0) ||
        subType === "toolcall_start";
      if (isTokenArrival && this.activeStepTiming?.firstTokenMs === null) {
        this.activeStepTiming.firstTokenMs = this.nowMs();
      }

      if (subType === "text_delta" && typeof ame.delta === "string") {
        const prev = this.streamingTextBlocks.get(contentIndex) ?? "";
        this.streamingTextBlocks.set(contentIndex, prev + ame.delta);
        const prefixSep = this.completedTextPrefix && !this.completedTextPrefix.endsWith("\n") ? "\n\n" : "";
        const combinedStream = Array.from(this.streamingTextBlocks.entries())
          .sort((a, b) => a[0] - b[0])
          .map((e) => e[1])
          .join("");
        turn.assistantText = this.completedTextPrefix
          ? `${this.completedTextPrefix}${prefixSep}${combinedStream}`
          : combinedStream;
        const statusChanged = turn.liveStatusText !== "正在输出正文";
        turn.liveStatusText = "正在输出正文";
        // Publish a new layout before streaming append-only text into it.
        if (statusChanged || prev === "" || contentIndex < Math.max(...this.streamingTextBlocks.keys())) {
          return { updatedTurn: turn };
        }
        return { textDelta: { turnId: turn.id, delta: ame.delta } };
      }

      if (subType === "text_end" && typeof ame.content === "string") {
        this.streamingTextBlocks.set(contentIndex, ame.content);
        const prefixSep = this.completedTextPrefix && !this.completedTextPrefix.endsWith("\n") ? "\n\n" : "";
        const combinedStream = Array.from(this.streamingTextBlocks.entries())
          .sort((a, b) => a[0] - b[0])
          .map((e) => e[1])
          .join("");
        turn.assistantText = this.completedTextPrefix
          ? `${this.completedTextPrefix}${prefixSep}${combinedStream}`
          : combinedStream;
        return { updatedTurn: turn };
      }

      if (subType === "thinking_start") {
        turn.liveStatusText = "正在思考";
        recomputeStats(turn);
        return { updatedTurn: turn };
      }

      if (subType === "thinking_delta" && typeof ame.delta === "string") {
        if (this.redactedThinking.has(contentIndex) || !ame.delta) return {};
        const block = this.currentThinking.get(contentIndex);
        if (block) {
          const firstVisibleText = turn.stats.thinkingBlockCount < turn.thinkingBlocks.length &&
            /\S/.test(ame.delta) && !block.text.trim();
          block.text += ame.delta;
          if (firstVisibleText) {
            recomputeStats(turn);
            return { updatedTurn: turn };
          }
          return { thinkingDelta: { turnId: turn.id, blockIndex: block.index, delta: ame.delta } };
        }
        this.upsertThinkingBlock(turn, contentIndex, ame.delta);
        return { updatedTurn: turn };
      }

      if (subType === "thinking_end" && typeof ame.content === "string") {
        if (!this.redactedThinking.has(contentIndex)) this.upsertThinkingBlock(turn, contentIndex, ame.content);
        return { updatedTurn: turn };
      }

      if (subType === "toolcall_start" && typeof ame.toolName === "string") {
        turn.liveStatusText = describeToolAction(ame.toolName);
        recomputeStats(turn);
        return { updatedTurn: turn };
      }

      return {};
    }

    if (type === "message_end" && event.message && typeof event.message === "object") {
      const msg = event.message as Record<string, unknown>;
      if (msg.role === "custom" && msg.customType === "pi-studio-image-result" && msg.display !== false) {
        const turn = this.getActiveTurn();
        return turn && this.addExtraGeneratedImages(turn, msg.details) ? { updatedTurn: turn } : {};
      }
      if (msg.role === "custom" && msg.customType === "pi-studio-image" && msg.display !== false) {
        const pending = this.isImageCommandRunning ? this.getActiveTurn() : undefined;
        const turn = this.imageCommandTurn(msg, typeof msg.timestamp === "number" ? msg.timestamp : Date.now(), pending);
        if (pending) {
          this.activeTurnId = null;
          this.awaitingOptimisticUserMessage = false;
        } else {
          this.turns.push(turn);
        }
        return { updatedTurn: turn };
      }
      if (msg.role === "custom" && msg.customType === GOAL_NOTICE_CUSTOM_TYPE && msg.display !== false) {
        const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
        const turn = this.createTurn("目标模式", undefined, ts, "custom");
        turn.assistantText = extractTextContent(msg.content);
        turn.status = "completed";
        turn.completedAt = ts;
        recomputeStats(turn);
        this.turns.push(turn);
        return { updatedTurn: turn };
      }
      if (msg.role === "custom" && msg.customType === EXPORT_CUSTOM_TYPE && msg.display !== false) {
        const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
        const details = msg.details && typeof msg.details === "object" ? (msg.details as Record<string, unknown>) : {};
        const rawPrompt = details.save
          ? `/export --raw --save${typeof details.savePath === "string" && details.savePath ? ` ${details.savePath}` : ""}`
          : "/export --raw";
        const exportTurn = this.createTurn(rawPrompt, undefined, ts, "command");
        exportTurn.assistantText = extractTextContent(msg.content);
        exportTurn.exportMeta = {
          mode: details.mode === "handoff" ? "handoff" : "raw",
          ...(typeof details.filename === "string" ? { filename: details.filename } : {})
        };
        exportTurn.status = "completed";
        exportTurn.completedAt = ts;
        recomputeStats(exportTurn);
        this.turns.push(exportTurn);
        return { updatedTurn: exportTurn };
      }
      if (msg.role !== "assistant") return {};
      const endMs = this.nowMs();
      const timing = this.activeStepTiming;
      this.activeStepTiming = null;
      const turn = this.getActiveTurn();
      if (!turn) return {};

      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const finalTexts: string[] = [];
      let offset = this.completedTextPrefix.length;
      const prefixSep = this.completedTextPrefix && !this.completedTextPrefix.endsWith("\n") ? "\n\n" : "";
      for (const [index, block] of blocks.entries()) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string" && b.text) {
          offset += b.text.length + (finalTexts.length ? 0 : prefixSep.length);
          finalTexts.push(b.text);
        } else if (b.type === "thinking" && (b.redacted || this.redactedThinking.has(index))) {
          const existing = this.currentThinking.get(index);
          if (existing) {
            turn.thinkingBlocks = turn.thinkingBlocks.filter((item) => item !== existing);
            this.currentThinking.delete(index);
          }
        } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
          this.upsertThinkingBlock(turn, index, b.thinking, offset);
        } else if (b.type === "toolCall" && typeof b.id === "string") {
          this.declaredToolOffsets.set(b.id, offset);
        }
      }

      if (finalTexts.length > 0 && !this.activeMessageHasFinalized) {
        const joined = finalTexts.join("");
        turn.assistantText = this.completedTextPrefix
          ? `${this.completedTextPrefix}${prefixSep}${joined}`
          : joined;
      }
      this.activeMessageHasFinalized = true;

      const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : "stop";
      if (stopReason === "error") {
        // An empty provider diagnostic still denotes a failed step. The UI supplies the localized fallback.
        turn.errorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : "";
      } else if (stopReason === "stop") {
        turn.errorMessage = undefined;
      }

      // Accumulate authoritative usage.output + pure decode timing (excluding TTFT and tool execution time)
      const { output: stepOutput, reasoning: stepReasoning } = extractUsageNumbers(msg.usage);
      this.trackReply(turn, msg, stepOutput, stepReasoning, timing?.model);
      if (stepOutput > 0) {
        const acc = this.turnTimingAccum.get(turn.id) ?? {
          outputTokens: 0,
          reasoningTokens: 0,
          decodeDurationMs: 0,
          llmDurationMs: 0,
          llmCallCount: 0
        };
        acc.outputTokens += stepOutput;
        acc.reasoningTokens += stepReasoning;
        acc.llmCallCount += 1;

        if (timing) {
          accumulateReplyTiming(acc, {
            llmMs: Math.max(0, endMs - timing.startMs),
            ttftMs: timing.firstTokenMs !== null ? Math.max(0, timing.firstTokenMs - timing.startMs) : undefined
          });
        }
        this.turnTimingAccum.set(turn.id, acc);
        turn.metrics = {
          outputTokens: acc.outputTokens,
          ...(acc.reasoningTokens > 0 ? { reasoningTokens: acc.reasoningTokens } : {}),
          ...timingMetrics(acc, acc.outputTokens),
          llmCallCount: acc.llmCallCount
        };
      }

      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "tool_execution_start") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      const toolCallId = String(event.toolCallId || "");
      const toolName = String(event.toolName || "tool");
      const args = event.args;
      const parentToolCallId = typeof event.parentToolCallId === "string" && event.parentToolCallId ? event.parentToolCallId : undefined;
      if (parentToolCallId) {
        this.upsertNestedToolStart(turn, parentToolCallId, toolCallId, toolName, args);
        turn.liveStatusText = `脚本执行 · ${describeToolAction(toolName, args)}`;
        return { updatedTurn: turn };
      }
      const previous = this.callsByTurn.get(turn)?.get(toolCallId);
      const call = previous?.status === "running" ? previous
        : this.addToolCall(turn, toolCallId, toolName, args, "running", this.declaredToolOffsets.get(toolCallId));
      if (call.startedAt === undefined) {
        call.startedAt = this.nowMs();
      }
      if (toolName === "edit" && call.filePath) {
        const target = this.resolveEditTarget?.(call.filePath);
        if (target) this.startedEditTargets.set(call, target);
      }
      turn.liveStatusText = describeToolAction(toolName, args);
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "tool_execution_update") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      if (typeof event.parentToolCallId === "string" && event.parentToolCallId) {
        return {};
      }
      const toolCallId = String(event.toolCallId || "");
      const tc = this.callsByTurn.get(turn)?.get(toolCallId);
      if (tc && event.partialResult && typeof event.partialResult === "object") {
        const partial = extractTextContent((event.partialResult as Record<string, unknown>).content);
        const clipped = clipUtf8(partial, PREVIEW_BYTES);
        tc.previewText = clipped.text;
        tc.totalBytes = clipped.totalBytes;
        tc.truncated = clipped.truncated;
        return { updatedTurn: turn };
      }
      return {};
    }

    if (type === "tool_execution_end") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      const toolCallId = String(event.toolCallId || "");
      const toolName = String(event.toolName || "tool");
      const isError = Boolean(event.isError);
      const durationMs = typeof event.durationMs === "number" ? event.durationMs : undefined;
      const resultObj = event.result && typeof event.result === "object" ? (event.result as Record<string, unknown>) : {};
      const resultText = extractTextContent(resultObj.content);
      const parentToolCallId = typeof event.parentToolCallId === "string" && event.parentToolCallId ? event.parentToolCallId : undefined;
      if (parentToolCallId) {
        this.finishNestedToolCall(turn, parentToolCallId, toolCallId, toolName, event.args, resultText, isError, durationMs, resultObj.details);
        turn.liveStatusText = "正在执行 Codemode 脚本";
        return { updatedTurn: turn };
      }
      this.storeToolResult(turn, toolCallId, toolName, event.args, resultText, isError, durationMs, resultObj.details, undefined, event.nestedCalls);
      turn.liveStatusText = "正在继续推理";
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "auto_retry_start") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      this.timeWait(turn,"retryWaitMs");
      turn.retryCount = (turn.retryCount ?? 0) + 1;
      const attempt = Number(event.attempt || 1);
      const maxAttempts = Number(event.maxAttempts || 3);
      turn.status = "running";
      turn.errorMessage = undefined;
      turn.liveStatusText = `遇到临时错误，正在第 ${attempt}/${maxAttempts} 次重试`;
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "compaction_start") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      turn.liveStatusText = "正在压缩上下文";
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "compaction_end") {
      const turn = this.getActiveTurn();
      if (!turn || turn.liveStatusText !== "正在压缩上下文") return {};
      turn.liveStatusText = "正在思考";
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "agent_settled") {
      this.awaitingOptimisticUserMessage = false;
      this.activeStepTiming = null;
      const turn = this.getActiveTurn();
      if (!turn) return {};
      this.timeWait(turn);
      const aborted = Boolean(event.aborted);
      if (aborted) {
        turn.status = "interrupted";
      } else if (turn.errorMessage !== undefined) {
        turn.status = "error";
      } else {
        turn.status = "completed";
      }
      turn.liveStatusText = "";
      turn.completedAt = Date.now();
      recomputeStats(turn);
      this.activeTurnId = null;
      return { updatedTurn: turn };
    }

    return {};
  }

  private upsertThinkingBlock(turn: Turn, contentIndex: number, text: string, offset?: number): void {
    const existing = this.currentThinking.get(contentIndex);
    if (existing) {
      existing.text = text;
      if (offset !== undefined) existing.position = { offset, order: existing.position!.order };
    } else {
      if (!text) return;
      // Removing a redacted block must not recycle an index still used by another block.
      let order = turn.thinkingBlocks.length + turn.toolCalls.length;
      for (const block of turn.thinkingBlocks) order = Math.max(order, block.index + 1);
      for (const call of turn.toolCalls) order = Math.max(order, (call.position?.order ?? -1) + 1);
      const block = { index: order, text, position: { offset: offset ?? turn.assistantText.length, order } };
      this.currentThinking.set(contentIndex, block);
      turn.thinkingBlocks.push(block);
    }
    recomputeStats(turn);
  }

  private addExtraGeneratedImages(turn: Turn, details: unknown): boolean {
    const outputs = imageOutputs(details);
    if (!outputs.length) return false;
    const prev = this.extraGeneratedImages.get(turn) ?? [];
    this.extraGeneratedImages.set(turn, [...new Set([...prev, ...outputs])]);
    return this.rebuildTurnGeneratedImages(turn);
  }

  private rebuildTurnGeneratedImages(turn: Turn): boolean {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const tc of turn.toolCalls) {
      const imgs = this.toolGeneratedImages.get(tc);
      if (!imgs) continue;
      for (const p of imgs) {
        if (!seen.has(p)) {
          seen.add(p);
          ordered.push(p);
        }
      }
    }
    const extras = this.extraGeneratedImages.get(turn);
    if (extras) {
      for (const p of extras) {
        if (!seen.has(p)) {
          seen.add(p);
          ordered.push(p);
        }
      }
    }
    if (!ordered.length) return false;
    turn.generatedImages = ordered;
    return true;
  }

  private imageCommandTurn(message: Record<string, unknown>, timestamp: number, pending?: Turn): Turn {
    const details = message.details && typeof message.details === "object" ? message.details as Record<string, unknown> : {};
    const prompt = typeof details.prompt === "string" ? details.prompt : "";
    const turn = pending ?? this.createTurn(prompt ? `/generate-image ${prompt}` : "/generate-image", undefined, timestamp, "command");
    turn.assistantText = extractTextContent(message.content);
    turn.generatedImages = imageOutputs(details);
    turn.liveStatusText = "";
    turn.completedAt = timestamp;
    turn.errorMessage = typeof details.imageError === "string" ? details.imageError : undefined;
    turn.status = details.imageAborted === true ? "interrupted" : turn.errorMessage !== undefined ? "error" : "completed";
    if (details.imageAborted === true) turn.assistantText = "图片生成已中断。";
    recomputeStats(turn);
    return turn;
  }

  /**
   * Aligns existing UI turns with Pi's authoritative active branch `entries` (`get_entries`) so
   * every persisted user turn carries its stable native `entryId` even after re-aggregation.
   */
  syncBranchEntries(
    entries: Array<Record<string, unknown>>,
    leafId: string | null,
    restoreFileChange?: (data: Record<string, unknown>) => TurnFileChangeSummary | undefined,
    syncUsage?: (entryId: string, usage?: Turn["taskUsage"]) => Turn["taskUsage"],
    changedTurns: Set<Turn> = new Set()
  ): boolean {
    if (!Array.isArray(entries) || entries.length === 0 || !leafId) {
      return false;
    }
    const byId = new Map<string, Record<string, unknown>>();
    const detailsByReplyId = new Map<string, ReplyDetails>();
    for (const entry of entries) {
      if (entry && typeof entry.id === "string") {
        byId.set(entry.id, entry);
      }
      if (entry?.type !== "custom" || entry.customType !== REPLY_TIMING_ENTRY ||
          !entry.data || typeof entry.data !== "object") continue;
      const { version, messageEntryId, llmMs, ttftMs, model, context } = entry.data as Record<string, unknown>;
      if (version !== 1 || typeof messageEntryId !== "string" || detailsByReplyId.has(messageEntryId) ||
          typeof llmMs !== "number" || !Number.isFinite(llmMs) || llmMs < 0 ||
          (ttftMs !== undefined && (typeof ttftMs !== "number" || !Number.isFinite(ttftMs) || ttftMs < 0 || ttftMs > llmMs))) continue;
      detailsByReplyId.set(messageEntryId, { llmMs, ttftMs, model: readReplyModelParameters(model), context: readContext(context) });
    }

    const branch: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    let cursor: string | null = leafId;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const entry = byId.get(cursor);
      if (!entry) break;
      branch.push(entry);
      cursor = typeof entry.parentId === "string" ? entry.parentId : null;
    }
    branch.reverse();
    const omittedIds = new Set<string>();
    for (const entry of branch) {
      if (entry.type !== "context_edit" || typeof entry.targetId !== "string") continue;
      if (entry.replacement === null) omittedIds.add(entry.targetId);
      else omittedIds.delete(entry.targetId);
    }

    type Timing = { startedAt?: number; completedAt?: number };
    type UserGroup = Timing & {
      userEntryId: string;
      lastEntryId: string;
      fileChanges?: Map<string, TurnFileChangeSummary>;
      invokedSkills?: string[];
    };
    const userGroups: UserGroup[] = [];
    const goalTimings: Timing[] = [];
    let timingGroup: Timing | undefined;
    let pendingWorkflowSkills: string[] | undefined;
    // Details are tied to the assistant entry, not its later metadata node. A
    // rewind to the reply itself can still recover them, but not a sibling's.
    const branchReplyDetails = new Map<string, ReplyDetails | undefined>();
    const omittedReplyKeys = new Set<string>();
    for (const entry of branch) {
      const id = typeof entry.id === "string" ? entry.id : "";
      if (!id) continue;
      const type = typeof entry.type === "string" ? entry.type : "";
      const msg = entry.message && typeof entry.message === "object" ? (entry.message as Record<string, unknown>) : null;
      if (type === "custom" && entry.customType === WORKFLOW_SKILLS_ENTRY && entry.data && typeof entry.data === "object") {
        const rawSkills = (entry.data as Record<string, unknown>).skills;
        if (Array.isArray(rawSkills)) {
          const clean = rawSkills
            .filter((s): s is string => typeof s === "string" && /^[A-Za-z0-9_.-]+$/.test(s.trim()))
            .map((s) => s.trim())
            .slice(0, 16);
          if (clean.length > 0) pendingWorkflowSkills = clean;
        }
        continue;
      }
      if (type === "message" && msg?.role === "user") {
        const group: UserGroup = {
          userEntryId: id, lastEntryId: id,
          startedAt: typeof msg.timestamp === "number" ? msg.timestamp : undefined,
          ...(pendingWorkflowSkills ? { invokedSkills: pendingWorkflowSkills } : {})
        };
        pendingWorkflowSkills = undefined;
        userGroups.push(group);
        timingGroup = group;
      } else if (type === "message") {
        if (msg?.role === "assistant" && (detailsByReplyId.size > 0 || omittedIds.size > 0)) {
          const key = replyTimingKey(msg, extractUsageNumbers(msg.usage).output);
          if (key !== undefined) {
            if (omittedIds.has(id)) omittedReplyKeys.add(key);
            else branchReplyDetails.set(key, branchReplyDetails.has(key) ? undefined : detailsByReplyId.get(id));
          }
        }
        if (omittedIds.has(id)) continue;
        const group = userGroups.at(-1);
        if (group) group.lastEntryId = id;
        // The message timestamp can be the start of generation. Pi stamps
        // the containing entry when the finished message is written.
        if (timingGroup && (msg?.role === "assistant" || msg?.role === "toolResult")
          && typeof entry.timestamp === "string") {
          const savedAt = Date.parse(entry.timestamp);
          if (savedAt >= (timingGroup.completedAt ?? timingGroup.startedAt ?? Infinity)) {
            timingGroup.completedAt = savedAt;
          }
        }
      } else if (type === "custom_message" && entry.customType === GOAL_CONTINUE_CUSTOM_TYPE) {
        timingGroup = { startedAt: typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : undefined };
        goalTimings.push(timingGroup);
      } else if (type === "compaction" || type === "branch_summary" || (type === "custom_message" &&
        (entry.customType === GOAL_NOTICE_CUSTOM_TYPE ||
          entry.customType === EXPORT_CUSTOM_TYPE || entry.customType === "pi-studio-image"))) {
        // These entries start or end separate visible rounds.
        timingGroup = undefined;
      } else if (restoreFileChange && type === "custom" && entry.customType === ACP_FILE_CHANGES_ENTRY && Array.isArray(entry.data)) {
        const group = userGroups.at(-1);
        if (!group) continue;
        group.fileChanges ??= new Map();
        for (const data of entry.data.slice(0, 200)) {
          if (!data || typeof data !== "object") continue;
          const summary = restoreFileChange(data);
          if (summary) group.fileChanges.set(summary.path, summary);
        }
      }
    }

    const userTurns = this.turns.filter((t) => {
      const k = t.userMessage.kind;
      return k === undefined || k === "user";
    });

    if (branchReplyDetails.size > 0 || omittedReplyKeys.size > 0) {
      for (const turn of this.turns) {
        const replies = this.repliesByTurn.get(turn);
        if (!replies?.length || turn.status === "running" || turn.status === "waiting_input") continue;
        const totals: TimingTotals = { decodeDurationMs: 0, llmDurationMs: 0 };
        const models: TurnModelInfo[] = [];
        let context: ContextReuse | undefined;
        let matched = 0;
        let removed = false;
        let outputTokens = 0;
        let reasoningTokens = 0;
        let llmCallCount = 0;
        for (const reply of replies) {
          if (reply.key !== undefined && omittedReplyKeys.has(reply.key) && !branchReplyDetails.has(reply.key)) {
            removed = true;
            continue;
          }
          const details = reply.key === undefined ? undefined : branchReplyDetails.get(reply.key);
          if (details?.context) {
            const sample = details.context;
            if (!context) context = {...sample};
            else {
              context.bytes += sample.bytes;
              context.repeats += sample.repeats;
              if (sample.readReferences) context.readReferences = (context.readReferences ?? 0) + sample.readReferences;
              context.comparisons += sample.comparisons;
              context.systemChanged ||= sample.systemChanged;
              context.toolsChanged ||= sample.toolsChanged;
              context.modelChanged ||= sample.modelChanged;
            }
          }
          if (reply.model) addDistinctModel(models, { ...reply.model, ...details?.model });
          if (reply.output <= 0) continue;
          outputTokens += reply.output;
          reasoningTokens += reply.reasoning;
          llmCallCount++;
          if (details) {
            accumulateReplyTiming(totals, details);
            matched++;
          }
        }
        if (removed && turn.cacheUsage) {
          delete turn.cacheUsage;
          changedTurns.add(turn);
        }
        if (!isDeepStrictEqual(turn.contextReuse,context)) {
          turn.contextReuse = context;
          changedTurns.add(turn);
        }
        const restoredModels = models.length ? models : undefined;
        if (!isDeepStrictEqual(turn.modelsUsed, restoredModels)) {
          turn.modelsUsed = restoredModels;
          changedTurns.add(turn);
        }
        // Keep live timing when no attempt was discarded and the stored timing is
        // incomplete. Never divide all output tokens by a subset of the call times.
        if (!removed && matched !== llmCallCount) continue;
        const restored = llmCallCount === 0 ? undefined : {
          outputTokens, llmCallCount,
          ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
          ...(matched === llmCallCount ? timingMetrics(totals, outputTokens) : {})
        };
        if (!isDeepStrictEqual(turn.metrics, restored)) {
          turn.metrics = restored;
          changedTurns.add(turn);
        }
      }
    }
    const restoreTiming = (turn: Turn, timing: Timing) => {
      if (turn.status === "running" || turn.status === "waiting_input" ||
        timing.startedAt !== turn.userMessage.timestamp || timing.completedAt === undefined ||
        timing.completedAt === turn.completedAt) return;
      turn.completedAt = timing.completedAt;
      changedTurns.add(turn);
    };
    const goalTurns = this.turns.filter(turn => turn.userMessage.kind === "goal_continue");
    if (goalTurns.length === goalTimings.length) {
      goalTurns.forEach((turn, index) => restoreTiming(turn, goalTimings[index]!));
    }
    const matchedCount = Math.min(userTurns.length, userGroups.length);
    const turnOffset = 0;
    const groupOffset = userGroups.length - matchedCount;
    for (let i = 0; i < matchedCount; i++) {
      const turn = userTurns[turnOffset + i]!;
      const group = userGroups[groupOffset + i]!;
      if (turn.userEntryId !== group.userEntryId || turn.assistantLeafEntryId !== group.lastEntryId) {
        if (turn.assistantLeafEntryId && turn.assistantLeafEntryId !== group.lastEntryId) delete turn.taskUsage;
        turn.userEntryId = group.userEntryId;
        turn.assistantLeafEntryId = group.lastEntryId;
        changedTurns.add(turn);
      }
      if (syncUsage && group.lastEntryId && turn.status !== "running" && turn.status !== "waiting_input") {
        const usage = syncUsage(group.lastEntryId, turn.taskUsage);
        if (usage && !turn.taskUsage) {
          turn.taskUsage = { ...usage };
          changedTurns.add(turn);
        }
      }
      restoreTiming(turn, group);
      if (!turn.fileChanges?.length && group.fileChanges?.size) {
        turn.fileChanges = [...group.fileChanges.values()];
        changedTurns.add(turn);
      }
      if (group.invokedSkills?.length && !isDeepStrictEqual(turn.userMessage.invokedSkills, group.invokedSkills)) {
        turn.userMessage.invokedSkills = group.invokedSkills;
        changedTurns.add(turn);
      }
    }
    return changedTurns.size > 0;
  }
}
