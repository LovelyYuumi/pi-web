import { memo } from "preact/compat";
import type { ComponentChildren } from "preact";
import { serverText, uiText } from "../lib/i18n";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ProviderQuotasPayload, RegisteredProject, SessionSnapshot } from "@shared/types";
import { STANDALONE_SCOPE_ID } from "@shared/types";
import type { ColorSchemePref } from "../lib/appearance";
import { formatShortcutHint } from "../lib/shortcuts";
import { useMenuNavigation } from "./ui";
import {
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  KeyboardIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PencilIcon,
  SearchIcon,
  ServerIcon,
  SidebarIcon,
  SparklesIcon
} from "./Icons";
import { QuotaPopover } from "./QuotaPopover";
import { FloatingPopover } from "./FloatingPopover";

export type { ColorSchemePref };

interface HeaderBarProps {
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  fallbackSessionTitle?: string;
  connectionState: "connecting" | "connected" | "disconnected";
  sidebarCollapsed: boolean;
  workbenchOpen: boolean;
  quotas: ProviderQuotasPayload | null;
  quotaStatus: "idle" | "loading" | "failed";
  overviewSlot?: ComponentChildren;
  onEnsureFreshQuotas: () => void;
  onRefreshQuotas: () => void;
  onOpenProviderSettings: () => void;
  onOpenUsageAnalytics?: () => void;
  onToggleSidebar: () => void;
  onToggleWorkbench: () => void;
  onRenameSession: (name: string) => Promise<void>;
  onOpenServiceDialog: () => void;
  onOpenCommandPalette?: () => void;
  onFindConversation: (trigger: HTMLButtonElement) => void;
  onOpenTreeDrawer?: () => void;
  onOpenBtw?: () => void;
  onOpenRecap?: () => void;
  onOpenInitAgents?: () => void;
  onExportHandoff?: () => void;
  onExportRaw?: () => Promise<void> | void;
}

/**
 * Slim 44px 5-slot HeaderBar:
 *   1. Conditional sidebar toggle (visible when sidebar is collapsed or viewport <= 1100px)
 *   2. Breadcrumb: folder icon + project / session title (+ compact status dot when active/error)
 *   3. Status + Quota meter button (opens Quota & Service popover)
 *   4. Overflow menu (`⋯`): command palette, conversation search, session tree, export, local service
 *   5. Divider + Workbench icon toggle
 */
