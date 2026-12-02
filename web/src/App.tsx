import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type {
  ExtensionDialogResponsePayload,
  ExtensionNotification,
  HistoricalSessionMeta,
  ImageContent,
  ProviderQuotasPayload,
  RegisteredProject,
  SessionSnapshot,
  ThinkingLevel,
  WsServerMessage
} from "@shared/types";
import { AuthGate } from "./components/AuthGate";
import { Composer } from "./components/Composer";
import { HeaderBar } from "./components/HeaderBar";
import { AlertIcon, CheckIcon, CloseIcon } from "./components/Icons";
import { ProjectModal } from "./components/ProjectModal";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { Sidebar } from "./components/Sidebar";
import {
  TerminalPanel,
  type TerminalDockMode,
  type TerminalSubMode
} from "./components/TerminalPanel";
import { TurnList } from "./components/TurnList";
import { WorkbenchPane, type WorkbenchOpenRequest } from "./components/WorkbenchPane";
import {
  APPEARANCE_STORAGE_KEYS,
  type AppearancePrefs,
  DEFAULT_APPEARANCE,
  applyAppearanceToDocument,
  computeQuickThemeToggle,
  readStoredAppearance,
  resolveColorScheme,
  writeStoredAppearance
} from "./lib/appearance";
import {
  abortSession,
  addProjectFolder,
  changeModel,
  changeThinkingLevel,
  checkAuthSession,
  compactSession,
  connectSessionWs,
  createNewSession,
  createProject,
  deleteProject,
  exchangeAuthCode,
  fetchProjects,
  fetchProjectSessions,
  fetchProviderQuotas,
  openProjectDefault,
  recoverSession,
  removeProjectFolder,
  renameSession,
  respondExtensionDialog,
  restartService,
  resumeProjectSession,
  returnFromTui,
  sendPrompt,
  setApiErrorListeners,
  startTuiTakeover,
  updateModelContextWindow,
  updateProject
} from "./lib/api";
import { matchAppShortcut } from "./lib/shortcuts";

const WB_OPEN_STORAGE_KEY = "pi-web-workbench-open";
const WB_WIDTH_STORAGE_KEY = "pi-web-workbench-width";
const TERM_DOCK_STORAGE_KEY = "pi-web-terminal-dock";

function readStoredTerminalDock(): TerminalDockMode {
  try {
    if (localStorage.getItem(TERM_DOCK_STORAGE_KEY) === "unpinned") return "unpinned";
  } catch {
    // ignore
  }
  return "pinned";
}

