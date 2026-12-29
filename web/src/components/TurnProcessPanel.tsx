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

type ToolCategory = "read" | "write" | "exec";
type ToolTone = ToolCategory | "error";

const WRITE_TOOL_RE = /^(?:edit|write|create|patch|delete|remove|apply_patch|replace|multi_edit|rename|mkdir)/i;
const EXEC_TOOL_RE = /^(?:bash|exec|shell|run|terminal|cmd|codemode|mcp|web|fetch|search_web|browser|agent|subagent|task|image|generate)/i;

function classifyTool(toolName: string): ToolCategory {
  if (WRITE_TOOL_RE.test(toolName)) return "write";
  if (EXEC_TOOL_RE.test(toolName)) return "exec";
  return "read";
}

function stepVerb(category: ToolCategory, toolName: string): string {
  if (toolName === "codemode") return uiText("脚本");
  if (toolName === "lsp") return uiText("代码导航");
  if (toolName === "repo_map") return uiText("仓库骨架");
  if (toolName === "codebase_search") return uiText("代码检索");
  if (toolName === "discover_tools" || toolName === "tool_search") return uiText("工具检索");
  if (toolName === "bg_process") return uiText("后台服务");
  if (toolName === "browser_verify") return uiText("浏览器验收");
  if (toolName === "plan_ready") return uiText("提交方案");
  if (toolName === "update_steps") return uiText("更新步骤");
  if (toolName === "goal_complete") return uiText("目标验收");
  if (toolName === "goal_blocked") return uiText("暂停目标");
  if (toolName === "powershell") return uiText("命令");
  if (category === "write") return uiText("编辑");
  if (category === "exec") return /^(?:bash|shell|exec|terminal)$/i.test(toolName) ? uiText("命令") : toolName;
  return uiText("读取");
}

function formatStepDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatUpdateStepsPreview(previewText: string): string {
  const firstLine = (previewText || "").split("\n")[0]?.trim() ?? "";
  if (!firstLine) return uiText("同步步骤清单");
  if (firstLine.startsWith("Checklist cleared")) return uiText("已清空步骤清单");
  const doneMatch = /^Checklist completed \((\d+)\/(\d+) done\)\.?$/i.exec(firstLine);
  if (doneMatch) return uiText("已完成 {0}/{1}", doneMatch[1]!, doneMatch[2]!);
  const activeMatch = /^Checklist updated \((\d+)\/(\d+) done,\s*active:\s*(.+)\)\.?$/i.exec(firstLine);
  if (activeMatch) return uiText("{0}/{1} · {2}", activeMatch[1]!, activeMatch[2]!, activeMatch[3]!);
  const countMatch = /^Checklist updated \((\d+)\/(\d+) done\)\.?$/i.exec(firstLine);
  if (countMatch) return uiText("步骤进度 {0}/{1}", countMatch[1]!, countMatch[2]!);
  return uiText("同步步骤清单");
}

