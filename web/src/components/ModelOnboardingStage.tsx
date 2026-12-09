import { useCallback, useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type {
  AgentSetupAction,
  AgentSetupError,
  MagpieStatusInfo,
  ProviderLoginFlowState,
  ProviderQuotasPayload,
  ProviderStatusInfo,
  ThirdPartyAgentId,
  ThirdPartyAgentStatus
} from "@shared/types";
import {
  cancelProviderLoginFlow,
  fetchMagpieStatus,
  fetchProviders,
  fetchThirdPartyAgents,
  pollProviderLoginFlow,
  saveProviderApiKey,
  startProviderLoginFlow,
  submitProviderLoginInput,
  updateThirdPartyAgent,
  upsertCustomProviderApi
} from "../lib/api";
import { uiText } from "../lib/i18n";
import { usePlatformCapabilities } from "../lib/platform";
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  KeyIcon,
  SparklesIcon,
  TerminalIcon
} from "./Icons";
import { MagpieGatewayCard } from "./MagpieGatewayCard";
import "../styles/onboarding.css";

interface ModelOnboardingStageProps {
  projectName: string;
  quotas?: ProviderQuotasPayload | null;
  onModelsReady: () => Promise<boolean>;
  onDismiss: () => void;
  onOpenFullProviders: () => void;
  onNotify: (message: string, level: "info" | "warning" | "error") => void;
}

const API_KEY_PRESETS: ReadonlyArray<{ id: string; label: string; placeholder: string }> = [
  { id: "openai", label: "OpenAI", placeholder: "sk-..." },
  { id: "deepseek", label: "DeepSeek", placeholder: "sk-..." },
  { id: "anthropic", label: "Anthropic", placeholder: "sk-ant-..." },
  { id: "google", label: "Google Gemini", placeholder: "AIza..." },
  { id: "openrouter", label: "OpenRouter", placeholder: "sk-or-..." },
  { id: "moonshotai-cn", label: "Kimi / Moonshot", placeholder: "sk-..." },
  { id: "minimax-cn", label: "MiniMax", placeholder: "eyJ..." }
];

const AGENT_ERRORS: Record<AgentSetupError, string> = {
  install_required: "请先安装接入所需的组件。",
  install_failed: "组件安装失败，请确认网络可访问 npm 后重试。",
  sign_in_required: "请先完成账号登录。",
  sign_in_failed: "登录未完成，请重试或前往配置中心查看详情。",
  check_failed: "无法检查该 Agent 状态，请重试。",
  no_models: "已登录，暂未检测到可用模型，稍后可重试检查。",
  offline: "当前服务处于离线模式，请联网启动后接入。"
};

function isAgentBusy(agent?: ThirdPartyAgentStatus): boolean {
  const phase = agent?.setup?.phase;
  return phase === "installing" || phase === "signing_in" || phase === "checking";
}

function agentProgressText(agent?: ThirdPartyAgentStatus): string {
  switch (agent?.setup?.phase) {
    case "installing":
      return uiText("正在安装接入组件…");
    case "signing_in":
      return uiText("请在弹出的浏览器窗口中完成登录…");
    case "checking":
      return uiText("正在验证账号并拉取可用模型…");
    case "failed":
      return uiText(AGENT_ERRORS[agent.setup.error ?? "check_failed"]);
    case "cancelled":
      return uiText("已取消登录");
    default:
      return "";
  }
}

