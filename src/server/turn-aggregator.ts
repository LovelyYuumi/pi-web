import type {
  ImageContent,
  Turn,
  TurnStatus,
  TurnThinkingBlock,
  TurnToolCall
} from "../shared/types.js";

const MAX_TOOL_BUFFER_BYTES = 256 * 1024;
const PREVIEW_BYTES = 4 * 1024;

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
  const trimmed = p.trim();
  return trimmed || undefined;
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
  private turns: Turn[] = [];
  private toolOutputs = new Map<string, { fullBuffered: string; totalBytes: number; truncated: boolean }>();
  private turnSeq = 0;
  private activeTurnId: string | null = null;
  private streamingTextBlocks = new Map<number, string>();
  private streamingThinkingBlocks = new Map<number, string>();
  private completedTextPrefix = "";
  private activeMessageHasFinalized = false;

  getTurns(): Turn[] {
    return this.turns.map((t) => ({
      ...t,
      thinkingBlocks: t.thinkingBlocks.map((b) => ({ ...b })),
      toolCalls: t.toolCalls.map((tc) => ({ ...tc })),
      stats: { ...t.stats }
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

  /**
   * Rebuild turns from authoritative Pi `get_messages` array (e.g., on session resume or crash recovery).
   */
  loadFromAgentMessages(messages: Array<Record<string, unknown>>): void {
    this.turns = [];
    this.toolOutputs.clear();
    this.activeTurnId = null;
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
          extractTextContent(msg.content),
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
            if (!current.toolCalls.some((tc) => tc.toolCallId === b.id)) {
              current.toolCalls.push({
                toolCallId: b.id,
                toolName: b.name,
                argsPreview: formatArgsPreview(b.arguments),
                filePath: extractFilePath(b.arguments),
                status: "completed",
                previewText: "",
                totalBytes: 0,
                bufferedBytes: 0,
                truncated: false,
                isError: false
              });
            }
          }
        }
        if (textParts.length > 0) {
          const joined = textParts.join("");
          current.assistantText = current.assistantText ? `${current.assistantText}\n\n${joined}` : joined;
        }
        const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : "stop";
        if (stopReason === "aborted") {
          current.status = "interrupted";
        } else if (stopReason === "error") {
          current.status = "error";
          current.errorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : "模型请求失败";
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
        this.storeToolResult(current, toolCallId, toolName, undefined, resultText, Boolean(msg.isError));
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

  private storeToolResult(
    turn: Turn,
    toolCallId: string,
    toolName: string,
    args: unknown,
    rawText: string,
    isError: boolean,
    durationMs?: number
  ): void {
    const buffered = clipUtf8(rawText, MAX_TOOL_BUFFER_BYTES);
    const preview = clipUtf8(buffered.text, PREVIEW_BYTES);
    this.toolOutputs.set(toolCallId, {
      fullBuffered: buffered.text,
      totalBytes: buffered.totalBytes,
      truncated: buffered.truncated
    });

    let tc = turn.toolCalls.find((x) => x.toolCallId === toolCallId);
    if (!tc) {
      tc = {
        toolCallId,
        toolName,
        argsPreview: formatArgsPreview(args),
        filePath: extractFilePath(args),
        status: isError ? "error" : "completed",
        previewText: preview.text,
        totalBytes: buffered.totalBytes,
        bufferedBytes: Buffer.byteLength(buffered.text, "utf8"),
        truncated: buffered.truncated,
        isError,
        durationMs
      };
      turn.toolCalls.push(tc);
    } else {
      tc.status = isError ? "error" : "completed";
      tc.previewText = preview.text;
      tc.totalBytes = buffered.totalBytes;
      tc.bufferedBytes = Buffer.byteLength(buffered.text, "utf8");
      tc.truncated = buffered.truncated;
      tc.isError = isError;
      if (durationMs !== undefined) tc.durationMs = durationMs;
    }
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
    if (existing && existing.userMessage.text === promptText && existing.status === "running") {
      return existing;
    }
    const now = Date.now();
    const turn = this.createTurn(promptText, images, now, "user");
    this.turns.push(turn);
    this.activeTurnId = turn.id;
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
    return turn;
  }

  /**
   * Process one Pi `JsonAgentSessionEvent`. Returns an optional incremental delta or updated turn.
   */
  applyPiEvent(event: Record<string, unknown>): {
    textDelta?: { turnId: string; delta: string };
    updatedTurn?: Turn;
  } {
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "message_start" && event.message && typeof event.message === "object") {
      const msg = event.message as Record<string, unknown>;
      if (msg.role === "user") {
        const text = extractTextContent(msg.content);
        const images = extractImagesContent(msg.content);
        const ts = typeof msg.timestamp === "number" ? msg.timestamp : Date.now();
        const active = this.getActiveTurn();
        // Reuse optimistic turn if it matches the first user message of the run
        if (active && active.status === "running" && active.assistantText === "" && active.toolCalls.length === 0 && active.userMessage.text === text) {
          active.userMessage.timestamp = ts;
          return { updatedTurn: active };
        }
        // New turn (e.g. from steer/followUp queued message)
        if (active && active.status === "running") {
          active.status = "completed";
          active.completedAt = Date.now();
          active.liveStatusText = "";
          recomputeStats(active);
        }
        const turn = this.createTurn(text, images, ts, "user");
        this.turns.push(turn);
        this.activeTurnId = turn.id;
        this.streamingTextBlocks.clear();
        this.streamingThinkingBlocks.clear();
        this.completedTextPrefix = "";
        this.activeMessageHasFinalized = false;
        return { updatedTurn: turn };
      }

      if (msg.role === "assistant") {
        const turn = this.getActiveTurn() ?? this.beginOptimisticTurn("(恢复的运行)");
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
        turn.errorMessage = typeof msg.errorMessage === "string" ? msg.errorMessage : "模型调用出错";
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
      if (!turn.toolCalls.some((tc) => tc.toolCallId === toolCallId)) {
        turn.toolCalls.push({
          toolCallId,
          toolName,
          argsPreview: formatArgsPreview(args),
          filePath: extractFilePath(args),
          status: "running",
          previewText: "",
          totalBytes: 0,
          bufferedBytes: 0,
          truncated: false,
          isError: false
        });
      }
      turn.liveStatusText = describeToolAction(toolName, args);
      recomputeStats(turn);
      return { updatedTurn: turn };
    }

    if (type === "tool_execution_update") {
      const turn = this.getActiveTurn();
      if (!turn) return {};
      const toolCallId = String(event.toolCallId || "");
      const tc = turn.toolCalls.find((x) => x.toolCallId === toolCallId);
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
      this.storeToolResult(turn, toolCallId, toolName, event.args, resultText, isError, durationMs);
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
      const turn = this.getActiveTurn();
      if (!turn) return {};
      const aborted = Boolean(event.aborted);
      if (aborted) {
        turn.status = "interrupted";
      } else if (turn.errorMessage && !turn.assistantText.trim()) {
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
