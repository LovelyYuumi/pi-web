import { useCallback, useEffect, useState } from "preact/hooks";
import type { CodebaseIntelOverviewPayload, DaemonStatusPayload, LspOverviewPayload, LspServerProbeStatus } from "@shared/types";
import { apiFetch, fetchMagpieStatus, fetchServiceStatus, stopService } from "../../lib/api";
import {
  fetchCodebaseIntelOverview,
  fetchLspOverview,
  saveCodebaseIntelSettingsApi,
  saveLspSettingsApi
} from "../../lib/config-api";
import { uiText, serverText } from "../../lib/i18n";
import { canShowTaskNotifications, setTaskNotifications, taskNotificationsEnabled } from "../../lib/task-notification";
import { FileCodeIcon, InfoIcon, MonitorIcon, RefreshIcon, ServerIcon, SparklesIcon } from "../Icons";
import { ConfigBlock, ConfigGroup, SettingRow, ToggleSwitch } from "./SettingControls";

export { AppearancePanel } from "./AppearancePanel";

interface ServicePanelProps {
  projectId?: string;
  modelCount: number;
  configRevision?: number;
  lastConfigResource?: string;
  serviceRestarting?: boolean;
  onRestartService?: (force: boolean) => Promise<void>;
  onInstallManagedPi?: (force: boolean) => Promise<void>;
  welcomeGuideCompleted?: boolean;
  onResetWelcomeGuide?: () => void;
  onServiceStopped: () => void;
}

function renderInlineCodeText(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={idx}>{part.slice(1, -1)}</code>
    ) : (
      part
    )
  );
}

function lspSourceLabel(server: LspServerProbeStatus): string {
  if (server.source === "bundled") return uiText("内置 tsserver");
  if (server.source === "project") return server.protocol === "tsserver" ? uiText("项目 tsserver") : uiText("项目依赖");
  if (server.source === "custom") return uiText("自定义配置");
  if (server.source === "path") return uiText("本机 PATH");
  return uiText("已就绪");
}

function CodebaseIntelGroup({
  projectId,
  configRevision,
  lastConfigResource
}: {
  projectId?: string;
  configRevision?: number;
  lastConfigResource?: string;
}) {
  const [overview, setOverview] = useState<CodebaseIntelOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const load = useCallback(async (rebuild = false) => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchCodebaseIntelOverview(projectId, rebuild);
      setOverview(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取代码库索引状态失败"));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (configRevision && lastConfigResource === "codebase-intel") {
      void load(false);
    }
  }, [configRevision, lastConfigResource, load]);

  const applyPatch = async (patch: { enabled?: boolean; defaultMaxTokens?: number }) => {
    setSaving(true);
    setErrMsg("");
    try {
      const next = await saveCodebaseIntelSettingsApi({ projectId, ...patch });
      setOverview(next);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存代码库索引设置失败"));
    } finally {
      setSaving(false);
    }
  };

  const st = overview?.status;
  const settings = overview?.settings;

  return (
    <ConfigGroup
      icon={SparklesIcon}
      title={uiText("代码库结构索引（Repo Map & 本地检索）")}
      description={uiText("纯本地零外链增量符号与依赖图索引，向 Agent 与只读 /plan 提供 repo_map、codebase_search 与 discover_tools 三个只读工具，绝不破坏 Prompt Cache。")}
      actions={
        <button type="button" class="btn-ghost-sm" disabled={loading} onClick={() => void load(true)}>
          <RefreshIcon size={13} />
          {loading ? uiText("重建中…") : uiText("重建索引")}
        </button>
      }
    >
      {errMsg ? <div class="cfg-banner is-error" role="alert">{errMsg}</div> : null}
      {settings ? (
        <>
          <SettingRow
            label={uiText("启用 Repo Map 与本地混合代码检索")}
            description={uiText("通过增量 AST/结构扫描与 BM25 + 符号 + 依赖图混合打分，帮助 Agent 快速定位大型仓库核心符号。")}
            control={
              <ToggleSwitch
                checked={settings.enabled}
                disabled={saving}
                ariaLabel={uiText("启用 Repo Map 与本地混合代码检索")}
                onChange={(enabled) => void applyPatch({ enabled })}
              />
            }
          />
          <SettingRow
            label={uiText("默认 Repo Map Token 预算")}
            description={uiText("单次 repo_map 调用未指定 maxTokens 时的裁剪上限（200–8000）。")}
            control={
              <select
                class="ui-input"
                aria-label={uiText("默认 Repo Map Token 预算")}
                value={String(settings.defaultMaxTokens)}
                disabled={saving || !settings.enabled}
                onChange={(e) => {
                  const next = Number((e.target as HTMLSelectElement).value);
                  if (Number.isFinite(next)) void applyPatch({ defaultMaxTokens: next });
                }}
              >
                <option value="800">800</option>
                <option value="1500">1500</option>
                <option value="2500">2500</option>
                <option value="4000">4000</option>
              </select>
            }
          />
        </>
      ) : null}
      {st ? (
        <div class="cfg-lsp-warm">
          <span class="cfg-lsp-warm-label">{uiText("当前项目索引状态")}</span>
          <div class="cfg-lsp-warm-chips">
            <span class="cfg-origin-pill is-project num">{uiText("{0} 个文件", st.fileCount)}</span>
            <span class="cfg-origin-pill num">{uiText("{0} 个符号", st.symbolCount)}</span>
            <span class="cfg-origin-pill num">{uiText("{0} 条依赖边", st.edgeCount)}</span>
            <span class="cfg-origin-pill num">{st.buildDurationMs ?? 1}ms</span>
            {st.watching ? <span class="cfg-origin-pill">{uiText("实时增量监听中")}</span> : null}
          </div>
        </div>
      ) : null}
    </ConfigGroup>
  );
}

