import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { AgentSetupAction, AgentSetupError, ThirdPartyAgentId, ThirdPartyAgentStatus } from "@shared/types";
import { fetchThirdPartyAgents, updateThirdPartyAgent } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CheckIcon, RefreshIcon, SparklesIcon, TerminalIcon } from "./Icons";

const names = { antigravity: "Google Antigravity", qoder: "Qoder 国际版" } as const;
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

interface Props {
  onModelsReady: () => void;
  onOpenModels: () => void;
}

export function ThirdPartyAgents({ onModelsReady, onOpenModels }: Props) {
  const [agents, setAgents] = useState<ThirdPartyAgentStatus[]>([]);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const readyAgents = useRef(new Set<ThirdPartyAgentId>());
  const running = agents.some(isRunning);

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

  return (
    <div class="settings-stack">
      {error ? (
        <div class="agent-setup-error">
          <p role="alert">{error}</p>
          <button type="button" class="btn-secondary" onClick={() => void load()}>{uiText("重新读取")}</button>
        </div>
      ) : null}
      {!agents.length && !error ? <p class="wb-empty-note" role="status">{uiText("正在读取 Agent 状态…")}</p> : null}
      {agents.map((agent) => {
        const name = uiText(names[agent.id]);
        const pending = isRunning(agent);
        const installed = agent.extensionInstalled && agent.cliInstalled !== false;
        const ready = agent.setup?.phase === "ready" && agent.models.length > 0;
        const status = uiText(statusText(agent));
        return (
          <section class="settings-card agent-setup-card" key={agent.id} aria-labelledby={`agent-setup-${agent.id}`}>
            <div class="agent-setup-head">
              <span class="agent-setup-icon">{agent.id === "antigravity" ? <SparklesIcon size={18} /> : <TerminalIcon size={18} />}</span>
              <div class="agent-setup-identity">
                <h3 id={`agent-setup-${agent.id}`}>{name}</h3>
                <p>{uiText(agent.id === "antigravity" ? "通过 Google 官方 ACP 使用账号可用的 Gemini 模型，敏感操作按普通模式审批。" : "使用官方 Qoder CLI 和国际版账号 Credits。")}</p>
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
