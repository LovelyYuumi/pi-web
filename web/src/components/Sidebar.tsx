import { uiText, currentLanguage, type Language } from "../lib/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { HistoricalSessionMeta, RegisteredProject, SessionTextMatch, SessionUiStateSnapshot } from "@shared/types";
import type { WorktreeListItem } from "../lib/api";
import { sessionUiStateId } from "@shared/types";
import { useSessionSearch } from "../lib/use-session-search";
import { formatShortcutHint } from "../lib/shortcuts";
import {
  applySavedOrder,
  readProjectOrder,
  readSessionOrderByProject,
  readSidebarExpanded,
  reorderIds,
  SIDEBAR_EXPANDED_KEY,
  SIDEBAR_PROJECT_ORDER_KEY,
  SIDEBAR_SESSION_ORDER_KEY,
  writeProjectOrder,
  writeSessionOrderByProject,
  writeSidebarExpanded
} from "../lib/sidebar-preferences";
import { useSmoothReorder, type ReorderMeta } from "../lib/use-smooth-reorder";
import { parseSessionDisplayTitle } from "../lib/sidebar-visuals";
import { SessionActionMenu, type SessionRowAction } from "./SessionActionMenu";
import {
  ArchiveIcon,
  BookOpenIcon,
  ClockIcon,
  CloseIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GripVerticalIcon,
  KeyboardIcon,
  PinIcon,
  PlusIcon,
  ProjectFolderIcon,
  RefreshIcon,
  SearchIcon,
  FolderTreeIcon,
  SidebarIcon,
  SlidersIcon
} from "./Icons";
import "../styles/sidebar-filters.css";

type SidebarFilter = "all" | "active" | "unread" | "pinned";

interface SidebarProps {
  drawer: boolean;
  open: boolean;
  projects: RegisteredProject[];
  currentProjectId: string;
  sessionsByProject: Record<string, HistoricalSessionMeta[]>;
  activeSessionKey: string;
  activeSessionFile?: string;
  activeSessionStatus?: "running" | "waiting_input";
  sessionUiState?: SessionUiStateSnapshot | null;
  loadingSessions: boolean;
  focusSearchSeq?: number;
  onSelectProject: (projectId: string) => void;
  onNewSession: (projectId?: string, folderId?: string) => void;
  onResumeSession: (projectId: string, session: HistoricalSessionMeta, hit?: SessionTextMatch) => void;
  onOpenSessionLibrary: (project: RegisteredProject) => void;
  onSessionAction: (project: RegisteredProject, session: HistoricalSessionMeta, action: SessionRowAction) => Promise<void>;
  onRefreshAll: () => void;
  onOpenCreateProject: () => void;
  onOpenManageProject: (project: RegisteredProject) => void;
  onOpenCreateWorktree?: (project: RegisteredProject) => void;
  orphanWorktreesByProject?: Record<string, WorktreeListItem[]>;
  onOpenOrphanWorktrees?: (project: RegisteredProject) => void;
  onOpenSettings: (trigger: HTMLButtonElement) => void;
  onOpenAutomations?: () => void;
  activeAutomationRuns?: number;
  onOpenShortcuts: () => void;
  onToggleSidebar?: () => void;
  onCloseMobileSidebar: () => void;
}

const compactDateFormatters: Partial<Record<Language, Intl.DateTimeFormat>> = {};

function formatCompactTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return uiText("刚刚");
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const language = currentLanguage();
  const formatter = compactDateFormatters[language] ??= new Intl.DateTimeFormat(language, { month: "numeric", day: "numeric" });
  return formatter.format(ts);
}

const sessionStatusLabels = {
  running: "运行中",
  waiting_input: "等待输入"
} as const;