function LspCodeIntelligenceGroup({
  projectId,
  configRevision,
  lastConfigResource
}: {
  projectId?: string;
  configRevision?: number;
  lastConfigResource?: string;
}) {
  const [overview, setOverview] = useState<LspOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const loadLsp = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchLspOverview(projectId);
      setOverview(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 LSP 状态失败"));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadLsp();
  }, [loadLsp]);

  useEffect(() => {
    if (configRevision && lastConfigResource === "lsp") {
      void loadLsp();
    }
  }, [configRevision, lastConfigResource, loadLsp]);

  const updateToggle = async (patch: { enabled?: boolean; postEditDiagnostics?: boolean }) => {
    if (saving) return;
    setSaving(true);
    setErrMsg("");
    try {
      const next = await saveLspSettingsApi({ projectId, ...patch });
      setOverview(next);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存 LSP 设置失败"));
    } finally {
      setSaving(false);
    }
  };

  const availableCount = overview ? overview.servers.filter((s) => s.available).length : 0;
  const activeCount = overview?.activeInstances.length ?? 0;

  return (
    <ConfigGroup
      icon={FileCodeIcon}
      title={uiText("代码智能 (LSP)")}
      description={uiText(
        "为 Agent 与子 Agent 提供语义级定义跳转、引用查找、符号检索、类型悬停，并在 edit/write 后仅回灌本次新引入的 Error。"
      )}
    >
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <SettingRow
        label={uiText("启用 LSP 语义工具 (lsp)")}
        description={uiText("主会话与只读 /plan 模式均可调用 lsp；未安装对应语言服务器时静默降级为 read/grep。")}
        control={
          <ToggleSwitch
            checked={overview ? overview.settings.enabled : true}
            disabled={loading || saving}
            ariaLabel={uiText("启用 LSP 语义工具 (lsp)")}
            onChange={(checked) => void updateToggle({ enabled: checked })}
          />
        }
      />

      <SettingRow
        label={uiText("编辑后自动回灌新增 Error")}
        description={uiText("仅对比 edit/write 前后的错误指纹增量，绝不向模型注入旧错误或 Warning 噪音。")}
        control={
          <ToggleSwitch
            checked={overview ? overview.settings.enabled && overview.settings.postEditDiagnostics : true}
            disabled={loading || saving || Boolean(overview && !overview.settings.enabled)}
            ariaLabel={uiText("编辑后自动回灌新增 Error")}
            onChange={(checked) => void updateToggle({ postEditDiagnostics: checked })}
          />
        }
      />

      <SettingRow
        label={uiText("本机语言服务器探测")}
        description={
          overview
            ? uiText("已就绪 {0} / {1} 种语言 · 当前常驻进程 {2} 个（空闲 10 分钟自动回收）", availableCount, overview.servers.length, activeCount)
            : uiText("正在探测本机与当前项目可用的语言服务器…")
        }
        control={
          <button
            type="button"
            class="btn-secondary"
            disabled={loading}
            onClick={() => void loadLsp()}
          >
            <RefreshIcon size={13} />
            <span>{loading ? uiText("探测中…") : uiText("重新探测")}</span>
          </button>
        }
      />

      {overview ? (
        <div class="cfg-lsp-list" role="list" aria-label={uiText("语言服务器探测结果")}>
          {overview.servers.map((server) => (
            <div key={server.languageId} class="cfg-lsp-row" role="listitem">
              <div class="cfg-lsp-main">
                <span class="cfg-lsp-name">{server.label}</span>
                <span class="cfg-lsp-exts">{server.extensions.slice(0, 5).join(" ")}</span>
              </div>
              <div class="cfg-lsp-meta">
                {server.available ? (
                  <span class="cfg-origin-pill is-project">{lspSourceLabel(server)}</span>
                ) : (
                  <span class="cfg-origin-pill">{uiText("未安装")}</span>
                )}
              </div>
              {!server.available && server.installHint ? (
                <div class="cfg-lsp-hint">{renderInlineCodeText(server.installHint)}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {overview && overview.activeInstances.length > 0 ? (
        <div class="cfg-lsp-warm">
          <span class="cfg-lsp-warm-label">{uiText("活跃常驻实例")}</span>
          <div class="cfg-lsp-warm-chips">
            {overview.activeInstances.map((inst) => (
              <span
                key={`${inst.workspaceRoot}:${inst.languageId}`}
                class="cfg-origin-pill is-global"
                title={inst.workspaceRoot}
              >
                {inst.label}
                {inst.pid ? ` · PID ${inst.pid}` : ""}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </ConfigGroup>
  );
}

function EnvironmentCheck({ projectId, modelCount, service }: Pick<ServicePanelProps,"projectId"|"modelCount"> & {service: DaemonStatusPayload}) {
  const [access,setAccess] = useState<string>();
  const [plugin,setPlugin] = useState<"ready"|"missing"|"offline"|"unknown">();
  const [running,setRunning] = useState(false);
  const [copyState,setCopyState] = useState("");
  async function check() {
    setRunning(true);
    setCopyState("");
    const signal = AbortSignal.timeout(8000);
    const [project,magpie] = await Promise.allSettled([
      projectId ? apiFetch<{ result:string }>("/api/service/project-access?projectId=" + encodeURIComponent(projectId), { signal }) : undefined,
      fetchMagpieStatus(undefined,signal)
    ]);
    setAccess(project.status === "fulfilled" ? project.value?.result ?? "none" : "unknown");
    const status = magpie.status === "fulfilled" ? magpie.value.status : undefined;
    setPlugin(!status ? "unknown" : !status.running ? "offline" : status.qoderPluginInstalled ? "ready" : "missing");
    setRunning(false);
  }
  const rows = [
    ["Pi CLI", service.piVersion && service.piVersion !== "unknown" ? uiText("启动时检测到 Pi {0}",service.piVersion) : uiText("版本未知，请在终端检查 pi --version。")],
    [uiText("模型目录"),modelCount ? uiText("发现 {0} 个模型，未发起推理。",modelCount) : uiText("尚未发现模型，请先连接账号或刷新模型目录。")],
    [uiText("项目主目录"),access === "accessible" ? uiText("已通过系统权限预检，未写入文件。") :
      access === "restricted" ? uiText("权限不足，请检查目录读写权限或选择个人目录。") :
      access === "missing" ? uiText("找不到目录，请重新选择项目。") :
      access === "none" ? uiText("选择项目后可检查目录权限。") : uiText("无法判断，请检查目录是否可访问。")],
    [uiText("Qoder 插件（可选）"),plugin === "ready" ? uiText("已检测到插件，未验证登录。") :
      plugin === "missing" ? uiText("未检测到插件，可在连接账号页安装。") :
      plugin === "offline" ? uiText("Magpie 未运行，其他模型仍可使用。") : uiText("检测失败，可稍后重试。")]
  ];
  return <ConfigGroup title={uiText("环境自检")} icon={MonitorIcon} collapsible
    description={uiText("按需检查项目权限和 Magpie，不调用模型。")}>
    <SettingRow label={uiText("本机检测")} control={<button type="button" class="btn-secondary" disabled={running}
      onClick={check}>{running ? uiText("检测中…") : uiText("开始检测")}</button>} />
    {access && !running && <>
      {rows.map(([label,description]) => <SettingRow key={label} label={label} control={<span>{description}</span>} />)}
      <SettingRow label={uiText("仅复制检测摘要，不含路径或账号")} control={<button type="button" class="btn-secondary" onClick={async () => {
        try {
          await navigator.clipboard.writeText(rows.map(row => row.join(" · ")).join("\n"));
          setCopyState(uiText("已复制"));
        } catch { setCopyState(uiText("复制失败")); }
      }}>{copyState || uiText("复制摘要")}</button>}/>
    </>}
  </ConfigGroup>;
}

export function ServicePanel({
  projectId, modelCount,
  configRevision,
  lastConfigResource,
  serviceRestarting = false,
  onRestartService,
  onInstallManagedPi,
  welcomeGuideCompleted = false,
  onResetWelcomeGuide,
  onServiceStopped
}: ServicePanelProps) {
  const [taskAlerts, setTaskAlerts] = useState(taskNotificationsEnabled);
  const [waitAlerts,setWaitAlerts] = useState(() => taskNotificationsEnabled("waiting"));
  const [taskAlertError, setTaskAlertError] = useState(false);
  const [serviceStatus, setServiceStatus] = useState<DaemonStatusPayload | null>(null);
  const [serviceLoading, setServiceLoading] = useState(false);
  const [serviceStopping, setServiceStopping] = useState(false);
  const [installingManagedPi, setInstallingManagedPi] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const loadService = useCallback(async () => {
    setServiceLoading(true);
    setErrMsg("");
    try {
      const res = await fetchServiceStatus();
      setServiceStatus(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取服务状态失败"));
    } finally {
      setServiceLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadService();
  }, [loadService]);

  const busyCount = serviceStatus?.busySessions.length ?? 0;
  const kpiCount = serviceStatus ? 3 + (serviceStatus.platform ? 1 : 0) + (serviceStatus.buildId ? 1 : 0) : 0;
  const wideCount = kpiCount === 5 ? 2 : kpiCount === 4 ? 4 : 0;

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      {serviceStatus?.staleBuild ? (
        <div class="cfg-banner is-warn" role="status">
          <div class="cfg-banner-content">
            <span>
              {uiText("检测到磁盘上的 Pi Studio 构建已更新（当前构建：")}
              <code>{serviceStatus.currentBuildId}</code>
              {uiText("），建议重启后台服务使新接口与功能生效。")}
            </span>
          </div>
        </div>
      ) : null}

      {busyCount > 0 && serviceStatus ? (
        <div class="cfg-banner is-danger" role="alert">
          <div class="cfg-banner-content">
            <strong>
              {uiText("警告：当前仍有 ")}
              {busyCount}
              {uiText(" 个运行中或等待确认的任务，停止或重启服务会中断它们：")}
            </strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: "18px" }}>
              {serviceStatus.busySessions.map((b) => (
                <li key={b.sessionKey}>
                  [{b.status}] {b.sessionName || b.sessionId}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {serviceStatus?.piWarning ? (
        <div class="cfg-banner is-warn" role="status">
          <div class="cfg-banner-content">
            <strong>{uiText("Pi CLI 版本低于参考基线 v{0}", serviceStatus.piReferenceVersion || "1.10.0")}</strong>
            <span>{serverText(serviceStatus.piWarning)}</span>
            <span class="cfg-banner-hint">
              {uiText("若全局 npm 镜像尚未同步新版本，可执行")}
              {" "}
              <code>npm install -g @earendil-works/pi-coding-agent@latest --registry=https://registry.npmjs.org</code>
              {serviceStatus.canInstallManagedPi ? uiText("，或直接切换到 Pi Studio 托管的官方发布包。") : ""}
            </span>
          </div>
          {onInstallManagedPi && serviceStatus.canInstallManagedPi && serviceStatus.canRestart !== false ? (
            <div class="cfg-banner-actions">
              <button
                type="button"
                class="btn-primary"
                disabled={installingManagedPi || serviceRestarting || serviceStopping || serviceLoading}
                onClick={async () => {
                  if (installingManagedPi || serviceRestarting) return;
                  setInstallingManagedPi(true);
                  setErrMsg("");
                  try {
                    await onInstallManagedPi(busyCount > 0);
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : uiText("安装并切换托管版 Pi CLI 失败"));
                  } finally {
                    setInstallingManagedPi(false);
                  }
                }}
              >
                {installingManagedPi
                  ? uiText("正在下载并切换…")
                  : serviceStatus.piManagedInstalled
                    ? uiText("切换到托管版 Pi v{0}", serviceStatus.piReferenceVersion || "1.10.0")
                    : uiText("安装并切换到托管版 Pi v{0}", serviceStatus.piReferenceVersion || "1.10.0")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {serviceLoading ? (
        <div class="wb-empty-note">{uiText("正在读取本地服务状态…")}</div>
      ) : serviceStatus ? (
        <ConfigBlock icon={ServerIcon} title={uiText("服务运行状态")}>
          <dl class="cfg-kpi-grid">
            <div class={`cfg-kpi-tile ${wideCount >= 1 ? "is-wide" : ""}`}>
              <dt class="cfg-kpi-label">
                <span class="cfg-status-dot" aria-hidden="true" />
                <span>{uiText("本地守护进程")}</span>
              </dt>
              <dd class="cfg-kpi-value" title={serviceStatus.url || ""}>
                {(serviceStatus.url || "").replace(/^https?:\/\//, "") || "127.0.0.1"}
              </dd>
              <dd class="cfg-kpi-sub">PID {serviceStatus.pid}</dd>
            </div>

            <div class={`cfg-kpi-tile ${wideCount >= 2 ? "is-wide" : ""}`}>
              <dt class="cfg-kpi-label">
                <span>{uiText("Pi CLI 内核")}</span>
                {serviceStatus.piUsingManaged ? (
                  <span class="cfg-kpi-pill">{uiText("托管")}</span>
                ) : serviceStatus.piWarning ? (
                  <span class="cfg-kpi-pill is-warn">{uiText("建议升级")}</span>
                ) : null}
              </dt>
              <dd class="cfg-kpi-value">v{serviceStatus.piVersion}</dd>
              <dd class="cfg-kpi-sub" title={serviceStatus.piBin}>
                {serviceStatus.piBin}
              </dd>
            </div>

            <div class={`cfg-kpi-tile ${wideCount >= 3 ? "is-wide" : ""}`}>
              <dt class="cfg-kpi-label">{uiText("项目与活跃会话")}</dt>
              <dd class="cfg-kpi-value">
                {serviceStatus.projects.length} / {serviceStatus.activeSessions.length}
              </dd>
              <dd class="cfg-kpi-sub">
                {uiText("已打开项目：")}
                {serviceStatus.projects.length}
                {uiText(" 个 · 活跃 Pi 会话：")}
                {serviceStatus.activeSessions.length}
                {uiText(" 个")}
              </dd>
            </div>

            {serviceStatus.platform ? (
              <div class={`cfg-kpi-tile ${wideCount >= 4 ? "is-wide" : ""}`}>
                <dt class="cfg-kpi-label">{uiText("运行环境")}</dt>
                <dd class="cfg-kpi-value">
                  {serviceStatus.platform.os} / {serviceStatus.platform.arch}
                </dd>
                <dd class="cfg-kpi-sub">
                  {uiText("交互终端：")}
                  {serviceStatus.platform.pty.backend === "node-pty"
                    ? "node-pty"
                    : serviceStatus.platform.pty.backend === "python3"
                      ? uiText("python3（回退）")
                      : uiText("不可用")}
                </dd>
              </div>
            ) : null}

            {serviceStatus.buildId ? (
              <div class="cfg-kpi-tile">
                <dt class="cfg-kpi-label">{uiText("运行构建指纹")}</dt>
                <dd class="cfg-kpi-value">{serviceStatus.buildId}</dd>
                <dd class="cfg-kpi-sub">
                  {serviceStatus.staleBuild ? uiText("检测到新构建待重启") : uiText("与磁盘构建一致")}
                </dd>
              </div>
            ) : null}
          </dl>
        </ConfigBlock>
      ) : null}

      {serviceStatus && !serviceLoading && <EnvironmentCheck key={projectId} projectId={projectId} modelCount={modelCount} service={serviceStatus}/>}
      <LspCodeIntelligenceGroup
        projectId={projectId}
        configRevision={configRevision}
        lastConfigResource={lastConfigResource}
      />
      <CodebaseIntelGroup
        projectId={projectId}
        configRevision={configRevision}
        lastConfigResource={lastConfigResource}
      />
      {serviceStatus?.platform?.pty.reason ? (
        <div class="cfg-banner is-warn" role="status">
          <span>{serverText(serviceStatus.platform.pty.reason)}</span>
        </div>
      ) : null}

      {canShowTaskNotifications() ? (
        <ConfigGroup icon={MonitorIcon}
          title={uiText("桌面通知")}
          description={uiText("浏览器标签页在后台保持连接时，接收任务完成提醒。")}
        >
          <SettingRow
            label={uiText("后台任务完成通知")}
            description={uiText("保留 Pi Studio 标签页。切到其他应用或标签页后，任务结束时会收到桌面通知。")}
            control={
              <ToggleSwitch
                checked={taskAlerts}
                ariaLabel={uiText("后台任务完成通知")}
                onChange={async (requested) => {
                  try {
                    const enabled = await setTaskNotifications(requested);
                    setTaskAlerts(enabled);
                    setTaskAlertError(requested && !enabled);
                  } catch {
                    setTaskAlertError(true);
                  }
                }}
              />
            }
          />
          <SettingRow label={uiText("等待回复提醒")}
            description={uiText("新任务等待确认满 5 分钟时，如果此标签页持续连接且在后台，提醒一次。")}
            control={<ToggleSwitch checked={waitAlerts} ariaLabel={uiText("等待回复提醒")}
              onChange={async requested => {
                try {
                  const enabled = await setTaskNotifications(requested,"waiting");
                  setWaitAlerts(enabled);
                  setTaskAlertError(requested && !enabled);
                } catch { setTaskAlertError(true); }
              }}/>} />
          {taskAlertError ? (
            <div class="cfg-setting-row">
              <span class="cfg-field-error" role="alert">
                {uiText("浏览器未授权通知。")}
              </span>
            </div>
          ) : null}
        </ConfigGroup>
      ) : null}

      {onResetWelcomeGuide ? (
        <ConfigGroup icon={SparklesIcon}
          title={uiText("新手引导")}
          description={uiText("重新体验首次使用的快速上手步骤，不会改动已有模型、认证或会话记录。")}
        >
          <SettingRow
            label={uiText("首次使用引导")}
            description={
              welcomeGuideCompleted
                ? uiText("已完成引导。点击右侧按钮可重置引导状态并立即返回空白对话页重新体验。")
                : uiText("当前尚未完成引导，可在空白对话页直接查看；也可点击重置回到初始状态。")
            }
            badge={
              <span class={`cfg-origin-pill${welcomeGuideCompleted ? " is-project" : ""}`}>
                {welcomeGuideCompleted ? uiText("已完成") : uiText("待体验")}
              </span>
            }
            control={
              <button
                type="button"
                class="btn-secondary"
                onClick={onResetWelcomeGuide}
              >
                <RefreshIcon size={13} />
                <span>{uiText("重置并重新开始引导")}</span>
              </button>
            }
          />
        </ConfigGroup>
      ) : null}

      <ConfigGroup icon={InfoIcon}
        title={uiText("生命周期说明")}
        description={uiText("了解关闭页面、停止生成与停止后台服务的区别。")}
      >
        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("关闭浏览器标签页")}</span>
            <p class="cfg-setting-desc">
              {uiText("不会停止任务，后台 Pi 进程会继续执行；重新打开页面即可接回现场。")}
            </p>
          </div>
        </div>
        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("停止生成")}</span>
            <p class="cfg-setting-desc">{uiText("仅中止当前会话正在进行的回复与排队。")}</p>
          </div>
        </div>
        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("停止本地服务")}</span>
            <p class="cfg-setting-desc">{uiText("结束本机后台守护进程及所有活跃 Pi 子进程。")}</p>
          </div>
        </div>
      </ConfigGroup>

      <div class="cfg-service-actions">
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
                setErrMsg(err instanceof Error ? err.message : uiText("重启服务失败"));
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
            } catch (err) {
              setErrMsg(err instanceof Error ? err.message : uiText("停止服务失败"));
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
  );
}