const DEFAULT_VISIBLE_STEPS = 5;
const MAX_ACTIVITY_BARS = 24;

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

  // Keep a rejected completion visible in the history without counting a
  // subsequently accepted check as a current execution error.
  const resolved = new Set<string>();
  let accepted = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== "tool" || item.block.toolName !== "goal_complete") continue;
    const call = item.block;
    if (call.goalAcceptance && !call.isError) accepted = true;
    else if (accepted && call.isError && call.previewText.startsWith("Completion not recorded.")) {
      resolved.add(call.toolCallId);
    }
  }
  const toolTones: ToolTone[] = [];
  let errorCount = 0;
  let unalignedDurationMs = 0;
  const timedIntervals: Array<[number, number]> = [];
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const { toolName, durationMs, startedAt, completedAt } = item.block;
    const isError = item.block.isError && !resolved.has(item.block.toolCallId);
    toolTones.push(isError ? "error" : classifyTool(toolName));
    if (isError) errorCount++;
    if (
      startedAt !== undefined &&
      completedAt !== undefined &&
      Number.isFinite(startedAt) &&
      Number.isFinite(completedAt) &&
      completedAt >= startedAt
    ) {
      // Anchor interval length to reported durationMs when available so a single call matches its badge exactly,
      // while overlapping parallel calls still merge into real wall-clock time.
      const end =
        durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0
          ? startedAt + durationMs
          : completedAt;
      timedIntervals.push([startedAt, Math.max(startedAt, end)]);
    } else if (durationMs !== undefined && Number.isFinite(durationMs)) {
      unalignedDurationMs += durationMs;
    }
  }
  let mergedIntervalMs = 0;
  if (timedIntervals.length > 0) {
    timedIntervals.sort((a, b) => a[0] - b[0]);
    let curStart = timedIntervals[0]![0];
    let curEnd = timedIntervals[0]![1];
    for (let i = 1; i < timedIntervals.length; i++) {
      const [s, e] = timedIntervals[i]!;
      if (s <= curEnd) {
        if (e > curEnd) curEnd = e;
      } else {
        mergedIntervalMs += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    mergedIntervalMs += curEnd - curStart;
  }
  const totalDurationMs = mergedIntervalMs + unalignedDurationMs;

  const toolCount = toolTones.length;
  const activityBars = toolCount <= MAX_ACTIVITY_BARS ? toolTones :
    Array.from({ length: MAX_ACTIVITY_BARS }, (_, i) => toolTones[Math.floor(i * toolCount / MAX_ACTIVITY_BARS)]!);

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
      <div class="wt-header">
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
            <span class="wt-bar-title">{isActive ? liveText : toolCount ? uiText("工作轨迹") : uiText("思考摘要")}</span>
          </span>
          {activityBars.length > 0 ? (
            <span class="wt-spark" aria-hidden="true">
              {activityBars.map((tone, i) => <span key={i} data-tool-tone={tone} />)}
            </span>
          ) : null}
          {toolCount > 0 ? <span class="wt-count">{uiText("调用了 {0} 次工具", toolCount)}</span> : null}
          {errorCount > 0 ? <span class="wt-stat-err">{uiText("出错")} {errorCount}</span> : null}
          {totalDurationMs > 0 ? <span class="wt-duration">{formatStepDuration(totalDurationMs)}</span> : null}
        </button>
      </div>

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
                      <span class="wt-verb">{uiText("思考")}</span>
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
            const cat = classifyTool(tc.toolName);
            const needsReview = tc.toolName === "goal_complete" && tc.isError &&
              tc.previewText.startsWith("Completion not recorded.");
            const rechecked = needsReview && resolved.has(tc.toolCallId);
            const preview = needsReview ? uiText("验收未通过，展开查看原因")
              : tc.toolName === "codemode"
                ? (tc.nestedCalls?.length
                  ? uiText("执行 {0} 项嵌套调用", tc.nestedCalls.length)
                  : tc.argsPreview.replace(/^code=/, "").trim() || uiText("Codemode 脚本"))
              : tc.toolName === "goal_complete" && !tc.isError
                ? tc.argsPreview.replace(/^summary=/,"").split(" verification=")[0]
              : tc.toolName === "plan_ready"
              ? tc.argsPreview.replace(/^title=/,"").split(/ (?:summary|steps|files|verification)=/)[0]
              : tc.toolName === "update_steps"
              ? formatUpdateStepsPreview(tc.previewText)
              : tc.argsPreview;
            const defaultExpanded = Boolean(tc.askQuestion) || (tc.isError && !needsReview);
            const isExpanded = expandedStepKeys[key] ?? defaultExpanded;
            const extra = expandedOutputs[key];
            const displayOutput = extra ? `${tc.previewText}${extra.text}` : tc.previewText;
            const shownBytes = tc.previewText ? (extra ? 4096 + extra.text.length : tc.previewText.length) : 0;
            const moreAvailableInBuffer = tc.bufferedBytes > 4096 && (!extra || extra.hasMore);
            const hasNested = Boolean(tc.nestedCalls && tc.nestedCalls.length > 0);
            const hasDetail = Boolean(tc.askQuestion || hasNested || displayOutput || tc.bufferedBytes > 4096 || tc.truncated);

            const rightLabel =
              tc.status === "running"
                ? uiText("执行中…")
                : tc.isError
                  ? (rechecked ? uiText("已复验") : needsReview ? uiText("需复验") : uiText("出错"))
                  : formatStepDuration(tc.durationMs);

            return (
              <div key={key} class="wt-step-block">
                <div
                  class="wt-step"
                  data-tool-tone={tc.isError && !rechecked ? "error" : cat}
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
                    {tc.osSandbox?.sandboxed ? (
                      <span
                        class="wt-sandbox-badge"
                        title={
                          tc.osSandbox.blockedDomains?.length
                            ? uiText("OS 沙箱拦截域名：{0}", tc.osSandbox.blockedDomains.join(", "))
                            : uiText("已在 OS 内核沙箱中执行（{0}）", tc.osSandbox.engine)
                        }
                      >
                        {uiText("沙箱")}
                      </span>
                    ) : null}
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
                      <span class="wt-obj" data-tooltip={preview || tc.toolName}>
                        {preview || tc.toolName}
                      </span>
                    )}
                  </span>
                  <span class={`wt-step-time ${tc.isError && !rechecked ? "is-err" : ""}`}>{rightLabel}</span>
                </div>

                {isExpanded && hasDetail ? (
                  <div class="wt-step-detail">
                    {hasNested && tc.nestedCalls ? (
                      <div class="wt-nested-list" role="list" aria-label={uiText("嵌套工具调用")}>
                        <div class="wt-nested-head">
                          <span>{uiText("嵌套调用（{0}）", tc.nestedCalls.length)}</span>
                          {tc.nestedCallsIncomplete ? (
                            <span class="wt-nested-note">{uiText("已达记录上限，部分调用未展开")}</span>
                          ) : null}
                        </div>
                        {tc.nestedCalls.map((nc) => {
                          const ncCat = classifyTool(nc.toolName);
                          const statusMark = nc.status === "running" ? "…" : nc.isError ? "✗" : "✓";
                          return (
                            <div
                              key={nc.toolCallId}
                              class={`wt-nested-row ${nc.isError ? "is-err" : nc.status === "running" ? "is-run" : ""}`}
                              role="listitem"
                            >
                              <span class="wt-nested-mark" aria-hidden="true">{statusMark}</span>
                              <span class="wt-nested-name" data-tool-tone={nc.isError ? "error" : ncCat}>{nc.toolName}</span>
                              {nc.filePath && onOpenFile ? (
                                <button
                                  type="button"
                                  class="wt-obj-link wt-nested-arg"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenFile(nc.filePath!);
                                  }}
                                  data-tooltip={uiText("在右侧工作台预览 {0}", nc.filePath)}
                                >
                                  {nc.filePath}
                                </button>
                              ) : (
                                <span class="wt-nested-arg" title={nc.errorMessage || nc.argsPreview}>
                                  {nc.argsPreview || nc.toolName}
                                </span>
                              )}
                              {nc.isError && nc.errorMessage ? (
                                <span class="wt-nested-err" title={nc.errorMessage}>{nc.errorMessage}</span>
                              ) : null}
                              {nc.durationMs !== undefined ? (
                                <span class="wt-nested-dur">{formatStepDuration(nc.durationMs)}</span>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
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
