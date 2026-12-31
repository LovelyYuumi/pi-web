import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { defaultThinkingOptions, filterModelsByEnabledPatterns, modelKey } from "@shared/model-scope";
import { compareModelsByRank } from "@shared/types";
import type {
  ComputerControlsStatus,
  DriverRevealResult,
  MagpieQoderSite,
  MagpieStatusInfo,
  ModelConfigPayload,
  ProviderLoginFlowState,
  ProviderStatusInfo,
  SafeModelInfo,
  ThinkingLevel
} from "@shared/types";
import {
  apiFetch,
  cancelProviderLoginFlow,
  fetchMagpieStatus,
  fetchModelConfig,
  fetchProviders,
  pollProviderLoginFlow,
  runMagpieActionApi,
  saveModelConfig,
  saveProviderApiKey,
  startProviderLoginFlow,
  submitProviderLoginInput,
  syncMagpieToPiApi
} from "../lib/api";
import {
  THEME_REGISTRY,
  resolveActiveTheme,
  type AppearancePrefs,
  type ColorSchemePref,
  type PaletteId
} from "../lib/appearance";
import { serverText, uiText } from "../lib/i18n";
import type {
  WelcomeConnectMethod,
  WelcomeGuideState,
  WelcomeGuideStepId,
  WelcomeWizardStep
} from "../lib/welcome-guide";
import {
  BookOpenIcon,
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  KeyIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  RefreshIcon,
  SearchIcon,
  SparklesIcon,
  StarIcon,
  SunIcon
} from "./Icons";
import { BrandMark } from "./BrandMark";
import "../styles/welcome-guide.css";

interface WelcomeGuideStageProps {
  projectName: string;
  hasProject: boolean;
  availableModels: SafeModelInfo[];
  currentModel?: SafeModelInfo;
  guideState: WelcomeGuideState;
  appearance: AppearancePrefs;
  resolvedTheme: "light" | "dark";
  onSelectPalette: (palette: PaletteId) => void;
  onSelectColorScheme: (theme: ColorSchemePref) => void;
  onChangeStep: (step: WelcomeWizardStep, method?: WelcomeConnectMethod) => void;
  onMarkStep: (step: WelcomeGuideStepId) => void;
  onSyncModels: (payload?: ModelConfigPayload) => Promise<void> | void;
  onRefreshQuotas?: (force?: boolean) => void;
  onOpenWorkbench: () => void;
  onInsertSamplePrompt: (prompt: string) => void;
  onOpenUserGuide: () => void;
  onComplete: () => void;
  onNotify: (message: string, level?: "info" | "warning" | "error" | "saved") => void;
}

const TOTAL_STEPS = 7;

const STEP_LABELS: Record<WelcomeWizardStep, string> = {
  1: "欢迎页",
  2: "连接模型",
  3: "完成连接",
  4: "挑选模型",
  5: "默认偏好",
  6: "浏览器与桌面",
  7: "开始使用"
};

const THEME_FLAVOR_SUBTITLES: Record<PaletteId, string> = {
  jade: "清雅编室绿 · 双模",
  blueprint: "冷调工程蓝 · 双模",
  prism: "深空紫蓝玻璃 · 追光字符矩阵",
  forge: "曜黑熔金质感 · 炉火微晕网格",
  aurora: "极夜翡翠冰川 · 动态极光纱幕",
  astral: "深靛星空玻璃 · 星座连线星图",
  eclipse: "酒红曜石质感 · 绯红月蚀光环",
  abyss: "深海墨蓝玻璃 · 荧光水波焦散",
  sakura: "晨雾瓷白琉璃 · 日光柔光折射",
  xuan: "宣纸暖白墨韵 · 水墨晕染洒金",
  fizz: "薄荷苏打玻璃 · 水波焦散气泡",
  honey: "奶油暖白晨光 · 晨光散景浮尘"
};

const QUICK_API_KEY_PRESETS: ReadonlyArray<{ id: string; label: string; placeholder: string }> = [
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "anthropic", label: "Anthropic", placeholder: "sk-ant-..." },
  { id: "deepseek", label: "DeepSeek", placeholder: "sk-..." },
  { id: "google", label: "Google Gemini", placeholder: "AIza..." },
  { id: "openrouter", label: "OpenRouter", placeholder: "sk-or-..." },
  { id: "moonshotai-cn", label: "Kimi", placeholder: "sk-..." },
  { id: "minimax-cn", label: "MiniMax", placeholder: "eyJ..." },
  { id: "zai-coding-cn", label: "智谱 GLM", placeholder: "..." }
];

const QUICK_THINKING_OPTIONS: ReadonlyArray<{ value: ThinkingLevel | ""; label: string }> = [
  { value: "", label: "跟随默认" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "极高" }
];

const QUICK_CTX_PRESETS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: "跟随模型" },
  { value: 128_000, label: "128K" },
  { value: 200_000, label: "200K" },
  { value: 256_000, label: "256K" },
  { value: 512_000, label: "512K" },
  { value: 1_000_000, label: "1M" }
];

function isQoderMagpieModel(m: { id: string; owner?: string }): boolean {
  const owner = (m.owner || "").trim().toLowerCase();
  return owner === "qoder" || owner === "qoder-cn" || m.id.startsWith("qoder/") || m.id.startsWith("qoder-cn/");
}

function magpieModelShortLabel(m: { id: string; name?: string; displayName?: string }): string {
  const clean = (m.displayName || m.name || "")
    .trim()
    .replace(/\s*[·(]\s*(?:Qoder(?:\s*CN)?|Codex|ChatGPT|Claude|Copilot|Gemini|OpenAI|Anthropic)\)?\s*$/i, "")
    .trim();
  if (clean) return clean;
  const slash = m.id.indexOf("/");
  return slash > 0 ? m.id.slice(slash + 1) : m.id;
}

