import { uiText, serverText, currentLanguage } from "../lib/i18n";
import { useState } from "preact/hooks";
import { fetchToolOutputSlice } from "../lib/api";
import type { TurnActivity } from "../lib/turn-sequence";
import { ChevronRightIcon } from "./Icons";

interface TurnProcessPanelProps {
  sessionKey: string;
  items: TurnActivity[];
  liveStatus?: string;
  onOpenFile?: (filePath: string) => void;
  preservePosition: (anchor: HTMLElement, change: () => void) => void;
}

type StepCategory = "think" | "read" | "write" | "exec" | "error";

const WRITE_TOOL_RE = /^(?:edit|write|create|patch|delete|remove|apply_patch|replace|multi_edit|rename|mkdir)/i;
const EXEC_TOOL_RE = /^(?:bash|exec|shell|run|terminal|cmd|mcp|web|fetch|search_web|browser|agent|subagent|task|image|generate)/i;

function classifyTool(toolName: string, isError: boolean): StepCategory {
  if (isError) return "error";
  if (WRITE_TOOL_RE.test(toolName)) return "write";
  if (EXEC_TOOL_RE.test(toolName)) return "exec";
  return "read";
}

function stepVerb(category: StepCategory, toolName?: string): string {
  if (category === "think") return uiText("思考");
  if (category === "write") return uiText("编辑");
  if (category === "exec") return toolName && /^(?:bash|shell|exec|terminal)$/i.test(toolName) ? uiText("命令") : (toolName || uiText("执行"));
  return uiText("读取");
}

function formatStepDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

const DEFAULT_VISIBLE_STEPS = 5;

/**
 * Signature visual component: Work Trace (工作轨迹)
 * Replaces the flat gray "调用 N 次工具" line with a color-coded activity sparkline
 * and a left vertical timeline spine (docs/design/03-pages.md §3.4).
 */
