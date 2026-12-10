import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { managedAcpProviders } from "@shared/acp-agents";
import type {
  AcpPermissionsSettings,
  AgentSetupAction,
  AgentSetupError,
  LegacyAntigravityStatus,
  ThirdPartyAgentId,
  ThirdPartyAgentStatus
} from "@shared/types";
import { fetchThirdPartyAgents, uninstallLegacyAntigravityApi, updateThirdPartyAgent } from "../lib/api";
import { uiText } from "../lib/i18n";
import { RefreshIcon } from "./Icons";

export const agentNames = { qoder: "Qoder 国际版" } as const;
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
  const [legacyAntigravity, setLegacyAntigravity] = useState<LegacyAntigravityStatus | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [uninstallingLegacy, setUninstallingLegacy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const readyAgents = useRef(new Set<ThirdPartyAgentId>());
  const running = agents.some(isAgentRunning);

  const load = useCallback(async (update?: { id: ThirdPartyAgentId; action: AgentSetupAction | "cancel" | "uninstall" }) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const payload = update
        ? await updateThirdPartyAgent(update.id, update.action, controller.signal)
        : await fetchThirdPartyAgents(controller.signal);
      if (controller.signal.aborted) return false;
      setAgents(payload.agents);
      if (payload.acpPermissions) setAcpPermissions(payload.acpPermissions);
      if (payload.legacyAntigravity !== undefined) setLegacyAntigravity(payload.legacyAntigravity);
      setError("");
      return true;
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : uiText("读取 Agent 状态失败"));
      return false;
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

  const [uninstallingId, setUninstallingId] = useState<ThirdPartyAgentId | null>(null);

  const run = async (id: ThirdPartyAgentId, action: AgentSetupAction | "cancel" | "uninstall") => {
    setRequesting(true);
    if (action === "uninstall") setUninstallingId(id);
    try {
      const ok = await load({ id, action });
      if (ok && action === "uninstall") {
        onModelsReady();
      }
    } finally {
      setRequesting(false);
      if (action === "uninstall") setUninstallingId(null);
    }
  };

  const uninstallLegacyAntigravity = async () => {
    setRequesting(true);
    setUninstallingLegacy(true);
    try {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const payload = await uninstallLegacyAntigravityApi(controller.signal);
      if (!controller.signal.aborted) {
        setAgents(payload.agents);
        if (payload.acpPermissions) setAcpPermissions(payload.acpPermissions);
        setLegacyAntigravity(payload.legacyAntigravity ?? null);
        setError("");
        onModelsReady();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("卸载旧版 Antigravity 扩展失败"));
    } finally {
      setRequesting(false);
      setUninstallingLegacy(false);
    }
  };

  return {
    agents,
    setAgents,
    acpPermissions,
    setAcpPermissions,
    legacyAntigravity,
    uninstallingLegacy,
    uninstallLegacyAntigravity,
    requesting,
    uninstallingId,
    error,
    setError,
    running,
    load,
    run
  };
}

export function LegacyAntigravityActions({
  connection,
  onSwitchToUltra,
  className = "agent-setup-actions"
}: {
  connection: ReturnType<typeof useAgentConnections>;
  onSwitchToUltra?: () => void;
  className?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div class={className}>
      {confirming ? (
        <>
          <button
            type="button"
            class="btn-danger"
            disabled={connection.requesting || connection.running}
            onClick={() => {
              setConfirming(false);
              void connection.uninstallLegacyAntigravity();
            }}
          >
            {connection.uninstallingLegacy ? uiText("卸载中…") : uiText("确认卸载")}
          </button>
          <button
            type="button"
            class="btn-secondary"
            disabled={connection.requesting}
            onClick={() => setConfirming(false)}
          >
            {uiText("取消")}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            class="btn-danger"
            disabled={connection.requesting || connection.running}
            onClick={() => setConfirming(true)}
          >
            {connection.uninstallingLegacy ? uiText("卸载中…") : uiText("一键卸载旧版扩展")}
          </button>
          {onSwitchToUltra ? (
            <button
              type="button"
              class="btn-secondary"
              disabled={connection.requesting}
              onClick={onSwitchToUltra}
            >
              {uiText("改用 Google AI Ultra 登录")}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

export function AgentConnectionActions({ agent, connection, ready, onOpenModels, className = "agent-setup-actions" }: {
  agent: ThirdPartyAgentStatus;
  connection: ReturnType<typeof useAgentConnections>;
  ready: boolean;
  onOpenModels: () => void;
  className?: string;
}) {
  const [confirmingUninstall, setConfirmingUninstall] = useState(false);
  const pending = isAgentRunning(agent);
  const installed = agent.extensionInstalled && agent.cliInstalled !== false;
  const canUninstall = agent.extensionInstalled || ready;
  const uninstalling = connection.uninstallingId === agent.id;

  useEffect(() => {
    if (!canUninstall || pending) setConfirmingUninstall(false);
  }, [canUninstall, pending]);

  return (
    <div class={className}>
      {pending ? (
        <button type="button" class="btn-secondary" disabled={connection.requesting} onClick={() => void connection.run(agent.id, "cancel")}>
          {uiText("取消接入")}
        </button>
      ) : confirmingUninstall ? (
        <>
          <button
            type="button"
            class="btn-danger"
            disabled={connection.requesting || connection.running}
            onClick={() => {
              setConfirmingUninstall(false);
              void connection.run(agent.id, "uninstall");
            }}
          >
            {uninstalling ? uiText("卸载中…") : uiText("确认卸载")}
          </button>
          <button
            type="button"
            class="btn-secondary"
            disabled={connection.requesting}
            onClick={() => setConfirmingUninstall(false)}
          >
            {uiText("取消")}
          </button>
        </>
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
              <RefreshIcon size={13} /> {uiText("检查模型")}
            </button>
          ) : null}
          {canUninstall ? (
            <button
              type="button"
              class="btn-danger"
              disabled={connection.requesting || connection.running}
              title={uiText("清除 Pi 里的该 ACP 登录记录并卸载 Pi Studio 托管组件")}
              onClick={() => setConfirmingUninstall(true)}
            >
              {uninstalling ? uiText("卸载中…") : uiText("卸载")}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
