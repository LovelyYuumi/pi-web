import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { managedAcpProviders } from "@shared/acp-agents";
import type { AcpPermissionsSettings, AgentSetupAction, AgentSetupError, ThirdPartyAgentId, ThirdPartyAgentStatus } from "@shared/types";
import { fetchThirdPartyAgents, updateThirdPartyAgent } from "../lib/api";
import { uiText } from "../lib/i18n";
import { RefreshIcon } from "./Icons";

export const agentNames = { antigravity: "Google Antigravity", qoder: "Qoder 国际版" } as const;
export function agentProviderId(agent: ThirdPartyAgentStatus): string {
  return agent.providerId ?? managedAcpProviders[agent.id];
}

const errors: Record<AgentSetupError, string> = {
  install_required: "请先安装接入所需的组件。",
  install_failed: "组件安装失败。请确认 npm 可以联网后重试。",
  sign_in_required: "请连接账号后再检查模型。",
  sign_in_failed: "授权未完成。请重试，或在 Pi 终端使用 /login 完成登录。",
  check_failed: "无法检查 Agent。请确认组件可运行后重试。",
  no_models: "已连接账号，Pi 暂未读到可用模型。稍后可重新检查。",
  offline: "当前服务处于离线模式。请以联网模式启动 Pi Studio 后接入。"
};

export function isAgentRunning(agent: ThirdPartyAgentStatus): boolean {
  const phase = agent.setup?.phase;
  return phase === "installing" || phase === "signing_in" || phase === "checking";
}

export function agentStatusText(agent: ThirdPartyAgentStatus): string {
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

export function useAgentConnections(onModelsReady: () => void, active = true) {
  const [agents, setAgents] = useState<ThirdPartyAgentStatus[]>([]);
  const [acpPermissions, setAcpPermissions] = useState<AcpPermissionsSettings>({ defaultMode: "ask", providers: {} });
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const readyAgents = useRef(new Set<ThirdPartyAgentId>());
  const running = agents.some(isAgentRunning);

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
    if (!active) return;
    void load();
    return () => request.current?.abort();
  }, [load, active]);

  useEffect(() => {
    if (!active || !running || requesting) return;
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
  }, [load, running, requesting, active]);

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

  return { agents, setAgents, acpPermissions, setAcpPermissions, requesting, error, setError, running, load, run };
}

export function AgentConnectionActions({ agent, connection, ready, onOpenModels, className = "agent-setup-actions" }: {
  agent: ThirdPartyAgentStatus;
  connection: ReturnType<typeof useAgentConnections>;
  ready: boolean;
  onOpenModels: () => void;
  className?: string;
}) {
  const pending = isAgentRunning(agent);
  const installed = agent.extensionInstalled && agent.cliInstalled !== false;
  return (
    <div class={className}>
      {pending ? (
        <button type="button" class="btn-secondary" disabled={connection.requesting} onClick={() => void connection.run(agent.id, "cancel")}>
          {uiText("取消接入")}
        </button>
      ) : (
        <>
          <button
            type="button"
            class="btn-primary"
            disabled={connection.requesting || connection.running}
            onClick={() => ready ? onOpenModels() : void connection.run(agent.id, "connect")}
          >
            {uiText(ready ? "打开模型管理" : installed ? "连接账号" : "安装并连接")}
          </button>
          {installed ? (
            <button type="button" class="btn-secondary" disabled={connection.requesting || connection.running} onClick={() => void connection.run(agent.id, "check")}>
              <RefreshIcon /> {uiText("检查模型")}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
