import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { HistoricalSessionMeta, RegisteredProject } from "@shared/types";
import { formatShortcutHint } from "../lib/shortcuts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  FolderPlusIcon,
  KeyboardIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  SlidersIcon,
  SunIcon
} from "./Icons";

interface SidebarProps {
  projects: RegisteredProject[];
  currentProjectId: string;
  sessionsByProject: Record<string, HistoricalSessionMeta[]>;
  activeSessionKey: string;
  activeSessionFile?: string;
  loadingSessions: boolean;
  resolvedTheme: "light" | "dark";
  focusSearchSeq?: number;
  onSelectProject: (projectId: string) => void;
  onNewSession: (projectId?: string, folderId?: string) => void;
  onResumeSession: (projectId: string, sessionId: string) => void;
  onRefreshAll: () => void;
  onOpenCreateProject: () => void;
  onOpenManageProject: (project: RegisteredProject) => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onCloseMobileSidebar: () => void;
}

function formatCompactTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}d`;
  return new Date(ts).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function Sidebar({
  projects,
  currentProjectId,
  sessionsByProject,
  activeSessionKey,
  activeSessionFile,
  loadingSessions,
  resolvedTheme,
  focusSearchSeq,
  onSelectProject,
  onNewSession,
  onResumeSession,
  onRefreshAll,
  onOpenCreateProject,
  onOpenManageProject,
  onToggleTheme,
  onOpenSettings,
  onOpenShortcuts,
  onCloseMobileSidebar
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusSearchSeq && focusSearchSeq > 0) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [focusSearchSeq]);

  // Ensure current active project is expanded automatically when switched
  useEffect(() => {
    if (!currentProjectId) return;
    setExpanded((prev) => (prev[currentProjectId] === false ? prev : { ...prev, [currentProjectId]: true }));
  }, [currentProjectId]);

  const trimmedQuery = query.trim().toLowerCase();

  const filteredTree = useMemo(() => {
    return projects
      .map((project) => {
        const list = sessionsByProject[project.projectId] || [];
        if (!trimmedQuery) {
          return { project, sessions: list };
        }
        const projectMatch =
          project.name.toLowerCase().includes(trimmedQuery) ||
          project.folders.some((f) => f.path.toLowerCase().includes(trimmedQuery) || f.name.toLowerCase().includes(trimmedQuery));
        const matchingSessions = list.filter((s) => {
          const title = (s.name || s.firstMessage || "").toLowerCase();
          return title.includes(trimmedQuery) || (s.folderName || "").toLowerCase().includes(trimmedQuery);
        });
        if (!projectMatch && matchingSessions.length === 0) return null;
        return {
          project,
          sessions: matchingSessions.length > 0 ? matchingSessions : list
        };
      })
      .filter((x): x is { project: RegisteredProject; sessions: HistoricalSessionMeta[] } => x !== null);
  }, [projects, sessionsByProject, trimmedQuery]);

  const toggleProjectExpand = (projectId: string) => {
    setExpanded((prev) => {
      const currentlyOpen = prev[projectId] ?? projectId === currentProjectId;
      return { ...prev, [projectId]: !currentlyOpen };
    });
  };

  const themeLabel = resolvedTheme === "dark" ? "深色" : "浅色";
  const newSessionHint = formatShortcutHint("new_session");
  const searchHint = formatShortcutHint("focus_search");
  const settingsHint = formatShortcutHint("open_settings");
  const shortcutsHint = formatShortcutHint("show_shortcuts");
  const themeToggleTitle =
    resolvedTheme === "dark"
      ? `切换到浅色模式 (${formatShortcutHint("toggle_theme")})`
      : `切换到深色模式 (${formatShortcutHint("toggle_theme")})`;

  return (
    <aside class="sidebar" aria-label="项目与会话导航">
      <div class="sidebar-top">
        <div class="brand-row">
          <div class="brand-title">
            <span class="brand-mark">π</span>
            <span>Pi Studio</span>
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

        <button
          type="button"
          class="sidebar-new-btn"
          onClick={() => onNewSession(currentProjectId)}
          title={`新建会话 (${newSessionHint})`}
        >
          <PlusIcon />
          <span>新建会话</span>
        </button>

        <div class="sidebar-search-box">
          <SearchIcon class="sidebar-search-icon" />
          <input
            ref={searchInputRef}
            type="text"
            class="sidebar-search-input clean-input"
            placeholder={`过滤项目或会话… (${searchHint})`}
            aria-label="过滤项目或会话"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          {query ? (
            <button
              type="button"
              class="sidebar-search-clear"
              onClick={() => setQuery("")}
              aria-label="清空过滤词"
            >
              <CloseIcon size={12} />
            </button>
          ) : null}
        </div>
      </div>

      <div class="sidebar-section-head">
        <span>Projects ({projects.length})</span>
        <div class="sidebar-head-actions">
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={onOpenCreateProject}
            title="新增项目"
            aria-label="新增项目"
          >
            <FolderPlusIcon size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={onRefreshAll}
            title="刷新项目与会话列表"
            aria-label="刷新项目与会话列表"
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </div>

      <div class="project-tree-scroll" role="tree" aria-label="项目列表">
        {filteredTree.length === 0 ? (
          <div class="session-empty-hint">
            {trimmedQuery ? "没有匹配的项目或会话。" : "暂无项目，点击右上角文件夹图标添加本地项目。"}
          </div>
        ) : (
          filteredTree.map(({ project, sessions }) => {
            const isActiveProject = project.projectId === currentProjectId;
            const isOpen = trimmedQuery ? true : (expanded[project.projectId] ?? isActiveProject);
            const isMultiFolder = project.folders.length > 1;

            return (
              <div key={project.projectId} class="tree-project-group" role="treeitem" aria-expanded={isOpen}>
                <div class={`tree-project-row ${isActiveProject ? "is-current" : ""}`}>
                  <button
                    type="button"
                    class="tree-project-main"
                    onClick={() => {
                      if (!isOpen) toggleProjectExpand(project.projectId);
                      onSelectProject(project.projectId);
                    }}
                    title={`${project.name}\n主目录：${project.cwd}${isMultiFolder ? `\n共 ${project.folders.length} 个目录` : ""}`}
                  >
                    <span
                      class="tree-chevron-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleProjectExpand(project.projectId);
                      }}
                    >
                      {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                    </span>
                    <FolderIcon size={14} class="tree-project-icon" />
                    <span class="tree-project-name">{project.name}</span>
                    {isMultiFolder ? (
                      <span class="tree-folder-badge" title={`包含 ${project.folders.length} 个目录`}>
                        {project.folders.length}
                      </span>
                    ) : null}
                  </button>

                  <div class="tree-project-actions">
                    <button
                      type="button"
                      class="tree-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNewSession(project.projectId);
                      }}
                      title={`在 ${project.name} 中新建会话`}
                      aria-label={`在 ${project.name} 中新建会话`}
                    >
                      <PlusIcon size={13} />
                    </button>
                    <button
                      type="button"
                      class="tree-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenManageProject(project);
                      }}
                      title={`管理 ${project.name} 的目录与默认主目录`}
                      aria-label={`管理 ${project.name}`}
                    >
                      <SettingsIcon size={13} />
                    </button>
                  </div>
                </div>

                {isOpen ? (
                  <div class="tree-sessions-list" role="group">
                    {loadingSessions && sessions.length === 0 ? (
                      <div class="tree-session-empty">读取会话中…</div>
                    ) : sessions.length === 0 ? (
                      <div class="tree-session-empty">尚无历史会话</div>
                    ) : (
                      sessions.map((s) => {
                        const isCurrentSession =
                          (s.activeSessionKey && s.activeSessionKey === activeSessionKey) ||
                          (activeSessionFile && s.filePath === activeSessionFile);
                        const title = s.name || s.firstMessage;
                        const dotClass = s.activeStatus ? `status-dot ${s.activeStatus}` : "status-dot";
                        const showFolderTag =
                          isMultiFolder && s.folderName && s.folderId !== project.defaultFolderId;

                        return (
                          <button
                            key={s.sessionId}
                            type="button"
                            class={`tree-session-item ${isCurrentSession ? "active" : ""}`}
                            onClick={() => onResumeSession(project.projectId, s.sessionId)}
                            title={title}
                          >
                            <span class="tree-session-left">
                              {s.isActiveInWeb ? <span class={dotClass} aria-label="活跃中" /> : null}
                              <span class="tree-session-title">{title}</span>
                              {showFolderTag ? (
                                <span class="tree-session-folder-tag">{s.folderName}</span>
                              ) : null}
                            </span>
                            <span class="tree-session-time">{formatCompactTime(s.modifiedAt)}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      <div class="sidebar-footer">
        <div class="sidebar-footer-row">
          <button
            type="button"
            class="footer-pill-btn"
            onClick={onToggleTheme}
            title={themeToggleTitle}
          >
            {resolvedTheme === "dark" ? <MoonIcon size={14} /> : <SunIcon size={14} />}
            <span>{themeLabel}</span>
          </button>

          <button
            type="button"
            class="footer-pill-btn"
            onClick={onOpenSettings}
            title={`外观与排版、模型管理、Provider 认证、自定义端点与本地服务 (${settingsHint})`}
          >
            <SlidersIcon size={13} />
            <span>设置</span>
          </button>

          <button
            type="button"
            class="footer-pill-icon-btn"
            onClick={onOpenShortcuts}
            title={`查看键盘快捷键 (${shortcutsHint})`}
            aria-label={`查看键盘快捷键 (${shortcutsHint})`}
          >
            <KeyboardIcon size={14} />
          </button>
        </div>

        <p class="sidebar-tui-note">
          如需在独立终端接管会话，可直接在工作台「终端」一键切换 Pi TUI，避免外部并发写同一会话文件。
        </p>
      </div>
    </aside>
  );
}
