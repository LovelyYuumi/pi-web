import { useEffect, useMemo, useState } from "preact/hooks";
import type { SubagentRunSummary } from "@shared/types";
import { serverText, uiText } from "../lib/i18n";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, StopIcon, UsersIcon, WarningIcon } from "./Icons";

interface SubagentRunsProps {
  runs: SubagentRunSummary[];
  cancellingId?: string | null;
  onInspect: (runId: string) => void;
  onCancel?: (runId: string) => void;
  onReview?: () => void;
}

export interface SubagentBatchGroup {
  batchId: string;
  runs: SubagentRunSummary[];
  startedAt: number;
  endedAt?: number;
  roleSummary: string;
}

function formatElapsed(startMs: number, endMs?: number, nowMs = Date.now()): string {
  const diff = Math.max(0, (endMs ?? nowMs) - startMs);
  const secs = Math.floor(diff / 1000);
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

function summarizeRoles(runs: readonly SubagentRunSummary[]): string {
  const counts = new Map<string, number>();
  for (const r of runs) {
    counts.set(r.role, (counts.get(r.role) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([role, count]) => (count > 1 ? `${role} ×${count}` : role))
    .join(" · ");
}

export function groupSubagentBatches(runs: readonly SubagentRunSummary[]): SubagentBatchGroup[] {
  const groups: SubagentBatchGroup[] = [];
  const byId = new Map<string, SubagentBatchGroup>();
  for (const run of runs) {
    const key = run.batchId || "__default__";
    let group = byId.get(key);
    if (!group) {
      group = {
        batchId: key,
        runs: [],
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        roleSummary: ""
      };
      byId.set(key, group);
      groups.push(group);
    }
    group.runs.push(run);
    if (run.startedAt < group.startedAt) group.startedAt = run.startedAt;
  }
  for (const g of groups) {
    const hasActive = g.runs.some((r) => r.status === "queued" || r.status === "running");
    if (hasActive) {
      g.endedAt = undefined;
    } else {
      let maxEnd = g.startedAt;
      for (const r of g.runs) {
        if (typeof r.endedAt === "number" && r.endedAt > maxEnd) maxEnd = r.endedAt;
      }
      g.endedAt = maxEnd;
    }
    g.roleSummary = summarizeRoles(g.runs);
  }
  return groups;
}

export function subagentStatusLabel(status: SubagentRunSummary["status"]): string {
  switch (status) {
    case "queued":
      return uiText("排队中");
    case "running":
      return uiText("执行中");
    case "completed":
      return uiText("已完成");
    case "error":
      return uiText("出错");
    case "cancelled":
      return uiText("已取消");
  }
}

export function SharedWriteNotice({ runs, onReview }: Pick<SubagentRunsProps, "runs" | "onReview">) {
  // These are shortened hints, never file identifiers for navigation.
  const hints = [...new Set(runs.map(run => run.sharedWriteTarget).filter(Boolean))];
  if (!hints.length) return null;
  return <div class="shared-write-notice">
    <span><WarningIcon size={13} /> {uiText("写入重叠")} · {hints.join("、")}</span>
    {onReview && <button type="button" class="btn-ghost-sm" onClick={onReview}>{uiText("查看本轮差异")}</button>}
  </div>;
}

export function SubagentRuns({ runs, cancellingId, onInspect, onCancel, onReview }: SubagentRunsProps) {
  const hasLive = runs.some((r) => r.status === "queued" || r.status === "running");
  const errorCount = runs.filter((r) => r.status === "error").length;
  const skippedCount = runs.filter(r => r.skipped).length;
  const cancelledCount = runs.filter(r => r.status === "cancelled" && !r.skipped).length;
  const doneCount = runs.filter((r) => r.status === "completed").length;
  const runningCount = runs.filter((r) => r.status === "running").length;
  const queuedCount = runs.filter((r) => r.status === "queued").length;

  // Large historical settled batches (4+ runs with zero failures) collapse neatly by default;
  // live batches or batches containing errors stay expanded for immediate visibility.
  const [collapsed, setCollapsed] = useState(() => !hasLive && errorCount === 0 && cancelledCount === 0 && skippedCount === 0 && runs.length >= 4);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!hasLive) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasLive]);

  const batches = useMemo(() => groupSubagentBatches(runs), [runs]);
  const roleSummary = useMemo(() => summarizeRoles(runs), [runs]);
  const totalTools = useMemo(() => runs.reduce((acc, r) => acc + (r.toolCount || 0), 0), [runs]);

  if (runs.length === 0) return null;

  const renderCard = (run: SubagentRunSummary) => {
    const active = run.status === "queued" || run.status === "running";
    const stepText = run.lastTool
      ? run.lastToolTarget
        ? `${run.lastTool} · ${run.lastToolTarget}`
        : run.lastTool
      : "";
    const liveToolText = run.currentTool
      ? run.lastTool === run.currentTool && run.lastToolTarget
        ? `${run.currentTool} · ${run.lastToolTarget}`
        : run.currentTool
      : "";

    return (
      <div key={run.runId} class={`subagent-card is-${run.status}${run.wrappingUp ? " is-wrapping-up" : ""}`}>
        <button
          type="button"
          class="subagent-card-main"
          onClick={() => onInspect(run.runId)}
          title={uiText("在工作台查看完整输出流")}
        >
          <div class="subagent-card-top">
            <span class={`subagent-status-dot is-${run.status}`} aria-hidden="true">
              {run.status === "completed" ? (
                <CheckIcon size={10} />
              ) : run.status === "error" || run.status === "cancelled" ? (
                <WarningIcon size={10} />
              ) : null}
            </span>
            <span class="subagent-role-badge">{run.taskNumber ? "#" + run.taskNumber + " " : ""}{run.role}</span>
            {run.worktreeBranch ? (
              <span class="subagent-wt-badge" title={run.worktreePath || run.worktreeBranch}>
                worktree · {run.worktreeBranch}
              </span>
            ) : null}
            <span class="subagent-meta-right">
              <span>{run.skipped ? uiText("已跳过") : run.wrappingUp && active ? uiText("收尾中") : subagentStatusLabel(run.status)}</span>
              <span>· {formatElapsed(run.startedAt, run.endedAt, nowMs)}</span>
              {run.toolCount > 0 ? <span>· {uiText("{0} 工具", run.toolCount)}</span> : null}
              <ChevronRightIcon size={12} />
            </span>
          </div>
          <div class="subagent-task-line">{run.task}</div>
          {!!run.dependsOn?.length && <div class="subagent-live-line">
            {uiText("前置任务 {0}",run.dependsOn.map(n=>"#"+n).join(" · "))}
          </div>}
          {active && run.wrappingUp ? (
            <div class="subagent-live-line is-wrapping">
              {uiText("临近时长上限，正在整理阶段结论…")}
            </div>
          ) : active && liveToolText ? (
            <div class="subagent-live-line">{uiText("正在调用 {0}…", liveToolText)}</div>
          ) : run.status === "error" || run.status === "cancelled" ? (
            <div class="subagent-error-block">
              <div class="subagent-live-line is-error">
                {run.errorMessage ? serverText(run.errorMessage) : subagentStatusLabel(run.status)}
              </div>
              {stepText ? (
                <div class="subagent-step-hint">
                  {uiText("最后步骤：{0}", stepText)}
                </div>
              ) : null}
            </div>
          ) : run.outputPreview ? (
            <div class="subagent-live-line">{run.outputPreview}</div>
          ) : null}
        </button>
        {active && onCancel ? (
          <button
            type="button"
            class="btn-ghost btn-icon-xs subagent-cancel-btn"
            disabled={cancellingId === run.runId}
            onClick={(e) => {
              e.stopPropagation();
              onCancel(run.runId);
            }}
            title={uiText("取消此子 Agent")}
            aria-label={uiText("取消此子 Agent")}
          >
            <StopIcon size={12} />
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div
      class={`subagent-batch${collapsed ? " is-collapsed" : ""}`}
      role="region"
      aria-label={uiText("并行子 Agent 任务")}
    >
      <button
        type="button"
        class="subagent-batch-head"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((v) => !v)}
      >
        <span class="subagent-batch-title">
          {collapsed ? <ChevronRightIcon size={13} /> : <ChevronDownIcon size={13} />}
          <UsersIcon size={13} />
          <span>{uiText("子 Agent 协同")}</span>
        </span>
        <span class="subagent-summary-pills">
          {collapsed && runs.some(run => run.sharedWriteTarget) && <span class="subagent-count-pill is-error">{uiText("写入重叠")}</span>}
          {runningCount > 0 ? (
            <span class="subagent-count-pill is-running">{uiText("运行中 {0}", runningCount)}</span>
          ) : null}
          {queuedCount > 0 ? (
            <span class="subagent-count-pill is-queued">{uiText("排队 {0}", queuedCount)}</span>
          ) : null}
          {doneCount > 0 ? (
            <span class="subagent-count-pill is-completed">{uiText("已完成 {0}", doneCount)}</span>
          ) : null}
          {errorCount > 0 ? (
            <span class="subagent-count-pill is-error">{uiText("失败 {0}", errorCount)}</span>
          ) : null}
          {skippedCount > 0 && (
            <span class="subagent-count-pill is-cancelled">{uiText("已跳过 {0}",skippedCount)}</span>
          )}
          {cancelledCount > 0 ? (
            <span class="subagent-count-pill is-cancelled">{uiText("已取消 {0}", cancelledCount)}</span>
          ) : null}
        </span>
        <span class="subagent-head-meta">
          {collapsed && roleSummary ? <span class="subagent-head-roles">{roleSummary}</span> : null}
          {!collapsed && batches.length > 1 ? (
            <span>{uiText("{0} 批", batches.length)}</span>
          ) : null}
          {totalTools > 0 ? <span>{uiText("{0} 工具", totalTools)}</span> : null}
          <span class="subagent-toggle-label">{collapsed ? uiText("展开") : uiText("收起")}</span>
        </span>
      </button>

      {!collapsed && <SharedWriteNotice runs={runs} onReview={onReview} />}
      {!collapsed ? (
        batches.length <= 1 ? (
          <div class={`subagent-grid${runs.length === 1 ? " is-single" : ""}`}>
            {runs.map(renderCard)}
          </div>
        ) : (
          <div class="subagent-batches-stack">
            {batches.map((batch, idx) => (
              <div key={`${batch.batchId}-${idx}`} class="subagent-wave">
                <div class="subagent-wave-head">
                  <span class="subagent-wave-label">
                    {uiText("第 {0} 批 · {1} 个任务", idx + 1, batch.runs.length)}
                  </span>
                  {batch.roleSummary ? <span class="subagent-wave-roles">{batch.roleSummary}</span> : null}
                  <span class="subagent-wave-elapsed">
                    {formatElapsed(batch.startedAt, batch.endedAt, nowMs)}
                  </span>
                </div>
                <div class={`subagent-grid${batch.runs.length === 1 ? " is-single" : ""}`}>
                  {batch.runs.map(renderCard)}
                </div>
              </div>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
