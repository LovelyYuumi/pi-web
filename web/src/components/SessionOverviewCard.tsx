import type { SessionFileChangeSummary } from "@shared/types";
import { useCallback, useId, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import { splitDisplayPath, summarizeChangeTotals } from "../lib/turn-file-ui";
import {
  ChevronRightIcon, FileCodeIcon, FolderIcon, GitBranchIcon, SessionSummaryIcon, TerminalIcon
} from "./Icons";
import { useMenuNavigation } from "./ui";

const nativePopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

interface SessionOverviewCardProps {
  projectName: string;
  branch?: string;
  turnsCount: number;
  sessionChanges: SessionFileChangeSummary[];
  terminalActive: boolean;
  onOpenReview: (focusPath?: string) => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
}

export function SessionOverviewCard({
  projectName,
  branch,
  turnsCount,
  sessionChanges,
  terminalActive,
  onOpenReview,
  onOpenFiles,
  onOpenTerminal
}: SessionOverviewCardProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuNavigation(!nativePopover && open, close, wrapRef, triggerRef);

  const { totalAdded, totalRemoved, hasStats, activeCount } = summarizeChangeTotals(sessionChanges);
  const previewFiles = sessionChanges.filter((file) => !file.reverted).slice(0, 4);

  const activate = (action: () => void) => {
    triggerRef.current?.focus({ preventScroll: true });
    if (nativePopover) panelRef.current?.hidePopover();
    else close();
    action();
  };

  return (
    <div class="header-summary" ref={wrapRef}>
      <button
        type="button"
        ref={triggerRef}
        class={`ui-icon-btn ui-icon-btn-sm header-summary-trigger ${open ? "is-on" : ""}`}
        {...(nativePopover ? { popovertarget: id } : { onClick: () => setOpen((value) => !value) })}
        aria-label={uiText("会话摘要")}
        aria-controls={id}
        aria-expanded={open}
        data-tooltip={uiText("会话摘要")}
      >
        <SessionSummaryIcon size={16} />
      </button>
      <section
        ref={panelRef}
        id={id}
        {...(nativePopover ? { popover: "auto" } : { hidden: !open })}
        class={`header-summary-card ${nativePopover ? "" : "is-fallback"}`}
        aria-labelledby={id + "-title"}
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))}
      >
        <div class="header-summary-heading">
          <h2 id={id + "-title"}>{uiText("会话摘要")}</h2>
          <span class="header-summary-project" title={projectName}>{projectName}</span>
        </div>
        <p class="header-summary-turns">{uiText("{0} 轮对话", turnsCount)}</p>
        <div class="header-summary-section">
          <button
            type="button"
            class="header-summary-row header-summary-review"
            onClick={() => activate(() => onOpenReview())}
          >
            <GitBranchIcon size={15} />
            <span class="header-summary-primary">
              <span>{uiText("会话变更")}</span>
              <small>{[branch, activeCount ? uiText("{0} 个文件", activeCount) : uiText("无变更")].filter(Boolean).join(" · ")}</small>
            </span>
            {hasStats ? <span class="file-totals"><b>+{totalAdded}</b> <i>-{totalRemoved}</i></span> : null}
            <ChevronRightIcon size={13} />
          </button>
        </div>
        {previewFiles.length > 0 ? (
          <div class="header-summary-section">
            <h3>{uiText("变更文件")}</h3>
            {previewFiles.map((file) => {
              const path = file.relPath || file.path;
              const { fileName, dirPath } = splitDisplayPath(path);
              return (
                <button key={`${file.folderId ?? ""}:${path}`} type="button"
                  class="header-summary-row header-summary-file" title={path}
                  onClick={() => activate(() => onOpenReview(file.path))}>
                  <FileCodeIcon size={14} />
                  <span class="header-summary-primary">
                    <span>{fileName}</span>
                    {dirPath ? <small>{dirPath}</small> : null}
                  </span>
                </button>
              );
            })}
            {activeCount > previewFiles.length ? (
              <button type="button" class="header-summary-row header-summary-link"
                onClick={() => activate(() => onOpenReview())}>{uiText("查看全部 {0} 个变更文件", activeCount)}</button>
            ) : null}
          </div>
        ) : null}
        <div class="header-summary-tools">
          <button type="button" onClick={() => activate(onOpenFiles)}><FolderIcon size={14} /> {uiText("项目文件")}</button>
          <button type="button" onClick={() => activate(onOpenTerminal)}>
            <TerminalIcon size={14} /> {uiText("终端")}
            {terminalActive ? <span class="ui-dot ui-dot-run" aria-label={uiText("终端运行中")} /> : null}
          </button>
        </div>
      </section>
    </div>
  );
}
