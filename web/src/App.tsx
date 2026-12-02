import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type {
  ExtensionDialogResponsePayload,
  ExtensionNotification,
  HistoricalSessionMeta,
  ImageContent,
  RegisteredProject,
  SessionSnapshot,
  ThinkingLevel,
  WsServerMessage
} from "@shared/types";
import { AuthGate } from "./components/AuthGate";
import { Composer } from "./components/Composer";
import { HeaderBar, type ColorSchemePref } from "./components/HeaderBar";
import { AlertIcon, CloseIcon } from "./components/Icons";
import { ServiceDialog } from "./components/ServiceDialog";
import { Sidebar } from "./components/Sidebar";
import { TurnList } from "./components/TurnList";
import {
  abortSession,
  changeModel,
  changeThinkingLevel,
  checkAuthSession,
  compactSession,
  connectSessionWs,
  createNewSession,
  exchangeAuthCode,
  fetchProjects,
  fetchProjectSessions,
  openProjectDefault,
  recoverSession,
  renameSession,
  respondExtensionDialog,
  resumeProjectSession,
  sendPrompt
} from "./lib/api";

const THEME_STORAGE_KEY = "pi-web-color-scheme";

function readStoredTheme(): ColorSchemePref {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === "light" || val === "dark") return val;
  } catch {
    // ignore
  }
  return "system";
}

function applyThemeMeta(pref: ColorSchemePref): void {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", pref === "system" ? "light dark" : pref);
  }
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
  const [sessions, setSessions] = useState<HistoricalSessionMeta[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null);
  const [connectionState, setConnectionState] = useState<"connecting" | "connected" | "disconnected">("connecting");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 820 : false
  );
  const [serviceDialogOpen, setServiceDialogOpen] = useState(false);
  const [serviceStopped, setServiceStopped] = useState(false);
  const [toasts, setToasts] = useState<ExtensionNotification[]>([]);
  const [externalDraft, setExternalDraft] = useState<{ text: string; seq: number } | null>(null);
  const [themePref, setThemePref] = useState<ColorSchemePref>(() => readStoredTheme());
  const [recovering, setRecovering] = useState(false);
  const draftSeqRef = useRef(0);

  const pushToast = useCallback((message: string, notifyType: "info" | "warning" | "error" = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-4), { id, message, notifyType, timestamp: Date.now() }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  useEffect(() => {
    applyThemeMeta(themePref);
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY) {
        const next = readStoredTheme();
        setThemePref(next);
        applyThemeMeta(next);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [themePref]);

  const cycleTheme = () => {
    const order: ColorSchemePref[] = ["system", "light", "dark"];
    const next = order[(order.indexOf(themePref) + 1) % order.length]!;
    setThemePref(next);
    applyThemeMeta(next);
    try {
      if (next === "system") {
        localStorage.removeItem(THEME_STORAGE_KEY);
      } else {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      }
    } catch {
      // ignore
    }
  };

  const refreshSessionsList = useCallback(async (projectId: string) => {
    if (!projectId) return;
    setLoadingSessions(true);
    try {
      const res = await fetchProjectSessions(projectId);
      setSessions(res.sessions);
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
      const targetProjectId =
        (preferredProjectId && res.projects.some((p) => p.projectId === preferredProjectId)
          ? preferredProjectId
          : res.projects[0]?.projectId) || "";

      if (!targetProjectId) return;
      setCurrentProjectId(targetProjectId);
      const [opened] = await Promise.all([
        openProjectDefault(targetProjectId),
        refreshSessionsList(targetProjectId)
      ]);
      setSnapshot(opened.snapshot);
      history.replaceState(null, "", `#project=${encodeURIComponent(targetProjectId)}`);
    },
    [refreshSessionsList]
  );

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      const hash = parseHashParams();
      if (hash.code) {
        // Clear sensitive one-time handoff code from URL immediately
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
          // Might already have a valid cookie (e.g. user refreshed with stale hash before clearing)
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
            if (title) document.title = title;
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
    setCurrentProjectId(projectId);
    history.replaceState(null, "", `#project=${encodeURIComponent(projectId)}`);
    const [opened] = await Promise.all([openProjectDefault(projectId), refreshSessionsList(projectId)]);
    setSnapshot(opened.snapshot);
  };

  const handleNewSession = async () => {
    if (!currentProjectId) return;
    const res = await createNewSession(currentProjectId);
    setSnapshot(res.snapshot);
    await refreshSessionsList(currentProjectId);
  };

  const handleResumeSession = async (sessionId: string) => {
    if (!currentProjectId) return;
    try {
      const res = await resumeProjectSession(currentProjectId, sessionId);
      setSnapshot(res.snapshot);
      await refreshSessionsList(currentProjectId);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "恢复会话失败", "error");
    }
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

  if (!snapshot) {
    return (
      <main class="auth-gate">
        <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>正在初始化项目与 Pi 会话…</div>
      </main>
    );
  }

  const extEntries = Object.entries(snapshot.extensionStatuses);
  const supportsImages = Boolean(snapshot.model?.input.includes("image"));

  return (
    <div class={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <Sidebar
        projects={projects}
        currentProjectId={currentProjectId}
        sessions={sessions}
        activeSessionKey={snapshot.sessionKey}
        activeSessionFile={snapshot.sessionFile}
        loadingSessions={loadingSessions}
        onSelectProject={(id) => void handleSelectProject(id)}
        onNewSession={() => void handleNewSession()}
        onResumeSession={(sid) => void handleResumeSession(sid)}
        onRefreshSessions={() => void refreshSessionsList(currentProjectId)}
        onCloseMobileSidebar={() => setSidebarCollapsed(true)}
      />

      <main class="main-pane">
        <HeaderBar
          snapshot={snapshot}
          connectionState={connectionState}
          sidebarCollapsed={sidebarCollapsed}
          themePref={themePref}
          onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
          onCycleTheme={cycleTheme}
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
          onRenameSession={async (name) => {
            try {
              await renameSession(snapshot.sessionKey, name);
              await refreshSessionsList(currentProjectId);
            } catch (err) {
              pushToast(err instanceof Error ? err.message : "重命名失败", "error");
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
          onOpenServiceDialog={() => setServiceDialogOpen(true)}
        />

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

        <TurnList
          sessionKey={snapshot.sessionKey}
          projectName={snapshot.projectName}
          cwd={snapshot.cwd}
          turns={snapshot.turns}
          onPickStarterPrompt={(text) => setExternalDraft({ text, seq: ++draftSeqRef.current })}
        />

        <Composer
          sessionKey={snapshot.sessionKey}
          isStreaming={snapshot.isStreaming}
          supportsImages={supportsImages}
          commands={snapshot.commands}
          queue={snapshot.queue}
          widgets={snapshot.extensionWidgets}
          pendingDialogs={snapshot.pendingDialogs}
          externalDraftInjection={externalDraft}
          disabled={snapshot.processState === "crashed" || snapshot.processState === "stopped"}
          onSend={handleSend}
          onAbort={handleAbort}
          onRespondDialog={handleRespondDialog}
        />
      </main>

      {toasts.length > 0 ? (
        <div class="toast-stack" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} class={`toast-item ${t.notifyType}`}>
              <span>{t.message}</span>
              <button
                type="button"
                class="btn-ghost"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                aria-label="关闭通知"
              >
                <CloseIcon />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <ServiceDialog
        open={serviceDialogOpen}
        onClose={() => setServiceDialogOpen(false)}
        onServiceStopped={() => setServiceStopped(true)}
      />
    </div>
  );
}
