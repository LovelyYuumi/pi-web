import { useEffect, useState } from "preact/hooks";
import type { SessionSnapshot, ThinkingLevel } from "@shared/types";
import { ModelPicker, ThinkingPicker } from "./Dropdown";
import {
  ContextRingIcon,
  MonitorIcon,
  MoonIcon,
  PencilIcon,
  ServerIcon,
  SidebarIcon,
  SunIcon
} from "./Icons";

export type ColorSchemePref = "system" | "light" | "dark";

interface HeaderBarProps {
  snapshot: SessionSnapshot;
  connectionState: "connecting" | "connected" | "disconnected";
  sidebarCollapsed: boolean;
  themePref: ColorSchemePref;
  onToggleSidebar: () => void;
  onCycleTheme: () => void;
  onChangeModel: (provider: string, modelId: string) => void;
  onChangeThinking: (level: ThinkingLevel) => void;
  onRenameSession: (name: string) => Promise<void>;
  onCompact: () => Promise<void>;
  onOpenServiceDialog: () => void;
}

export function HeaderBar({
  snapshot,
  connectionState,
  sidebarCollapsed,
  themePref,
  onToggleSidebar,
  onCycleTheme,
  onChangeModel,
  onChangeThinking,
  onRenameSession,
  onCompact,
  onOpenServiceDialog
}: HeaderBarProps) {
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(snapshot.sessionName || "");
  const [compactingManual, setCompactingManual] = useState(false);

  useEffect(() => {
    setDraftName(snapshot.sessionName || "");
  }, [snapshot.sessionName, snapshot.sessionKey]);

  const commitName = async () => {
    setEditingName(false);
    const trimmed = draftName.trim();
    if (!trimmed || trimmed === (snapshot.sessionName || "")) return;
    await onRenameSession(trimmed);
  };

  const handleCompactClick = async () => {
    if (compactingManual || snapshot.isStreaming || snapshot.isCompacting) return;
    setCompactingManual(true);
    try {
      await onCompact();
    } finally {
      setCompactingManual(false);
    }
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

  const contextPercent = snapshot.stats?.contextUsage?.percent;
  const totalTokens = snapshot.stats?.tokens.total ?? 0;
  const themeTitle =
    themePref === "system"
      ? "主题：跟随系统（点击切换）"
      : themePref === "light"
        ? "主题：浅色（点击切换）"
        : "主题：深色（点击切换）";

  return (
    <header class="header-bar">
      <div class="header-left">
        <button
          type="button"
          class="control-btn control-icon-only"
          onClick={onToggleSidebar}
          title={sidebarCollapsed ? "展开项目与会话栏" : "收起项目与会话栏"}
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? "展开项目与会话栏" : "收起项目与会话栏"}
        >
          <SidebarIcon />
        </button>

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
        <ModelPicker
          model={snapshot.model}
          availableModels={snapshot.availableModels}
          disabled={snapshot.isStreaming}
          onSelect={onChangeModel}
        />

        {snapshot.availableThinkingLevels.length > 1 ? (
          <ThinkingPicker
            level={snapshot.thinkingLevel}
            levels={snapshot.availableThinkingLevels}
            disabled={snapshot.isStreaming}
            onSelect={onChangeThinking}
          />
        ) : null}

        {snapshot.stats ? (
          <button
            type="button"
            class="control-btn"
            disabled={compactingManual || snapshot.isStreaming || snapshot.isCompacting}
            onClick={() => void handleCompactClick()}
            title={`累计用量 ${totalTokens.toLocaleString()} tokens，点击压缩上下文`}
          >
            <ContextRingIcon percent={contextPercent} />
            <span>
              {snapshot.isCompacting || compactingManual
                ? "压缩中…"
                : contextPercent !== null && contextPercent !== undefined
                  ? `${Math.round(contextPercent)}%`
                  : "压缩"}
            </span>
          </button>
        ) : null}

        <button
          type="button"
          class="control-btn control-icon-only"
          onClick={onCycleTheme}
          title={themeTitle}
          aria-label={themeTitle}
        >
          {themePref === "light" ? <SunIcon /> : themePref === "dark" ? <MoonIcon /> : <MonitorIcon />}
        </button>

        <button
          type="button"
          class="control-btn"
          onClick={onOpenServiceDialog}
          title="查看本地后台服务状态与停止服务"
        >
          <ServerIcon class="control-icon" />
          <span>服务</span>
        </button>
      </div>
    </header>
  );
}
