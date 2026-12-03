import { uiText, serverText } from "../lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { LanguageSelect } from "./LanguageSelect";
import { Select } from "./Select";
import { filterModelsByEnabledPatterns, modelKey } from "@shared/model-scope";
import type {
  CustomProviderModelInput,
  DaemonStatusPayload,
  ModelConfigPayload,
  ProviderLoginFlowState,
  ProviderQuotaEntry,
  ProviderQuotasPayload,
  ProviderStatusInfo,
  SafeCustomProviderConfig,
  SafeModelInfo,
  ThinkingLevel
} from "@shared/types";
import {
  cancelProviderLoginFlow,
  deleteCustomProviderApi,
  fetchModelConfig,
  fetchProviders,
  fetchServiceStatus,
  logoutProvider,
  pollProviderLoginFlow,
  refreshModelCatalog,
  saveModelConfig,
  saveProviderApiKey,
  startProviderLoginFlow,
  stopService,
  submitProviderLoginInput,
  upsertCustomProviderApi
} from "../lib/api";
import {
  type AppearancePrefs,
  FONT_SIZE_PRESETS,
  PALETTES,
  resolveColorScheme,
  MONO_FONT_PRESETS,
  UI_FONT_PRESETS
} from "../lib/appearance";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  GlobeIcon,
  ImageIcon,
  KeyIcon,
  PaletteIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ServerIcon,
  SparklesIcon,
  StarIcon,
  TerminalIcon,
  TrashIcon
} from "./Icons";
import { InlineProviderQuota } from "./QuotaPopover";
import { ThirdPartyAgents } from "./ThirdPartyAgents";
import { WebToolsSettings } from "./WebToolsSettings";
import { ImageGenerationSettings } from "./ImageGenerationSettings";
import { canShowTaskNotifications, setTaskNotifications, taskNotificationsEnabled } from "../lib/task-notification";

export type SettingsTab = "appearance" | "models" | "agents" | "web-tools" | "images" | "providers" | "custom" | "service";

interface SettingsModalProps {
  open: boolean;
  initialTab: SettingsTab;
  appearance: AppearancePrefs;
  osDark: boolean;
  quotas?: ProviderQuotasPayload | null;
  onRefreshQuotas?: (force?: boolean) => void;
  onChangeAppearance: (patch: Partial<AppearancePrefs>) => void;
  onResetAppearance: () => void;
  onClose: () => void;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onServiceStopped: () => void;
  onRestartService?: (force: boolean) => Promise<void>;
  serviceRestarting?: boolean;
  onNotify: (message: string, notifyType?: "info" | "warning" | "error") => void;
}

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "appearance", label: "外观与排版" },
  { id: "models", label: "模型管理" },
  { id: "agents", label: "第三方 Agent" },
  { id: "web-tools", label: "网页工具" },
  { id: "images", label: "图片生成" },
  { id: "providers", label: "Provider 认证" },
  { id: "custom", label: "自定义端点" },
  { id: "service", label: "本地服务" }
];

const THINKING_OPTIONS: Array<{ value: ThinkingLevel | ""; label: string }> = [
  { value: "", label: "跟随 Pi 默认" },
  { value: "off", label: "关 (off)" },
  { value: "minimal", label: "极简 (minimal)" },
  { value: "low", label: "低 (low)" },
  { value: "medium", label: "中 (medium)" },
  { value: "high", label: "高 (high)" },
  { value: "xhigh", label: "极高 (xhigh)" },
  { value: "max", label: "最大 (max)" }
];

const API_PROTOCOLS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai"
];

function formatContext(tokens: number): string {
  if (!tokens) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  return `${Math.round(tokens / 1000)}K`;
}

function authMethodBadge(p: ProviderStatusInfo): string {
  if (p.status !== "ready") {
    return p.status === "invalid" ? uiText("凭据无效") : uiText("未配置");
  }
  switch (p.authType) {
    case "oauth":
      return uiText("账号 OAuth");
    case "api_key":
      return "API Key";
    case "environment":
      return uiText("环境变量");
    case "models_json":
      return "models.json";
    default:
      return uiText("已就绪");
  }
}

