import type { SessionTextMatch } from "@shared/types";
import { isDesktopApp, isUiBackgrounded, listenDesktopNavigate, openExternalUrl } from "./lib/desktop-bridge";
import { serverText, thinkingLevelText, uiText, useLanguage } from "./lib/i18n";
import type { ComponentProps } from "preact";
import { useSyncExternalStore } from "preact/compat";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { sessionUiStateId, STANDALONE_SCOPE_ID } from "@shared/types";
import type {
  CheckpointPreviewResponse,
  ConfigScope,
  ExtensionDialogResponsePayload,
  ExtensionNotification,
  GoalModeState,
  HistoricalSessionMeta,
  ImageContent,
  ModelConfigPayload,
  ProviderQuotasPayload,
  RegisteredProject,
  SafeModelInfo,
  SessionLocation,
  SessionPermissionMode,
  SessionPermissionState,
  SessionSnapshot,
  SessionUiStateSnapshot,
  SubagentRunSummary,
  ThinkingLevel,
  Turn,
  TurnFileChangeSummary,
  WorktreeSetupScriptInfo,
  WsServerMessage
} from "@shared/types";
import { LanguageSelect } from "./components/LanguageSelect";
import { AuthGate } from "./components/AuthGate";
import { BrandMark } from "./components/BrandMark";
import { Composer } from "./components/Composer";
import { ModelOnboardingStage } from "./components/ModelOnboardingStage";
import { WelcomeGuideStage } from "./components/WelcomeGuideStage";
import {
  completeWelcomeGuide,
  markWelcomeGuideStep,
  readWelcomeGuideState,
  resetWelcomeGuide,
  setWelcomeGuideActiveStep,
  type WelcomeConnectMethod,
  type WelcomeGuideState,
  type WelcomeGuideStepId,
  type WelcomeWizardStep
} from "./lib/welcome-guide";
import { PlanBanner, parsePlanStatus } from "./components/PlanBanner";
import { TodoStepsBanner, parseTodoStatus } from "./components/TodoStepsBanner";
import { supportsPiToolGuard } from "@shared/provider-capabilities";
import { HeaderBar } from "./components/HeaderBar";
import { PausedGoal } from "./components/PausedGoal";
import type { GoalEditTarget } from "./components/GoalEditModal";
import { AlertIcon, ArchiveIcon, CheckIcon, CloseIcon, GitBranchIcon, PencilIcon, StopIcon, TargetIcon } from "./components/Icons";
import { ProjectModal } from "./components/ProjectModal";
import type { ConfigPanelId } from "./components/config/types";
import { SessionArchiveView } from "./components/SessionArchiveView";
import { SessionBatchDeleteDialog, SessionLibraryDialog } from "./components/SessionLibraryDialog";
import type { SessionRowAction } from "./components/SessionActionMenu";
// Infrequent modals/drawers are lazy-loaded on first open to keep the main entry bundle lean.
import { CheckpointRevertModal } from "./components/tree/CheckpointRevertModal";
import { SideQuestionDrawer } from "./components/SideQuestionDrawer";
import {
  WorktreeBringBackModal,
  WorktreeCleanupModal,
  WorktreeCreateModal,
  WorktreeOrphansModal,
  WorktreeSetupScriptModal
} from "./components/worktree/WorktreeModals";
import {
  parseStudioLocation,
  serializeStudioLocation,
  syncLocationRoute,
  type AutomationTab,
  type StudioRoute,
  type TuiSubTab,
  type WorkbenchRouteTab
} from "./lib/url-route";
import { SessionOverviewCard, SessionOverviewPreview, SessionOverviewToggle } from "./components/SessionOverviewCard";
import { Sidebar } from "./components/Sidebar";
import { StudioVersion } from "./components/StudioVersion";
import { ImageLightbox } from "./components/ImageLightbox";
import type { ImageLightboxState, LightboxImageItem } from "./lib/image-lightbox";
import type {
  TerminalDockMode,
  TerminalSubMode
} from "./components/TerminalPanel";
import { TurnList } from "./components/TurnList";
import { ParticleToggle, PrismBackdrop } from "./components/prism/PrismBackdrop";
import { PrismEmptyDashboard } from "./components/prism/PrismEmptyDashboard";
import {
  clampSidebarWidth,
  readSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  WORKBENCH_MIN_DOCKED_WIDTH,
  computeSidebarMaxWidthForLayout,
  resolveEffectiveSidebarWidth,
  resolveEffectiveWorkbenchWidth,
  writeSidebarWidth
} from "./lib/sidebar-preferences";
import type { WorkbenchOpenRequest } from "./components/WorkbenchPane";
import {
  getSessionWorkbenchPane,
  migrateSessionWorkbenchState,
  resolveSessionWorkbenchKey,
  saveSessionWorkbenchPane,
  type HistoricalTurnTarget
} from "./lib/session-workbench-state";
import type { AnswerLink } from "./lib/answer-links";
import {
  APPEARANCE_STORAGE_KEYS,
  type AppearancePrefs,
  type ColorSchemePref,
  type PaletteId,
  type ThemeFxOptionKey,
  DEFAULT_APPEARANCE,
  applyAppearanceToDocument,
  resolveActiveTheme,
  resolveColorScheme,
  selectColorSchemePrefs,
  selectPalettePrefs,
  toggleQuickThemePrefs,
  toggleThemeFxOptionPrefs
} from "./lib/appearance";
import {
  ACTIVE_PROFILES_KEY, type AppearanceHistory, type AppearanceState, readAppearanceState,
  recordAppearance, toggleProfile, undoAppearanceChange, writeAppearanceState
} from "./lib/appearance-state";
import { useMacAppearance } from "./lib/use-mac-appearance";
import {
  ApiError,
  abortSession,
  addProjectFolder,
  cancelSubagentRun,
  changeModel,
  changeThinkingLevel,
  checkAuthSession,
  cloneProjectSession,
  compactSession,
  connectSessionWs,
  createNewSession,
  createProject,
  createProjectTaskBoard,
  deleteFollowUpMessage,
  deleteProject,
  downloadMarkdownFile,
  exchangeAuthCode,
  exportHistoricalSessionRaw,
  exportSessionRaw,
  fetchAutomations,
  fetchCheckpointPreview,
  fetchModelConfig,
  fetchProjects,
  fetchProjectSessions,
  fetchProjectWorktrees,
  fetchProviderQuotas,
  QUOTA_REQUEST_TIMEOUT_MS,
  fetchSessionSnapshot,
  fetchSessionUiState,
  type WorktreeListItem,
  forkSession,
  installManagedPi,
  installStudioUpdate,
  manageSession,
  manageSessionsBatch,
  openProjectDefault,
  patchSessionUiState,
  promoteFollowUp,
  recoverSession,
  removeProjectFolder,
  reorderFollowUpMessages,
  setDefaultPermissionMode,
  setSessionPermissionMode,
  setAcpSessionApproval,
  recallFollowUpMessage,
  renameSession,
  respondExtensionDialog,
  restartService,
  resumeProjectSession,
  returnFromTui,
  revertSessionCheckpoint,
  sendPrompt,
  setApiErrorListeners,
  startTuiTakeover,
  stopSessionGoal,
  updateSessionGoal,
  updateSessionOsSandbox,
  updateModelContextWindow,
  updateProject
} from "./lib/api";
import { workspaceFile } from "@shared/workspace-path";
import { formatShortcutHint, matchAppShortcut } from "./lib/shortcuts";
import { applySessionSnapshot } from "./lib/session-updates";
import { SessionViewStore } from "./lib/session-view-store";
import { useWorkspaceLayout } from "./lib/workspace-layout";
import { notifyTask, waitingReminders } from "./lib/task-notification";

const WB_WIDTH_STORAGE_KEY = "pi-web-workbench-width";
const TERM_DOCK_STORAGE_KEY = "pi-web-terminal-dock";
const LAST_CHAT_ROUTE_KEY = "pi-studio:last-chat-route";
const supportsToastPopover = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
const MODEL_CONFIG_RESOURCES = new Set(["auth", "models", "packages", "trust"]);
const QUOTA_CONFIG_RESOURCES = new Set(["auth", "models", "packages"]);
const PROJECT_TRUST_RESOURCES = new Set(["context", "context-files", "hooks", "mcp", "packages", "prompts", "skills", "themes"]);

