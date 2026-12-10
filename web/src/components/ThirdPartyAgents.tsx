import { useEffect, useRef, useState } from "preact/hooks";
import { managedAcpProviderIds } from "@shared/acp-agents";
import type {
  AcpPermissionMode,
  AcpPermissionOverride
} from "@shared/types";
import { updateAcpPermissions } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CheckIcon, ShieldIcon, TerminalIcon } from "./Icons";
import { Select } from "./Select";
import {
  AgentConnectionActions,
  agentNames,
  agentProviderId,
  agentStatusText,
  LegacyAntigravityActions,
  useAgentConnections
} from "./AgentConnections";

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
    label: "全部自动放行",
    hint: "自动允许 ACP 工具审批。登录授权和 Agent 的普通交互仍按各自流程处理。"
  }
];

function modeLabel(mode: AcpPermissionMode): string {
  return uiText(ACP_MODE_OPTIONS.find((item) => item.value === mode)?.label ?? "每次确认（默认）");
}

interface Props {
  active?: boolean;
  onModelsReady: () => void;
  onOpenModels: () => void;
}

export function ThirdPartyAgents({ onModelsReady, onOpenModels, active = true }: Props) {
  const connection = useAgentConnections(onModelsReady, active);
  const { agents, setAgents, acpPermissions, setAcpPermissions, error, setError, load } = connection;
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [savedTarget, setSavedTarget] = useState<string | null>(null);
  const savedTimer = useRef<number | null>(null);
  useEffect(() => () => { if (savedTimer.current !== null) window.clearTimeout(savedTimer.current); }, []);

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
  const extraProviders = Object.entries(acpPermissions.providers).filter(([providerId]) => !managedAcpProviderIds.has(providerId));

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
            <h3 id="acp-universal-permissions" tabIndex={-1}>{uiText("通用 ACP 工具权限策略")}</h3>
            <p>{uiText("统一适用于 Qoder 及后续新增的所有 ACP Agent；未单独覆写的 Agent 默认沿用此处策略。")}</p>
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
        const name = uiText(agentNames[agent.id]);
        const ready = agent.setup?.phase === "ready" && agent.models.length > 0;
        const status = uiText(agentStatusText(agent));
        const providerId = agentProviderId(agent);
        const overrideMode: AcpPermissionOverride = agent.acpPermissionMode ?? "inherit";
        const effectiveMode: AcpPermissionMode = agent.effectiveAcpPermissionMode ?? acpPermissions.defaultMode;
        const effectiveHint = (ACP_MODE_OPTIONS.find((item) => item.value === effectiveMode) ?? ACP_MODE_OPTIONS[0]!).hint;
        const selectId = `${agent.id}-permission-mode`;
        return (
          <section class="settings-card agent-setup-card" key={agent.id} aria-labelledby={`agent-setup-${agent.id}`}>
            <div class="agent-setup-head">
              <span class="agent-setup-icon"><TerminalIcon size={18} /></span>
              <div class="agent-setup-identity">
                <h3 id={`agent-setup-${agent.id}`}>{name}</h3>
                <p>{uiText("使用官方 Qoder CLI 和国际版账号 Credits。")}</p>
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
            <AgentConnectionActions agent={agent} connection={connection} ready={ready} onOpenModels={onOpenModels} />
          </section>
        );
      })}
      {connection.legacyAntigravity ? (
        <section class="settings-card agent-setup-card" aria-labelledby="agent-setup-legacy-antigravity">
          <div class="agent-setup-head">
            <span class="agent-setup-icon"><ShieldIcon size={18} /></span>
            <div class="agent-setup-identity">
              <h3 id="agent-setup-legacy-antigravity">{uiText("Google Antigravity (ACP · 已退役)")}</h3>
              <p>{uiText("Pi 1.9.0+ 已原生支持 Google AI Ultra 登录，旧版 Antigravity ACP 扩展已不再需要。可一键卸载并清理残留配置。")}</p>
            </div>
          </div>
          <LegacyAntigravityActions connection={connection} />
        </section>
      ) : null}
    </div>
  );
}
