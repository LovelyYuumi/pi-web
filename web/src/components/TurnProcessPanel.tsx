import { uiText, serverText, currentLanguage } from "../lib/i18n";
import { useState } from "preact/hooks";
import { fetchToolOutputSlice } from "../lib/api";
import type { TurnActivity } from "../lib/turn-sequence";

interface TurnProcessPanelProps {
  sessionKey: string;
  items: TurnActivity[];
  liveStatus?: string;
  onOpenFile?: (filePath: string) => void;
}

export function TurnProcessPanel({ sessionKey, items, liveStatus, onOpenFile }: TurnProcessPanelProps) {
  const [expandedOutputs, setExpandedOutputs] = useState<
    Record<string, { text: string; nextOffset: number; hasMore: boolean; loading: boolean }>
  >({});

  const isActive = liveStatus !== undefined;
  const liveText = serverText(liveStatus) || uiText("正在思考…");

  if (!items.length) {
    return (
      <div class="process-live-line" role="status">
        <span class="status-dot running" aria-hidden="true" />
        <span>{liveText}</span>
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

  const tools = items.filter((item) => item.kind === "tool");
  const failures = tools.filter(({ block }) => block.isError).length;
  const summaryParts: string[] = [];
  if (isActive) summaryParts.push(liveText);
  if (tools.length) summaryParts.push(uiText("调用 {0} 次工具{1}", tools.length, failures ? uiText("（{0} 次出错）", failures) : ""));
  if (!isActive && tools.length < items.length) summaryParts.push(uiText("含思考摘要"));
  const summaryText = summaryParts.join(" · ");

  return (
    <details class="process-details">
      <summary class="process-summary">
        {isActive ? <span class="status-dot running" aria-hidden="true" /> : null}
        <span class="process-summary-label">{summaryText}</span>
        <span class="process-summary-chevron" aria-hidden="true">›</span>
      </summary>

      <div class="process-body">
        {items.map((item) => {
          if (item.kind === "thinking") {
            return (
              <div key={`thinking-${item.block.index}`}>
                <div class="field-label">{uiText("思考摘要（来自 Pi 模型输出）")}</div>
                <div class="process-thinking">{item.block.text}</div>
              </div>
            );
          }
          const tc = item.block;
          const key = tc.outputKey ?? tc.toolCallId;
          const extra = expandedOutputs[key];
          const displayOutput = extra ? `${tc.previewText}${extra.text}` : tc.previewText;
          const shownBytes = tc.previewText ? (extra ? 4096 + extra.text.length : tc.previewText.length) : 0;
          const moreAvailableInBuffer =
            tc.bufferedBytes > 4096 && (!extra || extra.hasMore);

          return (
            <div key={key} class="tool-item">
              <div class="tool-item-head">
                <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                  <span class="tool-name">{tc.toolName}</span>
                  {tc.filePath && onOpenFile ? (
                    <button
                      type="button"
                      class="tool-file-link"
                      onClick={() => onOpenFile(tc.filePath!)}
                      data-tooltip={uiText("在右侧工作台预览 {0}", tc.filePath)}
                    >
                      {tc.filePath}
                    </button>
                  ) : tc.argsPreview ? (
                    <span class="tool-args" data-tooltip={tc.argsPreview}>
                      {tc.argsPreview}
                    </span>
                  ) : null}
                </div>
                <span style={{ fontSize: "12px", color: tc.isError ? "var(--danger)" : "var(--text-muted)", flexShrink: 0 }}>
                  {tc.status === "running"
                    ? uiText("执行中…")
                    : tc.isError
                      ? uiText("出错")
                      : tc.durationMs !== undefined
                        ? uiText("完成 ({0}ms)", tc.durationMs)
                        : uiText("完成")}
                </span>
              </div>

              {tc.askQuestion ? (
                <div class="askq-summary-card">
                  <div class="askq-summary-head">
                    <span>{tc.askQuestion.title || uiText("用户选择")}</span>
                    <span class={`askq-summary-status ${tc.askQuestion.cancelled ? "is-cancelled" : ""}`}>
                      {tc.askQuestion.cancelled ? uiText("已取消") : uiText("已提交")}
                    </span>
                  </div>
                  {!tc.askQuestion.cancelled && tc.askQuestion.answers.length > 0 ? (
                    <ul class="askq-summary-list">
                      {tc.askQuestion.answers.map((ans) => (
                        <li key={ans.id} class="askq-summary-row">
                          <span class="askq-summary-q">{ans.question}</span>
                          <span class="askq-summary-a">
                            {ans.selected.map((s) => (
                              <span key={s} class="askq-answer-pill">
                                {s}
                              </span>
                            ))}
                            {ans.customText ? (
                              <span class="askq-answer-pill is-custom">
                                {uiText("其他：{0}", ans.customText)}
                              </span>
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : displayOutput ? (
                <pre class="tool-output-pre">{displayOutput}</pre>
              ) : null}

              {tc.bufferedBytes > 4096 || tc.truncated ? (
                <div class="tool-truncation-bar">
                  <span>{uiText("已展示约 ")}{Math.min(shownBytes, tc.bufferedBytes)}{uiText(" / 服务端缓存 ")}{tc.bufferedBytes.toLocaleString(currentLanguage())}{uiText(" 字节")}{tc.truncated ? uiText("（原始输出 {0} 字节，超限部分已截断）", tc.totalBytes.toLocaleString(currentLanguage())) : ""}
                  </span>
                  {moreAvailableInBuffer ? (
                    <button
                      type="button"
                      class="btn-secondary"
                      disabled={extra?.loading}
                      onClick={() => void loadMoreOutput(key)}
                    >
                      {extra?.loading ? uiText("加载中…") : uiText("加载更多输出")}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </details>
  );
}
