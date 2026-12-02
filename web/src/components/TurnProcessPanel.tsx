import { useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { fetchToolOutputSlice } from "../lib/api";

interface TurnProcessPanelProps {
  sessionKey: string;
  turn: Turn;
  onOpenFile?: (filePath: string) => void;
}

export function TurnProcessPanel({ sessionKey, turn, onOpenFile }: TurnProcessPanelProps) {
  const [expandedOutputs, setExpandedOutputs] = useState<Record<string, { text: string; nextOffset: number; hasMore: boolean; loading: boolean }>>({});

  const hasProcessData =
    turn.thinkingBlocks.length > 0 ||
    turn.toolCalls.length > 0 ||
    turn.status === "running" ||
    turn.status === "waiting_input";

  if (!hasProcessData && turn.userMessage.kind === "command") {
    return null;
  }

  const loadMoreOutput = async (toolCallId: string) => {
    const existing = expandedOutputs[toolCallId];
    const offset = existing ? existing.nextOffset : 4096;
    setExpandedOutputs((prev) => ({
      ...prev,
      [toolCallId]: {
        text: existing?.text ?? "",
        nextOffset: offset,
        hasMore: existing?.hasMore ?? true,
        loading: true
      }
    }));
    try {
      const slice = await fetchToolOutputSlice(sessionKey, toolCallId, offset, 16384);
      setExpandedOutputs((prev) => {
        const currentText = prev[toolCallId]?.text ?? "";
        return {
          ...prev,
          [toolCallId]: {
            text: currentText ? `${currentText}${slice.chunk}` : slice.chunk,
            nextOffset: slice.nextOffset,
            hasMore: slice.hasMore,
            loading: false
          }
        };
      });
    } catch {
      setExpandedOutputs((prev) => ({
        ...prev,
        [toolCallId]: {
          text: existing?.text ?? "",
          nextOffset: offset,
          hasMore: false,
          loading: false
        }
      }));
    }
  };

  return (
    <details class="process-details">
      <summary class="process-summary">
        <span>过程 · {turn.summaryLabel}</span>
      </summary>

      <div class="process-body">
        {turn.thinkingBlocks.length > 0 ? (
          <div>
            <div class="field-label" style={{ marginBottom: "4px" }}>
              思考摘要（来自 Pi 模型输出）
            </div>
            {turn.thinkingBlocks.map((tb) => (
              <div key={tb.index} class="process-thinking">
                {tb.text}
              </div>
            ))}
          </div>
        ) : null}

        {turn.toolCalls.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div class="field-label">
              工具调用记录（共 {turn.stats.toolCallCount} 次{turn.stats.toolErrorCount > 0 ? `，${turn.stats.toolErrorCount} 次出错` : ""}）
            </div>
            {turn.toolCalls.map((tc) => {
              const extra = expandedOutputs[tc.toolCallId];
              const displayOutput = extra ? `${tc.previewText}${extra.text}` : tc.previewText;
              const shownBytes = tc.previewText ? (extra ? 4096 + extra.text.length : tc.previewText.length) : 0;
              const moreAvailableInBuffer =
                tc.bufferedBytes > 4096 && (!extra || extra.hasMore);

              return (
                <div key={tc.toolCallId} class="tool-item">
                  <div class="tool-item-head">
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                      <span class="tool-name">{tc.toolName}</span>
                      {tc.filePath && onOpenFile ? (
                        <button
                          type="button"
                          class="tool-file-link"
                          onClick={() => onOpenFile(tc.filePath!)}
                          title={`在右侧工作台预览 ${tc.filePath}`}
                        >
                          {tc.filePath}
                        </button>
                      ) : tc.argsPreview ? (
                        <span class="tool-args" title={tc.argsPreview}>
                          {tc.argsPreview}
                        </span>
                      ) : null}
                    </div>
                    <span style={{ fontSize: "12px", color: tc.isError ? "var(--danger)" : "var(--text-muted)", flexShrink: 0 }}>
                      {tc.status === "running"
                        ? "执行中…"
                        : tc.isError
                          ? "出错"
                          : tc.durationMs !== undefined
                            ? `完成 (${tc.durationMs}ms)`
                            : "完成"}
                    </span>
                  </div>

                  {displayOutput ? (
                    <pre class="tool-output-pre">{displayOutput}</pre>
                  ) : null}

                  {tc.bufferedBytes > 4096 || tc.truncated ? (
                    <div class="tool-truncation-bar">
                      <span>
                        已展示约 {Math.min(shownBytes, tc.bufferedBytes)} / 服务端缓存 {tc.bufferedBytes.toLocaleString()} 字节
                        {tc.truncated ? `（原始输出 ${tc.totalBytes.toLocaleString()} 字节，超限部分已截断）` : ""}
                      </span>
                      {moreAvailableInBuffer ? (
                        <button
                          type="button"
                          class="btn-secondary"
                          disabled={extra?.loading}
                          onClick={() => void loadMoreOutput(tc.toolCallId)}
                        >
                          {extra?.loading ? "加载中…" : "加载更多输出"}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {turn.thinkingBlocks.length === 0 && turn.toolCalls.length === 0 ? (
          <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
            {turn.status === "running" || turn.status === "waiting_input"
              ? turn.liveStatusText || "正在处理当前请求…"
              : "本轮未调用工具，也未返回思考摘要。"}
          </div>
        ) : null}
      </div>
    </details>
  );
}
