import type { SessionFileChangeSummary } from "@shared/types";
import type { JSX, Ref } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import { splitDisplayPath, summarizeChangeTotals } from "../lib/turn-file-ui";
import {
  ChevronRightIcon, FileCodeIcon, FolderIcon, GitBranchIcon, SessionSummaryIcon, TerminalIcon
} from "./Icons";

interface SessionOverviewProps {
  id: string;
  branch?: string;
  turnsCount: number;
  sessionChanges: SessionFileChangeSummary[];
  terminalActive: boolean;
  onOpenReview: (focusPath?: string) => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
}

interface SessionOverviewCardProps extends SessionOverviewProps {
  open: boolean;
  onAction?: () => void;
  popover?: "auto";
  onToggle?: JSX.GenericEventHandler<HTMLElement>;
}

export function SessionOverviewCard({
  id,
  open,
  onAction,
  popover,
  onToggle,
  branch,
  turnsCount,
  sessionChanges,
  terminalActive,
  onOpenReview,
  onOpenFiles,
  onOpenTerminal
}: SessionOverviewCardProps) {
  const { totalAdded, totalRemoved, hasStats, activeCount } = summarizeChangeTotals(sessionChanges);
  const previewFiles = sessionChanges.filter((file) => !file.reverted).slice(0, 4);
  const runAction = (action: () => void) => {
    onAction?.();
    action();
  };

  return (
    <section id={id} class="header-summary-card" hidden={!popover && !open} popover={popover}
      onToggle={onToggle} aria-labelledby={id + "-title"}>
      <div class="header-summary-heading">
        <h2 id={id + "-title"}>{uiText("会话摘要")}</h2>
        <p class="header-summary-turns">{uiText("{0} 轮对话", turnsCount)}</p>
      </div>
      <div class="header-summary-section">
        <button
          type="button"
          class="header-summary-row header-summary-review"
          onClick={() => runAction(() => onOpenReview())}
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
                onClick={() => runAction(() => onOpenReview(file.path))}>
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
                onClick={() => runAction(() => onOpenReview())}>{uiText("查看全部 {0} 个变更文件", activeCount)}</button>
            ) : null}
          </div>
        ) : null}
        <div class="header-summary-tools">
          <button type="button" onClick={() => runAction(onOpenFiles)}><FolderIcon size={14} /> {uiText("项目文件")}</button>
          <button type="button" onClick={() => runAction(onOpenTerminal)}>
            <TerminalIcon size={14} /> {uiText("终端")}
            {terminalActive ? <span class="ui-dot ui-dot-run" aria-label={uiText("终端运行中")} /> : null}
          </button>
        </div>
      </section>
  );
}

export function SessionOverviewToggle({ panelId, open, onToggle, triggerRef, popoverTarget }: {
  panelId: string;
  open: boolean;
  onToggle: JSX.MouseEventHandler<HTMLButtonElement>;
  triggerRef?: Ref<HTMLButtonElement>;
  popoverTarget?: string;
}) {
  const label = uiText("会话摘要");
  return (
    <button
      ref={triggerRef}
      type="button"
      class={`ui-icon-btn ui-icon-btn-sm header-summary-trigger ${open ? "is-on" : ""}`}
      onClick={onToggle}
      aria-label={label}
      aria-controls={panelId}
      aria-expanded={open}
      popovertarget={popoverTarget}
      data-tooltip={label}
    >
      <SessionSummaryIcon size={16} />
    </button>
  );
}

const supportsAnchoredPopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype
  && typeof CSS !== "undefined" && CSS.supports("top", "anchor(bottom)");

export function SessionOverviewPreview(props: SessionOverviewProps) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function dismiss() {
    if (supportsAnchoredPopover) wrapper.current?.querySelector<HTMLElement>("[popover]")?.hidePopover();
    setOpen(false);
  }

  useLayoutEffect(() => {
    if (!open) return;
    function dismissOutside(event: Event) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) dismiss();
    }
    if (!supportsAnchoredPopover) document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    window.addEventListener("blur", dismiss);
    return () => {
      if (!supportsAnchoredPopover) document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
      window.removeEventListener("blur", dismiss);
    };
  }, [open]);

  function dismissFromPanel() {
    trigger.current?.focus({ preventScroll: true });
    dismiss();
  }

  return (
    <div class="header-summary-preview" ref={wrapper}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismissFromPanel();
      }}>
      <SessionOverviewToggle panelId={props.id} open={open} triggerRef={trigger}
        popoverTarget={supportsAnchoredPopover ? props.id : undefined}
        onToggle={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          if (!supportsAnchoredPopover) setOpen((visible) => !visible);
        }} />
      <SessionOverviewCard {...props} open={open}
        onAction={dismissFromPanel}
        popover={supportsAnchoredPopover ? "auto" : undefined}
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))} />
    </div>
  );
}