export function TurnProcessPanel({ sessionKey, items, liveStatus, onOpenFile, preservePosition }: TurnProcessPanelProps) {
  const isActive = liveStatus !== undefined;
  const [groupOpen, setGroupOpen] = useState(isActive);
  const [showAllSteps, setShowAllSteps] = useState(false);
  const [expandedStepKeys, setExpandedStepKeys] = useState<Record<string, boolean>>({});
  const [expandedOutputs, setExpandedOutputs] = useState<
    Record<string, { text: string; nextOffset: number; hasMore: boolean; loading: boolean }>
  >({});

  const liveText = serverText(liveStatus) || uiText("正在思考…");
  const singleThinking = items.length === 1 && items[0]?.kind === "thinking" ? items[0].block : undefined;
  const singleThinkingKey = singleThinking ? `thinking-${singleThinking.index}` : undefined;
  const isOpen = singleThinkingKey ? Boolean(expandedStepKeys[singleThinkingKey]) : groupOpen;

  if (!items.length) {
    return (
      <div class="wt-wrap">
        <div class="wt-live-line" role="status">
          <span class="ui-dot ui-dot-run" aria-hidden="true" />
          <span>{liveText}</span>
        </div>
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

  let readCount = 0;
  let writeCount = 0;
  let execCount = 0;
  let errorCount = 0;
  let totalDurationMs = 0;
  const sparkBars: Array<"r" | "w" | "x" | "e"> = [];

  for (const item of items) {
    if (item.kind !== "tool") continue;
    const cat = classifyTool(item.block.toolName, item.block.isError);
    if (item.block.durationMs && Number.isFinite(item.block.durationMs)) {
      totalDurationMs += item.block.durationMs;
    }
    if (cat === "error") {
      errorCount++;
      sparkBars.push("e");
    } else if (cat === "write") {
      writeCount++;
      sparkBars.push("w");
    } else if (cat === "exec") {
      execCount++;
      sparkBars.push("x");
    } else {
      readCount++;
      sparkBars.push("r");
    }
  }

  // Cap sparkline at 24 bars by uniform sampling so long traces stay crisp
  const displayedSpark =
    sparkBars.length <= 24
      ? sparkBars
      : Array.from({ length: 24 }, (_, idx) => sparkBars[Math.floor((idx * sparkBars.length) / 24)]!);

  const slicingTail = isActive && !showAllSteps && items.length > DEFAULT_VISIBLE_STEPS;
  const visibleItems =
    showAllSteps || items.length <= DEFAULT_VISIBLE_STEPS
      ? items
      : slicingTail
        ? items.slice(-DEFAULT_VISIBLE_STEPS)
        : items.slice(0, DEFAULT_VISIBLE_STEPS);
  const hiddenCount = items.length - visibleItems.length;

  const toggleStep = (anchor: HTMLElement, stepKey: string, defaultExpanded = false) => {
    preservePosition(anchor, () => setExpandedStepKeys((prev) => ({
      ...prev,
      [stepKey]: !(prev[stepKey] ?? defaultExpanded)
    })));
  };

  return (
    <div class={`wt-wrap ${isOpen ? "is-open" : ""}`}>
      <button
        type="button"
        class="wt-bar"
        aria-expanded={isOpen}
        onClick={(e) => {
          if (singleThinkingKey) toggleStep(e.currentTarget, singleThinkingKey);
          else preservePosition(e.currentTarget, () => setGroupOpen((value) => !value));
        }}
      >
        <span class="wt-bar-lead">
          <ChevronRightIcon size={14} class="wt-chev" />
          {isActive ? <span class="ui-dot ui-dot-run" aria-hidden="true" /> : null}
          <span class="wt-bar-title">{isActive ? liveText : sparkBars.length ? uiText("工作轨迹") : uiText("思考摘要")}</span>
        </span>

        {displayedSpark.length > 0 ? (
          <span class="wt-spark" aria-hidden="true">
            {displayedSpark.map((tone, idx) => (
              <i key={idx} class={tone} />
            ))}
          </span>
        ) : null}

        {displayedSpark.length > 0 ? <span class="wt-stats">
          {readCount > 0 ? <span>{uiText("读取")} <b>{readCount}</b></span> : null}
          {writeCount > 0 ? <span>{uiText("编辑")} <b>{writeCount}</b></span> : null}
          {execCount > 0 ? <span>{uiText("命令")} <b>{execCount}</b></span> : null}
          {errorCount > 0 ? <span class="wt-stat-err">{uiText("出错")} <b>{errorCount}</b></span> : null}
        </span> : null}

        <span class="wt-bar-grow" />
        {isOpen || singleThinking ? <span class="wt-bar-action">{uiText(isOpen ? "收起" : "展开")}</span> : null}

        {totalDurationMs > 0 ? (
          <span class="wt-duration">{formatStepDuration(totalDurationMs)}</span>
        ) : null}
      </button>

      {isOpen && singleThinking ? (
        <div class="wt-summary-detail process-thinking">{singleThinking.text}</div>
      ) : isOpen ? (
        <div class="wt-body">
          {slicingTail && hiddenCount > 0 ? (
            <button
              type="button"
              class="wt-more-btn"
              onClick={() => setShowAllSteps(true)}
            >
              {uiText("前面 {0} 步 · 展开全部", hiddenCount)}
            </button>
          ) : null}
          {visibleItems.map((item) => {
            if (item.kind === "thinking") {
              const stepKey = `thinking-${item.block.index}`;
              const isExpanded = Boolean(expandedStepKeys[stepKey]);
              const firstLine = item.block.text.split("\n").find((l) => l.trim())?.trim() || uiText("思考过程");
              return (
                <div key={stepKey} class="wt-step-block">
                  <button
                    type="button"
                    class="wt-step is-think"
                    aria-expanded={isExpanded}
                    onClick={(e) => toggleStep(e.currentTarget, stepKey)}
                  >
                    <span class="wt-step-what">
                      <span class="wt-verb">{stepVerb("think")}</span>
                      <span class="wt-obj">{firstLine}</span>
                    </span>
                    <span class="wt-step-time">{isExpanded ? uiText("收起") : uiText("展开")}</span>
                  </button>
                  {isExpanded ? (
                    <div class="wt-step-detail">
                      <div class="process-thinking">{item.block.text}</div>
                    </div>
                  ) : null}
                </div>
              );
            }

            const tc = item.block;
            const key = tc.outputKey ?? tc.toolCallId;
            const cat = classifyTool(tc.toolName, tc.isError);
            const defaultExpanded = Boolean(tc.askQuestion) || tc.isError;
            const isExpanded = expandedStepKeys[key] ?? defaultExpanded;
            const extra = expandedOutputs[key];
            const displayOutput = extra ? `${tc.previewText}${extra.text}` : tc.previewText;
            const shownBytes = tc.previewText ? (extra ? 4096 + extra.text.length : tc.previewText.length) : 0;
            const moreAvailableInBuffer = tc.bufferedBytes > 4096 && (!extra || extra.hasMore);
            const hasDetail = Boolean(tc.askQuestion || displayOutput || tc.bufferedBytes > 4096 || tc.truncated);

            const stepModifier =
              cat === "error"
                ? "is-error"
                : cat === "write"
                  ? "is-write"
                  : cat === "exec"
                    ? "is-exec"
                    : "";

            const rightLabel =
              tc.status === "running"
                ? uiText("执行中…")
                : tc.isError
                  ? uiText("出错")
                  : formatStepDuration(tc.durationMs);

            return (
              <div key={key} class="wt-step-block">
                <div
                  class={`wt-step ${stepModifier}`}
                  role={hasDetail ? "button" : undefined}
                  tabIndex={hasDetail ? 0 : undefined}
                  aria-expanded={hasDetail ? isExpanded : undefined}
                  onClick={(e) => {
                    if (hasDetail) toggleStep(e.currentTarget, key, defaultExpanded);
                  }}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && hasDetail && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      toggleStep(e.currentTarget, key, defaultExpanded);
                    }
                  }}
                >
                  <span class="wt-step-what">
                    <span class="wt-verb">{stepVerb(cat, tc.toolName)}</span>
                    {tc.filePath && onOpenFile ? (
                      <button
                        type="button"
                        class="wt-obj-link"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFile(tc.filePath!);
                        }}
                        data-tooltip={uiText("在右侧工作台预览 {0}", tc.filePath)}
                      >
                        {tc.filePath}
                      </button>
                    ) : (
                      <span class="wt-obj" data-tooltip={tc.argsPreview || tc.toolName}>
                        {tc.argsPreview || tc.toolName}
                      </span>
                    )}
                  </span>
                  <span class={`wt-step-time ${tc.isError ? "is-err" : ""}`}>{rightLabel}</span>
                </div>

                {isExpanded && hasDetail ? (
                  <div class="wt-step-detail">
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
                                    <span key={s} class="askq-answer-pill">{s}</span>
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
                        <span>
                          {uiText("已展示约 ")}{Math.min(shownBytes, tc.bufferedBytes)}
                          {uiText(" / 服务端缓存 ")}{tc.bufferedBytes.toLocaleString(currentLanguage())}
                          {uiText(" 字节")}
                          {tc.truncated
                            ? uiText("（原始输出 {0} 字节，超限部分已截断）", tc.totalBytes.toLocaleString(currentLanguage()))
                            : ""}
                        </span>
                        {moreAvailableInBuffer ? (
                          <button
                            type="button"
                            class="ui-btn ui-btn-secondary ui-btn-xs"
                            disabled={extra?.loading}
                            onClick={(e) => {
                              e.stopPropagation();
                              void loadMoreOutput(key);
                            }}
                          >
                            {extra?.loading ? uiText("加载中…") : uiText("加载更多输出")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}

          {!slicingTail && hiddenCount > 0 ? (
            <button
              type="button"
              class="wt-more-btn"
              onClick={() => setShowAllSteps(true)}
            >
              {uiText("另外 {0} 步 · 展开全部", hiddenCount)}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
