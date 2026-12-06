import { uiText } from "../lib/i18n";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ProviderQuotasPayload, RegisteredProject, SessionSnapshot } from "@shared/types";
import type { ColorSchemePref } from "../lib/appearance";
import { formatShortcutHint } from "../lib/shortcuts";
import {
  DownloadIcon,
  FolderIcon,
  GitBranchIcon,
  MoonIcon,
  PanelRightIcon,
  PencilIcon,
  SearchIcon,
  ServerIcon,
  SidebarIcon,
  SunIcon
} from "./Icons";
import { QuotaPopover } from "./QuotaPopover";

export type { ColorSchemePref };

interface HeaderBarProps {
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  fallbackSessionTitle?: string;
  connectionState: "connecting" | "connected" | "disconnected";
  sidebarCollapsed: boolean;
  workbenchOpen: boolean;
  resolvedTheme: "light" | "dark";
  quotas: ProviderQuotasPayload | null;
  quotasLoading: boolean;
  onEnsureFreshQuotas: () => void;
  onRefreshQuotas: () => void;
  onOpenProviderSettings: () => void;
  onToggleSidebar: () => void;
  onToggleWorkbench: () => void;
  onToggleTheme: () => void;
  onRenameSession: (name: string) => Promise<void>;
  onOpenServiceDialog: () => void;
  onOpenCommandPalette?: () => void;
  onOpenTreeDrawer?: () => void;
  onExportHandoff?: () => void;
  onExportRaw?: () => Promise<void> | void;
}

