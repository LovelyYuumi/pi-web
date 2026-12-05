import { useEffect, useState } from "preact/hooks";
import type { SubagentRunSummary } from "@shared/types";
import { uiText } from "../lib/i18n";
import { CheckIcon, ChevronRightIcon, StopIcon, UsersIcon, WarningIcon } from "./Icons";

interface SubagentRunsProps {
  runs: SubagentRunSummary[];
  cancellingId?: string | null;
  onInspect: (runId: string) => void;
  onCancel?: (runId: string) => void;
}

function formatElapsed(startMs: number, endMs?: number, nowMs = Date.now()): string {
  const diff = Math.max(0, (endMs ?? nowMs) - startMs);
  const secs = Math.floor(diff / 1000);
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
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

export function SubagentRuns({ runs, cancellingId, onInspect, onCancel }: SubagentRunsProps) {
  const hasLive = runs.some((r) => r.status === "queued" || r.status === "running");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!hasLive) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasLive]);

  if (runs.length === 0) return null;

  const doneCount = runs.filter((r) => r.status === "completed").length;

  return (
    <div class="subagent-batch" role="region" aria-label={uiText("并行子 Agent 任务")}>
      <div class="subagent-batch-head">
        <span class="subagent-batch-title">
          <UsersIcon size={13} />
          <span>{uiText("子 Agent 协同 · {0}/{1}", doneCount, runs.length)}</span>
        </span>
      </div>
      <div class="subagent-grid">
        {runs.map((run) => {
          const active = run.status === "queued" || run.status === "running";
          return (
            <div key={run.runId} class={`subagent-card is-${run.status}`}>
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
                  <span class="subagent-role-badge">{run.role}</span>
                  {run.model ? <span class="subagent-model-chip">{run.model}</span> : null}
                  <span class="subagent-meta-right">
                    <span>{subagentStatusLabel(run.status)}</span>
                    <span>· {formatElapsed(run.startedAt, run.endedAt, nowMs)}</span>
                    {run.toolCount > 0 ? <span>· {uiText("{0} 工具", run.toolCount)}</span> : null}
                    <ChevronRightIcon size={12} />
                  </span>
                </div>
                <div class="subagent-task-line">{run.task}</div>
                {active && run.currentTool ? (
                  <div class="subagent-live-line">{uiText("正在调用 {0}…", run.currentTool)}</div>
                ) : run.errorMessage ? (
                  <div class="subagent-live-line is-error">{run.errorMessage}</div>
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
        })}
      </div>
    </div>
  );
}