export function SettingsModal({
  open,
  initialTab,
  appearance,
  osDark,
  quotas,
  onRefreshQuotas,
  onChangeAppearance,
  onResetAppearance,
  onClose,
  onConfigSynced,
  onServiceStopped,
  onRestartService,
  serviceRestarting = false,
  onNotify
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [taskAlerts, setTaskAlerts] = useState(taskNotificationsEnabled);
  const [taskAlertError, setTaskAlertError] = useState(false);

  // Models tab state
  const [modelCfg, setModelCfg] = useState<ModelConfigPayload | null>(null);
  const [draftEnabled, setDraftEnabled] = useState<string[]>([]);
  const [draftDefaultProvider, setDraftDefaultProvider] = useState<string>("");
  const [draftDefaultModel, setDraftDefaultModel] = useState<string>("");
  const [draftDefaultThinking, setDraftDefaultThinking] = useState<ThinkingLevel | "">("");
  const [modelSearch, setModelSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState("all");
  const [expandedModelGroups, setExpandedModelGroups] = useState(() => new Set<string>());
  const [collapsedFilteredGroups, setCollapsedFilteredGroups] = useState(() => new Set<string>());
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsSaving, setModelsSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState("");
  const saveTimerRef = useRef<number | null>(null);

  // Providers tab state
  const [providers, setProviders] = useState<ProviderStatusInfo[]>([]);
  const [customProviders, setCustomProviders] = useState<SafeCustomProviderConfig[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providerSearch, setProviderSearch] = useState("");
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [apiKeyTarget, setApiKeyTarget] = useState<string | null>(null);
  const [apiKeyValue, setApiKeyValue] = useState("");
  const [apiKeySaving, setApiKeySaving] = useState(false);
  const [loginFlow, setLoginFlow] = useState<ProviderLoginFlowState | null>(null);
  const [flowInput, setFlowInput] = useState("");
  const [flowSubmitting, setFlowSubmitting] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // Custom endpoint form state
  const [customId, setCustomId] = useState("");
  const [customName, setCustomName] = useState("");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customApi, setCustomApi] = useState("openai-completions");
  const [customKeyInput, setCustomKeyInput] = useState("");
  const [customClearKey, setCustomClearKey] = useState(false);
  const [customEditingExisting, setCustomEditingExisting] = useState<SafeCustomProviderConfig | null>(null);
  const [customModels, setCustomModels] = useState<CustomProviderModelInput[]>([
    { id: "", name: "", reasoning: false, input: ["text"] }
  ]);
  const [customSaving, setCustomSaving] = useState(false);

  // Service tab state
  const [serviceStatus, setServiceStatus] = useState<DaemonStatusPayload | null>(null);
  const [serviceLoading, setServiceLoading] = useState(false);
  const [serviceStopping, setServiceStopping] = useState(false);
  const [tabError, setTabError] = useState("");

  const loadModels = useCallback(async () => {
    setModelsLoading(true);
    setTabError("");
    try {
      const res = await fetchModelConfig();
      setModelCfg(res);
      setDraftEnabled(res.settings.enabledModels || []);
      setDraftDefaultProvider(res.settings.defaultProvider || "");
      setDraftDefaultModel(res.settings.defaultModel || "");
      setDraftDefaultThinking(res.settings.defaultThinkingLevel || "");
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("读取模型配置失败"));
    } finally {
      setModelsLoading(false);
    }
  }, []);

  const loadProviders = useCallback(async (forceRefresh = false) => {
    setProvidersLoading(true);
    setTabError("");
    try {
      const res = await fetchProviders(forceRefresh);
      setProviders(res.providers);
      setCustomProviders(res.customProviders);
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("加载 Provider 状态失败"));
    } finally {
      setProvidersLoading(false);
    }
  }, []);

  const loadService = useCallback(async () => {
    setServiceLoading(true);
    setTabError("");
    try {
      const res = await fetchServiceStatus();
      setServiceStatus(res);
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("读取服务状态失败"));
    } finally {
      setServiceLoading(false);
    }
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setActiveTab(initialTab);
      setTabError("");
      setSaveFeedback("");
      setApiKeyTarget(null);
      setApiKeyValue("");
      if (!dialog.open) {
        dialog.showModal();
      }
      void loadModels();
      void loadProviders(false);
      if (initialTab === "service") {
        void loadService();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, initialTab, loadModels, loadProviders, loadService]);

  useEffect(() => {
    if (!open) return;
    const tab = tabRefs.current[TABS.findIndex((item) => item.id === activeTab)];
    const list = tab?.parentElement;
    if (!tab || !list) return;
    const reveal = () => {
      if (list.scrollWidth > list.clientWidth) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(tab);
    reveal();
    return () => observer.disconnect();
  }, [open, activeTab]);

  // Poll active OAuth login flow
  useEffect(() => {
    if (!open || !loginFlow) return;
    if (loginFlow.status !== "running" && loginFlow.status !== "waiting_input") return;

    const timer = window.setInterval(() => {
      void pollProviderLoginFlow(loginFlow.flowId)
        .then((res) => {
          setLoginFlow(res.flow);
          if (res.flow.status === "completed") {
            onNotify(uiText("已完成 {0} 登录", res.flow.provider), "info");
            void loadProviders(true);
            void loadModels();
            onRefreshQuotas?.(true);
            onConfigSynced();
          }
        })
        .catch(() => {});
    }, 900);

    return () => window.clearInterval(timer);
  }, [open, loginFlow?.flowId, loginFlow?.status, loadProviders, loadModels, onConfigSynced, onNotify]);

  const handleClose = () => {
    if (loginFlow && (loginFlow.status === "running" || loginFlow.status === "waiting_input")) {
      void cancelProviderLoginFlow(loginFlow.flowId).catch(() => {});
      setLoginFlow(null);
    }
    if (dialogRef.current) {
      dialogRef.current.returnValue = "";
    }
    onClose();
  };

  const isOutsideDialog = (e: PointerEvent): boolean => {
    const dialog = dialogRef.current;
    if (!dialog || e.target !== dialog) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const selectTab = (tabId: SettingsTab) => {
    setActiveTab(tabId);
    setTabError("");
    if (tabId === "service" && !serviceStatus) {
      void loadService();
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIdx = (idx + 1) % TABS.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + TABS.length) % TABS.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = TABS.length - 1;
    } else {
      return;
    }
    e.preventDefault();
    const target = TABS[nextIdx]!;
    selectTab(target.id);
    tabRefs.current[nextIdx]?.focus();
  };

  // Resolved scoped models from draftEnabled
  const availableModels = modelCfg?.availableModels ?? [];
  const draftScopedModels = useMemo(
    () => (draftEnabled.length > 0 ? filterModelsByEnabledPatterns(availableModels, draftEnabled) : []),
    [availableModels, draftEnabled]
  );
  const scopedKeySet = useMemo(
    () => new Set(draftScopedModels.map((m) => modelKey(m).toLowerCase())),
    [draftScopedModels]
  );

  const modelProviders = useMemo(() => {
    const set = new Set<string>();
    for (const m of availableModels) set.add(m.provider);
    return Array.from(set);
  }, [availableModels]);

  const filteredCatalog = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const groups = new Map<string, SafeModelInfo[]>();
    for (const m of availableModels) {
      if (providerFilter !== "all" && m.provider !== providerFilter) continue;
      if (
        q &&
        !m.name.toLowerCase().includes(q) &&
        !m.id.toLowerCase().includes(q) &&
        !m.provider.toLowerCase().includes(q)
      ) {
        continue;
      }
      const arr = groups.get(m.provider) || [];
      arr.push(m);
      groups.set(m.provider, arr);
    }
    return Array.from(groups.entries());
  }, [availableModels, modelSearch, providerFilter]);

  const filteringCatalog = modelSearch.trim() !== "" || providerFilter !== "all";

  const filterModelProvider = (provider: string) => {
    if (providerFilter === provider) return;
    setProviderFilter(provider);
    setCollapsedFilteredGroups(new Set());
  };

  const toggleModelGroup = (provider: string) => {
    const update = filteringCatalog ? setCollapsedFilteredGroups : setExpandedModelGroups;
    update((current) => {
      const next = new Set(current);
      if (next.has(provider)) next.delete(provider);
      else next.add(provider);
      return next;
    });
  };

  const isModelsDirty = useMemo(() => {
    if (!modelCfg) return false;
    const prevEnabled = modelCfg.settings.enabledModels || [];
    if (prevEnabled.length !== draftEnabled.length) return true;
    for (let i = 0; i < prevEnabled.length; i++) {
      if (prevEnabled[i] !== draftEnabled[i]) return true;
    }
    if ((modelCfg.settings.defaultProvider || "") !== draftDefaultProvider) return true;
    if ((modelCfg.settings.defaultModel || "") !== draftDefaultModel) return true;
    if ((modelCfg.settings.defaultThinkingLevel || "") !== draftDefaultThinking) return true;
    return false;
  }, [modelCfg, draftEnabled, draftDefaultProvider, draftDefaultModel, draftDefaultThinking]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (isModelsDirty && saveFeedback) {
      setSaveFeedback("");
    }
  }, [isModelsDirty, saveFeedback]);

  const toggleModelEnabled = (m: SafeModelInfo) => {
    const key = modelKey(m);
    const lowerKey = key.toLowerCase();
    if (scopedKeySet.has(lowerKey)) {
      // Remove any explicit pattern matching this key, or if glob expanded, materialize exact list minus this model
      const remaining = draftScopedModels
        .filter((item) => modelKey(item).toLowerCase() !== lowerKey)
        .map((item) => modelKey(item));
      setDraftEnabled(remaining);
    } else {
      setDraftEnabled((prev) => [...prev, key]);
    }
  };

  const moveEnabledPattern = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= draftEnabled.length) return;
    setDraftEnabled((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item!);
      return copy;
    });
  };

  const pinEnabledPatternToTop = (index: number) => {
    if (index <= 0 || index >= draftEnabled.length) return;
    setDraftEnabled((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.unshift(item!);
      return copy;
    });
  };

  const handleSaveModels = async () => {
    setModelsSaving(true);
    setTabError("");
    setSaveFeedback("");
    try {
      const updated = await saveModelConfig({
        enabledModels: draftEnabled,
        defaultProvider: draftDefaultProvider || null,
        defaultModel: draftDefaultModel || null,
        defaultThinkingLevel: draftDefaultThinking || null
      });
      setModelCfg(updated);
      setDraftEnabled(updated.settings.enabledModels || []);
      onConfigSynced(updated);
      setSaveFeedback(uiText("已保存并同步到 Pi settings.json"));
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        setSaveFeedback("");
        saveTimerRef.current = null;
      }, 4200);
      onNotify(uiText("已保存并同步到 Pi settings.json"), "info");
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("保存模型设置失败"));
    } finally {
      setModelsSaving(false);
    }
  };

  const handleSaveApiKey = async (providerId: string) => {
    if (!apiKeyValue.trim() || apiKeySaving) return;
    setApiKeySaving(true);
    setTabError("");
    try {
      const res = await saveProviderApiKey(providerId, apiKeyValue);
      setApiKeyTarget(null);
      setApiKeyValue("");
      onNotify(
        res.deferred > 0
          ? uiText("{0}（正在运行的会话将在完成后刷新模型）", serverText(res.message))
          : serverText(res.message),
        "info"
      );
      await Promise.all([loadProviders(true), loadModels()]);
      onRefreshQuotas?.(true);
      onConfigSynced();
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("保存 API Key 失败"));
    } finally {
      setApiKeySaving(false);
    }
  };

  const handleStartOAuth = async (providerId: string) => {
    setTabError("");
    setFlowInput("");
    try {
      const res = await startProviderLoginFlow(providerId);
      setLoginFlow(res.flow);
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("启动登录流程失败"));
    }
  };

  const handleLogout = async (providerId: string) => {
    setTabError("");
    try {
      const res = await logoutProvider(providerId);
      onNotify(serverText(res.message), "info");
      await Promise.all([loadProviders(true), loadModels()]);
      onRefreshQuotas?.(true);
      onConfigSynced();
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("登出失败"));
    }
  };

  const quotaByProvider = useMemo(() => {
    const map = new Map<string, ProviderQuotaEntry>();
    if (!quotas) return map;
    for (const item of [...quotas.live, ...quotas.localOnly]) {
      map.set(item.providerId, item);
    }
    return map;
  }, [quotas]);

  const handleRefreshCatalog = async () => {
    setCatalogRefreshing(true);
    setTabError("");
    try {
      const res = await refreshModelCatalog();
      onNotify(serverText(res.message), "info");
      await Promise.all([loadProviders(true), loadModels()]);
      onConfigSynced();
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("刷新模型目录失败"));
    } finally {
      setCatalogRefreshing(false);
    }
  };

  const filteredProviders = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    const list = providers.filter(
      (p) => !q || p.id.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)
    );
    return {
      ready: list.filter((p) => p.status === "ready"),
      unconfigured: list.filter((p) => p.status !== "ready")
    };
  }, [providers, providerSearch]);

  const applyCustomPreset = (preset: "ollama" | "openai-proxy" | "anthropic-proxy") => {
    setCustomEditingExisting(null);
    setCustomClearKey(false);
    setCustomKeyInput("");
    if (preset === "ollama") {
      setCustomId("ollama");
      setCustomName(uiText("Ollama 本地"));
      setCustomBaseUrl("http://127.0.0.1:11434/v1");
      setCustomApi("openai-completions");
      setCustomKeyInput("ollama");
      setCustomModels([{ id: "qwen2.5-coder:7b", name: "Qwen2.5 Coder 7B", reasoning: false, input: ["text"] }]);
    } else if (preset === "openai-proxy") {
      setCustomId("custom-openai");
      setCustomName(uiText("OpenAI 兼容端点"));
      setCustomBaseUrl("https://api.example.com/v1");
      setCustomApi("openai-completions");
      setCustomModels([{ id: "gpt-4o", name: "GPT-4o", reasoning: false, input: ["text", "image"] }]);
    } else {
      setCustomId("custom-anthropic");
      setCustomName(uiText("Anthropic 兼容端点"));
      setCustomBaseUrl("https://api.example.com");
      setCustomApi("anthropic-messages");
      setCustomModels([{ id: "claude-sonnet-4-20250514", name: "Claude Sonnet", reasoning: true, input: ["text", "image"] }]);
    }
  };

  const editExistingCustom = (cfg: SafeCustomProviderConfig) => {
    setCustomEditingExisting(cfg);
    setCustomId(cfg.providerId);
    setCustomName(cfg.name || "");
    setCustomBaseUrl(cfg.baseUrl);
    setCustomApi(cfg.api || "openai-completions");
    setCustomKeyInput("");
    setCustomClearKey(false);
    setCustomModels(
      cfg.models.length > 0
        ? cfg.models.map((m) => ({ ...m }))
        : [{ id: "", name: "", reasoning: false, input: ["text"] }]
    );
  };

  const handleSaveCustomProvider = async () => {
    if (!customId.trim() || !customBaseUrl.trim() || customSaving) {
      setTabError(uiText("请填写 Provider ID 与 Base URL"));
      return;
    }
    setCustomSaving(true);
    setTabError("");
    try {
      const validModels = customModels.filter((m) => m.id.trim().length > 0);
      const res = await upsertCustomProviderApi(customId.trim(), {
        name: customName.trim() || undefined,
        baseUrl: customBaseUrl.trim(),
        api: customApi,
        apiKey: customKeyInput.trim() || undefined,
        clearApiKey: customClearKey,
        models: validModels
      });
      setCustomProviders(res.customProviders);
      setCustomEditingExisting(null);
      setCustomId("");
      setCustomName("");
      setCustomBaseUrl("");
      setCustomKeyInput("");
      setCustomClearKey(false);
      setCustomModels([{ id: "", name: "", reasoning: false, input: ["text"] }]);
      onNotify(uiText("已保存自定义端点并写入 Pi models.json"), "info");
      await Promise.all([loadProviders(true), loadModels()]);
      onRefreshQuotas?.(true);
      onConfigSynced();
    } catch (err) {
      setTabError(err instanceof Error ? err.message : uiText("保存自定义端点失败"));
    } finally {
      setCustomSaving(false);
    }
  };

  const busyCount = serviceStatus?.busySessions.length ?? 0;
  const activeMonoPreset =
    MONO_FONT_PRESETS.find((p) => p.id === appearance.monoFont) ?? MONO_FONT_PRESETS[0]!;

  return (
    <dialog
      ref={dialogRef}
      class="modal-dialog settings-modal"
      aria-labelledby="settings-modal-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onPointerDown={(e) => {
        pressedOutsideRef.current = isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isOutsideDialog(e)) {
          dialogRef.current?.close();
        }
        pressedOutsideRef.current = false;
      }}
      onClose={handleClose}
    >
      <div class="settings-shell">
        <aside class="settings-nav-rail">
          <div class="settings-rail-head">
            <h1 id="settings-modal-title" class="settings-modal-title">{uiText("设置中心")}</h1>
          </div>
          <div
            class="settings-tablist"
            role="tablist"
            aria-orientation="vertical"
            aria-label={uiText("设置分类")}
          >
            {TABS.map((tab, idx) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${tab.id}`}
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  class={`settings-tab-btn ${isSelected ? "is-selected" : ""}`}
                  onClick={() => selectTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                >
                  {tab.id === "appearance" ? (
                    <PaletteIcon size={14} />
                  ) : tab.id === "models" ? (
                    <SparklesIcon size={14} />
                  ) : tab.id === "agents" ? (
                    <TerminalIcon size={14} />
                  ) : tab.id === "web-tools" ? (
                    <SearchIcon size={14} />
                  ) : tab.id === "images" ? (
                    <ImageIcon size={14} />
                  ) : tab.id === "providers" ? (
                    <KeyIcon size={14} />
                  ) : tab.id === "custom" ? (
                    <GlobeIcon size={14} />
                  ) : (
                    <ServerIcon size={14} />
                  )}
                  <span>{uiText(tab.label)}</span>
                </button>
              );
            })}
          </div>
        </aside>

        <div class="settings-content-col">
          <div class="settings-content-head">
            <div>
              <h2 class="settings-panel-heading">
                {uiText(TABS.find((t) => t.id === activeTab)?.label ?? "")}
              </h2>
              <p class="settings-panel-sub">
                {activeTab === "appearance"
                  ? uiText("选择工作台配色、明暗模式、界面与代码字体，以及阅读字号。")
                  : activeTab === "models"
                    ? uiText("与本机 Pi ~/.pi/agent/settings.json 双向同步常用模型清单（enabledModels）与默认启动模型。")
                  : activeTab === "agents"
                    ? uiText("安装 Pi 扩展，使用厂商的官方登录，并在 Pi 模型菜单中使用账号可用的模型。")
                    : activeTab === "web-tools"
                      ? uiText("为 Pi 原生模型、Qoder 和 Antigravity 启用搜索、网页抓取和浏览器操作。")
                    : activeTab === "images"
                      ? uiText("检测已登录的生图模型，为对话和 /generate-image 选择默认模型。")
                    : activeTab === "providers"
                      ? uiText("复用官方 pi auth CLI 检查就绪状态、配置 API Key、完成 OAuth 账号登录或登出，绝不向浏览器回传密钥。")
                      : activeTab === "custom"
                        ? uiText("可视化管理 ~/.pi/agent/models.json 中的 Ollama、本地路由与自定义兼容端点。")
                        : uiText("查看当前本机 Pi Studio 守护进程、活跃会话状态与安全停止控制。")}
              </p>
            </div>
            <button
              type="button"
              class="btn-ghost btn-icon-xs"
              onClick={() => dialogRef.current?.close()}
              aria-label={uiText("关闭设置中心")}
            >
              <CloseIcon />
            </button>
          </div>

          {tabError ? <div class="turn-error-box settings-error">{tabError}</div> : null}

          <div
            class="settings-tabpanel"
            role="tabpanel"
            aria-labelledby={`settings-tab-${activeTab}`}
            tabIndex={0}
          >
            {activeTab === "appearance" ? (
              <div class="settings-stack">
                <div class="settings-card"><LanguageSelect /></div>
                <div class="appearance-live-preview">
                  <div class="appearance-preview-head">
                    <span class="settings-card-title">{uiText("实时排版与配色预览")}</span>
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      onClick={onResetAppearance}
                    >{uiText("恢复默认外观")}</button>
                  </div>
                  <p class="appearance-preview-prose">{uiText("Pi 会在安静的工作台中为你完成代码修改与验证；需要回顾详情时再展开每轮过程面板。")}</p>
                  <pre class="appearance-preview-code">
                    <span class="tok-keyword">const</span> mode:{" "}
                    <span class="tok-type">UiPreset</span> ={" "}
                    <span class="tok-string">"{appearance.uiFont}"</span>;{" "}
                    <span class="tok-comment">// port 4721</span>{" "}
                    <span class="tok-number">200</span>
                  </pre>
                </div>

                <div class="settings-card">
                  <div class="settings-card-head">
                    <span class="settings-card-title">{uiText("色彩主题")}</span>
                  </div>
                  <div class="palette-grid" role="radiogroup" aria-label={uiText("色彩主题")} data-mode={resolveColorScheme(appearance.theme, osDark)}>
                    {PALETTES.map((preset) => (
                      <label class="palette-choice" data-swatch={preset.id} key={preset.id}>
                        <input type="radio" name="studio-palette" checked={appearance.palette === preset.id}
                          onChange={() => onChangeAppearance({ palette: preset.id })} />
                        <span class="palette-sample" aria-hidden="true">
                          <span class="sample-rail" /><span class="sample-lines"><i /><i /><i /></span>
                        </span>
                        <span class="palette-caption">{uiText(preset.label)}{appearance.palette === preset.id && <CheckIcon size={14} />}</span>
                      </label>
                    ))}
                  </div>
                  <fieldset class="appearance-mode">
                    <legend>{uiText("明暗模式")}</legend>
                    <div class="mode-options">
                      {([
                        ["system", uiText("跟随系统")], ["light", uiText("浅色")], ["dark", uiText("深色")]
                      ] as const).map(([id, label]) => (
                        <label class="mode-option" key={id}>
                          <input type="radio" name="studio-mode" checked={appearance.theme === id}
                            onChange={() => onChangeAppearance({ theme: id })} />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </div>

                <section class="settings-section">
                  <div class="settings-card-head">
                    <span class="settings-card-title">{uiText("界面与正文字体")}</span>
                  </div>
                  <div class="appearance-font-grid" role="radiogroup" aria-label={uiText("界面与正文字体")}>
                    {UI_FONT_PRESETS.map((preset) => {
                      const isSelected = appearance.uiFont === preset.id;
                      const previewFamily =
                        preset.id === "monospace-ui" ? activeMonoPreset.cssStack : preset.cssStack;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          class={`font-choice-card ${isSelected ? "is-selected" : ""}`}
                          onClick={() => onChangeAppearance({ uiFont: preset.id })}
                        >
                          <div class="font-choice-head">
                            <span class="font-choice-label">{uiText(preset.label)}</span>
                            {isSelected ? <CheckIcon size={13} /> : null}
                          </div>
                          <span class="font-choice-sub">{uiText(preset.subtitle)}</span>
                          <span class="font-choice-sample" style={{ fontFamily: previewFamily }}>
                            {uiText(preset.sample)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section class="settings-section">
                  <div class="settings-card-head">
                    <span class="settings-card-title">{uiText("代码与终端等宽字体")}</span>
                  </div>
                  <div class="appearance-font-grid" role="radiogroup" aria-label={uiText("代码与终端等宽字体")}>
                    {MONO_FONT_PRESETS.map((preset) => {
                      const isSelected = appearance.monoFont === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          class={`font-choice-card ${isSelected ? "is-selected" : ""}`}
                          onClick={() => onChangeAppearance({ monoFont: preset.id })}
                        >
                          <div class="font-choice-head">
                            <span class="font-choice-label">{uiText(preset.label)}</span>
                            {isSelected ? <CheckIcon size={13} /> : null}
                          </div>
                          <span class="font-choice-sub">{uiText(preset.subtitle)}</span>
                          <span
                            class="font-choice-sample is-mono"
                            style={{ fontFamily: preset.cssStack }}
                          >
                            {uiText(preset.sample)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <div class="settings-card">
                  <div class="settings-card-head">
                    <span class="settings-card-title">{uiText("阅读字号与排版密度")}</span>
                  </div>
                  <div class="font-size-segmented" role="radiogroup" aria-label={uiText("阅读字号与排版密度")}>
                    {FONT_SIZE_PRESETS.map((preset) => {
                      const isSelected = appearance.fontSize === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          class={`font-size-btn ${isSelected ? "is-selected" : ""}`}
                          onClick={() => onChangeAppearance({ fontSize: preset.id })}
                        >
                          <span class="font-size-btn-title">{uiText(preset.label)}</span>
                          <span class="font-size-btn-sub">{uiText(preset.subtitle)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}

            {activeTab === "models" ? (
              <div class="settings-stack">
                <div class="settings-toolbar-row">
                  <div class="modal-field-box" style={{ flex: 1 }}>
                    <SearchIcon class="picker-search-icon" />
                    <input
                      type="text"
                      class="clean-input modal-text-input"
                      placeholder={uiText("搜索模型名称、ID 或供应商…")}
                      value={modelSearch}
                      onInput={(e) => {
                        setModelSearch(e.currentTarget.value);
                        setCollapsedFilteredGroups(new Set());
                      }}
                    />
                  </div>
                  <div class="settings-thinking">
                    <label for="settings-thinking">{uiText("默认思考强度")}</label>
                    <Select id="settings-thinking" label={uiText("默认思考强度")}
                      options={THINKING_OPTIONS.map(option => ({ ...option, label: uiText(option.label) }))}
                      value={draftDefaultThinking} onChange={setDraftDefaultThinking} />
                  </div>
                </div>

                {modelProviders.length > 1 ? (
                  <div class="dir-quick-roots">
                    <button
                      type="button"
                      class={`dir-quick-chip ${providerFilter === "all" ? "active" : ""}`}
                      onClick={() => filterModelProvider("all")}
                    >{uiText("全部 (")}{availableModels.length})
                    </button>
                    {modelProviders.map((prov) => (
                      <button
                        key={prov}
                        type="button"
                        class={`dir-quick-chip ${providerFilter === prov ? "active" : ""}`}
                        onClick={() => filterModelProvider(prov)}
                      >
                        {prov}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div class="settings-card">
                  <div class="settings-card-head">
                    <span class="settings-card-title">{uiText("常用模型筛选（enabledModels）")}{draftEnabled.length > 0
                        ? uiText(" · 已匹配 {0} / {1}", draftScopedModels.length, availableModels.length)
                        : uiText(" · 未限制（下拉框展示全部模型）")}
                    </span>
                    {draftEnabled.length > 0 ? (
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        onClick={() => setDraftEnabled([])}
                      >{uiText("清空限制（显示全部）")}</button>
                    ) : null}
                  </div>

                  {draftEnabled.length === 0 ? (
                    <div class="wb-empty-note">{uiText("当前未配置 ")}<code>enabledModels</code>{uiText("，底部模型选择器会展示全部 ")}{availableModels.length}{uiText(" 个模型。在下方勾选常用模型并保存即可与 Pi CLI 的 ")}<code>/scoped-models</code>{uiText(" 保持同步。")}</div>
                  ) : (
                    <div class="enabled-order-list">
                      {draftEnabled.map((pattern, idx) => {
                        const isPatternDefault =
                          draftDefaultProvider &&
                          draftDefaultModel &&
                          pattern.toLowerCase() === `${draftDefaultProvider}/${draftDefaultModel}`.toLowerCase();
                        return (
                          <div key={`${pattern}-${idx}`} class="enabled-order-chip">
                            <span class="enabled-order-idx">{idx + 1}</span>
                            <span class="enabled-order-label" data-tooltip={pattern}>{pattern}</span>
                            {isPatternDefault ? <span class="primary-badge">{uiText("默认")}</span> : null}
                            <button
                              type="button"
                              class="tree-action-btn"
                              disabled={idx === 0}
                              onClick={() => pinEnabledPatternToTop(idx)}
                              data-tooltip={uiText("置顶到第一位")}
                              aria-label={uiText("将 {0} 置顶到第一位", pattern)}
                            >
                              <ArrowUpToLineIcon size={12} />
                            </button>
                            <button
                              type="button"
                              class="tree-action-btn"
                              disabled={idx === 0}
                              onClick={() => moveEnabledPattern(idx, -1)}
                              data-tooltip={uiText("上移")}
                              aria-label={uiText("上移")}
                            >
                              <ArrowUpIcon size={12} />
                            </button>
                            <button
                              type="button"
                              class="tree-action-btn"
                              disabled={idx === draftEnabled.length - 1}
                              onClick={() => moveEnabledPattern(idx, 1)}
                              aria-label={uiText("下移")}
                            >
                              <ArrowDownIcon size={12} />
                            </button>
                            <button
                              type="button"
                              class="tree-action-btn"
                              onClick={() =>
                                setDraftEnabled((prev) => prev.filter((_, i) => i !== idx))
                              }
                              aria-label={uiText("移除 {0}", pattern)}
                            >
                              <CloseIcon size={11} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {modelsLoading && availableModels.length === 0 ? (
                  <div class="wb-empty-note">{uiText("正在读取可用模型目录…")}</div>
                ) : filteredCatalog.length === 0 ? (
                  <div class="wb-empty-note">{uiText("没有找到匹配的模型；如需配置新供应商请前往「Provider 认证」。")}</div>
                ) : (
                  <div class="settings-catalog">
                    {filteredCatalog.map(([prov, items]) => {
                      const expanded = filteringCatalog ? !collapsedFilteredGroups.has(prov) : expandedModelGroups.has(prov);
                      const groupId = `settings-models-${encodeURIComponent(prov)}`;
                      return (
                        <div key={prov} class="settings-group-block">
                          <h3 class="settings-model-group-title">
                            <button
                              type="button"
                              class="settings-model-group-toggle"
                              aria-expanded={expanded}
                              aria-controls={groupId}
                              onClick={() => toggleModelGroup(prov)}
                            >
                              <span class="settings-model-group-name">{prov}</span>
                              <span class="settings-model-group-count mono">{uiText("{0} 个模型", items.length)}</span>
                              {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                            </button>
                          </h3>
                          <div id={groupId} class="settings-model-grid" hidden={!expanded}>
                            {expanded && items.map((m) => {
                              const checked = scopedKeySet.has(modelKey(m).toLowerCase());
                              const isDefault =
                                draftDefaultProvider === m.provider && draftDefaultModel === m.id;
                              return (
                                <div
                                  key={modelKey(m)}
                                  class={`settings-model-row ${checked ? "is-checked" : ""}`}
                                >
                                  <label class="settings-model-checklabel">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleModelEnabled(m)}
                                    />
                                    <div class="settings-model-info">
                                      <div class="settings-model-name">
                                        <span>{m.name}</span>
                                        <span class="settings-model-id">{m.id}</span>
                                      </div>
                                      <div class="picker-option-meta">
                                        {m.reasoning ? <span class="mini-tag">{uiText("思考")}</span> : null}
                                        {m.input.includes("image") ? <span class="mini-tag">{uiText("图像")}</span> : null}
                                        {m.contextWindow ? <span>{formatContext(m.contextWindow)}</span> : null}
                                      </div>
                                    </div>
                                  </label>
                                  <button
                                    type="button"
                                    class={`btn-ghost-sm ${isDefault ? "is-default-star" : ""}`}
                                    onClick={() => {
                                      if (isDefault) {
                                        setDraftDefaultProvider("");
                                        setDraftDefaultModel("");
                                      } else {
                                        setDraftDefaultProvider(m.provider);
                                        setDraftDefaultModel(m.id);
                                      }
                                    }}
                                    data-tooltip={isDefault ? uiText("取消启动默认模型") : uiText("设为新建会话默认模型")}
                                  >
                                    <StarIcon size={12} filled={isDefault} />
                                    <span>{isDefault ? uiText("默认") : uiText("设为默认")}</span>
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div class="settings-sticky-footer">
                  <div class="settings-footer-status">
                    {saveFeedback ? (
                      <span class="settings-inline-saved" role="status">
                        <CheckIcon size={12} />
                        <span>{saveFeedback}</span>
                      </span>
                    ) : (
                      <span class="wb-empty-note">
                        {draftDefaultProvider && draftDefaultModel
                          ? uiText("新会话默认：{0}/{1}", draftDefaultProvider, draftDefaultModel)
                          : uiText("未固定默认模型（由 Pi 自动选择）")}
                      </span>
                    )}
                  </div>
                  <div class="modal-footer-right">
                    <button
                      type="button"
                      class="btn-secondary"
                      disabled={modelsLoading}
                      onClick={() => void loadModels()}
                    >{uiText("重新读取")}</button>
                    <button
                      type="button"
                      class="btn-primary"
                      disabled={modelsSaving || (!isModelsDirty && Boolean(modelCfg))}
                      onClick={() => void handleSaveModels()}
                    >
                      {modelsSaving ? uiText("保存中…") : uiText("保存并同步到 Pi")}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {open && activeTab === "agents" ? (
              <ThirdPartyAgents
                onOpenModels={() => {
                  selectTab("models");
                  tabRefs.current[TABS.findIndex((item) => item.id === "models")]?.focus({ preventScroll: true });
                }}
                onModelsReady={() => {
                  void fetchModelConfig().then((payload) => {
                    setModelCfg(payload);
                    onConfigSynced(payload);
                  }).catch(() => {});
                  onRefreshQuotas?.();
                }}
              />
            ) : null}

            {open && activeTab === "web-tools" ? <WebToolsSettings /> : null}
            {open && activeTab === "images" ? <ImageGenerationSettings onOpenProviders={() => selectTab("providers")} /> : null}

            {activeTab === "providers" ? (
              <div class="settings-stack">
                <div class="settings-toolbar-row">
                  <div class="modal-field-box" style={{ flex: 1 }}>
                    <SearchIcon class="picker-search-icon" />
                    <input
                      type="text"
                      class="clean-input modal-text-input"
                      placeholder={uiText("搜索 Provider ID 或名称（如 openai / anthropic / deepseek / radius）…")}
                      value={providerSearch}
                      onInput={(e) => setProviderSearch((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={providersLoading}
                    onClick={() => {
                      void loadProviders(true);
                      onRefreshQuotas?.(true);
                    }}
                  >
                    <RefreshIcon size={13} />
                    <span>{providersLoading ? uiText("检测中…") : uiText("刷新状态")}</span>
                  </button>
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={catalogRefreshing}
                    onClick={() => void handleRefreshCatalog()}
                    data-tooltip={uiText("运行 pi update --models 刷新模型目录")}
                  >
                    <span>{catalogRefreshing ? uiText("更新中…") : uiText("刷新模型目录")}</span>
                  </button>
                </div>

                {loginFlow ? (
                  <div class="oauth-flow-box">
                    <div class="oauth-flow-head">
                      <strong>{uiText("账号登录 · ")}{loginFlow.provider}（
                        {loginFlow.status === "completed"
                          ? uiText("已完成")
                          : loginFlow.status === "failed"
                            ? uiText("失败")
                            : loginFlow.status === "waiting_input"
                              ? uiText("等待操作")
                              : uiText("进行中")}
                        ）
                      </strong>
                      {loginFlow.status === "running" || loginFlow.status === "waiting_input" ? (
                        <button
                          type="button"
                          class="btn-ghost-sm danger"
                          onClick={async () => {
                            await cancelProviderLoginFlow(loginFlow.flowId).catch(() => {});
                            setLoginFlow(null);
                          }}
                        >{uiText("取消登录")}</button>
                      ) : (
                        <button
                          type="button"
                          class="btn-ghost-sm"
                          onClick={() => setLoginFlow(null)}
                        >{uiText("关闭")}</button>
                      )}
                    </div>

                    {loginFlow.authUrl ? (
                      <div class="oauth-url-row">
                        <a
                          href={loginFlow.authUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="btn-primary"
                          style={{ textDecoration: "none" }}
                        >{uiText("在浏览器打开授权页面")}</a>
                        {loginFlow.deviceCode ? (
                          <button
                            type="button"
                            class="btn-secondary"
                            onClick={() => {
                              void navigator.clipboard?.writeText(loginFlow.deviceCode || "");
                              setCopiedCode(true);
                              setTimeout(() => setCopiedCode(false), 1500);
                            }}
                          >
                            <CopyIcon size={12} />
                            <span>{uiText("验证码 ")}{loginFlow.deviceCode} {copiedCode ? "✓" : ""}</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    {loginFlow.promptMessage &&
                    (loginFlow.status === "waiting_input" || loginFlow.status === "running") ? (
                      <form
                        class="oauth-input-form"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (flowSubmitting) return;
                          setFlowSubmitting(true);
                          try {
                            const res = await submitProviderLoginInput(loginFlow.flowId, flowInput);
                            setLoginFlow(res.flow);
                            setFlowInput("");
                          } catch (err) {
                            setTabError(err instanceof Error ? err.message : uiText("提交失败"));
                          } finally {
                            setFlowSubmitting(false);
                          }
                        }}
                      >
                        <div class="field-label">{loginFlow.promptMessage}</div>
                        <div class="modal-input-row">
                          <div class="modal-field-box">
                            <input
                              type={loginFlow.maskInput ? "password" : "text"}
                              class="clean-input modal-text-input mono"
                              placeholder={uiText("粘贴回调 URL、授权码或直接按回车确认…")}
                              value={flowInput}
                              onInput={(e) => setFlowInput((e.target as HTMLInputElement).value)}
                            />
                          </div>
                          <button type="submit" class="btn-primary" disabled={flowSubmitting}>
                            {flowSubmitting ? uiText("提交中…") : uiText("提交")}
                          </button>
                        </div>
                      </form>
                    ) : null}

                    {loginFlow.logLines.length > 0 ? (
                      <pre class="oauth-log-pre">{loginFlow.logLines.join("\n")}</pre>
                    ) : null}

                    {loginFlow.error ? (
                      <div class="turn-error-box">{loginFlow.error}</div>
                    ) : null}
                  </div>
                ) : null}

                {filteredProviders.ready.length > 0 ? (
                  <div class="settings-group-block">
                    <div class="settings-group-head">
                      <span>{uiText("已就绪 (")}{filteredProviders.ready.length})</span>
                    </div>
                    <div class="provider-card-list">
                      {filteredProviders.ready.map((p) => (
                        <div key={p.id} class="provider-card is-ready">
                          <div class="provider-card-main">
                            <div class="provider-title-row">
                              <span class="provider-name">{p.label}</span>
                              <span class="settings-model-id">{p.id}</span>
                              <span class="primary-badge">{authMethodBadge(p)}</span>
                            </div>
                            <div class="wb-empty-note">{uiText("可用模型：")}{p.modelCount}{uiText(" 个")}{p.baseUrl ? ` · ${p.baseUrl}` : ""}
                            </div>
                            <InlineProviderQuota
                              entry={
                                quotaByProvider.get(p.id) ??
                                (p.id === "openai" ? quotaByProvider.get("openai-codex") : undefined)
                              }
                            />
                          </div>
                          <div class="provider-card-actions">
                            <button
                              type="button"
                              class="btn-secondary"
                              onClick={() => {
                                setApiKeyTarget(apiKeyTarget === p.id ? null : p.id);
                                setApiKeyValue("");
                              }}
                            >{uiText("更新 Key")}</button>
                            {p.authType !== "models_json" && p.authType !== "environment" ? (
                              <button
                                type="button"
                                class="btn-ghost-sm danger"
                                onClick={() => void handleLogout(p.id)}
                              >{uiText("登出")}</button>
                            ) : null}
                          </div>

                          {apiKeyTarget === p.id ? (
                            <div class="provider-inline-key">
                              <div class="modal-field-box">
                                <input
                                  type="password"
                                  class="clean-input modal-text-input mono"
                                  placeholder={uiText("输入新 API Key（或 !command）；保存后不会明文回显")}
                                  value={apiKeyValue}
                                  onInput={(e) => setApiKeyValue((e.target as HTMLInputElement).value)}
                                />
                              </div>
                              <button
                                type="button"
                                class="btn-primary"
                                disabled={apiKeySaving || !apiKeyValue.trim()}
                                onClick={() => void handleSaveApiKey(p.id)}
                              >
                                {apiKeySaving ? uiText("保存中…") : uiText("保存")}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div class="settings-group-block">
                  <div class="settings-group-head">
                    <span>{uiText("未配置 / 待认证 (")}{filteredProviders.unconfigured.length})</span>
                  </div>
                  <div class="provider-card-list">
                    {filteredProviders.unconfigured.map((p) => (
                      <div key={p.id} class="provider-card">
                        <div class="provider-card-main">
                          <div class="provider-title-row">
                            <span class="provider-name">{p.label}</span>
                            <span class="settings-model-id">{p.id}</span>
                            <span class={p.status === "invalid" ? "warn-mini-badge" : "mini-tag"}>
                              {authMethodBadge(p)}
                            </span>
                          </div>
                          {p.reason ? (
                            <div class="wb-empty-note">{p.reason}</div>
                          ) : null}
                        </div>
                        <div class="provider-card-actions">
                          {p.supportsOAuth ? (
                            <button
                              type="button"
                              class="btn-secondary"
                              onClick={() => void handleStartOAuth(p.id)}
                            >{uiText("账号登录")}</button>
                          ) : null}
                          <button
                            type="button"
                            class="btn-secondary"
                            onClick={() => {
                              setApiKeyTarget(apiKeyTarget === p.id ? null : p.id);
                              setApiKeyValue("");
                            }}
                          >
                            API Key
                          </button>
                        </div>

                        {apiKeyTarget === p.id ? (
                          <div class="provider-inline-key">
                            <div class="modal-field-box">
                              <input
                                type="password"
                                class="clean-input modal-text-input mono"
                                placeholder={uiText("粘贴 API Key（将通过官方 pi auth 写入 auth.json）")}
                                value={apiKeyValue}
                                onInput={(e) => setApiKeyValue((e.target as HTMLInputElement).value)}
                              />
                            </div>
                            <button
                              type="button"
                              class="btn-primary"
                              disabled={apiKeySaving || !apiKeyValue.trim()}
                              onClick={() => void handleSaveApiKey(p.id)}
                            >
                              {apiKeySaving ? uiText("保存中…") : uiText("保存 Key")}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}

            {activeTab === "custom" ? (
              <div class="settings-stack">
                <div class="dir-quick-roots">
                  <span class="field-label" style={{ alignSelf: "center" }}>{uiText("快速模板：")}</span>
                  <button type="button" class="dir-quick-chip" onClick={() => applyCustomPreset("ollama")}>{uiText("+ Ollama 本地")}</button>
                  <button type="button" class="dir-quick-chip" onClick={() => applyCustomPreset("openai-proxy")}>{uiText("+ OpenAI 兼容代理")}</button>
                  <button type="button" class="dir-quick-chip" onClick={() => applyCustomPreset("anthropic-proxy")}>{uiText("+ Anthropic 兼容代理")}</button>
                </div>

                {customProviders.length > 0 ? (
                  <section class="settings-section">
                    <div class="settings-card-head">
                      <span class="settings-card-title">{uiText("已配置的自定义端点 (")}{customProviders.length})</span>
                    </div>
                    <div class="provider-card-list">
                      {customProviders.map((cfg) => (
                        <div key={cfg.providerId} class="provider-card">
                          <div class="provider-card-main">
                            <div class="provider-title-row">
                              <span class="provider-name">{cfg.name || cfg.providerId}</span>
                              <span class="settings-model-id">{cfg.providerId}</span>
                              {cfg.api ? <span class="mini-tag">{cfg.api}</span> : null}
                            </div>
                            <div class="wb-empty-note mono-ellipsis">
                              {cfg.baseUrl} · {cfg.models.length}{uiText(" 个模型")}{cfg.hasApiKey ? ` · Key：${cfg.apiKeyHint}` : ""}
                            </div>
                          </div>
                          <div class="provider-card-actions">
                            <button
                              type="button"
                              class="btn-ghost-sm"
                              onClick={() => editExistingCustom(cfg)}
                            >{uiText("编辑")}</button>
                            <button
                              type="button"
                              class="btn-ghost-sm danger"
                              onClick={async () => {
                                const res = await deleteCustomProviderApi(cfg.providerId);
                                setCustomProviders(res.customProviders);
                                onNotify(uiText("已删除自定义端点 {0}", cfg.providerId), "info");
                                await Promise.all([loadProviders(true), loadModels()]);
                                onRefreshQuotas?.(true);
                                onConfigSynced();
                              }}
                              aria-label={uiText("删除 {0}", cfg.providerId)}
                            >
                              <TrashIcon size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                <div class="settings-card">
                  <div class="settings-card-head">
                    <span class="settings-card-title">
                      {customEditingExisting
                        ? uiText("编辑端点 · {0}", customEditingExisting.providerId)
                        : uiText("新增 / 更新自定义端点（models.json）")}
                    </span>
                  </div>

                  <div class="custom-form-grid">
                    <div>
                      <label class="field-label">Provider ID *</label>
                      <div class="modal-field-box">
                        <input
                          type="text"
                          class="clean-input modal-text-input mono"
                          placeholder={uiText("如 ollama / my-vllm")}
                          disabled={Boolean(customEditingExisting)}
                          value={customId}
                          onInput={(e) => setCustomId((e.target as HTMLInputElement).value)}
                        />
                      </div>
                    </div>
                    <div>
                      <label class="field-label">{uiText("显示名称")}</label>
                      <div class="modal-field-box">
                        <input
                          type="text"
                          class="clean-input modal-text-input"
                          placeholder={uiText("如 Ollama 本地")}
                          value={customName}
                          onInput={(e) => setCustomName((e.target as HTMLInputElement).value)}
                        />
                      </div>
                    </div>
                    <div class="custom-span-2">
                      <label class="field-label">Base URL *</label>
                      <div class="modal-field-box">
                        <input
                          type="text"
                          class="clean-input modal-text-input mono"
                          placeholder="http://127.0.0.1:11434/v1"
                          value={customBaseUrl}
                          onInput={(e) => setCustomBaseUrl((e.target as HTMLInputElement).value)}
                        />
                      </div>
                    </div>
                    <div>
                      <label for="settings-protocol" class="field-label">{uiText("API 协议")}</label>
                      <Select id="settings-protocol" label={uiText("API 协议")}
                        options={(customApi && !API_PROTOCOLS.includes(customApi)
                          ? [customApi, ...API_PROTOCOLS] : API_PROTOCOLS).map(api => ({ value: api, label: api }))}
                        value={customApi} onChange={setCustomApi} />
                    </div>
                    <div>
                      <label class="field-label">
                        API Key {customEditingExisting?.hasApiKey ? `(${customEditingExisting.apiKeyHint})` : ""}
                      </label>
                      <div class="modal-field-box">
                        <input
                          type="password"
                          class="clean-input modal-text-input mono"
                          placeholder={
                            customEditingExisting?.hasApiKey
                              ? uiText("留空保持现有 Key；支持 $ENV_VAR 或 !command")
                              : uiText("可选；支持字面量、$ENV_VAR 或 !command")
                          }
                          value={customKeyInput}
                          onInput={(e) => {
                            setCustomKeyInput((e.target as HTMLInputElement).value);
                            setCustomClearKey(false);
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  <div class="custom-models-section">
                    <div class="settings-card-head">
                      <span class="field-label">{uiText("端点模型列表")}</span>
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        onClick={() =>
                          setCustomModels((prev) => [
                            ...prev,
                            { id: "", name: "", reasoning: false, input: ["text"] }
                          ])
                        }
                      >
                        <PlusIcon size={12} />{uiText(" 添加模型行")}</button>
                    </div>
                    {customModels.map((cm, idx) => (
                      <div key={idx} class="custom-model-edit-row">
                        <div class="modal-field-box" style={{ flex: 1 }}>
                          <input
                            type="text"
                            class="clean-input modal-text-input mono"
                            placeholder={uiText("模型 ID（必填，如 qwen2.5-coder:7b）")}
                            value={cm.id}
                            onInput={(e) =>
                              setCustomModels((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, id: (e.target as HTMLInputElement).value } : x
                                )
                              )
                            }
                          />
                        </div>
                        <div class="modal-field-box" style={{ flex: 1 }}>
                          <input
                            type="text"
                            class="clean-input modal-text-input"
                            placeholder={uiText("显示名称（可选）")}
                            value={cm.name || ""}
                            onInput={(e) =>
                              setCustomModels((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, name: (e.target as HTMLInputElement).value } : x
                                )
                              )
                            }
                          />
                        </div>
                        <label class="custom-flag-check">
                          <input
                            type="checkbox"
                            checked={Boolean(cm.reasoning)}
                            onChange={(e) =>
                              setCustomModels((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? { ...x, reasoning: (e.target as HTMLInputElement).checked }
                                    : x
                                )
                              )
                            }
                          />
                          <span>{uiText("思考")}</span>
                        </label>
                        <button
                          type="button"
                          class="btn-ghost-sm danger"
                          disabled={customModels.length <= 1}
                          onClick={() =>
                            setCustomModels((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={uiText("移除该模型行")}
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div class="modal-footer-right" style={{ justifyContent: "flex-end" }}>
                    {customEditingExisting ? (
                      <button
                        type="button"
                        class="btn-secondary"
                        onClick={() => {
                          setCustomEditingExisting(null);
                          setCustomId("");
                          setCustomName("");
                          setCustomBaseUrl("");
                          setCustomKeyInput("");
                          setCustomModels([{ id: "", name: "", reasoning: false, input: ["text"] }]);
                        }}
                      >{uiText("取消编辑")}</button>
                    ) : null}
                    <button
                      type="button"
                      class="btn-primary"
                      disabled={customSaving}
                      onClick={() => void handleSaveCustomProvider()}
                    >
                      <CheckIcon size={13} />
                      <span>{customSaving ? uiText("保存中…") : uiText("保存端点配置")}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {activeTab === "service" ? (
              <div class="settings-stack">
                {canShowTaskNotifications() ? (
                  <div class="settings-card agent-setup-card">
                    <label class="field-label">
                      <input type="checkbox" checked={taskAlerts} onChange={async (event) => {
                        const checkbox = event.currentTarget;
                        const requested = checkbox.checked;
                        try {
                          const enabled = await setTaskNotifications(requested);
                          setTaskAlerts(enabled);
                          setTaskAlertError(requested && !enabled);
                          checkbox.checked = enabled;
                        } catch {
                          setTaskAlertError(true);
                          checkbox.checked = taskAlerts;
                        }
                      }} /> {uiText("后台任务完成通知")}
                    </label>
                    <p class="wb-empty-note">{uiText("保留 Pi Studio 标签页。切到其他应用或标签页后，任务结束时会收到桌面通知。")}</p>
                    {taskAlertError ? <p class="agent-setup-status is-error" role="alert">{uiText("浏览器未授权通知。")}</p> : null}
                  </div>
                ) : null}
                <ul class="dialog-desc-list">
                  <li><strong>{uiText("关闭浏览器标签页")}</strong>{uiText("：不会停止任务，后台 Pi 进程会继续执行；重新打开页面即可接回现场。")}</li>
                  <li><strong>{uiText("停止生成")}</strong>{uiText("：仅中止当前会话正在进行的回复与排队。")}</li>
                  <li><strong>{uiText("停止本地服务")}</strong>{uiText("：结束本机后台守护进程及所有活跃 Pi 子进程。")}</li>
                </ul>

                {serviceLoading ? (
                  <div class="wb-empty-note">{uiText("正在读取本地服务状态…")}</div>
                ) : serviceStatus ? (
                  <div class="service-stats-box">
                    <div>{uiText("监听地址：")}<code>{serviceStatus.url}</code>（PID {serviceStatus.pid}）</div>
                    <div>Pi CLI：<code>{serviceStatus.piBin}</code>（v{serviceStatus.piVersion}）</div>
                    {serviceStatus.platform ? (
                      <div>
                        {uiText("运行环境：")}<code>{serviceStatus.platform.os} / {serviceStatus.platform.arch}</code>
                        {" · "}{uiText("交互终端：")}
                        <code>{serviceStatus.platform.pty.backend === "node-pty" ? "node-pty"
                          : serviceStatus.platform.pty.backend === "python3" ? uiText("python3（回退）")
                          : uiText("不可用")}</code>
                        {serviceStatus.platform.pty.reason ? (
                          <div class="wb-empty-note">{serverText(serviceStatus.platform.pty.reason)}</div>
                        ) : null}
                      </div>
                    ) : null}
                    <div>{uiText("已打开项目：")}{serviceStatus.projects.length}{uiText(" 个 · 活跃 Pi 会话：")}{serviceStatus.activeSessions.length}{uiText(" 个")}</div>
                    {serviceStatus.buildId ? (
                      <div>{uiText("运行构建指纹：")}<code>{serviceStatus.buildId}</code>
                      </div>
                    ) : null}

                    {serviceStatus.staleBuild ? (
                      <div class="top-notice warn" role="status" style={{ borderRadius: "8px", marginTop: "4px" }}>
                        <span class="top-notice-content">{uiText("检测到磁盘上的 Pi Studio 构建已更新（当前构建：")}<code>{serviceStatus.currentBuildId}</code>{uiText("），建议重启后台服务使新接口与功能生效。")}</span>
                      </div>
                    ) : null}

                    {busyCount > 0 ? (
                      <div class="turn-error-box">{uiText("警告：当前仍有 ")}{busyCount}{uiText(" 个运行中或等待确认的任务，停止或重启服务会中断它们：")}<ul style={{ margin: "6px 0 0", paddingLeft: "18px" }}>
                          {serviceStatus.busySessions.map((b) => (
                            <li key={b.sessionKey}>
                              [{b.status}] {b.sessionName || b.sessionId}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div class="modal-footer-right" style={{ justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    class="btn-secondary"
                    disabled={serviceLoading || serviceRestarting}
                    onClick={() => void loadService()}
                  >
                    <RefreshIcon size={13} />
                    <span>{uiText("刷新服务状态")}</span>
                  </button>
                  {onRestartService && serviceStatus?.canRestart !== false ? (
                    <button
                      type="button"
                      class="btn-primary"
                      disabled={serviceRestarting || serviceStopping || serviceLoading}
                      onClick={async () => {
                        if (serviceRestarting) return;
                        try {
                          await onRestartService(busyCount > 0);
                        } catch (err) {
                          setTabError(err instanceof Error ? err.message : uiText("重启服务失败"));
                        }
                      }}
                    >
                      <RefreshIcon size={13} />
                      <span>
                        {serviceRestarting
                          ? uiText("正在重启…")
                          : busyCount > 0
                            ? uiText("中断任务并重启服务")
                            : uiText("重启本地服务")}
                      </span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    class="btn-danger"
                    disabled={serviceStopping || serviceRestarting || serviceLoading}
                    onClick={async () => {
                      if (serviceStopping) return;
                      setServiceStopping(true);
                      try {
                        await stopService(true);
                        onServiceStopped();
                        dialogRef.current?.close();
                      } catch (err) {
                        setTabError(err instanceof Error ? err.message : uiText("停止服务失败"));
                      } finally {
                        setServiceStopping(false);
                      }
                    }}
                  >
                    {serviceStopping
                      ? uiText("正在停止…")
                      : busyCount > 0
                        ? uiText("仍要中断任务并停止服务")
                        : uiText("停止本地服务")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </dialog>
  );
}
