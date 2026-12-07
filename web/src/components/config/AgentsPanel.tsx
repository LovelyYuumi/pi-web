import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  AgentRoleEntry,
  AgentsOverviewPayload,
  ConfigScope,
  SafeModelInfo,
  ThinkingLevel
} from "@shared/types";
import { deleteAgentRoleApi, fetchAgentsOverview, upsertAgentRoleApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { PlusIcon, RefreshIcon, SearchIcon, TrashIcon, UsersIcon, WarningIcon } from "../Icons";
import { Select } from "../Select";
import { ConfigEmptyState, DirtySaveBar, PathCopyChip } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const ALL_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;
const READONLY_TOOLS = ["read", "grep", "find", "ls"];
const DEFAULT_ROLE_BODY = [
  "# Agent 角色指令",
  "",
  "- 说明你的核心职责、关注维度与输出结构。",
  "- 引用实际读取到的文件路径与验证命令输出。"
].join("\n");

type RoleFilter = "all" | "builtin" | "editable" | "external";

interface AgentsPanelProps {
  active: boolean;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  availableModels: SafeModelInfo[];
  configRevision?: number;
  lastConfigResource?: string;
  onNotify: NotifyFn;
  onConfigChanged?: () => void;
}

function sourceLabel(source: AgentRoleEntry["source"]): string {
  switch (source) {
    case "builtin":
      return uiText("内置预设");
    case "global":
      return uiText("全局 .pi");
    case "project":
      return uiText("项目 .pi");
    case "global-agents":
      return uiText("全局 .agents");
    case "global-claude":
      return uiText("全局 .claude");
    case "project-agents":
      return uiText("项目 .agents");
    case "project-claude":
      return uiText("项目 .claude");
  }
}

function roleKey(role: AgentRoleEntry): string {
  return `${role.source}:${role.path || role.name}`;
}

export function AgentsPanel({
  active,
  scope,
  project,
  availableModels,
  configRevision = 0,
  lastConfigResource,
  onNotify,
  onConfigChanged
}: AgentsPanelProps) {
  const [data, setData] = useState<AgentsOverviewPayload | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const [creatingNew, setCreatingNew] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<RoleFilter>("all");

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState<string>("");
  const [tools, setTools] = useState<string[]>([...READONLY_TOOLS]);
  const [body, setBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");
  const roleNameRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (creatingNew) roleNameRef.current?.focus();
  }, [creatingNew]);

  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  const creatingRef = useRef(creatingNew);
  creatingRef.current = creatingNew;

  const selectRole = useCallback((r: AgentRoleEntry) => {
    setCreatingNew(false);
    setSelectedKey(roleKey(r));
    setName(r.name);
    setDescription(r.description);
    setModel(r.model || "");
    setThinking(r.thinking || "");
    setTools([...r.tools]);
    setBody(r.body);
    setErrMsg("");
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchAgentsOverview(project?.projectId);
      setData(res);
      const cur = selectedKeyRef.current;
      if (!creatingRef.current) {
        const refreshed = cur ? res.roles.find((r) => roleKey(r) === cur) : undefined;
        if (refreshed) {
          selectRole(refreshed);
        } else if (res.roles.length > 0) {
          selectRole(res.roles[0]!);
        }
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 Agent 角色列表失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, selectRole]);

  useEffect(() => {
    void load();
  }, [load]);

  const roles = data?.roles ?? [];
  const selectedRole = useMemo(
    () => (creatingNew ? null : roles.find((r) => roleKey(r) === selectedKey) ?? null),
    [creatingNew, roles, selectedKey]
  );

  const isDirty = useMemo(() => {
    if (creatingNew) {
      return Boolean(name.trim() || description.trim() || model || thinking || body !== DEFAULT_ROLE_BODY
        || tools.join() !== READONLY_TOOLS.join());
    }
    if (!selectedRole) return false;
    const sameTools =
      tools.length === selectedRole.tools.length &&
      tools.every((t, i) => t === selectedRole.tools[i]);
    return (
      name !== selectedRole.name ||
      description !== selectedRole.description ||
      model !== (selectedRole.model || "") ||
      thinking !== (selectedRole.thinking || "") ||
      !sameTools ||
      body !== selectedRole.body
    );
  }, [creatingNew, selectedRole, name, description, model, thinking, tools, body]);

  const autoRefresh = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: ["agents", "trust"],
    isDirty,
    onReload: load
  });

  const filteredRoles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return roles.filter((r) => {
      if (filterMode === "builtin" && !r.isBuiltin) return false;
      if (filterMode === "editable" && !r.editable) return false;
      if (filterMode === "external" && (r.isBuiltin || r.editable)) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.tools.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [roles, filterMode, searchQuery]);

  const effectiveScope: ConfigScope = project ? scope : "global";

  const modelOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string }> = [
      { value: "", label: uiText("继承主会话当前模型") }
    ];
    for (const m of availableModels) {
      const val = `${m.provider}/${m.id}`;
      if (seen.has(val)) continue;
      seen.add(val);
      opts.push({ value: val, label: `${m.provider} / ${m.name || m.id}` });
    }
    if (model && !seen.has(model)) {
      opts.push({ value: model, label: model });
    }
    return opts;
  }, [availableModels, model]);

  const thinkingOptions = useMemo(
    () => [
      { value: "", label: uiText("跟随主会话或默认") },
      { value: "off", label: "off" },
      { value: "minimal", label: "minimal" },
      { value: "low", label: "low" },
      { value: "medium", label: "medium" },
      { value: "high", label: "high" },
      { value: "xhigh", label: "xhigh" }
    ],
    []
  );

  const toggleTool = (toolName: string) => {
    setTools((prev) => {
      const has = prev.includes(toolName);
      if (has) {
        const next = prev.filter((t) => t !== toolName);
        return next.length > 0 ? next : prev;
      }
      return ALL_TOOLS.filter((t) => t === toolName || prev.includes(t));
    });
  };

  const handleSave = async () => {
    setSaving(true);
    setErrMsg("");
    try {
      const targetScope: ConfigScope =
        !creatingNew && selectedRole?.editable
          ? selectedRole.source === "project"
            ? "project"
            : "global"
          : effectiveScope;
      const res = await upsertAgentRoleApi({
        scope: targetScope,
        projectId: project?.projectId,
        name: name.trim(),
        description: description.trim(),
        model: model.trim() || undefined,
        thinking: (thinking || "") as ThinkingLevel | "",
        tools,
        body
      });
      setData(res);
      const saved = res.roles.find(
        (r) =>
          r.name === name.trim().toLowerCase() &&
          r.source === (targetScope === "project" ? "project" : "global")
      );
      if (saved) selectRole(saved);
      onNotify(
        uiText("已保存 Agent 角色「{0}」（重连 {1} 个空闲会话）", name.trim().toLowerCase(), res.reloaded ?? 0),
        "info"
      );
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存 Agent 角色失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (target: AgentRoleEntry) => {
    if (!target.editable) return;
    setSaving(true);
    setErrMsg("");
    try {
      const res = await deleteAgentRoleApi({
        scope: target.source === "project" ? "project" : "global",
        projectId: project?.projectId,
        name: target.name
      });
      setData(res);
      if (res.roles.length > 0) selectRole(res.roles[0]!);
      else setCreatingNew(true);
      onNotify(
        target.overridesBuiltin
          ? uiText("已删除覆写，已恢复内置角色「{0}」", target.name)
          : uiText("已删除 Agent 角色「{0}」", target.name),
        "info"
      );
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("删除 Agent 角色失败"));
    } finally {
      setSaving(false);
    }
  };

  const startNew = () => {
    setCreatingNew(true);
    setSelectedKey("");
    setName("");
    setDescription("");
    setModel("");
    setThinking("");
    setTools([...READONLY_TOOLS]);
    setBody(DEFAULT_ROLE_BODY);
    setErrMsg("");
  };

  return (
    <div class="cfg-panel-inner cfg-agents">
      <ExternalUpdateBanner
        visible={autoRefresh.hasExternalUpdate}
        onReload={autoRefresh.acceptExternalUpdate}
        onDismiss={autoRefresh.dismissExternalUpdate}
      />

      {errMsg ? (
        <div class="cfg-banner-alert is-danger" role="alert">
          <WarningIcon size={14} />
          <span>{errMsg}</span>
        </div>
      ) : null}

      <div class="cfg-split-pane">
        <div class="cfg-master-pane">
          <div class="cfg-master-head">
            <div class="cfg-agent-toolbar">
              <search>
                <label class="cfg-master-search">
                  <SearchIcon size={14} />
                  <input
                    type="search"
                    aria-label={uiText("搜索角色名、工具或职责…")}
                    value={searchQuery}
                    onInput={(e) => setSearchQuery(e.currentTarget.value)}
                    placeholder={uiText("搜索角色")}
                  />
                </label>
              </search>
              <button type="button" class="btn-primary btn-xs" onClick={startNew}>
                <PlusIcon size={13} />
                <span>{uiText("新建")}</span>
              </button>
              <button type="button" class="btn-ghost btn-icon-xs" aria-label={uiText("刷新")}
                title={uiText("刷新")} disabled={loading} onClick={() => void load()}>
                <RefreshIcon size={14} />
              </button>
            </div>

            <div class="cfg-master-filters">
              {(
                [
                  ["all", uiText("全部"), roles.length],
                  ["builtin", uiText("内置"), roles.filter((r) => r.isBuiltin).length],
                  ["editable", uiText("可编辑"), roles.filter((r) => r.editable).length],
                  ["external", uiText("外部只读"), roles.filter((r) => !r.isBuiltin && !r.editable).length]
                ] as const
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  class={`cfg-filter-pill ${filterMode === id ? "is-active" : ""}`}
                  aria-pressed={filterMode === id}
                  onClick={() => setFilterMode(id)}
                >
                  {label} · {count}
                </button>
              ))}
            </div>
          </div>

          <div class="cfg-master-list">
            {loading && roles.length === 0 ? (
              <div class="cfg-master-empty">{uiText("加载中…")}</div>
            ) : filteredRoles.length === 0 ? (
              <div class="cfg-master-empty">{uiText("没有匹配的 Agent 角色")}</div>
            ) : (
              filteredRoles.map((r) => {
                const key = roleKey(r);
                const activeItem = !creatingNew && key === selectedKey;
                const isReadonlyTools = !r.tools.includes("write") && !r.tools.includes("edit") && !r.tools.includes("bash");
                return (
                  <button
                    key={key}
                    type="button"
                    class={`cfg-list-item-btn ${activeItem ? "is-selected" : ""}`}
                    aria-current={activeItem ? "true" : undefined}
                    onClick={() => selectRole(r)}
                  >
                    <div class="cfg-list-row-main">
                      <div class="cfg-list-row-title">
                        <span>{r.name}</span>
                        <span class="cfg-origin-pill">{sourceLabel(r.source)}</span>
                        {r.blockedByTrust ? <span class="cfg-origin-pill is-warn">{uiText("项目信任限制")}</span> : null}
                        {r.shadowedBy ? <span class="cfg-origin-pill is-warn">{uiText("被 {0} 覆写", r.shadowedBy)}</span> : null}
                      </div>
                      <div class="cfg-list-row-sub is-clamped">{r.description}</div>
                      <div class="cfg-list-row-sub">
                        {isReadonlyTools ? uiText("只读") : uiText("可读写/命令")} · {r.tools.join(", ")}
                        {r.model ? ` · ${r.model}` : ""}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div class="cfg-detail-pane">
          {!creatingNew && !selectedRole ? (
            <div class="cfg-detail-body">
              <ConfigEmptyState
                icon={<UsersIcon size={24} />}
                title={uiText("选择或创建 Agent 角色")}
                description={uiText("内置提供 researcher（只读调研）、coder（工程实现）与 reviewer（只读审查），支持自定义工具集、独立模型与系统提示词。")}
                actions={
                  <button type="button" class="btn-primary" onClick={startNew}>
                    <PlusIcon size={13} />
                    <span>{uiText("新建 Agent 角色")}</span>
                  </button>
                }
              />
            </div>
          ) : (
            <>
              <div class="cfg-detail-head">
                <div class="cfg-detail-head-main">
                  <div class="cfg-detail-title-row">
                    <UsersIcon size={18} /><h2 class="cfg-detail-title">
                      {creatingNew ? uiText("新建 Agent 角色") : selectedRole!.name}
                    </h2>
                  </div>
                  <p class="cfg-field-hint">
                    {creatingNew
                      ? uiText("将保存到 {0}", effectiveScope === "project" ? ".pi/agents/<name>.md" : "~/.pi/agent/agents/<name>.md")
                      : selectedRole!.isBuiltin
                        ? uiText("内置只读预设；点击保存将在当前作用域生成同名覆写文件。")
                        : selectedRole!.editable
                          ? uiText("YAML Frontmatter + Markdown 系统提示词（{0}）", sourceLabel(selectedRole!.source))
                          : uiText("来自外部只读目录（{0}），保存将创建当前作用域可编辑副本。", sourceLabel(selectedRole!.source))}
                  </p>
                  {!creatingNew && selectedRole?.path ? <PathCopyChip path={selectedRole.path} /> : null}
                </div>
                {!creatingNew && selectedRole?.editable ? (
                  <div class="cfg-detail-actions">
                    <button
                      type="button"
                      class="btn-danger btn-sm"
                      disabled={saving}
                      onClick={() => void handleDelete(selectedRole)}
                    >
                      <TrashIcon size={13} />
                      <span>{selectedRole.overridesBuiltin ? uiText("删除覆写（恢复内置）") : uiText("删除")}</span>
                    </button>
                  </div>
                ) : null}
              </div>

              <div class="cfg-detail-body">
                <div class="cfg-agent-identity">
                  <label class="cfg-field">
                    <span class="cfg-field-label" title={uiText("用于 /agent <名称> 调用")}>{uiText("角色标识 (/agent)")}</span>
                    <input
                      type="text"
                      ref={roleNameRef}
                      class="cfg-input"
                      value={name}
                      disabled={!creatingNew && Boolean(selectedRole)}
                      onInput={(e) => setName(e.currentTarget.value)}
                      autoCapitalize="none"
                      spellcheck={false}
                      placeholder="researcher / tester / sec-audit"
                    />
                  </label>

                  <label class="cfg-field">
                    <span class="cfg-field-label">{uiText("职责描述（主 Agent 调度依据）")}</span>
                    <textarea
                      class="cfg-textarea"
                      rows={2}
                      value={description}
                      onInput={(e) => setDescription(e.currentTarget.value)}
                      placeholder={uiText("一句话说明该角色擅长处理哪类子任务")}
                    />
                  </label>
                </div>

                <div class="cfg-agent-defaults">
                  <div class="cfg-field">
                    <label class="cfg-field-label" for="agent-role-model">{uiText("默认模型")}</label>
                    <Select
                      id="agent-role-model"
                      label={uiText("默认模型")}
                      value={model}
                      options={modelOptions}
                      onChange={setModel}
                    />
                  </div>

                  <div class="cfg-field">
                    <label class="cfg-field-label" for="agent-role-thinking">{uiText("默认思考档位")}</label>
                    <Select
                      id="agent-role-thinking"
                      label={uiText("默认思考档位")}
                      value={thinking}
                      options={thinkingOptions}
                      onChange={setThinking}
                    />
                  </div>
                </div>

                <div class="cfg-field cfg-agent-permissions" role="group" aria-labelledby="agent-role-tools">
                  <div class="cfg-field-label-row">
                    <span class="cfg-field-label" id="agent-role-tools">{uiText("允许工具集（--tools）")}</span>
                    <div class="cfg-row-actions">
                      <button type="button" class="btn-ghost btn-xs" onClick={() => setTools([...READONLY_TOOLS])}>
                        {uiText("仅只读")}
                      </button>
                      <button type="button" class="btn-ghost btn-xs" onClick={() => setTools([...ALL_TOOLS])}>
                        {uiText("全部工具")}
                      </button>
                    </div>
                  </div>
                  <div class="cfg-tools-grid">
                    {ALL_TOOLS.map((toolName) => {
                      const checked = tools.includes(toolName);
                      return (
                        <label key={toolName} class={`cfg-tool-chip ${checked ? "is-checked" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTool(toolName)}
                          />
                          <code>{toolName}</code>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <label class="cfg-field">
                  <span class="cfg-field-label">{uiText("系统提示词（Markdown 正文）")}</span>
                  <textarea
                    class="cfg-code-editor"
                    rows={7}
                    value={body}
                    onInput={(e) => setBody(e.currentTarget.value)}
                    placeholder={uiText("描述该角色的工作纪律、搜索方式与输出要求…")}
                  />
                </label>
              </div>

              {(isDirty || selectedRole?.isBuiltin) ? (
                <div class="cfg-detail-foot">
                  <DirtySaveBar
                    dirtyCount={isDirty ? 1 : 0}
                    showWhenClean={selectedRole?.isBuiltin}
                    scopeText={sourceLabel(!creatingNew && selectedRole?.editable ? selectedRole.source : effectiveScope)}
                    saving={saving}
                    saveLabel={selectedRole?.isBuiltin ? uiText("生成覆写并保存") : uiText("保存角色")}
                    onReset={() => {
                      if (selectedRole) selectRole(selectedRole);
                      else startNew();
                    }}
                    onSave={() => void handleSave()}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