export const HeaderBar = memo(function HeaderBar({
  project,
  snapshot,
  fallbackSessionTitle,
  connectionState,
  sidebarCollapsed,
  workbenchOpen,
  quotas,
  quotaStatus,
  overviewSlot,
  onEnsureFreshQuotas,
  onRefreshQuotas,
  onOpenProviderSettings,
  onOpenUsageAnalytics,
  onToggleSidebar,
  onToggleWorkbench,
  onRenameSession,
  onOpenServiceDialog,
  onOpenCommandPalette,
  onFindConversation,
  onOpenTreeDrawer,
  onOpenBtw,
  onOpenRecap,
  onOpenInitAgents,
  onExportHandoff,
  onExportRaw
}: HeaderBarProps) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(snapshot.sessionName || fallbackSessionTitle || "");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const cancelEditRef = useRef(false);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const closeMoreMenu = useCallback(() => setMoreMenuOpen(false), []);

  const editableSessionTitle = snapshot.sessionName || fallbackSessionTitle || "";

  useEffect(() => {
    setDraftName(editableSessionTitle);
    setEditingName(false);
    setMoreMenuOpen(false);
  }, [snapshot.sessionKey]);

  useEffect(() => {
    if (!editingName) {
      setDraftName(editableSessionTitle);
    }
  }, [editableSessionTitle, editingName]);

  useEffect(() => {
    if (!editingName) return;
    const input = nameInputRef.current;
    if (!input) return;
    input.focus();
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch {
      // Ignore selection range errors on unsupported input environments.
    }
  }, [editingName]);

  useMenuNavigation(moreMenuOpen, closeMoreMenu, moreMenuRef, moreTriggerRef);

  const commitName = async (value: string) => {
    const cancelled = cancelEditRef.current;
    cancelEditRef.current = false;
    setEditingName(false);
    if (cancelled) {
      setDraftName(editableSessionTitle);
      return;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed === (snapshot.sessionName || "")) {
      setDraftName(editableSessionTitle);
      return;
    }
    if (!snapshot.sessionName && fallbackSessionTitle && trimmed === fallbackSessionTitle.trim()) {
      setDraftName(editableSessionTitle);
      return;
    }
    await onRenameSession(trimmed);
  };

  const dotState =
    connectionState === "disconnected" ? "ui-dot-error"
      : connectionState === "connecting" || snapshot.statusLabel === "等待输入" ? "ui-dot-wait"
      : snapshot.statusLabel === "运行中" ? "ui-dot-run"
      : snapshot.statusLabel === "已中断" || snapshot.statusLabel === "出错" ? "ui-dot-error"
      : "ui-dot-off";

  const activeFolder = project?.folders.find((f) => f.path === snapshot.cwd);
  const isMultiFolder = (project?.folders.length ?? 0) > 1;
  const standalone = snapshot.projectId === STANDALONE_SCOPE_ID;
  const projectDisplayName = standalone ? uiText("无项目会话") : project?.name || snapshot.projectName;
  const ScopeIcon = standalone ? FileTextIcon : FolderIcon;
  const isEmptySession = snapshot.turns.length === 0;
  const showStatusIndicator =
    connectionState !== "connected" ||
    snapshot.statusLabel === "运行中" ||
    snapshot.statusLabel === "等待输入" ||
    snapshot.statusLabel === "出错" ||
    snapshot.statusLabel === "已中断";

  const sidebarKeyHint = formatShortcutHint("toggle_sidebar");
  const workbenchKeyHint = formatShortcutHint("toggle_workbench");
  const paletteKeyHint = formatShortcutHint("command_palette");
  const displaySessionTitle = snapshot.sessionName || fallbackSessionTitle || uiText("新会话");
  const sessionTitleTooltip = snapshot.sessionId
    ? uiText("点击重命名会话（会话 ID：{0}）", snapshot.sessionId)
    : uiText("点击重命名当前会话");

  const statusSummary =
    connectionState === "disconnected"
      ? uiText("重连中")
      : connectionState === "connecting"
        ? uiText("连接中")
        : snapshot.isCompacting && snapshot.statusLabel === "运行中" ? uiText("正在压缩上下文") : uiText(snapshot.statusLabel);
  const statusText = connectionState === "connected" && snapshot.statusLabel === "运行中" && !snapshot.isCompacting
    ? serverText(snapshot.turns.at(-1)?.liveStatusText) || statusSummary
    : statusSummary;

  return (
    <header class={`header-bar ${isEmptySession ? "is-empty" : ""}`}>
      <div class="header-left">
        <button
          type="button"
          class={`ui-icon-btn ui-icon-btn-sm header-sidebar-toggle ${sidebarCollapsed ? "is-needed" : ""}`}
          onClick={onToggleSidebar}
          data-tooltip={sidebarCollapsed ? uiText("展开项目与会话栏 ({0})", sidebarKeyHint) : uiText("收起项目与会话栏 ({0})", sidebarKeyHint)}
          aria-controls="workspace-navigation"
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? uiText("展开项目与会话栏") : uiText("收起项目与会话栏")}
        >
          <SidebarIcon size={16} />
        </button>

        <div class="header-breadcrumb">
          <span class="header-project-crumb" data-tooltip={snapshot.cwd}>
            <ScopeIcon size={14} class="header-project-icon" />
            <span>{projectDisplayName}</span>
          </span>
          {isMultiFolder && activeFolder && activeFolder.name !== projectDisplayName ? (
            <>
              <span class="header-sep" aria-hidden="true">/</span>
              <span class="header-folder-crumb" data-tooltip={activeFolder.path}>{activeFolder.name}</span>
            </>
          ) : null}
          <span class="header-sep" aria-hidden="true">/</span>

          {editingName ? (
            <input
              ref={nameInputRef}
              class="session-name-input"
              value={draftName}
              placeholder={uiText("输入会话名称")}
              aria-label={uiText("会话名称")}
              onInput={(e) => setDraftName(e.currentTarget.value)}
              onBlur={(e) => void commitName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key !== "Enter" && e.key !== "Escape") return;
                e.preventDefault();
                if (e.key === "Escape") {
                  cancelEditRef.current = true;
                }
                e.currentTarget.blur();
                requestAnimationFrame(() => titleRef.current?.focus());
              }}
              autofocus
            />
          ) : (
            <button
              type="button"
              class="session-title-btn"
              ref={titleRef}
              onClick={() => {
                cancelEditRef.current = false;
                setDraftName(editableSessionTitle);
                setEditingName(true);
              }}
              data-tooltip={sessionTitleTooltip}
            >
              <span class="session-title-text">{displaySessionTitle}</span>
              <PencilIcon class="session-title-edit-icon" size={12} />
            </button>
          )}
        </div>

        {showStatusIndicator ? (
          <span
            class="ui-status header-live-status"
            data-tooltip={statusText}
          >
            <span class={`ui-dot ${dotState}`} aria-hidden="true" />
            <span class="header-live-label">{statusText}</span>
            <span class="header-live-short">{statusSummary}</span>
          </span>
        ) : null}
      </div>

      <div class="header-right">
        <QuotaPopover
          quotas={quotas}
          loading={quotaStatus === "loading"}
          failed={quotaStatus === "failed"}
          connectionState={connectionState}
          onEnsureFresh={onEnsureFreshQuotas}
          onRefresh={onRefreshQuotas}
          onOpenProviderSettings={onOpenProviderSettings}
          onOpenUsageAnalytics={onOpenUsageAnalytics}
          onOpenServiceDialog={onOpenServiceDialog}
        />

        <div ref={moreWrapRef} class="header-more-wrap">
          <button
            ref={moreTriggerRef}
            type="button"
            class={`ui-icon-btn ui-icon-btn-sm ${moreMenuOpen ? "is-on" : ""}`}
            onClick={() => setMoreMenuOpen((v) => !v)}
            data-tooltip={uiText("会话操作与视图菜单")}
            aria-label={uiText("会话菜单")}
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
          >
            <MoreHorizontalIcon size={16} />
          </button>

          <FloatingPopover
            open={moreMenuOpen}
            anchorRef={moreTriggerRef}
            panelRef={moreMenuRef}
            onClose={closeMoreMenu}
            preferredSide="down"
            align="end"
            className="header-more-menu"
            role="menu"
            ariaLabel={uiText("会话与工具菜单")}
            manageDismiss={false}
          >
              {onOpenCommandPalette ? (
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenCommandPalette();
                  }}
                >
                  <KeyboardIcon size={14} />
                  <span>{uiText("命令面板")}</span>
                  <kbd class="ui-kbd">{paletteKeyHint}</kbd>
                </button>
              ) : null}

              {!isEmptySession && (
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    if (moreTriggerRef.current) onFindConversation(moreTriggerRef.current);
                  }}
                >
                  <SearchIcon size={14} />
                  <span>{uiText("查找当前会话")}</span>
                </button>
              )}

              {!isEmptySession && onOpenTreeDrawer ? (
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenTreeDrawer();
                  }}
                >
                  <GitBranchIcon size={14} />
                  <span>{uiText("会话分支树 (/tree)")}</span>
                  {(snapshot.treeBranchCount ?? 1) > 1 ? (
                    <span class="ui-count">{snapshot.treeBranchCount}</span>
                  ) : null}
                </button>
              ) : null}

              {onOpenBtw ? (
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenBtw();
                  }}
                >
                  <SparklesIcon size={14} />
                  <span>{uiText("旁白快问 (/btw)")}</span>
                </button>
              ) : null}

              {!isEmptySession && onOpenRecap ? (
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenRecap();
                  }}
                >
                  <FileTextIcon size={14} />
                  <span>{uiText("进展速览 (/recap)")}</span>
                </button>
              ) : null}

              {onOpenInitAgents ? (
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenInitAgents();
                  }}
                >
                  <FileTextIcon size={14} />
                  <span>{uiText("初始化 AGENTS.md (/init)")}</span>
                </button>
              ) : null}

              {!isEmptySession && (onExportHandoff || onExportRaw) ? (
                <>
                  <div class="header-menu-sep" role="separator" />
                  {onExportHandoff ? (
                    <button
                      type="button"
                      role="menuitem"
                      class="header-menu-item"
                      disabled={snapshot.isStreaming}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onExportHandoff();
                      }}
                    >
                      <DownloadIcon size={14} />
                      <span>{uiText("AI 总结交接 (/export)")}</span>
                    </button>
                  ) : null}
                  {onExportRaw ? (
                    <button
                      type="button"
                      role="menuitem"
                      class="header-menu-item"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void onExportRaw();
                      }}
                    >
                      <DownloadIcon size={14} />
                      <span>{uiText("导出原始记录 (.md)")}</span>
                    </button>
                  ) : null}
                </>
              ) : null}

              <div class="header-menu-sep" role="separator" />

              <button
                type="button"
                role="menuitem"
                class="header-menu-item"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenServiceDialog();
                }}
              >
                <ServerIcon size={14} />
                <span>{uiText("本地服务与更新")}</span>
              </button>
          </FloatingPopover>
        </div>

        {overviewSlot}
        <span class="header-vsep" aria-hidden="true" />

        <button
          type="button"
          class={`ui-icon-btn ui-icon-btn-sm header-workbench-btn ${workbenchOpen ? "is-on" : ""}`}
          onClick={onToggleWorkbench}
          aria-controls="workspace-workbench"
          aria-label={workbenchOpen ? uiText("收起工作台") : uiText("打开工作台")}
          aria-expanded={workbenchOpen}
          data-tooltip={
            workbenchOpen
              ? uiText("收起工作台 ({0})", workbenchKeyHint)
              : uiText("打开工作台 ({0})", workbenchKeyHint)
          }
        >
          <PanelRightIcon size={16} />
        </button>
      </div>
    </header>
  );
});
