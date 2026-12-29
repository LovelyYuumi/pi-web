import { memo } from "preact/compat";
import { uiText, currentLanguage, type Language } from "../lib/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { HistoricalSessionMeta, RegisteredProject, SessionTextMatch, SessionUiStateSnapshot } from "@shared/types";
import type { WorktreeListItem } from "../lib/api";
import { sessionUiStateId } from "@shared/types";
import { useSessionSearch } from "../lib/use-session-search";
import { formatShortcutHint, isMacPlatform } from "../lib/shortcuts";
import {
  applySavedOrder,
  readProjectOrder,
  readSessionOrderByProject,
  readSidebarExpanded,
  reorderIds,
  SIDEBAR_EXPANDED_KEY,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_PROJECT_ORDER_KEY,
  SIDEBAR_SESSION_ORDER_KEY,
  writeProjectOrder,
  writeSessionOrderByProject,
  writeSidebarExpanded
} from "../lib/sidebar-preferences";
import { useSmoothReorder, type ReorderMeta } from "../lib/use-smooth-reorder";
import { parseSessionDisplayTitle } from "../lib/sidebar-visuals";
import { Select } from "./Select";
import { ActionMenu } from "./ActionMenu";
import { SessionActionMenu, type SessionRowAction } from "./SessionActionMenu";
import { BrandMark } from "./BrandMark";
import { ThemeQuickPopover } from "./ThemeQuickPopover";
import type { AppearancePrefs, ColorSchemePref, PaletteId, ThemeFxOptionKey } from "../lib/appearance";
import {
  ActivityIcon,
  ArchiveIcon,
  BookOpenIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  FolderPlusIcon,
  FilterIcon,
  FileTextIcon,
  GitBranchIcon,
  GripVerticalIcon,
  KeyboardIcon,
  MaximizePaneIcon,
  MinusIcon,
  PinIcon,
  PlusIcon,
  ProjectFolderIcon,
  ProjectDisclosureIcon,
  RefreshIcon,
  RestorePaneIcon,
  SearchIcon,
  FolderTreeIcon,
  SidebarIcon,
  SlidersIcon,
  TrashIcon
} from "./Icons";
import "../styles/sidebar-filters.css";

const filterLabels = { all: "全部", active: "进行中", waiting: "等待输入", unread: "未读", error: "未读异常", completed: "完成未读", pinned: "已置顶" } as const;
type SidebarFilter = keyof typeof filterLabels;

interface SidebarProps {
  drawer: boolean;
  open: boolean;
  projects: RegisteredProject[];
  standalone?: RegisteredProject;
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
  onBatchSessionAction?: (
    project: RegisteredProject,
    sessions: HistoricalSessionMeta[],
    action: "archive" | "delete",
    pinnedPaths: ReadonlySet<string>,
    onDone?: () => void
  ) => Promise<boolean>;
  onRefreshAll: () => void;
  onOpenCreateProject: () => void;
  onOpenManageProject: (project: RegisteredProject) => void;
  onOpenCreateWorktree?: (project: RegisteredProject) => void;
  orphanWorktreesByProject?: Record<string, WorktreeListItem[]>;
  onOpenOrphanWorktrees?: (project: RegisteredProject) => void;
  onOpenSettings: (trigger: HTMLButtonElement) => void;
  pageFullscreen: boolean;
  onToggleFullscreen: () => void;
  appearance: AppearancePrefs;
  resolvedTheme: "light" | "dark";
  onSelectPalette: (palette: PaletteId) => void;
  onSelectColorScheme: (theme: ColorSchemePref) => void;
  onTogglePrismOption: (key: ThemeFxOptionKey, value: boolean) => void;
  versionControl: ComponentChildren;
  onOpenAutomations?: () => void;
  automationsOpen?: boolean;
  activeAutomationRuns?: number;
  onOpenMissionControl?: () => void;
  onOpenShortcuts: () => void;
  onToggleSidebar?: () => void;
  onCloseMobileSidebar: () => void;
  sidebarWidth?: number;
  sidebarMaxWidth?: number;
  onStartResizeSidebar?: (e: PointerEvent) => void;
  onResetSidebarWidth?: () => void;
  onNudgeSidebarWidth?: (action: number | "min" | "max" | "reset") => void;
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

export const Sidebar = memo(function Sidebar({
  drawer,
  open,
  projects,
  standalone,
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
  onBatchSessionAction,
  onRefreshAll,
  onOpenCreateProject,
  onOpenManageProject,
  onOpenCreateWorktree,
  orphanWorktreesByProject,
  onOpenOrphanWorktrees,
  onOpenSettings,
  pageFullscreen,
  onToggleFullscreen,
  appearance,
  resolvedTheme,
  onSelectPalette,
  onSelectColorScheme,
  onTogglePrismOption,
  versionControl,
  onOpenAutomations,
  automationsOpen,
  activeAutomationRuns = 0,
  onOpenMissionControl,
  onOpenShortcuts,
  onToggleSidebar,
  onCloseMobileSidebar,
  sidebarWidth,
  sidebarMaxWidth = SIDEBAR_MAX_WIDTH,
  onStartResizeSidebar,
  onResetSidebarWidth,
  onNudgeSidebarWidth
}: SidebarProps) {
  const [emptyProject, setEmptyProject] = useState<string>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readSidebarExpanded());
  const [projectOrder, setProjectOrder] = useState<string[]>(() => readProjectOrder());
  const [sessionOrderByProject, setSessionOrderByProject] = useState<Record<string, string[]>>(() => readSessionOrderByProject());
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<SidebarFilter>("all");
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [batchProjectId, setBatchProjectId] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const lastSelectedPathRef = useRef<string | null>(null);
  const treeScroll = useRef<HTMLDivElement>(null);
  const lastSearchRequest = useRef(focusSearchSeq);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);