export function HeaderBar({
  project,
  snapshot,
  fallbackSessionTitle,
  connectionState,
  sidebarCollapsed,
  workbenchOpen,
  resolvedTheme,
  quotas,
  quotasLoading,
  onEnsureFreshQuotas,
  onRefreshQuotas,
  onOpenProviderSettings,
  onToggleSidebar,
  onToggleWorkbench,
  onToggleTheme,
  onRenameSession,
  onOpenServiceDialog,
  onOpenCommandPalette,
  onOpenTreeDrawer,
  onExportHandoff,
  onExportRaw
}: HeaderBarProps) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(snapshot.sessionName || "");
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  const exportWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraftName(snapshot.sessionName || "");
    setExportMenuOpen(false);
  }, [snapshot.sessionName, snapshot.sessionKey]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (exportWrapRef.current && !exportWrapRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [exportMenuOpen]);

  const commitName = async (value: string) => {
    setEditingName(false);
    const trimmed = value.trim();
    if (!trimmed || trimmed === (snapshot.sessionName || "")) return;
    await onRenameSession(trimmed);
  };

  const badgeVariant =
    snapshot.statusLabel === "运行中"
      ? "running"
      : snapshot.statusLabel === "等待输入"
        ? "waiting"
        : snapshot.statusLabel === "出错" ||
            snapshot.statusLabel === "已中断" ||
            connectionState === "disconnected"
          ? "error"
          : "";

  const dotVariant =
    snapshot.statusLabel === "运行中"
      ? "running"
      : snapshot.statusLabel === "等待输入"
        ? "waiting_input"
        : snapshot.statusLabel === "已中断" ||
            snapshot.statusLabel === "出错" ||
            connectionState === "disconnected"
          ? "error"
          : connectionState === "connected"
            ? "connected"
            : "";

  const activeFolder = project?.folders.find((f) => f.path === snapshot.cwd);
  const isMultiFolder = (project?.folders.length ?? 0) > 1;
  const projectDisplayName = project?.name || snapshot.projectName;
  const isEmptySession = snapshot.turns.length === 0;
  const showStatusBadge =
    connectionState !== "connected" ||
    snapshot.processState === "reclaimed" ||
    snapshot.statusLabel === "运行中" ||
    snapshot.statusLabel === "等待输入" ||
    snapshot.statusLabel === "出错" ||
    snapshot.statusLabel === "已中断";
  const sidebarKeyHint = formatShortcutHint("toggle_sidebar");
  const workbenchKeyHint = formatShortcutHint("toggle_workbench");
  const themeKeyHint = formatShortcutHint("toggle_theme");
  const themeTitle = resolvedTheme === "dark" ? uiText("切换到浅色模式 ({0})", themeKeyHint) : uiText("切换到深色模式 ({0})", themeKeyHint);
  const displaySessionTitle = snapshot.sessionName || fallbackSessionTitle || uiText("新会话");
  const sessionTitleTooltip = snapshot.sessionId
    ? uiText("点击重命名会话（会话 ID：{0}）", snapshot.sessionId)
    : uiText("点击重命名当前会话");

  return (
    <header class={`header-bar ${isEmptySession ? "is-empty" : ""}`}>
      <div class="header-left">
        <button
          type="button"
          class="control-btn control-icon-only"
          onClick={onToggleSidebar}
          data-tooltip={sidebarCollapsed ? uiText("展开项目与会话栏 ({0})", sidebarKeyHint) : uiText("收起项目与会话栏 ({0})", sidebarKeyHint)}
          aria-controls="workspace-navigation"
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? uiText("展开项目与会话栏") : uiText("收起项目与会话栏")}
        >
          <SidebarIcon />
        </button>

        <div class="header-breadcrumb">
          <span class="header-project-crumb" data-tooltip={snapshot.cwd}>
            {projectDisplayName}
          </span>
          <span class="header-sep" aria-hidden="true">/</span>

          {editingName ? (
            <input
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
                if (e.key === "Escape") e.currentTarget.value = snapshot.sessionName || "";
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
                setDraftName(snapshot.sessionName || "");
                setEditingName(true);
              }}
              data-tooltip={sessionTitleTooltip}
            >
              <span class="session-title-text">{displaySessionTitle}</span>
              <PencilIcon class="session-title-edit-icon" />
            </button>
          )}
        </div>

        {showStatusBadge ? (
          <span class={`status-badge ${snapshot.processState === "reclaimed" ? "" : badgeVariant}`} data-tooltip={snapshot.processState === "reclaimed"
            ? uiText("已卸载会话，再次打开或发送消息即可恢复。")
            : uiText("连接状态：{0}", connectionState)}>
            {snapshot.processState !== "reclaimed" ? <span class={`status-dot ${dotVariant}`} /> : null}
            <span>
              {connectionState === "disconnected"
                ? uiText("重连中")
                : connectionState === "connecting"
                  ? uiText("连接中")
                  : uiText(snapshot.processState === "reclaimed" ? "已卸载" : snapshot.statusLabel)}
            </span>
          </span>
        ) : null}
      </div>

      <div class="header-right">
        {isMultiFolder && activeFolder && activeFolder.name !== projectDisplayName ? (
          <span class="header-folder-pill" data-tooltip={uiText("当前会话工作目录：{0}", activeFolder.path)}>
            <FolderIcon size={12} />
            <span>{activeFolder.name}</span>
          </span>
        ) : null}

        {onOpenCommandPalette ? (
          <button
            type="button"
            class="control-btn control-icon-only"
            onClick={onOpenCommandPalette}
            data-tooltip={uiText("全局命令面板 ({0})", formatShortcutHint("command_palette"))}
            aria-label={uiText("打开全局命令面板")}
          >
            <SearchIcon size={13} />
          </button>
        ) : null}

        {!isEmptySession && onOpenTreeDrawer ? (
          <button
            type="button"
            class="control-btn header-tree-btn"
            onClick={onOpenTreeDrawer}
            data-tooltip={uiText("浏览或切换会话分支树 (/tree)")}
            aria-label={uiText("会话分支树")}
          >
            <GitBranchIcon size={13} />
            {(snapshot.treeBranchCount ?? 1) > 1 ? (
              <span class="header-tree-count">{snapshot.treeBranchCount}</span>
            ) : null}
          </button>
        ) : null}

        {!isEmptySession && (onExportHandoff || onExportRaw) ? (
          <div ref={exportWrapRef} class="header-export-wrap">
            <button
              type="button"
              class={`control-btn control-icon-only ${exportMenuOpen ? "is-active" : ""}`}
              onClick={() => setExportMenuOpen((v) => !v)}
              data-tooltip={uiText("导出会话交接摘要或原始记录")}
              aria-label={uiText("导出会话")}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
            >
              <DownloadIcon />
            </button>
            {exportMenuOpen ? (
              <div class="header-export-menu" role="menu" aria-label={uiText("导出会话方式")}>
                {onExportHandoff ? (
                  <button
                    type="button"
                    role="menuitem"
                    class="header-export-item"
                    disabled={snapshot.isStreaming}
                    onClick={() => {
                      setExportMenuOpen(false);
                      onExportHandoff();
                    }}
                  >
                    <span class="header-export-item-title">{uiText("AI 总结交接 (/export)")}</span>
                    <span class="header-export-item-sub">{uiText("提炼结构化跨 Agent 接力提示词")}</span>
                  </button>
                ) : null}
                {onExportRaw ? (
                  <button
                    type="button"
                    role="menuitem"
                    class="header-export-item"
                    onClick={() => {
                      setExportMenuOpen(false);
                      void onExportRaw();
                    }}
                  >
                    <span class="header-export-item-title">{uiText("导出原始记录 (.md)")}</span>
                    <span class="header-export-item-sub">{uiText("零消耗直接下载脱敏 Markdown")}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <QuotaPopover
          quotas={quotas}
          loading={quotasLoading}
          onEnsureFresh={onEnsureFreshQuotas}
          onRefresh={onRefreshQuotas}
          onOpenProviderSettings={onOpenProviderSettings}
        />

        <button
          type="button"
          class="control-btn control-icon-only header-theme-btn"
          onClick={onToggleTheme}
          data-tooltip={themeTitle}
          aria-label={themeTitle}
        >
          {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
        </button>

        {sidebarCollapsed ? (
          <button
            type="button"
            class="control-btn control-icon-only header-service-btn"
            onClick={onOpenServiceDialog}
            data-tooltip={uiText("查看本地后台服务状态与停止服务")}
            aria-label={uiText("查看本地后台服务状态")}
          >
            <ServerIcon />
          </button>
        ) : null}

        <button
          type="button"
          class={`control-btn header-workbench-btn ${workbenchOpen ? "is-active" : ""}`}
          onClick={onToggleWorkbench}
          aria-controls="workspace-workbench"
          aria-label={workbenchOpen ? uiText("收起工作台") : uiText("打开工作台")}
          aria-expanded={workbenchOpen}
          data-tooltip={workbenchOpen ? uiText("收起右侧工作台预览 ({0})", workbenchKeyHint) : uiText("展开右侧工作台预览 ({0})", workbenchKeyHint)}
        >
          <PanelRightIcon class="control-icon" />
          <span>{uiText("工作台")}</span>
        </button>
      </div>
    </header>
  );
}