export function ModelOnboardingStage({
  projectName,
  quotas,
  onModelsReady,
  onDismiss,
  onOpenFullProviders,
  onNotify
}: ModelOnboardingStageProps) {
  const platform = usePlatformCapabilities();
  const ptyUnavailable = Boolean(platform && !platform.pty.available);
  const flowInputId = useId();
  const [providers, setProviders] = useState<ProviderStatusInfo[]>([]);
  const [agents, setAgents] = useState<ThirdPartyAgentStatus[]>([]);
  const [loginFlow, setLoginFlow] = useState<ProviderLoginFlowState | null>(null);
  const [flowInput, setFlowInput] = useState("");
  const [flowSubmitting, setFlowSubmitting] = useState(false);
  const [startingProvider, setStartingProvider] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [activeAgentId, setActiveAgentId] = useState<ThirdPartyAgentId | null>(null);
  const [agentRequesting, setAgentRequesting] = useState(false);
  const [magpieStatus, setMagpieStatus] = useState<MagpieStatusInfo | null>(null);
  const [magpieDrawerOpen, setMagpieDrawerOpen] = useState(false);
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const [apiMode, setApiMode] = useState<"preset" | "custom">("preset");
  const [selectedPreset, setSelectedPreset] = useState<string>("openai");
  const [apiKeyValue, setApiKeyValue] = useState("");
  const [customProviderId, setCustomProviderId] = useState("my-openai");
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customModelId, setCustomModelId] = useState("");
  const [apiKeySaving, setApiKeySaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const readyTriggeredRef = useRef(false);
  const agentPollAbortRef = useRef<AbortController | null>(null);
  const onModelsReadyRef = useRef(onModelsReady);
  onModelsReadyRef.current = onModelsReady;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  useEffect(() => {
    if (ptyUnavailable) {
      setApiKeyOpen(true);
      setApiMode("custom");
    }
  }, [ptyUnavailable]);

  const triggerModelsReady = useCallback(async (sourceLabel: string) => {
    if (readyTriggeredRef.current) return;
    readyTriggeredRef.current = true;
    try {
      const hasModels = await onModelsReadyRef.current();
      if (hasModels) {
        onNotifyRef.current(uiText("已接入 {0}，模型已就绪，现在可以开始对话。", sourceLabel), "info");
      } else {
        readyTriggeredRef.current = false;
        setErrorMsg(uiText("凭据已保存，但暂未检测到可用模型，请检查权限或重试。"));
      }
    } catch {
      readyTriggeredRef.current = false;
      setErrorMsg(uiText("刷新模型目录失败，请重试。"));
    }
  }, []);

  const loadStatuses = useCallback(async () => {
    const [provRes, agentRes, magpieRes] = await Promise.allSettled([
      fetchProviders(false),
      fetchThirdPartyAgents(),
      fetchMagpieStatus()
    ]);
    if (provRes.status === "fulfilled") setProviders(provRes.value.providers);
    if (agentRes.status === "fulfilled") setAgents(agentRes.value.agents);
    if (magpieRes.status === "fulfilled") setMagpieStatus(magpieRes.value.status);
  }, []);

  useEffect(() => {
    void loadStatuses();
    return () => {
      agentPollAbortRef.current?.abort();
    };
  }, [loadStatuses]);

  // Poll OAuth login flow while running / waiting_input (guarded against cancellation/switching)
  useEffect(() => {
    if (!loginFlow || (loginFlow.status !== "running" && loginFlow.status !== "waiting_input")) return;
    let cancelled = false;
    const flowId = loginFlow.flowId;
    const timer = window.setInterval(() => {
      void pollProviderLoginFlow(flowId)
        .then((res) => {
          if (cancelled) return;
          setLoginFlow(res.flow);
          if (res.flow.status === "completed") {
            void triggerModelsReady(res.flow.provider);
          }
        })
        .catch(() => {});
    }, 900);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [loginFlow?.flowId, loginFlow?.status, triggerModelsReady]);

  // Poll third-party ACP agent setup while installing / signing_in / checking
  const anyAgentBusy = agents.some(isAgentBusy);
  useEffect(() => {
    if (!anyAgentBusy || agentRequesting) return;
    let disposed = false;
    let timer = 0;
    const poll = async () => {
      agentPollAbortRef.current?.abort();
      const ctrl = new AbortController();
      agentPollAbortRef.current = ctrl;
      try {
        const res = await fetchThirdPartyAgents(ctrl.signal);
        if (disposed || ctrl.signal.aborted) return;
        setAgents(res.agents);
        const readyAgent = res.agents.find((a) => a.setup?.phase === "ready" && a.models.length > 0);
        if (readyAgent) {
          void triggerModelsReady(readyAgent.id === "antigravity" ? "Google Antigravity" : "Qoder");
          return;
        }
      } catch {
        // retry on next tick
      }
      if (!disposed) timer = window.setTimeout(() => void poll(), 900);
    };
    timer = window.setTimeout(() => void poll(), 900);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      agentPollAbortRef.current?.abort();
    };
  }, [anyAgentBusy, agentRequesting, triggerModelsReady]);

  const providerMap = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const antigravityAgent = agentMap.get("antigravity");
  const qoderAgent = agentMap.get("qoder");

  const handleMagpiePrimary = async () => {
    setErrorMsg("");
    setActiveAgentId(null);
    // Open the guided drawer so users can log in to Qoder or pick specific models to sync.
    setMagpieDrawerOpen((open) => !open);
  };

  const startOAuth = async (providerId: string) => {
    setErrorMsg("");
    setActiveAgentId(null);
    setMagpieDrawerOpen(false);
    setStartingProvider(providerId);
    try {
      if (loginFlow && (loginFlow.status === "running" || loginFlow.status === "waiting_input")) {
        await cancelProviderLoginFlow(loginFlow.flowId).catch(() => {});
      }
      const res = await startProviderLoginFlow(providerId);
      setLoginFlow(res.flow);
      setFlowInput("");
      if (res.flow.status === "completed") {
        await triggerModelsReady(res.flow.provider);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : uiText("启动登录流程失败"));
    } finally {
      setStartingProvider(null);
    }
  };

  const connectThirdParty = async (id: ThirdPartyAgentId) => {
    setErrorMsg("");
    setActiveAgentId(id);
    setAgentRequesting(true);
    try {
      const current = agentMap.get(id);
      const action: AgentSetupAction =
        current?.setup?.phase === "ready" && current.models.length > 0 ? "check" : "connect";
      const res = await updateThirdPartyAgent(id, action);
      setAgents(res.agents);
      const updated = res.agents.find((a) => a.id === id);
      if (updated?.setup?.phase === "ready" && updated.models.length > 0) {
        await triggerModelsReady(id === "antigravity" ? "Google Antigravity" : "Qoder");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : uiText("接入第三方 Agent 失败"));
    } finally {
      setAgentRequesting(false);
    }
  };

  const cancelThirdParty = async (id: ThirdPartyAgentId) => {
    setAgentRequesting(true);
    try {
      const res = await updateThirdPartyAgent(id, "cancel");
      setAgents(res.agents);
    } catch {
      // ignore cancel errors
    } finally {
      setAgentRequesting(false);
    }
  };

  const handleSaveApiKey = async (e: Event) => {
    e.preventDefault();
    if (apiKeySaving) return;
    setErrorMsg("");

    if (apiMode === "preset") {
      if (ptyUnavailable) {
        setErrorMsg(uiText("当前环境缺少 PTY 终端后端，请切换至「自定义 OpenAI 兼容地址」或接入第三方 Agent。"));
        return;
      }
      const key = apiKeyValue.trim();
      if (!key) {
        setErrorMsg(uiText("请输入有效的 API Key"));
        return;
      }
      setApiKeySaving(true);
      try {
        await saveProviderApiKey(selectedPreset, key);
        setApiKeyValue("");
        const label = API_KEY_PRESETS.find((p) => p.id === selectedPreset)?.label ?? selectedPreset;
        await triggerModelsReady(label);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : uiText("保存 API Key 失败"));
      } finally {
        setApiKeySaving(false);
      }
      return;
    }

    const provId = customProviderId.trim();
    const baseUrl = customBaseUrl.trim();
    const key = apiKeyValue.trim();
    const modelId = customModelId.trim();
    if (!provId || !baseUrl || !modelId) {
      setErrorMsg(uiText("请填写供应商标识、Base URL 与至少一个模型 ID"));
      return;
    }
    setApiKeySaving(true);
    try {
      await upsertCustomProviderApi(provId, {
        baseUrl,
        api: "openai-completions",
        apiKey: key || undefined,
        models: [{ id: modelId, name: modelId }]
      });
      setApiKeyValue("");
      await triggerModelsReady(provId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : uiText("保存自定义接口失败"));
    } finally {
      setApiKeySaving(false);
    }
  };

  const activeAgent = activeAgentId ? agentMap.get(activeAgentId) : undefined;
  const activeAgentBusy = isAgentBusy(activeAgent);
  const activeAgentMsg = agentProgressText(activeAgent);
  const codexProvider = providerMap.get("openai-codex");
  const claudeProvider = providerMap.get("anthropic");
  const copilotProvider = providerMap.get("github-copilot");
  const hasLocalCodexCli = Boolean(
    quotas &&
    [...quotas.live, ...quotas.localOnly].some((entry) => entry.providerId === "openai-codex")
  );
  const activePreset = API_KEY_PRESETS.find((p) => p.id === selectedPreset) ?? API_KEY_PRESETS[0]!;

  return (
    <section class="onboard-stage" aria-labelledby="onboard-title">
      <div class="onboard-head">
        <div class="onboard-title-wrap">
          <span class="onboard-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M2.5 4.25h11M5.75 4.25v6.85c0 .9-.35 1.65-1.15 2.15M10.25 4.25v6.65c0 1.25.55 1.85 1.55 1.85.45 0 .85-.12 1.15-.32" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <div>
            <h1 id="onboard-title" class="onboard-title">{uiText("连接你的第一个 AI 模型")}</h1>
            <p class="onboard-sub">
              {uiText("选择任一你已有额度的账号直接登录，连上即可在「{0}」开始对话。", projectName)}
            </p>
          </div>
        </div>
        <button type="button" class="btn-ghost-sm onboard-skip-btn" onClick={onDismiss}>
          {uiText("稍后配置")}
        </button>
      </div>

      {errorMsg ? (
        <div class="onboard-alert" role="alert">
          <span>{errorMsg}</span>
        </div>
      ) : null}

      {ptyUnavailable ? (
        <div class="onboard-notice" role="status">
          <span>
            {uiText("当前环境未检测到交互终端后端（PTY），网页 OAuth 与内置 Key 登录暂不可用；你仍可直接接入 Google Antigravity、Qoder，或在下方添加自定义 OpenAI 兼容接口。")}
          </span>
        </div>
      ) : null}

      <div class="onboard-section-label">{uiText("直接用现有订阅或账号登录（免 API Key）")}</div>

      <div class="onboard-grid">
        {/* Card 1: OpenAI Codex (ChatGPT Plus / Pro) */}
        <article class={`onboard-card${loginFlow?.provider === "openai-codex" ? " is-active" : ""}`}>
          <div class="onboard-card-top">
            <span class="onboard-card-icon" aria-hidden="true"><BoltIcon size={15} /></span>
            <div class="onboard-card-meta">
              <div class="onboard-card-name-row">
                <h2 class="onboard-card-name">OpenAI (Codex)</h2>
                {codexProvider?.status === "ready" ? (
                  <span class="onboard-badge is-ready"><CheckIcon size={10} />{uiText("已连接")}</span>
                ) : hasLocalCodexCli ? (
                  <span class="onboard-badge is-detected">{uiText("检测到 Codex 订阅")}</span>
                ) : null}
              </div>
              <p class="onboard-card-desc">
                {hasLocalCodexCli
                  ? uiText("已检测到本机 Codex 订阅，点击授权给 Pi 即可使用")
                  : uiText("使用 ChatGPT Plus / Pro 订阅额度，一键浏览器授权")}
              </p>
            </div>
          </div>
          <div class="onboard-card-foot">
            <button
              type="button"
              class="btn-primary-sm onboard-connect-btn"
              disabled={startingProvider !== null || ptyUnavailable}
              onClick={() => void startOAuth("openai-codex")}
            >
              {startingProvider === "openai-codex" ? uiText("启动中…") : uiText("登录账号")}
            </button>
          </div>
        </article>

        {/* Card 2: Google Antigravity */}
        <article class={`onboard-card${activeAgentId === "antigravity" ? " is-active" : ""}`}>
          <div class="onboard-card-top">
            <span class="onboard-card-icon" aria-hidden="true"><SparklesIcon size={15} /></span>
            <div class="onboard-card-meta">
              <div class="onboard-card-name-row">
                <h2 class="onboard-card-name">Google Antigravity</h2>
                {antigravityAgent?.setup?.phase === "ready" && antigravityAgent.models.length > 0 ? (
                  <span class="onboard-badge is-ready"><CheckIcon size={10} />{uiText("已连接")}</span>
                ) : antigravityAgent?.extensionInstalled ? (
                  <span class="onboard-badge is-detected">{uiText("组件已安装")}</span>
                ) : null}
              </div>
              <p class="onboard-card-desc">{uiText("用 Google 账号直接使用 Gemini 等可用额度模型")}</p>
            </div>
          </div>
          <div class="onboard-card-foot">
            <button
              type="button"
              class="onboard-btn-secondary onboard-connect-btn"
              disabled={agentRequesting || isAgentBusy(antigravityAgent)}
              onClick={() => void connectThirdParty("antigravity")}
            >
              {isAgentBusy(antigravityAgent)
                ? uiText("接入中…")
                : antigravityAgent?.extensionInstalled && antigravityAgent?.cliInstalled !== false
                  ? uiText("登录账号")
                  : uiText("一键接入")}
            </button>
          </div>
        </article>

        {/* Card 3: Qoder / Magpie */}
        <article class={`onboard-card${activeAgentId === "qoder" || magpieDrawerOpen ? " is-active" : ""}`}>
          <div class="onboard-card-top">
            <span class="onboard-card-icon" aria-hidden="true"><TerminalIcon size={15} /></span>
            <div class="onboard-card-meta">
              <div class="onboard-card-name-row">
                <h2 class="onboard-card-name">{uiText("Qoder / Magpie")}</h2>
                {magpieStatus?.configured ? (
                  <span class="onboard-badge is-ready"><CheckIcon size={10} />{uiText("Magpie 已接入")}</span>
                ) : magpieStatus?.running && magpieStatus.modelCount > 0 ? (
                  <span class="onboard-badge is-detected">{uiText("检测到 Magpie · {0} 个模型", magpieStatus.modelCount)}</span>
                ) : qoderAgent?.setup?.phase === "ready" && qoderAgent.models.length > 0 ? (
                  <span class="onboard-badge is-ready"><CheckIcon size={10} />{uiText("ACP 已连接")}</span>
                ) : magpieStatus?.installed ? (
                  <span class="onboard-badge is-detected">{uiText("本机已装 Magpie")}</span>
                ) : qoderAgent?.cliInstalled ? (
                  <span class="onboard-badge is-detected">{uiText("本机已装 Qoder")}</span>
                ) : null}
              </div>
              <p class="onboard-card-desc">
                {magpieStatus?.running && magpieStatus.hasQoderModels
                  ? uiText("已检测到本机 Magpie 与 Qoder 模型，点击即可挑选并一键配置到 Pi")
                  : uiText("推荐通过 Magpie 直连 Qoder 等订阅（支持 TPS 与原生工具），也保留官方 ACP")}
              </p>
            </div>
          </div>
          <div class="onboard-card-foot onboard-card-foot-dual">
            <button
              type="button"
              class="btn-primary-sm"
              onClick={() => void handleMagpiePrimary()}
            >
              {magpieStatus?.running && magpieStatus.modelCount > 0 && !magpieStatus.configured
                ? uiText("选择并配置")
                : uiText("Magpie 直连")}
            </button>
            <button
              type="button"
              class="onboard-btn-secondary"
              disabled={agentRequesting || isAgentBusy(qoderAgent)}
              onClick={() => {
                setMagpieDrawerOpen(false);
                void connectThirdParty("qoder");
              }}
            >
              {isAgentBusy(qoderAgent) ? uiText("接入中…") : uiText("ACP 备选")}
            </button>
          </div>
        </article>

        {/* Card 4: Claude / GitHub Copilot */}
        <article class={`onboard-card${loginFlow?.provider === "anthropic" || loginFlow?.provider === "github-copilot" ? " is-active" : ""}`}>
          <div class="onboard-card-top">
            <span class="onboard-card-icon" aria-hidden="true"><KeyIcon size={15} /></span>
            <div class="onboard-card-meta">
              <div class="onboard-card-name-row">
                <h2 class="onboard-card-name">{uiText("Claude / Copilot")}</h2>
                {claudeProvider?.status === "ready" || copilotProvider?.status === "ready" ? (
                  <span class="onboard-badge is-ready"><CheckIcon size={10} />{uiText("已连接")}</span>
                ) : null}
              </div>
              <p class="onboard-card-desc">{uiText("使用 Claude Pro/Max 或 GitHub Copilot 订阅额度")}</p>
            </div>
          </div>
          <div class="onboard-card-foot onboard-card-foot-dual">
            <button
              type="button"
              class="onboard-btn-secondary"
              disabled={startingProvider !== null || ptyUnavailable}
              onClick={() => void startOAuth("anthropic")}
            >
              {startingProvider === "anthropic" ? uiText("启动中…") : "Claude"}
            </button>
            <button
              type="button"
              class="onboard-btn-secondary"
              disabled={startingProvider !== null || ptyUnavailable}
              onClick={() => void startOAuth("github-copilot")}
            >
              {startingProvider === "github-copilot" ? uiText("启动中…") : "Copilot"}
            </button>
          </div>
        </article>
      </div>

      {/* Inline OAuth Login Flow Drawer (no context switch) */}
      {loginFlow ? (
        <div
          class="onboard-flow-panel"
          role="region"
          aria-label={uiText("正在连接 {0}", loginFlow.provider)}
          aria-live="polite"
        >
          <div class="onboard-flow-head">
            <strong>
              {uiText("正在连接 {0}", loginFlow.provider)}
              {loginFlow.status === "waiting_input" ? ` · ${uiText("等待完成授权")}` : ""}
            </strong>
            {loginFlow.status === "running" || loginFlow.status === "waiting_input" ? (
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={async () => {
                  await cancelProviderLoginFlow(loginFlow.flowId).catch(() => {});
                  setLoginFlow(null);
                }}
              >
                {uiText("取消")}
              </button>
            ) : (
              <button type="button" class="btn-ghost-sm" onClick={() => setLoginFlow(null)}>
                {uiText("关闭")}
              </button>
            )}
          </div>

          {loginFlow.authUrl ? (
            <div class="onboard-flow-actions">
              <a
                href={loginFlow.authUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="btn-primary-sm onboard-auth-link"
              >
                <span>{uiText("在浏览器打开授权页面")}</span>
                <ExternalLinkIcon size={12} />
              </a>
              {loginFlow.deviceCode ? (
                <button
                  type="button"
                  class="onboard-btn-secondary"
                  onClick={() => {
                    void navigator.clipboard?.writeText(loginFlow.deviceCode || "")
                      .then(() => {
                        setCopiedCode(true);
                        window.setTimeout(() => setCopiedCode(false), 1600);
                      })
                      .catch(() => {});
                  }}
                >
                  <CopyIcon size={12} />
                  <span>{uiText("验证码")} {loginFlow.deviceCode} {copiedCode ? "✓" : ""}</span>
                </button>
              ) : null}
            </div>
          ) : !loginFlow.promptMessage ? (
            <p class="onboard-flow-hint">{uiText("正在准备授权链接，请稍候…")}</p>
          ) : null}

          {loginFlow.promptMessage && (loginFlow.status === "running" || loginFlow.status === "waiting_input") ? (
            <form
              class="onboard-flow-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (flowSubmitting) return;
                setFlowSubmitting(true);
                try {
                  const res = await submitProviderLoginInput(loginFlow.flowId, flowInput);
                  setLoginFlow(res.flow);
                  setFlowInput("");
                  if (res.flow.status === "completed") {
                    await triggerModelsReady(res.flow.provider);
                  }
                } catch (err) {
                  setErrorMsg(err instanceof Error ? err.message : uiText("提交授权信息失败"));
                } finally {
                  setFlowSubmitting(false);
                }
              }}
            >
              <label class="onboard-flow-prompt" htmlFor={flowInputId}>{loginFlow.promptMessage}</label>
              <div class="onboard-flow-input-row">
                <input
                  id={flowInputId}
                  type={loginFlow.maskInput ? "password" : "text"}
                  class="onboard-input is-mono"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck={false}
                  value={flowInput}
                  onInput={(e) => setFlowInput(e.currentTarget.value)}
                />
                <button type="submit" class="btn-primary-sm" disabled={flowSubmitting}>
                  {flowSubmitting ? uiText("提交中…") : uiText("提交")}
                </button>
              </div>
            </form>
          ) : null}

          {loginFlow.error ? <p class="onboard-flow-error" role="alert">{loginFlow.error}</p> : null}
        </div>
      ) : null}

      {/* Inline Magpie Guided Setup Drawer */}
      {magpieDrawerOpen ? (
        <div class="onboard-flow-panel" role="region" aria-label={uiText("Magpie 接入引导")}>
          <MagpieGatewayCard
            variant="onboarding"
            initialStatus={magpieStatus}
            onStatusChange={setMagpieStatus}
            onClose={() => setMagpieDrawerOpen(false)}
            onNotify={onNotify}
            onSynced={async () => {
              await triggerModelsReady("Magpie");
            }}
          />
        </div>
      ) : null}

      {/* Inline Third-Party Agent Progress Drawer */}
      {activeAgentId && activeAgent && activeAgentMsg ? (
        <div
          class={`onboard-flow-panel${activeAgent.setup?.phase === "failed" ? " is-error" : ""}`}
          role={activeAgent.setup?.phase === "failed" ? "alert" : "status"}
          aria-live="polite"
        >
          <div class="onboard-flow-head">
            <strong>{activeAgentId === "antigravity" ? "Google Antigravity" : "Qoder"}</strong>
            {activeAgentBusy ? (
              <button type="button" class="btn-ghost-sm" onClick={() => void cancelThirdParty(activeAgentId)}>
                {uiText("取消")}
              </button>
            ) : (
              <button type="button" class="btn-ghost-sm" onClick={() => setActiveAgentId(null)}>
                {uiText("关闭")}
              </button>
            )}
          </div>
          <p class="onboard-flow-hint">{activeAgentMsg}</p>
        </div>
      ) : null}

      {/* Compact Collapsible API Key / Custom Base URL Section */}
      <div class={`onboard-apikey-box${apiKeyOpen ? " is-open" : ""}`}>
        <button
          type="button"
          class="onboard-apikey-toggle"
          aria-expanded={apiKeyOpen}
          onClick={() => {
            setApiKeyOpen((v) => {
              if (v) setApiKeyValue("");
              return !v;
            });
          }}
        >
          <span class="onboard-apikey-toggle-left">
            <KeyIcon size={14} />
            <span>{uiText("使用 API Key 或自定义接口（OpenAI / DeepSeek / OpenRouter …）")}</span>
          </span>
          {apiKeyOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
        </button>

        {apiKeyOpen ? (
          <form class="onboard-apikey-form" onSubmit={(e) => void handleSaveApiKey(e)}>
            <div class="onboard-preset-chips" role="group" aria-label={uiText("选择 API 供应商")}>
              {API_KEY_PRESETS.map((preset) => {
                const selected = apiMode === "preset" && selectedPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={ptyUnavailable}
                    aria-pressed={selected}
                    class={`onboard-chip${selected ? " is-selected" : ""}`}
                    onClick={() => {
                      setApiMode("preset");
                      setSelectedPreset(preset.id);
                      setApiKeyValue("");
                      setErrorMsg("");
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={apiMode === "custom"}
                class={`onboard-chip${apiMode === "custom" ? " is-selected" : ""}`}
                onClick={() => {
                  setApiMode("custom");
                  setApiKeyValue("");
                  setErrorMsg("");
                }}
              >
                {uiText("自定义 OpenAI 兼容地址")}
              </button>
            </div>

            {apiMode === "preset" ? (
              <div class="onboard-flow-input-row">
                <input
                  type="password"
                  class="onboard-input is-mono"
                  autocomplete="off"
                  spellcheck={false}
                  aria-label={uiText("粘贴 {0} API Key（{1}）", activePreset.label, activePreset.placeholder)}
                  placeholder={uiText("粘贴 {0} API Key（{1}）", activePreset.label, activePreset.placeholder)}
                  value={apiKeyValue}
                  onInput={(e) => setApiKeyValue(e.currentTarget.value)}
                />
                <button type="submit" class="btn-primary-sm" disabled={apiKeySaving || !apiKeyValue.trim()}>
                  {apiKeySaving ? uiText("保存中…") : uiText("保存并启用")}
                </button>
              </div>
            ) : (
              <div class="onboard-custom-fields">
                <div class="onboard-custom-row">
                  <input
                    type="text"
                    class="onboard-input is-mono"
                    aria-label={uiText("供应商标识（如 my-openai）")}
                    placeholder={uiText("供应商标识（如 my-openai）")}
                    value={customProviderId}
                    onInput={(e) => setCustomProviderId(e.currentTarget.value)}
                  />
                  <input
                    type="text"
                    class="onboard-input is-mono"
                    aria-label={uiText("模型 ID（如 gpt-4o / deepseek-chat）")}
                    placeholder={uiText("模型 ID（如 gpt-4o / deepseek-chat）")}
                    value={customModelId}
                    onInput={(e) => setCustomModelId(e.currentTarget.value)}
                  />
                </div>
                <div class="onboard-flow-input-row">
                  <input
                    type="url"
                    class="onboard-input is-mono"
                    aria-label="Base URL"
                    placeholder="https://api.example.com/v1"
                    value={customBaseUrl}
                    onInput={(e) => setCustomBaseUrl(e.currentTarget.value)}
                  />
                  <input
                    type="password"
                    class="onboard-input is-mono"
                    autocomplete="off"
                    spellcheck={false}
                    aria-label={uiText("API Key（本地无鉴权可留空）")}
                    placeholder={uiText("API Key（本地无鉴权可留空）")}
                    value={apiKeyValue}
                    onInput={(e) => setApiKeyValue(e.currentTarget.value)}
                  />
                  <button
                    type="submit"
                    class="btn-primary-sm"
                    disabled={apiKeySaving || !customProviderId.trim() || !customBaseUrl.trim() || !customModelId.trim()}
                  >
                    {apiKeySaving ? uiText("保存中…") : uiText("保存并启用")}
                  </button>
                </div>
              </div>
            )}
          </form>
        ) : null}
      </div>

      <div class="onboard-footer">
        <span class="onboard-footer-note">{uiText("任一方式接入后将自动切换至对话工作区")}</span>
        <button type="button" class="onboard-more-link" onClick={onOpenFullProviders}>
          {uiText("查看全部供应商与 models.json 设置")}
        </button>
      </div>
    </section>
  );
}