function readOsDarkPreference(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function readStoredWorkbenchOpen(): boolean {
  try {
    const raw = localStorage.getItem(WB_OPEN_STORAGE_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore
  }
  return typeof window !== "undefined" ? window.innerWidth >= 1200 : true;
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

function parseHashParams(): { code?: string; project?: string; sessionKey?: string } {
  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
  const params = new URLSearchParams(raw);
  return {
    code: params.get("code") || undefined,
    project: params.get("project") || undefined,
    sessionKey: params.get("session") || undefined
  };
}

export function App() {
  const [authState, setAuthState] = useState<"checking" | "unauthenticated" | "authenticated">("checking");
  const [authError, setAuthError] = useState<string | undefined>();
  const [projects, setProjects] = useState<RegisteredProject[]>([]);
  const [currentProjectId, setCurrentProjectId] = useState<string>("");
  const [sessionsByProject, setSessionsByProject] = useState<Record<string, HistoricalSessionMeta[]>>({});
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [connectionState, setConnectionState] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 860 : false
  );
  const [workbenchOpen, setWorkbenchOpen] = useState<boolean>(() => readStoredWorkbenchOpen());
  const [workbenchWidth, setWorkbenchWidth] = useState<number>(() => readStoredWorkbenchWidth());
  const [wbOpenReq, setWbOpenReq] = useState<WorkbenchOpenRequest | null>(null);

  const [projectModal, setProjectModal] = useState<{ open: boolean; mode: "create" | "manage"; projectId?: string }>({
    open: false,
    mode: "create"
  });
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: "appearance"
  });
  const [serviceStopped, setServiceStopped] = useState(false);
  const [staleService, setStaleService] = useState<{ detected: boolean; canRestart: boolean }>({
    detected: false,
    canRestart: false
  });
  const [serviceRestarting, setServiceRestarting] = useState(false);
  const [quotas, setQuotas] = useState<ProviderQuotasPayload | null>(null);
  const [quotasLoading, setQuotasLoading] = useState(false);
  const [toasts, setToasts] = useState<ExtensionNotification[]>([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [externalDraft, setExternalDraft] = useState<{ text: string; seq: number } | null>(null);
  const [appearance, setAppearance] = useState<AppearancePrefs>(() => readStoredAppearance());
  const [osDark, setOsDark] = useState<boolean>(() => readOsDarkPreference());
  const [extensionTitle, setExtensionTitle] = useState<string | null>(null);
  const [updatingContextWindow, setUpdatingContextWindow] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [focusSearchSeq, setFocusSearchSeq] = useState(0);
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
  const toastPopoverRef = useRef<HTMLDivElement>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const lastPromotedToastIdRef = useRef<string>("");
  const draftSeqRef = useRef(0);
  const wbReqSeqRef = useRef(0);
  const restartingRef = useRef(false);
  const quotasLoadingRef = useRef(false);
  const prevStreamingRef = useRef(false);

  const refreshQuotas = useCallback(async (force = false) => {
    if (quotasLoadingRef.current && !force) return;
    quotasLoadingRef.current = true;
    setQuotasLoading(true);
    try {
      const data = await fetchProviderQuotas(force);
      setQuotas(data);
    } catch {
      // Ignore transient quota errors silently in background
    } finally {
      quotasLoadingRef.current = false;
      setQuotasLoading(false);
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
    (message: string, notifyType: "info" | "warning" | "error" = "info") => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, message, notifyType, timestamp: Date.now() }]);
      scheduleToastDismiss(id, notifyType === "error" ? 6500 : 4800);

      const docWithNotify = document as Document & { ariaNotify?: (text: string) => void };
      if (typeof docWithNotify.ariaNotify === "function") {
        docWithNotify.ariaNotify(message);
      } else {
        setLiveAnnouncement("");
        window.setTimeout(() => setLiveAnnouncement(message), 20);
      }
    },
    [scheduleToastDismiss]
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const t of timers.values()) {
        window.clearTimeout(t);
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const el = toastPopoverRef.current;
    if (!el || typeof el.showPopover !== "function") return;
    const latestId = toasts[toasts.length - 1]?.id || "";
    try {
      if (toasts.length > 0) {
        const isOpen = typeof el.matches === "function" ? el.matches(":popover-open") : false;
        if (!isOpen) {
          el.showPopover();
        } else if (latestId && latestId !== lastPromotedToastIdRef.current) {
          // Re-promote above any currently open modal <dialog>
          el.hidePopover();
          el.showPopover();
        }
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
  }, [toasts]);

  useEffect(() => {
    setExtensionTitle(null);
  }, [snapshot?.sessionKey]);

  const currentProjectForTitle = projects.find((p) => p.projectId === currentProjectId);

  useEffect(() => {
    if (extensionTitle) {
      document.title = extensionTitle;
      return;
    }
    const projName = currentProjectForTitle?.name || snapshot?.projectName;
    const sessName = snapshot?.sessionName;
    if (sessName && projName) {
      document.title = `${sessName} · ${projName} — Pi Studio`;
    } else if (projName) {
      document.title = `${projName} — Pi Studio`;
    } else {
      document.title = "Pi Studio · 本地工作台";
    }
  }, [extensionTitle, currentProjectForTitle?.name, snapshot?.projectName, snapshot?.sessionName]);

  useEffect(() => {
    applyAppearanceToDocument(appearance);
  }, [appearance]);

  useEffect(() => {
    const storageKeySet = new Set<string>(APPEARANCE_STORAGE_KEYS);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || storageKeySet.has(e.key)) {
        setAppearance(readStoredAppearance());
      }
    };
    window.addEventListener("storage", onStorage);

    const mq =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const onMqChange = (e: MediaQueryListEvent) => {
      setOsDark(e.matches);
    };
    mq?.addEventListener("change", onMqChange);

    return () => {
      window.removeEventListener("storage", onStorage);
      mq?.removeEventListener("change", onMqChange);
    };
  }, []);

  const updateAppearance = useCallback((patch: Partial<AppearancePrefs>) => {
    setAppearance((prev) => {
      const next: AppearancePrefs = { ...prev, ...patch };
      writeStoredAppearance(next);
      return next;
    });
  }, []);

  const resetAppearance = useCallback(() => {
    const next: AppearancePrefs = { ...DEFAULT_APPEARANCE };
    writeStoredAppearance(next);
    setAppearance(next);
  }, []);

  const resolvedTheme = resolveColorScheme(appearance.theme, osDark);

  useEffect(() => {
    if (shellRef.current) {
      shellRef.current.style.setProperty("--wb-width", `${workbenchWidth}px`);
    }
  }, [workbenchWidth, workbenchOpen, authState, snapshot]);

  // Global keyboard shortcuts (Cmd+B sidebar, Opt+Cmd+B / Cmd+\ workbench, Cmd+J / Ctrl+` terminal, Cmd+K search, Opt+Cmd+N new, Cmd+, settings, Opt+Cmd+T theme, Cmd+/ shortcuts)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInsideTerminal = Boolean(target?.closest(".terminal-host"));
      const action = matchAppShortcut(e, { isInsideTerminal });
      if (!action) return;

      const openDialog = document.querySelector("dialog[open]");
      if (openDialog && action !== "show_shortcuts") {
        return;
      }

      e.preventDefault();
      if (action === "toggle_sidebar") {
        setSidebarCollapsed((prev) => !prev);
      } else if (action === "toggle_workbench") {
        setWorkbenchOpen((prev) => {
          const next = !prev;
          try {
            localStorage.setItem(WB_OPEN_STORAGE_KEY, next ? "1" : "0");
          } catch {
            // ignore
          }
          return next;
        });
      } else if (action === "toggle_terminal") {
        if (terminalDockMode === "unpinned") {
          setTerminalMinimized((m) => !m);
        } else {
          if (workbenchOpen && wbTerminalActive) {
            setWorkbenchOpen(false);
            try {
              localStorage.setItem(WB_OPEN_STORAGE_KEY, "0");
            } catch {
              // ignore
            }
          } else {
            setWorkbenchOpen(true);
            try {
              localStorage.setItem(WB_OPEN_STORAGE_KEY, "1");
            } catch {
              // ignore
            }
            setWbOpenReq({ type: "terminal", seq: ++wbReqSeqRef.current });
          }
        }
      } else if (action === "focus_search") {
        setSidebarCollapsed(false);
        setFocusSearchSeq((n) => n + 1);
      } else if (action === "new_session") {
        void handleNewSession();
      } else if (action === "open_settings") {
        setSettingsModal({ open: true, tab: "appearance" });
      } else if (action === "toggle_theme") {
        toggleQuickTheme();
      } else if (action === "show_shortcuts") {
        setShortcutsOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [terminalDockMode, workbenchOpen, wbTerminalActive]);

  const toggleQuickTheme = useCallback(() => {
    setAppearance((prev) => {
      const nextTheme = computeQuickThemeToggle(prev.theme, osDark);
      const next: AppearancePrefs = { ...prev, theme: nextTheme };
      writeStoredAppearance(next);
      return next;
    });
  }, [osDark]);

  const toggleWorkbench = () => {
    setWorkbenchOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(WB_OPEN_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const refreshAllProjectsAndSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await fetchProjects();
      setProjects(res.projects);
      if (res.sessionsByProject) {
        setSessionsByProject(res.sessionsByProject);
      }
    } catch {
      // ignore transient error
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const refreshSessionsList = useCallback(async (projectId: string) => {
    if (!projectId) return;
    setLoadingSessions(true);
    try {
      const res = await fetchProjectSessions(projectId);
      setSessionsByProject((prev) => ({ ...prev, [projectId]: res.sessions }));
    } catch {
      // ignore transient error
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadWorkspace = useCallback(
    async (preferredProjectId?: string) => {
      const res = await fetchProjects();
      setProjects(res.projects);
      if (res.sessionsByProject) {
        setSessionsByProject(res.sessionsByProject);
      }
      const targetProjectId =
        (preferredProjectId && res.projects.some((p) => p.projectId === preferredProjectId)
          ? preferredProjectId
          : res.projects[0]?.projectId) || "";

      if (!targetProjectId) {
        setCurrentProjectId("");
        setSnapshot(null);
        return;
      }
      setCurrentProjectId(targetProjectId);
      const opened = await openProjectDefault(targetProjectId);
      setSnapshot(opened.snapshot);
      if (!res.sessionsByProject) {
        void refreshSessionsList(targetProjectId);
      }
      history.replaceState(null, "", `#project=${encodeURIComponent(targetProjectId)}`);
    },
    [refreshSessionsList]
  );

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      const hash = parseHashParams();
      if (hash.code) {
        const cleanHash = hash.project ? `#project=${encodeURIComponent(hash.project)}` : "/";
        history.replaceState(null, "", cleanHash);
        try {
          const ex = await exchangeAuthCode(hash.code);
          if (cancelled) return;
          setAuthState("authenticated");
          await loadWorkspace(hash.project || ex.projectId);
          return;
        } catch (err) {
          if (cancelled) return;
          const existing = await checkAuthSession().catch(() => ({ authenticated: false }));
          if (existing.authenticated) {
            setAuthState("authenticated");
            await loadWorkspace(hash.project);
            return;
          }
          setAuthError(err instanceof Error ? err.message : "一次性授权码无效或已过期");
          setAuthState("unauthenticated");
          return;
        }
      }

      try {
        const status = await checkAuthSession();
        if (cancelled) return;
        setStaleService({
          detected: Boolean(status.staleBuild),
          canRestart: Boolean(status.canRestart)
        });
        if (status.authenticated) {
          setAuthState("authenticated");
          await loadWorkspace(hash.project);
        } else {
          setAuthState("unauthenticated");
        }
      } catch {
        if (!cancelled) setAuthState("unauthenticated");
      }
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [loadWorkspace]);

  useEffect(() => {
    setApiErrorListeners({
      onRouteNotFound: () => {
        setStaleService((prev) => ({ detected: true, canRestart: prev.canRestart }));
      },
      onUnauthorized: () => {
        if (restartingRef.current || serviceStopped) return;
        void checkAuthSession()
          .then((st) => {
            setStaleService({
              detected: Boolean(st.staleBuild),
              canRestart: Boolean(st.canRestart)
            });
            if (!st.authenticated && !restartingRef.current) {
              setAuthError("本地后台服务已重启或会话已失效，请在终端运行 pi-web 或输入新配对码重新连接。");
              setAuthState("unauthenticated");
            }
          })
          .catch(() => {});
      }
    });
    return () => setApiErrorListeners({});
  }, [serviceStopped]);

  useEffect(() => {
    if (authState !== "authenticated" || serviceStopped) return;
    const onFocus = () => {
      if (restartingRef.current) return;
      void checkAuthSession()
        .then((st) => {
          setStaleService({
            detected: Boolean(st.staleBuild),
            canRestart: Boolean(st.canRestart)
          });
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [authState, serviceStopped]);

  useEffect(() => {
    if (authState !== "authenticated" || serviceStopped) return;
    void refreshQuotas(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !restartingRef.current) {
        void refreshQuotas(false);
      }
    }, 3 * 60_000);
    return () => window.clearInterval(timer);
  }, [authState, serviceStopped, refreshQuotas]);

  useEffect(() => {
    const isNowStreaming = Boolean(snapshot?.isStreaming);
    if (prevStreamingRef.current && !isNowStreaming && authState === "authenticated") {
      void refreshQuotas(false);
    }
    prevStreamingRef.current = isNowStreaming;
  }, [snapshot?.isStreaming, authState, refreshQuotas]);

  const activeSessionKey = snapshot?.sessionKey || "";

  useEffect(() => {
    if (authState !== "authenticated" || !activeSessionKey || serviceStopped) return;

    const disconnect = connectSessionWs(activeSessionKey, {
      onConnectionChange: (st) => setConnectionState(st),
      onMessage: (msg: WsServerMessage) => {
        if (msg.type === "pong") return;
        if (msg.type === "service_stopping") {
          setServiceStopped(true);
          setConnectionState("disconnected");
          pushToast(msg.reason, "warning");
          return;
        }
        if (msg.type === "snapshot") {
          setSnapshot(msg.snapshot);
          return;
        }
        if (msg.type === "turn_delta") {
          setSnapshot((prev) => {
            if (!prev || prev.sessionKey !== msg.sessionKey) return prev;
            const turns = prev.turns.map((t) =>
              t.id === msg.turnId ? { ...t, assistantText: t.assistantText + msg.delta } : t
            );
            return { ...prev, turns, seq: msg.seq };
          });
          return;
        }
        if (msg.type === "turn_upsert") {
          setSnapshot((prev) => {
            if (!prev || prev.sessionKey !== msg.sessionKey) return prev;
            const idx = prev.turns.findIndex((t) => t.id === msg.turn.id);
            const turns =
              idx === -1
                ? [...prev.turns, msg.turn]
                : prev.turns.map((t, i) => (i === idx ? msg.turn : t));
            return {
              ...prev,
              turns,
              statusLabel: msg.statusLabel,
              isStreaming: msg.isStreaming,
              isCompacting: msg.isCompacting,
              isRetrying: msg.isRetrying,
              seq: msg.seq
            };
          });
          return;
        }
        if (msg.type === "queue_update") {
          setSnapshot((prev) => (prev && prev.sessionKey === msg.sessionKey ? { ...prev, queue: msg.queue, seq: msg.seq } : prev));
          return;
        }
        if (msg.type === "state_patch") {
          setSnapshot((prev) => {
            if (!prev || prev.sessionKey !== msg.sessionKey) return prev;
            return { ...prev, ...msg.patch, seq: msg.seq };
          });
          if (!msg.patch.isStreaming && currentProjectId) {
            void refreshSessionsList(currentProjectId);
          }
          return;
        }
        if (msg.type === "dialog_request") {
          setSnapshot((prev) => {
            if (!prev || prev.sessionKey !== msg.sessionKey) return prev;
            if (prev.pendingDialogs.some((d) => d.id === msg.dialog.id)) return prev;
            return {
              ...prev,
              pendingDialogs: [...prev.pendingDialogs, msg.dialog],
              statusLabel: "等待输入",
              seq: msg.seq
            };
          });
          return;
        }
        if (msg.type === "dialog_resolved") {
          setSnapshot((prev) => {
            if (!prev || prev.sessionKey !== msg.sessionKey) return prev;
            return {
              ...prev,
              pendingDialogs: prev.pendingDialogs.filter((d) => d.id !== msg.dialogId),
              seq: msg.seq
            };
          });
          return;
        }
        if (msg.type === "extension_ui") {
          if (msg.action === "notify") {
            const p = msg.payload as unknown as ExtensionNotification;
            pushToast(p.message, p.notifyType);
          } else if (msg.action === "setStatus") {
            const key = String(msg.payload.statusKey || "");
            const text = typeof msg.payload.statusText === "string" ? msg.payload.statusText : undefined;
            setSnapshot((prev) => {
              if (!prev) return prev;
              const next = { ...prev.extensionStatuses };
              if (text) next[key] = text;
              else delete next[key];
              return { ...prev, extensionStatuses: next };
            });
          } else if (msg.action === "setWidget") {
            const key = String(msg.payload.widgetKey || "");
            const lines = Array.isArray(msg.payload.widgetLines) ? (msg.payload.widgetLines as string[]) : undefined;
            const placement = msg.payload.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor";
            setSnapshot((prev) => {
              if (!prev) return prev;
              const filtered = prev.extensionWidgets.filter((w) => w.widgetKey !== key);
              if (lines) {
                filtered.push({ widgetKey: key, widgetLines: lines, widgetPlacement: placement });
              }
              return { ...prev, extensionWidgets: filtered };
            });
          } else if (msg.action === "setTitle") {
            const title = String(msg.payload.title || "").trim();
            setExtensionTitle(title || null);
          } else if (msg.action === "set_editor_text") {
            setExternalDraft({ text: String(msg.payload.text || ""), seq: ++draftSeqRef.current });
          }
          return;
        }
        if (msg.type === "process_crashed") {
          setSnapshot((prev) =>
            prev && prev.sessionKey === msg.sessionKey
              ? {
                  ...prev,
                  processState: "crashed",
                  processError: msg.message,
                  statusLabel: "已中断",
                  isStreaming: false,
                  isCompacting: false,
                  isRetrying: false,
                  pendingDialogs: []
                }
              : prev
          );
          pushToast(msg.message, "error");
        }
      }
    });

    return disconnect;
  }, [authState, activeSessionKey, serviceStopped, currentProjectId, pushToast, refreshSessionsList]);

  const handleManualExchange = async (code: string) => {
    const res = await exchangeAuthCode(code);
    setAuthState("authenticated");
    setAuthError(undefined);
    await loadWorkspace(parseHashParams().project || res.projectId);
  };

  const handleSelectProject = async (projectId: string) => {
    if (projectId === currentProjectId && snapshot) return;
    setCurrentProjectId(projectId);
    history.replaceState(null, "", `#project=${encodeURIComponent(projectId)}`);
    const [opened] = await Promise.all([openProjectDefault(projectId), refreshSessionsList(projectId)]);
    setSnapshot(opened.snapshot);
  };

  const handleNewSession = async (projectId = currentProjectId, folderId?: string) => {
    if (!projectId) return;
    setCurrentProjectId(projectId);
    history.replaceState(null, "", `#project=${encodeURIComponent(projectId)}`);
    try {
      const res = await createNewSession(projectId, folderId);
      setSnapshot(res.snapshot);
      await refreshSessionsList(projectId);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "新建会话失败", "error");
    }
  };

  const handleResumeSession = async (projectId: string, sessionId: string) => {
    try {
      setCurrentProjectId(projectId);
      history.replaceState(null, "", `#project=${encodeURIComponent(projectId)}`);
      const res = await resumeProjectSession(projectId, sessionId);
      setSnapshot(res.snapshot);
      await refreshSessionsList(projectId);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "恢复会话失败", "error");
    }
  };

  const handleCreateProject = async (payload: {
    name?: string;
    folders: string[];
    defaultFolderPath?: string;
  }) => {
    const res = await createProject(payload);
    await refreshAllProjectsAndSessions();
    setCurrentProjectId(res.project.projectId);
    history.replaceState(null, "", `#project=${encodeURIComponent(res.project.projectId)}`);
    const opened = await openProjectDefault(res.project.projectId);
    setSnapshot(opened.snapshot);
    await refreshSessionsList(res.project.projectId);
    pushToast(`已创建项目「${res.project.name}」`, "info");
  };

  const handleUpdateProject = async (
    projectId: string,
    patch: { name?: string; defaultFolderId?: string }
  ) => {
    const res = await updateProject(projectId, patch);
    setProjects((prev) => prev.map((p) => (p.projectId === projectId ? res.project : p)));
    if (snapshot?.projectId === projectId) {
      setSnapshot((prev) => (prev ? { ...prev, projectName: res.project.name } : prev));
    }
    pushToast("项目设置已更新（新会话将使用更新后的配置）", "info");
  };

  const handleAddFolder = async (projectId: string, path: string, makeDefault?: boolean) => {
    const res = await addProjectFolder(projectId, path, makeDefault);
    setProjects((prev) => prev.map((p) => (p.projectId === projectId ? res.project : p)));
    await refreshSessionsList(projectId);
    pushToast("已添加目录到项目", "info");
  };

  const handleRemoveFolder = async (projectId: string, folderId: string) => {
    const res = await removeProjectFolder(projectId, folderId);
    setProjects((prev) => prev.map((p) => (p.projectId === projectId ? res.project : p)));
    await refreshSessionsList(projectId);
    pushToast("已从项目中移除目录", "info");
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
    if (currentProjectId === projectId) {
      const nextProject = remaining[0];
      if (nextProject) {
        await handleSelectProject(nextProject.projectId);
      } else {
        setCurrentProjectId("");
        setSnapshot(null);
      }
    }
    pushToast("已从 pi-web 移除项目（本地文件与会话未受影响）", "info");
  };

  const handleSend = async (params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp";
  }) => {
    if (!snapshot) return;
    const clientRequestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      await sendPrompt(snapshot.sessionKey, { ...params, clientRequestId });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "发送失败", "error");
      throw err;
    }
  };

  const handleAbort = async (): Promise<string[]> => {
    if (!snapshot) return [];
    try {
      const res = await abortSession(snapshot.sessionKey);
      return [...(res.cleared?.steering || []), ...(res.cleared?.followUp || [])];
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "停止失败", "error");
      return [];
    }
  };

  const handleRespondDialog = async (dialogId: string, response: ExtensionDialogResponsePayload) => {
    if (!snapshot) return;
    try {
      await respondExtensionDialog(snapshot.sessionKey, dialogId, response);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "提交交互失败", "error");
    }
  };

  const handleRecoverCrash = async () => {
    if (!snapshot || recovering) return;
    setRecovering(true);
    try {
      const res = await recoverSession(snapshot.sessionKey);
      setSnapshot(res.snapshot);
      pushToast("已重新启动 Pi 并从已保存历史恢复会话。", "info");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "恢复失败", "error");
    } finally {
      setRecovering(false);
    }
  };

  const handleRestartService = async (force = false) => {
    if (restartingRef.current) return;
    restartingRef.current = true;
    setServiceRestarting(true);
    try {
      const res = await restartService(force, currentProjectId || undefined);
      pushToast("正在重启本地后台服务，请稍候…", "info");
      await new Promise((r) => window.setTimeout(r, 400));

      const deadline = Date.now() + 12_000;
      let reconnected = false;
      while (Date.now() < deadline) {
        try {
          await exchangeAuthCode(res.handoffCode);
          reconnected = true;
          break;
        } catch {
          await new Promise((r) => window.setTimeout(r, 250));
        }
      }

      if (reconnected) {
        window.location.reload();
      } else {
        setAuthError("后台服务已重启，请在终端运行 pi-web 或输入一次性配对码重新连接。");
        setAuthState("unauthenticated");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "重启服务失败";
      pushToast(msg, "error");
      if (msg.includes("运行中或等待确认")) {
        setSettingsModal({ open: true, tab: "service" });
      }
    } finally {
      restartingRef.current = false;
      setServiceRestarting(false);
    }
  };

  const openFileInWorkbench = useCallback(
    (rawFilePath: string) => {
      const currentProj = projects.find((p) => p.projectId === currentProjectId);
      if (!currentProj || !snapshot) return;

      const activeFolder =
        currentProj.folders.find((f) => f.path === snapshot.cwd) || currentProj.folders[0];
      if (!activeFolder) return;

      let targetFolder = activeFolder;
      let relPath = rawFilePath.trim();
      if (relPath.startsWith("/")) {
        const hit = currentProj.folders.find(
          (f) => relPath === f.path || relPath.startsWith(`${f.path}/`)
        );
        if (!hit) {
          pushToast("该文件不在当前授权的项目目录范围内，工作台已阻止跨目录预览。", "warning");
          return;
        }
        targetFolder = hit;
        relPath = relPath.slice(hit.path.length).replace(/^\/+/, "");
      }
      if (!relPath || relPath.startsWith("..")) return;

      setWorkbenchOpen(true);
      try {
        localStorage.setItem(WB_OPEN_STORAGE_KEY, "1");
      } catch {
        // ignore
      }
      setWbOpenReq({
        type: "file",
        folderId: targetFolder.folderId,
        relPath,
        seq: ++wbReqSeqRef.current
      });
    },
    [projects, currentProjectId, snapshot, pushToast]
  );

  const startResizeWorkbench = (e: PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = workbenchWidth;
    const onMove = (ev: PointerEvent) => {
      const delta = startX - ev.clientX;
      const next = Math.max(280, Math.min(740, startW + delta));
      setWorkbenchWidth(next);
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      try {
        localStorage.setItem(WB_WIDTH_STORAGE_KEY, String(workbenchWidth));
      } catch {
        // ignore
      }
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  };

  if (authState === "checking") {
    return (
      <main class="auth-gate">
        <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>正在校验本机访问凭证…</div>
      </main>
    );
  }

  if (authState === "unauthenticated") {
    return <AuthGate initialError={authError} onExchange={handleManualExchange} />;
  }

  if (serviceStopped) {
    return (
      <main class="auth-gate">
        <section class="auth-card">
          <h1>pi-web 本地服务已停止</h1>
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "14px" }}>
            已保存的会话历史仍在 Pi 原生目录中保留。需要继续工作时，请在任意项目目录重新运行 <code>pi-web</code>。
          </p>
        </section>
      </main>
    );
  }

  const currentProject = projects.find((p) => p.projectId === currentProjectId);
  const modalProject =
    projectModal.mode === "manage"
      ? projects.find((p) => p.projectId === projectModal.projectId) || currentProject || null
      : null;

  if (!snapshot && projects.length === 0) {
    return (
      <main class="auth-gate">
        <section class="auth-card">
          <h1>欢迎使用 pi-web</h1>
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "14px" }}>
            当前工作区列表为空，请先添加一个本地项目目录开始对话。
          </p>
          <button
            type="button"
            class="btn-primary"
            onClick={() => setProjectModal({ open: true, mode: "create" })}
          >
            + 新增本地项目
          </button>
        </section>
        <ProjectModal
          open={projectModal.open}
          mode={projectModal.mode}
          project={null}
          onClose={() => setProjectModal((prev) => ({ ...prev, open: false }))}
          onCreateProject={handleCreateProject}
          onUpdateProject={handleUpdateProject}
          onAddFolder={handleAddFolder}
          onRemoveFolder={handleRemoveFolder}
          onDeleteProject={handleDeleteProject}
        />
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main class="auth-gate">
        <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>正在初始化项目与 Pi 会话…</div>
      </main>
    );
  }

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
      try {
        localStorage.setItem(WB_OPEN_STORAGE_KEY, "1");
      } catch {
        // ignore
      }
      setWbOpenReq({ type: "terminal", seq: ++wbReqSeqRef.current });
    }
  }, []);

  const openTerminalPinned = useCallback(() => {
    changeTerminalDock("pinned");
  }, [changeTerminalDock]);

  const handleTuiTakeover = useCallback(
    async (cols?: number, rows?: number) => {
      if (!snapshot) return null;
      try {
        const res = await startTuiTakeover(snapshot.sessionKey, cols, rows);
        setSnapshot(res.snapshot);
        return res.terminal;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : "启动 Pi TUI 失败", "error");
        return null;
      }
    },
    [snapshot, pushToast]
  );

  const handleTuiReturn = useCallback(async () => {
    if (!snapshot) return;
    try {
      const res = await returnFromTui(snapshot.sessionKey);
      setSnapshot(res.snapshot);
      await refreshSessionsList(snapshot.projectId);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "归还 Web 控制权失败", "error");
    }
  }, [snapshot, pushToast, refreshSessionsList]);

  const extEntries = Object.entries(snapshot.extensionStatuses);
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
  const shellClasses = [
    "app-shell",
    sidebarCollapsed ? "sidebar-collapsed" : "",
    workbenchOpen ? "workbench-open" : "workbench-closed"
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div ref={shellRef} class={shellClasses}>
      <Sidebar
        projects={projects}
        currentProjectId={currentProjectId}
        sessionsByProject={sessionsByProject}
        activeSessionKey={snapshot.sessionKey}
        activeSessionFile={snapshot.sessionFile}
        loadingSessions={loadingSessions}
        resolvedTheme={resolvedTheme}
        focusSearchSeq={focusSearchSeq}
        onSelectProject={(id) => void handleSelectProject(id)}
        onNewSession={(pid, fid) => void handleNewSession(pid, fid)}
        onResumeSession={(pid, sid) => void handleResumeSession(pid, sid)}
        onRefreshAll={() => void refreshAllProjectsAndSessions()}
        onOpenCreateProject={() => setProjectModal({ open: true, mode: "create" })}
        onOpenManageProject={(proj) =>
          setProjectModal({ open: true, mode: "manage", projectId: proj.projectId })
        }
        onToggleTheme={toggleQuickTheme}
        onOpenSettings={() => setSettingsModal({ open: true, tab: "appearance" })}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onCloseMobileSidebar={() => setSidebarCollapsed(true)}
      />

      <main class="main-pane">
        <HeaderBar
          project={currentProject}
          snapshot={snapshot}
          fallbackSessionTitle={fallbackSessionTitle}
          connectionState={connectionState}
          sidebarCollapsed={sidebarCollapsed}
          workbenchOpen={workbenchOpen}
          resolvedTheme={resolvedTheme}
          quotas={quotas}
          quotasLoading={quotasLoading}
          onEnsureFreshQuotas={ensureFreshQuotas}
          onRefreshQuotas={() => void refreshQuotas(true)}
          onOpenProviderSettings={() => setSettingsModal({ open: true, tab: "providers" })}
          onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
          onToggleWorkbench={toggleWorkbench}
          onToggleTheme={toggleQuickTheme}
          onRenameSession={async (name) => {
            try {
              await renameSession(snapshot.sessionKey, name);
              await refreshSessionsList(currentProjectId);
            } catch (err) {
              pushToast(err instanceof Error ? err.message : "重命名失败", "error");
            }
          }}
          onOpenServiceDialog={() => setSettingsModal({ open: true, tab: "service" })}
        />

        {staleService.detected ? (
          <div class="top-notice warn" role="status">
            <span class="top-notice-content">
              <AlertIcon />
              <span>
                {staleService.canRestart
                  ? "检测到本地 pi-web 已更新，当前后台进程仍在运行旧版本（可能导致新功能接口不可用）。"
                  : "当前后台进程仍在运行旧版本；请在终端执行 pi-web restart（或 pi-web stop && pi-web）后刷新页面。"}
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
                  {serviceRestarting ? "正在重启…" : "立即重启服务"}
                </button>
              ) : (
                <button
                  type="button"
                  class="btn-secondary"
                  onClick={() => window.location.reload()}
                >
                  刷新页面
                </button>
              )}
            </div>
          </div>
        ) : null}

        {snapshot.trustNotice && snapshot.trustNotice.status === "untrusted_skipped" ? (
          <div class="top-notice warn" role="status">
            <span class="top-notice-content">
              <AlertIcon />
              <span>{snapshot.trustNotice.message}</span>
            </span>
          </div>
        ) : null}

        {snapshot.processState === "crashed" ? (
          <div class="top-notice error" role="alert">
            <span class="top-notice-content">
              <AlertIcon />
              <span>{snapshot.processError || "Pi 子进程意外退出，任务已中断。"}</span>
            </span>
            <button type="button" class="btn-secondary" disabled={recovering} onClick={() => void handleRecoverCrash()}>
              {recovering ? "恢复中…" : "从已保存历史恢复 Pi 进程"}
            </button>
          </div>
        ) : null}

        {extEntries.length > 0 ? (
          <div class="ext-status-strip">
            {extEntries.map(([k, v]) => (
              <span key={k}>
                <strong>{k}</strong>：{v}
              </span>
            ))}
          </div>
        ) : null}

        {snapshot.tuiTerminalId ? (
          <div class="tui-banner" role="status">
            <span class="top-notice-content">
              <AlertIcon />
              <span>当前会话已移交至工作台「Pi TUI」交互运行（单写入者保护：Web 输入暂挂，退出后自动恢复）。</span>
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
              >
                查看终端
              </button>
              <button type="button" class="btn-primary" onClick={() => void handleTuiReturn()}>
                归还 Web 控制权
              </button>
            </div>
          </div>
        ) : null}

        <TurnList
          sessionKey={snapshot.sessionKey}
          projectName={currentProject?.name || snapshot.projectName}
          cwd={snapshot.cwd}
          turns={snapshot.turns}
          onPickStarterPrompt={(text) => setExternalDraft({ text, seq: ++draftSeqRef.current })}
          onOpenFile={openFileInWorkbench}
        />

        <Composer
          sessionKey={snapshot.sessionKey}
          isStreaming={snapshot.isStreaming}
          isCompacting={snapshot.isCompacting}
          supportsImages={supportsImages}
          model={snapshot.model}
          availableModels={snapshot.availableModels}
          enabledModels={snapshot.enabledModels}
          thinkingLevel={snapshot.thinkingLevel}
          availableThinkingLevels={snapshot.availableThinkingLevels}
          updatingContextWindow={updatingContextWindow}
          stats={snapshot.stats}
          latestTurnMetrics={latestTurnMetrics}
          commands={snapshot.commands}
          queue={snapshot.queue}
          widgets={snapshot.extensionWidgets}
          pendingDialogs={snapshot.pendingDialogs}
          externalDraftInjection={externalDraft}
          disabled={
            snapshot.processState === "crashed" ||
            snapshot.processState === "stopped" ||
            Boolean(snapshot.tuiTerminalId)
          }
          onSend={handleSend}
          onAbort={handleAbort}
          onRespondDialog={handleRespondDialog}
          onChangeModel={(provider, modelId) => {
            void changeModel(snapshot.sessionKey, provider, modelId).catch((err) =>
              pushToast(err instanceof Error ? err.message : "切换模型失败", "error")
            );
          }}
          onChangeThinking={(level: ThinkingLevel) => {
            void changeThinkingLevel(snapshot.sessionKey, level).catch((err) =>
              pushToast(err instanceof Error ? err.message : "切换思考档位失败", "error")
            );
          }}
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
                setSnapshot(res.snapshot);
              } else {
                setSnapshot((prev) =>
                  prev ? { ...prev, availableModels: res.availableModels } : prev
                );
              }
              const sizeText =
                contextWindow === null
                  ? "默认大小"
                  : contextWindow >= 1_000_000
                    ? `${(contextWindow / 1_000_000).toFixed(contextWindow % 1_000_000 === 0 ? 0 : 1)}M`
                    : `${Math.round(contextWindow / 1000)}K`;
              pushToast(
                res.deferred > 0
                  ? `已写入 models.json（${sizeText}），当前任务结束后生效`
                  : contextWindow === null
                    ? "已恢复默认上下文窗口并同步到 models.json"
                    : `已更新上下文窗口为 ${sizeText} 并同步到 models.json`,
                "info"
              );
            } catch (err) {
              pushToast(err instanceof Error ? err.message : "更新上下文窗口失败", "error");
            } finally {
              setUpdatingContextWindow(false);
            }
          }}
          onCompact={async () => {
            try {
              const res = await compactSession(snapshot.sessionKey);
              setSnapshot(res.snapshot);
              pushToast("上下文压缩完成", "info");
            } catch (err) {
              pushToast(err instanceof Error ? err.message : "压缩上下文失败", "error");
            }
          }}
          onOpenModelSettings={() => setSettingsModal({ open: true, tab: "models" })}
        />
      </main>

      {workbenchOpen ? (
        <>
          <div
            class="workbench-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整工作台宽度"
            onPointerDown={startResizeWorkbench}
          />
          <WorkbenchPane
            project={currentProject}
            snapshot={snapshot}
            openRequest={wbOpenReq}
            terminalDockMode={terminalDockMode}
            terminalActive={terminalPtyRunning || Boolean(snapshot.tuiTerminalId)}
            onPinTerminal={openTerminalPinned}
            onTerminalTabActiveChange={setWbTerminalActive}
            onTerminalSlotRectChange={setTerminalSlotRect}
            onManageProject={(proj) =>
              setProjectModal({ open: true, mode: "manage", projectId: proj.projectId })
            }
            onNewSessionInFolder={(pid, fid) => void handleNewSession(pid, fid)}
            onClosePane={toggleWorkbench}
          />
        </>
      ) : null}

      <TerminalPanel
        project={currentProject}
        snapshot={snapshot}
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

      <div class="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>

      <div
        ref={toastPopoverRef}
        class={`toast-stack ${toasts.length > 0 ? "has-toasts" : ""}`}
        role="region"
        aria-label="通知"
        {...({ popover: "manual" } as Record<string, string>)}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            class={`toast-item ${t.notifyType}`}
            onMouseEnter={() => pauseToastDismiss(t.id)}
            onMouseLeave={() => scheduleToastDismiss(t.id, 2400)}
            onFocusIn={() => pauseToastDismiss(t.id)}
            onFocusOut={(e) => {
              if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) {
                scheduleToastDismiss(t.id, 2400);
              }
            }}
          >
            <span class={`toast-badge ${t.notifyType}`} aria-hidden="true">
              {t.notifyType === "info" ? <CheckIcon size={13} /> : <AlertIcon size={13} />}
            </span>
            <span class="toast-message">{t.message}</span>
            <button
              type="button"
              class="toast-close-btn"
              onClick={() => dismissToast(t.id)}
              aria-label="关闭通知"
            >
              <CloseIcon size={12} />
            </button>
          </div>
        ))}
      </div>

      <ProjectModal
        open={projectModal.open}
        mode={projectModal.mode}
        project={modalProject}
        onClose={() => setProjectModal((prev) => ({ ...prev, open: false }))}
        onCreateProject={handleCreateProject}
        onUpdateProject={handleUpdateProject}
        onAddFolder={handleAddFolder}
        onRemoveFolder={handleRemoveFolder}
        onDeleteProject={handleDeleteProject}
      />

      <SettingsModal
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        appearance={appearance}
        osDark={osDark}
        quotas={quotas}
        onRefreshQuotas={(force) => void refreshQuotas(Boolean(force))}
        onChangeAppearance={updateAppearance}
        onResetAppearance={resetAppearance}
        onClose={() => setSettingsModal((prev) => ({ ...prev, open: false }))}
        onConfigSynced={(payload) => {
          if (!payload) return;
          setSnapshot((prev) =>
            prev
              ? {
                  ...prev,
                  enabledModels: payload.settings.enabledModels,
                  availableModels: payload.availableModels
                }
              : prev
          );
        }}
        onServiceStopped={() => setServiceStopped(true)}
        onRestartService={handleRestartService}
        serviceRestarting={serviceRestarting}
        onNotify={pushToast}
      />
      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
