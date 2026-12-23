import { useCallback, useEffect, useState } from "preact/hooks";
import type { DefaultProjectTrust, TrustStoreAudit, TrustStoreState } from "@shared/types";
import {
  fetchProjectTrustAudit,
  fetchTrustStore,
  setDefaultProjectTrustApi,
  setProjectTrustDecision
} from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { BookOpenIcon, LockIcon, CheckIcon, RefreshIcon, ShieldIcon, TrashIcon, UndoIcon, WarningIcon } from "../Icons";
import { ConfigBlock, ConfigGroup, SettingRow } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const TRUST_WATCH_RESOURCES = ["trust", "settings", "agents"] as const;

interface TrustPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustUpdated?: () => void;
}

const RISK_LABEL: Record<string, string> = {
  executable_hooks: "可执行生命周期 Hook",
  executable_extension: "可执行代码 / 扩展",
  project_mcp: "项目 MCP 配置",
  local_command: "本地命令调用",
  shell_prefix: "Shell 命令覆写",
  skill_instructions: "Skill 指令注入",
  agent_instructions: "Agent 角色指令",
  symlink_target: "符号链接目标"
};

function restoreOutcomeText(audit: TrustStoreAudit): string {
  const p = audit.restoreInheritancePreview;
  if (p.kind === "inherit_trusted") {
    return uiText("恢复继承后将继承上级目录 {0} 的「已信任」决策。", p.ancestorPath || "");
  }
  if (p.kind === "inherit_denied") {
    return uiText("恢复继承后将继承上级目录 {0} 的「已拒绝」决策。", p.ancestorPath || "");
  }
  const policy =
    p.defaultProjectTrust === "always"
      ? uiText("始终信任 (always)")
      : p.defaultProjectTrust === "never"
        ? uiText("从不信任 (never)")
        : uiText("逐个询问 (ask)");
  return uiText("无上级目录记录，恢复继承后将回退到全局默认策略：{0}。", policy);
}

