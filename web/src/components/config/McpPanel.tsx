import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type {
  ConfigScope,
  McpExposureMode,
  McpOAuthFlowState,
  McpServerEntryInfo,
  McpServerTestResult,
  McpServersPayload
} from "@shared/types";
import {
  cancelMcpLoginApi,
  deleteMcpServerApi,
  fetchMcpLogApi,
  fetchMcpServers,
  logoutMcpServerApi,
  pollMcpLoginApi,
  setMcpAutoEnableCodemodeApi,
  startMcpLoginApi,
  submitMcpLoginInputApi,
  testSingleMcpServerApi,
  upsertMcpServerApi
} from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { BoltIcon, CheckIcon, CloseIcon, CopyIcon, DownloadIcon, FileTextIcon, MoreHorizontalIcon, PlugIcon, PlusIcon, RefreshIcon, TrashIcon } from "../Icons";
import { Select } from "../Select";
import { useMenuNavigation } from "../ui";
import { WebToolsSettings } from "../WebToolsSettings";
import { McpImportModal } from "./McpImportModal";
import { SchemaJsonEditor } from "./SchemaJsonEditor";
import { ConfigBlock, ConfigEmptyState, ConfigGroup, SettingRow, ToggleSwitch, TriStateControl } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const MCP_WATCH_RESOURCES = ["mcp"] as const;

interface McpPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  editorMode: "form" | "json";
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onServersLoaded?: (count: number) => void;
  onConfigChanged?: () => void;
}

