import type { RecordedEditTarget } from "./workspace-inspector.js";
import { join } from "node:path";
import { toolPath, windowsShellPath, workspacePathKey } from "../shared/workspace-path.js";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import type {
  ImageContent,
  Turn,
  TurnMetrics,
  TurnStatus,
  TurnThinkingBlock,
  TurnToolCall
} from "../shared/types.js";

const MAX_TOOL_BUFFER_BYTES = 256 * 1024;
const PREVIEW_BYTES = 4 * 1024;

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

function extractTextContent(content: unknown): string {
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
  return parts.join("\n");
}

function extractImagesContent(content: unknown): ImageContent[] | undefined {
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

function extractFilePath(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const p = (args as Record<string, unknown>).path;
  if (typeof p !== "string") return undefined;
  // Match the file argument syntax accepted by Pi's built-in file tools.
  const path = p.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/^@/, "");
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

/** Pi's display diff prefixes changed lines with a sign, a line number and a space. */
function recordedFileChange(tool: string, diff: string | undefined): TurnToolCall["fileChange"] {
  if (tool !== "edit" && tool !== "write") return undefined;
  if (tool === "edit" && diff) {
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
  private turns: Turn[] = [];
  private toolOutputs = new Map<string, { fullBuffered: string; totalBytes: number; truncated: boolean }>();
  private readonly pathsByTarget = new WeakMap<Turn, Map<string, string>>();
  private readonly callsByTurn = new WeakMap<Turn, Map<string, TurnToolCall>>();
  private readonly usedOutputKeys = new Set<string>();
  private toolKeySequence = 0;
  private readonly startedEditTargets = new WeakMap<TurnToolCall, string>();
  private readonly resolveEditTarget?: (path: string) => string | undefined;
  private readonly editPreviews = new WeakMap<TurnToolCall, {
    text: string; truncated: boolean; target?: string; recordedAt?: number
  }>();
  private turnSeq = 0;
  private activeTurnId: string | null = null;
  private awaitingOptimisticUserMessage = false;
  private activeStepTiming: { startMs: number; firstTokenMs: number | null; lastTokenMs: number | null } | null = null;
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
  private streamingThinkingBlocks = new Map<number, string>();
  private completedTextPrefix = "";
  private activeMessageHasFinalized = false;

  constructor(options?: { nowMs?: () => number; resolveEditTarget?: (path: string) => string | undefined }) {
    this.resolveEditTarget = options?.resolveEditTarget;
    this.nowMs = options?.nowMs ?? (() => performance.now());
  }

  get hasTurns(): boolean {
    return this.turns.length > 0;
  }

  getTurns(): Turn[] {
    return this.turns.map((t) => ({
      ...t,
      thinkingBlocks: t.thinkingBlocks.map((b) => ({ ...b })),
      toolCalls: t.toolCalls.map((tc) => ({ ...tc })),
      stats: { ...t.stats },
      ...(t.metrics ? { metrics: { ...t.metrics } } : {})
    }));
  }

  getActiveTurn(): Turn | undefined {
    if (!this.activeTurnId) return undefined;
    return this.turns.find((t) => t.id === this.activeTurnId);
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
        : preview?.recordedAt !== undefined && preview.recordedAt >= target.unchangedSince;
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
    this.streamingThinkingBlocks.clear();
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
        current = this.createTurn(
          stripPiImageDimensionNotes(extractTextContent(msg.content)),
          extractImagesContent(msg.content),
          ts,
          "user"
        );
        current.status = "completed";
        current.completedAt = ts;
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
        if (msg.display === false) continue;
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
        this.storeToolResult(current, toolCallId, "bash", { command: msg.command }, rawOut, Boolean(msg.exitCode && msg.exitCode !== 0));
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
        const textParts: string[] = [];
        for (const block of blocks) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string" && b.text) {
            textParts.push(b.text);
          } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim() && !b.redacted) {
            current.thinkingBlocks.push({
              index: current.thinkingBlocks.length,
              text: b.thinking
            });
          } else if (b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string") {
            this.addToolCall(current, b.id, b.name, b.arguments, "completed");
          }
        }
        if (textParts.length > 0) {
          const joined = textParts.join("");
          current.assistantText = current.assistantText ? `${current.assistantText}\n\n${joined}` : joined;
        }
        const { output: histOut, reasoning: histReas } = extractUsageNumbers(msg.usage);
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
        current.completedAt = ts;
        recomputeStats(current);
        continue;
      }

      if (role === "toolResult") {
        if (!current) continue;
        const toolCallId = typeof msg.toolCallId === "string" ? msg.toolCallId : `tool_${ts}`;
        const toolName = typeof msg.toolName === "string" ? msg.toolName : "tool";
        const resultText = extractTextContent(msg.content);
        this.storeToolResult(current, toolCallId, toolName, undefined, resultText, Boolean(msg.isError), undefined, msg.details, typeof msg.timestamp === "number" ? msg.timestamp : -Infinity);
        recomputeStats(current);
      }
    }

    finalizePrevious();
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

  private addToolCall(turn: Turn, id: string, name: string, args: unknown, status: TurnToolCall["status"]) {
    // Some providers reuse IDs across assistant steps. Keep their original ID for
    // correlation and reserve a separate lookup key only when an ID collides.
    let outputKey = id;
    while (this.usedOutputKeys.has(outputKey)) outputKey = `${id}~${++this.toolKeySequence}`;
    this.usedOutputKeys.add(outputKey);
    const call: TurnToolCall = {
      toolCallId: id, ...(outputKey !== id && { outputKey }), toolName: name, status,
      argsPreview: formatArgsPreview(args), filePath: extractFilePath(args),
      previewText: "", totalBytes: 0, bufferedBytes: 0, truncated: false, isError: false
    };
    turn.toolCalls.push(call);
    const latest = this.callsByTurn.get(turn) ?? new Map<string, TurnToolCall>();
    latest.set(id, call);
    this.callsByTurn.set(turn, latest);
    return call;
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
    recordedAt?: number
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
    if (durationMs !== undefined) tc.durationMs = durationMs;
    const diff = details && typeof details === "object" && "diff" in details && typeof details.diff === "string"
      ? details.diff : undefined;
    tc.fileChange = !isError && tc.filePath ? recordedFileChange(tc.toolName, diff) : undefined;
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
  recordHandledCommand(commandText: string, feedbackText: string): Turn {
    const now = Date.now();
    const turn = this.createTurn(commandText, undefined, now, "command");
    turn.status = "completed";
    turn.completedAt = now;
    turn.assistantText = feedbackText;
    turn.liveStatusText = "";
    recomputeStats(turn);
    this.turns.push(turn);
    return turn;
  }

  /**
   * Ensure an active running turn exists when prompt() is started.
   */
  beginOptimisticTurn(promptText: string, images?: ImageContent[]): Turn {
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
    const turn = this.createTurn(promptText, images, now, "user");
    this.turns.push(turn);
    this.activeTurnId = turn.id;
    this.awaitingOptimisticUserMessage = true;
    this.activeStepTiming = null;
    this.streamingTextBlocks.clear();
    this.streamingThinkingBlocks.clear();
    this.completedTextPrefix = "";
    this.activeMessageHasFinalized = false;
    return turn;
  }

  markWaitingInput(waiting: boolean, title?: string): Turn | undefined {
    const turn = this.getActiveTurn();
    if (!turn) return undefined;
    if (waiting) {
      turn.status = "waiting_input";
      turn.liveStatusText = title ? `等待确认：${title}` : "等待确认输入";
    } else if (turn.status === "waiting_input") {
      turn.status = "running";
      turn.liveStatusText = "继续执行中";
    }
    recomputeStats(turn);
    return turn;
  }

  markProcessCrashed(message: string): Turn | undefined {
    const turn = this.getActiveTurn();
    if (!turn) return undefined;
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

  /**
   * Process one Pi `JsonAgentSessionEvent`. Returns an optional incremental delta, updated turn,
   * and/or finalized previous turn when a mid-run steer/followUp starts a new turn.
   */
  applyPiEvent(event: Record<string, unknown>): {
    textDelta?: { turnId: string; delta: string };
    updatedTurn?: Turn;
    finalizedTurn?: Turn;
  } {
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "message_start" && event.message && typeof event.message === "object") {
      const msg = event.message as Record<string, unknown>;
      if (msg.role === "user") {
        const cleanedText = stripPiImageDimensionNotes(extractTextContent(msg.content));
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
        let finalizedTurn: Turn | undefined;
        if (active && active.status === "running") {
          active.status = "completed";
          active.completedAt = Date.now();
          active.liveStatusText = "";
          recomputeStats(active);
          finalizedTurn = {
            ...active,
            thinkingBlocks: active.thinkingBlocks.map((b) => ({ ...b })),
            toolCalls: active.toolCalls.map((tc) => ({ ...tc })),
            stats: { ...active.stats },
            ...(active.metrics ? { metrics: { ...active.metrics } } : {})
          };
        }
        const turn = this.createTurn(cleanedText, images, ts, "user");
        this.turns.push(turn);
        this.activeTurnId = turn.id;
        this.activeStepTiming = null;
        this.streamingTextBlocks.clear();
        this.streamingThinkingBlocks.clear();
        this.completedTextPrefix = "";
        this.activeMessageHasFinalized = false;
        return { finalizedTurn, updatedTurn: turn };
      }

      if (msg.role === "assistant") {
        this.awaitingOptimisticUserMessage = false;
        this.activeStepTiming = {
          startMs: this.nowMs(),
          firstTokenMs: null,
          lastTokenMs: null
        };
        const turn = this.getActiveTurn() ?? this.beginOptimisticTurn("(恢复的运行)");
        this.awaitingOptimisticUserMessage = false;
        this.streamingTextBlocks.clear();
        this.streamingThinkingBlocks.clear();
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

      const isTokenArrival =
        (subType === "text_delta" && typeof ame.delta === "string" && ame.delta.length > 0) ||
        (subType === "thinking_delta" && typeof ame.delta === "string" && ame.delta.length > 0) ||
        (subType === "toolcall_delta" && typeof ame.delta === "string" && ame.delta.length > 0) ||
        subType === "toolcall_start";
      if (isTokenArrival && this.activeStepTiming) {
        const now = this.nowMs();
        if (this.activeStepTiming.firstTokenMs === null) {
          this.activeStepTiming.firstTokenMs = now;
        }
        this.activeStepTiming.lastTokenMs = now;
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
        turn.liveStatusText = "正在输出正文";
        // If this is the first char after a prefix, we emit full upsert once; otherwise delta
        if (prefixSep && prev === "" && this.streamingTextBlocks.size === 1) {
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
        const next = (this.streamingThinkingBlocks.get(contentIndex) ?? "") + ame.delta;
        this.streamingThinkingBlocks.set(contentIndex, next);
        this.upsertThinkingBlock(turn, contentIndex, next);
        return { updatedTurn: turn };
      }

      if (subType === "thinking_end" && typeof ame.content === "string") {
        this.streamingThinkingBlocks.set(contentIndex, ame.content);
        this.upsertThinkingBlock(turn, contentIndex, ame.content);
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
      if (msg.role !== "assistant") return {};
      const endMs = this.nowMs();
      const timing = this.activeStepTiming;
      this.activeStepTiming = null;
      const turn = this.getActiveTurn();
      if (!turn) return {};

      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const finalTexts: string[] = [];
      for (const block of blocks) {
        if (!block || typeof block !== "object") continue;
        const b = block as Record<string, unknown>;
        if (b.type === "text" && typeof b.text === "string" && b.text) {
          finalTexts.push(b.text);
        } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim() && !b.redacted) {
          if (!turn.thinkingBlocks.some((tb) => tb.text === b.thinking)) {
            turn.thinkingBlocks.push({
              index: turn.thinkingBlocks.length,
              text: b.thinking
            });
          }
        }
      }

      if (finalTexts.length > 0 && !this.activeMessageHasFinalized) {
        const joined = finalTexts.join("");
        const prefixSep = this.completedTextPrefix && !this.completedTextPrefix.endsWith("\n") ? "\n\n" : "";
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
          const stepLlmMs = Math.max(0, endMs - timing.startMs);
          if (acc.ttftMs === undefined && timing.firstTokenMs !== null) {
            acc.ttftMs = Math.round(Math.max(0, timing.firstTokenMs - timing.startMs));
          }
          const rawDecodeMs =
            timing.firstTokenMs !== null ? Math.max(0, endMs - timing.firstTokenMs) : 0;
          const effectiveDecodeMs =
            rawDecodeMs >= 50 ? rawDecodeMs : stepLlmMs >= 50 ? stepLlmMs : 0;
          acc.decodeDurationMs += effectiveDecodeMs;
          acc.llmDurationMs += stepLlmMs >= 50 ? stepLlmMs : effectiveDecodeMs;
        }
        this.turnTimingAccum.set(turn.id, acc);

        const decodeTps =
          acc.decodeDurationMs >= 50
            ? Number((acc.outputTokens / (acc.decodeDurationMs / 1000)).toFixed(1))
            : undefined;
        const e2eTps =
          acc.llmDurationMs >= 50
            ? Number((acc.outputTokens / (acc.llmDurationMs / 1000)).toFixed(1))
            : undefined;

        turn.metrics = {
          outputTokens: acc.outputTokens,
          ...(acc.reasoningTokens > 0 ? { reasoningTokens: acc.reasoningTokens } : {}),
          ...(decodeTps !== undefined ? { decodeTps } : {}),
          ...(e2eTps !== undefined ? { e2eTps } : {}),
          ...(acc.ttftMs !== undefined ? { ttftMs: acc.ttftMs } : {}),
          ...(acc.decodeDurationMs > 0 ? { decodeDurationMs: Math.round(acc.decodeDurationMs) } : {}),
          ...(acc.llmDurationMs > 0 ? { llmDurationMs: Math.round(acc.llmDurationMs) } : {}),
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
      const previous = this.callsByTurn.get(turn)?.get(toolCallId);
      const call = previous?.status === "running" ? previous : this.addToolCall(turn, toolCallId, toolName, args, "running");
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
      this.storeToolResult(turn, toolCallId, toolName, event.args, resultText, isError, durationMs, resultObj.details);
      turn.liveStatusText = "正在继续推理";
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "auto_retry_start") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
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

    if (type === "agent_settled") {
      this.awaitingOptimisticUserMessage = false;
      this.activeStepTiming = null;
      const turn = this.getActiveTurn();
      if (!turn) return {};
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

  private upsertThinkingBlock(turn: Turn, contentIndex: number, text: string): void {
    if (!text.trim()) return;
    const existing = turn.thinkingBlocks.find((b) => b.index === contentIndex);
    if (existing) {
      existing.text = text;
    } else {
      turn.thinkingBlocks.push({ index: contentIndex, text });
    }
    recomputeStats(turn);
  }
}