export function TrustPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  project,
  onNotify,
  onTrustUpdated
}: TrustPanelProps) {
  const [store, setStore] = useState<TrustStoreState | null>(null);
  const [audit, setAudit] = useState<TrustStoreAudit | null>(null);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);
  const [expandedPreviews, setExpandedPreviews] = useState(() => new Set<string>());
  const [errMsg, setErrMsg] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const [s, a] = await Promise.all([
        fetchTrustStore(),
        project ? fetchProjectTrustAudit(project.projectId) : Promise.resolve(null)
      ]);
      setStore(s);
      setAudit(a);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取项目信任状态失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: TRUST_WATCH_RESOURCES,
    isDirty: false,
    onReload: load
  });

  const applyDecision = async (opts: { projectId?: string; path?: string; decision: boolean | null }) => {
    setActing(true);
    setErrMsg("");
    try {
      const res = await setProjectTrustDecision(opts);
      setStore(res.store);
      if (project && (!opts.path || opts.projectId === project.projectId)) {
        setAudit(res.audit);
      } else if (project) {
        setAudit(await fetchProjectTrustAudit(project.projectId));
      }
      onNotify(
        opts.decision === true
          ? uiText("已标记目录为受信任，项目配置将在下次或当前重载后生效")
          : opts.decision === false
            ? uiText("已拒绝信任该目录，项目级扩展与 MCP 将继续被拦截")
            : uiText("已清除该目录的显式决策，恢复继承策略"),
        opts.decision === false ? "warning" : "info"
      );
      onTrustUpdated?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("更新信任决策失败"));
    } finally {
      setActing(false);
    }
  };

  return (
    <div class="cfg-panel-inner">
      <ExternalUpdateBanner
        visible={hasExternalUpdate}
        onReload={acceptExternalUpdate}
        onDismiss={dismissExternalUpdate}
      />
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ConfigGroup icon={ShieldIcon}
        title={uiText("全局默认信任策略")}
        description={uiText("Pi 默认对未记录项目的 .pi/settings.json、.pi/mcp.json、extensions、skills 与 SYSTEM.md 实施安全门禁。")}
      >
        <SettingRow
          label={uiText("未记录项目的默认策略")}
          keyName="defaultProjectTrust"
          control={
            <div class="cfg-tristate" role="radiogroup" aria-label={uiText("未明确记录项目时的默认策略")}>
              {([
                ["ask", uiText("逐个询问")],
                ["always", uiText("始终信任")],
                ["never", uiText("一律拦截")]
              ] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  role="radio"
                  disabled={acting || !store}
                  aria-checked={(store?.defaultProjectTrust || "ask") === val}
                  class={`cfg-tristate-btn ${(store?.defaultProjectTrust || "ask") === val ? "is-active" : ""}`}
                  onClick={async () => {
                    if ((store?.defaultProjectTrust || "ask") === val) return;
                    setActing(true);
                    try {
                      const res = await setDefaultProjectTrustApi(val as DefaultProjectTrust);
                      setStore(res.store);
                      if (project) setAudit(await fetchProjectTrustAudit(project.projectId));
                      onNotify(uiText("已更新 defaultProjectTrust = {0}", val), "info");
                      onTrustUpdated?.();
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
                    } finally {
                      setActing(false);
                    }
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        />
        <SettingRow
          label={uiText("重新扫描受保护资源")}
          description={uiText("刷新 trust.json 决策与当前项目 .pi/* 风险摘要。")}
          control={
            <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
              <RefreshIcon size={13} />
              <span>{uiText("刷新审计")}</span>
            </button>
          }
        />
      </ConfigGroup>

      {project && audit ? (
        <ConfigBlock icon={LockIcon}
          title={`${uiText("当前项目安全审计 · ")}${project.name}`}
          description={audit.projectPath}
          badge={
            <span
              class={`cfg-origin-pill ${
                audit.effectiveDecision === "trusted"
                  ? "is-project"
                  : audit.effectiveDecision === "denied"
                    ? "is-warn"
                    : ""
              }`}
            >
              {audit.effectiveDecision === "trusted"
                ? uiText("当前生效：已信任")
                : audit.effectiveDecision === "denied"
                  ? uiText("当前生效：已拒绝")
                  : uiText("当前生效：未信任（待审）")}
            </span>
          }
        >
          <div class={`cfg-banner ${audit.effectiveDecision === "trusted" ? "is-accent" : "is-warn"}`}>
            <div class="cfg-banner-content">
              <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
                {audit.effectiveDecision === "trusted" ? <ShieldIcon size={14} /> : <WarningIcon size={14} />}
                <span>
                  {audit.ownDecision === true
                    ? uiText("该项目已被明确标记为「信任」。")
                    : audit.ownDecision === false
                      ? uiText("该项目已被明确标记为「拒绝信任」。")
                      : audit.inheritedFrom
                        ? uiText("当前从上级目录 {0} 继承决策。", audit.inheritedFrom)
                        : uiText("trust.json 中暂无该项目记录，按默认策略执行。")}
                </span>
              </div>
              {audit.ownDecision !== null ? (
                <span class="cfg-field-hint">{restoreOutcomeText(audit)}</span>
              ) : null}
            </div>

            <div class="cfg-banner-actions">
              <button
                type="button"
                class="btn-primary"
                disabled={acting || audit.ownDecision === true}
                onClick={() => void applyDecision({ projectId: project.projectId, decision: true })}
              >
                <CheckIcon size={13} />
                <span>{uiText("信任此项目")}</span>
              </button>
              <button
                type="button"
                class="btn-danger"
                disabled={acting || audit.ownDecision === false}
                onClick={() => void applyDecision({ projectId: project.projectId, decision: false })}
              >
                <span>{uiText("拒绝信任")}</span>
              </button>
              {audit.ownDecision !== null ? (
                <button
                  type="button"
                  class="btn-secondary"
                  disabled={acting}
                  onClick={() => void applyDecision({ projectId: project.projectId, decision: null })}
                >
                  <UndoIcon size={13} />
                  <span>{uiText("恢复继承")}</span>
                </button>
              ) : null}
            </div>
          </div>

          {audit.resources.length === 0 ? (
            <div class="cfg-empty-inline">
              <span class="cfg-empty-inline-main">
                <ShieldIcon size={15} />
                <span>{uiText("该项目目录下未发现受 trust.json 门禁保护的 .pi/* 或项目技能文件。")}</span>
              </span>
            </div>
          ) : (
            <>
              {audit.truncatedResources ? (
                <div class="cfg-banner is-warn">
                  <span>{uiText("部分目录下的文件数量较多，审计列表已截断显示；建议直接打开工作区文件树完整检查后再批准信任。")}</span>
                </div>
              ) : null}
              <div class="cfg-inset-list">
                {audit.resources.map((res) => {
                  const open = expandedPreviews.has(res.relPath);
                  return (
                    <div key={res.relPath} class="cfg-list-row" style={{ flexDirection: "column", alignItems: "stretch" }}>
                      <div class="cfg-row-header">
                        <div class="cfg-list-row-title">
                          <code>{res.relPath}</code>
                          {res.risks.map((r) => (
                            <span key={r} class="cfg-origin-pill is-warn">
                              {uiText(RISK_LABEL[r] || r)}
                            </span>
                          ))}
                        </div>
                        {res.preview ? (
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() =>
                              setExpandedPreviews((prev) => {
                                const next = new Set(prev);
                                if (next.has(res.relPath)) next.delete(res.relPath);
                                else next.add(res.relPath);
                                return next;
                              })
                            }
                          >
                            {open ? uiText("收起内容") : uiText("查看审计预览")}
                          </button>
                        ) : null}
                      </div>
                      {open && res.preview ? (
                        <pre class="cfg-pre-preview">
                          {res.preview}
                          {res.truncated ? `\n… (${uiText("已截断，仅展示前 4 KiB 脱敏摘要")})` : ""}
                        </pre>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </ConfigBlock>
      ) : (
        <div class="cfg-banner">
          <span>{uiText("当前未打开具体项目目录；在下方管理全局 trust.json 台账，或先在工作台打开项目以进行可视化资源审计。")}</span>
        </div>
      )}

      <ConfigBlock icon={BookOpenIcon}
        title={uiText("全局信任台账 (trust.json)")}
        description={uiText("{0} 条目录记录", store?.entries.length ?? 0)}
      >
        {!store || store.entries.length === 0 ? (
          <div class="cfg-empty-inline">
            <span class="cfg-empty-inline-main">
              <ShieldIcon size={15} />
              <span>{uiText("trust.json 当前为空，尚未记录任何显式信任或拒绝目录。")}</span>
            </span>
          </div>
        ) : (
          <div class="cfg-inset-list">
            {store.entries.map((entry) => (
              <div key={entry.path} class="cfg-list-row">
                <div class="cfg-list-row-main">
                  <div class="cfg-list-row-title">
                    <code style={{ wordBreak: "break-all" }}>{entry.path}</code>
                    <span class={`cfg-origin-pill ${entry.decision ? "is-project" : "is-warn"}`}>
                      {entry.decision ? uiText("已信任") : uiText("已拒绝")}
                    </span>
                  </div>
                </div>
                <div class="cfg-row-actions">
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={acting}
                    onClick={() => void applyDecision({ path: entry.path, decision: !entry.decision })}
                  >
                    {entry.decision ? uiText("改判拒绝") : uiText("改判信任")}
                  </button>
                  <button
                    type="button"
                    class="btn-ghost-sm danger"
                    disabled={acting}
                    onClick={() => void applyDecision({ path: entry.path, decision: null })}
                    aria-label={uiText("清除 {0} 的决策（恢复继承）", entry.path)}
                  >
                    <TrashIcon size={13} />
                    <span>{uiText("恢复继承")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </ConfigBlock>
    </div>
  );
}
