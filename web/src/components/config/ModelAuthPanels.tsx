import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { filterModelsByEnabledPatterns, modelKey } from "@shared/model-scope";
import type {
  CustomProviderModelInput,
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
  logoutProvider,
  pollProviderLoginFlow,
  refreshModelCatalog,
  saveModelConfig,
  saveProviderApiKey,
  startProviderLoginFlow,
  submitProviderLoginInput,
  upsertCustomProviderApi
} from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  StarIcon,
  TrashIcon
} from "../Icons";
import { InlineProviderQuota } from "../QuotaPopover";
import { Select } from "../Select";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import type { NotifyFn } from "./types";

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

interface ModelsPanelProps {
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onNotify: NotifyFn;
  onOpenProviders: () => void;
}

export function ModelsPanel({ onConfigSynced, onNotify, onOpenProviders }: ModelsPanelProps) {
  const [modelCfg, setModelCfg] = useState<ModelConfigPayload | null>(null);
  const [draftEnabled, setDraftEnabled] = useState<string[]>([]);
  const [draftDefaultProvider, setDraftDefaultProvider] = useState("");
  const [draftDefaultModel, setDraftDefaultModel] = useState("");
  const [draftDefaultThinking, setDraftDefaultThinking] = useState<ThinkingLevel | "">("");
  const [modelSearch, setModelSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState("all");
  const [expandedModelGroups, setExpandedModelGroups] = useState(() => new Set<string>());
  const [collapsedFilteredGroups, setCollapsedFilteredGroups] = useState(() => new Set<string>());
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsSaving, setModelsSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState("");
  const [errMsg, setErrMsg] = useState("");
  const saveTimerRef = useRef<number | null>(null);

  const loadModels = useCallback(async () => {
    setModelsLoading(true);
    setErrMsg("");
    try {
      const res = await fetchModelConfig();
      setModelCfg(res);
      setDraftEnabled(res.settings.enabledModels || []);
      setDraftDefaultProvider(res.settings.defaultProvider || "");
      setDraftDefaultModel(res.settings.defaultModel || "");
      setDraftDefaultThinking(res.settings.defaultThinkingLevel || "");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取模型配置失败"));
    } finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadModels();
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, [loadModels]);

  const availableModels = modelCfg?.availableModels ?? [];
  const draftScopedModels = useMemo(
    () => (draftEnabled.length > 0 ? filterModelsByEnabledPatterns(availableModels, draftEnabled) : []),
    [availableModels, draftEnabled]
  );
  const scopedKeySet = useMemo(
    () => new Set(draftScopedModels.map((m) => modelKey(m).toLowerCase())),
    [draftScopedModels]
  );
  const modelProviders = useMemo(() => Array.from(new Set(availableModels.map((m) => m.provider))), [availableModels]);

  const filteredCatalog = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const groups = new Map<string, SafeModelInfo[]>();
    for (const m of availableModels) {
      if (providerFilter !== "all" && m.provider !== providerFilter) continue;
      if (q && !m.name.toLowerCase().includes(q) && !m.id.toLowerCase().includes(q) && !m.provider.toLowerCase().includes(q)) {
        continue;
      }
      const arr = groups.get(m.provider) || [];
      arr.push(m);
      groups.set(m.provider, arr);
    }
    return Array.from(groups.entries());
  }, [availableModels, modelSearch, providerFilter]);

  const filteringCatalog = modelSearch.trim() !== "" || providerFilter !== "all";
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
    if (isModelsDirty && saveFeedback) setSaveFeedback("");
  }, [isModelsDirty, saveFeedback]);

  const toggleModelEnabled = (m: SafeModelInfo) => {
    const key = modelKey(m);
    const lowerKey = key.toLowerCase();
    if (scopedKeySet.has(lowerKey)) {
      setDraftEnabled(draftScopedModels.filter((item) => modelKey(item).toLowerCase() !== lowerKey).map((item) => modelKey(item)));
    } else {
      setDraftEnabled((prev) => [...prev, key]);
    }
  };

  const handleSaveModels = async () => {
    setModelsSaving(true);
    setErrMsg("");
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
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => setSaveFeedback(""), 4200);
      onNotify(uiText("已保存并同步到 Pi settings.json"), "info");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存模型设置失败"));
    } finally {
      setModelsSaving(false);
    }
  };

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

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
          <Select
            id="settings-thinking"
            label={uiText("默认思考强度")}
            options={THINKING_OPTIONS.map((option) => ({ ...option, label: uiText(option.label) }))}
            value={draftDefaultThinking}
            onChange={setDraftDefaultThinking}
          />
        </div>
      </div>

      {modelProviders.length > 1 ? (
        <div class="dir-quick-roots">
          <button
            type="button"
            class={`dir-quick-chip ${providerFilter === "all" ? "active" : ""}`}
            onClick={() => {
              setProviderFilter("all");
              setCollapsedFilteredGroups(new Set());
            }}
          >
            {uiText("全部 (")}
            {availableModels.length})
          </button>
          {modelProviders.map((prov) => (
            <button
              key={prov}
              type="button"
              class={`dir-quick-chip ${providerFilter === prov ? "active" : ""}`}
              onClick={() => {
                setProviderFilter(prov);
                setCollapsedFilteredGroups(new Set());
              }}
            >
              {prov}
            </button>
          ))}
        </div>
      ) : null}

      <div class="settings-card">
        <div class="settings-card-head">
          <span class="settings-card-title">
            {uiText("常用模型筛选（enabledModels）")}
            {draftEnabled.length > 0
              ? uiText(" · 已匹配 {0} / {1}", draftScopedModels.length, availableModels.length)
              : uiText(" · 未限制（下拉框展示全部模型）")}
          </span>
          {draftEnabled.length > 0 ? (
            <button type="button" class="btn-ghost-sm" onClick={() => setDraftEnabled([])}>
              {uiText("清空限制（显示全部）")}
            </button>
          ) : null}
        </div>
        {draftEnabled.length === 0 ? (
          <div class="wb-empty-note">
            {uiText("当前未配置 ")}
            <code>enabledModels</code>
            {uiText("，底部模型选择器会展示全部 ")}
            {availableModels.length}
            {uiText(" 个模型。在下方勾选常用模型并保存即可与 Pi CLI 的 ")}
            <code>/scoped-models</code>
            {uiText(" 保持同步。")}
          </div>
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
                  <span class="enabled-order-label" data-tooltip={pattern}>
                    {pattern}
                  </span>
                  {isPatternDefault ? <span class="primary-badge">{uiText("默认")}</span> : null}
                  <button
                    type="button"
                    class="tree-action-btn"
                    disabled={idx === 0}
                    onClick={() =>
                      setDraftEnabled((prev) => {
                        const copy = [...prev];
                        const [item] = copy.splice(idx, 1);
                        copy.unshift(item!);
                        return copy;
                      })
                    }
                    data-tooltip={uiText("置顶到第一位")}
                    aria-label={uiText("将 {0} 置顶到第一位", pattern)}
                  >
                    <ArrowUpToLineIcon size={12} />
                  </button>
                  <button
                    type="button"
                    class="tree-action-btn"
                    disabled={idx === 0}
                    onClick={() =>
                      setDraftEnabled((prev) => {
                        const copy = [...prev];
                        const [item] = copy.splice(idx, 1);
                        copy.splice(idx - 1, 0, item!);
                        return copy;
                      })
                    }
                    data-tooltip={uiText("上移")}
                    aria-label={uiText("上移")}
                  >
                    <ArrowUpIcon size={12} />
                  </button>
                  <button
                    type="button"
                    class="tree-action-btn"
                    disabled={idx === draftEnabled.length - 1}
                    onClick={() =>
                      setDraftEnabled((prev) => {
                        const copy = [...prev];
                        const [item] = copy.splice(idx, 1);
                        copy.splice(idx + 1, 0, item!);
                        return copy;
                      })
                    }
                    aria-label={uiText("下移")}
                  >
                    <ArrowDownIcon size={12} />
                  </button>
                  <button
                    type="button"
                    class="tree-action-btn"
                    onClick={() => setDraftEnabled((prev) => prev.filter((_, i) => i !== idx))}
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
        <div class="cfg-banner">
          <span>{uiText("没有找到匹配的模型；如需配置新供应商请前往「Provider 认证」。")}</span>
          <button type="button" class="btn-secondary" onClick={onOpenProviders}>
            {uiText("前往 Provider 认证")}
          </button>
        </div>
      ) : (
        <div class="settings-catalog">
          {filteredCatalog.map(([prov, items]) => {
            const expanded = filteringCatalog ? !collapsedFilteredGroups.has(prov) : expandedModelGroups.has(prov);
            const groupId = `cfg-models-${encodeURIComponent(prov)}`;
            return (
              <div key={prov} class="settings-group-block">
                <h3 class="settings-model-group-title">
                  <button
                    type="button"
                    class="settings-model-group-toggle"
                    aria-expanded={expanded}
                    aria-controls={groupId}
                    onClick={() => {
                      const update = filteringCatalog ? setCollapsedFilteredGroups : setExpandedModelGroups;
                      update((cur) => {
                        const next = new Set(cur);
                        if (next.has(prov)) next.delete(prov);
                        else next.add(prov);
                        return next;
                      });
                    }}
                  >
                    <span class="settings-model-group-name">{prov}</span>
                    <span class="settings-model-group-count mono">{uiText("{0} 个模型", items.length)}</span>
                    {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                  </button>
                </h3>
                <div id={groupId} class="settings-model-grid" hidden={!expanded}>
                  {expanded &&
                    items.map((m) => {
                      const checked = scopedKeySet.has(modelKey(m).toLowerCase());
                      const isDefault = draftDefaultProvider === m.provider && draftDefaultModel === m.id;
                      return (
                        <div key={modelKey(m)} class={`settings-model-row ${checked ? "is-checked" : ""}`}>
                          <label class="settings-model-checklabel">
                            <input type="checkbox" checked={checked} onChange={() => toggleModelEnabled(m)} />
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

      <div class="cfg-sticky-bar">
        <div class="settings-footer-status">
          {saveFeedback ? (
            <span class="settings-inline-saved" role="status">
              <CheckIcon size={12} />
              <span>{saveFeedback}</span>
            </span>
          ) : (
            <span class="cfg-field-hint">
              {draftDefaultProvider && draftDefaultModel
                ? uiText("新会话默认：{0}/{1}", draftDefaultProvider, draftDefaultModel)
                : uiText("未固定默认模型（由 Pi 自动选择）")}
            </span>
          )}
        </div>
        <div class="cfg-row-actions">
          <button type="button" class="btn-secondary" disabled={modelsLoading} onClick={() => void loadModels()}>
            {uiText("重新读取")}
          </button>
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
  );
}

interface ProvidersPanelProps {
  quotas?: ProviderQuotasPayload | null;
  onRefreshQuotas?: (force?: boolean) => void;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onNotify: NotifyFn;
}

export function ProvidersPanel({ quotas, onRefreshQuotas, onConfigSynced, onNotify }: ProvidersPanelProps) {
  const [providers, setProviders] = useState<ProviderStatusInfo[]>([]);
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
  const [errMsg, setErrMsg] = useState("");

  const loadProviders = useCallback(async (forceRefresh = false) => {
    setProvidersLoading(true);
    setErrMsg("");
    try {
      const res = await fetchProviders(forceRefresh);
      setProviders(res.providers);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("加载 Provider 状态失败"));
    } finally {
      setProvidersLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProviders(false);
  }, [loadProviders]);

  useEffect(() => {
    if (!loginFlow || (loginFlow.status !== "running" && loginFlow.status !== "waiting_input")) return;
    const timer = window.setInterval(() => {
      void pollProviderLoginFlow(loginFlow.flowId)
        .then((res) => {
          setLoginFlow(res.flow);
          if (res.flow.status === "completed") {
            onNotify(uiText("已完成 {0} 登录", res.flow.provider), "info");
            void loadProviders(true);
            onRefreshQuotas?.(true);
            onConfigSynced();
          }
        })
        .catch(() => {});
    }, 900);
    return () => window.clearInterval(timer);
  }, [loginFlow?.flowId, loginFlow?.status, loadProviders, onRefreshQuotas, onConfigSynced, onNotify]);

  const quotaByProvider = useMemo(() => {
    const map = new Map<string, ProviderQuotaEntry>();
    if (!quotas) return map;
    for (const item of [...quotas.live, ...quotas.localOnly]) map.set(item.providerId, item);
    return map;
  }, [quotas]);

  const filteredProviders = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    const list = providers.filter((p) => !q || p.id.toLowerCase().includes(q) || p.label.toLowerCase().includes(q));
    return {
      ready: list.filter((p) => p.status === "ready"),
      unconfigured: list.filter((p) => p.status !== "ready")
    };
  }, [providers, providerSearch]);

  const handleSaveApiKey = async (providerId: string) => {
    if (!apiKeyValue.trim() || apiKeySaving) return;
    setApiKeySaving(true);
    setErrMsg("");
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
      await loadProviders(true);
      onRefreshQuotas?.(true);
      onConfigSynced();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存 API Key 失败"));
    } finally {
      setApiKeySaving(false);
    }
  };

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <div class="settings-toolbar-row">
        <div class="modal-field-box" style={{ flex: 1 }}>
          <SearchIcon class="picker-search-icon" />
          <input
            type="text"
            class="clean-input modal-text-input"
            placeholder={uiText("搜索 Provider ID 或名称（如 openai / anthropic / deepseek / radius）…")}
            value={providerSearch}
            onInput={(e) => setProviderSearch(e.currentTarget.value)}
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
          onClick={async () => {
            setCatalogRefreshing(true);
            setErrMsg("");
            try {
              const res = await refreshModelCatalog();
              onNotify(serverText(res.message), "info");
              await loadProviders(true);
              onConfigSynced();
            } catch (err) {
              setErrMsg(err instanceof Error ? err.message : uiText("刷新模型目录失败"));
            } finally {
              setCatalogRefreshing(false);
            }
          }}
          data-tooltip={uiText("运行 pi update --models 刷新模型目录")}
        >
          <span>{catalogRefreshing ? uiText("更新中…") : uiText("刷新模型目录")}</span>
        </button>
      </div>

      {loginFlow ? (
        <div class="oauth-flow-box">
          <div class="oauth-flow-head">
            <strong>
              {uiText("账号登录 · ")}
              {loginFlow.provider}（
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
              >
                {uiText("取消登录")}
              </button>
            ) : (
              <button type="button" class="btn-ghost-sm" onClick={() => setLoginFlow(null)}>
                {uiText("关闭")}
              </button>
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
              >
                {uiText("在浏览器打开授权页面")}
              </a>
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
                  <span>
                    {uiText("验证码 ")}
                    {loginFlow.deviceCode} {copiedCode ? "✓" : ""}
                  </span>
                </button>
              ) : null}
            </div>
          ) : null}
          {loginFlow.promptMessage && (loginFlow.status === "waiting_input" || loginFlow.status === "running") ? (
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
                  setErrMsg(err instanceof Error ? err.message : uiText("提交失败"));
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
                    onInput={(e) => setFlowInput(e.currentTarget.value)}
                  />
                </div>
                <button type="submit" class="btn-primary" disabled={flowSubmitting}>
                  {flowSubmitting ? uiText("提交中…") : uiText("提交")}
                </button>
              </div>
            </form>
          ) : null}
          {loginFlow.logLines.length > 0 ? <pre class="oauth-log-pre">{loginFlow.logLines.join("\n")}</pre> : null}
          {loginFlow.error ? <div class="turn-error-box">{loginFlow.error}</div> : null}
        </div>
      ) : null}

      {filteredProviders.ready.length > 0 ? (
        <section class="cfg-section">
          <div class="settings-group-head">
            <span>
              {uiText("已就绪 (")}
              {filteredProviders.ready.length})
            </span>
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
                  <div class="wb-empty-note">
                    {uiText("可用模型：")}
                    {p.modelCount}
                    {uiText(" 个")}
                    {p.baseUrl ? ` · ${p.baseUrl}` : ""}
                  </div>
                  <InlineProviderQuota
                    entry={quotaByProvider.get(p.id) ?? (p.id === "openai" ? quotaByProvider.get("openai-codex") : undefined)}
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
                  >
                    {uiText("更新 Key")}
                  </button>
                  {p.authType !== "models_json" && p.authType !== "environment" ? (
                    <button
                      type="button"
                      class="btn-ghost-sm danger"
                      onClick={async () => {
                        try {
                          const res = await logoutProvider(p.id);
                          onNotify(serverText(res.message), "info");
                          await loadProviders(true);
                          onRefreshQuotas?.(true);
                          onConfigSynced();
                        } catch (err) {
                          setErrMsg(err instanceof Error ? err.message : uiText("登出失败"));
                        }
                      }}
                    >
                      {uiText("登出")}
                    </button>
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
                        onInput={(e) => setApiKeyValue(e.currentTarget.value)}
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
        </section>
      ) : null}

      <section class="cfg-section">
        <div class="settings-group-head">
          <span>
            {uiText("未配置 / 待认证 (")}
            {filteredProviders.unconfigured.length})
          </span>
        </div>
        <div class="provider-card-list">
          {filteredProviders.unconfigured.map((p) => (
            <div key={p.id} class="provider-card">
              <div class="provider-card-main">
                <div class="provider-title-row">
                  <span class="provider-name">{p.label}</span>
                  <span class="settings-model-id">{p.id}</span>
                  <span class={p.status === "invalid" ? "warn-mini-badge" : "mini-tag"}>{authMethodBadge(p)}</span>
                </div>
                {p.reason ? <div class="wb-empty-note">{p.reason}</div> : null}
              </div>
              <div class="provider-card-actions">
                {p.supportsOAuth ? (
                  <button
                    type="button"
                    class="btn-secondary"
                    onClick={async () => {
                      setErrMsg("");
                      setFlowInput("");
                      try {
                        const res = await startProviderLoginFlow(p.id);
                        setLoginFlow(res.flow);
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : uiText("启动登录流程失败"));
                      }
                    }}
                  >
                    {uiText("账号登录")}
                  </button>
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
                      onInput={(e) => setApiKeyValue(e.currentTarget.value)}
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
      </section>
    </div>
  );
}

interface CustomEndpointsPanelProps {
  editorMode: "form" | "json";
  onRefreshQuotas?: (force?: boolean) => void;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onNotify: NotifyFn;
}

export function CustomEndpointsPanel({
  editorMode,
  onRefreshQuotas,
  onConfigSynced,
  onNotify
}: CustomEndpointsPanelProps) {
  const [customProviders, setCustomProviders] = useState<SafeCustomProviderConfig[]>([]);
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
  const [errMsg, setErrMsg] = useState("");

  const loadCustom = useCallback(async () => {
    try {
      const res = await fetchProviders(false);
      setCustomProviders(res.customProviders);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取自定义端点失败"));
    }
  }, []);

  useEffect(() => {
    void loadCustom();
  }, [loadCustom]);

  if (editorMode === "json") {
    return (
      <SchemaJsonEditor
        file="models"
        scope="global"
        onNotify={onNotify}
        onSaved={() => {
          void loadCustom();
          onRefreshQuotas?.(true);
          onConfigSynced();
        }}
      />
    );
  }

  const applyPreset = (preset: "ollama" | "openai-proxy" | "anthropic-proxy") => {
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

  const handleSaveCustomProvider = async () => {
    if (!customId.trim() || !customBaseUrl.trim() || customSaving) {
      setErrMsg(uiText("请填写 Provider ID 与 Base URL"));
      return;
    }
    setCustomSaving(true);
    setErrMsg("");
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
      onRefreshQuotas?.(true);
      onConfigSynced();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存自定义端点失败"));
    } finally {
      setCustomSaving(false);
    }
  };

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <div class="dir-quick-roots">
        <span class="field-label" style={{ alignSelf: "center" }}>
          {uiText("快速模板：")}
        </span>
        <button type="button" class="dir-quick-chip" onClick={() => applyPreset("ollama")}>
          {uiText("+ Ollama 本地")}
        </button>
        <button type="button" class="dir-quick-chip" onClick={() => applyPreset("openai-proxy")}>
          {uiText("+ OpenAI 兼容代理")}
        </button>
        <button type="button" class="dir-quick-chip" onClick={() => applyPreset("anthropic-proxy")}>
          {uiText("+ Anthropic 兼容代理")}
        </button>
      </div>

      {customProviders.length > 0 ? (
        <section class="cfg-section">
          <div class="settings-card-head">
            <span class="settings-card-title">
              {uiText("已配置的自定义端点 (")}
              {customProviders.length})
            </span>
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
                    {cfg.baseUrl} · {cfg.models.length}
                    {uiText(" 个模型")}
                    {cfg.hasApiKey ? ` · Key：${cfg.apiKeyHint}` : ""}
                  </div>
                </div>
                <div class="provider-card-actions">
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => {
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
                    }}
                  >
                    {uiText("编辑")}
                  </button>
                  <button
                    type="button"
                    class="btn-ghost-sm danger"
                    onClick={async () => {
                      const res = await deleteCustomProviderApi(cfg.providerId);
                      setCustomProviders(res.customProviders);
                      onNotify(uiText("已删除自定义端点 {0}", cfg.providerId), "info");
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
                required
                placeholder={uiText("如 ollama / my-vllm")}
                disabled={Boolean(customEditingExisting)}
                value={customId}
                onInput={(e) => setCustomId(e.currentTarget.value)}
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
                onInput={(e) => setCustomName(e.currentTarget.value)}
              />
            </div>
          </div>
          <div class="custom-span-2">
            <label class="field-label">Base URL *</label>
            <div class="modal-field-box">
              <input
                type="url"
                class="clean-input modal-text-input mono"
                required
                placeholder="http://127.0.0.1:11434/v1"
                value={customBaseUrl}
                onInput={(e) => setCustomBaseUrl(e.currentTarget.value)}
              />
            </div>
          </div>
          <div>
            <label for="cfg-custom-protocol" class="field-label">
              {uiText("API 协议")}
            </label>
            <Select
              id="cfg-custom-protocol"
              label={uiText("API 协议")}
              options={(customApi && !API_PROTOCOLS.includes(customApi) ? [customApi, ...API_PROTOCOLS] : API_PROTOCOLS).map(
                (api) => ({ value: api, label: api })
              )}
              value={customApi}
              onChange={setCustomApi}
            />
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
                  setCustomKeyInput(e.currentTarget.value);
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
              onClick={() => setCustomModels((prev) => [...prev, { id: "", name: "", reasoning: false, input: ["text"] }])}
            >
              <PlusIcon size={12} />
              {uiText(" 添加模型行")}
            </button>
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
                    setCustomModels((prev) => prev.map((x, i) => (i === idx ? { ...x, id: e.currentTarget.value } : x)))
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
                    setCustomModels((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.currentTarget.value } : x)))
                  }
                />
              </div>
              <label class="custom-flag-check">
                <input
                  type="checkbox"
                  checked={Boolean(cm.reasoning)}
                  onChange={(e) =>
                    setCustomModels((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, reasoning: e.currentTarget.checked } : x))
                    )
                  }
                />
                <span>{uiText("思考")}</span>
              </label>
              <button
                type="button"
                class="btn-ghost-sm danger"
                disabled={customModels.length <= 1}
                onClick={() => setCustomModels((prev) => prev.filter((_, i) => i !== idx))}
                aria-label={uiText("移除该模型行")}
              >
                <TrashIcon size={12} />
              </button>
            </div>
          ))}
        </div>

        <div class="cfg-row-actions" style={{ justifyContent: "flex-end", marginTop: "12px" }}>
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
            >
              {uiText("取消编辑")}
            </button>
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
  );
}
