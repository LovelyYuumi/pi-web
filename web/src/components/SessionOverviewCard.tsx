import type { SessionFileChangeSummary } from "@shared/types";
import { uiText } from "../lib/i18n";
import { summarizeChangeTotals } from "../lib/turn-file-ui";
import { CloseIcon, FolderIcon, GitBranchIcon, OverviewIcon, TerminalIcon } from "./Icons";

interface SessionOverviewCardProps {
  turnsCount: number;
  sessionChanges: SessionFileChangeSummary[];
  terminalActive: boolean;
  hidden: boolean;
  onToggleHidden: () => void;
  onOpenReview: () => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
}

export function SessionOverviewCard({
  turnsCount,
  sessionChanges,
  terminalActive,
  hidden,
  onToggleHidden,
  onOpenReview,
  onOpenFiles,
  onOpenTerminal
}: SessionOverviewCardProps) {
  const { totalAdded, totalRemoved, hasStats, activeCount } = summarizeChangeTotals(sessionChanges);

  return (
    <aside class="overview-float-anchor" aria-label={uiText("会话概览")}>
      {hidden ? (
        <button
          type="button"
          class="overview-float-pill"
          onClick={onToggleHidden}
          aria-expanded="false"
          data-tooltip={uiText("展开会话概览")}
        >
          <OverviewIcon size={13} />
          <span>{uiText("概览")}</span>
          {hasStats ? (
            <span class="file-totals">
              <b>+{totalAdded}</b> <i>-{totalRemoved}</i>
            </span>
          ) : activeCount > 0 ? (
            <span class="overview-float-muted">{uiText("{0} 个文件", activeCount)}</span>
          ) : null}
        </button>
      ) : (
        <div class="overview-float-card">
          <div class="overview-float-head">
            <span class="overview-float-title">{uiText("概览")}</span>
            <button
              type="button"
              class="overview-float-close"
              onClick={onToggleHidden}
              aria-expanded="true"
              aria-label={uiText("隐藏会话概览")}
              data-tooltip={uiText("隐藏会话概览")}
            >
              <CloseIcon size={12} />
            </button>
          </div>

          <div class="overview-float-actions">
            <button
              type="button"
              class="overview-float-item"
              onClick={onOpenReview}
              data-tooltip={uiText("在右侧工作台审查本会话改动")}
            >
              <GitBranchIcon size={14} />
              <span class="overview-float-label">{uiText("审查")}</span>
              {hasStats ? (
                <span class="file-totals">
                  <b>+{totalAdded}</b> <i>-{totalRemoved}</i>
                </span>
              ) : activeCount > 0 ? (
                <span class="overview-float-muted">{uiText("{0} 个文件", activeCount)}</span>
              ) : (
                <span class="overview-float-muted">{uiText("无变更")}</span>
              )}
            </button>

            <button
              type="button"
              class="overview-float-item"
              onClick={onOpenFiles}
            >
              <FolderIcon size={14} />
              <span class="overview-float-label">{uiText("文件")}</span>
            </button>

            <button
              type="button"
              class="overview-float-item"
              onClick={onOpenTerminal}
            >
              <TerminalIcon size={14} />
              <span class="overview-float-label">{uiText("终端")}</span>
              {terminalActive ? (
                <span class="overview-float-live" aria-label={uiText("终端运行中")} />
              ) : null}
            </button>
          </div>

          <div class="overview-float-stats">
            <button
              type="button"
              class="overview-float-stat"
              disabled={activeCount === 0}
              onClick={onOpenReview}
            >
              <span>{uiText("已改文件")}</span>
              <span class="overview-float-stat-val mono">{activeCount}</span>
            </button>
            <div class="overview-float-stat">
              <span>{uiText("对话轮次")}</span>
              <span class="overview-float-stat-val mono">{turnsCount}</span>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