export function WelcomeGuideStage({
  projectName,
  hasProject,
  availableModels,
  guideState,
  appearance,
  resolvedTheme,
  onSelectPalette,
  onSelectColorScheme,
  onChangeStep,
  onMarkStep,
  onSyncModels,
  onRefreshQuotas,
  onOpenWorkbench,
  onInsertSamplePrompt,
  onOpenUserGuide,
  onComplete,
  onNotify
}: WelcomeGuideStageProps) {
  const step = guideState.activeStep;
  const stageRef = useRef<HTMLElement>(null);
  const previousStep = useRef(step);
  useLayoutEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    const stage = stageRef.current;
    const feed = stage?.closest(".feed-scroll");
    if (feed) feed.scrollTop = 0;
    const title = stage?.querySelector<HTMLElement>(".wg-title");
    if (title) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
    }
  }, [step]);
  const method: WelcomeConnectMethod = guideState.connectMethod ?? "magpie";
  const [stepErr, setStepErr] = useState("");

  // Step 1: Active theme & scheme resolution (shares single source of truth with ThemeQuickPopover)
  const activeAppearance = resolveActiveTheme(appearance, resolvedTheme);
  const standardThemes = useMemo(() => THEME_REGISTRY.filter((t) => t.tier === "standard"), []);
  const specialThemes = useMemo(() => THEME_REGISTRY.filter((t) => t.tier === "special"), []);
  const singleSchemeTheme = activeAppearance.themeDef.schemes.length === 1;
  const effectiveSchemeMode: "light" | "dark" | "system" = singleSchemeTheme
    ? activeAppearance.effectiveScheme
    : appearance.theme === "light"
      ? "light"
      : appearance.theme === "dark"
        ? "dark"
        : "system";

  // Step 3: Magpie minimal 1-action-at-a-time state
  const [magpieStatus, setMagpieStatus] = useState<MagpieStatusInfo | null>(null);
  const [magpieLoading, setMagpieLoading] = useState(false);
  const [magpieBusy, setMagpieBusy] = useState(false);
  const [qoderSite, setQoderSite] = useState<MagpieQoderSite>("qoder");
  const [magpieSelectedIds, setMagpieSelectedIds] = useState<string[]>([]);
  const magpieInitSelectedRef = useRef(false);
  const prevMagpieInstallingRef = useRef(false);
  const prevQoderLoggingInRef = useRef(false);
  const qoderPrewarmStartedRef = useRef(false);
  const [postLoginAwaitingModels, setPostLoginAwaitingModels] = useState(false);

  // Step 3: OAuth & API Key state
  const [providers, setProviders] = useState<ProviderStatusInfo[]>([]);
  const [selectedKeyProvider, setSelectedKeyProvider] = useState("openai");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeySaving, setApiKeySaving] = useState(false);
  const [loginFlow, setLoginFlow] = useState<ProviderLoginFlowState | null>(null);
  const [flowInput, setFlowInput] = useState("");
  const [flowSubmitting, setFlowSubmitting] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const flowInputId = useId();

  // Step 4 & 5: Model catalog & preferences
  const [modelCfg, setModelCfg] = useState<ModelConfigPayload | null>(null);
  const [cfgLoading, setCfgLoading] = useState(false);
  const [cfgSaving, setCfgSaving] = useState(false);
  const [cfgSavedHint, setCfgSavedHint] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [modelProviderFilter, setModelProviderFilter] = useState("all");

  // Step 6: Optional Browser Control & Computer Use
  const [ctrlStatus, setCtrlStatus] = useState<ComputerControlsStatus | null>(null);
  const [ctrlSaving, setCtrlSaving] = useState<"browser" | "desktop" | null>(null);
  const [browserTesting, setBrowserTesting] = useState(false);
  const [browserTestResult, setBrowserTestResult] = useState("");
  const browserProbeRef = useRef<AbortController>();
  const [permChecking, setPermChecking] = useState(false);
  const [permStatus, setPermStatus] = useState("");
  const [driverRevealing, setDriverRevealing] = useState(false);
  const [driverRevealNote, setDriverRevealNote] = useState("");

  const loadProvidersList = useCallback(async (force = false) => {
    try {
      const res = await fetchProviders(force);
      setProviders(res.providers);
    } catch {
      // Non-blocking
    }
  }, []);

  const loadModelSettings = useCallback(async (force = false) => {
    setCfgLoading(true);
    try {
      const res = await fetchModelConfig(force);
      setModelCfg(res);
    } catch {
      // Non-blocking
    } finally {
      setCfgLoading(false);
    }
  }, []);

  const refreshEverything = useCallback(async () => {
    await loadProvidersList(true);
    await loadModelSettings(true);
    await onSyncModels();
    onRefreshQuotas?.(true);
  }, [loadProvidersList, loadModelSettings, onSyncModels, onRefreshQuotas]);

  const loadMagpie = useCallback(async () => {
    setMagpieLoading(true);
    try {
      const res = await fetchMagpieStatus();
      setMagpieStatus(res.status);
    } catch {
      // Ignore transient poll errors
    } finally {
      setMagpieLoading(false);
    }
  }, []);

  const loadComputerControls = useCallback(async () => {
    try {
      const next = await apiFetch<ComputerControlsStatus>("/api/computer-controls");
      setCtrlStatus(next);
    } catch {
      // Non-blocking
    }
  }, []);

  const cancelBrowserProbe = useCallback(() => {
    browserProbeRef.current?.abort();
    browserProbeRef.current = undefined;
    setBrowserTesting(false);
  }, []);

  const updateComputerControl = useCallback(
    async (
      capability: "browser" | "desktop",
      update: { enabled?: boolean; channel?: ComputerControlsStatus["browserChannel"] }
    ) => {
      if (ctrlSaving) return;
      setCtrlSaving(capability);
      setStepErr("");
      if (capability === "browser") {
        cancelBrowserProbe();
        setBrowserTestResult("");
      } else if (update.enabled !== undefined) {
        setPermStatus("");
        setDriverRevealNote("");
      }
      try {
        const next = await apiFetch<ComputerControlsStatus>("/api/computer-controls", {
          method: "PUT",
          body: JSON.stringify({ capability, ...update })
        });
        setCtrlStatus(next);
      } catch (err) {
        setStepErr(err instanceof Error ? serverText(err.message) : uiText("更新操控开关失败"));
      } finally {
        setCtrlSaving(null);
      }
    },
    [ctrlSaving, cancelBrowserProbe]
  );

  const handleTestBrowserControl = useCallback(async () => {
    if (browserTesting) {
      cancelBrowserProbe();
      setBrowserTestResult("");
      return;
    }
    const probe = new AbortController();
    browserProbeRef.current = probe;
    setBrowserTesting(true);
    setBrowserTestResult("");
    try {
      const { connection } = await apiFetch<{ connection: "tab" | "blank" }>("/api/computer-controls/browser-test", {
        method: "POST",
        body: "{}",
        signal: probe.signal
      });
      if (!probe.signal.aborted) {
        setBrowserTestResult(
          connection === "tab"
            ? uiText("已验证可访问授权网页。会话使用时由扩展确认目标。")
            : uiText("连接成功，可从新标签页浏览网站。")
        );
      }
    } catch (err) {
      if (!probe.signal.aborted) {
        setBrowserTestResult(err instanceof Error ? serverText(err.message) : uiText("浏览器连接测试失败"));
      }
    } finally {
      if (!probe.signal.aborted) {
        browserProbeRef.current = undefined;
        setBrowserTesting(false);
      }
    }
  }, [browserTesting, cancelBrowserProbe]);

  const handleCheckDesktopPermissions = useCallback(async () => {
    setPermChecking(true);
    setPermStatus("");
    try {
      const { permission } = await apiFetch<{ permission: string }>("/api/computer-controls/permissions", {
        method: "POST",
        body: "{}"
      });
      setPermStatus(
        permission === "required"
          ? "required"
          : permission === "granted"
            ? "granted"
            : "connected"
      );
    } catch (err) {
      setPermStatus(err instanceof Error ? serverText(err.message) : uiText("检查系统权限失败"));
    } finally {
      setPermChecking(false);
    }
  }, []);

  const handleRevealDesktopDriver = useCallback(async () => {
    if (driverRevealing) return;
    setDriverRevealing(true);
    setDriverRevealNote("");
    try {
      const res = await apiFetch<DriverRevealResult>("/api/computer-controls/reveal-driver", {
        method: "POST",
        body: "{}"
      });
      setDriverRevealNote(
        res.outcome === "selection-requested"
          ? uiText("已请求文件管理器选中驱动。")
          : res.outcome === "folder-opened"
            ? uiText("已打开驱动所在文件夹。")
            : res.path
      );
    } catch (err) {
      setDriverRevealNote(err instanceof Error ? serverText(err.message) : uiText("无法定位桌面驱动"));
    } finally {
      setDriverRevealing(false);
    }
  }, [driverRevealing]);

  // Load step-specific data on entry
  useEffect(() => {
    setStepErr("");
    if (step !== 3 || method !== "oauth") {
      setLoginFlow((prev) => (prev && prev.status === "completed" ? null : prev));
    }
    if (step !== 6) {
      cancelBrowserProbe();
    }
    if (step === 3) {
      if (method === "magpie") {
        void loadMagpie();
      } else if (method === "oauth" || method === "apikey") {
        void loadProvidersList(false);
      }
    } else if (step === 4 || step === 5) {
      void loadModelSettings(true);
    } else if (step === 6) {
      void loadComputerControls();
    }
    return () => {
      if (step === 6) cancelBrowserProbe();
    };
  }, [step, method, loadMagpie, loadProvidersList, loadModelSettings, loadComputerControls, cancelBrowserProbe]);

  // Pre-select Qoder models (or all available) once Magpie models arrive
  useEffect(() => {
    if (!magpieStatus || magpieStatus.models.length === 0) return;
    const allIds = magpieStatus.models.map((m) => m.id);
    const validSet = new Set(allIds);
    const qoderIds = magpieStatus.models.filter(isQoderMagpieModel).map((m) => m.id);
    if (!magpieInitSelectedRef.current) {
      magpieInitSelectedRef.current = true;
      if (magpieStatus.configuredModelIds && magpieStatus.configuredModelIds.length > 0) {
        const existing = magpieStatus.configuredModelIds.filter((id) => validSet.has(id));
        if (existing.length > 0) {
          setMagpieSelectedIds(existing);
          return;
        }
      }
      setMagpieSelectedIds(qoderIds.length > 0 ? qoderIds : allIds);
    } else {
      // If Qoder models newly appeared after login, auto-select them!
      setMagpieSelectedIds((prev) => {
        const kept = prev.filter((id) => validSet.has(id));
        if (qoderIds.length > 0 && !kept.some((id) => qoderIds.includes(id))) {
          return qoderIds;
        }
        return kept.length > 0 ? kept : qoderIds.length > 0 ? qoderIds : allIds;
      });
    }
  }, [magpieStatus]);

  // Pre-warm Magpie's Qoder plugin in background as soon as user enters Qoder setup with Magpie running
  useEffect(() => {
    if (step !== 3 || method !== "magpie") return;
    if (!magpieStatus?.running) {
      qoderPrewarmStartedRef.current = false;
      return;
    }
    if (
      magpieStatus.qoderPluginInstalled ||
      magpieStatus.qoderModelCount > 0 ||
      qoderPrewarmStartedRef.current
    ) {
      return;
    }
    qoderPrewarmStartedRef.current = true;
    void runMagpieActionApi("prepare_qoder_plugin").catch(() => {
      qoderPrewarmStartedRef.current = false;
    });
  }, [step, method, magpieStatus?.running, magpieStatus?.qoderPluginInstalled, magpieStatus?.qoderModelCount]);

  // Poll Magpie while installing, signing in, syncing Qoder models, or briefly awaiting gateway reload
  const installPhase = magpieStatus?.installState?.phase;
  const magpieInstallRunning =
    installPhase === "downloading" ||
    installPhase === "verifying" ||
    installPhase === "installing" ||
    installPhase === "starting";
  const qoderLoginPhase = magpieStatus?.qoderLogin?.phase;
  const qoderLoginRunning =
    qoderLoginPhase === "installing" || qoderLoginPhase === "signing_in" || qoderLoginPhase === "syncing";

  useEffect(() => {
    if ((magpieStatus?.qoderModelCount ?? 0) > 0 && postLoginAwaitingModels) {
      setPostLoginAwaitingModels(false);
    }
  }, [magpieStatus?.qoderModelCount, postLoginAwaitingModels]);

  useEffect(() => {
    if (!postLoginAwaitingModels) return;
    const stopTimer = window.setTimeout(() => setPostLoginAwaitingModels(false), 12_000);
    return () => window.clearTimeout(stopTimer);
  }, [postLoginAwaitingModels]);

  useEffect(() => {
    if (step !== 3 || method !== "magpie") return;
    if (!magpieInstallRunning && !qoderLoginRunning && !postLoginAwaitingModels) return;
    let disposed = false;
    const poll = () => {
      if (disposed) return;
      void fetchMagpieStatus()
        .then((res) => {
          if (!disposed) setMagpieStatus(res.status);
        })
        .catch(() => {});
    };
    const onVisible = () => {
      if (!document.hidden) poll();
    };
    const timer = window.setInterval(poll, 650);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [step, method, magpieInstallRunning, qoderLoginRunning, postLoginAwaitingModels]);

  useEffect(() => {
    if (prevMagpieInstallingRef.current && !magpieInstallRunning && installPhase === "completed") {
      onNotify(uiText("Magpie 已安装并启动"), "saved");
      void loadMagpie();
    }
    prevMagpieInstallingRef.current = Boolean(magpieInstallRunning);
  }, [magpieInstallRunning, installPhase, onNotify, loadMagpie]);

  useEffect(() => {
    if (prevQoderLoggingInRef.current && !qoderLoginRunning) {
      if (qoderLoginPhase === "completed") {
        if ((magpieStatus?.qoderModelCount ?? 0) === 0) {
          setPostLoginAwaitingModels(true);
        }
        onNotify(uiText("Qoder 登录成功，勾选模型即可同步"), "saved");
        onRefreshQuotas?.(true);
        void fetchMagpieStatus()
          .then((res) => setMagpieStatus(res.status))
          .catch(() => {});
      } else if (qoderLoginPhase === "failed" && magpieStatus?.qoderLogin?.error) {
        setStepErr(serverText(magpieStatus.qoderLogin.error));
      }
    }
    prevQoderLoggingInRef.current = Boolean(qoderLoginRunning);
  }, [qoderLoginRunning, qoderLoginPhase, magpieStatus?.qoderModelCount, magpieStatus?.qoderLogin?.error, onNotify, onRefreshQuotas]);

  // Poll standard OAuth flow (also re-polls immediately when user returns from browser tab)
  const completedFlowIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!loginFlow || (loginFlow.status !== "running" && loginFlow.status !== "waiting_input")) return;
    const flowId = loginFlow.flowId;
    let disposed = false;
    let inFlight = false;
    const poll = () => {
      if (disposed || inFlight) return;
      inFlight = true;
      void pollProviderLoginFlow(flowId)
        .then((res) => {
          if (disposed) return;
          if (res.flow.status === "completed") {
            setLoginFlow(res.flow);
            if (completedFlowIdRef.current !== res.flow.flowId) {
              completedFlowIdRef.current = res.flow.flowId;
              onMarkStep("models");
              const label = providers.find((p) => p.id === res.flow.provider)?.label || res.flow.provider;
              onNotify(uiText("已完成 {0} 登录", label), "saved");
              void refreshEverything();
            }
          } else if (res.flow.status === "failed") {
            setStepErr(res.flow.error ? serverText(res.flow.error) : uiText("登录失败，请重试"));
            setLoginFlow(null);
          } else if (res.flow.status === "cancelled") {
            setLoginFlow(null);
          } else {
            setLoginFlow(res.flow);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    const onVisible = () => {
      if (!document.hidden) poll();
    };
    const timer = window.setInterval(poll, 650);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loginFlow?.flowId, loginFlow?.status, providers, onMarkStep, onNotify, refreshEverything]);

  const effectiveModels = modelCfg?.availableModels?.length ? modelCfg.availableModels : availableModels;
  const modelReady = effectiveModels.length > 0;

  const readyProviderSummary = useMemo(() => {
    const provs = Array.from(new Set(effectiveModels.map((m) => m.provider)));
    return provs.slice(0, 2).join("、") + (provs.length > 2 ? ` 等` : "");
  }, [effectiveModels]);

  const handleMagpieAction = async (
    action: "install_magpie" | "cancel_magpie_install" | "launch" | "login_qoder" | "cancel_qoder_login"
  ) => {
    setMagpieBusy(true);
    setStepErr("");
    try {
      const res = await runMagpieActionApi(
        action,
        undefined,
        action === "login_qoder" ? qoderSite : undefined,
        action === "launch" ? { background: true } : undefined
      );
      setMagpieStatus(res.status);
      if (action === "launch" && !res.status.running) {
        // Wait briefly for the background tray gateway to finish binding its port
        for (let i = 0; i < 10; i += 1) {
          await new Promise((r) => window.setTimeout(r, 450));
          const latest = await fetchMagpieStatus().catch(() => null);
          if (latest?.status) {
            setMagpieStatus(latest.status);
            if (latest.status.running) break;
          }
        }
      }
    } catch (err) {
      setStepErr(err instanceof Error ? err.message : uiText("操作失败，请重试"));
    } finally {
      setMagpieBusy(false);
    }
  };

  const handleSyncMagpie = async () => {
    if (magpieSelectedIds.length === 0) return;
    setMagpieBusy(true);
    setStepErr("");
    try {
      const res = await syncMagpieToPiApi(undefined, magpieSelectedIds, true);
      setMagpieStatus(res.status);
      onMarkStep("models");
      onNotify(uiText("已同步 {0} 个 Magpie 模型", res.syncedModels), "saved");
      await refreshEverything();
    } catch (err) {
      setStepErr(err instanceof Error ? err.message : uiText("同步 Magpie 模型失败"));
    } finally {
      setMagpieBusy(false);
    }
  };

  const handleQuickSaveApiKey = async (e: Event) => {
    e.preventDefault();
    if (!apiKeyInput.trim() || apiKeySaving) return;
    setApiKeySaving(true);
    setStepErr("");
    try {
      const res = await saveProviderApiKey(selectedKeyProvider, apiKeyInput.trim());
      setApiKeyInput("");
      onMarkStep("models");
      onNotify(serverText(res.message), "saved");
      await refreshEverything();
    } catch (err) {
      setStepErr(err instanceof Error ? err.message : uiText("保存 API Key 失败"));
    } finally {
      setApiKeySaving(false);
    }
  };

  const handleStartOAuth = async (providerId: string) => {
    setStepErr("");
    setFlowInput("");
    try {
      const res = await startProviderLoginFlow(providerId);
      setLoginFlow(res.flow);
    } catch (err) {
      setStepErr(err instanceof Error ? err.message : uiText("启动登录流程失败"));
    }
  };

  // Step 3 & 4 instant auto-save
  const patchModelPrefs = useCallback(
    async (patch: Parameters<typeof saveModelConfig>[0]) => {
      setCfgSaving(true);
      setStepErr("");
      try {
        const updated = await saveModelConfig(patch);
        setModelCfg(updated);
        onMarkStep("models");
        await onSyncModels(updated);
        setCfgSavedHint(true);
        window.setTimeout(() => setCfgSavedHint(false), 1600);
      } catch (err) {
        setStepErr(err instanceof Error ? err.message : uiText("保存模型设置失败"));
      } finally {
        setCfgSaving(false);
      }
    },
    [onMarkStep, onSyncModels]
  );

  const enabledList = modelCfg?.settings.enabledModels ?? [];
  const scopedSet = useMemo(() => {
    if (enabledList.length === 0) return new Set<string>();
    return new Set(filterModelsByEnabledPatterns(effectiveModels, enabledList).map((m) => modelKey(m).toLowerCase()));
  }, [effectiveModels, enabledList]);

  const step3Providers = useMemo(
    () => Array.from(new Set(effectiveModels.map((m) => m.provider))),
    [effectiveModels]
  );

  const filteredStep3Models = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return effectiveModels
      .filter((m) => {
        if (modelProviderFilter !== "all" && m.provider !== modelProviderFilter) return false;
        if (!q) return true;
        return (
          m.name.toLowerCase().includes(q) ||
          m.id.toLowerCase().includes(q) ||
          m.provider.toLowerCase().includes(q) ||
          (m.label ? m.label.toLowerCase().includes(q) : false)
        );
      })
      .sort(compareModelsByRank);
  }, [effectiveModels, modelSearch, modelProviderFilter]);

  const toggleFavoriteModel = (m: SafeModelInfo) => {
    const key = modelKey(m);
    const lower = key.toLowerCase();
    const next = scopedSet.has(lower)
      ? filterModelsByEnabledPatterns(effectiveModels, enabledList)
          .filter((item) => modelKey(item).toLowerCase() !== lower)
          .map((item) => modelKey(item))
      : [...enabledList, key];
    void patchModelPrefs({ enabledModels: next });
  };

  const toggleDefaultModel = (m: SafeModelInfo) => {
    const isDef =
      modelCfg?.settings.defaultProvider?.toLowerCase() === m.provider.toLowerCase() &&
      modelCfg?.settings.defaultModel?.toLowerCase() === m.id.toLowerCase();
    void patchModelPrefs({
      defaultProvider: isDef ? null : m.provider,
      defaultModel: isDef ? null : m.id
    });
  };

  const oauthProviders = useMemo(() => {
    const priority = new Map([
      ["google-ai-ultra", 0],
      ["openai-codex", 1],
      ["anthropic", 2],
      ["openai", 3],
      ["github-copilot", 4]
    ]);
    return providers
      .filter((p) => p.supportsOAuth && p.id !== "qoder-acp")
      .sort((a, b) => (priority.get(a.id) ?? 99) - (priority.get(b.id) ?? 99))
      .slice(0, 6);
  }, [providers]);

  const keyPreset = QUICK_API_KEY_PRESETS.find((p) => p.id === selectedKeyProvider) ?? QUICK_API_KEY_PRESETS[0]!;

  const starterPrompts = hasProject
    ? [
        {
          label: uiText("梳理项目结构与入口"),
          text: uiText("帮我快速梳理当前项目的目录结构、核心入口与运行方式")
        },
        {
          label: uiText("/plan 只读规划后再动手"),
          text: "/plan "
        }
      ]
    : [
        {
          label: uiText("了解常用斜杠命令"),
          text: uiText("介绍一下 Pi Studio 最常用的斜杠命令和工作流")
        },
        {
          label: uiText("/plan 先规划再执行"),
          text: "/plan "
        }
      ];

  // Magpie single-stage state machine for Step 2
  const magpieState:
    | "loading"
    | "install"
    | "installing"
    | "launch"
    | "login"
    | "logging_in"
    | "syncing"
    | "pick"
    | "synced" = (() => {
    if (!magpieStatus) return "loading";
    if (magpieInstallRunning) return "installing";
    if (!magpieStatus.installed && !magpieStatus.running) return "install";
    if (magpieStatus.installed && !magpieStatus.running) return "launch";
    if (qoderLoginPhase === "installing" || qoderLoginPhase === "signing_in") return "logging_in";
    if (qoderLoginPhase === "syncing") return "syncing";
    if (magpieStatus.configured && magpieStatus.qoderModelCount > 0) return "synced";
    if (magpieStatus.qoderModelCount > 0) return "pick";
    if (postLoginAwaitingModels || qoderLoginPhase === "completed") return "syncing";
    return "login";
  })();

  const magpiePickList = useMemo(() => {
    if (!magpieStatus) return [];
    const qoderOnly = magpieStatus.models.filter(isQoderMagpieModel);
    return qoderOnly.length > 0 ? qoderOnly : magpieStatus.models;
  }, [magpieStatus]);

  const connectionChoices = (
    <div class="wg-connect-list">
      {([
        ["oauth", GlobeIcon, "使用订阅账号", "OpenAI Codex、Claude、Copilot 等"],
        ["magpie", SparklesIcon, "连接 Qoder", "通过 Magpie 使用已有订阅"],
        ["apikey", KeyIcon, "API Key", "适用于已有服务商密钥的用户"]
      ] as const).map(([id,Icon,label,hint]) =>
        <button key={id} type="button" class="wg-choice-card" onClick={() => onChangeStep(3,id)}>
          <span class="wg-choice-icon"><Icon size={17}/></span>
          <span class="wg-choice-text"><strong>{uiText(label)}</strong><span>{uiText(hint)}</span></span>
          <ChevronRightIcon size={15}/>
        </button>)}
    </div>
  );

  return (
    <section ref={stageRef} class="wg-stage" aria-label={uiText("新手快速上手引导")}>
      <div class="wg-card">
        {step !== 1 && <>
        {/* Minimalist Top Progress Bar */}
        <header class="wg-top">
          <div class="wg-progress-wrap">
            <span class="wg-step-counter mono">{uiText("第 {0} / {1} 步", step, TOTAL_STEPS)}</span>
            <div class="wg-progress-track" role="navigation" aria-label={uiText("引导步骤")}>
              {Array.from({ length: TOTAL_STEPS }, (_, idx) => {
                const n = (idx + 1) as WelcomeWizardStep;
                const canJump = n <= step || n <= 2 || (modelReady && n >= 4);
                const segLabel = `${n}. ${uiText(STEP_LABELS[n])}`;
                return (
                  <button
                    key={n}
                    type="button"
                    tabIndex={canJump ? 0 : -1}
                    disabled={!canJump}
                    aria-label={segLabel}
                    aria-current={n === step ? "step" : undefined}
                    title={segLabel}
                    class={`wg-progress-seg${n < step ? " is-done" : n === step ? " is-active" : ""}`}
                    onClick={() => {
                      if (canJump) onChangeStep(n);
                    }}
                  />
                );
              })}
            </div>
          </div>
          <button type="button" class="btn-ghost-sm wg-skip-btn" onClick={onComplete}>
            {uiText("跳过")}
          </button>
        </header>

        </>}
        {stepErr ? (
          <div class="wg-error-banner" role="alert">
            <span>{stepErr}</span>
          </div>
        ) : null}

        {step === 1 ? (
          <div key="step-1" class="wg-body">
            <div class="wg-start">
              <BrandMark size={34}/>
              <h1 class="wg-title">{uiText("欢迎使用 Pi Studio")}</h1>
              <button type="button" class="btn-ghost-sm wg-skip-btn" onClick={onComplete}>
                {uiText(modelReady ? "关闭" : "稍后设置")}
              </button>
            </div>
            <p class="wg-sub">{modelReady
              ? uiText("已找到 {0} 个模型，可以直接开始对话。", effectiveModels.length)
              : uiText("选择一种方式连接模型，就能开始对话。")}</p>
            {modelReady ? <div class="wg-ready">
              <button type="button" class="btn-primary" onClick={onComplete}>{uiText("开始对话")}</button>
              <button type="button" class="btn-secondary" onClick={()=>onChangeStep(4)}>{uiText("挑选常用模型")}</button>
              <button type="button" class="btn-ghost-sm" onClick={()=>onChangeStep(2)}>{uiText("连接其他账号")}</button>
            </div> : connectionChoices}
            <details class="wg-appearance">
              <summary>
                <PaletteIcon size={15}/>
                <span>{uiText("个性化外观")}</span>
                <span class="wg-current-theme">{uiText(activeAppearance.themeDef.label)}</span>
                <ChevronRightIcon size={14}/>
              </summary>
            <div class="wg-theme-panel">
              <div class="wg-theme-scheme-bar">
                <div class="wg-theme-group-head">
                  <span class="wg-theme-group-title">{uiText("明暗模式")}</span>
                  {activeAppearance.themeDef.schemeOnlyHint ? (
                    <span class="wg-theme-scheme-note">{uiText(activeAppearance.themeDef.schemeOnlyHint)}</span>
                  ) : null}
                </div>
                <div class="wg-theme-mode-seg" role="group" aria-label={uiText("明暗模式")}>
                  <button
                    type="button"
                    class={`wg-theme-mode-btn${effectiveSchemeMode === "light" ? " is-active" : ""}`}
                    aria-pressed={effectiveSchemeMode === "light"}
                    onClick={() => {
                      onSelectColorScheme("light");
                      onMarkStep("theme");
                    }}
                  >
                    <SunIcon size={12} />
                    <span>{uiText("浅色")}</span>
                  </button>
                  <button
                    type="button"
                    class={`wg-theme-mode-btn${effectiveSchemeMode === "dark" ? " is-active" : ""}`}
                    aria-pressed={effectiveSchemeMode === "dark"}
                    onClick={() => {
                      onSelectColorScheme("dark");
                      onMarkStep("theme");
                    }}
                  >
                    <MoonIcon size={12} />
                    <span>{uiText("深色")}</span>
                  </button>
                  <button
                    type="button"
                    class={`wg-theme-mode-btn${effectiveSchemeMode === "system" ? " is-active" : ""}`}
                    aria-pressed={effectiveSchemeMode === "system"}
                    onClick={() => {
                      onSelectColorScheme("system");
                      onMarkStep("theme");
                    }}
                  >
                    <span>{uiText("跟随")}</span>
                  </button>
                </div>
              </div>

              <div class="wg-theme-section">
                <div class="wg-theme-group-head">
                  <span class="wg-theme-group-title">{uiText("标准色板")}</span>
                  <span class="wg-theme-group-sub">{uiText("清雅耐看 · 支持浅色与深色")}</span>
                </div>
                <div class="wg-theme-std-grid">
                  {standardThemes.map((t) => {
                    const isSelected = activeAppearance.palette === t.id;
                    const primarySwatch =
                      (activeAppearance.effectiveScheme === "light" ? t.swatches.light : t.swatches.dark) ??
                      t.swatches.dark;
                    const altSwatch =
                      (activeAppearance.effectiveScheme === "light" ? t.swatches.dark : t.swatches.light) ??
                      primarySwatch;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        class={`wg-theme-std-card${isSelected ? " is-active" : ""}`}
                        aria-pressed={isSelected}
                        onClick={() => {
                          onSelectPalette(t.id);
                          onMarkStep("theme");
                        }}
                      >
                        <span class="wg-theme-swatch-pair" aria-hidden="true">
                          <span class="wg-theme-swatch-main" style={{ background: primarySwatch }} />
                          <span class="wg-theme-swatch-sub" style={{ background: altSwatch }} />
                        </span>
                        <span class="wg-theme-std-text">
                          <strong>{uiText(t.label)}</strong>
                          <span>{uiText(THEME_FLAVOR_SUBTITLES[t.id])}</span>
                        </span>
                        {isSelected ? (
                          <span class="wg-theme-check" aria-hidden="true">
                            <CheckIcon size={12} />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div class="wg-theme-section">
                <div class="wg-theme-group-head">
                  <span class="wg-theme-group-title">{uiText("旗舰光学特效")}</span>
                  <span class="wg-theme-group-sub">{uiText("动态光影背景 · 能量滑块 · 空态热力卡")}</span>
                </div>
                <div class="wg-theme-fx-grid">
                  {specialThemes.map((t) => {
                    const isSelected = activeAppearance.palette === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        class={`wg-theme-fx-card${isSelected ? " is-active" : ""}`}
                        data-theme-card={t.id}
                        aria-pressed={isSelected}
                        onClick={() => {
                          onSelectPalette(t.id);
                          onMarkStep("theme");
                        }}
                      >
                        <span class="wg-theme-fx-top">
                          <span class="wg-theme-fx-head">
                            <span class={`theme-quick-dot is-special is-${t.id}`} aria-hidden="true" />
                            <strong class="wg-theme-fx-name">{uiText(t.label)}</strong>
                          </span>
                          <span class="wg-theme-fx-right">
                            {t.badge ? <span class="palette-fx-tag">{uiText(t.badge)}</span> : null}
                            {isSelected ? (
                              <span class="wg-theme-fx-check" aria-hidden="true">
                                <CheckIcon size={12} />
                              </span>
                            ) : (
                              <SparklesIcon size={12} class="wg-theme-fx-spark" />
                            )}
                          </span>
                        </span>
                        <span class="wg-theme-fx-desc">{uiText(THEME_FLAVOR_SUBTITLES[t.id])}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            </details>
          </div>
        ) : step === 2 ? (
          /* STEP 2 / 7: Pick how to connect (3 clean choice cards) */
          <div key="step-2" class="wg-body">
            <div class="wg-hero">
              <h1 class="wg-title">{uiText("接入你的 AI 模型")}</h1>
              <p class="wg-sub">
                {modelReady
                  ? uiText("已检测到 {0}（共 {1} 个模型）。还要再接入其他来源吗？", readyProviderSummary, effectiveModels.length)
                  : uiText("选择一种方式连接你的第一个 AI 模型：")}
              </p>
            </div>

            {connectionChoices}

            <footer class="wg-foot">
              <button type="button" class="btn-ghost-sm" onClick={() => onChangeStep(1)}>
                {uiText("返回欢迎页")}
              </button>
              {modelReady ? (
                <button
                  type="button"
                  class="btn-primary btn-sm"
                  onClick={() => onChangeStep(4)}
                >
                  {uiText("先用现有模型，继续下一步 →")}
                </button>
              ) : null}
            </footer>
          </div>
        ) : step === 3 ? (
          /* STEP 3 / 7: Complete ONLY the chosen connection (1 action at a time!) */
          <div key="step-3" class="wg-body">
            {method === "magpie" ? (
              <>
                <div class="wg-hero">
                  <h1 class="wg-title">{uiText("连接 Qoder 订阅")}</h1>
                  <p class="wg-sub">
                    {magpieState === "install"
                      ? uiText("点击下方按钮自动下载并启动官方 Magpie 网关。")
                      : magpieState === "installing"
                        ? uiText("正在下载并安装 Magpie，请稍候…")
                        : magpieState === "launch"
                          ? uiText("本机已安装 Magpie，先启动它即可登录 Qoder。")
                          : magpieState === "login"
                            ? uiText("选择站点并点击下方按钮，在浏览器完成 Qoder 登录。")
                            : magpieState === "logging_in"
                              ? qoderLoginPhase === "installing"
                                ? uiText("首次连接需准备 Qoder 插件，完成后将自动打开浏览器。")
                                : magpieStatus?.qoderLogin?.authUrl
                                  ? uiText("请在打开的浏览器窗口中完成 Qoder 授权…")
                                  : uiText("正在启动授权会话，即将自动打开浏览器…")
                              : magpieState === "syncing"
                                ? uiText("Qoder 登录成功，正在拉取可用模型列表…")
                                : magpieState === "pick"
                                  ? uiText("已获取 Qoder 模型，确认后一键同步到 Pi Studio。")
                                  : magpieState === "synced"
                                    ? uiText("Qoder 模型已就绪，可以继续下一步了。")
                                    : uiText("正在检测本机 Magpie 状态…")}
                  </p>
                </div>

                <div class="wg-focus-box">
                  {magpieState === "loading" || magpieLoading && !magpieStatus ? (
                    <div class="wg-center-note">{uiText("检测中…")}</div>
                  ) : magpieState === "install" ? (
                    <div class="wg-single-action">
                      <button
                        type="button"
                        class="btn-primary"
                        disabled={magpieBusy}
                        onClick={() => void handleMagpieAction("install_magpie")}
                      >
                        {magpieBusy ? uiText("准备安装…") : uiText("一键安装 Magpie")}
                      </button>
                    </div>
                  ) : magpieState === "installing" ? (
                    <div class="wg-progress-box">
                      <div class="wg-progress-meta">
                        <span>{magpieStatus?.installState?.message || uiText("正在下载安装 Magpie…")}</span>
                        {typeof magpieStatus?.installState?.percent === "number" ? (
                          <span class="mono">{magpieStatus.installState.percent}%</span>
                        ) : null}
                      </div>
                      <div class="wg-bar-track" aria-hidden="true">
                        <div
                          class="wg-bar-fill"
                          style={{
                            width: `${Math.max(8, Math.min(100, magpieStatus?.installState?.percent ?? 18))}%`
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        onClick={() => void handleMagpieAction("cancel_magpie_install")}
                      >
                        {uiText("取消")}
                      </button>
                    </div>
                  ) : magpieState === "launch" ? (
                    <div class="wg-single-action">
                      <button
                        type="button"
                        class="btn-primary"
                        disabled={magpieBusy}
                        onClick={() => void handleMagpieAction("launch")}
                      >
                        {magpieBusy ? uiText("启动中…") : uiText("启动 Magpie")}
                      </button>
                    </div>
                  ) : magpieState === "login" ? (
                    <div class="wg-single-action">
                      <div class="wg-site-toggle" role="radiogroup" aria-label={uiText("选择 Qoder 站点")}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={qoderSite === "qoder"}
                          class={`dir-quick-chip${qoderSite === "qoder" ? " active" : ""}`}
                          onClick={() => setQoderSite("qoder")}
                        >
                          {uiText("国际版")}
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={qoderSite === "qoder-cn"}
                          class={`dir-quick-chip${qoderSite === "qoder-cn" ? " active" : ""}`}
                          onClick={() => setQoderSite("qoder-cn")}
                        >
                          {uiText("国内版 CN")}
                        </button>
                      </div>
                      <button
                        type="button"
                        class="btn-primary"
                        disabled={magpieBusy}
                        onClick={() => void handleMagpieAction("login_qoder")}
                      >
                        {magpieBusy ? uiText("正在打开登录…") : uiText("一键登录 Qoder")}
                      </button>
                      {magpieStatus && magpieStatus.models.length > 0 ? (
                        <button
                          type="button"
                          class="btn-ghost-sm"
                          disabled={magpieBusy}
                          onClick={() => void handleSyncMagpie()}
                        >
                          {uiText("或先同步 Magpie 已有的 {0} 个模型", magpieStatus.models.length)}
                        </button>
                      ) : null}
                    </div>
                  ) : magpieState === "logging_in" ? (
                    <div class="wg-progress-box">
                      <span class="wg-center-note">
                        {magpieStatus?.qoderLogin?.message
                          ? serverText(magpieStatus.qoderLogin.message)
                          : qoderLoginPhase === "installing"
                            ? uiText("正在准备 Qoder 插件…")
                            : uiText("正在打开浏览器进行 Qoder 授权…")}
                      </span>
                      <div class="wg-bar-track" aria-hidden="true">
                        <div class="wg-bar-fill is-indeterminate" />
                      </div>
                      <div class="wg-btn-row">
                        {magpieStatus?.qoderLogin?.authUrl ? (
                          <a
                            href={magpieStatus.qoderLogin.authUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            class="btn-primary btn-sm"
                            style={{ textDecoration: "none" }}
                          >
                            <ExternalLinkIcon size={12} />
                            <span>{uiText("手动打开授权页")}</span>
                          </a>
                        ) : null}
                        <button
                          type="button"
                          class="btn-ghost-sm"
                          onClick={() => void handleMagpieAction("cancel_qoder_login")}
                        >
                          {uiText("取消")}
                        </button>
                      </div>
                    </div>
                  ) : magpieState === "syncing" ? (
                    <div class="wg-progress-box">
                      <div class="wg-syncing-head">
                        <span class="wg-done-icon is-sm"><CheckIcon size={12} /></span>
                        <span>
                          {magpieStatus?.qoderLogin?.message && qoderLoginPhase === "syncing"
                            ? serverText(magpieStatus.qoderLogin.message)
                            : uiText("Qoder 登录成功，正在加载可用模型…")}
                        </span>
                      </div>
                      <div class="wg-bar-track" aria-hidden="true">
                        <div class="wg-bar-fill is-indeterminate" />
                      </div>
                      {qoderLoginPhase === "completed" ? (
                        <div class="wg-btn-row">
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            disabled={magpieLoading}
                            onClick={() => void loadMagpie()}
                          >
                            <RefreshIcon size={12} />
                            <span>{uiText("立即刷新模型")}</span>
                          </button>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            disabled={magpieBusy}
                            onClick={() => void handleMagpieAction("login_qoder")}
                          >
                            {uiText("重新登录")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : magpieState === "pick" ? (
                    <div class="wg-pick-wrap">
                      <div class="wg-pick-chips">
                        {magpiePickList.map((m) => {
                          const checked = magpieSelectedIds.includes(m.id);
                          return (
                            <label key={m.id} class={`wg-pick-chip${checked ? " is-checked" : ""}`}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setMagpieSelectedIds((prev) =>
                                    prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                                  )
                                }
                              />
                              <span>{magpieModelShortLabel(m)}</span>
                            </label>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        class="btn-primary"
                        disabled={magpieBusy || magpieSelectedIds.length === 0}
                        onClick={() => void handleSyncMagpie()}
                      >
                        {magpieBusy
                          ? uiText("同步中…")
                          : uiText("同步已选的 {0} 个模型", magpieSelectedIds.length)}
                      </button>
                    </div>
                  ) : (
                    <div class="wg-done-box">
                      <span class="wg-done-icon"><CheckIcon size={16} /></span>
                      <span>
                        {uiText("已接入 {0} 个 Magpie 模型", magpieStatus?.configuredModelIds?.length || magpieStatus?.qoderModelCount || 0)}
                      </span>
                    </div>
                  )}
                </div>
              </>
            ) : method === "oauth" ? (
              <>
                <div class="wg-hero">
                  <h1 class="wg-title">{uiText("订阅账号一键登录")}</h1>
                  <p class="wg-sub">{uiText("点选你的账号（如 Google AI Ultra 或 OpenAI Codex），在浏览器完成官方授权即可。")}</p>
                </div>
                <div class="wg-focus-box">
                  {loginFlow ? (
                    loginFlow.status === "completed" ? (
                      <div class="wg-single-action">
                        <div class="wg-done-box">
                          <span class="wg-done-icon"><CheckIcon size={16} /></span>
                          <span>
                            {uiText(
                              "已完成 {0} 登录",
                              providers.find((p) => p.id === loginFlow.provider)?.label || loginFlow.provider
                            )}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="btn-ghost-sm"
                          onClick={() => setLoginFlow(null)}
                        >
                          {uiText("登录其他账号")}
                        </button>
                      </div>
                    ) : (
                      <div class="wg-oauth-flow">
                        <div class="wg-mini-card-top">
                          <strong>{providers.find((p) => p.id === loginFlow.provider)?.label || loginFlow.provider}</strong>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={async () => {
                              if (loginFlow.status === "running" || loginFlow.status === "waiting_input") {
                                await cancelProviderLoginFlow(loginFlow.flowId).catch(() => {});
                              }
                              setLoginFlow(null);
                            }}
                          >
                            {uiText("取消")}
                          </button>
                        </div>
                        <div class="wg-progress-box">
                          <span class="wg-center-note">
                            {loginFlow.authUrl
                              ? uiText("等待浏览器授权完成…")
                              : uiText("正在启动授权会话，即将自动打开浏览器…")}
                          </span>
                          <div class="wg-bar-track" aria-hidden="true">
                            <div class="wg-bar-fill is-indeterminate" />
                          </div>
                        </div>
                        {loginFlow.authUrl ? (
                          <div class="wg-btn-row">
                            <a
                              href={loginFlow.authUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              class="btn-primary btn-sm"
                              style={{ textDecoration: "none" }}
                            >
                              {uiText("在浏览器打开授权页面")}
                            </a>
                            {loginFlow.deviceCode ? (
                              <button
                                type="button"
                                class="btn-secondary btn-sm"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(loginFlow.deviceCode || "");
                                  setCopiedCode(true);
                                  setTimeout(() => setCopiedCode(false), 1500);
                                }}
                              >
                                <CopyIcon size={12} />
                                <span>{loginFlow.deviceCode} {copiedCode ? "✓" : ""}</span>
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                        {loginFlow.promptMessage && (loginFlow.status === "waiting_input" || loginFlow.status === "running") ? (
                          <form
                            class="wg-inline-form"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (flowSubmitting) return;
                              setFlowSubmitting(true);
                              try {
                                const res = await submitProviderLoginInput(loginFlow.flowId, flowInput);
                                setLoginFlow(res.flow);
                                setFlowInput("");
                              } catch (err) {
                                setStepErr(err instanceof Error ? err.message : uiText("提交失败"));
                              } finally {
                                setFlowSubmitting(false);
                              }
                            }}
                          >
                            <label class="sr-only" htmlFor={flowInputId}>{loginFlow.promptMessage}</label>
                            <input
                              id={flowInputId}
                              type={loginFlow.maskInput ? "password" : "text"}
                              class="wg-input is-mono"
                              placeholder={loginFlow.promptMessage}
                              value={flowInput}
                              onInput={(e) => setFlowInput(e.currentTarget.value)}
                            />
                            <button type="submit" class="btn-primary btn-sm wg-inline-submit" disabled={flowSubmitting}>
                              {uiText("提交")}
                            </button>
                          </form>
                        ) : null}
                      </div>
                    )
                  ) : (
                    <div class="wg-oauth-grid">
                      {oauthProviders.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          class={`wg-oauth-btn${p.status === "ready" ? " is-ready" : ""}`}
                          onClick={() => void handleStartOAuth(p.id)}
                        >
                          <span>{p.label}</span>
                          <span class="wg-oauth-action">
                            {p.status === "ready" ? uiText("已登录") : uiText("登录 →")}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div class="wg-hero">
                  <h1 class="wg-title">{uiText("配置 API Key")}</h1>
                  <p class="wg-sub">{uiText("选好服务商并粘贴密钥，保存后仅存于本机。")}</p>
                </div>
                <form class="wg-focus-box wg-apikey-box" onSubmit={(e) => void handleQuickSaveApiKey(e)}>
                  <div class="wg-chip-row">
                    {QUICK_API_KEY_PRESETS.map((preset) => {
                      const ready = providers.some((p) => p.id === preset.id && p.status === "ready");
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          class={`dir-quick-chip${selectedKeyProvider === preset.id ? " active" : ""}`}
                          onClick={() => {
                            setSelectedKeyProvider(preset.id);
                            setStepErr("");
                          }}
                        >
                          <span>{preset.label}</span>
                          {ready ? <span class="wg-dot-ready" /> : null}
                        </button>
                      );
                    })}
                  </div>
                  <div class="wg-inline-form">
                    <input
                      type="password"
                      class="wg-input is-mono"
                      placeholder={`${keyPreset.label} API Key (${keyPreset.placeholder})`}
                      value={apiKeyInput}
                      onInput={(e) => setApiKeyInput(e.currentTarget.value)}
                    />
                    <button
                      type="submit"
                      class="btn-primary btn-sm wg-inline-submit"
                      disabled={apiKeySaving || !apiKeyInput.trim()}
                    >
                      {apiKeySaving ? uiText("保存中…") : uiText("保存")}
                    </button>
                  </div>
                </form>
              </>
            )}

            <footer class="wg-foot">
              <button type="button" class="btn-ghost-sm" onClick={() => onChangeStep(2)}>
                {uiText("← 换一种方式")}
              </button>
              {modelReady && <button type="button" class="btn-ghost-sm" onClick={()=>onChangeStep(4)}>{uiText("挑选常用模型")}</button>}
              <button
                type="button"
                class="btn-primary btn-sm"
                disabled={!modelReady}
                onClick={onComplete}
              >
                {uiText("开始对话")}
              </button>
            </footer>
          </div>
        ) : step === 4 ? (
          /* STEP 4 / 7: Pick favorite models & default model ONLY */
          <div key="step-4" class="wg-body">
            <div class="wg-hero wg-hero-row">
              <div>
                <h1 class="wg-title">{uiText("挑选常用模型")}</h1>
                <p class="wg-sub">{uiText("勾选几个常用的让下拉菜单更清爽，点 ★ 设为默认（可跳过）。")}</p>
              </div>
              {cfgSaving ? (
                <span class="wg-autosave-tag">{uiText("保存中…")}</span>
              ) : cfgSavedHint ? (
                <span class="wg-autosave-tag is-saved"><CheckIcon size={12} />{uiText("已保存")}</span>
              ) : null}
            </div>

            <div class="wg-focus-box wg-model-box">
              <div class="wg-model-filter-bar">
                <div class="wg-search-bar">
                  <SearchIcon size={14} class="wg-search-icon" />
                  <input
                    type="text"
                    placeholder={uiText("搜索模型名称、ID 或供应商…")}
                    value={modelSearch}
                    onInput={(e) => setModelSearch(e.currentTarget.value)}
                  />
                  {modelSearch ? (
                    <button
                      type="button"
                      class="wg-search-clear"
                      aria-label={uiText("清除搜索")}
                      onClick={() => setModelSearch("")}
                    >
                      <CloseIcon size={12} />
                    </button>
                  ) : null}
                </div>
                {enabledList.length > 0 ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void patchModelPrefs({ enabledModels: [] })}
                  >
                    {uiText("显示全部")}
                  </button>
                ) : null}
              </div>

              {step3Providers.length > 1 ? (
                <div class="wg-chip-row">
                  <button
                    type="button"
                    class={`dir-quick-chip${modelProviderFilter === "all" ? " active" : ""}`}
                    onClick={() => setModelProviderFilter("all")}
                  >
                    {uiText("全部")} ({effectiveModels.length})
                  </button>
                  {step3Providers.map((prov) => (
                    <button
                      key={prov}
                      type="button"
                      class={`dir-quick-chip${modelProviderFilter === prov ? " active" : ""}`}
                      onClick={() => setModelProviderFilter(prov)}
                    >
                      {prov}
                    </button>
                  ))}
                </div>
              ) : null}

              {cfgLoading && effectiveModels.length === 0 ? (
                <div class="wg-center-note">{uiText("读取中…")}</div>
              ) : (
                <div class="wg-model-grid">
                  {filteredStep3Models.slice(0, 50).map((m) => {
                    const keyLower = modelKey(m).toLowerCase();
                    const checked = scopedSet.has(keyLower);
                    const isDefault =
                      modelCfg?.settings.defaultProvider?.toLowerCase() === m.provider.toLowerCase() &&
                      modelCfg?.settings.defaultModel?.toLowerCase() === m.id.toLowerCase();
                    return (
                      <div key={modelKey(m)} class={`wg-model-tile${checked ? " is-checked" : ""}`}>
                        <label class="wg-model-check">
                          <input type="checkbox" checked={checked} onChange={() => toggleFavoriteModel(m)} />
                          <span class="wg-model-tile-text">
                            <span class="wg-model-tile-name" title={m.name}>{m.name}</span>
                            <span class="wg-model-tile-prov">
                              {m.label ? `${m.provider} · ${m.label}` : m.provider}
                            </span>
                          </span>
                        </label>
                        <button
                          type="button"
                          class={`tree-action-btn wg-model-star${isDefault ? " is-default" : ""}`}
                          aria-pressed={isDefault}
                          data-tooltip={isDefault ? uiText("取消默认") : uiText("设为默认")}
                          onClick={() => toggleDefaultModel(m)}
                        >
                          <StarIcon size={12} filled={isDefault} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <footer class="wg-foot">
              <button type="button" class="btn-ghost-sm" onClick={() => onChangeStep(2)}>
                {uiText("← 返回连接")}
              </button>
              <button type="button" class="btn-primary btn-sm" onClick={() => onChangeStep(5)}>
                {uiText("下一步：默认偏好 →")}
              </button>
            </footer>
          </div>
        ) : step === 5 ? (
          /* STEP 5 / 7: Thinking level & Global Context Window ONLY */
          <div key="step-5" class="wg-body">
            <div class="wg-hero wg-hero-row">
              <div>
                <h1 class="wg-title">{uiText("设置默认偏好")}</h1>
                <p class="wg-sub">{uiText("点选即自动保存，对话时也随时能改。")}</p>
              </div>
              {cfgSaving ? (
                <span class="wg-autosave-tag">{uiText("保存中…")}</span>
              ) : cfgSavedHint ? (
                <span class="wg-autosave-tag is-saved"><CheckIcon size={12} />{uiText("已保存")}</span>
              ) : null}
            </div>

            <div class="wg-focus-box wg-pref-stack">
              <div class="wg-pref-block">
                <span class="wg-pref-label">{uiText("默认思考强度")}</span>
                <div class="wg-chip-row">
                  {defaultThinkingOptions(QUICK_THINKING_OPTIONS, effectiveModels,
                    modelCfg?.settings.defaultProvider, modelCfg?.settings.defaultModel).map((opt) => {
                    const active = (modelCfg?.settings.defaultThinkingLevel || "") === opt.value;
                    return (
                      <button
                        key={opt.value || "auto"}
                        type="button"
                        class={`dir-quick-chip${active ? " active" : ""}`}
                        onClick={() => void patchModelPrefs({ defaultThinkingLevel: opt.value || null })}
                      >
                        {uiText(opt.label)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div class="wg-pref-block">
                <span class="wg-pref-label">{uiText("全局默认上下文窗口")}</span>
                <div class="wg-chip-row">
                  {QUICK_CTX_PRESETS.map((opt) => {
                    const active = (modelCfg?.settings.defaultContextWindow ?? null) === opt.value;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        class={`dir-quick-chip mono${active ? " active" : ""}`}
                        onClick={() => void patchModelPrefs({ defaultContextWindow: opt.value })}
                      >
                        {uiText(opt.label)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <footer class="wg-foot">
              <button type="button" class="btn-ghost-sm" onClick={() => onChangeStep(4)}>
                {uiText("← 上一步")}
              </button>
              <button type="button" class="btn-primary btn-sm" onClick={() => onChangeStep(6)}>
                {uiText("下一步：浏览器与桌面操控 →")}
              </button>
            </footer>
          </div>
        ) : step === 6 ? (
          /* STEP 6 / 7: Optional Browser Control & Computer Use */
          <div key="step-6" class="wg-body">
            <div class="wg-hero">
              <div class="wg-title-row">
                <h1 class="wg-title">{uiText("浏览器与桌面操控")}</h1>
                <span class="wg-optional-pill">{uiText("可选")}</span>
              </div>
              <p class="wg-sub">{uiText("让 AI 操控已登录网页或桌面应用。需要时再开启，随时可在设置中调整。")}</p>
            </div>

            <div class="wg-focus-box wg-ctrl-stack">
              {/* Browser Control */}
              <div class={`wg-ctrl-item${ctrlStatus?.browserEnabled ? " is-enabled" : ""}`}>
                <div class="wg-ctrl-head">
                  <span class="wg-ctrl-icon"><GlobeIcon size={15} /></span>
                  <div class="wg-ctrl-text">
                    <strong>{uiText("浏览器操控")}</strong>
                    <span>{uiText("在已登录的浏览器中自动点击、填表与读取网页。")}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(ctrlStatus?.browserEnabled)}
                    aria-label={uiText("浏览器操控")}
                    class={`wg-switch${ctrlStatus?.browserEnabled ? " is-on" : ""}`}
                    disabled={!ctrlStatus || Boolean(ctrlSaving) || Boolean(ctrlStatus.browserConflict)}
                    onClick={() => void updateComputerControl("browser", { enabled: !ctrlStatus?.browserEnabled })}
                  >
                    <span class="wg-switch-thumb" />
                  </button>
                </div>

                {ctrlStatus && (ctrlStatus.browserEnabled || ctrlStatus.browserConflict) ? (
                  <div class="wg-ctrl-detail">
                    {ctrlStatus.browserConflict ? (
                      <p class="wg-ctrl-hint">{uiText("同名 MCP 配置已被自定义。请在设置 → MCP 工具中检查冲突。")}</p>
                    ) : (
                      <>
                        <div class="wg-chip-row">
                          {(ctrlStatus.opencliAvailable || ctrlStatus.browserChannel === "opencli") ? (
                            <button
                              type="button"
                              class={`dir-quick-chip${ctrlStatus.browserChannel === "opencli" ? " active" : ""}`}
                              disabled={Boolean(ctrlSaving)}
                              onClick={() => void updateComputerControl("browser", { enabled: true, channel: "opencli" })}
                            >
                              OpenCLI · Browser Bridge
                            </button>
                          ) : null}
                          <button
                            type="button"
                            class={`dir-quick-chip${ctrlStatus.browserChannel === "chrome" ? " active" : ""}`}
                            disabled={Boolean(ctrlSaving)}
                            onClick={() => void updateComputerControl("browser", { enabled: true, channel: "chrome" })}
                          >
                            Playwright · Chrome
                          </button>
                          <button
                            type="button"
                            class={`dir-quick-chip${ctrlStatus.browserChannel === "msedge" ? " active" : ""}`}
                            disabled={Boolean(ctrlSaving)}
                            onClick={() => void updateComputerControl("browser", { enabled: true, channel: "msedge" })}
                          >
                            Playwright · Edge
                          </button>
                        </div>
                        <div class="wg-ctrl-actions">
                          <a
                            href={
                              ctrlStatus.browserChannel === "opencli"
                                ? "https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk"
                                : "https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm"
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            class="btn-secondary btn-sm"
                            style={{ textDecoration: "none" }}
                          >
                            <ExternalLinkIcon size={12} />
                            <span>
                              {ctrlStatus.browserChannel === "opencli"
                                ? uiText("安装 OpenCLI 官方扩展")
                                : uiText("安装 Playwright 官方扩展")}
                            </span>
                          </a>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() => void handleTestBrowserControl()}
                          >
                            {browserTesting ? uiText("取消测试") : uiText("测试连接")}
                          </button>
                        </div>
                        {browserTesting || browserTestResult ? (
                          <p class="wg-ctrl-status" role="status">
                            {browserTesting
                              ? ctrlStatus.browserChannel === "opencli"
                                ? uiText("正在检查 Browser Bridge…")
                                : uiText("等待你在浏览器中允许连接…")
                              : browserTestResult}
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
              </div>

              {/* Computer Use */}
              <div class={`wg-ctrl-item${ctrlStatus?.desktopEnabled ? " is-enabled" : ""}`}>
                <div class="wg-ctrl-head">
                  <span class="wg-ctrl-icon"><MonitorIcon size={15} /></span>
                  <div class="wg-ctrl-text">
                    <strong>Computer Use</strong>
                    <span>{uiText("查看应用窗口并用键鼠协助完成桌面软件操作。")}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(ctrlStatus?.desktopEnabled)}
                    aria-label="Computer Use"
                    class={`wg-switch${ctrlStatus?.desktopEnabled ? " is-on" : ""}`}
                    disabled={
                      !ctrlStatus ||
                      Boolean(ctrlSaving) ||
                      Boolean(ctrlStatus.desktopConflict) ||
                      !ctrlStatus.driverInstalled
                    }
                    onClick={() => void updateComputerControl("desktop", { enabled: !ctrlStatus?.desktopEnabled })}
                  >
                    <span class="wg-switch-thumb" />
                  </button>
                </div>

                {ctrlStatus && (ctrlStatus.desktopEnabled || ctrlStatus.desktopConflict || !ctrlStatus.driverInstalled) ? (
                  <div class="wg-ctrl-detail">
                    {ctrlStatus.desktopConflict ? (
                      <p class="wg-ctrl-hint">{uiText("同名 MCP 配置已被自定义。请在设置 → MCP 工具中检查冲突。")}</p>
                    ) : !ctrlStatus.driverInstalled ? (
                      <p class="wg-ctrl-hint">{uiText("缺少平台驱动。请重新安装 Pi Studio，并保留 npm 可选依赖。")}</p>
                    ) : (
                      <>
                        <p class="wg-ctrl-hint">
                          {ctrlStatus.platform === "darwin"
                            ? uiText("首次操作时，请为 CuaDriver 授予辅助功能和屏幕录制权限。")
                            : ctrlStatus.platform === "win32"
                              ? uiText("请保持桌面已登录并解锁。管理员窗口需要你亲自操作。")
                              : uiText("支持在当前图形桌面查看窗口与操作键鼠。")}
                        </p>
                        <div class="wg-ctrl-actions">
                          <button
                            type="button"
                            class="btn-secondary btn-sm"
                            disabled={permChecking}
                            onClick={() => void handleCheckDesktopPermissions()}
                          >
                            {permChecking ? uiText("正在检查…") : uiText("检查系统权限")}
                          </button>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            disabled={driverRevealing}
                            onClick={() => void handleRevealDesktopDriver()}
                          >
                            {ctrlStatus.platform === "darwin"
                              ? uiText("在 Finder 显示 CuaDriver.app")
                              : ctrlStatus.platform === "win32"
                                ? uiText("在资源管理器中显示驱动")
                                : uiText("在文件管理器中显示驱动")}
                          </button>
                          {permStatus === "required" && ctrlStatus.platform === "darwin" ? (
                            <>
                              <a
                                href="x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
                                class="btn-ghost-sm"
                                style={{ textDecoration: "none" }}
                              >
                                {uiText("辅助功能")}
                              </a>
                              <a
                                href="x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
                                class="btn-ghost-sm"
                                style={{ textDecoration: "none" }}
                              >
                                {uiText("屏幕录制")}
                              </a>
                            </>
                          ) : null}
                        </div>
                        {permStatus || driverRevealNote ? (
                          <p class="wg-ctrl-status" role="status">
                            {permStatus === "required"
                              ? uiText("系统权限待授权")
                              : permStatus === "granted"
                                ? uiText("系统权限已授予")
                                : permStatus === "connected"
                                  ? uiText("已连接桌面驱动")
                                  : permStatus || driverRevealNote}
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            </div>

            <footer class="wg-foot">
              <button type="button" class="btn-ghost-sm" onClick={() => onChangeStep(5)}>
                {uiText("← 上一步")}
              </button>
              <button type="button" class="btn-primary btn-sm" onClick={() => onChangeStep(7)}>
                {ctrlStatus?.browserEnabled || ctrlStatus?.desktopEnabled
                  ? uiText("下一步：准备开始 →")
                  : uiText("暂不开启，继续 →")}
              </button>
            </footer>
          </div>
        ) : (
          /* STEP 7 / 7: Clean finish + optional Workbench peek / starter prompt */
          <div key="step-7" class="wg-body">
            <div class="wg-hero">
              <h1 class="wg-title">{uiText("一切就绪")}</h1>
              <p class="wg-sub">
                {hasProject
                  ? uiText("当前项目 {0}。点右上角可打开文件与终端工作台，按 ⌘K 全局速搜。", projectName)
                  : uiText("点右上角可打开文件与终端工作台，按 ⌘K 全局速搜。")}
              </p>
            </div>

            <div class="wg-focus-box wg-finish-box">
              <div class="wg-starter-list">
                {starterPrompts.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    class="wg-starter-btn"
                    onClick={() => {
                      onMarkStep("prompt");
                      onInsertSamplePrompt(item.text);
                    }}
                  >
                    <span>{item.label}</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                ))}
              </div>
              <div class="wg-finish-links">
                <button
                  type="button"
                  class="btn-secondary btn-sm"
                  onClick={() => {
                    onMarkStep("workbench");
                    onOpenWorkbench();
                  }}
                >
                  <CodeIcon size={13} />
                  <span>{uiText("打开右侧工作台试试")}</span>
                </button>
                <button type="button" class="btn-ghost-sm" onClick={onOpenUserGuide}>
                  <BookOpenIcon size={12} />
                  <span>{uiText("使用指南")}</span>
                </button>
              </div>
            </div>

            <footer class="wg-foot">
              <button type="button" class="btn-ghost-sm" onClick={() => onChangeStep(6)}>
                {uiText("← 上一步")}
              </button>
              <button type="button" class="btn-primary btn-sm" onClick={onComplete}>
                <CheckIcon size={13} />
                <span>{uiText("完成并开始对话")}</span>
              </button>
            </footer>
          </div>
        )}
      </div>
    </section>
  );
}