function readStoredLastChatRoute(): StudioRoute | null {
  try {
    const raw = sessionStorage.getItem(LAST_CHAT_ROUTE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StudioRoute;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredLastChatRoute(route: StudioRoute): void {
  try {
    sessionStorage.setItem(LAST_CHAT_ROUTE_KEY, JSON.stringify(route));
  } catch {
    // ignore storage errors
  }
}

function resolveExternalCandidatePath(rawPath: string, cwd?: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  if (
    trimmed === "~" ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("~\\") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\\\") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  ) {
    return trimmed;
  }
  if (!cwd) return trimmed;
  const isWin = /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
  const sep = isWin ? "\\" : "/";
  const baseParts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  for (const seg of trimmed.split(/[\\/]/)) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (baseParts.length > 1) baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.join(sep) || (isWin ? cwd : "/");
}

function parsePermissionStatus(raw?: string): SessionPermissionState {
  if (!raw) {
    return { baseMode: "standard", effectiveReadOnly: false, locks: [], forced: false, sessionRuleCount: 0 };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<SessionPermissionState>;
    const baseMode =
      parsed.baseMode === "read-only" || parsed.baseMode === "ask-risky" || parsed.baseMode === "auto" || parsed.baseMode === "standard"
        ? parsed.baseMode
        : "standard";
    const locks = Array.isArray(parsed.locks)
      ? parsed.locks.filter((item): item is string => typeof item === "string")
      : [];
    return {
      baseMode,
      effectiveReadOnly: Boolean(parsed.effectiveReadOnly) || baseMode === "read-only" || locks.length > 0,
      locks,
      forced: Boolean(parsed.forced),
      sessionRuleCount:
        typeof parsed.sessionRuleCount === "number" && Number.isFinite(parsed.sessionRuleCount)
          ? parsed.sessionRuleCount
          : 0
    };
  } catch {
    return { baseMode: "standard", effectiveReadOnly: false, locks: [], forced: false, sessionRuleCount: 0 };
  }
}

interface ArchivedChat {
  project: RegisteredProject;
  session: HistoricalSessionMeta;
}

type Toast = ExtensionNotification & { archivedChat?: ArchivedChat };

function readStoredTerminalDock(): TerminalDockMode {
  try {
    if (localStorage.getItem(TERM_DOCK_STORAGE_KEY) === "unpinned") return "unpinned";
  } catch {
    // ignore
  }
  return "pinned";
}

function readBrowserDarkPreference(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readStoredWorkbenchWidth(): number {
  try {
    const val = Number(localStorage.getItem(WB_WIDTH_STORAGE_KEY));
    if (Number.isFinite(val) && val >= 280 && val <= 760) return val;
  } catch {
    // ignore
  }
  return 410;
}

function parseGoalStatus(raw?: string): GoalModeState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GoalModeState>;
    if (!parsed || typeof parsed !== "object" || !parsed.active || typeof parsed.goal !== "string") return null;
    return {
      active: true,
      goal: parsed.goal,
      repairs:Number.isSafeInteger(parsed.repairs) ? parsed.repairs : undefined,
      repairLimit:parsed.repairLimit === 1 ? 1 : 2,
      checkProgress: parsed.checkProgress && Number.isSafeInteger(parsed.checkProgress.passed) &&
        Number.isSafeInteger(parsed.checkProgress.total) && parsed.checkProgress.total > 0 &&
        parsed.checkProgress.passed >= 0 && parsed.checkProgress.passed <= parsed.checkProgress.total
        ? parsed.checkProgress : undefined,
      round: typeof parsed.round === "number" ? parsed.round : 1,
      maxRounds: typeof parsed.maxRounds === "number" ? parsed.maxRounds : 20,
      startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : Date.now(),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
      status: parsed.status || "running"
    };
  } catch {
    return null;
  }
}

function GoalTimer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => setNow(Date.now());
    const resume = () => {
      window.clearInterval(timer);
      if (document.hidden) return;
      tick();
      timer = window.setInterval(tick, 1000);
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [startedAt]);
  return <span role="timer" aria-live="off">{formatGoalElapsed(startedAt, now)}</span>;
}

function formatGoalElapsed(startedAt: number, nowMs: number): string {
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

interface WorkspaceLoadTarget {
  projectId?: string;
  session?: string;
  requireSession: boolean;
}

export function App() {
  const language = useLanguage();
  const initialParsedRoute = useMemo(
    () =>
      parseStudioLocation(
        typeof window !== "undefined" ? window.location : { pathname: "/", search: "", hash: "" }
      ),
    []
  );
  const initialRoute = initialParsedRoute.route;
  const lastChatRouteRef = useRef<StudioRoute | null>(
    initialRoute.view === "chat" ? initialRoute : readStoredLastChatRoute()
  );
  const [authState, setAuthState] = useState<"checking" | "unauthenticated" | "authenticated">("checking");
  const [authError, setAuthError] = useState<string | undefined>();
  const [workspaceLoadFailure, setWorkspaceLoadFailure] = useState<{
    message: string;
    target: WorkspaceLoadTarget;
  }>();
  const [projects, setProjects] = useState<RegisteredProject[]>([]);
  const [standalone, setStandalone] = useState<RegisteredProject>();
  const sessionScopes = useMemo(() => standalone ? [...projects, standalone] : projects, [projects, standalone]);
  const [currentProjectId, setCurrentProjectId] = useState<string>(
    () => initialRoute.projectId ?? lastChatRouteRef.current?.projectId ?? ""
  );
  const [sessionsByProject, setSessionsByProject] = useState<Record<string, HistoricalSessionMeta[]>>({});
  const [sessionUiState, setSessionUiState] = useState<SessionUiStateSnapshot | null>(null);
  const [archiveProjectId, setArchiveProjectId] = useState<string>(() => initialRoute.archiveProject ?? initialRoute.projectId ?? "");
  const [archiveRefreshSeq, setArchiveRefreshSeq] = useState(0);
  const [deleteDialog, setDeleteDialog] = useState<{
    project: RegisteredProject;
    session: HistoricalSessionMeta;
    from: SessionLocation;
  }>();
  const [batchDeleteDialog, setBatchDeleteDialog] = useState<{
    project: RegisteredProject;
    sessions: HistoricalSessionMeta[];
    pinnedPaths: ReadonlySet<string>;
    from: SessionLocation;
    onDone?: () => void;
  }>();
  const removedSessionKey = useRef("");
  const displayedSessionKey = useRef("");
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionView] = useState(() => new SessionViewStore());
  const snapshot = useSyncExternalStore(sessionView.subscribeWorkspace, sessionView.getWorkspace);
  const summaryPanelId = useId();
  const [pinnedSummaryOpen, setPinnedSummaryOpen] = useState(false);
  const [findRequest, setFindRequest] = useState<{ sessionKey: string; close: () => void }>();
  const workbenchOpenedFromSummary = useRef(false);
  useLayoutEffect(() => {
    setPinnedSummaryOpen(false);
    setFindRequest(undefined);
  }, [snapshot?.sessionKey]);
  const setSnapshot = sessionView.setSnapshot;
  useLayoutEffect(() => () => sessionView.dispose(), [sessionView]);
  const [connectionState, setConnectionState] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const {
    sidebarIsDrawer, phoneLayout, sidebarOpen, setSidebarOpen, closeDrawer,
    workbenchOpen, setWorkbenchOpen, workbenchOverlaysChat
  } = useWorkspaceLayout();
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readSidebarWidth());
  const [workbenchWidth, setWorkbenchWidth] = useState<number>(() => readStoredWorkbenchWidth());
  const workbenchWidthRef = useRef(workbenchWidth);
  workbenchWidthRef.current = workbenchWidth;
  const workbenchOpenRef = useRef(workbenchOpen);
  workbenchOpenRef.current = workbenchOpen;
  const workbenchOverlaysChatRef = useRef(workbenchOverlaysChat);
  workbenchOverlaysChatRef.current = workbenchOverlaysChat;
  const dockedWorkbenchWidth = workbenchOpen && !workbenchOverlaysChat ? workbenchWidth : 0;
  const effectiveSidebarWidth = resolveEffectiveSidebarWidth(sidebarWidth, viewportWidth, dockedWorkbenchWidth);
  const reservedSidebarWidth = sidebarOpen && !sidebarIsDrawer ? effectiveSidebarWidth : 0;
  const maxWorkbenchWidth = resolveEffectiveWorkbenchWidth(740, viewportWidth, reservedSidebarWidth ? SIDEBAR_MIN_WIDTH : 0);
  const effectiveWorkbenchWidth =
    workbenchOpen && !workbenchOverlaysChat
      ? resolveEffectiveWorkbenchWidth(workbenchWidth, viewportWidth, reservedSidebarWidth)
      : workbenchWidth;
  const effectiveSidebarWidthRef = useRef(effectiveSidebarWidth);
  effectiveSidebarWidthRef.current = effectiveSidebarWidth;
  const [workbenchMaximized, setWorkbenchMaximized] = useState(false);
  const [workbenchEverOpened, setWorkbenchEverOpened] = useState<boolean>(() => workbenchOpen);
  useEffect(() => {
    if (workbenchOpen) setWorkbenchEverOpened(true);
  }, [workbenchOpen]);
  const [wbOpenReq, setWbOpenReq] = useState<WorkbenchOpenRequest | null>(null);
  const activeSessionWbKey = snapshot ? resolveSessionWorkbenchKey(snapshot) : "";
  const prevWbSessionKeyRef = useRef("");
  const prevWbStorageKeyRef = useRef("");
  const skipNextWbPersistKeyRef = useRef("");
  const [lazyRetrySeq, setLazyRetrySeq] = useState(0);
  const [workbenchLoadError, setWorkbenchLoadError] = useState(false);
  const [automationsLoadError, setAutomationsLoadError] = useState(false);

  const [projectModal, setProjectModal] = useState<{ open: boolean; mode: "create" | "manage"; projectId?: string }>({
    open: false,
    mode: "create"
  });
  const [workspaceView, setWorkspaceView] = useState<StudioRoute["view"]>(() => initialRoute.view);
  const viewedArchiveProjectRef = useRef("");
  viewedArchiveProjectRef.current = workspaceView === "archive" ? archiveProjectId : "";
  const configReturnFocusRef = useRef<HTMLElement | null>(null);
  const configWasOpenRef = useRef(workspaceView === "config");
  const [configModule, setConfigModule] = useState<typeof import("./components/config/ConfigWorkspace")>();
  const [workbenchModule, setWorkbenchModule] = useState<typeof import("./components/WorkbenchPane")>();
  const [terminalModule, setTerminalModule] = useState<typeof import("./components/TerminalPanel")>();
  const [automationsModule, setAutomationsModule] = useState<typeof import("./components/AutomationsModal")>();
  const [commandPaletteModule, setCommandPaletteModule] = useState<typeof import("./components/CommandPalette")>();
  const [configPanel, setConfigPanel] = useState<ConfigPanelId>(() => initialRoute.panel ?? "general");
  const [configScope, setConfigScope] = useState<ConfigScope>(() => initialRoute.scope ?? "global");
  const [configEditorMode, setConfigEditorMode] = useState<"form" | "json">(() => initialRoute.editorMode ?? "form");
  const [configTuiTab, setConfigTuiTab] = useState<TuiSubTab>(() => initialRoute.tuiTab ?? "tui");
  const [wbRouteState, setWbRouteState] = useState<{ wb?: WorkbenchRouteTab; wbFolder?: string; wbFile?: string; wbExternal?: string }>(() => ({
    ...(initialRoute.wb ? { wb: initialRoute.wb } : {}),
    ...(initialRoute.wbFolder ? { wbFolder: initialRoute.wbFolder } : {}),
    ...(initialRoute.wbFile ? { wbFile: initialRoute.wbFile } : {}),
    ...(initialRoute.wbExternal ? { wbExternal: initialRoute.wbExternal } : {})
  }));
  const pendingInitialWbRef = useRef<{ wb: WorkbenchRouteTab; wbFolder?: string; wbFile?: string; wbExternal?: string } | null>(
    initialRoute.wb && initialRoute.wb !== "overview"
      ? {
          wb: initialRoute.wb,
          wbFolder: initialRoute.wbFolder,
          wbFile: initialRoute.wbFile,
          wbExternal: initialRoute.wbExternal
        }
      : null
  );
  const hashSyncModeRef = useRef<"push" | "replace" | "skip">("replace");
  const [configRevision, setConfigRevision] = useState(0);
  const [lastConfigResource, setLastConfigResource] = useState<string | undefined>();
  const [globalAvailableModels, setGlobalAvailableModels] = useState<SafeModelInfo[]>([]);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem("pi-studio:onboarding-dismissed:v1") === "1";
    } catch {
      return false;
    }
  });
  const dismissOnboarding = useCallback(() => {
    setOnboardingDismissed(true);
    try {
      sessionStorage.setItem("pi-studio:onboarding-dismissed:v1", "1");
    } catch { /* optional */ }
  }, []);
  const reopenOnboarding = useCallback(() => {
    setOnboardingDismissed(false);
    try {
      sessionStorage.removeItem("pi-studio:onboarding-dismissed:v1");
    } catch { /* optional */ }
  }, []);
  const [guideRequested, setGuideRequested] = useState(false);
  const [welcomeGuideState, setWelcomeGuideState] = useState<WelcomeGuideState>(() => readWelcomeGuideState());
  const handleChangeWelcomeStep = useCallback((nextStep: WelcomeWizardStep, method?: WelcomeConnectMethod) => {
    setWelcomeGuideState(setWelcomeGuideActiveStep(nextStep, method));
  }, []);
  const handleMarkWelcomeGuideStep = useCallback((step: WelcomeGuideStepId) => {
    setWelcomeGuideState(markWelcomeGuideStep(step));
  }, []);
  const handleCompleteWelcomeGuide = useCallback(() => {
    dismissOnboarding();
    setGuideRequested(false);
    setWelcomeGuideState(completeWelcomeGuide());
    requestAnimationFrame(()=>shellRef.current?.querySelector<HTMLElement>(".composer-editor")?.focus());
  }, [dismissOnboarding]);
  const wasShowingOnboardingRef = useRef(false);
  const activeSessionKeyForOnboardingRef = useRef("");
  const [subagentUpdateSeq, setSubagentUpdateSeq] = useState(0);
  const [cancellingSubagentId, setCancellingSubagentId] = useState<string | null>(null);
  const openConfigPanel = useCallback((panel: ConfigPanelId, trigger?: HTMLElement) => {
    const focused = document.activeElement;
    configReturnFocusRef.current = trigger ?? (
      focused instanceof HTMLElement && shellRef.current?.contains(focused) ? focused : null
    );
    closeDrawer();
    hashSyncModeRef.current = "push";
    setConfigPanel(panel);
    setWorkspaceView("config");
  }, [closeDrawer]);
  const closeConfigPanel = useCallback(() => {
    hashSyncModeRef.current = "push";
    setWorkspaceView("chat");
  }, []);
  const openArchiveView = useCallback((project: RegisteredProject) => {
    closeDrawer();
    hashSyncModeRef.current = "push";
    setArchiveProjectId(project.projectId);
    setWorkspaceView("archive");
  }, [closeDrawer]);
  const [serviceStopped, setServiceStopped] = useState(false);
  const [serviceReconnectMode, setServiceReconnectMode] = useState<"idle" | "restarting" | "probing">("idle");
  const [reconnectingManual, setReconnectingManual] = useState(false);
  const [reconnectNotice, setReconnectNotice] = useState("");
  const [staleService, setStaleService] = useState<{ detected: boolean; canRestart: boolean }>({
    detected: false,
    canRestart: false
  });
  const [serviceRestarting, setServiceRestarting] = useState(false);
  const [quotas, setQuotas] = useState<ProviderQuotasPayload | null>(null);
  const [quotaStatus, setQuotaStatus] = useState<"idle" | "loading" | "failed">("idle");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [restoringArchive, setRestoringArchive] = useState<ReadonlySet<string>>(new Set());
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [externalDraft, setExternalDraft] = useState<ComponentProps<typeof Composer>["externalDraftInjection"]>(null);
  const [appearanceHistory, setAppearanceHistory] = useState<AppearanceHistory>(() => ({
    current: readAppearanceState(), past: []
  }));
  const { appearance } = appearanceHistory.current;
  const [browserDark, setBrowserDark] = useState<boolean>(() => readBrowserDarkPreference());
  const macAppearance = useMacAppearance(authState === "authenticated", appearance.theme === "macos");
  const [extensionTitle, setExtensionTitle] = useState<string | null>(null);
  const [updatingContextWindow, setUpdatingContextWindow] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [stoppingGoal, setStoppingGoal] = useState(false);
  const [goalEditTarget, setGoalEditTarget] = useState<GoalEditTarget | null>(null);
  const [goalEditModule, setGoalEditModule] = useState<typeof import("./components/GoalEditModal") | null>(null);
  useEffect(() => {
    if (!goalEditTarget || goalEditModule) return;
    let active = true;
    void import("./components/GoalEditModal").then((mod) => {
      if (active) setGoalEditModule(mod);
    });
    return () => { active = false; };
  }, [goalEditTarget, goalEditModule]);
  const [savingGoalEdit, setSavingGoalEdit] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [missionControlOpen, setMissionControlOpen] = useState(false);
  const [missionControlModule, setMissionControlModule] = useState<typeof import("./components/MissionControlModal") | null>(null);
  useEffect(() => {
    if (!missionControlOpen || missionControlModule) return;
    let active = true;
    void import("./components/MissionControlModal").then((mod) => {
      if (active) setMissionControlModule(mod);
    });
    return () => { active = false; };
  }, [missionControlOpen, missionControlModule]);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const automationsOpen = workspaceView === "automations";
  const [automationTab, setAutomationTab] = useState<AutomationTab>(() => initialRoute.automationTab ?? "schedules");
  const [automationRunId, setAutomationRunId] = useState(() => initialRoute.automationRunId);
  const navigateAutomationTab = (tab: AutomationTab, runId?: string) => {
    hashSyncModeRef.current = "push";
    setAutomationTab(tab);
    setAutomationRunId(runId);
  };
  const [automationsRefreshSeq, setAutomationsRefreshSeq] = useState(0);
  const [taskBoardRefreshSeq, setTaskBoardRefreshSeq] = useState(0);
  const [activeAutomationRuns, setActiveAutomationRuns] = useState(0);
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  const [treeDrawerModule, setTreeDrawerModule] = useState<typeof import("./components/tree/SessionTreeDrawer") | null>(null);
  useEffect(() => {
    if (!treeDrawerOpen || treeDrawerModule) return;
    let active = true;
    void import("./components/tree/SessionTreeDrawer").then((mod) => {
      if (active) setTreeDrawerModule(mod);
    });
    return () => { active = false; };
  }, [treeDrawerOpen, treeDrawerModule]);
  const [handoffModal, setHandoffModal] = useState<{ open: boolean; goal: string; autoGenerate: boolean }>({
    open: false,
    goal: "",
    autoGenerate: false
  });
  const [handoffModule, setHandoffModule] = useState<typeof import("./components/HandoffModal") | null>(null);
  useEffect(() => {
    if (!handoffModal.open || handoffModule) return;
    let active = true;
    void import("./components/HandoffModal").then((mod) => {
      if (active) setHandoffModule(mod);
    });
    return () => { active = false; };
  }, [handoffModal.open, handoffModule]);
  const [btwDrawer, setBtwDrawer] = useState<{ open: boolean; question: string; triggerSeq: number }>({
    open: false,
    question: "",
    triggerSeq: 0
  });
  const [recapOpen, setRecapOpen] = useState(false);
  const [recapModule, setRecapModule] = useState<typeof import("./components/RecapModal") | null>(null);
  useEffect(() => {
    if (!recapOpen || recapModule) return;
    let active = true;
    void import("./components/RecapModal").then((mod) => {
      if (active) setRecapModule(mod);
    });
    return () => { active = false; };
  }, [recapOpen, recapModule]);
  const [initAgentsModal, setInitAgentsModal] = useState<{ open: boolean; guidance: string }>({
    open: false,
    guidance: ""
  });
  const [initAgentsModule, setInitAgentsModule] = useState<typeof import("./components/InitAgentsModal") | null>(null);
  useEffect(() => {
    if (!initAgentsModal.open || initAgentsModule) return;
    let active = true;
    void import("./components/InitAgentsModal").then((mod) => {
      if (active) setInitAgentsModule(mod);
    });
    return () => { active = false; };
  }, [initAgentsModal.open, initAgentsModule]);
  const [shortcutsModule, setShortcutsModule] = useState<typeof import("./components/ShortcutsModal") | null>(null);
  useEffect(() => {
    if (!shortcutsOpen || shortcutsModule) return;
    let active = true;
    void import("./components/ShortcutsModal").then((mod) => {
      if (active) setShortcutsModule(mod);
    });
    return () => { active = false; };
  }, [shortcutsOpen, shortcutsModule]);
  const [checkpointTarget, setCheckpointTarget] = useState<{
    sessionKey: string;
    turnId: string;
    initialPreview?: CheckpointPreviewResponse;
    fallbackText?: string;
    fallbackImages?: ImageContent[];
    navigationSeq: number;
  } | null>(null);
  const rewindPreflightInFlight = useRef(false);
  const [lightbox, setLightbox] = useState<ImageLightboxState | null>(null);
  const [focusSearchSeq, setFocusSearchSeq] = useState(0);
  const [sendScrollSeq, setSendScrollSeq] = useState(0);
  const [workspaceRefreshSeq, setWorkspaceRefreshSeq] = useState(0);
  const [gitRefreshSeq, setGitRefreshSeq] = useState(0);
  const [permissionUpdating, setPermissionUpdating] = useState(false);
  const acpApprovalPendingSession = useRef<string>();
  const [worktreesByProject, setWorktreesByProject] = useState<Record<string, WorktreeListItem[]>>({});
  const [worktreeCreateProject, setWorktreeCreateProject] = useState<RegisteredProject | null>(null);
  const [worktreeSetupModal, setWorktreeSetupModal] = useState<{
    projectId: string;
    worktreeId: string;
    branchName: string;
    initialScript?: WorktreeSetupScriptInfo | null;
  } | null>(null);
  const [worktreeBringBackModal, setWorktreeBringBackModal] = useState<{
    projectId: string;
    worktreeId: string;
  } | null>(null);
  const [worktreeCleanupModal, setWorktreeCleanupModal] = useState<{
    projectId: string;
    worktreeId: string;
    branchName: string;
  } | null>(null);
  const [worktreeOrphansProject, setWorktreeOrphansProject] = useState<RegisteredProject | null>(null);
  const [terminalDockMode, setTerminalDockMode] = useState<TerminalDockMode>(() => readStoredTerminalDock());
  const [terminalMinimized, setTerminalMinimized] = useState(false);
  const [terminalSubMode, setTerminalSubMode] = useState<TerminalSubMode>("console");
  const [wbTerminalActive, setWbTerminalActive] = useState(false);
  const [terminalSlotRect, setTerminalSlotRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [terminalPtyRunning, setTerminalPtyRunning] = useState(false);

  const shellRef = useRef<HTMLDivElement>(null);
  const firstProjectButtonRef = useRef<HTMLButtonElement>(null);
  const hasChatSnapshot = Boolean(snapshot);
  useLayoutEffect(() => {
    if (workspaceView !== "chat") {
      configWasOpenRef.current = workspaceView === "config";
      return;
    }
    if (!configWasOpenRef.current) return;
    const fallback = shellRef.current?.querySelector<HTMLElement>(".header-bar [aria-controls='workspace-navigation']")
      ?? firstProjectButtonRef.current;
    if (!fallback) return;

    configWasOpenRef.current = false;
    const previous = configReturnFocusRef.current;
    configReturnFocusRef.current = null;
    if (previous?.isConnected && previous.getClientRects().length) {
      previous.focus({ preventScroll: true });
      if (document.activeElement === previous) return;
    }
    fallback.focus({ preventScroll: true });
  }, [workspaceView, hasChatSnapshot, projects.length]);
  const toastPopoverRef = useRef<HTMLDivElement>(null);
  const toastReturnFocusRef = useRef<HTMLElement | null>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const lastPromotedToastIdRef = useRef<string>("");
  const draftSeqRef = useRef(0);
  const wbReqSeqRef = useRef(0);
  const consumeWorkbenchRequest = useCallback((seq: number) => {
    setWbOpenReq(request => request?.seq === seq ? null : request);
  }, []);
  const openImageLightbox = useCallback((items: LightboxImageItem[], startIndex = 0) => {
    if (!items.length) return;
    setLightbox({ items, index: Math.max(0, Math.min(startIndex, items.length - 1)) });
  }, []);
  const navigationSeqRef = useRef(0);
  const unfinishedByFolder = useRef(new Map<string, string>());
  const restartingRef = useRef(false);
  const bootBuildIdRef = useRef<string | null>(null);
  const bootInstanceIdRef = useRef<string | null>(null);
  const isStreamingRef = useRef(false);
  const serviceReconnectingRef = useRef(false);
  const pendingQuotaRequest = useRef<{ force: boolean; controller: AbortController } | null>(null);
  const prevStreamingRef = useRef(false);

  const refreshQuotas = useCallback(async (force = false) => {
    if (pendingQuotaRequest.current && (!force || pendingQuotaRequest.current.force)) return;
    pendingQuotaRequest.current?.controller.abort();
    const request = { force, controller: new AbortController() };
    pendingQuotaRequest.current = request;
    setQuotaStatus("loading");
    const timeout = window.setTimeout(() => request.controller.abort(), QUOTA_REQUEST_TIMEOUT_MS);
    try {
      const data = await fetchProviderQuotas(force, request.controller.signal);
      if (pendingQuotaRequest.current !== request) return;
      setQuotas(data);
      setQuotaStatus("idle");
    } catch {
      if (pendingQuotaRequest.current === request) setQuotaStatus("failed");
    } finally {
      window.clearTimeout(timeout);
      if (pendingQuotaRequest.current === request) pendingQuotaRequest.current = null;
    }
  }, []);

  const ensureFreshQuotas = useCallback(() => {
    const stale = !quotas || Date.now() - quotas.fetchedAt > 120_000;
    if (stale) {
      void refreshQuotas(false);
    }
  }, [quotas, refreshQuotas]);

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    const focusedToast = document.activeElement?.closest<HTMLElement>("[data-toast-id]");
    if (focusedToast?.dataset.toastId === id) {
      const sibling = focusedToast.nextElementSibling ?? focusedToast.previousElementSibling;
      const previous = toastReturnFocusRef.current;
      const target = sibling?.querySelector<HTMLButtonElement>(".toast-close-btn")
        ?? (previous?.isConnected ? previous : shellRef.current?.querySelector<HTMLElement>("[aria-controls='workspace-navigation']"));
      target?.focus({ preventScroll: true });
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const scheduleToastDismiss = useCallback(
    (id: string, delayMs = 4800) => {
      const existing = toastTimersRef.current.get(id);
      if (existing !== undefined) {
        window.clearTimeout(existing);
      }
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, delayMs);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  const pauseToastDismiss = useCallback((id: string) => {
    const existing = toastTimersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const pushToast = useCallback(
    (message: string, notifyType: "info" | "warning" | "error" = "info", archivedChat?: ArchivedChat) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => {
        const next = [...prev, { id, message, notifyType, timestamp: Date.now(), archivedChat }];
        if (next.length > 4) {
          const oldestTimed = prev.findIndex((toast) => !toast.archivedChat);
          next.splice(Math.max(0, oldestTimed), 1);
        }
        return next;
      });
      if (!archivedChat) scheduleToastDismiss(id, notifyType === "error" ? 6500 : 4800);

      const announcement = archivedChat ? uiText("{0} 有可用操作。", message) : message;
      const docWithNotify = document as Document & { ariaNotify?: (text: string) => void };
      if (typeof docWithNotify.ariaNotify === "function") {
        docWithNotify.ariaNotify(announcement);
      } else {
        setLiveAnnouncement("");
        window.setTimeout(() => setLiveAnnouncement(announcement), 20);
      }
    },
    [scheduleToastDismiss]
  );

  const [pageFullscreen, setPageFullscreen] = useState(() => document.fullscreenElement === document.documentElement);
  useEffect(() => {
    const syncFullscreen = () => {
      const active = document.fullscreenElement === document.documentElement;
      setPageFullscreen(active);
      if (!active) {
        const kb = (navigator as Navigator & { keyboard?: { unlock?: () => void } }).keyboard;
        try {
          kb?.unlock?.();
        } catch {
          // Ignore unsupported or already-unlocked keyboard lock state.
        }
      }
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    syncFullscreen();
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      const kb = (navigator as Navigator & { keyboard?: { unlock?: () => void } }).keyboard;
      try {
        kb?.unlock?.();
      } catch {
        // Ignore cleanup errors.
      }
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const root = document.documentElement;
    const kb = (navigator as Navigator & {
      keyboard?: { lock?: (keyCodes?: string[]) => Promise<void>; unlock?: () => void };
    }).keyboard;
    try {
      if (document.fullscreenElement === root) {
        try {
          kb?.unlock?.();
        } catch {
          // Ignore keyboard unlock error before exiting fullscreen.
        }
        await document.exitFullscreen();
        return;
      }
      if (document.fullscreenEnabled && typeof root.requestFullscreen === "function") {
        await root.requestFullscreen({ navigationUI: "hide" });
        // Prevent single-tap Escape from accidentally exiting fullscreen in Chromium browsers
        // (Escape continues to close modals/popovers/terminal modes; Option+Cmd+Enter exits cleanly).
        if (typeof kb?.lock === "function") {
          await kb.lock(["Escape"]).catch(() => {});
        }
        return;
      }
    } catch {
      // Browser policies or window state can prevent a fullscreen transition.
    }
    pushToast(uiText("无法切换网页全屏，可使用浏览器菜单中的全屏功能。"), "error");
  }, [pushToast]);

  const notifiedStudioVersion = useRef<string>();
  const notifyStudioUpdate = useCallback((version: string) => {
    if (document.hidden || document.querySelector("dialog[open]") || notifiedStudioVersion.current === version) return;
    notifiedStudioVersion.current = version;
    try {
      const key = "pi-web-notified-studio-version";
      if (sessionStorage.getItem(key) === version) return;
      sessionStorage.setItem(key, version);
    } catch {
      // In restricted browser contexts, deduplicate for the lifetime of the workspace.
    }
    pushToast(uiText("Pi Studio v{0} 已发布，可从侧栏版本号查看更新。", version));
  }, [pushToast]);

  useEffect(() => {
    if (workspaceView !== "config" || configModule) return;
    let active = true;
    void import("./components/config/ConfigWorkspace").then(module => {
      if (active) setConfigModule(module);
    }, () => {
      if (active) {
        setWorkspaceView("chat");
        pushToast(uiText("配置中心加载失败，请重试。"), "error");
      }
    });
    return () => { active = false; };
  }, [workspaceView, configModule, pushToast]);

  // Code-split heavy secondary views out of the initial chat bundle; load immediately on open
  // and warm-prefetch WorkbenchPane during idle time after first chat paint.
  useEffect(() => {
    if (!workbenchEverOpened || workbenchModule) return;
    let active = true;
    setWorkbenchLoadError(false);
    void import("./components/WorkbenchPane")
      .then((m) => {
        if (active) {
          setWorkbenchLoadError(false);
          setWorkbenchModule(m);
        }
      })
      .catch(() => {
        if (active) {
          setWorkbenchLoadError(true);
          pushToast(uiText("加载工作台失败，请重试或刷新页面。"), "error");
        }
      });
    return () => { active = false; };
  }, [workbenchEverOpened, workbenchModule, lazyRetrySeq, pushToast]);

  useEffect(() => {
    const needTerminal = workbenchEverOpened || terminalDockMode === "unpinned" || Boolean(snapshot?.tuiTerminalId);
    if (!needTerminal || terminalModule) return;
    let active = true;
    void import("./components/TerminalPanel")
      .then((m) => { if (active) setTerminalModule(m); })
      .catch(() => {
        if (active && (terminalDockMode === "unpinned" || Boolean(snapshot?.tuiTerminalId))) {
          pushToast(uiText("加载终端面板失败，请刷新页面后重试。"), "error");
        }
      });
    return () => { active = false; };
  }, [workbenchEverOpened, terminalDockMode, snapshot?.tuiTerminalId, terminalModule, lazyRetrySeq, pushToast]);

  useEffect(() => {
    if (!automationsOpen || automationsModule) return;
    let active = true;
    setAutomationsLoadError(false);
    void import("./components/AutomationsModal")
      .then((m) => {
        if (active) {
          setAutomationsLoadError(false);
          setAutomationsModule(m);
        }
      })
      .catch(() => {
        if (active) {
          setAutomationsLoadError(true);
          pushToast(uiText("加载定时任务页面失败，请重试或刷新页面。"), "error");
        }
      });
    return () => { active = false; };
  }, [automationsOpen, automationsModule, lazyRetrySeq, pushToast]);

  useEffect(() => {
    if (!commandPaletteOpen || commandPaletteModule) return;
    let active = true;
    void import("./components/CommandPalette")
      .then((m) => { if (active) setCommandPaletteModule(m); })
      .catch(() => {
        if (active) {
          setCommandPaletteOpen(false);
          pushToast(uiText("加载命令面板失败，请刷新页面后重试。"), "error");
        }
      });
    return () => { active = false; };
  }, [commandPaletteOpen, commandPaletteModule, lazyRetrySeq, pushToast]);

  useEffect(() => {
    if (authState !== "authenticated" || workbenchModule) return;
    let cancelled = false;
    const warm = () => {
      if (cancelled) return;
      void import("./components/WorkbenchPane").then((m) => {
        if (!cancelled) setWorkbenchModule((cur) => cur ?? m);
      }).catch(() => {});
    };
    const idleApi = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleApi.requestIdleCallback === "function") {
      const id = idleApi.requestIdleCallback(warm, { timeout: 2500 });
      return () => {
        cancelled = true;
        idleApi.cancelIdleCallback?.(id);
      };
    }
    const timer = window.setTimeout(warm, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [authState, workbenchModule]);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const t of timers.values()) {
        window.clearTimeout(t);
      }
      timers.clear();
    };
  }, []);

  const hasToasts = toasts.length > 0;
  useLayoutEffect(() => {
    const shell = shellRef.current;
    const stack = toastPopoverRef.current;
    if (!phoneLayout || !hasToasts || !shell || !stack) return;
    const reserve = () => shell.style.setProperty("--notice-space", Math.ceil(stack.getBoundingClientRect().height) + "px");
    reserve();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reserve);
    observer?.observe(stack);
    return () => { observer?.disconnect(); shell.style.removeProperty("--notice-space"); };
  }, [phoneLayout, hasToasts]);

  useEffect(() => {
    const el = toastPopoverRef.current;
    if (!el || typeof el.showPopover !== "function") return;
    const latestId = toasts[toasts.length - 1]?.id || "";
    try {
      if (toasts.length > 0) {
        const isOpen = typeof el.matches === "function" ? el.matches(":popover-open") : false;
        if (!isOpen) {
          el.showPopover();
        } else if (latestId && latestId !== lastPromotedToastIdRef.current && !el.contains(document.activeElement)) {
          // Re-promote above any currently open modal <dialog>
          el.hidePopover();
          el.showPopover();
        }
        if (phoneLayout && latestId !== lastPromotedToastIdRef.current && !el.contains(document.activeElement)) el.scrollTop = el.scrollHeight;
        lastPromotedToastIdRef.current = latestId;
      } else {
        lastPromotedToastIdRef.current = "";
        if (typeof el.matches === "function" && el.matches(":popover-open")) {
          el.hidePopover();
        }
      }
    } catch {
      // Fallback safely to fixed positioning if browser restricts popover API
    }
  }, [toasts, phoneLayout]);

  useEffect(() => {
    setExtensionTitle(null);
    setLightbox(null);
  }, [snapshot?.sessionKey]);

  const currentProjectForTitle = projects.find((p) => p.projectId === currentProjectId);

  useEffect(() => {
    if (automationsOpen) {
      document.title = uiText("定时任务") + " — Pi Studio";
      return;
    }
    if (extensionTitle) {
      document.title = extensionTitle;
      return;
    }
    const projName = snapshot?.projectId === STANDALONE_SCOPE_ID
      ? uiText("无项目会话") : currentProjectForTitle?.name || snapshot?.projectName;
    const sessName = snapshot?.sessionName;
    if (sessName && projName) {
      document.title = `${sessName} · ${projName} — Pi Studio`;
    } else if (projName) {
      document.title = `${projName} — Pi Studio`;
    } else {
      document.title = uiText("Pi Studio · 本地工作台");
    }
  }, [language, automationsOpen, extensionTitle, currentProjectForTitle?.name, snapshot?.projectId, snapshot?.projectName, snapshot?.sessionName]);

  useLayoutEffect(() => {
    applyAppearanceToDocument(appearance, resolveColorScheme(appearance.theme, browserDark, macAppearance?.scheme));
  }, [appearance, browserDark, macAppearance?.scheme]);

  useEffect(() => {
    const storageKeySet = new Set<string>([...APPEARANCE_STORAGE_KEYS, ACTIVE_PROFILES_KEY]);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || storageKeySet.has(e.key)) {
        setAppearanceHistory({ current: readAppearanceState(), past: [] });
      }
    };
    window.addEventListener("storage", onStorage);

    const mq =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onMqChange = (e: MediaQueryListEvent) => {
      setBrowserDark(e.matches);
    };
    mq?.addEventListener("change", onMqChange);

    return () => {
      window.removeEventListener("storage", onStorage);
      mq?.removeEventListener("change", onMqChange);
    };
  }, []);

  const changeAppearance = useCallback((change: (current: AppearanceState) => AppearanceState) => {
    setAppearanceHistory(history => {
      const next = recordAppearance(history, change(history.current));
      if (next !== history) writeAppearanceState(next.current);
      return next;
    });
  }, []);
  const updateAppearance = useCallback((patch: Partial<AppearancePrefs>) => {
    changeAppearance(state => ({ ...state, appearance: { ...state.appearance, ...patch } }));
  }, [changeAppearance]);
  const replaceAppearance = (next: AppearanceState) => changeAppearance(() => next);
  const undoAppearance = appearanceHistory.past.length ? () => {
    setAppearanceHistory(history => {
      const next = undoAppearanceChange(history);
      writeAppearanceState(next.current);
      return next;
    });
  } : undefined;

  const resolvedTheme = resolveColorScheme(appearance.theme, browserDark, macAppearance?.scheme);

  // Isolate workbench open/maximized state per session; migrate when a draft gains its persisted sessionId.
  useLayoutEffect(() => {
    if (!snapshot || !activeSessionWbKey) return;
    const prevSessionKey = prevWbSessionKeyRef.current;
    const prevStorageKey = prevWbStorageKeyRef.current;

    if (prevSessionKey === snapshot.sessionKey) {
      if (prevStorageKey && prevStorageKey !== activeSessionWbKey) {
        migrateSessionWorkbenchState(prevStorageKey, activeSessionWbKey);
        prevWbStorageKeyRef.current = activeSessionWbKey;
      }
      return;
    }

    prevWbSessionKeyRef.current = snapshot.sessionKey;
    prevWbStorageKeyRef.current = activeSessionWbKey;
    workbenchDirtyRef.current = false;

    if (prevSessionKey) {
      setWbOpenReq(null);
      const savedPane = getSessionWorkbenchPane(activeSessionWbKey);
      const nextOpen = savedPane ? savedPane.open : false;
      const nextMax = savedPane ? savedPane.open && savedPane.maximized && !phoneLayout : false;
      if (nextOpen !== workbenchOpen || nextMax !== workbenchMaximized) {
        skipNextWbPersistKeyRef.current = activeSessionWbKey;
        setWorkbenchOpen(nextOpen);
        setWorkbenchMaximized(nextMax);
      }
      return;
    }

    // First session on initial page load: restore saved pane state unless a URL `#wb=...` deep-link overrides it.
    if (!pendingInitialWbRef.current) {
      const savedPane = getSessionWorkbenchPane(activeSessionWbKey);
      if (savedPane) {
        const nextOpen = savedPane.open;
        const nextMax = savedPane.open && savedPane.maximized && !phoneLayout;
        if (nextOpen !== workbenchOpen || nextMax !== workbenchMaximized) {
          skipNextWbPersistKeyRef.current = activeSessionWbKey;
          setWorkbenchOpen(nextOpen);
          setWorkbenchMaximized(nextMax);
        }
      }
    }
  }, [snapshot?.sessionKey, activeSessionWbKey, phoneLayout, setWorkbenchOpen]);

  useEffect(() => {
    if (!activeSessionWbKey) return;
    if (skipNextWbPersistKeyRef.current === activeSessionWbKey) {
      skipNextWbPersistKeyRef.current = "";
      return;
    }
    saveSessionWorkbenchPane(activeSessionWbKey, {
      open: workbenchOpen,
      maximized: workbenchMaximized
    });
  }, [activeSessionWbKey, workbenchOpen, workbenchMaximized]);

  useEffect(() => {
    if (!workbenchOpen || phoneLayout || workspaceView !== "chat") {
      setWorkbenchMaximized(false);
    }
  }, [workbenchOpen, phoneLayout, workspaceView]);

  const toggleWorkbenchMaximize = useCallback(() => {
    if (phoneLayout || workspaceView !== "chat") return;
    if (!workbenchOpen) {
      setWorkbenchOpen(true, { preserveSidebarDrawer: true });
      setWorkbenchMaximized(true);
      return;
    }
    setWorkbenchMaximized((v) => !v);
  }, [phoneLayout, workspaceView, workbenchOpen, setWorkbenchOpen]);

  const toggleSidebar = useCallback(() => {
    if (workbenchMaximized && sidebarOpen && !sidebarIsDrawer &&
        shellRef.current?.querySelector("#workspace-navigation")?.contains(document.activeElement)) {
      shellRef.current?.querySelector<HTMLButtonElement>(".workbench-pane [aria-controls='workspace-navigation']")
        ?.focus({ preventScroll: true });
    }
    setSidebarOpen((open) => !open);
  }, [workbenchMaximized, sidebarOpen, sidebarIsDrawer, setSidebarOpen]);

  const reviewTrigger = useRef<HTMLElement | null>(null);
  const overlayWorkbenchShown = useRef(false);
  useLayoutEffect(() => {
    if (!workbenchOpen && reviewTrigger.current) {
      const prior = reviewTrigger.current;
      reviewTrigger.current = null;
      if (prior.isConnected) {
        prior.focus({ preventScroll: true });
        overlayWorkbenchShown.current = false;
        return;
      }
    }
    const shown = workbenchOverlaysChat && workbenchOpen && Boolean(workbenchModule);
    let focusTarget: string | undefined;
    if (workbenchOpenedFromSummary.current) {
      if (workbenchOpen) {
        focusTarget = ".wb-pane-close";
      } else {
        workbenchOpenedFromSummary.current = false;
        if (document.activeElement === document.body) focusTarget = ".header-summary-trigger";
      }
    } else if (shown !== overlayWorkbenchShown.current) {
      focusTarget = shown ? ".wb-pane-close" : "[aria-controls='workspace-workbench']";
    }
    if (focusTarget) shellRef.current?.querySelector<HTMLElement>(focusTarget)?.focus({ preventScroll: true });
    overlayWorkbenchShown.current = shown;
  }, [workbenchOverlaysChat, workbenchOpen, workbenchModule]);

  const activeTheme = resolveActiveTheme(appearance, resolvedTheme);

  const toggleQuickTheme = useCallback(() => {
    changeAppearance(state => ({
      ...state, appearance: toggleQuickThemePrefs(state.appearance, browserDark, macAppearance?.scheme)
    }));
  }, [changeAppearance, browserDark, macAppearance?.scheme]);

  const handleSelectPalette = useCallback((palette: PaletteId) => {
    changeAppearance(state => {
      const scheme = resolveColorScheme(state.appearance.theme, browserDark, macAppearance?.scheme);
      return { ...state, appearance: selectPalettePrefs(state.appearance, scheme, palette) };
    });
  }, [changeAppearance, browserDark, macAppearance?.scheme]);

  const handleSelectColorScheme = useCallback((theme: ColorSchemePref) => {
    changeAppearance(state => ({
      ...state, appearance: selectColorSchemePrefs(state.appearance, theme, browserDark, macAppearance?.scheme)
    }));
  }, [changeAppearance, browserDark, macAppearance?.scheme]);

  const handleTogglePrismOption = useCallback((key: ThemeFxOptionKey, value: boolean) => {
    changeAppearance(state => ({ ...state, appearance: toggleThemeFxOptionPrefs(state.appearance, key, value) }));
  }, [changeAppearance]);

  const togglePrismSnow = useCallback(() => {
    handleTogglePrismOption("prismSnow", !activeTheme.fx.prismSnow);
  }, [handleTogglePrismOption, activeTheme.fx.prismSnow]);

  // Global keyboard shortcuts (Cmd+B sidebar, Opt+Cmd+B / Cmd+\ workbench, Cmd+J / Ctrl+` terminal, Cmd+K search, Opt+Cmd+N new, Cmd+, settings, Opt+Cmd+T theme, Cmd+/ shortcuts)
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInsideTerminal = Boolean(target?.closest(".terminal-host"));
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      // CSS media queries switch before matchMedia's change event after a resize.
      if (workspaceView === "chat" && workbenchOpen && e.key === "Escape" && !isInsideTerminal &&
          (workbenchOverlaysChat || shellRef.current?.querySelector(".workbench-drawer-scrim")?.getClientRects().length) &&
          !document.querySelector("dialog[open]:not(.askq-dock)") && !target?.matches("input, textarea")) {
        e.preventDefault();
        if (confirmDiscardWorkbenchEdits()) setWorkbenchOpen(false);
        return;
      }
      const action = matchAppShortcut(e, { isInsideTerminal });
      if (!action) return;
      if (
        action !== "show_shortcuts" &&
        action !== "command_palette" &&
        document.querySelector("dialog[open]:not(.navigation-drawer):not(.askq-dock)")
      ) return;

      e.preventDefault();
      if (action === "command_palette") {
        setCommandPaletteOpen((v) => !v);
      } else if (action === "toggle_sidebar") {
        toggleSidebar();
      } else if (action === "toggle_fullscreen") {
        if (!e.repeat) void toggleFullscreen();
      } else if (action === "toggle_workbench") {
        setWorkbenchOpen(!workbenchOpen);
      } else if (action === "maximize_workbench") {
        toggleWorkbenchMaximize();
      } else if (action === "toggle_terminal") {
        if (terminalDockMode === "unpinned") {
          setTerminalMinimized((m) => !m);
        } else {
          if (workbenchOpen && wbTerminalActive) {
            if (confirmDiscardWorkbenchEdits()) setWorkbenchOpen(false);
          } else {
            setWorkbenchOpen(true);
            setWbOpenReq({ type: "terminal", seq: ++wbReqSeqRef.current });
          }
        }
      } else if (action === "focus_search") {
        setSidebarOpen(true);
        setFocusSearchSeq((n) => n + 1);
      } else if (action === "new_session") {
        void handleNewSession();
      } else if (action === "open_settings") {
        if (workspaceView === "config") {
          closeConfigPanel();
        } else {
          openConfigPanel(configPanel);
        }
      } else if (action === "toggle_theme") {
        toggleQuickTheme();
      } else if (action === "show_shortcuts") {
        setShortcutsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phoneLayout, workbenchOverlaysChat, setWorkbenchOpen, toggleSidebar, toggleFullscreen, toggleWorkbenchMaximize, terminalDockMode, workbenchOpen, wbTerminalActive, currentProjectId, sessionScopes, toggleQuickTheme, workspaceView, configPanel, closeConfigPanel]);

  const workbenchDirtyRef = useRef(false);
  const handleWorkbenchDirtyChange = useCallback((dirty: boolean) => {
    workbenchDirtyRef.current = dirty;
  }, []);
  const confirmDiscardWorkbenchEdits = useCallback((): boolean => {
    if (!workbenchDirtyRef.current) return true;
    return window.confirm(uiText("右侧工作台有未保存的文件修改，确定放弃修改并继续吗？"));
  }, []);

  const toggleWorkbench = () => {
    setWorkbenchOpen(!workbenchOpen);
  };

  const refreshAllProjectsAndSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetchProjects();
      setProjects(res.projects);
      setStandalone(res.standalone);
      if (res.sessionsByProject) {
        setSessionsByProject(res.sessionsByProject);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const sessionListRequestsRef = useRef(new Map<string, symbol>());
  const refreshSessionsList = useCallback(async (projectId: string) => {
    if (!projectId) return;
    const request = Symbol();
    const pending = sessionListRequestsRef.current;
    pending.set(projectId, request);
    setLoadingSessions(true);
    try {
      const res = await fetchProjectSessions(projectId);
      if (pending.get(projectId) === request) setSessionsByProject((prev) => ({ ...prev, [projectId]: res.sessions }));
    } catch {
      // ignore transient error
    } finally {
      if (pending.get(projectId) === request) {
        pending.delete(projectId);
        if (!pending.size) setLoadingSessions(false);
      }
    }
  }, []);

  const libraryInvalidations = useRef(new Map<string, { timer: number; active: boolean; archive: boolean }>());
  useEffect(() => () => {
    for (const change of libraryInvalidations.current.values()) window.clearTimeout(change.timer);
    libraryInvalidations.current.clear();
  }, []);
  const scheduleLibraryRefresh = useCallback((projectId: string, active: boolean, archive: boolean, diskEvent: boolean) => {
    const pending = libraryInvalidations.current;
    const previous = pending.get(projectId);
    const flush = (readActive: boolean, readArchive: boolean) => {
      pending.delete(projectId);
      if (readActive) {
        if (projectId) void refreshSessionsList(projectId);
        else void refreshAllProjectsAndSessions();
      }
      if (readArchive && viewedArchiveProjectRef.current && (!projectId || projectId === viewedArchiveProjectRef.current))
        setArchiveRefreshSeq(n => n + 1);
    };
    // The native watcher already batches file events. Deliver CLI-only changes immediately.
    if (diskEvent) {
      if (previous) clearTimeout(previous.timer);
      flush(active || Boolean(previous?.active), archive || Boolean(previous?.archive));
    } else if (previous) {
      previous.active ||= active;
      previous.archive ||= archive;
    } else {
      const change = { active, archive, timer: 0 };
      change.timer = window.setTimeout(() => flush(change.active, change.archive), 220);
      pending.set(projectId, change);
    }
  }, [refreshSessionsList, refreshAllProjectsAndSessions]);

  const openProjectForTab = useCallback((project: RegisteredProject, preview = false) => {
    const draftKeysByFolder: Record<string, string> = {};
    for (const folder of project.folders) {
      const folderKey = JSON.stringify([project.projectId, folder.path]);
      let key = unfinishedByFolder.current.get(folderKey);
      try { key ??= sessionStorage.getItem("pi-studio:unfinished:" + folderKey) ?? undefined; } catch { /* optional */ }
      if (key) draftKeysByFolder[folder.folderId] = key;
    }
    return openProjectDefault(project.projectId, draftKeysByFolder, preview);
  }, []);

  const applyPendingWorkbenchRoute = useCallback(
    (
      pending: { wb: WorkbenchRouteTab; wbFolder?: string; wbFile?: string; wbExternal?: string },
      proj?: RegisteredProject
    ) => {
      if (pending.wb === "file" && pending.wbExternal) {
        setWorkbenchOpen(true);
        setWbOpenReq({
          type: "external-file",
          absPath: pending.wbExternal,
          seq: ++wbReqSeqRef.current
        });
        return;
      }
      if (pending.wb === "file" && pending.wbFolder && pending.wbFile && proj) {
        const folderExists = proj.folders.some((f) => f.folderId === pending.wbFolder);
        if (folderExists) {
          setWorkbenchOpen(true);
          setWbOpenReq({
            type: "file",
            projectId: proj.projectId,
            folderId: pending.wbFolder,
            relPath: pending.wbFile,
            seq: ++wbReqSeqRef.current
          });
        }
        return;
      }
      if (pending.wb === "files" || pending.wb === "changes" || pending.wb === "terminal" || pending.wb === "tasks" || pending.wb === "preview") {
        setWorkbenchOpen(true);
        setWbOpenReq({ type: pending.wb, seq: ++wbReqSeqRef.current });
      } else if (pending.wb === "overview") {
        setWbOpenReq({ type: "overview", seq: ++wbReqSeqRef.current });
      }
    },
    [setWorkbenchOpen]
  );

  const showSession = useCallback((next: SessionSnapshot) => {
    if (displayedSessionKey.current !== next.sessionKey) removedSessionKey.current = "";
    displayedSessionKey.current = next.sessionKey;
    setCurrentProjectId(next.projectId);
    setSnapshot(current => current?.sessionKey === next.sessionKey ? applySessionSnapshot(current, next) : next);
  }, []);

  const loadWorkspace = useCallback(
    async ({ projectId, session: preferredSession, requireSession }: WorkspaceLoadTarget) => {
      // Open the target without waiting for every other project's JSONL directory.
      const res = await fetchProjects({ firstProject: projectId || "__first__" });
      setProjects(res.projects);
      setStandalone(res.standalone);
      if (res.sessionsByProject) {
        setSessionsByProject(res.sessionsByProject);
      }
      const requestedProject = projectId === STANDALONE_SCOPE_ID ? res.standalone
        : res.projects.find(project => project.projectId === projectId);
      const missingRequestedProject = Boolean(projectId && !requestedProject);
      const target = requestedProject ?? res.projects[0] ?? res.standalone;
      if (!target) {
        if (requireSession) throw new Error(uiText("恢复会话失败"));
        setCurrentProjectId("");
        setSnapshot(null);
        return;
      }

      // Only cold opens are guaranteed to attach a new socket. Search jumps,
      // active tab navigation and explicit resyncs always request full history.
      const preview = !sessionView.getWorkspace();
      let openedSnapshot: SessionSnapshot | null = null;
      let fellBackFromMissingSession = false;
      if (preferredSession && !missingRequestedProject) {
        const list = res.sessionsByProject?.[target.projectId] ?? [];
        const match = list.find(
          (s) =>
            s.sessionId === preferredSession ||
            s.activeSessionKey === preferredSession ||
            s.filePath === preferredSession
        );
        const isDetachedMatch = Boolean(match?.detached);
        let resumeError: unknown;
        if (match && !isDetachedMatch) {
          try {
            const resumed = await resumeProjectSession(target.projectId, match, preview);
            openedSnapshot = resumed.snapshot;
          } catch (err) {
            resumeError = err;
          }
        }
        if (!openedSnapshot && !isDetachedMatch && preferredSession.includes(":")) {
          try {
            const fetched = await fetchSessionSnapshot(preferredSession, undefined, preview);
            if (fetched.snapshot.projectId === target.projectId) {
              openedSnapshot = fetched.snapshot;
            }
          } catch (err) {
            resumeError ??= err;
          }
        }
        if (!openedSnapshot && !isDetachedMatch && requireSession) {
          if (match) throw resumeError ?? new Error(uiText("恢复会话失败"));
          // A saved ID or file path can be resumed even when it isn't in the initial list.
          try {
            openedSnapshot = (await resumeProjectSession(target.projectId, preferredSession, preview)).snapshot;
          } catch (err) {
            if (err instanceof ApiError && err.status === 404 && !err.isRouteNotFound) {
              fellBackFromMissingSession = true;
            } else {
              throw err;
            }
          }
        }
      }

      if (!openedSnapshot) {
        const opened = await openProjectForTab(target, preview);
        openedSnapshot = opened.snapshot;
      }
      showSession(openedSnapshot);
      if (missingRequestedProject && requireSession) {
        pushToast(uiText("原项目已移除，已为你打开当前可用项目"), "info");
      } else if (fellBackFromMissingSession) {
        pushToast(uiText("原会话已不存在或已归档，已为你打开当前项目"), "info");
      }
      if (!res.sessionsByProject) void refreshSessionsList(target.projectId);
      const remaining = [...res.projects, ...(res.standalone ? [res.standalone] : [])]
        .filter(p => !res.sessionsByProject?.[p.projectId] && p.projectId !== target.projectId);
      if (remaining.length) {
        void (async () => {
          await new Promise(resolve => setTimeout(resolve, 0));
          for (let i = 0; i < remaining.length; i += 3) {
            await Promise.all(remaining.slice(i, i + 3).map(p => refreshSessionsList(p.projectId)));
          }
        })();
      }

      const pendingWb = pendingInitialWbRef.current;
      if (pendingWb) {
        pendingInitialWbRef.current = null;
        applyPendingWorkbenchRoute(pendingWb, target);
      }
    },
    [openProjectForTab, showSession, pushToast, refreshSessionsList, applyPendingWorkbenchRoute]
  );

  const loadInitialWorkspace = useCallback(
    async (target: WorkspaceLoadTarget, isCancelled?: () => boolean) => {
      setWorkspaceLoadFailure(undefined);
      try {
        await loadWorkspace(target);
      } catch (err) {
        if (isCancelled?.()) return;
        setWorkspaceLoadFailure({
          target,
          message: err instanceof Error ? serverText(err.message) : uiText("打开项目或恢复会话失败，请检查项目目录后重试。")
        });
      }
    },
    [loadWorkspace]
  );

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      const { route, authCode } = parseStudioLocation(window.location);
      const savedChat = (route.view === "config" || route.view === "automations") ? lastChatRouteRef.current : null;
      const targetProjId = route.projectId || savedChat?.projectId;
      const targetSessionId = route.session || savedChat?.session;
      const rememberBootIdentity = ({ buildId, instanceId }: { buildId?: string; instanceId?: string }) => {
        if (buildId && !bootBuildIdRef.current) bootBuildIdRef.current = buildId;
        if (instanceId && !bootInstanceIdRef.current) bootInstanceIdRef.current = instanceId;
      };
      const openAuthenticatedWorkspace = (projectId = targetProjId) => {
        setAuthState("authenticated");
        if (route.view === "config") {
          void fetchModelConfig(false)
            .then((cfg) => {
              if (!cancelled) setGlobalAvailableModels(cfg.availableModels);
            })
            .catch(() => {});
        }
        return loadInitialWorkspace({ projectId, session: targetSessionId, requireSession: Boolean(route.session) }, () => cancelled);
      };

      let handoffError: string | undefined;
      if (authCode) {
        history.replaceState(null, "", serializeStudioLocation(route));
        let exchanged: Awaited<ReturnType<typeof exchangeAuthCode>> | undefined;
        try {
          exchanged = await exchangeAuthCode(authCode);
        } catch (err) {
          handoffError = err instanceof Error ? err.message : uiText("一次性授权码无效或已过期");
        }
        if (cancelled) return;
        if (exchanged) {
          void checkAuthSession()
            .then((status) => { if (!cancelled) rememberBootIdentity(status); })
            .catch(() => {});
          await openAuthenticatedWorkspace(targetProjId || exchanged.projectId);
          return;
        }
      }

      if (route.view === "config" && !window.location.pathname.startsWith("/settings")) {
        // Canonicalize legacy `/#view=config&panel=...` links immediately to `/settings/<panel>`
        syncLocationRoute(route, "replace");
      }

      // Both cookie startup paths must wait out a daemon restart before loading the workspace.
      const bootDeadline = Date.now() + 6_000;
      let bootStatus: Awaited<ReturnType<typeof checkAuthSession>> | undefined;
      while (!cancelled) {
        const status = await checkAuthSession(AbortSignal.timeout(2_000)).catch(() => undefined);
        if (cancelled) return;
        if (status && !status.stopping) {
          bootStatus = status;
          break;
        }
        if (Date.now() >= bootDeadline) {
          setAuthState("authenticated");
          setServiceStopped(true);
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 450));
      }
      if (!bootStatus) return;

      rememberBootIdentity(bootStatus);
      setStaleService({
        detected: Boolean(bootStatus.staleBuild),
        canRestart: Boolean(bootStatus.canRestart)
      });
      if (!bootStatus.authenticated) {
        setAuthError(handoffError);
        setAuthState("unauthenticated");
        return;
      }
      await openAuthenticatedWorkspace();
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [loadInitialWorkspace]);

  useEffect(() => {
    serviceReconnectingRef.current = serviceReconnectMode !== "idle";
  }, [serviceReconnectMode]);

  useEffect(() => {
    setApiErrorListeners({
      onRouteNotFound: () => {
        setStaleService((prev) => ({ detected: true, canRestart: prev.canRestart }));
      },
      onUnauthorized: () => {
        if (restartingRef.current || serviceReconnectingRef.current || serviceStopped) return;
        void checkAuthSession()
          .then((st) => {
            setStaleService({
              detected: Boolean(st.staleBuild),
              canRestart: Boolean(st.canRestart)
            });
            if (!st.authenticated && !restartingRef.current && !serviceReconnectingRef.current) {
              setAuthError(uiText("本地后台服务已重启或会话已失效，请在终端运行 piw 或输入新配对码重新连接。"));
              setAuthState("unauthenticated");
            }
          })
          .catch(() => {});
      }
    });
    return () => setApiErrorListeners({});
  }, [serviceStopped]);

  useEffect(() => {
    if (authState !== "authenticated" || serviceStopped || serviceReconnectMode !== "idle") return;
    const onFocus = () => {
      if (restartingRef.current || serviceReconnectingRef.current) return;
      void checkAuthSession(AbortSignal.timeout(2_000))
        .then((st) => {
          if (
            st.authenticated &&
            st.buildId &&
            bootBuildIdRef.current &&
            st.buildId !== bootBuildIdRef.current &&
            !isStreamingRef.current
          ) {
            window.location.reload();
            return;
          }
          setStaleService({
            detected: Boolean(st.staleBuild),
            canRestart: Boolean(st.canRestart)
          });
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [authState, serviceStopped, serviceReconnectMode]);

  // Automatic reconnect & reload when the daemon restarts (CLI `piw restart`, rebuild, or another tab).
  useEffect(() => {
    if (serviceReconnectMode === "idle") return;
    let cancelled = false;
    const startedAt = Date.now();
    const graceMs = serviceReconnectMode === "restarting" ? 25_000 : 5_000;
    const deadline = startedAt + graceMs;
    const oldInstanceId = bootInstanceIdRef.current;

    const run = async () => {
      // Brief pause so we don't hit the old daemon while it is still tearing down its socket.
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      while (!cancelled && Date.now() < deadline) {
        try {
          const st = await checkAuthSession(AbortSignal.timeout(2_000));
          if (cancelled) return;
          // Ignore responses from the old daemon while it is still draining Pi RPCs (up to 3s+).
          const isOldOrStopping =
            Boolean(st.stopping) ||
            (Boolean(oldInstanceId) && Boolean(st.instanceId) && st.instanceId === oldInstanceId);
          if (isOldOrStopping) {
            await new Promise((resolve) => window.setTimeout(resolve, 600));
            continue;
          }
          if (st.authenticated) {
            window.location.reload();
            return;
          }
          // Confirmed response from a new non-stopping daemon that does not recognize our cookie.
          setServiceReconnectMode("idle");
          setAuthError(uiText("本地后台服务已重启，请重新配对以继续访问。"));
          setAuthState("unauthenticated");
          return;
        } catch {
          // Daemon not accepting connections yet; keep polling until deadline.
        }
        await new Promise((resolve) => window.setTimeout(resolve, 600));
      }
      if (!cancelled) {
        setServiceReconnectMode("idle");
        setServiceStopped(true);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [serviceReconnectMode]);

  // Even on the stopped screen, gently watch for the daemon to come back and auto-reload this tab.
  useEffect(() => {
    if (!serviceStopped) return;
    let cancelled = false;
    let probing = false;

    const probe = async () => {
      if (cancelled || probing) return;
      probing = true;
      try {
        const st = await checkAuthSession(AbortSignal.timeout(2_000));
        if (cancelled || st.stopping) return;
        if (st.authenticated) {
          window.location.reload();
          return;
        }
        setServiceStopped(false);
        setAuthState("unauthenticated");
      } catch {
        // Still stopped; wait for next probe.
      } finally {
        probing = false;
      }
    };

    const timer = window.setInterval(() => {
      if (!isUiBackgrounded()) {
        void probe();
      }
    }, 3_000);
    const onWake = () => {
      if (!isUiBackgrounded()) void probe();
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [serviceStopped]);

  useEffect(() => {
    if (authState !== "authenticated" || serviceStopped) return;
    void refreshQuotas(false);
    const timer = window.setInterval(() => {
      if (!isUiBackgrounded() && !restartingRef.current) {
        void refreshQuotas(false);
      }
    }, 3 * 60_000);
    return () => window.clearInterval(timer);
  }, [authState, serviceStopped, refreshQuotas]);

  useEffect(() => {
    const isNowStreaming = Boolean(snapshot?.isStreaming);
    isStreamingRef.current = isNowStreaming;
    if (prevStreamingRef.current && !isNowStreaming && authState === "authenticated") {
      void refreshQuotas(false);
    }
    prevStreamingRef.current = isNowStreaming;
  }, [snapshot?.isStreaming, authState, refreshQuotas]);

  const activeSessionKey = snapshot?.sessionKey || "";
  useLayoutEffect(() => {
    setCheckpointTarget(target => target && (target.sessionKey !== activeSessionKey || workspaceView !== "chat") ? null : target);
  }, [activeSessionKey, workspaceView]);
  const pendingHistory = snapshot?.pendingHistory;
  useEffect(() => {
    if (!pendingHistory || !activeSessionKey || serviceStopped) return;
    const abort = new AbortController();
    // A disconnected socket must not leave the transcript permanently incomplete.
    const timer = window.setTimeout(async () => {
      try {
        const {snapshot:full} = await fetchSessionSnapshot(activeSessionKey,abort.signal);
        if (!abort.signal.aborted) setSnapshot(current => current?.pendingHistory ? applySessionSnapshot(current,full) : current);
      } catch {
        if (!abort.signal.aborted) pushToast(uiText("较早的对话加载失败，将在重新连接后恢复。"),"error");
      }
    }, 5000);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [activeSessionKey,pendingHistory,serviceStopped,pushToast,setSnapshot]);
  const draftFolder = snapshot ? JSON.stringify([snapshot.projectId, snapshot.cwd]) : "";
  const hasTurns = Boolean(snapshot?.turns.length);
  useLayoutEffect(() => {
    if (!draftFolder) return;
    const drafts = unfinishedByFolder.current;
    if (!hasTurns) drafts.set(draftFolder, activeSessionKey);
    else if (drafts.get(draftFolder) === activeSessionKey) drafts.delete(draftFolder);
    try {
      const storageKey = "pi-studio:unfinished:" + draftFolder;
      if (!hasTurns) sessionStorage.setItem(storageKey, activeSessionKey);
      else if (sessionStorage.getItem(storageKey) === activeSessionKey) sessionStorage.removeItem(storageKey);
    } catch { /* optional */ }
  }, [activeSessionKey, draftFolder, hasTurns]);

  const acceptSessionSnapshot = useCallback((next: SessionSnapshot) => {
    setSnapshot((current) => applySessionSnapshot(current, next));
  }, []);

  const syncModelConfig = useCallback((payload?: ModelConfigPayload) => {
    const apply = (next: ModelConfigPayload) => {
      setGlobalAvailableModels(next.availableModels);
      setSnapshot((prev) => prev ? {
        ...prev,
        enabledModels: next.settings.enabledModels,
        availableModels: next.availableModels
      } : prev);
    };
    if (payload) apply(payload);
    else void fetchModelConfig().then(apply).catch(() => {});
  }, [setSnapshot]);

  const handleOnboardingModelsReady = useCallback(async (): Promise<boolean> => {
    let foundModels = false;
    try {
      const cfg = await fetchModelConfig(true);
      syncModelConfig(cfg);
      if (cfg.availableModels.length > 0) foundModels = true;
    } catch { /* ignore */ }
    const sk = activeSessionKeyForOnboardingRef.current;
    if (sk) {
      try {
        const nextSnap = await fetchSessionSnapshot(sk);
        acceptSessionSnapshot(nextSnap.snapshot);
        if (nextSnap.snapshot.availableModels.length > 0) foundModels = true;
      } catch { /* ignore */ }
    }
    if (foundModels) {
      void refreshQuotas(true);
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(".composer-editor[contenteditable='plaintext-only']")?.focus();
      });
    }
    return foundModels;
  }, [syncModelConfig, acceptSessionSnapshot, refreshQuotas]);

  useEffect(() => {
    if (!snapshot) return;
    const hasRealModel = Boolean(
      snapshot.model &&
      snapshot.model.id &&
      snapshot.model.id !== "unknown" &&
      snapshot.model.provider &&
      snapshot.model.provider !== "unknown"
    );
    const hasZero =
      snapshot.processState === "ready" &&
      snapshot.availableModels.length === 0 &&
      !hasRealModel &&
      globalAvailableModels.length === 0;
    const showing =
      hasZero &&
      !onboardingDismissed &&
      snapshot.turns.length === 0 &&
      !snapshot.tuiTerminalId;
    if (showing) {
      wasShowingOnboardingRef.current = true;
    } else if (wasShowingOnboardingRef.current && !hasZero && snapshot.processState === "ready") {
      wasShowingOnboardingRef.current = false;
      void refreshQuotas(true);
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(".composer-editor[contenteditable='plaintext-only']")?.focus();
      });
    }
  }, [snapshot, globalAvailableModels, onboardingDismissed, refreshQuotas]);

  useEffect(() => {
    if (authState !== "authenticated" || serviceStopped) return;
    const wsSessionKey = activeSessionKey || "__global__";

    let reconnecting = false;
    const connection = new AbortController();
    let checkingSession = false;
    const reminders = waitingReminders();
    const disconnect = connectSessionWs(wsSessionKey, {
      initialHistory: Boolean(sessionView.getWorkspace()?.pendingHistory),
      currentSnapshot: sessionView.getSnapshot,
      onConnectionChange: (st) => {
        setConnectionState(st);
        if (st !== "connected") reminders.clear();
        if (st === "connected" && reconnecting) {
          reconnecting = false;
          void checkAuthSession(AbortSignal.timeout(2_000))
            .then((authStatus) => {
              if (
                authStatus.authenticated &&
                authStatus.buildId &&
                bootBuildIdRef.current &&
                authStatus.buildId !== bootBuildIdRef.current &&
                !isStreamingRef.current
              ) {
                window.location.reload();
                return;
              }
              setStaleService({
                detected: Boolean(authStatus.staleBuild),
                canRestart: Boolean(authStatus.canRestart)
              });
            })
            .catch(() => {});
          void refreshAllProjectsAndSessions();
          if (viewedArchiveProjectRef.current) setArchiveRefreshSeq((n) => n + 1);
        } else if (st === "disconnected") {
          reconnecting = true;
          if (restartingRef.current || serviceReconnectingRef.current || checkingSession || wsSessionKey === "__global__") return;
          checkingSession = true;
          // The socket cannot reconnect if another tab removed the viewed chat.
          const signal = AbortSignal.any([connection.signal, AbortSignal.timeout(4000)]);
          void fetchSessionSnapshot(wsSessionKey, signal, true).catch(async (error: unknown) => {
            if (!restartingRef.current && !serviceReconnectingRef.current && !connection.signal.aborted && error instanceof ApiError && error.status === 404 && !error.isRouteNotFound) {
              // If the daemon restarted while this tab missed `service_stopping`, runtime keys reset
              // while the saved JSONL session still exists — reload instead of replacing it with a draft.
              const authStatus = await checkAuthSession(AbortSignal.timeout(2_000)).catch(() => null);
              if (
                authStatus &&
                (authStatus.stopping ||
                  (authStatus.instanceId &&
                    bootInstanceIdRef.current &&
                    authStatus.instanceId !== bootInstanceIdRef.current))
              ) {
                if (authStatus.stopping) {
                  setServiceReconnectMode("restarting");
                } else if (authStatus.authenticated) {
                  window.location.reload();
                }
                return;
              }
              disconnect();
              leaveRemovedSession(wsSessionKey, currentProjectId);
            }
          }).finally(() => {
            checkingSession = false;
          });
        }
      },
      onMessage: (msg: WsServerMessage) => {
        if (msg.type === "pong") return;
        if (msg.type === "service_stopping") {
          setConnectionState("disconnected");
          if (restartingRef.current) return;
          // Give daemon restarts (CLI `piw restart`, rebuild, or restart from another tab) a grace
          // window to auto-reconnect and reload before showing the stopped card.
          setServiceReconnectMode((prev) =>
            prev === "restarting" ? "restarting" : msg.restarting ? "restarting" : "probing"
          );
          return;
        }
        if (msg.type === "session_closed") {
          disconnect();
          leaveRemovedSession(msg.sessionKey, currentProjectId);
          return;
        }
        if (msg.type === "sessions_changed") {
          scheduleLibraryRefresh(msg.projectId ?? "", !msg.locations || msg.locations.includes("active"),
            !msg.locations || msg.locations.some(location => location !== "active"), Boolean(msg.locations));
          return;
        }
        if (msg.type === "session_ui_state_updated") {
          setSessionUiState(msg.state);
          return;
        }
        if (msg.type === "git_status_updated") {
          if (msg.projectId === currentProjectId) {
            setGitRefreshSeq((n) => n + 1);
          }
          return;
        }
        if (msg.type === "automations_updated") {
          setAutomationsRefreshSeq((n) => n + 1);
          void fetchAutomations()
            .then((res) => setActiveAutomationRuns(res.activeRunCount))
            .catch(() => {});
          return;
        }
        if (msg.type === "worktree_updated") {
          void fetchProjectWorktrees(msg.projectId)
            .then((res) => setWorktreesByProject((prev) => ({ ...prev, [msg.projectId]: res.worktrees })))
            .catch(() => {});
          if (msg.projectId === currentProjectId) {
            setGitRefreshSeq((n) => n + 1);
          }
          return;
        }
        if (msg.type === "task_board_updated") {
          setTaskBoardRefreshSeq((n) => n + 1);
          return;
        }
        if (msg.type === "config_updated") {
          const resource = msg.resource || "all";
          const all = resource === "all";
          setConfigRevision((n) => n + 1);
          setLastConfigResource(resource);
          if (all || MODEL_CONFIG_RESOURCES.has(resource) || (resource === "settings" && msg.source === "external")) {
            syncModelConfig();
          }
          if (all || QUOTA_CONFIG_RESOURCES.has(resource)) void refreshQuotas();
          if (
            all ||
            resource === "trust" ||
            (msg.scope === "project" && (resource === "settings" || PROJECT_TRUST_RESOURCES.has(resource)))
          ) {
            void fetchProjects({ includeSessions: false }).then(({ projects }) => setProjects(projects)).catch(() => {});
            const activeKey = displayedSessionKey.current;
            if (activeKey && (all || resource === "trust")) {
              void fetchSessionSnapshot(activeKey).then((res) => acceptSessionSnapshot(res.snapshot)).catch(() => {});
            }
          }
          return;
        }
        if (msg.type === "subagent_update") {
          sessionView.applyEvent(msg);
          setSubagentUpdateSeq((n) => n + 1);
          return;
        }
        if (msg.type === "session_status") {
          if (msg.activeStatus === "waiting_input") {
            reminders.schedule(msg.sessionKey, () => {
              if (msg.sessionKey !== displayedSessionKey.current) void handleResumeSession(msg.projectId,msg.sessionId);
            });
          } else reminders.cancel(msg.sessionKey);
          setSessionsByProject((current) => {
            const sessions = current[msg.projectId];
            const matches = (session: HistoricalSessionMeta) => msg.sessionFile
              ? session.filePath === msg.sessionFile : session.activeSessionKey === msg.sessionKey;
            if (!sessions?.some(matches)) return current;
            return { ...current, [msg.projectId]: sessions.map(session => matches(session)
              ? { ...session, isActiveInWeb: msg.isActiveInWeb, isLoaded: msg.isLoaded, canUnload: msg.canUnload,
                  activeStatus: msg.activeStatus, activeSessionKey: msg.sessionKey }
              : session) };
          });
          return;
        }
        if (msg.type === "task_finished") {
          reminders.cancel(msg.sessionKey);
          if (msg.sessionKey !== activeSessionKey) void refreshSessionsList(msg.projectId);
          notifyTask(msg, () => {
            if (msg.sessionKey !== displayedSessionKey.current && msg.sessionId) {
              void handleResumeSession(msg.projectId, msg.sessionId);
            }
          });
          return;
        }
        sessionView.applyEvent(msg);
        if (
          msg.type === "state_patch" &&
          (msg.patch.isStreaming === false || msg.patch.sessionName !== undefined) &&
          currentProjectId
        ) {
          void refreshSessionsList(currentProjectId);
        } else if (msg.type === "extension_ui") {
          if (msg.action === "notify") {
            const p = msg.payload as unknown as ExtensionNotification;
            pushToast(serverText(p.message), p.notifyType);
          } else if (msg.action === "setTitle" && msg.sessionKey === activeSessionKey) {
            const title = String(msg.payload.title || "").trim();
            setExtensionTitle(title || null);
          } else if (msg.action === "set_editor_text") {
            const seq = ++draftSeqRef.current;
            setExternalDraft({
              sessionKey: msg.sessionKey,
              text: String(msg.payload.text || ""),
              seq,
              onApplied: () => setExternalDraft((current) => (current?.seq === seq ? null : current))
            });
          }
        } else if (msg.type === "process_crashed") {
          pushToast(msg.message, "error");
        }
      }
    });

    return () => {
      reminders.clear();
      connection.abort();
      disconnect();
    };
  }, [authState, activeSessionKey, serviceStopped, currentProjectId, pushToast, refreshAllProjectsAndSessions, refreshSessionsList, refreshQuotas, syncModelConfig, scheduleLibraryRefresh]);

  const handleManualExchange = async (code: string) => {
    const res = await exchangeAuthCode(code);
    setAuthState("authenticated");
    setAuthError(undefined);
    const { route } = parseStudioLocation(window.location);
    if (route.view === "config") {
      void fetchModelConfig(false)
        .then((cfg) => setGlobalAvailableModels(cfg.availableModels))
        .catch(() => {});
    }
    const savedChat = (route.view === "config" || route.view === "automations") ? lastChatRouteRef.current : null;
    await loadInitialWorkspace({
      projectId: route.projectId || savedChat?.projectId || res.projectId,
      session: route.session || savedChat?.session,
      requireSession: Boolean(route.session)
    });
  };

  const returnToConversation = useCallback(() => {
    closeDrawer();
    hashSyncModeRef.current = "push";
    setWorkspaceView("chat");
    if (phoneLayout) setWorkbenchOpen(false);
  }, [closeDrawer, phoneLayout, setWorkbenchOpen]);

  const navigateToSession = async (
    projectId: string,
    open: () => Promise<{ snapshot: SessionSnapshot }>,
    errorMessage: string,
    hit?: SessionTextMatch,
    beforeShow?: (next: SessionSnapshot) => void
  ) => {
    if (!confirmDiscardWorkbenchEdits()) return;
    const seq = ++navigationSeqRef.current;
    try {
      const { snapshot: next } = await open();
      if (seq !== navigationSeqRef.current) return;
      beforeShow?.(next);
      hashSyncModeRef.current = "push";
      showSession(next);
      if (hit) {
        const users = next.turns.filter(t => !t.userMessage.kind || t.userMessage.kind === "user");
        const contains = (t: (typeof users)[number]) => (hit.role === "user" ? t.userMessage.text : t.assistantText).includes(hit.excerpt);
        const target = users.find(t => t.userMessage.timestamp === hit.userTimestamp && contains(t))
          ?? (users[hit.userOrdinal] && contains(users[hit.userOrdinal]!) ? users[hit.userOrdinal] : users.find(contains));
        if (target) setSearchJump({ sessionKey: next.sessionKey, turnId: target.id });
        else pushToast(uiText("此命中不在当前可见的会话分支中。"), "info");
      } else setSearchJump(null);
      returnToConversation();
      await refreshSessionsList(projectId);
    } catch (err) {
      if (seq === navigationSeqRef.current) {
        pushToast(err instanceof Error ? err.message : errorMessage, "error");
      }
    }
  };

  const handleSelectProject = (projectId: string) => {
    if (projectId === currentProjectId && snapshot) {
      navigationSeqRef.current++;
      returnToConversation();
      return;
    }
    const project = sessionScopes.find(item => item.projectId === projectId);
    if (project) return navigateToSession(projectId, () => openProjectForTab(project), uiText("打开项目失败"));
  };

  useEffect(() => {
    if (!isDesktopApp()) return;
    return listenDesktopNavigate((projectId) => {
      void loadWorkspace({ projectId, requireSession: false });
    });
  }, [loadWorkspace]);

  const handleNewSession = async (projectId = currentProjectId, folderId?: string, moveInput?: (target: SessionSnapshot) => void) => {
    const project = sessionScopes.find((p) => p.projectId === projectId);
    if (!project) return;
    const cwd = folderId ? project.folders.find((f) => f.folderId === folderId)?.path : project.cwd;
    const previous = unfinishedByFolder.current.get(JSON.stringify([projectId, cwd]));
    await navigateToSession(projectId, () => createNewSession(projectId, folderId, previous), uiText("新建会话失败"),
      undefined, moveInput);
  };

  const [searchJump, setSearchJump] = useState<{ sessionKey: string; turnId: string; checks?: boolean } | null>(null);
  const confirmReconnect = (session: HistoricalSessionMeta) =>
    window.confirm(uiText("要重新关联原目录吗？\n{0}\n\n此项目将重新获得该目录的访问权限，默认主目录保持不变。", session.cwd));

  const reconnectFolder = async (projectId: string, session: HistoricalSessionMeta) => {
    const { project } = await addProjectFolder(projectId, session.cwd, false, true);
    setProjects(prev => prev.map(p => p.projectId === projectId ? project : p));
    await refreshSessionsList(projectId);
    setWorkspaceRefreshSeq(n => n + 1);
    setArchiveRefreshSeq(n => n + 1);
  };

  const handleResumeSession = async (projectId: string, session: string | HistoricalSessionMeta, hit?: SessionTextMatch) => {
    const detached = typeof session !== "string" && session.detached ? session : undefined;
    if (detached && !confirmReconnect(detached)) return;
    await navigateToSession(projectId, async () => {
      if (detached) await reconnectFolder(projectId, detached);
      return resumeProjectSession(projectId, session);
    }, uiText("恢复会话失败"), hit);
  };

  const leaveRemovedPromiseRef = useRef<{ sessionKey: string; promise: Promise<void> } | null>(null);
  const leaveRemovedSession = (sessionKey: string, projectId: string, folderId?: string): Promise<void> => {
    if (displayedSessionKey.current !== sessionKey) return Promise.resolve();
    if (removedSessionKey.current === sessionKey) {
      return leaveRemovedPromiseRef.current?.sessionKey === sessionKey
        ? leaveRemovedPromiseRef.current.promise
        : Promise.resolve();
    }
    removedSessionKey.current = sessionKey;
    const promise = handleNewSession(projectId, folderId).finally(() => {
      if (leaveRemovedPromiseRef.current?.sessionKey === sessionKey) {
        leaveRemovedPromiseRef.current = null;
      }
    });
    leaveRemovedPromiseRef.current = { sessionKey, promise };
    return promise;
  };

  const handleSessionMoved = (projectId: string, session: HistoricalSessionMeta, from: SessionLocation) => {
    if (connectionState !== "connected") void refreshSessionsList(projectId);
    if (from === "active") setSessionsByProject(prev => ({
      ...prev, [projectId]: (prev[projectId] ?? []).filter(item => item.filePath !== session.filePath)
    }));
    if (from === "archive") {
      setToasts((prev) => prev.filter(({ archivedChat }) => !archivedChat
        || archivedChat.project.projectId !== projectId
        || archivedChat.session.folderId !== session.folderId
        || archivedChat.session.fileName !== session.fileName));
    }
    if (from === "active" && snapshot?.projectId === projectId
      && (snapshot.sessionFile ? snapshot.sessionFile === session.filePath : snapshot.sessionId === session.sessionId)) {
      leaveRemovedSession(snapshot.sessionKey, projectId, session.folderId);
    }
  };

  const handleSessionsBatchMoved = (
    projectId: string,
    movedSessions: HistoricalSessionMeta[],
    from: SessionLocation
  ) => {
    if (movedSessions.length === 0) return;
    if (connectionState !== "connected") void refreshSessionsList(projectId);
    const movedPaths = new Set(movedSessions.map((item) => item.filePath));
    if (from === "active") {
      setSessionsByProject((prev) => ({
        ...prev,
        [projectId]: (prev[projectId] ?? []).filter((item) => !movedPaths.has(item.filePath))
      }));
    }
    if (from === "active" && snapshot?.projectId === projectId) {
      const removedCurrent = movedSessions.find((session) =>
        snapshot.sessionFile ? snapshot.sessionFile === session.filePath : snapshot.sessionId === session.sessionId
      );
      if (removedCurrent) {
        leaveRemovedSession(snapshot.sessionKey, projectId, removedCurrent.folderId);
      }
    }
  };

  const handleBatchSessionAction = async (
    project: RegisteredProject,
    sessions: HistoricalSessionMeta[],
    action: "archive" | "delete",
    pinnedPaths: ReadonlySet<string>,
    onDone?: () => void
  ): Promise<boolean> => {
    if (sessions.length === 0) return false;
    if (action === "delete") {
      setBatchDeleteDialog({ project, sessions, pinnedPaths, from: "active", onDone });
      return false;
    }
    try {
      const result = await manageSessionsBatch(project.projectId, sessions, "active", "archive");
      const okKeys = new Set(result.succeeded.map((item) => `${item.folderId}\0${item.sessionId}\0${item.fileName}`));
      const moved = sessions.filter((s) => okKeys.has(`${s.folderId}\0${s.sessionId}\0${s.fileName}`));
      handleSessionsBatchMoved(project.projectId, moved, "active");
      if (connectionState !== "connected") setArchiveRefreshSeq((n) => n + 1);
      if (result.succeeded.length > 0 && result.failed.length === 0) {
        pushToast(uiText("已归档 {0} 条会话", result.succeeded.length), "info");
        return true;
      }
      if (result.succeeded.length > 0) {
        pushToast(
          uiText("已归档 {0} 条会话，{1} 条已跳过（{2}）", result.succeeded.length, result.failed.length, result.failed[0]!.error),
          "warning"
        );
        return false;
      }
      pushToast(result.failed[0]?.error || uiText("批量归档会话失败。"), "error");
      return false;
    } catch (error) {
      pushToast(error instanceof Error ? error.message : uiText("批量归档会话失败。"), "error");
      return false;
    }
  };

  const handleUndoArchive = async (id: string, { project, session }: ArchivedChat) => {
    if (restoringArchive.has(id)) return;
    setRestoringArchive((prev) => new Set(prev).add(id));
    try {
      await manageSession(project.projectId, session, "archive", "restore");
      dismissToast(id);
      handleSessionMoved(project.projectId, session, "archive");
      pushToast(uiText("已撤销归档"));
    } catch (error) {
      pushToast(error instanceof Error ? error.message : uiText("撤销归档失败。"), "error");
    } finally {
      setRestoringArchive((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleSessionAction = async (project: RegisteredProject, session: HistoricalSessionMeta, action: SessionRowAction) => {
    if (action === "pin" || action === "unpin") {
      const id = sessionUiStateId(project.projectId, session.filePath, session.sessionId);
      if (!id) return;
      try {
        const nextState = await patchSessionUiState({ action, id });
        setSessionUiState(nextState);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : uiText("更新置顶状态失败"), "error");
      }
      return;
    }
    if (action === "delete") {
      setDeleteDialog({ project, session, from: "active" });
      return;
    }
    try {
      if (action === "export") {
        const res = await exportHistoricalSessionRaw(project.projectId, session);
        downloadMarkdownFile(res.filename, res.markdown);
        pushToast(uiText("已导出原始对话记录：{0}", res.filename), "info");
        return;
      }
      if (action === "archive") {
        await manageSession(project.projectId, session, "active", "archive");
        handleSessionMoved(project.projectId, session, "active");
        closeDrawer();
        pushToast(uiText("已归档「{0}」", session.name || session.firstMessage || uiText("未命名会话")),
          "info", { project, session });
        return;
      }
      const seq = ++navigationSeqRef.current;
      const { snapshot: cloned } = await cloneProjectSession(project.projectId, session);
      void refreshSessionsList(project.projectId);
      if (seq === navigationSeqRef.current) {
        setSearchJump(null);
        showSession(cloned);
        returnToConversation();
      }
    } catch (error) {
      const fallback = action === "clone" ? uiText("创建会话副本失败。") : uiText("会话操作失败。");
      pushToast(error instanceof Error ? error.message : fallback, "error");
    }
  };

  const handleCreateProject = async (payload: {
    name?: string;
    folders: string[];
    defaultFolderPath?: string;
  }) => {
    const seq = ++navigationSeqRef.current;
    const res = await createProject(payload);
    await refreshAllProjectsAndSessions();
    if (seq === navigationSeqRef.current) {
      const opened = await openProjectForTab(res.project);
      if (seq === navigationSeqRef.current) {
        showSession(opened.snapshot);
        returnToConversation();
        await refreshSessionsList(res.project.projectId);
      }
    }
    pushToast(uiText("已创建项目「{0}」", res.project.name), "info");
  };

  const handleUpdateProject = async (
    projectId: string,
    patch: { name?: string; defaultFolderId?: string }
  ) => {
    const res = await updateProject(projectId, patch);
    setProjects((prev) => prev.map((p) => (p.projectId === projectId ? res.project : p)));
    setSnapshot((prev) => prev?.projectId === projectId ? { ...prev, projectName: res.project.name } : prev);
    if (patch.defaultFolderId) await refreshSessionsList(projectId);
    pushToast(uiText("项目设置已更新（新会话将使用更新后的配置）"), "info");
  };

  const handleAddFolders = async (projectId: string, paths: string[], makeDefault?: boolean) => {
    const clean = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
    if (clean.length === 0) return;
    let latestProject: RegisteredProject | undefined;
    const prevCount = projects.find((p) => p.projectId === projectId)?.folders.length ?? 0;
    for (let i = 0; i < clean.length; i++) {
      const res = await addProjectFolder(projectId, clean[i]!, i === 0 && makeDefault);
      latestProject = res.project;
    }
    if (!latestProject) return;
    setProjects((prev) => prev.map((p) => (p.projectId === projectId ? latestProject! : p)));
    await refreshSessionsList(projectId);
    if (snapshot?.projectId === projectId) {
      try {
        const { snapshot: fresh } = await fetchSessionSnapshot(snapshot.sessionKey);
        acceptSessionSnapshot(fresh);
      } catch {
        // Ignore transient snapshot refresh failure after adding folder.
      }
      setWorkspaceRefreshSeq((prev) => prev + 1);
    }
    const addedCount = Math.max(0, latestProject.folders.length - prevCount);
    if (addedCount > 1) {
      pushToast(uiText("已添加 {0} 个目录到项目", addedCount), "info");
    } else if (addedCount === 1 || !makeDefault) {
      pushToast(uiText("已添加目录到项目"), "info");
    } else {
      pushToast(uiText("已更新项目默认主目录"), "info");
    }
  };

  const handleRemoveFolder = async (projectId: string, folderId: string) => {
    const path = projects.find(p => p.projectId === projectId)?.folders.find(f => f.folderId === folderId)?.path;
    if (!path || !window.confirm(uiText("从项目移除目录「{0}」？\n\n该目录中的会话会关闭，历史仍保留在项目中。继续会话时需重新关联原目录。本地文件不会被删除。", path))) return;
    const leaving = snapshot?.projectId === projectId && snapshot.cwd === path;
    if (leaving && !confirmDiscardWorkbenchEdits()) return;
    const res = await removeProjectFolder(projectId, folderId);
    setProjects((prev) => prev.map((p) => (p.projectId === projectId ? res.project : p)));
    await refreshSessionsList(projectId);
    if (leaving) {
      await leaveRemovedSession(snapshot.sessionKey, projectId, res.project.defaultFolderId);
    } else if (snapshot?.projectId === projectId) {
      try {
        const { snapshot: fresh } = await fetchSessionSnapshot(snapshot.sessionKey);
        acceptSessionSnapshot(fresh);
      } catch {
        // Ignore transient snapshot refresh failure after removing folder.
      }
      setWorkspaceRefreshSeq((prev) => prev + 1);
    }
    pushToast(uiText("已从项目中移除目录"), "info");
  };

  const handleDeleteProject = async (projectId: string) => {
    await deleteProject(projectId);
    const remaining = projects.filter((p) => p.projectId !== projectId);
    setProjects(remaining);
    setSessionsByProject((prev) => {
      const next = { ...prev };
      delete next[projectId];
      return next;
    });
    if (archiveProjectId === projectId && workspaceView === "archive") {
      setWorkspaceView("chat");
      setArchiveProjectId("");
    }
    if (currentProjectId === projectId) {
      const nextProject = remaining[0] ?? standalone;
      if (nextProject) {
        await handleSelectProject(nextProject.projectId);
      } else {
        setCurrentProjectId("");
        setSnapshot(null);
      }
    }
    pushToast(uiText("已从 Pi Studio 移除项目（本地文件与会话未受影响）"), "info");
  };

  const handleForkTurn = useCallback(async (entryId: string) => {
    const key = displayedSessionKey.current;
    if (!key) return;
    try {
      const res = await forkSession(key, { entryId, keepImages: true });
      showSession(res.snapshot);
      if (res.kind === "session") void refreshSessionsList(res.snapshot.projectId);
      const seq = ++draftSeqRef.current;
      setExternalDraft({
        sessionKey: res.snapshot.sessionKey,
        text: res.text,
        ...(res.images?.length ? { images: res.images } : {}),
        seq,
        onApplied: () => setExternalDraft((current) => (current?.seq === seq ? null : current))
      });
      pushToast(res.kind === "draft"
        ? uiText("已创建空白分叉草稿并还原原提问，可直接修改发送。")
        : uiText("已基于选中轮次创建新分叉会话，原会话保持不变。"), "info");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : uiText("会话分叉失败。"), "error");
      throw err;
    }
  }, [showSession, refreshSessionsList, pushToast]);

  const handleSend = async (params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp" | "interrupt";
  }) => {
    if (!snapshot) return;
    if (acpApprovalPendingSession.current === snapshot.sessionKey) {
      const message = uiText("请等待 ACP 审批设置更新后再发送。");
      pushToast(message, "info");
      throw new Error(message);
    }
    const trimmedCmd = params.message.trim();
    if (/^\/tree\s*$/i.test(trimmedCmd) && !params.images?.length) {
      setTreeDrawerOpen(true);
      return;
    }
    if (/^\/fork\s*$/i.test(trimmedCmd) && !params.images?.length) {
      const latestForkable = [...snapshot.turns].reverse().find((t) => Boolean(t.userEntryId));
      if (!latestForkable?.userEntryId) {
        pushToast(uiText("当前会话尚未写入可分叉的用户消息记录。"), "warning");
        return;
      }
      await handleForkTurn(latestForkable.userEntryId);
      return;
    }
    const handoffMatch = /^\/handoff(?:\s+([\s\S]*))?$/i.exec(trimmedCmd);
    if (handoffMatch && !params.images?.length) {
      if (snapshot.turns.length === 0) {
        pushToast(uiText("当前会话暂无可交接的对话内容。"), "warning");
        return;
      }
      const goal = (handoffMatch[1] ?? "").trim();
      setHandoffModal({ open: true, goal, autoGenerate: Boolean(goal) });
      return;
    }
    const btwMatch = /^\/(?:btw|side)(?:\s+([\s\S]*))?$/i.exec(trimmedCmd);
    if (btwMatch && !params.images?.length) {
      const question = (btwMatch[1] ?? "").trim();
      setBtwDrawer((prev) => ({
        open: true,
        question,
        triggerSeq: prev.triggerSeq + 1
      }));
      return;
    }
    if (/^\/recap\s*$/i.test(trimmedCmd) && !params.images?.length) {
      if (snapshot.turns.length === 0) {
        pushToast(uiText("当前会话暂无可回顾的对话内容。"), "warning");
        return;
      }
      setRecapOpen(true);
      return;
    }
    const initMatch = /^\/init(?:\s+([\s\S]*))?$/i.exec(trimmedCmd);
    if (initMatch && !params.images?.length) {
      if (!snapshot.cwd) {
        pushToast(uiText("请先打开一个本地项目后再运行 /init。"), "warning");
        return;
      }
      setInitAgentsModal({ open: true, guidance: (initMatch[1] ?? "").trim() });
      return;
    }
    setSendScrollSeq((n) => n + 1);
    if (!welcomeGuideState.completed) {
      setWelcomeGuideState(completeWelcomeGuide());
    }
    const clientRequestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      await sendPrompt(snapshot.sessionKey, { ...params, clientRequestId });
    } catch (err) {
      if (!(err instanceof Error && err.message === uiText("已取消本次调用，草稿已保留。"))) {
        pushToast(err instanceof Error ? err.message : uiText("发送失败"), "error");
      }
      throw err;
    }
  };

  const handleAbort = async (): Promise<{ messages: string[]; images?: ImageContent[] }> => {
    if (!snapshot) return { messages: [] };
    try {
      const res = await abortSession(snapshot.sessionKey);
      return {
        messages: [...(res.cleared?.steering || []), ...(res.cleared?.followUp || [])],
        images: res.cleared?.images
      };
    } catch (err) {
      pushToast(err instanceof Error ? err.message : uiText("停止失败"), "error");
      return { messages: [] };
    }
  };

  const handlePromoteFollowUp = async (id: string) => {
    if (!snapshot) return;
    try {
      await promoteFollowUp(snapshot.sessionKey, id);
    } catch (error) {
      pushToast(error instanceof Error ? error.message : uiText("引导消息发送失败。"), "error");
    }
  };

  const handleRecallFollowUp = async (itemId: string) => {
    if (!snapshot) return;
    try {
      return await recallFollowUpMessage(snapshot.sessionKey, itemId);
    } catch (error) {
      pushToast(error instanceof Error ? serverText(error.message) : uiText("撤回排队消息失败。"), "error");
    }
  };

  const handleReorderFollowUps = async (orderedIds: string[]) => {
    if (!snapshot) return;
    try {
      await reorderFollowUpMessages(snapshot.sessionKey, orderedIds);
    } catch (error) {
      pushToast(error instanceof Error ? serverText(error.message) : uiText("调整排队顺序失败。"), "error");
    }
  };

  const handleDeleteFollowUp = async (itemId: string) => {
    if (!snapshot) return;
    try {
      await deleteFollowUpMessage(snapshot.sessionKey, itemId);
    } catch (error) {
      pushToast(error instanceof Error ? serverText(error.message) : uiText("移除排队消息失败。"), "error");
    }
  };

  const handleRespondDialog = async (dialogId: string, response: ExtensionDialogResponsePayload) => {
    if (!snapshot) return;
    try {
      await respondExtensionDialog(snapshot.sessionKey, dialogId, response);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : uiText("提交交互失败"), "error");
    }
  };

  const handleRecoverCrash = async () => {
    if (!snapshot || recovering) return;
    setRecovering(true);
    try {
      const res = await recoverSession(snapshot.sessionKey);
      acceptSessionSnapshot(res.snapshot);
      pushToast(uiText("已重新启动 Pi 并从已保存历史恢复会话。"), "info");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : uiText("恢复失败"), "error");
    } finally {
      setRecovering(false);
    }
  };

  const reconnectAfterRestart = async (handoffCode: string, toastText: string, onReady?: () => void) => {
    if (!document.querySelector("dialog[open]")) pushToast(toastText, "info");

    const deadline = Date.now() + 35_000;
    while (Date.now() < deadline) {
      try {
        const auth = await exchangeAuthCode(handoffCode, AbortSignal.timeout(2500));
        if (auth.authenticated) {
          onReady?.();
          // Reload the existing URL so the restarted service restores the current chat.
          window.location.reload();
          return;
        }
      } catch {
        // The old daemon may still be shutting down or the new one may not be ready.
      }
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }

    throw new Error(uiText("本地后台服务暂未重新连接，请稍候再试。"));
  };

  const handleInstallStudioUpdate = async (
    version: string,
    installed: boolean,
    onStageChange?: (stage: "restarting" | "completed") => void
  ) => {
    if (restartingRef.current) throw new Error(uiText("本地后台正在处理另一次重启，请稍候。"));
    // Register the planned restart before sending the request, since the stop event
    // can reach the socket before the browser has handled the install response.
    restartingRef.current = true;
    let reloading = false;
    try {
      const projectId = currentProjectId || undefined;
      if (installed) onStageChange?.("restarting");
      const result = installed
        ? await restartService(false, projectId)
        : await installStudioUpdate(version, projectId);
      if (!result.handoffCode) return false;
      onStageChange?.("restarting");
      await reconnectAfterRestart(
        result.handoffCode,
        uiText("正在重启本地后台服务，请稍候…"),
        () => onStageChange?.("completed")
      );
      reloading = true;
      return true;
    } finally {
      if (!reloading) restartingRef.current = false;
    }
  };

  const handleRestartService = async (force = false) => {
    if (restartingRef.current) return;
    restartingRef.current = true;
    setServiceRestarting(true);
    try {
      const res = await restartService(force, currentProjectId || undefined);
      await reconnectAfterRestart(res.handoffCode, uiText("正在重启本地后台服务，请稍候…"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : uiText("重启服务失败");
      pushToast(msg, "error");
      if (err instanceof ApiError && err.status === 409) {
        openConfigPanel("service");
      }
    } finally {
      restartingRef.current = false;
      setServiceRestarting(false);
    }
  };

  const handleInstallManagedPi = async (force = false) => {
    if (restartingRef.current) return;
    restartingRef.current = true;
    setServiceRestarting(true);
    try {
      const res = await installManagedPi({
        force,
        projectId: currentProjectId || undefined,
        restart: true
      });
      if (res.restarting && res.handoffCode) {
        await reconnectAfterRestart(
          res.handoffCode,
          uiText("已切换到托管版 Pi CLI (v{0})，正在重启后台服务…", res.piVersion)
        );
      } else {
        pushToast(uiText("已安装托管版 Pi CLI (v{0})。", res.piVersion), "info");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : uiText("安装并切换托管版 Pi CLI 失败");
      pushToast(msg, "error");
      if (err instanceof ApiError && err.status === 409) {
        openConfigPanel("service");
      }
    } finally {
      restartingRef.current = false;
      setServiceRestarting(false);
    }
  };

  const effectiveWorkbenchProject: RegisteredProject | undefined = useMemo(() => {
    const base = sessionScopes.find((p) => p.projectId === currentProjectId);
    if (!base) return undefined;
    if (!snapshot?.worktree) return base;
    return {
      ...base,
      cwd: snapshot.worktree.worktreePath,
      defaultFolderId: snapshot.worktree.folderId,
      folders: [
        {
          folderId: snapshot.worktree.folderId,
          name: `Worktree · ${snapshot.worktree.branchName}`,
          path: snapshot.worktree.worktreePath,
          addedAt: base.addedAt
        }
      ]
    };
  }, [sessionScopes, currentProjectId, snapshot?.worktree]);

  const sessionCwd = snapshot?.cwd;
  const openFileInWorkbench = useCallback(
    (
      rawFilePath: string,
      type: "file" | "diff" = "file",
      line?: number,
      override?: { folderId?: string; relPath?: string }
    ) => {
      const currentProj = effectiveWorkbenchProject;
      if (!currentProj || !sessionCwd) return;

      const overrideFolder =
        override?.folderId && override?.relPath
          ? currentProj.folders.find((f) => f.folderId === override.folderId)
          : undefined;
      const target = overrideFolder && override?.relPath
        ? { folder: overrideFolder, relPath: override.relPath }
        : workspaceFile(currentProj, sessionCwd, rawFilePath);
      if (!target?.relPath) {
        const absPath = resolveExternalCandidatePath(rawFilePath, sessionCwd);
        setWorkbenchOpen(true);
        setWbOpenReq({
          type: "external-file",
          absPath,
          line,
          seq: ++wbReqSeqRef.current
        });
        return;
      }
      setWorkbenchOpen(true);
      setWbOpenReq({
        type,
        projectId: currentProj.projectId,
        folderId: target.folder.folderId,
        relPath: target.relPath,
        line,
        seq: ++wbReqSeqRef.current
      });
    },
    [effectiveWorkbenchProject, sessionCwd, setWorkbenchOpen]
  );

  const openAnswerLink = useCallback((link: AnswerLink) => {
    if (link.type === "file") {
      openFileInWorkbench(link.path, "file", link.line);
      return;
    }
    setWorkbenchOpen(true);
    setWbOpenReq({ ...link, seq: ++wbReqSeqRef.current });
  }, [openFileInWorkbench, setWorkbenchOpen]);

  const openTurnDiffInWorkbench = useCallback(
    (turnTarget: HistoricalTurnTarget, item: TurnFileChangeSummary) => {
      const currentProj = effectiveWorkbenchProject;
      const sKey = snapshot?.sessionKey;
      if (!currentProj || !sessionCwd || !sKey) return;
      const explicitFolder =
        item.folderId && item.relPath
          ? currentProj.folders.find((f) => f.folderId === item.folderId)
          : undefined;
      const fallbackTarget = explicitFolder ? undefined : workspaceFile(currentProj, sessionCwd, item.path);
      const folderId = explicitFolder?.folderId ?? fallbackTarget?.folder.folderId;
      const relPath = explicitFolder ? item.relPath : fallbackTarget?.relPath;
      if (!folderId || !relPath) {
        setWorkbenchOpen(true);
        setWbOpenReq({
          type: "external-file",
          absPath: resolveExternalCandidatePath(item.path, sessionCwd),
          seq: ++wbReqSeqRef.current
        });
        return;
      }
      setWorkbenchOpen(true);
      setWbOpenReq({
        type: "turn-diff",
        projectId: currentProj.projectId,
        sessionKey: sKey,
        ...turnTarget,
        rawPath: item.path,
        folderId,
        relPath,
        seq: ++wbReqSeqRef.current
      });
    },
    [effectiveWorkbenchProject, sessionCwd, snapshot?.sessionKey, setWorkbenchOpen]
  );

  const handleInspectSubagent = useCallback(
    (run: SubagentRunSummary) => {
      setWorkbenchOpen(true);
      setWbOpenReq({
        type: "subagent",
        runId: run.runId,
        role: run.role,
        task: run.task,
        seq: ++wbReqSeqRef.current
      });
    },
    [setWorkbenchOpen]
  );

  const handleCancelSubagent = useCallback(
    async (runId: string) => {
      if (!snapshot?.sessionKey || cancellingSubagentId) return;
      setCancellingSubagentId(runId);
      try {
        await cancelSubagentRun(snapshot.sessionKey, runId);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : uiText("取消子 Agent 失败"), "error");
      } finally {
        setCancellingSubagentId(null);
      }
    },
    [snapshot?.sessionKey, cancellingSubagentId, pushToast]
  );

  const handleTurnFilesReverted = useCallback(() => {
    setWorkspaceRefreshSeq((prev) => prev + 1);
  }, []);

  const openReviewInWorkbench = useCallback(
    (turnTarget: HistoricalTurnTarget | null, focusPath?: string) => {
      if (!currentProjectId || !snapshot?.sessionKey) return;
      setWorkbenchOpen(true);
      setWbOpenReq({
        type: "review",
        projectId: currentProjectId,
        sessionKey: snapshot.sessionKey,
        turnTarget,
        focusPath,
        seq: ++wbReqSeqRef.current
      });
    },
    [currentProjectId, snapshot?.sessionKey, setWorkbenchOpen]
  );

  const restorePromptToComposer = useCallback(
    (
      sessionKey: string,
      text: string | undefined,
      images: ImageContent[] | undefined,
      opts?: { append?: boolean }
    ) => {
      if (!text && !images?.length) return;
      const seq = ++draftSeqRef.current;
      setExternalDraft({
        sessionKey,
        text: text ?? "",
        ...(images?.length ? { images } : {}),
        seq,
        append: opts?.append ?? true,
        onApplied: () => setExternalDraft((current) => (current?.seq === seq ? null : current))
      });
    },
    []
  );

  const handleRewindTurnToComposer = useCallback(
    async (turn: Turn) => {
      if (!snapshot || !turn.userEntryId || rewindPreflightInFlight.current) return;
      const targetSessionKey = snapshot.sessionKey;
      const targetNavSeq = navigationSeqRef.current;
      const fallbackText = turn.userMessage.text;
      const fallbackImages = turn.userMessage.images;
      rewindPreflightInFlight.current = true;
      try {
        const preview = await fetchCheckpointPreview(targetSessionKey, turn.id);
        if (displayedSessionKey.current !== targetSessionKey || navigationSeqRef.current !== targetNavSeq) {
          return;
        }
        const canFastRewind =
          preview.targetEntryId === turn.userEntryId &&
          Boolean(preview.activeLeafId) &&
          preview.tailTurnCount === 1 &&
          preview.plannedFiles.length === 0 &&
          preview.blockers.length === 0;
        if (canFastRewind) {
          const res = await revertSessionCheckpoint(targetSessionKey, {
            turnId: preview.targetTurnId,
            expectedLeafId: preview.activeLeafId,
            mode: "conversation"
          });
          if (displayedSessionKey.current === targetSessionKey && navigationSeqRef.current === targetNavSeq) {
            acceptSessionSnapshot(res.snapshot);
          }
          // Always restore the rewound prompt to the originating session's draft even if user navigated away mid-flight.
          restorePromptToComposer(
            targetSessionKey,
            res.editorText ?? fallbackText,
            res.editorImages ?? fallbackImages,
            { append: true }
          );
          pushToast(uiText("已撤回到输入框，修改或切换模型后可重发（原回答保留在 /tree）"), "info");
          return;
        }
        setCheckpointTarget({
          sessionKey: targetSessionKey,
          turnId: turn.id,
          initialPreview: preview,
          fallbackText,
          fallbackImages,
          navigationSeq: targetNavSeq
        });
      } catch (err) {
        pushToast(
          err instanceof Error ? serverText(err.message) : uiText("撤回到输入框失败"),
          "error"
        );
      } finally {
        rewindPreflightInFlight.current = false;
      }
    },
    [snapshot, acceptSessionSnapshot, restorePromptToComposer, pushToast]
  );

  const appendRepairDraft = useCallback((sessionKey: string, text: string) => {
    if (displayedSessionKey.current !== sessionKey) return;
    const seq = ++draftSeqRef.current;
    setExternalDraft({ sessionKey, text, seq, append: true, onApplied: () => {
      setExternalDraft(current => current?.seq === seq ? null : current);
      pushToast(uiText("已添加到聊天输入框"), "info");
    }});
  }, [pushToast]);

  const handleReviewTurn = useCallback(
    (turnTarget: HistoricalTurnTarget, focusPath?: string) => {
      if (document.activeElement instanceof HTMLElement && document.activeElement.closest(".turn-files")) {
        reviewTrigger.current = document.activeElement;
      }
      openReviewInWorkbench(turnTarget, focusPath);
    },
    [openReviewInWorkbench]
  );

  const openFilesInWorkbench = useCallback(() => {
    setWorkbenchOpen(true);
    setWbOpenReq({ type: "files", seq: ++wbReqSeqRef.current });
  }, [setWorkbenchOpen]);

  const computeSidebarMaxWidth = useCallback(() => {
    const viewportW = typeof window !== "undefined" ? window.innerWidth : 1440;
    const dockedWb =
      workbenchOpenRef.current && !workbenchOverlaysChatRef.current ? WORKBENCH_MIN_DOCKED_WIDTH : 0;
    return computeSidebarMaxWidthForLayout(viewportW, dockedWb);
  }, []);

  const persistWorkbenchWidth = useCallback((width: number) => {
    setWorkbenchWidth(width);
    try { localStorage.setItem(WB_WIDTH_STORAGE_KEY, String(width)); } catch { /* optional */ }
  }, []);

  const commitSidebarWidth = useCallback(
    (nextRaw: number) => {
      const clamped = clampSidebarWidth(nextRaw, computeSidebarMaxWidth());
      if (workbenchOpenRef.current && !workbenchOverlaysChatRef.current) {
        const wb = resolveEffectiveWorkbenchWidth(workbenchWidthRef.current, window.innerWidth, clamped);
        if (wb !== workbenchWidthRef.current) persistWorkbenchWidth(wb);
      }
      setSidebarWidth(clamped);
      writeSidebarWidth(clamped);
    },
    [computeSidebarMaxWidth, persistWorkbenchWidth]
  );

  const resetSidebarWidth = useCallback(() => {
    commitSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
  }, [commitSidebarWidth]);

  const nudgeSidebarWidth = useCallback(
    (action: number | "min" | "max" | "reset") => {
      const maxW = computeSidebarMaxWidth();
      if (action === "min") commitSidebarWidth(SIDEBAR_MIN_WIDTH);
      else if (action === "max") commitSidebarWidth(maxW);
      else if (action === "reset") commitSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
      else commitSidebarWidth(effectiveSidebarWidthRef.current + action);
    },
    [commitSidebarWidth, computeSidebarMaxWidth]
  );

  const startResizeSidebar = useCallback(
    (e: PointerEvent) => {
      e.preventDefault();
      const shell = shellRef.current;
      if (!shell) return;
      const startX = e.clientX;
      const startW = shell.querySelector(".sidebar")?.getBoundingClientRect().width ?? effectiveSidebarWidthRef.current;
      const maxW = computeSidebarMaxWidth();
      const handle = e.currentTarget as HTMLElement;
      let width = clampSidebarWidth(startW, maxW);
      let frame: number | undefined;
      const renderWidth = () => {
        frame = undefined;
        shell.style.setProperty("--sidebar-w", `${width}px`);
        if (workbenchOpenRef.current && !workbenchOverlaysChatRef.current) {
          const wb = resolveEffectiveWorkbenchWidth(workbenchWidthRef.current, window.innerWidth, width);
          shell.style.setProperty("--wb-width", `${wb}px`);
        }
      };
      handle.classList.add("is-resizing");
      handle.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        width = clampSidebarWidth(startW + (ev.clientX - startX), maxW);
        frame ??= requestAnimationFrame(renderWidth);
      };
      const onEnd = () => {
        handle.classList.remove("is-resizing");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("lostpointercapture", onEnd);
        if (frame !== undefined) {
          cancelAnimationFrame(frame);
          renderWidth();
        }
        commitSidebarWidth(width);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("lostpointercapture", onEnd);
    },
    [computeSidebarMaxWidth, commitSidebarWidth]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  function saveWorkbenchWidth(value: number) {
    persistWorkbenchWidth(Math.max(WORKBENCH_MIN_DOCKED_WIDTH, Math.min(maxWorkbenchWidth, value)));
  }

  const startResizeWorkbench = (e: PointerEvent) => {
    e.preventDefault();
    const shell = shellRef.current;
    if (!shell) return;
    const startX = e.clientX;
    const startW = shell.querySelector(".workbench-pane")?.getBoundingClientRect().width ?? workbenchWidth;
    const handle = e.currentTarget as HTMLElement;
    let width = startW;
    let frame: number | undefined;
    const renderWidth = () => {
      frame = undefined;
      shell.style.setProperty("--wb-width", `${width}px`);
      if (reservedSidebarWidth) {
        const side = resolveEffectiveSidebarWidth(sidebarWidth, window.innerWidth, width);
        shell.style.setProperty("--sidebar-w", `${side}px`);
      }
    };
    handle.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      width = Math.round(Math.max(320, Math.min(maxWorkbenchWidth, startW + startX - ev.clientX)));
      frame ??= requestAnimationFrame(renderWidth);
    };
    const onEnd = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("lostpointercapture", onEnd);
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        renderWidth();
      }
      saveWorkbenchWidth(width);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("lostpointercapture", onEnd);
  };

  const changeTerminalDock = useCallback((mode: TerminalDockMode) => {
    setTerminalDockMode(mode);
    try {
      localStorage.setItem(TERM_DOCK_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
    if (mode === "pinned") {
      setTerminalMinimized(false);
      setWorkbenchOpen(true);
      setWbOpenReq({ type: "terminal", seq: ++wbReqSeqRef.current });
    }
  }, [setWorkbenchOpen]);

  const openTerminalPinned = useCallback(() => {
    changeTerminalDock("pinned");
  }, [changeTerminalDock]);

  const handleTuiTakeover = useCallback(
    async (cols?: number, rows?: number) => {
      if (!snapshot) return null;
      try {
        const res = await startTuiTakeover(snapshot.sessionKey, cols, rows);
        acceptSessionSnapshot(res.snapshot);
        return res.terminal;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : uiText("启动 Pi TUI 失败"), "error");
        return null;
      }
    },
    [snapshot, pushToast, acceptSessionSnapshot]
  );

  const handleTuiReturn = useCallback(async () => {
    if (!snapshot) return;
    try {
      const res = await returnFromTui(snapshot.sessionKey);
      acceptSessionSnapshot(res.snapshot);
      await refreshSessionsList(snapshot.projectId);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : uiText("归还 Web 控制权失败"), "error");
    }
  }, [snapshot, pushToast, refreshSessionsList, acceptSessionSnapshot]);

  const handleWorkbenchTabChange = useCallback(
    (state: { kind: string; folderId?: string; relPath?: string; absPath?: string }) => {
      if (state.kind === "external-file" && state.absPath) {
        setWbRouteState({ wb: "file", wbExternal: state.absPath });
        return;
      }
      if (state.kind === "file" && state.folderId && state.relPath) {
        setWbRouteState({ wb: "file", wbFolder: state.folderId, wbFile: state.relPath });
        return;
      }
      if (
        state.kind === "overview" ||
        state.kind === "files" ||
        state.kind === "changes" ||
        state.kind === "terminal" ||
        state.kind === "tasks" ||
        state.kind === "preview"
      ) {
        setWbRouteState({ wb: state.kind });
      }
    },
    []
  );

  // Clear stale #wb=... params when the workbench pane closes after initial restore.
  useEffect(() => {
    if (!workbenchOpen && !pendingInitialWbRef.current) {
      setWbRouteState((prev) => (prev.wb || prev.wbFolder || prev.wbFile || prev.wbExternal ? {} : prev));
    }
  }, [workbenchOpen]);

  const isPersistedSession = Boolean(snapshot && snapshot.turns.length > 0);
  const currentSessionRouteId = isPersistedSession ? (snapshot?.sessionId || snapshot?.sessionKey || undefined) : undefined;
  const activeRoute = useMemo<StudioRoute>(
    () => ({
      ...(currentProjectId ? { projectId: currentProjectId } : {}),
      ...(currentSessionRouteId ? { session: currentSessionRouteId } : {}),
      view: workspaceView,
      ...(workspaceView === "config"
        ? {
            panel: configPanel,
            scope: configScope,
            editorMode: configEditorMode,
            tuiTab: configTuiTab
          }
        : {}),
      ...(workspaceView === "archive" && archiveProjectId ? { archiveProject: archiveProjectId } : {}),
      ...(workspaceView === "automations" ? { automationTab, automationRunId } : {}),
      ...(workspaceView === "chat" ? wbRouteState : {})
    }),
    [
      currentProjectId,
      currentSessionRouteId,
      workspaceView,
      configPanel,
      configScope,
      configEditorMode,
      configTuiTab,
      archiveProjectId,
      automationTab,
      automationRunId,
      wbRouteState
    ]
  );

  useEffect(() => {
    if (authState !== "authenticated" || workspaceView !== "chat" || !snapshot) return;
    lastChatRouteRef.current = activeRoute;
    writeStoredLastChatRoute(activeRoute);
  }, [authState, workspaceView, snapshot, activeRoute]);

  // Sync application route state -> window.location (/settings/<panel> or /#...) after authentication.
  useLayoutEffect(() => {
    if (authState !== "authenticated" || (!snapshot && workspaceView === "chat" && hashSyncModeRef.current !== "push")) return;
    const mode = hashSyncModeRef.current;
    hashSyncModeRef.current = "replace";
    if (mode === "skip") return;
    syncLocationRoute(activeRoute, mode);
  }, [authState, snapshot, workspaceView, activeRoute]);

  // Listen for browser Back/Forward (`popstate` covers history.pushState navigations) or manual URL/hash edits.
  const lastHandledLocationRef = useRef<string>("");
  useEffect(() => {
    if (authState !== "authenticated") return;
    const onRouteNav = () => {
      const fullLoc = `${window.location.pathname || "/"}${window.location.search || ""}${window.location.hash || ""}`;
      lastHandledLocationRef.current = fullLoc;
      const { route, authCode } = parseStudioLocation(window.location);
      if (authCode) return;

      hashSyncModeRef.current = "skip";
      setWorkspaceView(route.view);
      if (route.view === "automations") {
        setAutomationTab(route.automationTab ?? "schedules");
        setAutomationRunId(route.automationRunId);
        return;
      }
      if (route.view === "config") {
        setConfigPanel(route.panel ?? "general");
        setConfigScope(route.scope ?? "global");
        setConfigEditorMode(route.editorMode ?? "form");
        setConfigTuiTab(route.tuiTab ?? "tui");
      } else if (route.view === "archive") {
        setArchiveProjectId(route.archiveProject || route.projectId || currentProjectId);
      } else if (route.wb) {
        setWbRouteState({
          wb: route.wb,
          ...(route.wbFolder ? { wbFolder: route.wbFolder } : {}),
          ...(route.wbFile ? { wbFile: route.wbFile } : {}),
          ...(route.wbExternal ? { wbExternal: route.wbExternal } : {})
        });
      } else {
        setWbRouteState({});
      }

      const targetProj = route.projectId ? sessionScopes.find((p) => p.projectId === route.projectId) : undefined;
      const projectChanged = Boolean(targetProj && targetProj.projectId !== currentProjectId);
      const sessionChanged = Boolean(
        route.session &&
          route.session !== snapshot?.sessionId &&
          route.session !== snapshot?.sessionKey &&
          route.session !== snapshot?.sessionFile
      );

      if (projectChanged || sessionChanged) setCheckpointTarget(null);

      if (projectChanged && targetProj) {
        const list = sessionsByProject[targetProj.projectId] ?? [];
        const match = route.session
          ? list.find((s) => s.sessionId === route.session || s.activeSessionKey === route.session || s.filePath === route.session)
          : undefined;
        const seq = ++navigationSeqRef.current;
        void (match ? resumeProjectSession(targetProj.projectId, match) : openProjectForTab(targetProj))
          .then(({ snapshot: next }) => {
            if (seq === navigationSeqRef.current) {
              hashSyncModeRef.current = "skip";
              setSearchJump(null);
              showSession(next);
            }
          })
          .catch(() => {});
      } else if (sessionChanged && route.session) {
        const projId = targetProj?.projectId || currentProjectId;
        const list = sessionsByProject[projId] ?? [];
        const match = list.find(
          (s) => s.sessionId === route.session || s.activeSessionKey === route.session || s.filePath === route.session
        );
        const seq = ++navigationSeqRef.current;
        if (match) {
          void resumeProjectSession(projId, match)
            .then(({ snapshot: next }) => {
              if (seq === navigationSeqRef.current) {
                hashSyncModeRef.current = "skip";
                setSearchJump(null);
                showSession(next);
              }
            })
            .catch(() => {});
        } else if (route.session.includes(":")) {
          void fetchSessionSnapshot(route.session)
            .then(({ snapshot: next }) => {
              if (seq === navigationSeqRef.current && next.projectId === projId) {
                hashSyncModeRef.current = "skip";
                setSearchJump(null);
                showSession(next);
              }
            })
            .catch(() => {});
        }
      }

      if (route.view === "chat") {
        const wbProj = targetProj || projects.find((p) => p.projectId === currentProjectId);
        if (route.wb) {
          applyPendingWorkbenchRoute(
            { wb: route.wb, wbFolder: route.wbFolder, wbFile: route.wbFile, wbExternal: route.wbExternal },
            wbProj
          );
        } else if (workbenchOpen) {
          applyPendingWorkbenchRoute({ wb: "overview" }, wbProj);
        }
      }
    };
    window.addEventListener("hashchange", onRouteNav);
    window.addEventListener("popstate", onRouteNav);
    return () => {
      window.removeEventListener("hashchange", onRouteNav);
      window.removeEventListener("popstate", onRouteNav);
    };
  }, [
    authState,
    projects,
    sessionScopes,
    sessionsByProject,
    currentProjectId,
    workbenchOpen,
    snapshot?.sessionId,
    snapshot?.sessionKey,
    snapshot?.sessionFile,
    openProjectForTab,
    showSession,
    applyPendingWorkbenchRoute
  ]);

  const projectIdsKey = useMemo(() => projects.map((p) => p.projectId).join(","), [projects]);
  useEffect(() => {
    if (authState !== "authenticated" || !projectIdsKey) return;
    let cancelled = false;
    const ids = projectIdsKey.split(",").filter(Boolean);
    void Promise.all(
      ids.map((pid) =>
        fetchProjectWorktrees(pid)
          .then((res) => [pid, res.worktrees] as const)
          .catch(() => null)
      )
    ).then((results) => {
      if (cancelled) return;
      setWorktreesByProject((prev) => {
        const next = { ...prev };
        for (const item of results) {
          if (item) next[item[0]] = item[1];
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [authState, projectIdsKey]);

  useEffect(() => {
    if (authState !== "authenticated" || !currentProjectId) return;
    void fetchProjectWorktrees(currentProjectId)
      .then((res) => setWorktreesByProject((prev) => ({ ...prev, [currentProjectId]: res.worktrees })))
      .catch(() => {});
  }, [authState, currentProjectId]);

  const orphanWorktreesByProject = useMemo(() => {
    const out: Record<string, WorktreeListItem[]> = {};
    for (const [pid, list] of Object.entries(worktreesByProject)) {
      const orphans = list.filter((w) => w.status === "orphan");
      if (orphans.length > 0) out[pid] = orphans;
    }
    return out;
  }, [worktreesByProject]);

  const goalState = parseGoalStatus(snapshot?.extensionStatuses["pi-studio-goal"]);
  const planState = parsePlanStatus(snapshot?.extensionStatuses["pi-studio-plan"]);
  const todoState = parseTodoStatus(snapshot?.extensionStatuses["pi-studio-todo"]);
  const permissionState = useMemo(() => {
    if (snapshot?.permission) {
      return {
        ...snapshot.permission,
        defaultMode: snapshot.permission.defaultMode ?? "ask-risky"
      };
    }
    return parsePermissionStatus(snapshot?.extensionStatuses["pi-studio-permission"]);
  }, [snapshot?.permission, snapshot?.extensionStatuses["pi-studio-permission"]]);

  const permissionModeLabel = (mode: SessionPermissionMode): string =>
    mode === "read-only"
      ? uiText("只读")
      : mode === "ask-risky"
        ? uiText("敏感确认")
        : mode === "auto"
          ? uiText("智能自动")
          : uiText("完全放行");

  const handleChangePermissionMode = useCallback(
    async (mode: SessionPermissionMode) => {
      if (!snapshot?.sessionKey || permissionUpdating) return;
      setPermissionUpdating(true);
      try {
        const res = await setSessionPermissionMode(snapshot.sessionKey, mode);
        // A rebuilt frontend can briefly be served by a daemon running the old API.
        const next = res.snapshot ?? (await fetchSessionSnapshot(snapshot.sessionKey).catch(() => undefined))?.snapshot;
        if (next) acceptSessionSnapshot(next);
        pushToast(uiText("会话权限模式已切换为：{0}", permissionModeLabel(res.permission.baseMode)), "info");
      } catch (err) {
        pushToast(err instanceof Error ? serverText(err.message) : uiText("切换会话权限模式失败"), "error");
      } finally {
        setPermissionUpdating(false);
      }
    },
    [snapshot?.sessionKey, permissionUpdating, pushToast, acceptSessionSnapshot]
  );

  const handleSetDefaultPermissionMode = useCallback(
    async (mode: SessionPermissionMode) => {
      if (permissionUpdating) return false;
      if (mode === "standard" && !window.confirm(uiText(
        "将「完全放行」设为所有项目的新会话默认权限？已启用的文件修改、命令和桌面操作将无需逐次确认。未单独设置权限的空白草稿也会同步更新。"
      ))) return false;
      setPermissionUpdating(true);
      try {
        const res = await setDefaultPermissionMode(mode);
        // The saved default need not be the current session's mode. Read the
        // authoritative snapshot as a fallback when the live patch is missed.
        if (snapshot?.sessionKey) {
          const next = await fetchSessionSnapshot(snapshot.sessionKey).catch(() => undefined);
          if (next) acceptSessionSnapshot(next.snapshot);
        }
        pushToast(uiText("已将「{0}」设为新会话全局默认权限", permissionModeLabel(res.defaultMode)), "info");
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? serverText(err.message) : uiText("保存全局默认权限失败"), "error");
        return false;
      } finally {
        setPermissionUpdating(false);
      }
    },
    [snapshot?.sessionKey, permissionUpdating, pushToast, acceptSessionSnapshot]
  );

  const handleChangeAcpApproval = useCallback(async (provider: string, autoApprove: boolean) => {
    if (!snapshot?.sessionKey || permissionUpdating || acpApprovalPendingSession.current) return;
    acpApprovalPendingSession.current = snapshot.sessionKey;
    setPermissionUpdating(true);
    try {
      await setAcpSessionApproval(snapshot.sessionKey, provider, autoApprove);
    } catch (err) {
      pushToast(err instanceof Error ? serverText(err.message) : uiText("切换会话权限模式失败"), "error");
    } finally {
      acpApprovalPendingSession.current = undefined;
      setPermissionUpdating(false);
    }
  }, [snapshot?.sessionKey, permissionUpdating, pushToast]);

  useEffect(() => {
    if (authState !== "authenticated") return;
    void fetchSessionUiState().then(setSessionUiState).catch(() => {});
    void fetchAutomations()
      .then((res) => setActiveAutomationRuns(res.activeRunCount))
      .catch(() => {});
  }, [authState]);

  useEffect(() => {
    if (authState !== "authenticated" || !snapshot || !sessionUiState) return;
    const uiId = sessionUiStateId(snapshot.projectId, snapshot.sessionFile, snapshot.sessionId);
    if (!uiId) return;
    const actSeq = sessionUiState.activitySeq[uiId] ?? 0;
    const readSeq = sessionUiState.readSeq[uiId] ?? 0;
    if (actSeq <= readSeq) return;

    const markVisibleRead = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      void patchSessionUiState({ action: "mark_read", id: uiId, readSeq: actSeq })
        .then(setSessionUiState)
        .catch(() => {});
    };

    markVisibleRead();
    document.addEventListener("visibilitychange", markVisibleRead);
    window.addEventListener("focus", markVisibleRead);
    return () => {
      document.removeEventListener("visibilitychange", markVisibleRead);
      window.removeEventListener("focus", markVisibleRead);
    };
  }, [authState, snapshot?.projectId, snapshot?.sessionFile, snapshot?.sessionId, sessionUiState]);
  const sessionUserPrompts = useMemo(
    () =>
      (snapshot?.turns ?? [])
        .map((turn) => turn.userMessage.text.trim())
        .filter(Boolean),
    [snapshot?.turns]
  );

  const handleInstallStudioUpdateRef = useRef(handleInstallStudioUpdate);
  handleInstallStudioUpdateRef.current = handleInstallStudioUpdate;
  const stableInstallStudioUpdate = useCallback(
    (...args: Parameters<typeof handleInstallStudioUpdate>) => handleInstallStudioUpdateRef.current(...args),
    []
  );
  const handleSearchJumpConsumed = useCallback(() => setSearchJump(null), []);
  const handleCancelSubagentClick = useCallback((runId: string) => {
    void handleCancelSubagent(runId);
  }, [handleCancelSubagent]);
  const handleOpenProviderSettings = useCallback(() => openConfigPanel("providers"), [openConfigPanel]);
  const handleRefreshAllClick = useCallback(() => {
    void refreshAllProjectsAndSessions();
  }, [refreshAllProjectsAndSessions]);
  const handleOpenCreateProject = useCallback(() => setProjectModal({ open: true, mode: "create" }), []);
  const handleOpenManageProject = useCallback((project: RegisteredProject) => {
    closeDrawer();
    setProjectModal({ open: true, mode: "manage", projectId: project.projectId });
  }, [closeDrawer]);
  const handleOpenCreateWorktree = useCallback((project: RegisteredProject) => {
    closeDrawer();
    setWorktreeCreateProject(project);
  }, [closeDrawer]);
  const handleOpenOrphanWorktrees = useCallback((proj: RegisteredProject) => setWorktreeOrphansProject(proj), []);
  const handleOpenGeneralSettings = useCallback((trigger?: HTMLElement) => openConfigPanel("general", trigger), [openConfigPanel]);
  const handleOpenMissionControl = useCallback(() => setMissionControlOpen(true), []);
  const handleOpenShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const studioVersionControl = useMemo(
    () => <StudioVersion onUpdateAvailable={notifyStudioUpdate} onInstall={stableInstallStudioUpdate} />,
    [notifyStudioUpdate, stableInstallStudioUpdate]
  );


  if (authState === "checking") {
    return (
      <main class="auth-gate">
        <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>{uiText("正在校验本机访问凭证…")}</div>
      </main>
    );
  }

  if (authState === "unauthenticated") {
    return <AuthGate initialError={authError} onExchange={handleManualExchange} />;
  }

  if (serviceStopped) {
    const handleManualReconnect = async () => {
      if (reconnectingManual) return;
      setReconnectingManual(true);
      setReconnectNotice("");
      try {
        const st = await checkAuthSession(AbortSignal.timeout(2_500));
        if (st.authenticated) {
          window.location.reload();
          return;
        }
        setServiceStopped(false);
        setAuthState("unauthenticated");
      } catch {
        setReconnectNotice(uiText("暂未检测到本地 Pi Studio 服务，请在终端运行 piw。"));
      } finally {
        setReconnectingManual(false);
      }
    };
    return (
      <main class="auth-gate">
        <section class="auth-card">
          <h1>{uiText("Pi Studio 本地服务已停止")}</h1>
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "14px" }}>
            {uiText("已保存的会话历史仍在 Pi 原生目录中保留。在任意项目目录重新运行 ")}<code>piw</code>{uiText(" 后，当前页面会自动重连并恢复会话。")}
          </p>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "6px" }}>
            <button
              type="button"
              class="btn-primary"
              disabled={reconnectingManual}
              onClick={() => void handleManualReconnect()}
            >
              {reconnectingManual ? uiText("正在重连…") : uiText("立即重连")}
            </button>
          </div>
          {reconnectNotice ? (
            <p role="status" style={{ margin: "4px 0 0", color: "var(--warn)", fontSize: "13px" }}>
              {reconnectNotice}
            </p>
          ) : null}
        </section>
      </main>
    );
  }

  const currentProject = projects.find((p) => p.projectId === currentProjectId);
  const activeProjectSummary = useMemo(
    () =>
      currentProject
        ? { projectId: currentProject.projectId, name: currentProject.name, cwd: currentProject.cwd }
        : null,
    [currentProject?.projectId, currentProject?.name, currentProject?.cwd]
  );
  const modalProject =
    projectModal.mode === "manage"
      ? projects.find((p) => p.projectId === projectModal.projectId) || currentProject || null
      : null;

  const openScheduledTasks = () => {
    closeDrawer();
    if (automationsOpen) return;
    navigateAutomationTab("schedules");
    setWorkspaceView("automations");
  };

  const workspaceLoadNotice = workspaceLoadFailure ? (
    <div class="toast-stack has-toasts">
      <div class="toast-item error">
        <span class="toast-content toast-message" role="alert">{workspaceLoadFailure.message}</span>
        <div class="toast-actions">
          <button
            type="button"
            class="btn-secondary"
            onClick={() => void loadInitialWorkspace(workspaceLoadFailure.target)}
          >
            {uiText("重试")}
          </button>
          {workspaceLoadFailure.target.session ? (
            <button
              type="button"
              class="btn-ghost-sm"
              onClick={() =>
                void loadInitialWorkspace({
                  projectId: workspaceLoadFailure.target.projectId,
                  requireSession: false
                })
              }
            >
              {uiText("打开默认会话")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  ) : null;

  if (!snapshot && workspaceView === "config") {
    return (
      <div class="app-shell config-open">
        {workspaceLoadNotice}
        {configModule ? (
          <configModule.ConfigWorkspace
            onSaveDefaultPermission={handleSetDefaultPermissionMode}
            open
            activePanel={configPanel}
            onSelectPanel={(panel) => {
              hashSyncModeRef.current = "push";
              setConfigPanel(panel);
              setConfigEditorMode("form");
            }}
            scope={configScope}
            onScopeChange={setConfigScope}
            editorMode={configEditorMode}
            onEditorModeChange={setConfigEditorMode}
            tuiTab={configTuiTab}
            onTuiTabChange={setConfigTuiTab}
            onClose={closeConfigPanel}
            appearanceState={appearanceHistory.current}
            browserDark={browserDark}
            macAppearance={macAppearance}
            quotas={quotas}
            onRefreshQuotas={(force) => void refreshQuotas(Boolean(force))}
            onChangeAppearance={updateAppearance}
            onReplaceAppearance={replaceAppearance}
            onUndoAppearance={undoAppearance}
            onConfigSynced={syncModelConfig}
            onServiceStopped={() => setServiceStopped(true)}
            onRestartService={handleRestartService}
            onInstallManagedPi={handleInstallManagedPi}
            welcomeGuideCompleted={welcomeGuideState.completed}
            onResetWelcomeGuide={() => {
              setGuideRequested(true);
              setWelcomeGuideState(resetWelcomeGuide());
              reopenOnboarding();
              closeConfigPanel();
              pushToast(uiText("已重置新手引导，可重新体验快速上手步骤。"), "info");
            }}
            serviceRestarting={serviceRestarting}
            activeProject={activeProjectSummary}
            projectTrustStatus={currentProject?.trustNotice}
            availableModels={globalAvailableModels}
            configRevision={configRevision}
            lastConfigResource={lastConfigResource}
            onNotify={pushToast}
          />
        ) : (
          <div class="config-ws-host wb-empty-note" role="status">{uiText("加载中…")}</div>
        )}
      </div>
    );
  }

  if (!snapshot && projects.length === 0) {
    if (automationsOpen) {
      const content = automationsModule ? (
        <automationsModule.ScheduledTasks open projects={projects} currentProjectId=""
          refreshSeq={automationsRefreshSeq} tab={automationTab} runId={automationRunId} onNavigate={navigateAutomationTab}
          onClose={returnToConversation} onNotify={pushToast} />
      ) : automationsLoadError ? (
        <div class="config-ws-host wb-empty-note" role="alert">
          <p>{uiText("定时任务模块加载失败（可能因本地服务已更新）。")}</p>
          <div style={{ display: "flex", gap: "8px", justifyContent: "center", marginTop: "10px" }}>
            <button type="button" class="btn-primary btn-xs" onClick={() => setLazyRetrySeq((n) => n + 1)}>{uiText("重试")}</button>
            <button type="button" class="btn-secondary btn-xs" onClick={() => window.location.reload()}>{uiText("刷新页面")}</button>
            <button type="button" class="btn-secondary btn-xs" onClick={returnToConversation}>{uiText("返回")}</button>
          </div>
        </div>
      ) : (
        <div class="config-ws-host wb-empty-note" role="status">{uiText("加载中…")}</div>
      );
      return <>{workspaceLoadNotice}{content}</>;
    }
    return (
      <main class="auth-gate">
        {workspaceLoadNotice}
        <section class="auth-card">
          <div class="brand-title auth-brand"><BrandMark size={26} />Pi Studio</div>
          <LanguageSelect />
          <h1>{uiText("打开第一个项目")}</h1>
          <p>{uiText("选择一个本地目录，Pi 会在该目录中读取文件、运行命令并与你对话。")}</p>
          <button
            ref={firstProjectButtonRef}
            type="button"
            class="btn-primary"
            onClick={() => setProjectModal({ open: true, mode: "create" })}
          >{uiText("添加本地项目")}</button>
          <button type="button" class="ui-btn ui-btn-ghost" onClick={openScheduledTasks}>{uiText("定时任务")}</button>
        </section>
        <ProjectModal
          open={projectModal.open}
          mode={projectModal.mode}
          project={null}
          onClose={() => setProjectModal((prev) => ({ ...prev, open: false }))}
          onCreateProject={handleCreateProject}
          onUpdateProject={handleUpdateProject}
          onAddFolder={(pid, path, makeDefault) => handleAddFolders(pid, [path], makeDefault)}
          onAddFolders={handleAddFolders}
          onRemoveFolder={handleRemoveFolder}
          onDeleteProject={handleDeleteProject}
        />
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main class="auth-gate">
        {workspaceLoadNotice ?? (
          <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>{uiText("正在初始化项目与 Pi 会话…")}</div>
        )}
      </main>
    );
  }

  const currentTurn = snapshot.turns.at(-1);
  const activeSessionStatus = snapshot.statusLabel === "等待输入" ? "waiting_input"
    : snapshot.statusLabel === "运行中" ? "running" : undefined;
  const imageCommandRunning = currentTurn?.status === "running" && currentTurn.userMessage.kind === "command";
  const extEntries = Object.entries(snapshot.extensionStatuses).filter(
    ([key]) =>
      key !== "pi-studio-goal" &&
      key !== "pi-studio-goal-recovery" &&
      key !== "pi-studio-plan" &&
      key !== "pi-studio-todo" &&
      key !== "pi-studio-permission" &&
      key !== "pi-studio-review" &&
      (key !== "pi-studio-image" || !imageCommandRunning)
  );
  const supportsImages = Boolean(snapshot.model?.input.includes("image"));
  const firstPromptSnippet = snapshot.turns[0]?.userMessage.text?.replace(/\s+/g, " ").trim();
  const histMatch = (sessionsByProject[currentProjectId] || []).find(
    (s) =>
      (snapshot.sessionFile && s.filePath === snapshot.sessionFile) ||
      (snapshot.sessionId && s.sessionId === snapshot.sessionId)
  );
  const fallbackSessionTitle =
    firstPromptSnippet || histMatch?.name || histMatch?.firstMessage || undefined;
  const latestTurnMetrics = (() => {
    for (let i = snapshot.turns.length - 1; i >= 0; i--) {
      const t = snapshot.turns[i];
      if (t && t.status !== "running" && t.metrics?.decodeTps !== undefined) {
        return t.metrics;
      }
    }
    return undefined;
  })();
  const archiveProject = archiveProjectId
    ? sessionScopes.find((p) => p.projectId === archiveProjectId)
    : undefined;
  const shellClasses = [
    "app-shell",
    !sidebarOpen ? "sidebar-collapsed" : "",
    workbenchOpen && !automationsOpen ? "workbench-open" : "workbench-closed",
    workbenchOpen && workbenchMaximized && !phoneLayout && !automationsOpen ? "workbench-maximized" : "",
    automationsOpen ? "automations-open" : "",
    workspaceView === "config" ? "config-open" : "",
    workspaceView === "archive" && archiveProject ? "archive-open" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={shellRef}
      class={shellClasses}
      style={{ "--sidebar-w": `${effectiveSidebarWidth}px`, "--wb-width": `${effectiveWorkbenchWidth}px` }}
    >
      {activeTheme.capabilities.backdrop ? (
        <PrismBackdrop
          visualMode={activeTheme.visualMode}
          showMatrix={activeTheme.fx.prismMatrix}
          showSnow={activeTheme.fx.prismSnow}
        />
      ) : null}
      <Sidebar
        drawer={sidebarIsDrawer}
        open={sidebarOpen}
        projects={projects}
        standalone={standalone}
        currentProjectId={currentProjectId}
        sessionsByProject={sessionsByProject}
        activeSessionKey={snapshot.sessionKey}
        activeSessionFile={snapshot.sessionFile}
        activeSessionStatus={activeSessionStatus}
        sessionUiState={sessionUiState}
        loadingSessions={loadingSessions}
        focusSearchSeq={focusSearchSeq}
        onSelectProject={handleSelectProject}
        onNewSession={handleNewSession}
        onResumeSession={handleResumeSession}
        onOpenSessionLibrary={openArchiveView}
        onSessionAction={handleSessionAction}
        onBatchSessionAction={handleBatchSessionAction}
        onRefreshAll={handleRefreshAllClick}
        onOpenCreateProject={handleOpenCreateProject}
        onOpenManageProject={handleOpenManageProject}
        onOpenCreateWorktree={handleOpenCreateWorktree}
        orphanWorktreesByProject={orphanWorktreesByProject}
        onOpenOrphanWorktrees={handleOpenOrphanWorktrees}
        onOpenSettings={handleOpenGeneralSettings}
        pageFullscreen={pageFullscreen}
        onToggleFullscreen={toggleFullscreen}
        appearance={appearance}
        resolvedTheme={resolvedTheme}
        onSelectPalette={handleSelectPalette}
        onSelectColorScheme={handleSelectColorScheme}
        onTogglePrismOption={handleTogglePrismOption}
        versionControl={studioVersionControl}
        onOpenAutomations={openScheduledTasks}
        automationsOpen={automationsOpen}
        activeAutomationRuns={activeAutomationRuns}
        onOpenMissionControl={handleOpenMissionControl}
        onOpenShortcuts={handleOpenShortcuts}
        onToggleSidebar={toggleSidebar}
        onCloseMobileSidebar={closeDrawer}
        sidebarWidth={effectiveSidebarWidth}
        sidebarMaxWidth={computeSidebarMaxWidth()}
        onStartResizeSidebar={startResizeSidebar}
        onResetSidebarWidth={resetSidebarWidth}
        onNudgeSidebarWidth={nudgeSidebarWidth}
      />

      {workspaceView === "archive" && archiveProject ? (
        <SessionArchiveView
          project={archiveProject}
          onReconnect={async session => {
            if (confirmReconnect(session)) await reconnectFolder(archiveProject.projectId, session);
          }}
          sidebarCollapsed={!sidebarOpen}
          refreshSeq={archiveRefreshSeq}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
          onClose={() => {
            hashSyncModeRef.current = "push";
            setWorkspaceView("chat");
          }}
          onChanged={(session, from, action) => {
            handleSessionMoved(archiveProject.projectId, session, from);
            if (action === "delete") pushToast(uiText("已删除会话"), "info");
          }}
          onRequestDelete={(proj, session, from) => setDeleteDialog({ project: proj, session, from })}
          onNotify={pushToast}
        />
      ) : null}

      {deleteDialog ? (
        <SessionLibraryDialog
          project={deleteDialog.project}
          session={deleteDialog.session}
          from={deleteDialog.from}
          onClose={() => setDeleteDialog(undefined)}
          onDeleted={(session, from) => {
            handleSessionMoved(deleteDialog.project.projectId, session, from);
            if (connectionState !== "connected") setArchiveRefreshSeq((n) => n + 1);
            pushToast(uiText("已删除会话"), "info");
          }}
        />
      ) : null}

      {batchDeleteDialog ? (
        <SessionBatchDeleteDialog
          project={batchDeleteDialog.project}
          sessions={batchDeleteDialog.sessions}
          pinnedPaths={batchDeleteDialog.pinnedPaths}
          from={batchDeleteDialog.from}
          onClose={() => setBatchDeleteDialog(undefined)}
          onCompleted={(result, requestedSessions) => {
            const okKeys = new Set(result.succeeded.map((item) => `${item.folderId}\0${item.sessionId}\0${item.fileName}`));
            const removed = requestedSessions.filter((s) => okKeys.has(`${s.folderId}\0${s.sessionId}\0${s.fileName}`));
            handleSessionsBatchMoved(batchDeleteDialog.project.projectId, removed, batchDeleteDialog.from);
            if (connectionState !== "connected") setArchiveRefreshSeq((n) => n + 1);
            if (result.succeeded.length > 0 && result.failed.length === 0) {
              pushToast(uiText("已删除 {0} 条会话", result.succeeded.length), "info");
              batchDeleteDialog.onDone?.();
            } else if (result.succeeded.length > 0) {
              pushToast(
                uiText("已删除 {0} 条会话，{1} 条已跳过（{2}）", result.succeeded.length, result.failed.length, result.failed[0]!.error),
                "warning"
              );
            } else {
              pushToast(result.failed[0]?.error || uiText("批量删除会话失败。"), "error");
            }
          }}
        />
      ) : null}

      {(() => {
        activeSessionKeyForOnboardingRef.current = snapshot.sessionKey;
        const hasRealSnapshotModel = Boolean(
          snapshot.model &&
          snapshot.model.id &&
          snapshot.model.id !== "unknown" &&
          snapshot.model.provider &&
          snapshot.model.provider !== "unknown"
        );
        const hasZeroModels =
          snapshot.processState === "ready" &&
          snapshot.availableModels.length === 0 &&
          !hasRealSnapshotModel &&
          globalAvailableModels.length === 0;
        const showWelcomeGuide =
          !welcomeGuideState.completed &&
          (guideRequested || hasZeroModels || welcomeGuideState.activeStep > 1) &&
          snapshot.turns.length === 0 &&
          !snapshot.tuiTerminalId;
        const showModelOnboarding =
          !showWelcomeGuide &&
          hasZeroModels &&
          !onboardingDismissed &&
          snapshot.turns.length === 0 &&
          !snapshot.tuiTerminalId;
        const showPinnedSummary = Boolean(currentProject && pinnedSummaryOpen && !workbenchOpen);
        const summaryProps = {
          id: summaryPanelId,
          branch: snapshot.worktree?.branchName,
          turnsCount: snapshot.turns.length,
          overview: {
            snapshot,
            folders: effectiveWorkbenchProject?.folders ?? currentProject?.folders,
            onJump: (turnId: string, checks = false) => {
              setSearchJump({ sessionKey: snapshot.sessionKey, turnId, checks });
            },
            onReview: openReviewInWorkbench,
            onInspect: handleInspectSubagent,
            onDraft: appendRepairDraft,
            onPreview: openImageLightbox,
            onOpenFile: openFileInWorkbench
          },
          terminalActive: terminalPtyRunning,
          onOpenReview: (path?: string) => openReviewInWorkbench(null, path),
          onOpenFiles: openFilesInWorkbench,
          onOpenTerminal: openTerminalPinned
        };
        const overviewSlot = !currentProject ? null : workbenchOpen
          ? !workbenchMaximized && !workbenchOverlaysChat && workspaceView === "chat" && !automationsOpen && (
            <SessionOverviewPreview {...summaryProps} />
          )
          : (
            <SessionOverviewToggle
              panelId={summaryPanelId}
              open={showPinnedSummary}
              onToggle={() => setPinnedSummaryOpen((open) => !open)}
            />
          );
        return (
      <main class={`main-pane${snapshot.turns.length === 0 && !snapshot.tuiTerminalId && !showModelOnboarding && !showWelcomeGuide ? " is-empty-hero" : ""}${showWelcomeGuide || showModelOnboarding ? " is-onboarding" : ""}`}>
        <HeaderBar
          key={snapshot.sessionKey}
          project={currentProject}
          snapshot={snapshot}
          fallbackSessionTitle={fallbackSessionTitle}
          connectionState={connectionState}
          sidebarCollapsed={!sidebarOpen}
          workbenchOpen={workbenchOpen}
          quotas={quotas}
          quotaStatus={quotaStatus}
          onEnsureFreshQuotas={ensureFreshQuotas}
          onRefreshQuotas={() => void refreshQuotas(true)}
          onOpenProviderSettings={() => openConfigPanel("providers")}
          onOpenUsageAnalytics={() => openConfigPanel("usage")}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
          onToggleWorkbench={toggleWorkbench}
          overviewSlot={overviewSlot}
          onRenameSession={async (name) => {
            try {
              await renameSession(snapshot.sessionKey, name);
              await refreshSessionsList(currentProjectId);
            } catch (err) {
              pushToast(err instanceof Error ? err.message : uiText("重命名失败"), "error");
            }
          }}
          onOpenServiceDialog={() => openConfigPanel("service")}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onFindConversation={trigger => setFindRequest({
            sessionKey: snapshot.sessionKey,
            close: () => {
              setFindRequest(undefined);
              trigger.focus({ preventScroll: true });
            }
          })}
          onOpenTreeDrawer={() => setTreeDrawerOpen(true)}
          onOpenBtw={() => setBtwDrawer((prev) => ({ open: true, question: "", triggerSeq: prev.triggerSeq + 1 }))}
          onOpenRecap={() => setRecapOpen(true)}
          onOpenInitAgents={snapshot.cwd ? () => setInitAgentsModal({ open: true, guidance: "" }) : undefined}
          onExportHandoff={() => {
            if (!snapshot.isStreaming) {
              void handleSend({ message: "/export" });
            }
          }}
          onExportRaw={async () => {
            try {
              const res = await exportSessionRaw(snapshot.sessionKey);
              downloadMarkdownFile(res.filename, res.markdown);
              pushToast(uiText("已导出原始对话记录：{0}", res.filename), "info");
            } catch (err) {
              pushToast(err instanceof Error ? err.message : uiText("导出原始记录失败"), "error");
            }
          }}
        />

        {serviceReconnectMode !== "idle" ? (
          <div class="top-notice warn" role="status">
            <span class="top-notice-content">
              <AlertIcon />
              <span>{uiText("本地 Pi Studio 服务正在重启，恢复连接后将自动刷新当前页面…")}</span>
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
              <button
                type="button"
                class="btn-secondary"
                onClick={() => window.location.reload()}
              >{uiText("刷新页面")}</button>
            </div>
          </div>
        ) : staleService.detected ? (
          <div class="top-notice warn" role="status">
            <span class="top-notice-content">
              <AlertIcon />
              <span>
                {staleService.canRestart
                  ? uiText("检测到本地 Pi Studio 已更新，当前后台进程仍在运行旧版本（可能导致新功能接口不可用）。")
                  : uiText("当前后台进程仍在运行旧版本；请在终端执行 piw restart 后刷新页面。")}
              </span>
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
              {staleService.canRestart ? (
                <button
                  type="button"
                  class="btn-primary"
                  disabled={serviceRestarting}
                  onClick={() => void handleRestartService(false)}
                >
                  {serviceRestarting ? uiText("正在重启…") : uiText("立即重启服务")}
                </button>
              ) : (
                <button
                  type="button"
                  class="btn-secondary"
                  onClick={() => window.location.reload()}
                >{uiText("刷新页面")}</button>
              )}
            </div>
          </div>
        ) : null}

        {(() => {
          const effectiveTrust = currentProject?.trustNotice ?? snapshot.trustNotice;
          return effectiveTrust && effectiveTrust.status === "untrusted_skipped" ? (
            <div class="top-notice warn" role="status">
              <span class="top-notice-content">
                <AlertIcon />
                <span>{uiText("此项目的本地扩展尚未受信任：{0}。在 Pi 终端运行 /trust 可更改设置。", effectiveTrust.resources.join(", "))}</span>
              </span>
            </div>
          ) : null;
        })()}

        {snapshot.processState === "crashed" ? (
          <div class="top-notice error" role="alert">
            <span class="top-notice-content">
              <AlertIcon />
              <span>{snapshot.processError || uiText("Pi 子进程意外退出，任务已中断。")}</span>
            </span>
            <button type="button" class="btn-secondary" disabled={recovering} onClick={() => void handleRecoverCrash()}>
              {recovering ? uiText("恢复中…") : uiText("从已保存历史恢复 Pi 进程")}
            </button>
          </div>
        ) : null}

        {extEntries.length > 0 ? (
          <div class="ext-status-strip">
            {extEntries.map(([k, v]) => (
              <span key={k}>
                {k === "pi-studio-image" ? uiText(v) : <><strong>{k}</strong>：{v}</>}
              </span>
            ))}
          </div>
        ) : null}

        {snapshot.worktree ? (
          <div class="wt-banner" role="region" aria-label={uiText("隔离 Worktree 控制条")}>
            <div class="wt-banner-info">
              <span class={`wt-banner-badge${snapshot.worktree.status === "merged" ? " is-merged" : ""}`}>
                <GitBranchIcon size={12} />
                {snapshot.worktree.branchName}
              </span>
              <span class="wt-banner-meta">
                {uiText("基线：{0}", snapshot.worktree.baseBranch)}
                {snapshot.worktree.status === "merged" ? ` · ${uiText("已保守回流")}` : ""}
              </span>
            </div>
            <div class="wt-banner-actions">
              <button
                type="button"
                class={snapshot.worktree.setupScriptPending ? "btn-primary-sm" : "btn-ghost-sm"}
                onClick={() =>
                  setWorktreeSetupModal({
                    projectId: snapshot.projectId,
                    worktreeId: snapshot.worktree!.worktreeId,
                    branchName: snapshot.worktree!.branchName
                  })
                }
              >
                {snapshot.worktree.setupScriptPending ? uiText("待授权初始化脚本") : uiText("初始化脚本")}
              </button>
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() =>
                  setWorktreeBringBackModal({
                    projectId: snapshot.projectId,
                    worktreeId: snapshot.worktree!.worktreeId
                  })
                }
              >
                {uiText("对比与回流")}
              </button>
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() =>
                  setWorktreeCleanupModal({
                    projectId: snapshot.projectId,
                    worktreeId: snapshot.worktree!.worktreeId,
                    branchName: snapshot.worktree!.branchName
                  })
                }
              >
                {uiText("清理 Worktree")}
              </button>
            </div>
          </div>
        ) : null}

        {snapshot.tuiTerminalId ? (
          <div class="tui-banner" role="status">
            <span class="top-notice-content">
              <AlertIcon />
              <span>{uiText("当前会话已移交至工作台「Pi TUI」交互运行（单写入者保护：Web 输入暂挂，退出后自动恢复）。")}</span>
            </span>
            <div class="tui-banner-actions">
              <button
                type="button"
                class="btn-secondary"
                onClick={() => {
                  setTerminalSubMode("pty");
                  if (terminalDockMode === "unpinned") {
                    setTerminalMinimized(false);
                  } else {
                    openTerminalPinned();
                  }
                }}
              >{uiText("查看终端")}</button>
              <button type="button" class="btn-primary" onClick={() => void handleTuiReturn()}>{uiText("归还 Web 控制权")}</button>
            </div>
          </div>
        ) : null}

        <div class={showPinnedSummary ? "conversation-layout has-summary" : "conversation-layout"}>
          {currentProject && !workbenchOpen ? (
            <SessionOverviewCard key={snapshot.sessionKey} {...summaryProps} open={showPinnedSummary}
              onAction={() => { workbenchOpenedFromSummary.current = true; }} />
          ) : null}
          <div class="conversation-reading">
        <TurnList
          findRequest={findRequest?.sessionKey === snapshot.sessionKey ? findRequest : undefined}
          searchJump={searchJump}
          onSearchJumpConsumed={handleSearchJumpConsumed}
          key={snapshot.sessionKey}
          sessionKey={snapshot.sessionKey}
          pendingHistory={pendingHistory}
          scrollToBottomSeq={sendScrollSeq}
          projectName={snapshot.projectId === STANDALONE_SCOPE_ID ? uiText("无项目会话") : currentProject?.name || snapshot.projectName}
          cwd={snapshot.cwd}
          projectFolders={effectiveWorkbenchProject?.folders ?? currentProject?.folders}
          sessionView={sessionView}
          suggestProjectTasks={Boolean(currentProject && !hasZeroModels && snapshot.projectId !== STANDALONE_SCOPE_ID)}
          emptySlot={snapshot.turns.length > 0 ? undefined : showWelcomeGuide ? (
            <WelcomeGuideStage
              projectName={snapshot.projectId === STANDALONE_SCOPE_ID ? uiText("无项目会话") : currentProject?.name || snapshot.projectName}
              hasProject={snapshot.projectId !== STANDALONE_SCOPE_ID}
              availableModels={snapshot.availableModels.length ? snapshot.availableModels : globalAvailableModels}
              currentModel={snapshot.model}
              guideState={welcomeGuideState}
              appearance={appearance}
              resolvedTheme={resolvedTheme}
              onSelectPalette={handleSelectPalette}
              onSelectColorScheme={handleSelectColorScheme}
              onChangeStep={handleChangeWelcomeStep}
              onMarkStep={handleMarkWelcomeGuideStep}
              onSyncModels={async (payload) => {
                syncModelConfig(payload);
                await handleOnboardingModelsReady();
              }}
              onRefreshQuotas={(force) => void refreshQuotas(Boolean(force))}
              onOpenWorkbench={() => setWorkbenchOpen(true)}
              onInsertSamplePrompt={(prompt) => {
                appendRepairDraft(snapshot.sessionKey,prompt);
              }}
              onOpenUserGuide={() => {
                if (isDesktopApp()) {
                  void openExternalUrl(new URL("/guide.html", window.location.origin).href);
                  return;
                }
                window.open("/guide.html", "_blank", "noopener,noreferrer");
              }}
              onComplete={handleCompleteWelcomeGuide}
              onNotify={(msg, kind) => pushToast(msg, kind === "saved" ? "info" : kind ?? "info")}
            />
          ) : showModelOnboarding ? (
            <ModelOnboardingStage
              projectName={snapshot.projectId === STANDALONE_SCOPE_ID ? uiText("无项目会话") : currentProject?.name || snapshot.projectName}
              quotas={quotas}
              onModelsReady={handleOnboardingModelsReady}
              onDismiss={dismissOnboarding}
              onOpenFullProviders={() => openConfigPanel("providers")}
              onNotify={pushToast}
            />
          ) : activeTheme.capabilities.emptyDashboard && activeTheme.fx.prismDashboard ? (() => {
            const [heroBefore = "", heroAfter = ""] = uiText("在 {0} 中，想做点什么？", "\u0000").split("\u0000");
            return (
              <section class="empty-hero" aria-labelledby="workspace-title">
                <h1 id="workspace-title" class="empty-hero-title">
                  {heroBefore}
                  <span class="empty-hero-project" data-tooltip={snapshot.cwd}>
                    {snapshot.projectId === STANDALONE_SCOPE_ID ? uiText("无项目会话") : currentProject?.name || snapshot.projectName}
                  </span>
                  {heroAfter}
                </h1>
                <PrismEmptyDashboard
                  title={activeTheme.themeDef.dashboardTitle}
                  onOpenUsageAnalytics={() => openConfigPanel("usage")}
                />
              </section>
            );
          })() : undefined}
          cancellingSubagentId={cancellingSubagentId}
          onOpenFile={openFileInWorkbench}
          onOpenTurnDiff={openTurnDiffInWorkbench}
          onReviewTurn={handleReviewTurn}
          onRepair={appendRepairDraft}
          onTurnFilesReverted={handleTurnFilesReverted}
          onInspectSubagent={handleInspectSubagent}
          onCancelSubagent={handleCancelSubagentClick}
          onNotify={pushToast}
          onOpenAnswerLink={openAnswerLink}
          sessionBusy={
            snapshot.isStreaming ||
            snapshot.isCompacting ||
            snapshot.isRetrying ||
            snapshot.pendingDialogs.length > 0 ||
            snapshot.queue.steering.length > 0 ||
            snapshot.queue.followUp.length > 0 ||
            Boolean(snapshot.tuiTerminalId)
          }
          onRewindTurnToComposer={handleRewindTurnToComposer}
          onOpenProviderSettings={handleOpenProviderSettings}
          onForkTurn={handleForkTurn}
          onPreviewImages={openImageLightbox}
        />

        <Composer
          project={effectiveWorkbenchProject}
          sessionScopeId={snapshot.projectId}
          scopeOptions={standalone && !snapshot.turns.length && !snapshot.isStreaming && !snapshot.tuiTerminalId && !showWelcomeGuide
            ? [...projects.map(project => ({ value: project.projectId, label: project.name })),
               { value: standalone.projectId, label: uiText("不绑定项目") }] : undefined}
          onChangeDraftScope={(projectId, moveInput) => handleNewSession(projectId, undefined, moveInput)}
          sessionFile={snapshot.sessionFile}
          cwd={snapshot.cwd}
          sessionKey={snapshot.sessionKey}
          isStreaming={snapshot.isStreaming}
          isGeneratingImage={imageCommandRunning || Boolean(snapshot.extensionStatuses["pi-studio-image"])}
          isCompacting={snapshot.isCompacting}
          supportsImages={supportsImages}
          model={snapshot.model}
          availableModels={snapshot.availableModels}
          execution={snapshot.execution}
          codexFast={snapshot.codexFast}
          enabledModels={snapshot.enabledModels}
          thinkingLevel={snapshot.thinkingLevel}
          availableThinkingLevels={snapshot.availableThinkingLevels}
          permissionState={permissionState}
          osSandbox={snapshot.osSandbox}
          acpSessionAutoApprove={snapshot.acpSessionAutoApprove}
          acpApprovalBusy={Boolean(snapshot.isCompacting || snapshot.isRetrying || snapshot.pendingDialogs.length)}
          acpApprovalConnected={connectionState === "connected"}
          permissionUpdating={permissionUpdating}
          updatingContextWindow={updatingContextWindow}
          stats={snapshot.stats}
          latestTurnMetrics={latestTurnMetrics}
          commands={snapshot.commands}
          spellcheck={appearance.details?.spellcheck}
          smartPunctuation={appearance.details?.smartPunctuation}
          queue={snapshot.queue}
          widgets={snapshot.extensionWidgets}
          pendingDialogs={snapshot.pendingDialogs}
          externalDraftInjection={externalDraft}
          sessionUserPrompts={sessionUserPrompts}
          showPrismHud={activeTheme.capabilities.composerHud}
          useNebulaSlider={activeTheme.capabilities.nebulaSlider}
          quotas={quotas}
          onOpenUsageAnalytics={() => openConfigPanel("usage")}
          planBanner={
            planState?.active ? (
              <PlanBanner
                state={planState}
                busy={snapshot.isStreaming || snapshot.isCompacting}
                disabled={
                  snapshot.processState === "crashed" ||
                  snapshot.processState === "stopped" ||
                  Boolean(snapshot.tuiTerminalId)
                }
                providerSupported={supportsPiToolGuard(snapshot.model?.provider)}
                onApprove={async (activePlan) => {
                  const flags = [
                    `--rev ${activePlan.revision}`,
                    activePlan.leafId ? `--leaf ${activePlan.leafId}` : "",
                    activePlan.sessionId ? `--session ${activePlan.sessionId}` : ""
                  ]
                    .filter(Boolean)
                    .join(" ");
                  await handleSend({ message: `/plan approve ${flags}` });
                }}
                onApproveAsGoal={async (activePlan) => {
                  const flags = [
                    `--rev ${activePlan.revision}`,
                    activePlan.leafId ? `--leaf ${activePlan.leafId}` : "",
                    activePlan.sessionId ? `--session ${activePlan.sessionId}` : "",
                    "--goal"
                  ]
                    .filter(Boolean)
                    .join(" ");
                  await handleSend({ message: `/plan approve ${flags}` });
                }}
                onApproveWithTaskBoard={
                  snapshot.projectId && Boolean(planState.plan)
                    ? async (activePlan) => {
                        if (!activePlan.plan) return;
                        const activeFolderId = snapshot.worktree
                          ? `worktree:${snapshot.worktree.worktreeId}`
                          : effectiveWorkbenchProject?.folders.find((f) => f.path === snapshot.cwd)?.folderId;
                        const created = await createProjectTaskBoard(snapshot.projectId, {
                          ...(activeFolderId ? { folderId: activeFolderId } : {}),
                          fromPlan: activePlan.plan
                        });
                        setTaskBoardRefreshSeq((n) => n + 1);
                        setWorkbenchOpen(true);
                        setWbOpenReq({
                          type: "tasks",
                          boardId: created.board.id,
                          seq: ++wbReqSeqRef.current
                        });
                        const flags = [
                          `--rev ${activePlan.revision}`,
                          activePlan.leafId ? `--leaf ${activePlan.leafId}` : "",
                          activePlan.sessionId ? `--session ${activePlan.sessionId}` : "",
                          "--goal",
                          `--board ${created.board.id}`
                        ]
                          .filter(Boolean)
                          .join(" ");
                        await handleSend({ message: `/plan approve ${flags}` });
                      }
                    : undefined
                }
                onRevise={(activePlan) => {
                  const title = activePlan.plan?.title ? `「${activePlan.plan.title}」` : "";
                  restorePromptToComposer(snapshot.sessionKey, uiText("请调整方案{0}：", title), undefined, { append: true });
                }}
                onStop={async () => {
                  await handleSend({ message: "/plan stop" });
                }}
                onOpenFile={(filePath) => openFileInWorkbench(filePath, "file")}
              />
            ) : null
          }
          goalBanner={
            goalState?.active ? (
              <div class="goal-mode-banner" role="status" aria-label={uiText("目标模式")}>
                <div class="goal-mode-banner-main">
                  <span class="goal-mode-pill">
                    <span class="goal-mode-pulse" aria-hidden="true" />
                    <TargetIcon size={13} />
                    <span>{uiText("目标模式")}</span>
                  </span>
                  <span class="goal-mode-objective" data-tooltip={goalState.goal}>{goalState.goal}</span>
                </div>
                <div class="goal-mode-banner-meta">
                  {!!goalState.repairs && <span class="goal-mode-round">
                    {uiText("修复 {0}/{1}",goalState.repairs,goalState.repairLimit ?? 2)}
                  </span>}
                  {goalState.checkProgress && <span class="goal-check-progress">
                    {uiText("命令成功 {0}/{1}",goalState.checkProgress.passed,goalState.checkProgress.total)}
                  </span>}
                  <span class="goal-mode-round">
                    {uiText("第 {0}/{1} 轮", goalState.round, goalState.maxRounds)} · <GoalTimer startedAt={goalState.startedAt} />
                  </span>
                  <button
                    type="button"
                    class="btn-secondary goal-mode-edit-btn"
                    disabled={stoppingGoal || savingGoalEdit}
                    onClick={() =>
                      setGoalEditTarget({
                        mode: "active",
                        goal: goalState.goal,
                        round: goalState.round,
                        maxRounds: goalState.maxRounds,
                        streaming: Boolean(snapshot.isStreaming)
                      })
                    }
                  >
                    <PencilIcon size={11} />
                    <span>{uiText("编辑目标")}</span>
                  </button>
                  <button
                    type="button"
                    class="btn-secondary goal-mode-stop-btn"
                    disabled={stoppingGoal}
                    onClick={async () => {
                      if (stoppingGoal) return;
                      setStoppingGoal(true);
                      try {
                        const res = await stopSessionGoal(snapshot.sessionKey);
                        acceptSessionSnapshot(res.snapshot);
                        pushToast(uiText("已停止目标模式"), "info");
                      } catch (err) {
                        pushToast(err instanceof Error ? err.message : uiText("停止目标失败"), "error");
                      } finally {
                        setStoppingGoal(false);
                      }
                    }}
                  >
                    <StopIcon size={11} />
                    <span>{uiText(stoppingGoal ? "停止中…" : "停止目标")}</span>
                  </button>
                </div>
              </div>
            ) : !planState?.active && snapshot.extensionStatuses["pi-studio-goal-recovery"] ? (
              <PausedGoal key={snapshot.sessionKey} raw={snapshot.extensionStatuses["pi-studio-goal-recovery"]}
                busy={snapshot.isStreaming || snapshot.isCompacting || snapshot.isRetrying ||
                  snapshot.processState === "crashed" || snapshot.processState === "stopped" || !!snapshot.tuiTerminalId}
                send={handleSend}
                onEdit={({ goal, round, maxRounds }) =>
                  setGoalEditTarget({
                    mode: "paused",
                    goal,
                    round,
                    maxRounds,
                    streaming: false
                  })
                } />
            ) : null
          }
          todoBanner={
            todoState ? (
              <TodoStepsBanner
                sessionKey={snapshot.sessionKey}
                state={todoState}
                isStreaming={snapshot.isStreaming}
              />
            ) : null
          }
          disabled={
            snapshot.processState === "crashed" ||
            snapshot.processState === "stopped" ||
            Boolean(snapshot.tuiTerminalId)
          }
          onSend={handleSend}
          onAbort={handleAbort}
          onPromoteFollowUp={handlePromoteFollowUp}
          onRecallFollowUp={handleRecallFollowUp}
          onReorderFollowUps={handleReorderFollowUps}
          onDeleteFollowUp={handleDeleteFollowUp}
          onRespondDialog={handleRespondDialog}
          onReviewChanges={snapshot.sessionFileChanges?.some(file=>!file.reverted)
            ? path => {
                const target = snapshot.sessionFileChanges?.find(file => !file.reverted && file.path === path);
                if (target) openReviewInWorkbench(null,target.path);
                else pushToast(uiText("找不到这次变更，请刷新会话后重试。"), "warning");
              } : undefined}
          onChangeModel={(provider, modelId) => {
            const wasStreaming = snapshot.isStreaming;
            void changeModel(snapshot.sessionKey, provider, modelId)
              .then((res) => {
                if (wasStreaming) {
                  pushToast(uiText("已切换为 {0}，将在下一步或下一轮生效", res.model?.name || modelId), "info");
                }
              })
              .catch((err) =>
                pushToast(err instanceof Error ? err.message : uiText("切换模型失败"), "error")
              );
          }}
          onChangeThinking={(level: ThinkingLevel) => {
            const wasStreaming = snapshot.isStreaming;
            void changeThinkingLevel(snapshot.sessionKey, level)
              .then(({ thinkingLevel }) => {
                if (thinkingLevel !== level) {
                  pushToast(uiText("当前模型已将思考强度调整为 {0}", thinkingLevelText(thinkingLevel)), "info");
                } else if (wasStreaming) {
                  pushToast(uiText("已调整思考强度为 {0}，将在下一步或下一轮生效", thinkingLevelText(level)), "info");
                }
              })
              .catch((err) =>
                pushToast(err instanceof Error ? err.message : uiText("切换思考档位失败"), "error")
              );
          }}
          onChangePermissionMode={handleChangePermissionMode}
          onSetDefaultPermissionMode={mode => { void handleSetDefaultPermissionMode(mode); }}
          onOpenPermissionSettings={() => openConfigPanel("general")}
          onChangeOsSandbox={(override) => {
            void updateSessionOsSandbox(snapshot.sessionKey, { override })
              .then((res) => {
                acceptSessionSnapshot(res.snapshot);
                pushToast(
                  override === "on"
                    ? uiText("已为本会话开启 OS 级真沙箱")
                    : uiText("已为本会话关闭 OS 级真沙箱"),
                  "info"
                );
              })
              .catch((err) =>
                pushToast(err instanceof Error ? err.message : uiText("切换 OS 沙箱失败"), "error")
              );
          }}
          onOpenSandboxSettings={() => openConfigPanel("sandbox")}
          onChangeAcpApproval={handleChangeAcpApproval}
          onChangeContextWindow={async (provider, modelId, contextWindow) => {
            if (updatingContextWindow) return;
            setUpdatingContextWindow(true);
            try {
              const res = await updateModelContextWindow({
                provider,
                modelId,
                contextWindow,
                sessionKey: snapshot.sessionKey
              });
              if (res.snapshot) {
                acceptSessionSnapshot(res.snapshot);
              } else {
                setSnapshot((prev) =>
                  prev?.sessionKey === snapshot.sessionKey ? { ...prev, availableModels: res.availableModels } : prev
                );
              }
              const sizeText =
                contextWindow === null
                  ? uiText("默认大小")
                  : contextWindow >= 1_000_000
                    ? `${(contextWindow / 1_000_000).toFixed(contextWindow % 1_000_000 === 0 ? 0 : 1)}M`
                    : `${Math.round(contextWindow / 1000)}K`;
              pushToast(
                res.deferred > 0
                  ? uiText("已写入 models.json（{0}），当前任务结束后生效", sizeText)
                  : contextWindow === null
                    ? uiText("已恢复默认上下文窗口并同步到 models.json")
                    : uiText("已更新上下文窗口为 {0} 并同步到 models.json", sizeText),
                "info"
              );
            } catch (err) {
              pushToast(err instanceof Error ? err.message : uiText("更新上下文窗口失败"), "error");
            } finally {
              setUpdatingContextWindow(false);
            }
          }}
          onCompact={async () => {
            try {
              const res = await compactSession(snapshot.sessionKey);
              acceptSessionSnapshot(res.snapshot);
              pushToast(uiText("上下文压缩完成"), "info");
            } catch (err) {
              const msg = err instanceof Error ? err.message : uiText("压缩上下文失败");
              pushToast(msg, msg === uiText("已取消上下文压缩") ? "info" : "error");
            }
          }}
          onHandoff={() => {
            if (snapshot.turns.length === 0) {
              pushToast(uiText("当前会话暂无可交接的对话内容。"), "warning");
              return;
            }
            setHandoffModal({ open: true, goal: "", autoGenerate: true });
          }}
          onOpenModelSettings={() => openConfigPanel("models")}
          onOpenOnboarding={hasZeroModels ? () => {
            if (showWelcomeGuide) {
              handleChangeWelcomeStep(2);
            } else if (showModelOnboarding) {
              const title = document.getElementById("onboard-title");
              const feed = title?.closest(".feed-scroll");
              if (feed) feed.scrollTop = 0;
              title?.focus({ preventScroll: true });
            } else if (snapshot.turns.length === 0 && !snapshot.tuiTerminalId) {
              reopenOnboarding();
            } else {
              openConfigPanel("providers");
            }
          } : undefined}
          onPreviewImages={openImageLightbox}
          emptyCentered={snapshot.turns.length === 0 && !snapshot.tuiTerminalId && !showModelOnboarding && !showWelcomeGuide}
        />
            {activeTheme.visualMode && activeTheme.fx.prismSnow && workspaceView === "chat" && !automationsOpen && !workbenchOpen && (
              <ParticleToggle
                mode={activeTheme.visualMode}
                label={activeTheme.themeDef.particleToggleLabels?.hide ?? "隐藏飘雪"}
                onHide={togglePrismSnow}
              />
            )}
          </div>
        </div>
      </main>
        );
      })()}

      {workbenchEverOpened ? (
        <>
          <div
            class="workbench-drawer-scrim"
            aria-hidden="true"
            onClick={toggleWorkbench}
          />
          <div
            class="workbench-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={uiText("调整工作台宽度")}
            tabIndex={workbenchOpen && !workbenchOverlaysChat ? 0 : -1}
            aria-valuemin={320}
            aria-valuemax={maxWorkbenchWidth}
            aria-valuenow={effectiveWorkbenchWidth}
            onDblClick={() => saveWorkbenchWidth(410)}
            onKeyDown={e => {
              const step = e.shiftKey ? 32 : 8;
              const width = e.key === "ArrowLeft" ? effectiveWorkbenchWidth + step
                : e.key === "ArrowRight" ? effectiveWorkbenchWidth - step
                : e.key === "Home" ? 320 : e.key === "End" ? 740 : e.key === "Enter" ? 410 : undefined;
              if (width === undefined) return;
              e.preventDefault();
              saveWorkbenchWidth(width);
            }}
            onPointerDown={startResizeWorkbench}
          />
          {workbenchModule ? (
            <workbenchModule.WorkbenchPane key={snapshot.sessionKey}
              visible={workbenchOpen && workspaceView === "chat" && !automationsOpen}
            project={effectiveWorkbenchProject}
            snapshot={snapshot}
            onError={(message) => pushToast(message, "error")}
            onNotify={pushToast}
            openRequest={wbOpenReq}
            onRequestHandled={consumeWorkbenchRequest}
            workspaceRefreshSeq={workspaceRefreshSeq}
            gitRefreshSeq={gitRefreshSeq}
            taskBoardRefreshSeq={taskBoardRefreshSeq}
            subagentUpdateSeq={subagentUpdateSeq}
            cancellingSubagentId={cancellingSubagentId}
            onCancelSubagent={(runId) => void handleCancelSubagent(runId)}
            onTurnFilesReverted={handleTurnFilesReverted}
            terminalDockMode={terminalDockMode}
            terminalActive={terminalPtyRunning || Boolean(snapshot.tuiTerminalId)}
            onPinTerminal={openTerminalPinned}
            onTerminalTabActiveChange={setWbTerminalActive}
            onTerminalSlotRectChange={setTerminalSlotRect}
            onManageProject={snapshot.projectId === STANDALONE_SCOPE_ID ? undefined : (proj) =>
              setProjectModal({ open: true, mode: "manage", projectId: proj.projectId })
            }
            onNewSessionInFolder={(pid, fid) => void handleNewSession(pid, fid)}
            onAddToChat={(refText, onApplied) => {
              const seq = ++draftSeqRef.current;
              setExternalDraft({
                sessionKey: snapshot.sessionKey,
                text: refText,
                seq,
                append: true,
                onApplied: () => {
                  setExternalDraft(current => current?.seq === seq ? null : current);
                  onApplied?.();
                  pushToast(uiText("已添加到聊天输入框"), "info");
                }
              });
            }}
            onRunReview={(command) => void handleSend({ message: command }).catch(() => {})}
            onRunTaskPrompt={async (prompt) => {
              await handleSend({ message: prompt });
            }}
            onRelayTaskInNewSession={async ({ boardId, title, prompt, folderId }) => {
              const targetProjectId = snapshot.projectId || currentProjectId;
              const effectiveFolderId = snapshot.worktree
                ? `worktree:${snapshot.worktree.worktreeId}`
                : folderId || effectiveWorkbenchProject?.folders.find((f) => f.path === snapshot.cwd)?.folderId;
              const created = await createNewSession(targetProjectId, effectiveFolderId);
              const nextSnap = created.snapshot;
              saveSessionWorkbenchPane(resolveSessionWorkbenchKey(nextSnap), {
                open: true,
                maximized: false
              });
              hashSyncModeRef.current = "push";
              showSession(nextSnap);
              returnToConversation();
              if (title) {
                void renameSession(nextSnap.sessionKey, title).catch(() => {});
              }
              setWorkbenchOpen(true);
              setWbOpenReq({
                type: "tasks",
                boardId,
                seq: ++wbReqSeqRef.current
              });
              restorePromptToComposer(nextSnap.sessionKey, prompt, undefined, { append: false });
              pushToast(uiText("已创建干净接力会话并注入前置契约笔记，确认后发送即可执行"), "info");
              await refreshSessionsList(targetProjectId);
            }}
            reviewDisabled={
              snapshot.isStreaming ||
              snapshot.isCompacting ||
              snapshot.processState === "crashed" ||
              snapshot.processState === "stopped" ||
              Boolean(snapshot.tuiTerminalId) ||
              !supportsPiToolGuard(snapshot.model?.provider)
            }
            maximized={workbenchMaximized && !phoneLayout}
            canMaximize={!phoneLayout}
            sidebarOpen={sidebarOpen}
            onToggleSidebar={workbenchMaximized ? toggleSidebar : undefined}
            onToggleMaximize={toggleWorkbenchMaximize}
            onClosePane={toggleWorkbench}
            onDirtyStateChange={handleWorkbenchDirtyChange}
              onActiveTabChange={handleWorkbenchTabChange}
              onPreviewImages={openImageLightbox}
            />
          ) : workbenchLoadError ? (
            <aside id="workspace-workbench" class="workbench-pane wb-empty-note" role="alert">
              <p>{uiText("工作台模块加载失败（可能因本地服务已更新）。")}</p>
              <div style={{ display: "flex", gap: "8px", justifyContent: "center", marginTop: "10px" }}>
                <button type="button" class="btn-primary btn-xs" onClick={() => setLazyRetrySeq((n) => n + 1)}>{uiText("重试")}</button>
                <button type="button" class="btn-secondary btn-xs" onClick={() => window.location.reload()}>{uiText("刷新页面")}</button>
                <button type="button" class="btn-secondary btn-xs" onClick={toggleWorkbench}>{uiText("收起")}</button>
              </div>
            </aside>
          ) : (
            <aside id="workspace-workbench" class="workbench-pane wb-empty-note" role="status">
              {uiText("加载中…")}
            </aside>
          )}
        </>
      ) : null}

      {terminalModule ? (
        <terminalModule.TerminalPanel
          sessionView={sessionView}
          appearance={appearance}
          project={effectiveWorkbenchProject}
          snapshot={snapshot}
          hostVisible={workspaceView === "chat" && !automationsOpen}
          workbenchOpen={workbenchOpen}
          workbenchTerminalActive={wbTerminalActive}
          slotRect={terminalSlotRect}
          dockMode={terminalDockMode}
          minimized={terminalMinimized}
          subMode={terminalSubMode}
          resolvedTheme={resolvedTheme}
          onChangeDockMode={changeTerminalDock}
          onSetMinimized={setTerminalMinimized}
          onChangeSubMode={setTerminalSubMode}
          onOpenPinnedTab={openTerminalPinned}
          onSendPrompt={(text) => handleSend({ message: text })}
          onAbortSession={async () => {
            await handleAbort();
          }}
          onTuiTakeover={handleTuiTakeover}
          onTuiReturn={handleTuiReturn}
          onActivePtyChange={setTerminalPtyRunning}
          onNotify={pushToast}
        />
      ) : null}

      <div class="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      <div
        ref={toastPopoverRef}
        class={`toast-stack ${toasts.length > 0 ? "has-toasts" : ""}${toasts.some((toast) => toast.archivedChat) ? " has-archive-toast" : ""}`}
        role="region"
        aria-label={uiText("通知")}
        popover={supportsToastPopover ? "manual" : undefined}
        onFocusIn={(event) => {
          const previous = event.relatedTarget;
          if (previous instanceof HTMLElement && !event.currentTarget.contains(previous)) {
            toastReturnFocusRef.current = previous;
          }
        }}
      >
        {toasts.map((t) => {
          const archivedChat = t.archivedChat;
          const restoring = restoringArchive.has(t.id);
          const messageId = `toast-message-${t.id}`;
          return (
            <div
              key={t.id}
              data-toast-id={t.id}
              class={`toast-item ${t.notifyType}`}
              onMouseEnter={() => pauseToastDismiss(t.id)}
              onMouseLeave={() => { if (!archivedChat) scheduleToastDismiss(t.id, 2400); }}
              onFocusIn={() => pauseToastDismiss(t.id)}
              onFocusOut={(e) => {
                if (!archivedChat && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  scheduleToastDismiss(t.id, 2400);
                }
              }}
            >
              <span class={`toast-badge ${t.notifyType}`} aria-hidden="true">
                {archivedChat ? <ArchiveIcon size={14} /> : t.notifyType === "info" ? <CheckIcon size={13} /> : <AlertIcon size={13} />}
              </span>
              <div class="toast-content">
                <span id={messageId} class="toast-message">{t.message}</span>
                {archivedChat ? (
                  <div class="toast-actions">
                    <button type="button" class="btn-secondary" disabled={restoring} aria-describedby={messageId}
                      onClick={() => openArchiveView(archivedChat.project)}>{uiText("查看")}</button>
                    <button type="button" class="btn-primary" aria-disabled={restoring} aria-describedby={messageId}
                      onClick={() => void handleUndoArchive(t.id, archivedChat)}>
                      {uiText(restoring ? "正在撤销…" : "撤销")}
                    </button>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                class="toast-close-btn"
                onClick={() => dismissToast(t.id)}
                aria-label={uiText("关闭通知")}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          );
        })}
      </div>

      <ProjectModal
        open={projectModal.open}
        mode={projectModal.mode}
        project={modalProject}
        onClose={() => setProjectModal((prev) => ({ ...prev, open: false }))}
        onCreateProject={handleCreateProject}
        onUpdateProject={handleUpdateProject}
        onAddFolder={(pid, path, makeDefault) => handleAddFolders(pid, [path], makeDefault)}
        onAddFolders={handleAddFolders}
        onRemoveFolder={handleRemoveFolder}
        onDeleteProject={handleDeleteProject}
      />

      {configModule ? <configModule.ConfigWorkspace
        onSaveDefaultPermission={handleSetDefaultPermissionMode}
        open={workspaceView === "config"}
        activePanel={configPanel}
        onSelectPanel={(panel) => {
          hashSyncModeRef.current = "push";
          setConfigPanel(panel);
          setConfigEditorMode("form");
        }}
        scope={configScope}
        onScopeChange={setConfigScope}
        editorMode={configEditorMode}
        onEditorModeChange={setConfigEditorMode}
        tuiTab={configTuiTab}
        onTuiTabChange={setConfigTuiTab}
        onClose={closeConfigPanel}
        appearanceState={appearanceHistory.current}
        browserDark={browserDark}
        macAppearance={macAppearance}
        quotas={quotas}
        onRefreshQuotas={(force) => void refreshQuotas(Boolean(force))}
        onChangeAppearance={updateAppearance}
        onReplaceAppearance={replaceAppearance}
        onUndoAppearance={undoAppearance}
        onConfigSynced={syncModelConfig}
        onServiceStopped={() => setServiceStopped(true)}
        onRestartService={handleRestartService}
        onInstallManagedPi={handleInstallManagedPi}
        welcomeGuideCompleted={welcomeGuideState.completed}
        onResetWelcomeGuide={() => {
          setGuideRequested(true);
          setWelcomeGuideState(resetWelcomeGuide());
          reopenOnboarding();
          closeConfigPanel();
          if (snapshot.turns.length > 0) {
            void handleNewSession();
          }
          pushToast(uiText("已重置新手引导，可重新体验快速上手步骤。"), "info");
        }}
        serviceRestarting={serviceRestarting}
        activeProject={activeProjectSummary}
        projectTrustStatus={currentProject?.trustNotice}
        availableModels={snapshot.availableModels ?? globalAvailableModels}
        configRevision={configRevision}
        lastConfigResource={lastConfigResource}
        onNotify={pushToast}
      /> : workspaceView === "config" ? <div class="config-ws-host wb-empty-note" role="status">{uiText("加载中…")}</div> : null}
      {shortcutsModule ? <shortcutsModule.ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} /> : null}
      {goalEditModule ? (
        <goalEditModule.GoalEditModal
          target={goalEditTarget}
          saving={savingGoalEdit}
          onClose={() => setGoalEditTarget(null)}
          onSave={async ({ goal, maxRounds, steer }) => {
            if (!snapshot) return;
            setSavingGoalEdit(true);
            try {
              const res = await updateSessionGoal(snapshot.sessionKey, { goal, maxRounds, steer });
              acceptSessionSnapshot(res.snapshot);
              setGoalEditTarget(null);
            } finally {
              setSavingGoalEdit(false);
            }
          }}
        />
      ) : null}
      {missionControlModule ? (
        <missionControlModule.MissionControlModal
          open={missionControlOpen}
          onClose={() => setMissionControlOpen(false)}
          onJumpToSession={(projectId, sessionKey) => {
            setWorkspaceView("chat");
            void handleSelectProject(projectId);
            const matching = (sessionsByProject[projectId] ?? []).find(
              (s) => s.activeSessionKey === sessionKey || `${projectId}:${s.sessionId}` === sessionKey
            );
            if (matching) {
              void handleResumeSession(projectId, matching);
            }
          }}
          onJumpToTaskBoard={(projectId, boardId) => {
            setWorkspaceView("chat");
            void Promise.resolve(handleSelectProject(projectId)).then(() => {
              setWorkbenchOpen(true);
              setWbOpenReq({
                type: "tasks",
                boardId,
                seq: ++wbReqSeqRef.current
              });
            });
          }}
          onOpenMemoryDrafts={() => openConfigPanel("memory")}
          onOpenAutomations={openScheduledTasks}
          onNotify={pushToast}
        />
      ) : null}
      {automationsModule ? (
        <automationsModule.ScheduledTasks
          open={automationsOpen}
          projects={projects}
          currentProjectId={currentProjectId}
          refreshSeq={automationsRefreshSeq}
          tab={automationTab}
          runId={automationRunId}
          onNavigate={navigateAutomationTab}
          onClose={returnToConversation}
          onNotify={pushToast}
        />
      ) : automationsOpen ? (
        <div class="config-ws-host wb-empty-note" role={automationsLoadError ? "alert" : "status"}>
          {automationsLoadError ? (
            <>
              <p>{uiText("定时任务模块加载失败（可能因本地服务已更新）。")}</p>
              <div style={{ display: "flex", gap: "8px", justifyContent: "center", marginTop: "10px" }}>
                <button type="button" class="btn-primary btn-xs" onClick={() => setLazyRetrySeq((n) => n + 1)}>{uiText("重试")}</button>
                <button type="button" class="btn-secondary btn-xs" onClick={() => window.location.reload()}>{uiText("刷新页面")}</button>
                <button type="button" class="btn-secondary btn-xs" onClick={returnToConversation}>{uiText("返回对话")}</button>
              </div>
            </>
          ) : (
            uiText("加载中…")
          )}
        </div>
      ) : null}
      {commandPaletteModule ? (
        <commandPaletteModule.CommandPalette
          open={commandPaletteOpen}
        projects={projects}
        standalone={standalone}
        currentProjectId={currentProjectId}
        effectiveProject={effectiveWorkbenchProject}
        activeSessionKey={snapshot?.sessionKey}
        activeWorktreeFolderId={snapshot?.worktree?.folderId}
        sessionsByProject={sessionsByProject}
        sessionUiState={sessionUiState}
        commands={snapshot?.commands ?? []}
        hasBranchTree={Boolean(snapshot && snapshot.turns.length > 0)}
        onClose={() => setCommandPaletteOpen(false)}
        onSelectProject={(pid) => {
          setWorkspaceView("chat");
          void handleSelectProject(pid);
        }}
        onResumeSession={(pid, sess) => {
          setWorkspaceView("chat");
          void handleResumeSession(pid, sess);
        }}
        onOpenFile={(folderId, relPath) => {
          setWorkspaceView("chat");
          openFileInWorkbench(relPath, "file", undefined, { folderId, relPath });
        }}
        onAddFileToChat={(mention) => {
          if (!snapshot?.sessionKey) return;
          setWorkspaceView("chat");
          setExternalDraft({
            sessionKey: snapshot.sessionKey,
            text: mention,
            seq: ++draftSeqRef.current,
            append: true
          });
          pushToast(uiText("已添加到聊天输入框"), "info");
        }}
        onRunCommand={(cmdText) => {
          if (!snapshot?.sessionKey) return;
          setWorkspaceView("chat");
          setExternalDraft({
            sessionKey: snapshot.sessionKey,
            text: cmdText,
            seq: ++draftSeqRef.current
          });
        }}
        onNewSession={() => {
          setWorkspaceView("chat");
          void handleNewSession();
        }}
        onOpenCreateWorktree={
          currentProject
            ? () => {
                setWorkspaceView("chat");
                setWorktreeCreateProject(currentProject);
              }
            : undefined
        }
        onOpenBranchTree={() => {
          setWorkspaceView("chat");
          setTreeDrawerOpen(true);
        }}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        onToggleWorkbench={() => {
          setWorkspaceView("chat");
          toggleWorkbench();
        }}
        onMaximizeWorkbench={() => {
          setWorkspaceView("chat");
          toggleWorkbenchMaximize();
        }}
        onToggleTerminal={() => {
          setWorkspaceView("chat");
          if (terminalDockMode === "unpinned") {
            setTerminalMinimized((m) => !m);
          } else {
            setWorkbenchOpen(true);
            setWbOpenReq({ type: "terminal", seq: ++wbReqSeqRef.current });
          }
        }}
        onToggleTheme={toggleQuickTheme}
        onApplyAppearanceProfile={(profile) => {
          changeAppearance(state => "appearance" in profile
            ? { appearance: profile.appearance, layers: [] }
            : toggleProfile(state, profile, resolvedTheme));
        }}
        onOpenSettingsPanel={(panel) => openConfigPanel(panel)}
        onOpenAutomations={openScheduledTasks}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onFocusSidebarSearch={() => {
          setSidebarOpen(true);
          setFocusSearchSeq((n) => n + 1);
        }}
      />
      ) : null}
      {treeDrawerModule ? (
        <treeDrawerModule.SessionTreeDrawer
          open={treeDrawerOpen}
          sessionKey={snapshot.sessionKey}
          sessionBusy={
            snapshot.isStreaming ||
            snapshot.isCompacting ||
            snapshot.queue.followUp.length > 0 ||
            Boolean(snapshot.tuiTerminalId)
          }
          onClose={() => setTreeDrawerOpen(false)}
          onNavigated={(res) => {
            showSession(res.snapshot);
            if (!res.cancelled && (res.editorText || res.editorImages?.length)) {
              restorePromptToComposer(res.snapshot.sessionKey, res.editorText, res.editorImages, { append: true });
            }
            if (!res.cancelled) {
              pushToast(uiText("已切换到目标分支节点。"), "info");
            }
          }}
          onForkFromEntry={handleForkTurn}
          onError={(message) => pushToast(message, "error")}
        />
      ) : null}
      {handoffModule ? (
        <handoffModule.HandoffModal
          open={handoffModal.open}
          sessionKey={snapshot.sessionKey}
          initialGoal={handoffModal.goal}
          autoGenerate={handoffModal.autoGenerate}
          onClose={() => setHandoffModal((prev) => ({ ...prev, open: false }))}
          onCommit={async ({ prompt, title, autoSend }) => {
            const targetProjectId = snapshot.projectId || currentProjectId;
            const targetProject = sessionScopes.find((p) => p.projectId === targetProjectId);
            const targetFolderId = targetProject?.folders.find((f) => f.path === snapshot.cwd)?.folderId;
            const created = await createNewSession(targetProjectId, targetFolderId);
            const nextSnap = created.snapshot;
            hashSyncModeRef.current = "push";
            showSession(nextSnap);
            returnToConversation();
            if (title) {
              void renameSession(nextSnap.sessionKey, title).catch(() => {});
            }
            if (autoSend) {
              setSendScrollSeq((n) => n + 1);
              const clientRequestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
              await sendPrompt(nextSnap.sessionKey, { message: prompt, clientRequestId });
              pushToast(uiText("已交接到新会话并开始执行"), "info");
            } else {
              restorePromptToComposer(nextSnap.sessionKey, prompt, undefined, { append: false });
              pushToast(uiText("已创建新会话并填入交接简报"), "info");
            }
            await refreshSessionsList(targetProjectId);
          }}
        />
      ) : null}
      <SideQuestionDrawer
        open={btwDrawer.open}
        sessionKey={snapshot.sessionKey}
        initialQuestion={btwDrawer.question}
        triggerSeq={btwDrawer.triggerSeq}
        onClose={() => setBtwDrawer((prev) => ({ ...prev, open: false }))}
        onCopied={() => pushToast(uiText("已复制旁白回答"), "info")}
      />
      {recapModule ? (
        <recapModule.RecapModal
          open={recapOpen}
          sessionKey={snapshot.sessionKey}
          onClose={() => setRecapOpen(false)}
          onFillNextStep={(text) => {
            restorePromptToComposer(snapshot.sessionKey, text, undefined, { append: true });
            pushToast(uiText("已将下一步建议填入输入框"), "info");
          }}
        />
      ) : null}
      {initAgentsModule ? (
        <initAgentsModule.InitAgentsModal
          open={initAgentsModal.open}
          sessionKey={snapshot.sessionKey}
          initialGuidance={initAgentsModal.guidance}
          onClose={() => setInitAgentsModal((prev) => ({ ...prev, open: false }))}
          onSaved={(targetPath) => {
            pushToast(uiText("已写入 {0}", targetPath), "info");
          }}
        />
      ) : null}
      {checkpointTarget?.sessionKey === snapshot.sessionKey && workspaceView === "chat" ? (
        <CheckpointRevertModal
          key={JSON.stringify([checkpointTarget.sessionKey, checkpointTarget.turnId])}
          sessionKey={checkpointTarget.sessionKey}
          turnId={checkpointTarget.turnId}
          initialPreview={checkpointTarget.initialPreview}
          allowConversationOnly
          onClose={() => setCheckpointTarget(current => current === checkpointTarget ? null : current)}
          onReverted={(res) => {
            const target = checkpointTarget;
            setCheckpointTarget(current => current === target ? null : current);
            if (res.snapshot.sessionKey !== target.sessionKey) return;
            if (displayedSessionKey.current === target.sessionKey &&
                navigationSeqRef.current === target.navigationSeq) {
              acceptSessionSnapshot(res.snapshot);
              if (res.revertedPaths.length > 0) setGitRefreshSeq((n) => n + 1);
            }
            restorePromptToComposer(
              target.sessionKey,
              res.editorText ?? target.fallbackText,
              res.editorImages ?? target.fallbackImages,
              { append: true }
            );
            pushToast(
              res.revertedPaths.length > 0
                ? uiText("已撤回 {0} 轮并恢复 {1} 个文件，原提问已放回输入框", res.revertedTurnIds.length, res.revertedPaths.length)
                : uiText("已撤回 {0} 轮到输入框（原回答保留在 /tree）", res.revertedTurnIds.length),
              "info"
            );
          }}
        />
      ) : null}
      <ImageLightbox state={lightbox} onClose={() => setLightbox(null)} onNotify={pushToast} />
      {worktreeCreateProject ? (
        <WorktreeCreateModal
          project={worktreeCreateProject}
          onClose={() => setWorktreeCreateProject(null)}
          onCreated={(res) => {
            const projId = worktreeCreateProject.projectId;
            setWorktreeCreateProject(null);
            setCurrentProjectId(projId);
            setWorkspaceView("chat");
            showSession(res.snapshot);
            void refreshSessionsList(projId);
            void fetchProjectWorktrees(projId)
              .then((w) => setWorktreesByProject((prev) => ({ ...prev, [projId]: w.worktrees })))
              .catch(() => {});
            pushToast(uiText("已创建隔离 Worktree 会话：{0}", res.worktree.branchName), "info");
            if (res.setupScript && !res.setupScript.alreadyApproved) {
              setWorktreeSetupModal({
                projectId: projId,
                worktreeId: res.worktree.worktreeId,
                branchName: res.worktree.branchName,
                initialScript: res.setupScript
              });
            }
          }}
        />
      ) : null}
      {worktreeSetupModal ? (
        <WorktreeSetupScriptModal
          projectId={worktreeSetupModal.projectId}
          worktreeId={worktreeSetupModal.worktreeId}
          branchName={worktreeSetupModal.branchName}
          initialScript={worktreeSetupModal.initialScript}
          onClose={() => setWorktreeSetupModal(null)}
          onRan={(res) => {
            pushToast(
              res.ok ? uiText("初始化脚本执行成功") : uiText("初始化脚本执行失败（退出码 {0}）", res.exitCode),
              res.ok ? "info" : "error"
            );
            if (snapshot?.sessionKey) {
              void fetchSessionSnapshot(snapshot.sessionKey)
                .then((fresh) => showSession(fresh.snapshot))
                .catch(() => {});
            }
          }}
        />
      ) : null}
      {worktreeBringBackModal ? (
        <WorktreeBringBackModal
          projectId={worktreeBringBackModal.projectId}
          worktreeId={worktreeBringBackModal.worktreeId}
          onClose={() => setWorktreeBringBackModal(null)}
          onMerged={(res) => {
            setWorktreeBringBackModal(null);
            pushToast(uiText("已保守回流到母分支（{0}）：{1}", res.shortHash, res.summary), "info");
            if (snapshot?.sessionKey) {
              void fetchSessionSnapshot(snapshot.sessionKey)
                .then((fresh) => showSession(fresh.snapshot))
                .catch(() => {});
            }
          }}
        />
      ) : null}
      {worktreeCleanupModal ? (
        <WorktreeCleanupModal
          projectId={worktreeCleanupModal.projectId}
          worktreeId={worktreeCleanupModal.worktreeId}
          branchName={worktreeCleanupModal.branchName}
          onClose={() => setWorktreeCleanupModal(null)}
          onRemoved={(wtId) => {
            const pid = worktreeCleanupModal.projectId;
            setWorktreeCleanupModal(null);
            setWorktreeOrphansProject(null);
            pushToast(uiText("已安全清理隔离 Worktree"), "info");
            void refreshSessionsList(pid);
            void fetchProjectWorktrees(pid)
              .then((w) => setWorktreesByProject((prev) => ({ ...prev, [pid]: w.worktrees })))
              .catch(() => {});
            if (snapshot?.worktree?.worktreeId === wtId) {
              void openProjectDefault(pid).then((r) => showSession(r.snapshot)).catch(() => {});
            }
          }}
        />
      ) : null}
      {worktreeOrphansProject ? (
        <WorktreeOrphansModal
          project={worktreeOrphansProject}
          orphans={orphanWorktreesByProject[worktreeOrphansProject.projectId] ?? []}
          onClose={() => setWorktreeOrphansProject(null)}
          onSelectCleanup={(wt) => {
            setWorktreeCleanupModal({
              projectId: worktreeOrphansProject.projectId,
              worktreeId: wt.worktreeId,
              branchName: wt.branchName
            });
          }}
        />
      ) : null}
    </div>
  );
}