  useLayoutEffect(() => {
    const dialog = drawerRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [drawer, open]);

  useLayoutEffect(() => {
    if (focusSearchSeq !== lastSearchRequest.current) {
      lastSearchRequest.current = focusSearchSeq;
      setSearchOpen(true);
    }
  }, [focusSearchSeq]);

  useLayoutEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [searchOpen, focusSearchSeq]);

  function closeSearch() {
    setQuery("");
    setSearchOpen(false);
    searchToggle.current?.focus({ preventScroll: true });
  }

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

  // An empty project can have a stale collapsed preference. Reveal its first
  // chat without expanding an existing group on subsequent refreshes.
  const previouslyEmpty = useRef<string>();
  const chatCount = sessionsByProject[currentProjectId]?.length;
  useEffect(() => {
    const firstChat = previouslyEmpty.current === currentProjectId && Boolean(chatCount);
    previouslyEmpty.current = chatCount === 0 ? currentProjectId : undefined;
    if (!currentProjectId) return;
    if (firstChat) setEmptyProject(undefined);
    setExpanded((prev) => {
      if (prev[currentProjectId] === true || (prev[currentProjectId] === false && !firstChat)) return prev;
      const next = { ...prev, [currentProjectId]: true };
      writeSidebarExpanded(next);
      return next;
    });
  }, [currentProjectId, chatCount]);

  const trimmedQuery = query.trim().toLowerCase();
  const extend = (id: string, shown: number) => setLimits(prev =>
    (prev[id] ?? 0) > shown ? prev : { ...prev, [id]: shown + 64 });

  const sessionScopes = useMemo(() => standalone ? [...projects, standalone] : projects, [projects, standalone]);
  const searching = !!trimmedQuery && (!drawer || open);
  const searchRevision = useMemo(() => {
    if (!searching) return "";
    return sessionScopes
      .map((p) => {
        const list = sessionsByProject[p.projectId] || [];
        const sig = list
          .map((s) => `${s.filePath}:${s.modifiedAt}:${s.messageCount}:${s.name ?? ""}:${s.firstMessage}`)
          .join("|");
        return `${p.projectId}=${sig}`;
      })
      .join(";");
  }, [sessionScopes, sessionsByProject, searching]);

  const bodyResults = useSessionSearch(sessionScopes.map(p => p.projectId), drawer && !open ? "" : trimmedQuery, searchRevision);
  const matchesByFile = useMemo(() => {
    const index = new Map<string, Map<string, SessionTextMatch[]>>();
    for (const [id, hits] of bodyResults?.byProject ?? []) {
      const files = new Map<string, SessionTextMatch[]>();
      for (const hit of hits) {
        const list = files.get(hit.filePath);
        if (list) list.push(hit);
        else files.set(hit.filePath, [hit]);
      }
      index.set(id, files);
    }
    return index;
  }, [bodyResults]);
  const matchesFor = (projectId: string, session: HistoricalSessionMeta) =>
    matchesByFile.get(projectId)?.get(session.filePath);

  const pinnedSet = useMemo(() => new Set(sessionUiState?.pinned ?? []), [sessionUiState?.pinned]);

  const isUnreadSession = (projectId: string, s: HistoricalSessionMeta, isCurrent: boolean): boolean => {
    if (isCurrent) return false;
    const uiId = sessionUiStateId(projectId, s.filePath, s.sessionId);
    return Boolean(uiId && (sessionUiState?.activitySeq[uiId] ?? 0) > (sessionUiState?.readSeq[uiId] ?? 0));
  };

