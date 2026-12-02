import { useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { fetchToolOutputSlice } from "../lib/api";

interface TurnProcessPanelProps {
  sessionKey: string;
  turn: Turn;
  onOpenFile?: (filePath: string) => void;
}

function formatDuration(startedAt: number, completedAt?: number): string {
  if (!completedAt || !startedAt || completedAt <= startedAt) return "";
  const sec = Math.max(1, Math.round((completedAt - startedAt) / 1000));
  if (sec < 60) return `用时 ${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `用时 ${min} 分 ${rem} 秒` : `用时 ${min} 分钟`;
}

export function TurnProcessPanel({ sessionKey, turn, onOpenFile }: TurnProcessPanelProps) {
  const [expandedOutputs, setExpandedOutputs] = useState<
    Record<string, { text: string; nextOffset: number; hasMore: boolean; loading: boolean }>
  >({});

  const hasProcessDetails = turn.thinkingBlocks.length > 0 || turn.toolCalls.length > 0;
  const isActive = turn.status === "running" || turn.status === "waiting_input";

  // Completely omit empty process panels for completed/direct text replies
  if (!hasProcessDetails && !isActive) {
    return null;
  }

  // While waiting/thinking before any tool call or thinking summary has arrived, render a clean live pulse line
  if (!hasProcessDetails && isActive) {
    return (
      <div class="process-live-line" role="status">
        <span class="status-dot running" aria-hidden="true" />
        <span>{turn.liveStatusText || "正在思考…"}</span>
      </div>
    );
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

  const durationText = isActive ? "" : formatDuration(turn.startedAt, turn.completedAt);
  const summaryParts: string[] = [];
  if (durationText) summaryParts.push(durationText);
  if (turn.stats.toolCallCount > 0) {
    summaryParts.push(
      `调用 ${turn.stats.toolCallCount} 次工具${
        turn.stats.toolErrorCount > 0 ? `（${turn.stats.toolErrorCount} 次出错）` : ""
      }`
    );
  }
  if (turn.thinkingBlocks.length > 0 && turn.stats.toolCallCount === 0) {
    summaryParts.push("含思考摘要");
  } else if (turn.thinkingBlocks.length > 0) {
    summaryParts.push("含思考");
  }
  if (isActive && turn.liveStatusText) {
    summaryParts.unshift(turn.liveStatusText);
  }

  const summaryText = summaryParts.join(" · ") || turn.summaryLabel || "查看执行过程";

  return (
    <details class="process-details">
      <summary class="process-summary">
        {isActive ? <span class="status-dot running" aria-hidden="true" /> : null}
        <span class="process-summary-label">{summaryText}</span>
        <span class="process-summary-chevron" aria-hidden="true">›</span>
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
      </div>
    </details>
  );
}
