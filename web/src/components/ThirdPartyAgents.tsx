import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type {
  AcpPermissionMode,
  AcpPermissionOverride,
  AcpPermissionsSettings,
  AgentSetupAction,
  AgentSetupError,
  ThirdPartyAgentId,
  ThirdPartyAgentStatus
} from "@shared/types";
import { fetchThirdPartyAgents, updateAcpPermissions, updateThirdPartyAgent } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CheckIcon, RefreshIcon, ShieldIcon, SparklesIcon, TerminalIcon } from "./Icons";
import { Select } from "./Select";

const names = { antigravity: "Google Antigravity", qoder: "Qoder 国际版" } as const;
const BUILTIN_PROVIDER_IDS = new Set(["antigravity-acp", "qoder-acp"]);

const ACP_MODE_OPTIONS: ReadonlyArray<{ value: AcpPermissionMode; label: string; hint: string }> = [
  {
    value: "ask",
    label: "每次确认（默认）",
    hint: "ACP Agent 调用工具时弹出确认横幅；弹窗内也可一键本会话或永久免确认。"
  },
  {
    value: "auto_edit",
    label: "自动放行文件编辑",
    hint: "支持的 ACP Agent 自动同意工作区文件编辑，Shell 等高风险操作仍会确认。"
  },
  {
    value: "auto",
    label: "智能自动放行",
    hint: "常规安全操作自动放行，仅高风险操作弹窗询问（不支持细分档位的 Agent 按自动编辑或确认执行）。"
  },
  {
    value: "allow_all",
    label: "全部自动放行（免弹窗）",
    hint: "对所有已接通及未来扩展的 ACP Agent 自动放行工具权限，不再频繁弹窗（只读受限模式仍会被拦截）。"
  }
];

const errors: Record<AgentSetupError, string> = {
  install_required: "请先安装接入所需的组件。",
  install_failed: "组件安装失败。请确认 npm 可以联网后重试。",
  sign_in_required: "请连接账号后再检查模型。",
  sign_in_failed: "授权未完成。请重试，或在 Pi 终端使用 /login 完成登录。",
  check_failed: "无法检查 Agent。请确认组件可运行后重试。",
  no_models: "已连接账号，Pi 暂未读到可用模型。稍后可重新检查。",
  offline: "当前服务处于离线模式。请以联网模式启动 Pi Studio 后接入。"
};

function isRunning(agent: ThirdPartyAgentStatus): boolean {
  const phase = agent.setup?.phase;
  return phase === "installing" || phase === "signing_in" || phase === "checking";
}

function statusText(agent: ThirdPartyAgentStatus): string {
  switch (agent.setup?.phase) {
    case "installing": return "正在安装组件…";
    case "checking": return "正在检查账号和模型…";
    case "signing_in": return "请在系统浏览器完成官方登录。";
    case "cancelled": return "已取消";
    case "failed": return errors[agent.setup.error ?? "check_failed"];
    case "ready":
      if (agent.models.length) return "已连接";
  }
  if (!agent.extensionInstalled || agent.cliInstalled === false) return "待安装";
  return "待检查";
}

function modeLabel(mode: AcpPermissionMode): string {
  return uiText(ACP_MODE_OPTIONS.find((item) => item.value === mode)?.label ?? "每次确认（默认）");
}

interface Props {
  onModelsReady: () => void;
  onOpenModels: () => void;
}