  const filterCounts = useMemo(() => {
    const counts = { all: 0, active: 0, waiting: 0, unread: 0, error: 0, completed: 0, pinned: 0 };
    for (const project of sessionScopes) {
      for (const s of sessionsByProject[project.projectId] || []) {
        const isCurrent = project.projectId === currentProjectId && (activeSessionFile
          ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
        const st = isCurrent ? activeSessionStatus : s.activeStatus;
        counts.all++;
        if (st === "running" || st === "waiting_input") counts.active++;
        if (st === "waiting_input") counts.waiting++;
        const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
        if (uiId && pinnedSet.has(uiId)) counts.pinned++;
        if (isUnreadSession(project.projectId, s, isCurrent)) {
          counts.unread++;
          const reason = uiId && sessionUiState?.activityReason[uiId];
          if (st !== "running" && st !== "waiting_input" && (reason === "error" || reason === "completed")) counts[reason]++;
        }
      }
    }
    return counts;
  }, [sessionScopes, sessionsByProject, currentProjectId, activeSessionFile, activeSessionKey, activeSessionStatus, pinnedSet, sessionUiState]);

  const orderedProjects = useMemo(
    () => applySavedOrder(projects, (p) => p.projectId, projectOrder, "end"),
    [projects, projectOrder]
  );
  const orderedScopes = useMemo(() => standalone ? [...orderedProjects, standalone] : orderedProjects, [orderedProjects, standalone]);

  const orderedSessionsByProject = useMemo(() => {
    const out: Record<string, { pinned: HistoricalSessionMeta[]; regular: HistoricalSessionMeta[]; all: HistoricalSessionMeta[] }> = {};
    for (const project of orderedScopes) {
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
  }, [orderedScopes, sessionsByProject, sessionOrderByProject, pinnedSet]);

  const filteredTree = useMemo(() => {
    return orderedScopes
      .map((project) => {
        const isStandalone = project === standalone;
        const matchesStatusFilter = (s: HistoricalSessionMeta) => {
          if (statusFilter === "all") return true;
          const isCurrent = project.projectId === currentProjectId && (activeSessionFile
            ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
          const st = isCurrent ? activeSessionStatus : s.activeStatus;
          const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
          if (statusFilter === "waiting") return st === "waiting_input";
          if (statusFilter === "active") return st === "running" || st === "waiting_input";
          if (statusFilter === "pinned") return Boolean(uiId && pinnedSet.has(uiId));
          if (!isUnreadSession(project.projectId, s, isCurrent)) return false;
          return statusFilter === "unread" || Boolean(st !== "running" && st !== "waiting_input" && uiId && sessionUiState?.activityReason[uiId] === statusFilter);
        };

        const ordered = (orderedSessionsByProject[project.projectId]?.all ?? []).filter(matchesStatusFilter);
        if (!trimmedQuery) {
          if (statusFilter !== "all" && ordered.length === 0) return null;
          return { project, sessions: ordered };
        }
        const projectMatch =
          statusFilter === "all" &&
          ((isStandalone ? uiText("无项目会话") : project.name).toLowerCase().includes(trimmedQuery) ||
            (!isStandalone && project.folders.some((f) => f.path.toLowerCase().includes(trimmedQuery) || f.name.toLowerCase().includes(trimmedQuery))));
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
  }, [orderedScopes, standalone, orderedSessionsByProject, trimmedQuery, bodyResults, statusFilter, pinnedSet, sessionUiState, currentProjectId, activeSessionFile, activeSessionKey, activeSessionStatus]);

  const isUnfiltered = statusFilter === "all" && !trimmedQuery;
  const canReorder = isUnfiltered && !batchProjectId;

  const isSessionSelectable = useCallback((projectId: string, s: HistoricalSessionMeta): { selectable: boolean; reason?: string } => {
    if (s.detached) return { selectable: false, reason: uiText("已脱离目录，需先重新关联") };
    const isCurrent = projectId === currentProjectId && (activeSessionFile
      ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
    const st = isCurrent ? activeSessionStatus : s.activeStatus;
    if (st === "running" || st === "waiting_input") {
      return { selectable: false, reason: uiText("运行中或等待确认，暂不可批量操作") };
    }
    return { selectable: true };
  }, [currentProjectId, activeSessionFile, activeSessionKey, activeSessionStatus]);

  const enterBatchMode = useCallback((projectId: string) => {
    setBatchProjectId(projectId);
    setSelectedPaths(new Set());
    lastSelectedPathRef.current = null;
    setEmptyProject(undefined);
    setExpanded((prev) => {
      if (prev[projectId] === true) return prev;
      const next = { ...prev, [projectId]: true };
      writeSidebarExpanded(next);
      return next;
    });
  }, []);

  const exitBatchMode = useCallback(() => {
    setBatchProjectId(null);
    setSelectedPaths(new Set());
    lastSelectedPathRef.current = null;
  }, []);

  // Prune stale or newly busy selections whenever the active batch project's list updates.
  useEffect(() => {
    if (!batchProjectId) return;
    const projectStillExists = sessionScopes.some((p) => p.projectId === batchProjectId);
    const list = sessionsByProject[batchProjectId] ?? [];
    if (!projectStillExists || list.length === 0) {
      exitBatchMode();
      return;
    }
    const validSelectable = new Set(
      list.filter((s) => isSessionSelectable(batchProjectId, s).selectable).map((s) => s.filePath)
    );
    setSelectedPaths((prev) => {
      let changed = false;
      for (const path of prev) {
        if (!validSelectable.has(path)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const path of prev) {
        if (validSelectable.has(path)) next.add(path);
      }
      return next;
    });
  }, [batchProjectId, sessionScopes, sessionsByProject, isSessionSelectable, exitBatchMode]);

  // Allow Esc to exit batch-select mode when no modal dialog or input field owns focus.
  useEffect(() => {
    if (!batchProjectId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || batchBusy) return;
      if (document.querySelector("dialog[open]:not(.navigation-drawer):not(.askq-dock)")) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      event.preventDefault();
      exitBatchMode();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [batchProjectId, batchBusy, exitBatchMode]);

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

  // An empty hint is shown only after an explicit click, never restored or expanded in bulk.
  const isLoading = (id: string) => loadingSessions && !sessionsByProject[id];
  const isEmpty = (id: string) => !isLoading(id) && !sessionsByProject[id]?.length &&
    !(onOpenOrphanWorktrees && orphanWorktreesByProject?.[id]?.length);

  const toggleProjectExpand = (projectId: string) => {
    if (isEmpty(projectId)) {
      setEmptyProject(prev => prev === projectId ? undefined : projectId);
      return;
    }
    setExpanded((prev) => {
      const hasStandaloneHistory = projectId === standalone?.projectId && Boolean(sessionsByProject[projectId]?.length);
      const currentlyOpen = prev[projectId] ?? (hasStandaloneHistory || projectId === currentProjectId);
      const next = { ...prev, [projectId]: !currentlyOpen };
      writeSidebarExpanded(next);
      return next;
    });
  };

  const setAllProjectsExpanded = (open: boolean) => {
    setEmptyProject(undefined);
    setExpanded((prev) => {
      const next = { ...prev };
      for (const { projectId } of projects) {
        if (!isEmpty(projectId)) next[projectId] = open;
      }
      writeSidebarExpanded(next);
      return next;
    });
  };
  const canExpandAll = projects.some(({ projectId }) =>
    !isEmpty(projectId) && !(expanded[projectId] ?? projectId === currentProjectId));
  const canCollapseAll = projects.some(({ projectId }) =>
    isEmpty(projectId) ? emptyProject === projectId : (expanded[projectId] ?? projectId === currentProjectId));
  const projectCount = uiText("项目数 {0}", filteredTree.filter(({ project }) => project !== standalone).length);

  const newSessionHint = formatShortcutHint("new_session");
  const searchHint = formatShortcutHint("focus_search");
  const settingsHint = formatShortcutHint("open_settings");
  const shortcutsHint = formatShortcutHint("show_shortcuts");
  const fullscreenLabel = uiText(pageFullscreen ? "退出全屏" : "进入全屏");

  const filterOptions = (Object.keys(filterLabels) as SidebarFilter[]).map(value => ({
    value, label: `${uiText(filterLabels[value])} (${filterCounts[value]})`
  }));

  const navigation = (
    <nav id={drawer ? undefined : "workspace-navigation"} class="sidebar" aria-label={uiText("项目与会话")}>
      <div class="sidebar-top">
        <div class="brand-row">
          <div class="brand-title">
            <BrandMark size={24} />
            <span class="brand-wordmark">Pi Studio</span>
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

        <div class="sidebar-command-row">
          <button type="button" class="sidebar-new-btn" onClick={() => onNewSession(currentProjectId)}
            data-tooltip={uiText("新建会话 ({0})", newSessionHint)}>
            <PlusIcon size={15} /><span>{uiText("新建会话")}</span>
          </button>
          <div class="sidebar-find-tools">
            <button ref={searchToggle} type="button" class="sidebar-find-button" aria-expanded={searchOpen}
              aria-controls={searchOpen ? "sidebar-search-field" : undefined}
              aria-label={uiText(searchOpen ? "结束搜索" : "搜索项目或会话")}
              data-tooltip={searchOpen ? uiText("结束搜索") : uiText("搜索项目或会话 ({0})", searchHint)}
              onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}>
              <SearchIcon size={15} />
            </button>
            <Select<SidebarFilter> id="sidebar-session-filter" align="end"
              className={`sidebar-find-button${statusFilter !== "all" ? " is-filtered" : ""}`}
              label={uiText("会话状态筛选 · {0}", uiText(filterLabels[statusFilter]))} tooltip={uiText("会话状态筛选")}
              value={statusFilter} onChange={setStatusFilter}
              options={filterOptions}
              triggerContent={<><FilterIcon size={15} />{statusFilter !== "all" && <span>{uiText(filterLabels[statusFilter])}</span>}</>}
            />
          </div>
        </div>

        {onOpenAutomations ? (
          <a href="/automations" class="sidebar-scheduled-link" aria-current={automationsOpen ? "page" : undefined}
            onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpenAutomations();
            }}>
            <ClockIcon size={15} /><span>{uiText("定时任务")}</span>
            {activeAutomationRuns > 0 ? <span class="sidebar-scheduled-count" title={uiText("{0} 个任务正在运行", activeAutomationRuns)}>{activeAutomationRuns}</span> : null}
          </a>
        ) : null}

        {onOpenMissionControl ? (
          <button
            type="button"
            class="sidebar-scheduled-link"
            onClick={onOpenMissionControl}
          >
            <ActivityIcon size={15} /><span>{uiText("任务指挥台")}</span>
            {filterCounts.waiting > 0 ? (
              <span class="sidebar-scheduled-count" title={uiText("{0} 个会话等待确认", filterCounts.waiting)}>
                {filterCounts.waiting}
              </span>
            ) : null}
          </button>
        ) : null}

        {!trimmedQuery && (filterCounts.waiting > 0 || statusFilter === "waiting") && (
          <button type="button" class="sidebar-attention" aria-pressed={statusFilter === "waiting"}
            onClick={() => setStatusFilter(statusFilter === "waiting" ? "all" : "waiting")}>
            <span class="ui-dot ui-dot-wait" aria-hidden="true" />
            <span>{statusFilter === "waiting" ? uiText("返回全部会话") : uiText("等你回复")}</span>
            {statusFilter === "waiting" ? <CloseIcon size={14} /> : <b class="num">{filterCounts.waiting}</b>}
          </button>
        )}
        {searchOpen && <div class="sidebar-search-box" id="sidebar-search-field">
          <SearchIcon class="sidebar-search-icon" />
          <input ref={searchInputRef} type="text" class="sidebar-search-input clean-input"
            placeholder={uiText("搜索项目或会话")} aria-label={uiText("过滤项目或会话")} value={query}
            onInput={e => setQuery(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              e.stopPropagation();
              if (query) setQuery("");
              else closeSearch();
            }} />
          {query && <button type="button" class="sidebar-search-clear" aria-label={uiText("清空过滤词")}
            onClick={() => { setQuery(""); searchInputRef.current?.focus(); }}>
            <CloseIcon size={12} />
          </button>}
        </div>}
      </div>

      <div class="sidebar-section-head">
        <span class="sidebar-project-count" aria-live="polite" data-tooltip={projectCount}>
          {trimmedQuery ? uiText("匹配的项目") : uiText("项目")} <span class="sr-only">{projectCount}</span>
        </span>
        <div class="sidebar-head-actions">
          <button type="button" class="btn-ghost btn-icon-xs"
            disabled={!isUnfiltered || !canExpandAll}
            aria-label={uiText("展开所有项目")} data-tooltip={uiText("展开所有项目")}
            onClick={() => setAllProjectsExpanded(true)}><ProjectDisclosureIcon /></button>
          <button type="button" class="btn-ghost btn-icon-xs"
            disabled={!isUnfiltered || !canCollapseAll}
            aria-label={uiText("收起所有项目")} data-tooltip={uiText("收起所有项目")}
            onClick={() => setAllProjectsExpanded(false)}><ProjectDisclosureIcon collapse /></button>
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
            {trimmedQuery ? uiText("没有匹配的项目或会话。") : statusFilter !== "all" ? uiText("没有符合筛选条件的会话。") : uiText("暂无项目，点击右上角文件夹图标添加本地项目。")}
            {statusFilter !== "all" && <button type="button" class="btn-ghost-sm" onClick={() => setStatusFilter("all")}>
              {uiText("清除状态筛选")}
            </button>}
          </div>
        ) : (
          filteredTree.map(({ project, sessions }) => {
            const isStandalone = project === standalone;
            const name = isStandalone ? uiText("无项目会话") : project.name;
            const isActiveProject = project.projectId === currentProjectId;
            const activeIndex = isActiveProject ? sessions.findIndex(s => activeSessionFile ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey) : -1;
            const isBatchProject = batchProjectId === project.projectId;
            const shown = isBatchProject || sessions.length <= 96 || trimmedQuery ? sessions.length : Math.max(64, limits[project.projectId] ?? 0, activeIndex + 1);
            const isOpen = isBatchProject || !isUnfiltered || (isEmpty(project.projectId)
              ? emptyProject === project.projectId
              : expanded[project.projectId] ?? (isActiveProject || (isStandalone && sessions.length > 0)));
            const isMultiFolder = project.folders.length > 1;
            const hasActiveHistoryChild =
              isActiveProject &&
              sessions.some((s) =>
                activeSessionFile ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey
              );
            const projectMeta: ReorderMeta = { kind: "project", key: project.projectId, label: project.name };
            const projectGrabbed = reorder.isKeyboardGrabbed("project", project.projectId);
            const projectCanDrag = !isStandalone && canReorder && orderedProjects.length > 1;
            const sessionCount = isLoading(project.projectId) ? uiText("读取会话中…")
              : uiText(isUnfiltered ? "会话数 {0}" : "匹配的会话数 {0}", sessions.length);
            const canBatchProject = Boolean(onBatchSessionAction && (sessionsByProject[project.projectId]?.some((s) => !s.detached) ?? false));

            const batchSelectableSessions = isBatchProject
              ? sessions.filter((s) => isSessionSelectable(project.projectId, s).selectable)
              : [];
            const batchRegularSelectable = isBatchProject
              ? batchSelectableSessions.filter((s) => {
                  const uiId = sessionUiStateId(project.projectId, s.filePath, s.sessionId);
                  return !(uiId && pinnedSet.has(uiId));
                })
              : [];
            const batchPinnedSelectableCount = batchSelectableSessions.length - batchRegularSelectable.length;
            const batchSelectedSessions = isBatchProject
              ? batchSelectableSessions.filter((s) => selectedPaths.has(s.filePath))
              : [];
            const allRegularSelected = isBatchProject && batchRegularSelectable.length > 0
              && batchRegularSelectable.every((s) => selectedPaths.has(s.filePath));

            const toggleBatchRow = (target: HistoricalSessionMeta, shiftKey: boolean) => {
              if (batchBusy) return;
              const eligibility = isSessionSelectable(project.projectId, target);
              if (!eligibility.selectable) return;
              const wasSelected = selectedPaths.has(target.filePath);
              setSelectedPaths((prev) => {
                const next = new Set(prev);
                if (shiftKey && lastSelectedPathRef.current) {
                  const anchorIdx = sessions.findIndex((item) => item.filePath === lastSelectedPathRef.current);
                  const targetIdx = sessions.findIndex((item) => item.filePath === target.filePath);
                  if (anchorIdx !== -1 && targetIdx !== -1) {
                    const [start, end] = anchorIdx < targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx];
                    const shouldSelect = !wasSelected;
                    for (let i = start; i <= end; i++) {
                      const item = sessions[i]!;
                      if (!isSessionSelectable(project.projectId, item).selectable) continue;
                      if (shouldSelect) next.add(item.filePath);
                      else next.delete(item.filePath);
                    }
                    return next;
                  }
                }
                if (wasSelected) next.delete(target.filePath);
                else next.add(target.filePath);
                return next;
              });
              lastSelectedPathRef.current = target.filePath;
            };

            const toggleSelectAllRegular = () => {
              if (batchBusy) return;
              if (allRegularSelected || (batchRegularSelectable.length === 0 && batchSelectedSessions.length > 0)) {
                setSelectedPaths(new Set());
              } else {
                setSelectedPaths((prev) => {
                  const next = new Set(prev);
                  for (const item of batchRegularSelectable) next.add(item.filePath);
                  return next;
                });
              }
              lastSelectedPathRef.current = null;
            };

            const runBatchAction = async (action: "archive" | "delete") => {
              if (!onBatchSessionAction || batchBusy || batchSelectedSessions.length === 0) return;
              const selectedPinnedPaths = new Set<string>();
              for (const item of batchSelectedSessions) {
                const uiId = sessionUiStateId(project.projectId, item.filePath, item.sessionId);
                if (uiId && pinnedSet.has(uiId)) selectedPinnedPaths.add(item.filePath);
              }
              if (action === "delete") {
                void onBatchSessionAction(project, batchSelectedSessions, "delete", selectedPinnedPaths, () => {
                  exitBatchMode();
                });
                return;
              }
              setBatchBusy(true);
              try {
                const done = await onBatchSessionAction(project, batchSelectedSessions, "archive", selectedPinnedPaths);
                if (done) exitBatchMode();
              } finally {
                setBatchBusy(false);
              }
            };

            return (
              <div
                key={project.projectId}
                class={`tree-project-group${isStandalone ? " tree-standalone-group" : ""}${isOpen ? " is-open" : ""}${isBatchProject ? " is-batch-mode" : ""}${projectGrabbed ? " is-kb-grabbed" : ""}`}
                data-reorder-item={isStandalone ? undefined : project.projectId}
                data-reorder-kind={isStandalone ? undefined : "project"}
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
                    aria-label={isStandalone ? uiText(isOpen ? "收起无项目会话" : "展开无项目会话")
                      : uiText("{0} {1} 的会话", isOpen ? uiText("收起") : uiText("展开"), name)}
                    aria-expanded={isOpen}
                    data-tooltip={isUnfiltered ? (isOpen ? uiText("收起 {0}", name) : uiText("展开 {0}", name)) : undefined}
                    data-tooltip-placement="right"
                    disabled={!isUnfiltered}
                    onClick={() => toggleProjectExpand(project.projectId)}
                  >
                    {isStandalone ? <FileTextIcon size={16} /> : <ProjectFolderIcon open={isOpen} size={16} />}
                  </button>
                  <button
                    type="button"
                    class="tree-project-main"
                    aria-current={isActiveProject ? "true" : undefined}
                    aria-expanded={isOpen}
                    onClick={() => {
                      if (reorder.shouldSuppressClick()) return;
                      if (!isUnfiltered) {
                        if (!isStandalone) onSelectProject(project.projectId);
                        return;
                      }
                      toggleProjectExpand(project.projectId);
                    }}
                    data-tooltip={isStandalone ? undefined
                      : uiText("{0}\n主目录：{1}{2}", name, project.cwd, isMultiFolder ? uiText("\n共 {0} 个目录", project.folders.length) : "")}
                    data-tooltip-placement="right"
                  >
                    <span class="tree-project-name">{name}</span>
                  </button>

                  {isMultiFolder && (
                    <span class="tree-folder-badge" role="img" aria-label={uiText("共 {0} 个目录", project.folders.length)}>
                      <FolderTreeIcon size={10} />
                      {project.folders.length}
                    </span>
                  )}
                  <div class="tree-project-actions">
                    <button
                      type="button"
                      class="tree-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onNewSession(project.projectId);
                      }}
                      data-tooltip={isStandalone ? uiText("新建无项目会话") : uiText("在 {0} 中新建会话", name)}
                      aria-label={isStandalone ? uiText("新建无项目会话") : uiText("在 {0} 中新建会话", name)}
                    >
                      <PlusIcon size={14} />
                    </button>
                    <ActionMenu label={isStandalone ? uiText("无项目会话操作") : uiText("{0} 的项目操作", name)} triggerClass="tree-action-btn" caption={sessionCount}
                      entries={() => [
                        ...(!isStandalone && onOpenCreateWorktree ? [{ label: uiText("新建隔离 Worktree 会话"), onSelect: () => onOpenCreateWorktree(project) }] : []),
                        ...(!isStandalone ? [{ label: uiText("管理项目目录"), onSelect: () => onOpenManageProject(project) }] : []),
                        ...(canBatchProject ? [{
                          label: isBatchProject ? uiText("退出批量管理") : uiText("批量管理会话"),
                          onSelect: () => isBatchProject ? exitBatchMode() : enterBatchMode(project.projectId)
                        }] : []),
                        { label: uiText("已归档的会话"), onSelect: () => onOpenSessionLibrary(project) }
                      ]} />
                  </div>
                </div>

                {isOpen ? (
                  <div class="tree-sessions-list" role="group" aria-label={isStandalone ? name : uiText("{0} 的会话", name)}>
                    {isBatchProject ? (
                      <div class="tree-batch-bar" role="toolbar" aria-label={uiText("批量管理 {0} 的会话", name)}>
                        <div class="tree-batch-bar-row">
                          <button
                            type="button"
                            class="tree-batch-select-all"
                            disabled={batchBusy || (batchRegularSelectable.length === 0 && batchSelectedSessions.length === 0)}
                            onClick={toggleSelectAllRegular}
                            data-tooltip={
                              batchRegularSelectable.length === 0 && batchPinnedSelectableCount > 0
                                ? uiText("仅剩已置顶会话，请手动勾选")
                                : batchPinnedSelectableCount > 0
                                  ? uiText("全选默认跳过 {0} 条已置顶会话（可手动勾选）", batchPinnedSelectableCount)
                                  : uiText("全选或取消全选（支持 Shift 连选）")
                            }
                          >
                            <span
                              class={`tree-batch-box${allRegularSelected ? " is-checked" : batchSelectedSessions.length > 0 ? " is-indeterminate" : ""}`}
                              aria-hidden="true"
                            >
                              {allRegularSelected ? <CheckIcon size={10} /> : batchSelectedSessions.length > 0 ? <MinusIcon size={10} /> : null}
                            </span>
                            <span class="tree-batch-count">
                              {batchSelectedSessions.length > 0
                                ? uiText("已选 {0} 项", batchSelectedSessions.length)
                                : uiText("全选")}
                            </span>
                          </button>
                          <button
                            type="button"
                            class="tree-batch-cancel"
                            disabled={batchBusy}
                            onClick={exitBatchMode}
                          >
                            {uiText("完成")}
                          </button>
                        </div>
                        <div class="tree-batch-bar-actions">
                          <button
                            type="button"
                            class="tree-batch-action-btn"
                            disabled={batchBusy || batchSelectedSessions.length === 0}
                            onClick={() => void runBatchAction("archive")}
                            data-tooltip={uiText("将选中的会话移入归档（可恢复）")}
                          >
                            <ArchiveIcon size={12} />
                            <span>{uiText("归档")}</span>
                          </button>
                          <button
                            type="button"
                            class="tree-batch-action-btn is-danger"
                            disabled={batchBusy || batchSelectedSessions.length === 0}
                            onClick={() => void runBatchAction("delete")}
                            data-tooltip={uiText("永久删除选中的会话")}
                          >
                            <TrashIcon size={12} />
                            <span>{uiText("删除")}</span>
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {(orphanWorktreesByProject?.[project.projectId]?.length ?? 0) > 0 && onOpenOrphanWorktrees ? (
                      <button
                        type="button"
                        class="tree-orphan-wt-btn"
                        onClick={() => onOpenOrphanWorktrees(project)}
                      >
                        {uiText("检测到 {0} 个孤儿 Worktree，点击核对清理", orphanWorktreesByProject![project.projectId]!.length)}
                      </button>
                    ) : null}
                    {isLoading(project.projectId) && sessions.length === 0 ? (
                      <div class="tree-session-empty">{uiText("读取会话中…")}</div>
                    ) : sessions.length === 0 ? (
                      <div class="tree-session-empty">{uiText("尚无历史会话")}</div>
                    ) : (
                      sessions.slice(0, shown).map((s) => {
                        const isCurrentSession = project.projectId === currentProjectId && (activeSessionFile
                          ? s.filePath === activeSessionFile : s.activeSessionKey === activeSessionKey);
                        const title = s.name || s.firstMessage || (s.detached
                          ? `${s.folderName} · ${new Date(s.createdAt).toLocaleString()}` : uiText("未命名会话"));
                        const parsedTitle = parseSessionDisplayTitle(title);
                        const updated = uiText("上次更新 {0}", formatCompactTime(s.modifiedAt));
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
                        const batchEligibility = isBatchProject ? isSessionSelectable(project.projectId, s) : undefined;
                        const batchSelected = Boolean(isBatchProject && batchEligibility?.selectable && selectedPaths.has(s.filePath));
                        const batchDisabled = Boolean(isBatchProject && !batchEligibility?.selectable);
                        return (
                          <div
                            key={s.filePath}
                            class={`tree-session-entry${sessionGrabbed ? " is-kb-grabbed" : ""}`}
                            data-reorder-item={s.filePath}
                            data-reorder-kind="session"
                            data-reorder-group={sessionGroup}
                          >
                          <div
                            class={`${isCurrentSession ? "tree-session-row is-current" : "tree-session-row"}${sessionCanDrag ? " is-reorderable" : ""}${isBatchProject ? " is-batch-row" : ""}${batchSelected ? " is-batch-selected" : ""}${batchDisabled ? " is-batch-disabled" : ""}`}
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
                              role={isBatchProject ? "checkbox" : undefined}
                              aria-checked={isBatchProject ? batchSelected : undefined}
                              aria-disabled={batchDisabled ? "true" : undefined}
                              disabled={batchDisabled}
                              onClick={(event) => {
                                if (isBatchProject) {
                                  event.preventDefault();
                                  toggleBatchRow(s, event.shiftKey);
                                  return;
                                }
                                if (reorder.shouldSuppressClick()) return;
                                onResumeSession(project.projectId, s, hits?.[0]);
                              }}
                              aria-current={!isBatchProject && isCurrentSession ? "page" : undefined}
                              data-tooltip={
                                batchDisabled && batchEligibility?.reason
                                  ? `${title}\n${batchEligibility.reason}`
                                  : `${title}${statusLabel ? `\n${statusLabel}` : ""}${hasUnread ? `\n${unreadTooltip}` : ""}\n${updated}`
                              }
                              data-tooltip-placement="right"
                              data-tooltip-if-truncated={!isBatchProject && !statusLabel && !hasUnread && parsedTitle.badges.length === 0 ? "true" : undefined}
                            >
                              {isBatchProject ? (
                                <span
                                  class={`tree-batch-box tree-session-checkbox${batchSelected ? " is-checked" : ""}${batchDisabled ? " is-disabled" : ""}`}
                                  aria-hidden="true"
                                >
                                  {batchSelected ? <CheckIcon size={10} /> : null}
                                </span>
                              ) : null}
                              <span class="tree-session-left">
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
                                {s.detached ? (
                                  <span class="tree-session-folder-tag">{uiText("重新关联")}</span>
                                ) : s.worktreeBranch ? (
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
                              <time class="sr-only" dateTime={s.modifiedAt}>{updated}</time>
                              {(hasUnread || rowStatus !== "idle") && (
                                <span class="tree-session-meta">
                                  {hasUnread ? (
                                    <span
                                      class={`tree-session-unread-dot${unreadReason === "error" ? " is-error" : unreadReason === "waiting_input" ? " is-waiting" : ""}`}
                                      aria-label={unreadTooltip}
                                    />
                                  ) : null}
                                  {rowStatus !== "idle" && (
                                    <span class="tree-session-live" data-status={rowStatus} aria-hidden="true" />
                                  )}
                                </span>
                              )}
                            </button>
                            {!isBatchProject && !s.detached && <SessionActionMenu title={title} updated={updated}
                              pinned={isPinned}
                              onAction={(action) => onSessionAction(project, s, action)} />}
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
          aria-label={uiText("设置")}
          onClick={(event) => onOpenSettings(event.currentTarget)}
          data-tooltip={uiText("常用设置、账号与模型 ({0})", settingsHint)}
        >
          <SlidersIcon size={14} />
          <span>{uiText("设置")}</span>
        </button>

        {versionControl}

        <ThemeQuickPopover
          appearance={appearance}
          resolvedTheme={resolvedTheme}
          onSelectPalette={onSelectPalette}
          onSelectColorScheme={onSelectColorScheme}
          onTogglePrismOption={onTogglePrismOption}
        />

        <button
          type="button"
          class={`ui-icon-btn ui-icon-btn-sm sidebar-fullscreen-btn${pageFullscreen ? " is-on" : ""}`}
          onClick={onToggleFullscreen}
          aria-label={fullscreenLabel}
          aria-keyshortcuts={isMacPlatform() ? "Alt+Meta+Enter" : "Alt+Control+Enter"}
          data-tooltip={`${fullscreenLabel} (${formatShortcutHint("toggle_fullscreen")})`}
        >
          {pageFullscreen ? <RestorePaneIcon /> : <MaximizePaneIcon />}
        </button>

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
      {!drawer && onStartResizeSidebar ? (
        <div
          class="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          tabIndex={0}
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={sidebarMaxWidth}
          aria-valuenow={sidebarWidth}
          aria-label={uiText("调整侧边栏宽度")}
          title={uiText("拖动调整侧边栏宽度（双击恢复默认）")}
          onPointerDown={onStartResizeSidebar}
          onDblClick={onResetSidebarWidth}
          onKeyDown={(e) => {
            if (!onNudgeSidebarWidth) return;
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              onNudgeSidebarWidth(-16);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              onNudgeSidebarWidth(16);
            } else if (e.key === "Home") {
              e.preventDefault();
              onNudgeSidebarWidth("min");
            } else if (e.key === "End") {
              e.preventDefault();
              onNudgeSidebarWidth("max");
            } else if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onNudgeSidebarWidth("reset");
            }
          }}
        />
      ) : null}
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
});