export function Sidebar({
  drawer,
  open,
  projects,
  currentProjectId,
  sessionsByProject,
  activeSessionKey,
  activeSessionFile,
  activeSessionStatus,
  sessionUiState,
  loadingSessions,
  focusSearchSeq,
  onSelectProject,
  onNewSession,
  onResumeSession,
  onOpenSessionLibrary,
  onSessionAction,
  onRefreshAll,
  onOpenCreateProject,
  onOpenManageProject,
  onOpenCreateWorktree,
  orphanWorktreesByProject,
  onOpenOrphanWorktrees,
  onOpenSettings,
  onOpenAutomations,
  activeAutomationRuns = 0,
  onOpenShortcuts,
  onToggleSidebar,
  onCloseMobileSidebar
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readSidebarExpanded());
  const [projectOrder, setProjectOrder] = useState<string[]>(() => readProjectOrder());
  const [sessionOrderByProject, setSessionOrderByProject] = useState<Record<string, string[]>>(() => readSessionOrderByProject());
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<SidebarFilter>("all");
  const [limits, setLimits] = useState<Record<string, number>>({});
  const treeScroll = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);

  useLayoutEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [drawer, open]);

  useEffect(() => {
    if (focusSearchSeq && focusSearchSeq > 0) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [focusSearchSeq]);

  // Keep cross-tab sidebar collapse state and manual order synchronized.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SIDEBAR_EXPANDED_KEY) setExpanded(readSidebarExpanded());
      else if (event.key === SIDEBAR_PROJECT_ORDER_KEY) setProjectOrder(readProjectOrder());
      else if (event.key === SIDEBAR_SESSION_ORDER_KEY) setSessionOrderByProject(readSessionOrderByProject());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Auto-expand the active project ONLY if the user has never explicitly toggled it.
  useEffect(() => {
    if (!currentProjectId) return;
    setExpanded((prev) => {
      if (prev[currentProjectId] !== undefined) return prev;
      const next = { ...prev, [currentProjectId]: true };
      writeSidebarExpanded(next);
      return next;
    });
  }, [currentProjectId]);

  const trimmedQuery = query.trim().toLowerCase();
  const extend = (id: string, shown: number) => setLimits(prev =>
    (prev[id] ?? 0) > shown ? prev : { ...prev, [id]: shown + 64 });

  const searchRevision = useMemo(() => {
    return projects
      .map((p) => {
        const list = sessionsByProject[p.projectId] || [];
        const sig = list
          .map((s) => `${s.filePath}:${s.modifiedAt}:${s.messageCount}:${s.name ?? ""}:${s.firstMessage}`)
          .join("|");
        return `${p.projectId}=${sig}`;
      })
      .join(";");
  }, [projects, sessionsByProject]);

  const bodyResults = useSessionSearch(projects.map(p => p.projectId), drawer && !open ? "" : trimmedQuery, searchRevision);
  const matchesFor = (projectId: string, session: HistoricalSessionMeta) =>
    bodyResults?.byProject.get(projectId)?.filter(hit => hit.filePath === session.filePath);

  const pinnedSet = useMemo(() => new Set(sessionUiState?.pinned ?? []), [sessionUiState?.pinned]);

  const isUnreadSession = (projectId: string, s: HistoricalSessionMeta, isCurrent: boolean): boolean => {
    if (isCurrent) return false;
    const uiId = sessionUiStateId(projectId, s.filePath, s.sessionId);
    return Boolean(uiId && (sessionUiState?.activitySeq[uiId] ?? 0) > (sessionUiState?.readSeq[uiId] ?? 0));
  };

  const filterCounts = useMemo(() => {
    let activeCount = 0;
    let unreadCount = 0;
    let pinnedCount = 0;
    for (const project of projects) {
      for (const s of sessionsByProject[project.projectId] || []) {
        const isCurrent = project.projectId === currentProjectId && (activeSessionFile
          ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
        const st = isCurrent ? activeSessionStatus : s.activeStatus;
        if (st === "running" || st === "waiting_input") activeCount++;
        const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
        if (uiId && pinnedSet.has(uiId)) pinnedCount++;
        if (isUnreadSession(project.projectId, s, isCurrent)) {
          unreadCount++;
        }
      }
    }
    return { activeCount, unreadCount, pinnedCount };
  }, [projects, sessionsByProject, currentProjectId, activeSessionFile, activeSessionKey, activeSessionStatus, pinnedSet, sessionUiState]);

  const orderedProjects = useMemo(
    () => applySavedOrder(projects, (p) => p.projectId, projectOrder, "end"),
    [projects, projectOrder]
  );

  const orderedSessionsByProject = useMemo(() => {
    const out: Record<string, { pinned: HistoricalSessionMeta[]; regular: HistoricalSessionMeta[]; all: HistoricalSessionMeta[] }> = {};
    for (const project of orderedProjects) {
      const rawList = sessionsByProject[project.projectId] || [];
      const saved = sessionOrderByProject[project.projectId];
      const pinnedRaw: HistoricalSessionMeta[] = [];
      const regularRaw: HistoricalSessionMeta[] = [];
      for (const s of rawList) {
        const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
        if (uiId && pinnedSet.has(uiId)) pinnedRaw.push(s);
        else regularRaw.push(s);
      }
      const pinned = applySavedOrder(pinnedRaw, (s) => s.filePath, saved, "start");
      const regular = applySavedOrder(regularRaw, (s) => s.filePath, saved, "start");
      out[project.projectId] = { pinned, regular, all: [...pinned, ...regular] };
    }
    return out;
  }, [orderedProjects, sessionsByProject, sessionOrderByProject, pinnedSet]);

  const filteredTree = useMemo(() => {
    return orderedProjects
      .map((project) => {
        const matchesStatusFilter = (s: HistoricalSessionMeta) => {
          if (statusFilter === "all") return true;
          const isCurrent = project.projectId === currentProjectId && (activeSessionFile
            ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
          const st = isCurrent ? activeSessionStatus : s.activeStatus;
          const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
          if (statusFilter === "active") return st === "running" || st === "waiting_input";
          if (statusFilter === "pinned") return Boolean(uiId && pinnedSet.has(uiId));
          return isUnreadSession(project.projectId, s, isCurrent);
        };

        const ordered = (orderedSessionsByProject[project.projectId]?.all ?? []).filter(matchesStatusFilter);
        if (!trimmedQuery) {
          if (statusFilter !== "all" && ordered.length === 0) return null;
          return { project, sessions: ordered };
        }
        const projectMatch =
          statusFilter === "all" &&
          (project.name.toLowerCase().includes(trimmedQuery) ||
            project.folders.some((f) => f.path.toLowerCase().includes(trimmedQuery) || f.name.toLowerCase().includes(trimmedQuery)));
        const matchingSessions = ordered.filter((s) => {
          return Boolean(matchesFor(project.projectId, s)?.length) || [s.name, s.firstMessage, s.folderName].some((field) =>
            field?.toLowerCase().includes(trimmedQuery)
          );
        });
        if (!projectMatch && matchingSessions.length === 0) return null;
        return {
          project,
          sessions: projectMatch ? ordered : matchingSessions
        };
      })
      .filter((x): x is { project: RegisteredProject; sessions: HistoricalSessionMeta[] } => x !== null);
  }, [orderedProjects, orderedSessionsByProject, trimmedQuery, bodyResults, statusFilter, pinnedSet, sessionUiState, currentProjectId, activeSessionFile, activeSessionKey, activeSessionStatus]);

  const canReorder = statusFilter === "all" && !trimmedQuery;

  const getCurrentReorderIds = useCallback((meta: ReorderMeta): string[] => {
    if (meta.kind === "project") {
      return orderedProjects.map((p) => p.projectId);
    }
    if (!meta.projectId) return [];
    const groups = orderedSessionsByProject[meta.projectId];
    if (!groups) return [];
    const list = meta.group === "pinned" ? groups.pinned : groups.regular;
    return list.map((s) => s.filePath);
  }, [orderedProjects, orderedSessionsByProject]);

  const commitReorder = useCallback((meta: ReorderMeta, fromIndex: number, toIndex: number): string[] | undefined => {
    if (meta.kind === "project") {
      const current = orderedProjects.map((p) => p.projectId);
      const next = reorderIds(current, fromIndex, toIndex);
      setProjectOrder(next);
      writeProjectOrder(next);
      return next;
    }
    if (!meta.projectId) return undefined;
    const groups = orderedSessionsByProject[meta.projectId];
    if (!groups) return undefined;
    const targetList = meta.group === "pinned" ? groups.pinned : groups.regular;
    const targetIds = targetList.map((s) => s.filePath);
    const reorderedGroup = reorderIds(targetIds, fromIndex, toIndex);
    const combined = meta.group === "pinned"
      ? [...reorderedGroup, ...groups.regular.map((s) => s.filePath)]
      : [...groups.pinned.map((s) => s.filePath), ...reorderedGroup];
    setSessionOrderByProject((prev) => {
      const next = { ...prev, [meta.projectId!]: combined };
      writeSessionOrderByProject(next);
      return next;
    });
    return reorderedGroup;
  }, [orderedProjects, orderedSessionsByProject]);

  const restoreReorder = useCallback((meta: ReorderMeta, originalGroupOrder: string[]) => {
    if (meta.kind === "project") {
      setProjectOrder(originalGroupOrder);
      writeProjectOrder(originalGroupOrder);
      return;
    }
    if (!meta.projectId) return;
    const groups = orderedSessionsByProject[meta.projectId];
    if (!groups) return;
    const combined = meta.group === "pinned"
      ? [...originalGroupOrder, ...groups.regular.map((s) => s.filePath)]
      : [...groups.pinned.map((s) => s.filePath), ...originalGroupOrder];
    setSessionOrderByProject((prev) => {
      const next = { ...prev, [meta.projectId!]: combined };
      writeSessionOrderByProject(next);
      return next;
    });
  }, [orderedSessionsByProject]);

  const reorder = useSmoothReorder({
    enabled: canReorder,
    scrollRef: treeScroll,
    onCommitOrder: commitReorder,
    onRestoreOrder: restoreReorder,
    getCurrentOrder: getCurrentReorderIds,
    formatMovedAnnouncement: (label, pos, total) => uiText("已将「{0}」移动到第 {1} 位（共 {2} 项）", label, pos, total),
    formatGrabbedAnnouncement: (label, pos, total) => uiText("已抓取「{0}」，当前第 {1}/{2} 位；使用上下方向键调整顺序，空格放下，Esc 取消", label, pos, total),
    formatDroppedAnnouncement: (label, pos, total) => uiText("已放置「{0}」在第 {1} 位（共 {2} 项）", label, pos, total),
    formatCancelledAnnouncement: (label) => uiText("已取消「{0}」的排序调整", label)
  });

  useEffect(() => {
    if (!treeScroll.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const more = entry.target as HTMLButtonElement;
        extend(more.dataset.moreProject!, Number(more.dataset.shown));
        observer.unobserve(more);
      }
    }, { root: treeScroll.current, rootMargin: "160px" });
    for (const button of treeScroll.current.querySelectorAll("[data-more-project]")) observer.observe(button);
    return () => observer.disconnect();
  }, [filteredTree, limits, expanded, currentProjectId, open]);

  const toggleProjectExpand = (projectId: string) => {
    setExpanded((prev) => {
      const currentlyOpen = prev[projectId] ?? projectId === currentProjectId;
      const next = { ...prev, [projectId]: !currentlyOpen };
      writeSidebarExpanded(next);
      return next;
    });
  };

  const newSessionHint = formatShortcutHint("new_session");
  const searchHint = formatShortcutHint("focus_search");
  const settingsHint = formatShortcutHint("open_settings");
  const shortcutsHint = formatShortcutHint("show_shortcuts");

  const navigation = (
    <nav id={drawer ? undefined : "workspace-navigation"} class="sidebar" aria-label={uiText("项目与会话")}>
      <div class="sidebar-top">
        <div class="brand-row">
          <div class="brand-title">
            <span class="brand-mark brand-mark-themed" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2.5 4.25h11M5.75 4.25v6.85c0 .9-.35 1.65-1.15 2.15M10.25 4.25v6.65c0 1.25.55 1.85 1.55 1.85.45 0 .85-.12 1.15-.32" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            <span>Pi Studio</span>
          </div>
          {!drawer && onToggleSidebar ? (
            <button
              type="button"
              class="ui-icon-btn ui-icon-btn-sm sidebar-collapse-btn"
              onClick={onToggleSidebar}
              data-tooltip={uiText("收起侧栏 ({0})", formatShortcutHint("toggle_sidebar"))}
              aria-label={uiText("收起侧栏")}
            >
              <SidebarIcon size={15} />
            </button>
          ) : null}
          <button
            type="button"
            class="btn-ghost mobile-sidebar-close"
            autofocus={drawer}
            onClick={onCloseMobileSidebar}
            aria-label={uiText("收起侧栏")}
          >
            <CloseIcon />
          </button>
        </div>

        <button
          type="button"
          class="sidebar-new-btn"
          onClick={() => onNewSession(currentProjectId)}
          data-tooltip={uiText("新建会话 ({0})", newSessionHint)}
        >
          <PlusIcon size={15} />
          <span>{uiText("新建会话")}</span>
          <kbd class="sidebar-key-hint sidebar-new-hint" aria-hidden="true">{newSessionHint}</kbd>
        </button>

        <div class="sidebar-search-box">
          <SearchIcon class="sidebar-search-icon" />
          <input
            ref={searchInputRef}
            type="text"
            class="sidebar-search-input clean-input"
            placeholder={uiText("搜索项目或会话")}
            data-tooltip={uiText("搜索项目或会话 ({0})", searchHint)}
            aria-label={uiText("过滤项目或会话")}
            value={query}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query && !e.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
              }
            }}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
          {query ? (
            <button
              type="button"
              class="sidebar-search-clear"
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
              aria-label={uiText("清空过滤词")}
            >
              <CloseIcon size={12} />
            </button>
          ) : <kbd class="sidebar-key-hint" aria-hidden="true">{searchHint}</kbd>}
        </div>

        <div class="sidebar-filter-bar" role="tablist" aria-label={uiText("会话状态筛选")}>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "all"}
            class={`sidebar-filter-pill${statusFilter === "all" ? " is-active" : ""}`}
            onClick={() => setStatusFilter("all")}
          >
            <span>{uiText("全部")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "active"}
            class={`sidebar-filter-pill${statusFilter === "active" ? " is-active" : ""}`}
            onClick={() => setStatusFilter("active")}
          >
            <span>{uiText("进行中")}</span>
            {filterCounts.activeCount > 0 ? <span class="sidebar-filter-count">{filterCounts.activeCount}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "unread"}
            class={`sidebar-filter-pill${statusFilter === "unread" ? " is-active" : ""}`}
            onClick={() => setStatusFilter("unread")}
          >
            <span>{uiText("未读")}</span>
            {filterCounts.unreadCount > 0 ? <span class="sidebar-filter-count">{filterCounts.unreadCount}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={statusFilter === "pinned"}
            class={`sidebar-filter-pill${statusFilter === "pinned" ? " is-active" : ""}`}
            onClick={() => setStatusFilter("pinned")}
          >
            <span>{uiText("已置顶")}</span>
            {filterCounts.pinnedCount > 0 ? <span class="sidebar-filter-count">{filterCounts.pinnedCount}</span> : null}
          </button>
        </div>
      </div>

      <div class="sidebar-section-head">
        <span class="sidebar-project-count" aria-live="polite">
          {trimmedQuery ? uiText("匹配的项目") : uiText("项目")} <span class="sidebar-project-count-pill">{filteredTree.length}</span>
        </span>
        <div class="sidebar-head-actions">
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={onOpenCreateProject}
            data-tooltip={uiText("新增项目")}
            aria-label={uiText("新增项目")}
          >
            <FolderPlusIcon size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={onRefreshAll}
            data-tooltip={uiText("刷新项目与会话列表")}
            aria-label={uiText("刷新项目与会话列表")}
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </div>

      <div
        class="project-tree-scroll"
        ref={treeScroll}
        onFocusIn={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (!target || !target.matches(":focus-visible")) return;
          const item = target.closest<HTMLElement>("[data-reorder-item]");
          if (item && item.getAnimations().length === 0) {
            item.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }}
      >
        <p class="sr-only" role="status" aria-live="polite">{reorder.announcement}</p>
        {trimmedQuery && <div class="tree-search-status" role="status">{!bodyResults ? uiText("正在搜索正文…") :
          bodyResults.failed ? uiText("部分会话正文暂不可用") : bodyResults.truncated ? uiText("匹配较多，请细化关键词") : uiText("已搜索会话正文")}</div>}
        {filteredTree.length === 0 ? (
          <div class="session-empty-hint">
            {trimmedQuery ? uiText("没有匹配的项目或会话。") : uiText("暂无项目，点击右上角文件夹图标添加本地项目。")}
          </div>
        ) : (
          filteredTree.map(({ project, sessions }) => {
            const isActiveProject = project.projectId === currentProjectId;
            const activeIndex = isActiveProject ? sessions.findIndex(s => activeSessionFile ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey) : -1;
            const shown = sessions.length <= 96 || trimmedQuery ? sessions.length : Math.max(64, limits[project.projectId] ?? 0, activeIndex + 1);
            const isOpen = trimmedQuery ? true : (expanded[project.projectId] ?? isActiveProject);
            const isMultiFolder = project.folders.length > 1;
            const hasActiveHistoryChild =
              isActiveProject &&
              sessions.some((s) =>
                activeSessionFile ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey
              );
            const projectMeta: ReorderMeta = { kind: "project", key: project.projectId, label: project.name };
            const projectGrabbed = reorder.isKeyboardGrabbed("project", project.projectId);
            const projectCanDrag = canReorder && orderedProjects.length > 1;
            const visibleSessionCount = sessions.length;

            return (
              <div
                key={project.projectId}
                class={`tree-project-group${isOpen ? " is-open" : ""}${isActiveProject ? " is-active-group" : ""}${projectGrabbed ? " is-kb-grabbed" : ""}`}
                data-reorder-item={project.projectId}
                data-reorder-kind="project"
              >
                <div
                  class={`tree-project-row ${isActiveProject ? "is-current" : ""} ${isActiveProject && !hasActiveHistoryChild ? "is-draft-active" : ""}${projectCanDrag ? " is-reorderable" : ""}`}
                  onPointerDown={projectCanDrag ? (e) => reorder.startPointerDrag(e, projectMeta) : undefined}
                >
                  {projectCanDrag ? (
                    <button
                      type="button"
                      class="tree-drag-handle"
                      data-drag-handle="project"
                      aria-label={uiText("拖动调整项目「{0}」顺序", project.name)}
                      aria-pressed={projectGrabbed}
                      data-tooltip={uiText("拖动排序（空格抓取，方向键移动）")}
                      data-tooltip-placement="right"
                      onKeyDown={(e) => reorder.handleKeyDown(e, projectMeta)}
                      onBlur={() => reorder.handleBlur(projectMeta)}
                    >
                      <GripVerticalIcon size={11} />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    class={`tree-chevron-btn tree-folder-toggle${isOpen ? " is-open" : ""}`}
                    aria-label={uiText("{0} {1} 的会话", isOpen ? uiText("收起") : uiText("展开"), project.name)}
                    aria-expanded={isOpen}
                    data-tooltip={isOpen ? uiText("收起 {0}", project.name) : uiText("展开 {0}", project.name)}
                    data-tooltip-placement="right"
                    disabled={Boolean(trimmedQuery)}
                    onClick={() => toggleProjectExpand(project.projectId)}
                  >
                    <ProjectFolderIcon open={isOpen} size={16} />
                  </button>
                  <button
                    type="button"
                    class="tree-project-main"
                    aria-current={isActiveProject ? "true" : undefined}
                    onClick={() => {
                      if (reorder.shouldSuppressClick()) return;
                      if (!isOpen) toggleProjectExpand(project.projectId);
                      onSelectProject(project.projectId);
                    }}
                    data-tooltip={uiText("{0}\n主目录：{1}{2}", project.name, project.cwd, isMultiFolder ? uiText("\n共 {0} 个目录", project.folders.length) : "")}
                    data-tooltip-placement="right"
                  >
                    <span class="tree-project-name">{project.name}</span>
                  </button>

                  <span class="tree-project-meta" aria-hidden="true">
                    {isMultiFolder ? (
                      <span class="tree-folder-badge">
                        <FolderTreeIcon size={10} />
                        {project.folders.length}
                      </span>
                    ) : null}
                    {visibleSessionCount > 0 ? (
                      <span class="tree-project-session-count">{visibleSessionCount}</span>
                    ) : null}
                  </span>

                  <div class="tree-project-actions">
                    <button
                      type="button"
                      class="tree-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNewSession(project.projectId);
                      }}
                      data-tooltip={uiText("在 {0} 中新建会话", project.name)}
                      aria-label={uiText("在 {0} 中新建会话", project.name)}
                    >
                      <PlusIcon size={14} />
                    </button>
                    {onOpenCreateWorktree ? (
                      <button
                        type="button"
                        class="tree-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenCreateWorktree(project);
                        }}
                        data-tooltip={uiText("在 {0} 中新建隔离 Worktree 会话", project.name)}
                        aria-label={uiText("在 {0} 中新建隔离 Worktree 会话", project.name)}
                      >
                        <GitBranchIcon size={13} />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      class="tree-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenManageProject(project);
                      }}
                      data-tooltip={uiText("管理 {0} 的目录与默认主目录", project.name)}
                      aria-label={uiText("管理 {0}", project.name)}
                    >
                      <FolderTreeIcon size={14} />
                    </button>
                    <button
                      type="button"
                      class="tree-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenSessionLibrary(project);
                      }}
                      data-tooltip={uiText("已归档的会话")}
                      aria-label={uiText("{0} 的归档会话", project.name)}
                    >
                      <ArchiveIcon size={14} />
                    </button>
                  </div>
                </div>

                {isOpen ? (
                  <div class="tree-sessions-list" role="group" aria-label={uiText("{0} 的会话", project.name)}>
                    {(orphanWorktreesByProject?.[project.projectId]?.length ?? 0) > 0 && onOpenOrphanWorktrees ? (
                      <button
                        type="button"
                        class="tree-orphan-wt-btn"
                        onClick={() => onOpenOrphanWorktrees(project)}
                      >
                        {uiText("检测到 {0} 个孤儿 Worktree，点击核对清理", orphanWorktreesByProject![project.projectId]!.length)}
                      </button>
                    ) : null}
                    {loadingSessions && sessions.length === 0 ? (
                      <div class="tree-session-empty">{uiText("读取会话中…")}</div>
                    ) : sessions.length === 0 ? (
                      <div class="tree-session-empty">{uiText("尚无历史会话")}</div>
                    ) : (
                      sessions.slice(0, shown).map((s) => {
                        const isCurrentSession = project.projectId === currentProjectId && (activeSessionFile
                          ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
                        const title = s.name || s.firstMessage || uiText("未命名会话");
                        const parsedTitle = parseSessionDisplayTitle(title);
                        const status = isCurrentSession ? activeSessionStatus : s.activeStatus;
                        const rowStatus = status === "running" || status === "waiting_input" ? status : "idle";
                        const statusLabel = rowStatus === "idle" ? "" : uiText(sessionStatusLabels[rowStatus]);
                        const showFolderTag =
                          isMultiFolder && s.folderName && s.folderId !== project.defaultFolderId;
                        const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
                        const isPinned = Boolean(uiId && pinnedSet.has(uiId));
                        const hasUnread = Boolean(
                          uiId &&
                          (sessionUiState?.activitySeq[uiId] ?? 0) > (sessionUiState?.readSeq[uiId] ?? 0) &&
                          !isCurrentSession
                        );
                        const unreadReason = uiId ? sessionUiState?.activityReason[uiId] : undefined;
                        const unreadTooltip =
                          unreadReason === "waiting_input"
                            ? uiText("未读 · 等待你确认输入")
                            : unreadReason === "error"
                              ? uiText("未读 · 执行出错")
                              : uiText("未读 · 后台已完成");

                        const hits = matchesFor(project.projectId, s);
                        const sessionGroup: "pinned" | "regular" = isPinned ? "pinned" : "regular";
                        const groupCount = sessionGroup === "pinned"
                          ? (orderedSessionsByProject[project.projectId]?.pinned.length ?? 0)
                          : (orderedSessionsByProject[project.projectId]?.regular.length ?? 0);
                        const sessionCanDrag = canReorder && groupCount > 1;
                        const sessionMeta: ReorderMeta = {
                          kind: "session",
                          key: s.filePath,
                          label: title,
                          projectId: project.projectId,
                          group: sessionGroup
                        };
                        const sessionGrabbed = reorder.isKeyboardGrabbed("session", s.filePath, project.projectId);
                        return (
                          <div
                            key={s.filePath}
                            class={`tree-session-entry${sessionGrabbed ? " is-kb-grabbed" : ""}`}
                            data-reorder-item={s.filePath}
                            data-reorder-kind="session"
                            data-reorder-group={sessionGroup}
                          >
                          <div
                            class={`${isCurrentSession ? "tree-session-row is-current" : "tree-session-row"}${sessionCanDrag ? " is-reorderable" : ""}`}
                            onPointerDown={sessionCanDrag ? (e) => reorder.startPointerDrag(e, sessionMeta) : undefined}
                          >
                            {sessionCanDrag ? (
                              <button
                                type="button"
                                class="tree-drag-handle tree-drag-handle-session"
                                data-drag-handle="session"
                                aria-label={uiText("拖动调整会话「{0}」顺序", title)}
                                aria-pressed={sessionGrabbed}
                                data-tooltip={uiText("拖动排序（空格抓取，方向键移动）")}
                                data-tooltip-placement="right"
                                onKeyDown={(e) => reorder.handleKeyDown(e, sessionMeta)}
                                onBlur={() => reorder.handleBlur(sessionMeta)}
                              >
                                <GripVerticalIcon size={10} />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              class="tree-session-item"
                              onClick={() => {
                                if (reorder.shouldSuppressClick()) return;
                                onResumeSession(project.projectId, s, hits?.[0]);
                              }}
                              aria-current={isCurrentSession ? "page" : undefined}
                              data-tooltip={`${title}${statusLabel ? `\n${statusLabel}` : ""}${hasUnread ? `\n${unreadTooltip}` : ""}`}
                              data-tooltip-placement="right"
                              data-tooltip-if-truncated={!statusLabel && !hasUnread && parsedTitle.badges.length === 0 ? "true" : undefined}
                            >
                              <span class="tree-session-left">
                                <span
                                  class={`tree-session-dot${isCurrentSession ? " is-active-dot" : ""}`}
                                  data-status={rowStatus}
                                  aria-hidden="true"
                                />
                                {isPinned ? (
                                  <span class="tree-session-pin-badge" aria-label={uiText("已置顶")}><PinIcon size={11} /></span>
                                ) : null}
                                {parsedTitle.badges.length > 0 ? (
                                  <span class="tree-session-cmd-badges" aria-hidden="true">
                                    {parsedTitle.badges.map((badge, bi) => (
                                      <span class="tree-session-cmd-badge" key={`${badge}-${bi}`}>{badge}</span>
                                    ))}
                                  </span>
                                ) : null}
                                <span class="tree-session-title" data-tooltip-truncate-target="">{parsedTitle.text}</span>
                                {statusLabel ? <span class="sr-only">{statusLabel}</span> : null}
                                {s.worktreeBranch ? (
                                  <span
                                    class="tree-session-wt-tag"
                                    data-tooltip={uiText("隔离 Worktree 分支：{0}", s.worktreeBranch)}
                                  >
                                    <GitBranchIcon size={10} />
                                    {s.worktreeBranch.replace(/^pi\//, "")}
                                  </span>
                                ) : showFolderTag ? (
                                  <span class="tree-session-folder-tag">{s.folderName}</span>
                                ) : null}
                              </span>
                              <span class="tree-session-meta">
                                {hasUnread ? (
                                  <span
                                    class={`tree-session-unread-dot${unreadReason === "error" ? " is-error" : unreadReason === "waiting_input" ? " is-waiting" : ""}`}
                                    aria-label={unreadTooltip}
                                  />
                                ) : null}
                                {rowStatus === "running" || rowStatus === "waiting_input" ? (
                                  <span class="tree-session-status" data-status={rowStatus}>{statusLabel}</span>
                                ) : null}
                                <time class="tree-session-time" dateTime={s.modifiedAt}>{formatCompactTime(s.modifiedAt)}</time>
                              </span>
                            </button>
                            <SessionActionMenu title={title}
                              pinned={isPinned}
                              onAction={(action) => onSessionAction(project, s, action)} />
                          </div>
                          {hits?.map((hit, index) => <button type="button" class="tree-text-match" key={index}
                            onClick={() => onResumeSession(project.projectId, s, hit)}>
                            <span>{uiText("第 {0} 轮", hit.userOrdinal + 1)}</span> {hit.excerpt}
                          </button>)}
                          </div>
                        );
                      })
                    )}
                    {shown < sessions.length && <button class="btn-ghost-sm" type="button" data-more-project={project.projectId}
                      data-shown={shown} onClick={() => extend(project.projectId, shown)}>
                      {uiText("更多会话（{0}/{1}）", shown, sessions.length)}
                    </button>}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      <div class="sidebar-footer">
        <button
          type="button"
          class="ui-btn ui-btn-ghost ui-btn-sm sidebar-settings-btn"
          onClick={(event) => onOpenSettings(event.currentTarget)}
          data-tooltip={uiText("外观与排版、模型管理、Provider 认证、自定义端点与本地服务 ({0})", settingsHint)}
        >
          <SlidersIcon size={14} />
          <span>{uiText("设置")}</span>
        </button>

        {onOpenAutomations ? (
          <button
            type="button"
            class="ui-icon-btn ui-icon-btn-sm"
            style={{ position: "relative" }}
            onClick={onOpenAutomations}
            data-tooltip={
              activeAutomationRuns > 0
                ? uiText("定时自治巡检（{0} 个运行中）", activeAutomationRuns)
                : uiText("定时自治巡检 (Automations)")
            }
            aria-label={uiText("打开定时自治巡检")}
          >
            <ClockIcon size={14} />
            {activeAutomationRuns > 0 ? <span class="auto-active-dot" aria-hidden="true" /> : null}
          </button>
        ) : null}

        <button
          type="button"
          class="ui-icon-btn ui-icon-btn-sm"
          onClick={onOpenShortcuts}
          data-tooltip={uiText("键盘快捷键 ({0})", shortcutsHint)}
          aria-label={uiText("查看键盘快捷键 ({0})", shortcutsHint)}
        >
          <KeyboardIcon size={14} />
        </button>

        <a
          class="ui-icon-btn ui-icon-btn-sm"
          href="/guide.html"
          target="_blank"
          rel="noopener noreferrer"
          aria-label={uiText("使用指南（在新标签页打开）")}
          data-tooltip={uiText("使用指南")}
        >
          <BookOpenIcon size={14} />
        </a>
      </div>
    </nav>
  );

  if (!drawer) return navigation;

  return (
    <dialog
      id="workspace-navigation"
      class="navigation-drawer"
      ref={drawerRef}
      aria-label={uiText("项目与会话导航")}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => { if (!drawerRef.current?.open) onCloseMobileSidebar(); }}
      onPointerDown={(e) => { pressedOutside.current = e.target === e.currentTarget; }}
      onPointerUp={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onCloseMobileSidebar();
        pressedOutside.current = false;
      }}
    >
      {navigation}
    </dialog>
  );
}