export function ThirdPartyAgents({ onModelsReady, onOpenModels }: Props) {
  const [agents, setAgents] = useState<ThirdPartyAgentStatus[]>([]);
  const [acpPermissions, setAcpPermissions] = useState<AcpPermissionsSettings>({ defaultMode: "ask", providers: {} });
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [savedTarget, setSavedTarget] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const readyAgents = useRef(new Set<ThirdPartyAgentId>());
  const savedTimer = useRef<number | null>(null);
  const running = agents.some(isRunning);

  useEffect(() => () => {
    if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
  }, []);

  const load = useCallback(async (update?: { id: ThirdPartyAgentId; action: AgentSetupAction | "cancel" }) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const payload = update
        ? await updateThirdPartyAgent(update.id, update.action, controller.signal)
        : await fetchThirdPartyAgents(controller.signal);
      if (controller.signal.aborted) return;
      setAgents(payload.agents);
      if (payload.acpPermissions) setAcpPermissions(payload.acpPermissions);
      setError("");
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : uiText("读取 Agent 状态失败"));
    }
  }, []);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  useEffect(() => {
    if (!running || requesting) return;
    let disposed = false;
    let timer: number;
    const poll = async () => {
      await load();
      if (!disposed) timer = window.setTimeout(poll, 900);
    };
    timer = window.setTimeout(poll, 900);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [load, running, requesting]);

  useEffect(() => {
    const ready = new Set(agents.filter((agent) => agent.setup?.phase === "ready" && agent.models.length).map((agent) => agent.id));
    const added = [...ready].some((id) => !readyAgents.current.has(id));
    readyAgents.current = ready;
    if (added) onModelsReady();
  }, [agents, onModelsReady]);

  const run = async (id: ThirdPartyAgentId, action: AgentSetupAction | "cancel") => {
    setRequesting(true);
    await load({ id, action });
    setRequesting(false);
  };

  const saveAcpPermission = async (
    targetKey: string,
    update: { defaultMode?: AcpPermissionMode; providerId?: string; mode?: AcpPermissionOverride | null }
  ) => {
    setSavingTarget(targetKey);
    setSavedTarget(null);
    try {
      const payload = await updateAcpPermissions(update);
      setAgents(payload.agents);
      setAcpPermissions(payload.acpPermissions);
      setError("");
      setSavedTarget(targetKey);
      if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSavedTarget(null), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("保存 ACP 权限设置失败"));
    } finally {
      setSavingTarget(null);
    }
  };

  const defaultOption = ACP_MODE_OPTIONS.find((item) => item.value === acpPermissions.defaultMode) ?? ACP_MODE_OPTIONS[0]!;
  const extraProviders = Object.entries(acpPermissions.providers).filter(([providerId]) => !BUILTIN_PROVIDER_IDS.has(providerId));

  return (
    <div class="settings-stack">
      {error ? (
        <div class="agent-setup-error">
          <p role="alert">{error}</p>
          <button type="button" class="btn-secondary" onClick={() => void load()}>{uiText("重新读取")}</button>
        </div>
      ) : null}

      <section class="settings-card agent-setup-card" aria-labelledby="acp-universal-permissions">
        <div class="agent-setup-head">
          <span class="agent-setup-icon"><ShieldIcon size={18} /></span>
          <div class="agent-setup-identity">
            <h3 id="acp-universal-permissions">{uiText("通用 ACP 工具权限策略")}</h3>
            <p>{uiText("统一适用于 Google Antigravity、Qoder 及后续新增的所有 ACP Agent；未单独覆写的 Agent 默认沿用此处策略。")}</p>
          </div>
        </div>
        <div class="agent-setup-setting">
          <div class="agent-setup-setting-row">
            <label class="agent-setup-setting-label" htmlFor="acp-default-permission-mode">
              {uiText("所有 ACP Agent 默认策略")}
            </label>
            <div class="agent-setup-setting-control">
              <Select
                id="acp-default-permission-mode"
                label={uiText("所有 ACP Agent 默认策略")}
                value={acpPermissions.defaultMode}
                disabled={savingTarget !== null}
                options={ACP_MODE_OPTIONS.map((opt) => ({ value: opt.value, label: uiText(opt.label) }))}
                onChange={(next) => void saveAcpPermission("default", { defaultMode: next })}
              />
              {savedTarget === "default" ? (
                <span class="agent-setup-saved" role="status">{uiText("已保存，下一轮立即生效")}</span>
              ) : null}
            </div>
          </div>
          <p class="agent-setup-setting-hint">{uiText(defaultOption.hint)}</p>
        </div>

        {extraProviders.length > 0 ? (
          <div class="agent-setup-setting">
            <span class="agent-setup-setting-label">{uiText("其他已记住的 ACP Agent 独立覆写")}</span>
            {extraProviders.map(([providerId, mode]) => (
              <div class="agent-setup-setting-row" key={providerId}>
                <code class="agent-setup-provider-tag">{providerId}</code>
                <div class="agent-setup-setting-control">
                  <Select
                    id={`acp-provider-mode-${providerId}`}
                    label={uiText("{0} 工具权限模式", providerId)}
                    value={mode}
                    disabled={savingTarget !== null}
                    options={[
                      { value: "inherit" as AcpPermissionOverride, label: uiText("恢复跟随通用设置") },
                      ...ACP_MODE_OPTIONS.map((opt) => ({ value: opt.value as AcpPermissionOverride, label: uiText(opt.label) }))
                    ]}
                    onChange={(next) => void saveAcpPermission(providerId, { providerId, mode: next })}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      {!agents.length && !error ? <p class="wb-empty-note" role="status">{uiText("正在读取 Agent 状态…")}</p> : null}
      {agents.map((agent) => {
        const name = uiText(names[agent.id]);
        const pending = isRunning(agent);
        const installed = agent.extensionInstalled && agent.cliInstalled !== false;
        const ready = agent.setup?.phase === "ready" && agent.models.length > 0;
        const status = uiText(statusText(agent));
        const providerId = agent.providerId ?? (agent.id === "antigravity" ? "antigravity-acp" : "qoder-acp");
        const overrideMode: AcpPermissionOverride = agent.acpPermissionMode ?? "inherit";
        const effectiveMode: AcpPermissionMode = agent.effectiveAcpPermissionMode ?? acpPermissions.defaultMode;
        const effectiveHint = (ACP_MODE_OPTIONS.find((item) => item.value === effectiveMode) ?? ACP_MODE_OPTIONS[0]!).hint;
        const selectId = `${agent.id}-permission-mode`;
        return (
          <section class="settings-card agent-setup-card" key={agent.id} aria-labelledby={`agent-setup-${agent.id}`}>
            <div class="agent-setup-head">
              <span class="agent-setup-icon">{agent.id === "antigravity" ? <SparklesIcon size={18} /> : <TerminalIcon size={18} />}</span>
              <div class="agent-setup-identity">
                <h3 id={`agent-setup-${agent.id}`}>{name}</h3>
                <p>{uiText(agent.id === "antigravity" ? "通过 Google 官方 ACP 使用账号可用的 Gemini 模型。" : "使用官方 Qoder CLI 和国际版账号 Credits。")}</p>
              </div>
            </div>
            <p class={`agent-setup-status${ready ? " is-ready" : ""}${agent.setup?.phase === "failed" ? " is-error" : ""}`} role="status">
              {ready ? <CheckIcon /> : null}{status}
            </p>
            {ready ? (
              <details class="agent-setup-models">
                <summary>{uiText("{0} 个可用模型", agent.models.length)}</summary>
                <ul>{agent.models.map((model) => <li key={model.id}>{model.name}</li>)}</ul>
              </details>
            ) : null}
            <div class="agent-setup-setting">
              <div class="agent-setup-setting-row">
                <label class="agent-setup-setting-label" htmlFor={selectId}>
                  {uiText("工具权限模式")}
                </label>
                <div class="agent-setup-setting-control">
                  <Select
                    id={selectId}
                    label={uiText("{0} 工具权限模式", name)}
                    value={overrideMode}
                    disabled={savingTarget !== null}
                    options={[
                      { value: "inherit" as AcpPermissionOverride, label: uiText("跟随通用设置（{0}）", modeLabel(acpPermissions.defaultMode)) },
                      ...ACP_MODE_OPTIONS.map((opt) => ({ value: opt.value as AcpPermissionOverride, label: uiText(opt.label) }))
                    ]}
                    onChange={(next) => void saveAcpPermission(providerId, { providerId, mode: next })}
                  />
                  {savedTarget === providerId ? (
                    <span class="agent-setup-saved" role="status">{uiText("已保存，下一轮立即生效")}</span>
                  ) : null}
                </div>
              </div>
              <p class="agent-setup-setting-hint">{uiText(effectiveHint)}</p>
            </div>
            <div class="agent-setup-actions">
              {pending ? (
                <button type="button" class="btn-secondary" disabled={requesting} onClick={() => void run(agent.id, "cancel")}>
                  {uiText("取消接入")}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    class="btn-primary"
                    disabled={requesting || running}
                    onClick={() => ready ? onOpenModels() : void run(agent.id, "connect")}
                  >
                    {uiText(ready ? "打开模型管理" : installed ? "连接账号" : "安装并连接")}
                  </button>
                  {installed ? (
                    <button type="button" class="btn-secondary" disabled={requesting || running} onClick={() => void run(agent.id, "check")}>
                      <RefreshIcon /> {uiText("检查模型")}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