export function McpPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  scope,
  project,
  editorMode,
  onNotify,
  onTrustRequired,
  onServersLoaded,
  onConfigChanged
}: McpPanelProps) {
  const [data, setData] = useState<McpServersPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingName, setTestingName] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, McpServerTestResult>>({});
  const [importOpen, setImportOpen] = useState(false);
  const [showWebTools, setShowWebTools] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [mcpLogText, setMcpLogText] = useState("");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const closeMoreMenu = useCallback(() => setMoreMenuOpen(false), []);

  useMenuNavigation(moreMenuOpen, closeMoreMenu, moreWrapRef, moreTriggerRef);
  const [oauthFlow, setOauthFlow] = useState<McpOAuthFlowState | null>(null);
  const [oauthInput, setOauthInput] = useState("");
  const [errMsg, setErrMsg] = useState("");

  // Form state for adding/editing a server
  const [editingOriginal, setEditingOriginal] = useState<McpServerEntryInfo | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [srvName, setSrvName] = useState("");
  const [srvKind, setSrvKind] = useState<"stdio" | "http" | "project_override">("stdio");
  const [srvCommand, setSrvCommand] = useState("");
  const [srvArgsText, setSrvArgsText] = useState("");
  const [srvCwd, setSrvCwd] = useState("");
  const [srvUrl, setSrvUrl] = useState("");
  const [srvExposure, setSrvExposure] = useState<McpExposureMode>("codemode");
  const [srvEnabled, setSrvEnabled] = useState(true);
  const [srvEnvText, setSrvEnvText] = useState("");
  const [srvHeadersText, setSrvHeadersText] = useState("");
  const [srvAuthProvider, setSrvAuthProvider] = useState("");
  const [srvDescription, setSrvDescription] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchMcpServers(project?.projectId);
      setData(res);
      onServersLoaded?.(res.servers.length);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 MCP 配置失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, onServersLoaded]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!oauthFlow || (oauthFlow.status !== "running" && oauthFlow.status !== "waiting_input")) return;
    const timer = window.setInterval(() => {
      void pollMcpLoginApi(oauthFlow.flowId)
        .then((flow) => {
          setOauthFlow(flow);
          if (flow.status === "completed") {
            onNotify(uiText("已完成 MCP 服务 {0} 的 OAuth 登录", flow.serverName), "info");
            void load();
          }
        })
        .catch(() => {});
    }, 900);
    return () => window.clearInterval(timer);
  }, [oauthFlow?.flowId, oauthFlow?.status, load, onNotify]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active: active && editorMode === "form",
    configRevision,
    lastConfigResource,
    watchResources: MCP_WATCH_RESOURCES,
    isDirty: formOpen,
    onReload: load
  });

  if (editorMode === "json") {
    return (
      <SchemaJsonEditor
        file="mcp"
        scope={scope}
        projectId={project?.projectId}
        active={active && editorMode === "json"}
        configRevision={configRevision}
        lastConfigResource={lastConfigResource}
        onNotify={onNotify}
        onSaved={() => {
          void load();
          onConfigChanged?.();
        }}
      />
    );
  }

  const resetForm = () => {
    setEditingOriginal(null);
    setSrvName("");
    setSrvKind("stdio");
    setSrvCommand("");
    setSrvArgsText("");
    setSrvCwd("");
    setSrvUrl("");
    setSrvExposure("codemode");
    setSrvEnabled(true);
    setSrvEnvText("");
    setSrvHeadersText("");
    setSrvAuthProvider("");
    setSrvDescription("");
  };

  const openEditForm = (entry: McpServerEntryInfo) => {
    const c = entry.config;
    setEditingOriginal(entry);
    setFormOpen(true);
    setSrvName(entry.name);
    setSrvKind(entry.transport);
    setSrvCommand(typeof c.command === "string" ? c.command : "");
    setSrvArgsText(Array.isArray(c.args) ? c.args.map(String).join("\n") : "");
    setSrvCwd(typeof c.cwd === "string" ? c.cwd : "");
    setSrvUrl(typeof c.url === "string" ? c.url : "");
    setSrvExposure(entry.exposure);
    setSrvEnabled(entry.enabled);
    setSrvDescription(typeof c.description === "string" ? c.description : "");
    const envObj = typeof c.env === "object" && c.env ? (c.env as Record<string, string>) : {};
    setSrvEnvText(Object.entries(envObj).map(([k, v]) => `${k}=${v}`).join("\n"));
    const hdrObj = typeof c.headers === "object" && c.headers ? (c.headers as Record<string, string>) : {};
    setSrvHeadersText(Object.entries(hdrObj).map(([k, v]) => `${k}: ${v}`).join("\n"));
    const authObj = typeof c.auth === "object" && c.auth ? (c.auth as Record<string, string>) : {};
    setSrvAuthProvider(typeof authObj.provider === "string" ? authObj.provider : "");
  };

  const parseKvLines = (text: string, sep: "=" | ":"): Record<string, string> | undefined => {
    const out: Record<string, string> = {};
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const idx = line.indexOf(sep);
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  };

  const handleSaveForm = async () => {
    if (!srvName.trim()) {
      setErrMsg(uiText("请填写 MCP 服务名称"));
      return;
    }
    const targetScope: ConfigScope = editingOriginal ? editingOriginal.scope : scope;
    const cfg: Record<string, unknown> = {
      enabled: srvEnabled,
      exposure: srvExposure
    };
    if (srvDescription.trim()) cfg.description = srvDescription.trim();

    if (srvKind === "stdio") {
      cfg.type = "stdio";
      cfg.command = srvCommand.trim();
      const args = srvArgsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      cfg.args = args.length > 0 ? args : null;
      cfg.cwd = srvCwd.trim() || null;
      cfg.env = parseKvLines(srvEnvText, "=") ?? null;
      // Clear stale HTTP fields when switching from Streamable HTTP to stdio.
      cfg.url = null;
      cfg.headers = null;
      cfg.auth = null;
    } else if (srvKind === "http") {
      cfg.type = "streamable-http";
      cfg.url = srvUrl.trim();
      cfg.headers = parseKvLines(srvHeadersText, ":") ?? null;
      cfg.auth = targetScope === "global" && srvAuthProvider.trim()
        ? { type: "oauth", provider: srvAuthProvider.trim() }
        : null;
      // Clear stale stdio fields when switching from stdio to Streamable HTTP.
      cfg.command = null;
      cfg.args = null;
      cfg.cwd = null;
      cfg.env = null;
    } else {
      // Project partial override only overrides enabled / exposure / description.
      cfg.type = null;
      cfg.command = null;
      cfg.args = null;
      cfg.cwd = null;
      cfg.env = null;
      cfg.url = null;
      cfg.headers = null;
      cfg.auth = null;
    }

    setSaving(true);
    setErrMsg("");
    try {
      const res = await upsertMcpServerApi({
        scope: targetScope,
        projectId: project?.projectId,
        name: srvName.trim(),
        config: cfg
      });
      setData(res);
      onServersLoaded?.(res.servers.length);
      setFormOpen(false);
      resetForm();
      if (res.trustRequired) {
        onTrustRequired?.();
        onNotify(uiText("已保存项目 MCP 服务（需在「项目信任」中批准后加载）"), "warning");
      } else {
        onNotify(uiText("已保存 MCP 服务 {0}", srvName.trim()), "info");
      }
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存 MCP 服务失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (srv: McpServerEntryInfo) => {
    setSaving(true);
    setErrMsg("");
    try {
      const res = await upsertMcpServerApi({
        scope: srv.scope,
        projectId: project?.projectId,
        name: srv.name,
        config: { enabled: !srv.enabled }
      });
      setData(res);
      if (res.trustRequired) onTrustRequired?.();
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("切换启用状态失败"));
    } finally {
      setSaving(false);
    }
  };

  const autoVal = scope === "project" ? data?.projectAutoEnableCodemode : data?.globalAutoEnableCodemode;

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

      <ConfigGroup
        title={uiText("Codemode 与连接策略")}
        description={
          scope === "project"
            ? uiText("项目未单独设置时继承全局设置（全局默认开启），降低长会话工具定义上下文占用。")
            : uiText("开启后将 MCP 工具以轻量脚本沙箱暴露，降低长会话上下文占用。")
        }
      >
        <SettingRow
          label={uiText("自动启用 Codemode")}
          keyName="autoEnableCodemode"
          control={
            scope === "project" ? (
              <TriStateControl
                value={autoVal === undefined ? "" : String(autoVal)}
                defaultLabel={uiText("继承全局")}
                trueLabel={uiText("启用")}
                falseLabel={uiText("关闭")}
                ariaLabel={uiText("自动启用 Codemode")}
                onChange={async (raw) => {
                  const value = raw === "" ? null : raw === "true";
                  setSaving(true);
                  setErrMsg("");
                  try {
                    const res = await setMcpAutoEnableCodemodeApi({
                      scope,
                      projectId: project?.projectId,
                      autoEnableCodemode: value
                    });
                    setData(res);
                    onConfigChanged?.();
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
                  } finally {
                    setSaving(false);
                  }
                }}
              />
            ) : (
              <ToggleSwitch
                checked={autoVal !== false}
                disabled={saving}
                ariaLabel={uiText("自动启用 Codemode")}
                onChange={async (checked) => {
                  setSaving(true);
                  setErrMsg("");
                  try {
                    const res = await setMcpAutoEnableCodemodeApi({
                      scope,
                      projectId: project?.projectId,
                      autoEnableCodemode: checked
                    });
                    setData(res);
                    onConfigChanged?.();
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
                  } finally {
                    setSaving(false);
                  }
                }}
              />
            )
          }
        />
      </ConfigGroup>

      <ConfigBlock
        title={uiText("MCP 服务列表 (mcp.json)")}
        description={uiText("兼容 Pi 1.8.0 stdio（command 与 args 分离）与 Streamable HTTP；支持单服务隔离测试连接。")}
        badge={<span class="cfg-nav-badge">{data?.servers.length ?? 0}</span>}
        actions={
          <div class="ui-btn-group" ref={moreWrapRef} style={{ position: "relative" }}>
            <button
              ref={moreTriggerRef}
              type="button"
              class={`ui-icon-btn ui-icon-btn-sm ${moreMenuOpen ? "is-on" : ""}`}
              aria-label={uiText("更多操作")}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((v) => !v)}
            >
              <MoreHorizontalIcon size={16} />
            </button>
            <button
              type="button"
              class="ui-btn ui-btn-primary ui-btn-sm"
              onClick={() => {
                resetForm();
                setFormOpen(true);
              }}
            >
              <PlusIcon size={13} />
              <span>{uiText("添加服务")}</span>
            </button>
            {moreMenuOpen ? (
              <div class="header-more-menu" role="menu" aria-label={uiText("MCP 服务操作")}>
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setImportOpen(true);
                  }}
                >
                  <DownloadIcon size={14} />
                  <span>{uiText("从其他工具导入…")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  disabled={loading}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void load();
                  }}
                >
                  <RefreshIcon size={14} />
                  <span>{uiText("重新加载配置")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="header-menu-item"
                  onClick={async () => {
                    setMoreMenuOpen(false);
                    if (!showLog) {
                      try {
                        const log = await fetchMcpLogApi();
                        setMcpLogText(log.exists ? log.content : uiText("暂无 ~/.pi/agent/mcp.log 日志。"));
                      } catch {
                        setMcpLogText(uiText("读取 mcp.log 失败"));
                      }
                    }
                    setShowLog((v) => !v);
                  }}
                >
                  <FileTextIcon size={14} />
                  <span>{showLog ? uiText("隐藏 mcp.log") : uiText("查看 mcp.log")}</span>
                </button>
              </div>
            ) : null}
          </div>
        }
      >
        {showLog ? (
          <div class="cfg-subcard">
            <div class="cfg-section-head">
              <code class="cfg-key-chip">~/.pi/agent/mcp.log</code>
              <div class="cfg-row-actions">
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(mcpLogText);
                    onNotify(uiText("已复制 mcp.log 内容"), "info");
                  }}
                >
                  <CopyIcon size={12} />
                  <span>{uiText("复制")}</span>
                </button>
                <button type="button" class="btn-ghost-sm" onClick={() => setShowLog(false)}>
                  {uiText("关闭")}
                </button>
              </div>
            </div>
            <pre class="cfg-pre-preview">{mcpLogText}</pre>
          </div>
        ) : null}

        {oauthFlow ? (
          <div class="cfg-editor-card">
            <div class="cfg-section-head">
              <strong>
                {uiText("MCP OAuth 登录 · ")}
                {oauthFlow.serverName} ({oauthFlow.status})
              </strong>
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={async () => {
                  await cancelMcpLoginApi(oauthFlow.flowId).catch(() => {});
                  setOauthFlow(null);
                }}
              >
                {uiText("关闭")}
              </button>
            </div>
            {oauthFlow.authUrl ? (
              <div class="oauth-url-row">
                <a href={oauthFlow.authUrl} target="_blank" rel="noopener noreferrer" class="btn-primary" style={{ textDecoration: "none" }}>
                  {uiText("打开授权页面")}
                </a>
              </div>
            ) : null}
            {oauthFlow.status === "waiting_input" ? (
              <form
                class="cfg-toolbar"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setErrMsg("");
                  try {
                    const next = await submitMcpLoginInputApi(oauthFlow.flowId, oauthInput);
                    setOauthFlow(next);
                    setOauthInput("");
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : uiText("提交授权输入失败"));
                  }
                }}
              >
                <input
                  type="text"
                  class="cfg-input is-mono"
                  style={{ flex: "1 1 240px" }}
                  placeholder={oauthFlow.promptMessage || uiText("输入回调 URL 或授权码…")}
                  value={oauthInput}
                  onInput={(e) => setOauthInput(e.currentTarget.value)}
                />
                <button type="submit" class="btn-primary">
                  {uiText("提交")}
                </button>
              </form>
            ) : null}
            {oauthFlow.logLines.length > 0 ? <pre class="oauth-log-pre">{oauthFlow.logLines.join("\n")}</pre> : null}
          </div>
        ) : null}

        {formOpen ? (
          <div class="cfg-editor-card">
            <div class="cfg-section-head">
              <h4 class="cfg-section-title">
                {editingOriginal
                  ? uiText("编辑 MCP 服务 · {0} ({1})", editingOriginal.name, editingOriginal.scope)
                  : uiText("新增 MCP 服务 ({0})", scope === "project" ? uiText("项目") : uiText("全局"))}
              </h4>
              <button
                type="button"
                class="btn-ghost-sm"
                aria-label={uiText("关闭表单")}
                onClick={() => {
                  setFormOpen(false);
                  resetForm();
                }}
              >
                <CloseIcon size={14} />
              </button>
            </div>

            <div class="cfg-editor-fields">
              <SettingRow
                label={uiText("服务名称 *")}
                keyName="name"
                control={
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    required
                    pattern="[A-Za-z0-9_-]+"
                    disabled={Boolean(editingOriginal)}
                    placeholder="context7 / github-mcp"
                    value={srvName}
                    onInput={(e) => setSrvName(e.currentTarget.value)}
                  />
                }
              />
              <SettingRow
                label={uiText("传输类型")}
                keyName="type"
                control={
                  <div class="cfg-tristate" role="radiogroup" aria-label={uiText("传输类型")}>
                    {([
                      ["stdio", "stdio"],
                      ["http", "Streamable HTTP"],
                      ...((editingOriginal?.scope ?? scope) === "project"
                        ? ([["project_override", uiText("项目覆写")]] as const)
                        : ([] as const))
                    ] as const).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        role="radio"
                        aria-checked={srvKind === val}
                        class={`cfg-tristate-btn ${srvKind === val ? "is-active" : ""}`}
                        onClick={() => setSrvKind(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                }
              />
              <SettingRow
                label={uiText("暴露策略")}
                keyName="exposure"
                control={
                  <Select<McpExposureMode>
                    id="mcp-srv-exposure"
                    label={uiText("暴露策略")}
                    value={srvExposure}
                    options={[
                      { value: "codemode", label: uiText("codemode — 通过 Codemode 编排（省上下文）") },
                      { value: "direct", label: uiText("direct — 直接注入系统工具列表") },
                      { value: "deferred", label: uiText("deferred — 配合 tool_search 按需检索") },
                      { value: "codemode-deferred", label: uiText("codemode-deferred — Codemode 延迟加载") },
                      { value: "hidden", label: uiText("hidden — 对模型隐藏（仅手动调试）") }
                    ]}
                    onChange={setSrvExposure}
                  />
                }
              />
              <SettingRow
                label={uiText("启用此 MCP 服务")}
                keyName="enabled"
                control={
                  <ToggleSwitch
                    checked={srvEnabled}
                    ariaLabel={uiText("启用此 MCP 服务")}
                    onChange={setSrvEnabled}
                  />
                }
              />

              {srvKind === "stdio" ? (
                <>
                  <SettingRow
                    label={uiText("可执行命令")}
                    keyName="command"
                    description={uiText("仅填单个可执行文件名，参数填入下方 args。")}
                    control={
                      <input
                        type="text"
                        class="cfg-input is-mono"
                        required
                        placeholder="npx"
                        value={srvCommand}
                        onInput={(e) => setSrvCommand(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("工作目录")}
                    keyName="cwd"
                    control={
                      <input
                        type="text"
                        class="cfg-input is-mono"
                        placeholder="/path/to/cwd"
                        value={srvCwd}
                        onInput={(e) => setSrvCwd(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("命令参数（每行一个）")}
                    keyName="args"
                    vertical
                    control={
                      <textarea
                        rows={3}
                        class="cfg-textarea is-mono"
                        placeholder={"-y\n@modelcontextprotocol/server-filesystem"}
                        value={srvArgsText}
                        onInput={(e) => setSrvArgsText(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("环境变量（KEY=VALUE）")}
                    keyName="env"
                    description={uiText("支持 ${ENV_VAR} 与 !command 占位符")}
                    vertical
                    control={
                      <textarea
                        rows={3}
                        class="cfg-textarea is-mono"
                        placeholder="GITHUB_TOKEN=${GITHUB_TOKEN}"
                        value={srvEnvText}
                        onInput={(e) => setSrvEnvText(e.currentTarget.value)}
                      />
                    }
                  />
                </>
              ) : srvKind === "http" ? (
                <>
                  <SettingRow
                    label={uiText("Streamable HTTP URL *")}
                    keyName="url"
                    vertical
                    control={
                      <input
                        type="url"
                        class="cfg-input is-mono"
                        required
                        placeholder="https://mcp.example.com/mcp"
                        value={srvUrl}
                        onInput={(e) => setSrvUrl(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("请求头（Header: Value）")}
                    keyName="headers"
                    vertical
                    control={
                      <textarea
                        rows={3}
                        class="cfg-textarea is-mono"
                        placeholder="Authorization: Bearer ${API_TOKEN}"
                        value={srvHeadersText}
                        onInput={(e) => setSrvHeadersText(e.currentTarget.value)}
                      />
                    }
                  />
                  {(editingOriginal?.scope ?? scope) === "global" ? (
                    <SettingRow
                      label={uiText("OAuth Provider 透传")}
                      keyName="auth.provider"
                      description={uiText("留空或填入 auth.json 中的 provider ID（仅全局有效）")}
                      control={
                        <input
                          type="text"
                          class="cfg-input is-mono"
                          placeholder={uiText("留空或填入 auth.json 中的 provider ID")}
                          value={srvAuthProvider}
                          onInput={(e) => setSrvAuthProvider(e.currentTarget.value)}
                        />
                      }
                    />
                  ) : null}
                </>
              ) : null}

              <SettingRow
                label={uiText("服务说明")}
                keyName="description"
                vertical
                control={
                  <input
                    type="text"
                    class="cfg-input"
                    value={srvDescription}
                    onInput={(e) => setSrvDescription(e.currentTarget.value)}
                  />
                }
              />
            </div>

            <div class="cfg-service-actions">
              <button
                type="button"
                class="btn-secondary"
                onClick={() => {
                  setFormOpen(false);
                  resetForm();
                }}
              >
                {uiText("取消")}
              </button>
              <button type="button" class="btn-primary" disabled={saving} onClick={() => void handleSaveForm()}>
                <CheckIcon size={13} />
                <span>{saving ? uiText("保存中…") : uiText("保存服务配置")}</span>
              </button>
            </div>
          </div>
        ) : null}

        {loading && !data ? (
          <div class="cfg-empty-inline">
            <span class="cfg-empty-inline-main">{uiText("正在加载 MCP 服务列表…")}</span>
          </div>
        ) : !data || data.servers.length === 0 ? (
          !formOpen ? (
            <ConfigEmptyState
              icon={<PlugIcon size={20} />}
              title={uiText("连接外部工具与数据源 (mcp.json)")}
              description={uiText("支持 stdio 与 Streamable HTTP 服务；也可一键从 Claude、Cursor、VS Code 或 Codex 迁移现有配置。")}
              actions={
                <>
                  <button
                    type="button"
                    class="btn-primary"
                    onClick={() => {
                      resetForm();
                      setFormOpen(true);
                    }}
                  >
                    <PlusIcon size={13} />
                    <span>{uiText("新增 MCP 服务")}</span>
                  </button>
                  <button type="button" class="btn-secondary" onClick={() => setImportOpen(true)}>
                    <DownloadIcon size={13} />
                    <span>{uiText("从其他工具导入")}</span>
                  </button>
                </>
              }
            />
          ) : null
        ) : (
          <div class="cfg-inset-list">
            {data.servers.map((srv) => {
              const probe = testResults[`${srv.scope}:${srv.name}`];
              const isTesting = testingName === `${srv.scope}:${srv.name}`;
              const cmdLine =
                typeof srv.config.command === "string"
                  ? `${srv.config.command} ${Array.isArray(srv.config.args) ? srv.config.args.join(" ") : ""}`.trim()
                  : typeof srv.config.url === "string"
                    ? srv.config.url
                    : "";
              return (
                <div key={`${srv.scope}:${srv.name}`} class="cfg-setting-row is-vertical">
                  <div class="cfg-mcp-row-v3">
                    <div class="cfg-list-row-main">
                      <div class="cfg-list-row-title">
                        <span class={`ui-dot ${srv.enabled ? "ui-dot-active" : "ui-dot-off"}`} aria-hidden="true" />
                        <span>{srv.name}</span>
                        {srv.managedPreset ? <span class="ui-badge ui-badge-sm">{uiText("内置")}</span> : null}
                        {!srv.enabled ? <span class="ui-badge ui-badge-sm ui-badge-warn">{uiText("已停用")}</span> : null}
                        <span class="cfg-mcp-meta">
                          {srv.transport} · {srv.scope === "project" ? uiText("项目") : uiText("全局")}
                        </span>
                      </div>
                      <div class="cfg-list-row-sub mono" title={cmdLine || undefined}>
                        {cmdLine || uiText("继承自全局定义")}
                      </div>
                    </div>

                    <div class="cfg-row-actions">
                      <button
                        type="button"
                        class="btn-secondary"
                        disabled={isTesting}
                        onClick={async () => {
                          const key = `${srv.scope}:${srv.name}`;
                          setTestingName(key);
                          try {
                            const r = await testSingleMcpServerApi({
                              name: srv.name,
                              scope: srv.scope,
                              projectId: project?.projectId
                            });
                            setTestResults((prev) => ({ ...prev, [key]: r }));
                          } catch (err) {
                            setErrMsg(err instanceof Error ? err.message : uiText("测试连接失败"));
                          } finally {
                            setTestingName(null);
                          }
                        }}
                      >
                        <BoltIcon size={12} />
                        <span>{isTesting ? uiText("探测中…") : uiText("测试连接")}</span>
                      </button>

                      {srv.transport === "http" ? (
                        <>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={async () => {
                              try {
                                const flow = await startMcpLoginApi({
                                  name: srv.name,
                                  scope: srv.scope,
                                  projectId: project?.projectId
                                });
                                setOauthFlow(flow);
                              } catch (err) {
                                setErrMsg(err instanceof Error ? err.message : uiText("启动 OAuth 登录失败"));
                              }
                            }}
                          >
                            OAuth
                          </button>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={async () => {
                              try {
                                await logoutMcpServerApi({
                                  name: srv.name,
                                  scope: srv.scope,
                                  projectId: project?.projectId
                                });
                                onNotify(uiText("已清除 {0} OAuth 凭据", srv.name), "info");
                              } catch (err) {
                                setErrMsg(err instanceof Error ? err.message : uiText("清除 OAuth 凭据失败"));
                              }
                            }}
                          >
                            {uiText("登出")}
                          </button>
                        </>
                      ) : null}

                      <ToggleSwitch
                        checked={srv.enabled}
                        disabled={saving}
                        ariaLabel={uiText("启用或停用 {0}", srv.name)}
                        onChange={() => void handleToggleEnabled(srv)}
                      />

                      <button type="button" class="btn-ghost-sm" onClick={() => openEditForm(srv)}>
                        {uiText("编辑")}
                      </button>
                      <button
                        type="button"
                        class="btn-ghost-sm danger"
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          setErrMsg("");
                          try {
                            const res = await deleteMcpServerApi({
                              scope: srv.scope,
                              projectId: project?.projectId,
                              name: srv.name
                            });
                            setData(res);
                            onServersLoaded?.(res.servers.length);
                            onConfigChanged?.();
                          } catch (err) {
                            setErrMsg(err instanceof Error ? err.message : uiText("删除 MCP 服务失败"));
                          } finally {
                            setSaving(false);
                          }
                        }}
                        aria-label={uiText("删除 MCP {0}", srv.name)}
                      >
                        <TrashIcon size={13} />
                      </button>
                    </div>
                  </div>

                  {probe ? (
                    <div
                      class={`cfg-banner ${probe.ok ? "is-accent" : "is-danger"}`}
                      style={{ padding: "8px 12px", width: "100%" }}
                    >
                      <div class="cfg-banner-content">
                        <strong>
                          {probe.ok
                            ? uiText("单服连接正常 ({0} ms · 发现 {1} 个工具)", probe.durationMs, probe.tools.length)
                            : uiText("连接失败：{0}", probe.state)}
                        </strong>
                        {probe.tools.length > 0 ? (
                          <div class="cfg-field-hint mono">
                            {probe.tools.slice(0, 12).map((t) => t.name).join(", ")}
                            {probe.tools.length > 12 ? ` … (+${probe.tools.length - 12})` : ""}
                          </div>
                        ) : null}
                        {probe.errors.length > 0 ? (
                          <div class="cfg-field-hint">{probe.errors.join(" | ")}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </ConfigBlock>

      <ConfigBlock
        title={uiText("网页搜索与浏览器 MCP 预设")}
        description={uiText("Pi Studio 一键部署的 Web Fetch / Search 与无头浏览器 MCP 开关。")}
        actions={
          <button type="button" class="btn-secondary" onClick={() => setShowWebTools((v) => !v)}>
            {showWebTools ? uiText("收起网页工具预设") : uiText("展开网页工具预设")}
          </button>
        }
      >
        {showWebTools ? (
          <WebToolsSettings />
        ) : (
          <div class="wb-empty-note">{uiText("需要快速开启内置联网搜索、网页抓取或浏览器控制时，点击右上角展开配置。")}</div>
        )}
      </ConfigBlock>

      <McpImportModal
        open={importOpen}
        scope={scope}
        project={project}
        onClose={() => setImportOpen(false)}
        onNotify={onNotify}
        onImported={(payload, trustReq) => {
          setData(payload);
          onServersLoaded?.(payload.servers.length);
          if (trustReq) onTrustRequired?.();
          onConfigChanged?.();
        }}
      />
    </div>
  );
}
