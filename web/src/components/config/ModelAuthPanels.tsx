import { useCallback, useEffect, useId, useMemo, useState } from "preact/hooks";
import { managedAcpProviderIds } from "@shared/acp-agents";
import { filterModelsByEnabledPatterns, modelKey, stripThinkingSuffix } from "@shared/model-scope";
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
  KeyIcon,
  PencilIcon,
  PlugIcon,
  SlidersIcon,
  SparklesIcon,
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
import { AgentConnectionActions, agentNames, agentProviderId, agentStatusText, useAgentConnections } from "../AgentConnections";
import { InlineProviderQuota } from "../QuotaPopover";
import { Select } from "../Select";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import { ConfigBlock, ConfigGroup, PageSaveActions, SaveButton, SettingRow } from "./SettingControls";
import type { NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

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
    case "extension":
      return uiText("扩展接入");
    default:
      return uiText("已就绪");
  }
}

interface ModelsPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onNotify: NotifyFn;
  onOpenProviders: () => void;
}

export function ModelsPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  onConfigSynced,
  onNotify,
  onOpenProviders
}: ModelsPanelProps) {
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
  const [errMsg, setErrMsg] = useState("");

  const loadModels = useCallback(async (forceRefresh = false) => {
    setModelsLoading(true);
    setErrMsg("");
    try {
      const res = await fetchModelConfig(forceRefresh);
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
  const modelsDirtyCount = useMemo(() => {
    if (!modelCfg) return 0;
    let count = 0;
    const prevEnabled = modelCfg.settings.enabledModels || [];
    if (prevEnabled.length !== draftEnabled.length || prevEnabled.some((item, i) => item !== draftEnabled[i])) {
      count++;
    }
    if (
      (modelCfg.settings.defaultProvider || "") !== draftDefaultProvider ||
      (modelCfg.settings.defaultModel || "") !== draftDefaultModel
    ) {
      count++;
    }
    if ((modelCfg.settings.defaultThinkingLevel || "") !== draftDefaultThinking) count++;
    return count;
  }, [modelCfg, draftEnabled, draftDefaultProvider, draftDefaultModel, draftDefaultThinking]);
  const isModelsDirty = modelsDirtyCount > 0;

  const modelsAutoRefresh = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: ["models", "settings", "auth", "packages"],
    isDirty: isModelsDirty,
    onReload: () => loadModels(true)
  });

  const resetModelsDraft = () => {
    if (!modelCfg) return;
    setDraftEnabled(modelCfg.settings.enabledModels || []);
    setDraftDefaultProvider(modelCfg.settings.defaultProvider || "");
    setDraftDefaultModel(modelCfg.settings.defaultModel || "");
    setDraftDefaultThinking(modelCfg.settings.defaultThinkingLevel || "");
  };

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
      onNotify(uiText("已保存并同步到 Pi settings.json"), "saved");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存模型设置失败"));
    } finally {
      setModelsSaving(false);
    }
  };

  return (
    <div class="cfg-panel-inner">
      <ExternalUpdateBanner
        visible={modelsAutoRefresh.hasExternalUpdate}
        onReload={modelsAutoRefresh.acceptExternalUpdate}
        onDismiss={modelsAutoRefresh.dismissExternalUpdate}
      />

      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ConfigGroup icon={SlidersIcon}
        title={uiText("默认配置与常用清单")}
        description={uiText("设置新会话默认模型、思考强度与 Bottom Bar 展示的 enabledModels 范围。")}
        actions={
          <button type="button" class="btn-secondary" disabled={modelsLoading} onClick={() => void loadModels(true)}>
            <RefreshIcon size={13} />
            <span>{uiText("重新读取")}</span>
          </button>
        }
      >
        <SettingRow
          label={uiText("默认思考强度")}
          keyName="defaultThinkingLevel"
          control={
            <Select
              id="settings-thinking"
              label={uiText("默认思考强度")}
              options={THINKING_OPTIONS.map((option) => ({ ...option, label: uiText(option.label) }))}
              value={draftDefaultThinking}
              onChange={setDraftDefaultThinking}
            />
          }
        />

        <SettingRow
          label={uiText("新会话默认模型")}
          keyName="defaultModel"
          description={(() => {
            if (!draftDefaultProvider || !draftDefaultModel) {
              return uiText("未固定默认模型（由 Pi 自动选择）");
            }
            const matchedDefault = availableModels.find(
              (m) =>
                m.provider.toLowerCase() === draftDefaultProvider.toLowerCase() &&
                m.id.toLowerCase() === draftDefaultModel.toLowerCase()
            );
            if (matchedDefault && matchedDefault.name.trim()) {
              return `${matchedDefault.name} · ${matchedDefault.provider}`;
            }
            return `${draftDefaultProvider}/${draftDefaultModel}`;
          })()}
          control={
            draftDefaultProvider && draftDefaultModel ? (
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() => {
                  setDraftDefaultProvider("");
                  setDraftDefaultModel("");
                }}
              >
                {uiText("恢复自动选择")}
              </button>
            ) : (
              <span class="cfg-origin-pill">{uiText("自动")}</span>
            )
          }
        />

        <SettingRow
          label={uiText("常用模型筛选")}
          keyName="enabledModels"
          description={
            draftEnabled.length > 0
              ? uiText("已匹配 {0} / {1} 个可用模型", draftScopedModels.length, availableModels.length)
              : uiText("当前未限制，底部模型选择器会展示全部 {0} 个模型；保存即同步 Pi /scoped-models。", availableModels.length)
          }
          badge={
            draftEnabled.length > 0 ? (
              <button type="button" class="btn-ghost-sm" onClick={() => setDraftEnabled([])}>
                {uiText("清空限制（显示全部）")}
              </button>
            ) : null
          }
          vertical
          control={
            draftEnabled.length > 0 ? (
              <div class="enabled-order-list" style={{ width: "100%" }}>
                {draftEnabled.map((pattern, idx) => {
                  const normalizedPattern = stripThinkingSuffix(pattern);
                  const thinkingSuffix = pattern.slice(normalizedPattern.length);
                  const matchedModel = availableModels.find(
                    (m) => modelKey(m).toLowerCase() === normalizedPattern.toLowerCase()
                  );
                  const displayName = matchedModel?.name?.trim() || pattern;
                  const slashIdx = !/[*?]/.test(normalizedPattern) ? normalizedPattern.indexOf("/") : -1;
                  const targetProvider = matchedModel?.provider ?? (slashIdx > 0 ? normalizedPattern.slice(0, slashIdx) : "");
                  const targetModelId = matchedModel?.id ?? (slashIdx > 0 ? normalizedPattern.slice(slashIdx + 1) : "");
                  const canSetDefault = Boolean(targetProvider && targetModelId);
                  const isPatternDefault = Boolean(
                    canSetDefault &&
                    draftDefaultProvider &&
                    draftDefaultModel &&
                    draftDefaultProvider.toLowerCase() === targetProvider.toLowerCase() &&
                    draftDefaultModel.toLowerCase() === targetModelId.toLowerCase()
                  );
                  return (
                    <div key={`${pattern}-${idx}`} class="enabled-order-chip">
                      <span class="enabled-order-idx">{idx + 1}</span>
                      <span
                        class={`enabled-order-label${matchedModel ? " is-resolved" : ""}`}
                        data-tooltip={matchedModel ? `${displayName} (${pattern})` : pattern}
                      >
                        {matchedModel ? (
                          <>
                            <span class="enabled-order-name">{displayName}</span>
                            <span class="enabled-order-meta">
                              {matchedModel.provider}
                              {thinkingSuffix ? thinkingSuffix : ""}
                            </span>
                          </>
                        ) : (
                          pattern
                        )}
                      </span>
                      {canSetDefault ? (
                        <button
                          type="button"
                          class={`btn-ghost-sm${isPatternDefault ? " is-default-star" : ""}`}
                          onClick={() => {
                            if (isPatternDefault) {
                              setDraftDefaultProvider("");
                              setDraftDefaultModel("");
                            } else {
                              setDraftDefaultProvider(targetProvider);
                              setDraftDefaultModel(targetModelId);
                            }
                          }}
                          data-tooltip={isPatternDefault ? uiText("取消启动默认模型") : uiText("设为新建会话默认模型")}
                          aria-pressed={isPatternDefault}
                        >
                          <StarIcon size={12} filled={isPatternDefault} />
                          <span>{isPatternDefault ? uiText("默认") : uiText("设为默认")}</span>
                        </button>
                      ) : null}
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
                        aria-label={uiText("将 {0} 置顶到第一位", displayName)}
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
                        data-tooltip={uiText("下移")}
                        aria-label={uiText("下移")}
                      >
                        <ArrowDownIcon size={12} />
                      </button>
                      <button
                        type="button"
                        class="tree-action-btn"
                        onClick={() => setDraftEnabled((prev) => prev.filter((_, i) => i !== idx))}
                        data-tooltip={uiText("移除 {0}", displayName)}
                        aria-label={uiText("移除 {0}", displayName)}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <span class="cfg-field-hint">{uiText("在下方目录勾选常用模型，支持按顺序排在选择器最前。")}</span>
            )
          }
        />
      </ConfigGroup>

      <ConfigBlock icon={SparklesIcon}
        title={uiText("可用模型目录")}
        description={uiText("按供应商分组浏览全部可用模型；可勾选加入常用清单或星标设为启动默认。")}
        badge={<span class="cfg-nav-badge">{availableModels.length}</span>}
      >
        <div class="cfg-toolbar">
          <div class="cfg-search-bar">
            <SearchIcon size={14} />
            <input
              type="text"
              placeholder={uiText("搜索模型名称、ID 或供应商…")}
              value={modelSearch}
              onInput={(e) => {
                setModelSearch(e.currentTarget.value);
                setCollapsedFilteredGroups(new Set());
              }}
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
                      <span id={`${groupId}-name`} class="settings-model-group-name">{prov}</span>
                      <span class="settings-model-group-count mono">{uiText("{0} 个模型", items.length)}</span>
                      {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
                    </button>
                  </h3>
                  <div
                    id={groupId}
                    class="settings-model-grid"
                    role="group"
                    aria-labelledby={`${groupId}-name`}
                    tabIndex={expanded ? 0 : undefined}
                    hidden={!expanded}
                  >
                    {expanded &&
                      items.map((m) => {
                        const checked = scopedKeySet.has(modelKey(m).toLowerCase());
                        const isDefault =
                          Boolean(draftDefaultProvider && draftDefaultModel) &&
                          draftDefaultProvider.toLowerCase() === m.provider.toLowerCase() &&
                          draftDefaultModel.toLowerCase() === m.id.toLowerCase();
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
      </ConfigBlock>

      <PageSaveActions active={active}
        dirtyCount={modelsDirtyCount}
        scopeText="settings.json"
        saving={modelsSaving}
        saveLabel={uiText("保存并同步到 Pi")}
        onReset={resetModelsDraft}
        onSave={() => void handleSaveModels()}
      />
    </div>
  );
}

interface ProvidersPanelProps {
  active?: boolean;
  onOpenModels: () => void;
  configRevision?: number;
  lastConfigResource?: string;
  quotas?: ProviderQuotasPayload | null;
  onRefreshQuotas?: (force?: boolean) => void;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onNotify: NotifyFn;
}

export function ProvidersPanel({
  active = true,
  onOpenModels,
  configRevision = 0,
  lastConfigResource,
  quotas,
  onRefreshQuotas,
  onConfigSynced,
  onNotify
}: ProvidersPanelProps) {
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
  const flowInputId = useId();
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

  const onAgentReady = useCallback(() => {
    void loadProviders(true);
    onConfigSynced();
    onRefreshQuotas?.(true);
  }, [loadProviders, onConfigSynced, onRefreshQuotas]);
  const connection = useAgentConnections(onAgentReady, active);
  const search = providerSearch.trim().toLowerCase();
  const matchingAgents = connection.agents.filter(agent =>
    [agentProviderId(agent), uiText(agentNames[agent.id]), agent.id === "antigravity" ? "Google Gemini" : ""]
      .some(name => name.toLowerCase().includes(search))
  );

  useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: ["auth", "models", "settings"],
    isDirty: Boolean(apiKeyTarget || loginFlow),
    onReload: () => loadProviders(false)
  });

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

function formatProviderReason(reason?: string): string | undefined {
  if (!reason) return undefined;
  switch (reason) {
    case "credentials_not_configured":
      return uiText("尚未配置认证凭据");
    case "invalid_credentials":
      return uiText("认证凭据无效");
    case "token_expired":
      return uiText("登录已过期，请重新登录");
    case "missing_api_key":
      return uiText("未配置 API Key");
    default:
      return reason;
  }
}

  const filteredProviders = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    const list = providers.filter(p => !managedAcpProviderIds.has(p.id) && (!q || p.id.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)));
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
        "saved"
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

  const handleStartAccountLogin = async (providerId: string) => {
    setErrMsg("");
    setFlowInput("");
    try {
      const res = await startProviderLoginFlow(providerId);
      setLoginFlow(res.flow);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("启动登录流程失败"));
    }
  };

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <div class="cfg-toolbar">
        <div class="cfg-search-bar">
          <SearchIcon size={14} />
          <input
            type="text"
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
            if (!connection.running && !connection.requesting) void connection.load();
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
        <div class="cfg-editor-card">
          <div class="cfg-section-head">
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
              {loginFlow.browserOpened ? (
                <span class="oauth-auto-open-hint">{uiText("已自动打开浏览器，请在浏览器完成登录；未弹出时点下方链接。")}</span>
              ) : null}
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
              <label class="cfg-field-label" htmlFor={flowInputId}>{loginFlow.promptMessage}</label>
              <div class="cfg-toolbar">
                <input
                  id={flowInputId}
                  type={loginFlow.maskInput ? "password" : "text"}
                  class="cfg-input is-mono"
                  style={{ flex: "1 1 240px" }}
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck={false}
                  value={flowInput}
                  onInput={(e) => setFlowInput(e.currentTarget.value)}
                />
                <button type="submit" class="btn-primary" disabled={flowSubmitting}>
                  {flowSubmitting ? uiText("提交中…") : uiText("提交")}
                </button>
              </div>
            </form>
          ) : null}
          {loginFlow.logLines.length > 0 ? <pre class="oauth-log-pre">{loginFlow.logLines.join("\n")}</pre> : null}
          {loginFlow.error ? <div class="cfg-banner is-danger" role="alert"><span>{loginFlow.error}</span></div> : null}
        </div>
      ) : null}

      {connection.error && <div class="cfg-banner is-danger" role="alert">
        <span>{serverText(connection.error)}</span>
        <button type="button" class="btn-secondary" onClick={() => void connection.load()}>{uiText("重新读取")}</button>
      </div>}
      {matchingAgents.length > 0 && <ConfigBlock icon={PlugIcon} title={uiText("ACP 账号登录")}>
        <div class="cfg-inset-list">
          {matchingAgents.map(agent => {
            const id = agentProviderId(agent);
            const provider = providers.find(p => p.id === id);
            const installed = agent.extensionInstalled && agent.cliInstalled !== false;
            const ready = installed && (agent.setup ? agent.setup.phase === "ready" && agent.models.length > 0
              : provider?.status === "ready" && provider.modelCount > 0);
            const modelCount = agent.models.length || provider?.modelCount || 0;
            return <div class="cfg-setting-row is-vertical" role="group" aria-labelledby={`provider-acp-${agent.id}`} key={agent.id}>
              <div class="cfg-row-header">
                <div class="cfg-list-row-main">
                  <div class="cfg-list-row-title">
                    <span id={`provider-acp-${agent.id}`}>{uiText(agentNames[agent.id])}</span><code class="cfg-key-chip">{id}</code>
                  </div>
                  <div class="cfg-list-row-sub">{uiText(agent.id === "antigravity"
                    ? "使用 Google Antigravity 账号授权 Gemini 模型。" : "使用官方 Qoder CLI 和国际版账号 Credits。")}</div>
                  <span class="cfg-field-hint" role="status">{ready ? uiText("已连接 · {0} 个可用模型", modelCount) : uiText(agentStatusText(agent))}</span>
                  <InlineProviderQuota entry={quotaByProvider.get(id)} />
                </div>
                <AgentConnectionActions agent={agent} connection={connection} ready={ready} onOpenModels={onOpenModels} className="cfg-row-actions" />
              </div>
            </div>;
          })}
        </div>
      </ConfigBlock>}

      {filteredProviders.ready.length > 0 ? (
        <ConfigBlock icon={CheckIcon}
          title={uiText("已就绪")}
          badge={<span class="cfg-nav-badge">{filteredProviders.ready.length}</span>}
        >
          <div class="cfg-inset-list">
            {filteredProviders.ready.map((p) => (
              <div key={p.id} class="cfg-setting-row is-vertical">
                <div class="cfg-row-header" style={{ alignItems: "flex-start" }}>
                  <div class="cfg-list-row-main">
                    <div class="cfg-list-row-title">
                      <span>{p.label}</span>
                      <code class="cfg-key-chip">{p.id}</code>
                      <span class="cfg-origin-pill is-project">{authMethodBadge(p)}</span>
                    </div>
                    <div class="cfg-list-row-sub">
                      {uiText("可用模型：")}
                      {p.modelCount}
                      {uiText(" 个")}
                      {p.baseUrl ? ` · ${p.baseUrl}` : ""}
                    </div>
                    <InlineProviderQuota
                      entry={
                        quotaByProvider.get(p.id) ??
                        (p.id === "openai" && p.authType === "oauth" ? quotaByProvider.get("openai-codex") : undefined)
                      }
                    />
                  </div>
                  <div class="cfg-row-actions">
                    {p.authType === "oauth" && p.supportsOAuth ? (
                      <button
                        type="button"
                        class="btn-secondary"
                        onClick={() => void handleStartAccountLogin(p.id)}
                      >
                        {uiText("重新登录")}
                      </button>
                    ) : null}
                    {p.authType !== "oauth" && p.authType !== "extension" && p.supportsOAuth ? (
                      <button
                        type="button"
                        class="btn-secondary"
                        onClick={() => void handleStartAccountLogin(p.id)}
                      >
                        {uiText("账号登录")}
                      </button>
                    ) : null}
                    {p.supportsApiKey !== false && p.authType !== "extension" && p.authType !== "oauth" ? (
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
                    ) : null}
                    {p.authType !== "models_json" && p.authType !== "environment" && p.authType !== "extension" ? (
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
                </div>
                {apiKeyTarget === p.id ? (
                  <div class="cfg-subcard">
                    <div class="cfg-toolbar">
                      <input
                        type="password"
                        class="cfg-input is-mono"
                        style={{ flex: "1 1 240px" }}
                        placeholder={uiText("输入新 API Key（或 !command）；保存后不会明文回显")}
                        value={apiKeyValue}
                        onInput={(e) => setApiKeyValue(e.currentTarget.value)}
                      />
                      <button
                        type="button"
                        class="btn-secondary"
                        disabled={apiKeySaving}
                        onClick={() => {
                          setApiKeyTarget(null);
                          setApiKeyValue("");
                        }}
                      >
                        {uiText("取消")}
                      </button>
                      <button
                        type="button"
                        class="btn-primary"
                        disabled={apiKeySaving || !apiKeyValue.trim()}
                        onClick={() => void handleSaveApiKey(p.id)}
                      >
                        {apiKeySaving ? uiText("保存中…") : uiText("保存")}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </ConfigBlock>
      ) : null}

      {providersLoading && providers.length === 0 ? (
        <div class="cfg-empty-inline" role="status">
          <span class="cfg-empty-inline-main">{uiText("正在检测 Provider 认证状态…")}</span>
        </div>
      ) : matchingAgents.length === 0 && filteredProviders.ready.length === 0 && filteredProviders.unconfigured.length === 0 ? (
        <div class="cfg-empty-inline">
          <span class="cfg-empty-inline-main">{uiText("未找到匹配的 Provider。")}</span>
          {providerSearch ? (
            <button type="button" class="btn-ghost-sm" onClick={() => setProviderSearch("")}>
              {uiText("清空搜索")}
            </button>
          ) : null}
        </div>
      ) : filteredProviders.unconfigured.length > 0 ? (
        <ConfigBlock icon={KeyIcon}
          title={uiText("未配置 / 待认证")}
          badge={<span class="cfg-nav-badge">{filteredProviders.unconfigured.length}</span>}
        >
          <div class="cfg-inset-list">
            {filteredProviders.unconfigured.map((p) => {
              const reasonText = p.id === "google" && p.status !== "invalid" ? uiText("使用 Gemini API Key 接入。Google 账号授权请使用上方的 Antigravity。") : formatProviderReason(p.reason);
              return (
              <div key={p.id} class="cfg-setting-row is-vertical">
                <div class="cfg-row-header" style={{ alignItems: "flex-start" }}>
                  <div class="cfg-list-row-main">
                    <div class="cfg-list-row-title">
                      <span>{p.label}</span>
                      <code class="cfg-key-chip">{p.id}</code>
                      <span class={p.status === "invalid" ? "cfg-origin-pill is-warn" : "cfg-origin-pill"}>{authMethodBadge(p)}</span>
                    </div>
                    {reasonText ? <div class="cfg-list-row-sub">{reasonText}</div> : null}
                  </div>
                  <div class="cfg-row-actions">
                    {p.supportsOAuth ? (
                      <button
                        type="button"
                        class="btn-secondary"
                        onClick={() => void handleStartAccountLogin(p.id)}
                      >
                        {uiText("账号登录")}
                      </button>
                    ) : null}
                    {p.supportsApiKey !== false ? (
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
                    ) : null}
                  </div>
                </div>
                {apiKeyTarget === p.id ? (
                  <div class="cfg-subcard">
                    <div class="cfg-toolbar">
                      <input
                        type="password"
                        class="cfg-input is-mono"
                        style={{ flex: "1 1 240px" }}
                        placeholder={uiText("粘贴 API Key（将通过官方 pi auth 写入 auth.json）")}
                        value={apiKeyValue}
                        onInput={(e) => setApiKeyValue(e.currentTarget.value)}
                      />
                      <button
                        type="button"
                        class="btn-secondary"
                        disabled={apiKeySaving}
                        onClick={() => {
                          setApiKeyTarget(null);
                          setApiKeyValue("");
                        }}
                      >
                        {uiText("取消")}
                      </button>
                      <button
                        type="button"
                        class="btn-primary"
                        disabled={apiKeySaving || !apiKeyValue.trim()}
                        onClick={() => void handleSaveApiKey(p.id)}
                      >
                        {apiKeySaving ? uiText("保存中…") : uiText("保存 Key")}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
              );
            })}
          </div>
        </ConfigBlock>
      ) : null}
    </div>
  );
}

interface CustomEndpointsPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  editorMode: "form" | "json";
  onRefreshQuotas?: (force?: boolean) => void;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onNotify: NotifyFn;
}

export function CustomEndpointsPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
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
  const [customLoading, setCustomLoading] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const loadCustom = useCallback(async (forceRefresh = false) => {
    setCustomLoading(true);
    try {
      const res = await fetchProviders(forceRefresh);
      setCustomProviders(res.customProviders);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取自定义端点失败"));
    } finally {
      setCustomLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCustom(false);
  }, [loadCustom]);

  const isCustomDirty = Boolean(
    customEditingExisting ||
      customId.trim() ||
      customName.trim() ||
      customBaseUrl.trim() ||
      customKeyInput.trim() ||
      customClearKey ||
      customModels.some((m) => m.id.trim().length > 0)
  );

  const customAutoRefresh = useConfigAutoRefresh({
    active: active && editorMode === "form",
    configRevision,
    lastConfigResource,
    watchResources: ["models", "auth"],
    isDirty: isCustomDirty,
    onReload: () => loadCustom(true)
  });

  if (editorMode === "json") {
    return (
      <SchemaJsonEditor
        file="models"
        scope="global"
        active={active && editorMode === "json"}
        configRevision={configRevision}
        lastConfigResource={lastConfigResource}
        onNotify={onNotify}
        onSaved={() => {
          void loadCustom(true);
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
      onNotify(uiText("已保存自定义端点并写入 Pi models.json"), "saved");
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
      <ExternalUpdateBanner
        visible={customAutoRefresh.hasExternalUpdate}
        onReload={customAutoRefresh.acceptExternalUpdate}
        onDismiss={customAutoRefresh.dismissExternalUpdate}
      />

      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ConfigGroup icon={PlugIcon}
        title={uiText("已配置自定义端点")}
        description={uiText("支持快速套用 Ollama 或兼容代理模板，或在下方编辑任意自定义端点。")}
        badge={<span class="cfg-nav-badge">{customProviders.length}</span>}
        actions={
          <button
            type="button"
            class="btn-secondary"
            disabled={customLoading}
            onClick={() => {
              void loadCustom(true);
              onConfigSynced();
            }}
          >
            <RefreshIcon size={13} />
            <span>{customLoading ? uiText("刷新中…") : uiText("刷新")}</span>
          </button>
        }
        bare
      >
        <div class="dir-quick-roots">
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

        {customProviders.length === 0 ? (
          <div class="cfg-empty-inline">
            <span class="cfg-empty-inline-main">{uiText("尚未配置自定义端点；点击上方快捷模板快速填充或直接在下方新增。")}</span>
          </div>
        ) : (
          <div class="cfg-inset-list">
            {customProviders.map((cfg) => (
              <div key={cfg.providerId} class="cfg-setting-row">
                <div class="cfg-setting-info">
                  <div class="cfg-setting-label-line">
                    <span class="cfg-setting-label">{cfg.name || cfg.providerId}</span>
                    <code class="cfg-key-chip">{cfg.providerId}</code>
                    {cfg.api ? <span class="mini-tag">{cfg.api}</span> : null}
                  </div>
                  <p class="cfg-setting-desc mono-ellipsis">
                    {cfg.baseUrl} · {cfg.models.length}
                    {uiText(" 个模型")}
                    {cfg.hasApiKey ? ` · Key：${cfg.apiKeyHint}` : ""}
                  </p>
                </div>
                <div class="cfg-row-actions">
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
                      setErrMsg("");
                      try {
                        const res = await deleteCustomProviderApi(cfg.providerId);
                        setCustomProviders(res.customProviders);
                        onNotify(uiText("已删除自定义端点 {0}", cfg.providerId), "info");
                        onRefreshQuotas?.(true);
                        onConfigSynced();
                      } catch (err) {
                        setErrMsg(err instanceof Error ? err.message : uiText("删除自定义端点失败"));
                      }
                    }}
                    aria-label={uiText("删除 {0}", cfg.providerId)}
                  >
                    <TrashIcon size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </ConfigGroup>

      <ConfigGroup icon={PencilIcon}
        title={
          customEditingExisting
            ? uiText("编辑端点 · {0}", customEditingExisting.providerId)
            : uiText("新增 / 更新自定义端点（models.json）")
        }
        description={uiText("配置基础 URL、兼容协议、API Key 或环境变量引用，以及该端点提供的模型清单。")}
        actions={
          <div class="cfg-save-actions">
            {customEditingExisting ? (
              <button
                type="button"
                class="btn-ghost-sm" disabled={customSaving}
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
            <SaveButton label={uiText("保存端点配置")} saving={customSaving} shortcutEnabled={isCustomDirty}
              onSave={() => void handleSaveCustomProvider()} />
          </div>
        }
        bare
      >
        <div class="cfg-inset-list">
          <SettingRow
            label="Provider ID *"
            keyName="id"
            control={
              <input
                type="text"
                class="cfg-input is-mono"
                required
                placeholder={uiText("如 ollama / my-vllm")}
                disabled={Boolean(customEditingExisting)}
                value={customId}
                onInput={(e) => setCustomId(e.currentTarget.value)}
              />
            }
          />
          <SettingRow
            label={uiText("显示名称")}
            keyName="name"
            control={
              <input
                type="text"
                class="cfg-input"
                placeholder={uiText("如 Ollama 本地")}
                value={customName}
                onInput={(e) => setCustomName(e.currentTarget.value)}
              />
            }
          />
          <SettingRow
            label="Base URL *"
            keyName="baseUrl"
            control={
              <input
                type="url"
                class="cfg-input is-mono"
                required
                placeholder="http://127.0.0.1:11434/v1"
                value={customBaseUrl}
                onInput={(e) => setCustomBaseUrl(e.currentTarget.value)}
              />
            }
          />
          <SettingRow
            label={uiText("API 协议")}
            keyName="api"
            control={
              <Select
                id="cfg-custom-protocol"
                label={uiText("API 协议")}
                options={(customApi && !API_PROTOCOLS.includes(customApi) ? [customApi, ...API_PROTOCOLS] : API_PROTOCOLS).map(
                  (api) => ({ value: api, label: api })
                )}
                value={customApi}
                onChange={setCustomApi}
              />
            }
          />
          <SettingRow
            label={`API Key${customEditingExisting?.hasApiKey ? ` (${customEditingExisting.apiKeyHint})` : ""}`}
            keyName="apiKey"
            control={
              <input
                type="password"
                class="cfg-input is-mono"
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
            }
          />
          <SettingRow
            label={uiText("端点模型列表")}
            keyName="models"
            vertical
            badge={
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() => setCustomModels((prev) => [...prev, { id: "", name: "", reasoning: false, input: ["text"] }])}
              >
                <PlusIcon size={12} />
                <span>{uiText("添加模型行")}</span>
              </button>
            }
            control={
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", width: "100%" }}>
                {customModels.map((cm, idx) => (
                  <div key={idx} class="cfg-toolbar">
                    <input
                      type="text"
                      class="cfg-input is-mono"
                      style={{ flex: "1 1 180px", width: "auto" }}
                      placeholder={uiText("模型 ID（必填，如 qwen2.5-coder:7b）")}
                      value={cm.id}
                      onInput={(e) =>
                        setCustomModels((prev) => prev.map((x, i) => (i === idx ? { ...x, id: e.currentTarget.value } : x)))
                      }
                    />
                    <input
                      type="text"
                      class="cfg-input"
                      style={{ flex: "1 1 150px", width: "auto" }}
                      placeholder={uiText("显示名称（可选）")}
                      value={cm.name || ""}
                      onInput={(e) =>
                        setCustomModels((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.currentTarget.value } : x)))
                      }
                    />
                    <label class="cfg-tool-pill">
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
            }
          />
        </div>
      </ConfigGroup>
    </div>
  );
}
