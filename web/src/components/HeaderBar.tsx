import { useEffect, useState } from "preact/hooks";
import type { ProviderQuotasPayload, RegisteredProject, SessionSnapshot } from "@shared/types";
import type { ColorSchemePref } from "../lib/appearance";
import {
  FolderIcon,
  MoonIcon,
  PanelRightIcon,
  PencilIcon,
  ServerIcon,
  SidebarIcon,
  SunIcon
} from "./Icons";
import { QuotaPopover } from "./QuotaPopover";

export type { ColorSchemePref };

interface HeaderBarProps {
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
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
}

export function HeaderBar({
  project,
  snapshot,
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
  onOpenServiceDialog
}: HeaderBarProps) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(snapshot.sessionName || "");

  useEffect(() => {
    setDraftName(snapshot.sessionName || "");
  }, [snapshot.sessionName, snapshot.sessionKey]);

  const commitName = async () => {
    setEditingName(false);
    const trimmed = draftName.trim();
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
  const themeTitle = resolvedTheme === "dark" ? "切换到浅色模式" : "切换到深色模式";

  return (
    <header class="header-bar">
      <div class="header-left">
        <button
          type="button"
          class="control-btn control-icon-only"
          onClick={onToggleSidebar}
          title={sidebarCollapsed ? "展开项目与会话栏 (⌘B)" : "收起项目与会话栏 (⌘B)"}
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? "展开项目与会话栏" : "收起项目与会话栏"}
        >
          <SidebarIcon />
        </button>

        <div class="header-breadcrumb">
          <span class="header-project-crumb" title={snapshot.cwd}>
            {project?.name || snapshot.projectName}
          </span>
          <span class="header-sep" aria-hidden="true">/</span>

          {editingName ? (
            <input
              class="session-name-input"
              value={draftName}
              placeholder="输入会话名称"
              onInput={(e) => setDraftName((e.target as HTMLInputElement).value)}
              onBlur={() => void commitName()}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitName();
                if (e.key === "Escape") {
                  setDraftName(snapshot.sessionName || "");
                  setEditingName(false);
                }
              }}
              autofocus
            />
          ) : (
            <button
              type="button"
              class="session-title-btn"
              onClick={() => setEditingName(true)}
              title="点击重命名当前会话"
            >
              <span class="session-title-text">
                {snapshot.sessionName ||
                  (snapshot.sessionFile ? `会话 ${snapshot.sessionId.slice(0, 8)}` : "新会话")}
              </span>
              <PencilIcon class="session-title-edit-icon" />
            </button>
          )}
        </div>

        <span class={`status-badge ${badgeVariant}`} title={`连接状态：${connectionState}`}>
          <span class={`status-dot ${dotVariant}`} />
          <span>
            {connectionState === "disconnected"
              ? "重连中"
              : connectionState === "connecting"
                ? "连接中"
                : snapshot.statusLabel}
          </span>
        </span>
      </div>

      <div class="header-right">
        {isMultiFolder && activeFolder ? (
          <span class="header-folder-pill" title={`当前会话工作目录：${activeFolder.path}`}>
            <FolderIcon size={12} />
            <span>{activeFolder.name}</span>
          </span>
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
          class="control-btn control-icon-only"
          onClick={onToggleTheme}
          title={themeTitle}
          aria-label={themeTitle}
        >
          {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
        </button>

        {sidebarCollapsed ? (
          <button
            type="button"
            class="control-btn control-icon-only"
            onClick={onOpenServiceDialog}
            title="查看本地后台服务状态与停止服务"
            aria-label="查看本地后台服务状态"
          >
            <ServerIcon />
          </button>
        ) : null}

        <button
          type="button"
          class={`control-btn ${workbenchOpen ? "is-active" : ""}`}
          onClick={onToggleWorkbench}
          aria-expanded={workbenchOpen}
          title={workbenchOpen ? "收起右侧工作台预览 (⌘\\)" : "展开右侧工作台预览 (⌘\\)"}
        >
          <PanelRightIcon class="control-icon" />
          <span>工作台</span>
        </button>
      </div>
    </header>
  );
}
