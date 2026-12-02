import type { HistoricalSessionMeta, RegisteredProject } from "@shared/types";
import { ProjectPicker } from "./Dropdown";
import { CloseIcon, PlusIcon, RefreshIcon } from "./Icons";

interface SidebarProps {
  projects: RegisteredProject[];
  currentProjectId: string;
  sessions: HistoricalSessionMeta[];
  activeSessionKey: string;
  activeSessionFile?: string;
  loadingSessions: boolean;
  onSelectProject: (projectId: string) => void;
  onNewSession: () => void;
  onResumeSession: (sessionId: string) => void;
  onRefreshSessions: () => void;
  onCloseMobileSidebar: () => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

export function Sidebar({
  projects,
  currentProjectId,
  sessions,
  activeSessionKey,
  activeSessionFile,
  loadingSessions,
  onSelectProject,
  onNewSession,
  onResumeSession,
  onRefreshSessions,
  onCloseMobileSidebar
}: SidebarProps) {
  return (
    <aside class="sidebar" aria-label="项目与会话导航">
      <div class="sidebar-top">
        <div class="brand-row">
          <div class="brand-title">
            <span class="brand-mark">π</span>
            <span>pi-web</span>
          </div>
          <button
            type="button"
            class="btn-ghost mobile-sidebar-close"
            onClick={onCloseMobileSidebar}
            aria-label="收起侧栏"
          >
            <CloseIcon />
          </button>
        </div>

        <ProjectPicker
          projects={projects}
          currentProjectId={currentProjectId}
          onSelect={onSelectProject}
        />

        <button type="button" class="btn-primary" onClick={onNewSession}>
          <PlusIcon />
          <span>新建会话</span>
        </button>
      </div>

      <div class="sidebar-section-head">
        <span>历史会话 ({sessions.length})</span>
        <button
          type="button"
          class="btn-ghost"
          onClick={onRefreshSessions}
          title="刷新会话列表"
          aria-label="刷新会话列表"
        >
          <RefreshIcon />
        </button>
      </div>

      <div class="session-list" role="list">
        {loadingSessions && sessions.length === 0 ? (
          <div class="session-empty-hint">正在读取会话列表…</div>
        ) : sessions.length === 0 ? (
          <div class="session-empty-hint">
            该项目尚无已保存的 Pi 会话；发送首条消息后会自动保存。
          </div>
        ) : (
          sessions.map((s) => {
            const isCurrent =
              (s.activeSessionKey && s.activeSessionKey === activeSessionKey) ||
              (activeSessionFile && s.filePath === activeSessionFile);
            const title = s.name || s.firstMessage;
            const dotClass = s.activeStatus ? `status-dot ${s.activeStatus}` : "status-dot";
            return (
              <button
                key={s.sessionId}
                type="button"
                role="listitem"
                class={`session-item ${isCurrent ? "active" : ""}`}
                onClick={() => onResumeSession(s.sessionId)}
                title={title}
              >
                <div class="session-item-title">
                  {s.isActiveInWeb ? <span class={dotClass} aria-label="活跃中" /> : null}
                  <span class="session-item-title-text">{title}</span>
                </div>
                <div class="session-item-meta">
                  <span>{s.messageCount} 条消息</span>
                  <span>{formatRelativeTime(s.modifiedAt)}</span>
                </div>
              </button>
            );
          })
        )}
      </div>

      <div class="sidebar-footnote">
        若某条历史会话仍在终端 <code>pi</code> TUI 中打开，请先退出终端会话再恢复，避免并发写入同一会话文件。
      </div>
    </aside>
  );
}
