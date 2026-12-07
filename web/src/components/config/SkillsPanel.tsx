import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigScope, SkillEntryInfo, SkillsOverviewPayload } from "@shared/types";
import { deleteSkillApi, fetchSkillsOverview, upsertSkillApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { CloseIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon, WandIcon, WarningIcon } from "../Icons";
import { ConfigEmptyState, DirtySaveBar, PathCopyChip, ToggleSwitch } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const SKILLS_WATCH_RESOURCES = ["skills"] as const;

interface SkillsPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onConfigChanged?: () => void;
}

type SkillFilterMode = "all" | "editable" | "readonly";

interface StarterSkillPreset {
  dirName: string;
  name: string;
  description: string;
  body: string;
}

const STARTER_SKILLS: ReadonlyArray<StarterSkillPreset> = [
  {
    dirName: "code-review-guide",
    name: "code-review-guide",
    description: "当用户要求评审改动、排查回归风险、检查边界条件或安全隐患时自动加载。",
    body: [
      "# Code Review Checklist",
      "",
      "## 审查顺序",
      "1. 先确认变更意图与影响范围，识别入口与状态边界。",
      "2. 重点核查错误处理、竞态条件、权限校验与资源释放。",
      "3. 明确区分阻塞问题与可选建议，指出对应文件路径与行号。"
    ].join("\n")
  },
  {
    dirName: "release-checklist",
    name: "release-checklist",
    description: "当用户准备发布版本、整理 CHANGELOG、核对版本号或打包验证时自动加载。",
    body: [
      "# Release Verification",
      "",
      "## 发布前检查",
      "1. 确认版本号、Lock 文件与发布说明保持一致。",
      "2. 运行完整类型检查、生产构建与测试套件。",
      "3. 核对构建产物与安装脚本无破坏性回归。"
    ].join("\n")
  }
];

function formatSkillSource(source: SkillEntryInfo["source"]): string {
  switch (source) {
    case "global-pi":
      return uiText("全局 Pi");
    case "global-agents":
      return uiText("全局 .agents");
    case "project-pi":
      return uiText("项目 .pi");
    case "project-agents":
      return uiText("项目 .agents");
    case "package":
      return uiText("扩展包");
  }
}

export function SkillsPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  scope,
  project,
  onNotify,
  onTrustRequired,
  onConfigChanged
}: SkillsPanelProps) {
  const [data, setData] = useState<SkillsOverviewPayload | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [creatingNew, setCreatingNew] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterMode, setFilterMode] = useState<SkillFilterMode>("all");
  const [bodyViewMode, setBodyViewMode] = useState<"preview" | "source">("preview");
  const [dirName, setDirName] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [disableModelInvocation, setDisableModelInvocation] = useState(false);
  const [body, setBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const creatingNewRef = useRef(creatingNew);
  creatingNewRef.current = creatingNew;

  const selectEntry = useCallback((s: SkillEntryInfo) => {
    setCreatingNew(false);
    setSelectedId(s.id);
    setDirName(s.dirName);
    setName(s.name);
    setDescription(s.description);
    setDisableModelInvocation(s.disableModelInvocation);
    setBody(s.body);
    setBodyViewMode(s.editable ? "source" : "preview");
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchSkillsOverview(project?.projectId);
      setData(res);
      const curId = selectedIdRef.current;
      if (res.skills.length > 0 && !curId && !creatingNewRef.current) {
        selectEntry(res.skills[0]!);
      } else if (curId) {
        const refreshed = res.skills.find((x) => x.id === curId);
        if (refreshed) selectEntry(refreshed);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 Skills 失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, selectEntry]);

  useEffect(() => {
    void load();
  }, [load]);

  const startCreate = (preset?: StarterSkillPreset) => {
    setCreatingNew(true);
    setSelectedId("");
    setDirName(preset?.dirName ?? "");
    setName(preset?.name ?? "");
    setDescription(preset ? uiText(preset.description) : "");
    setDisableModelInvocation(false);
    setBody(preset?.body ?? "# Skill Instructions\n\n");
    setBodyViewMode("source");
    setErrMsg("");
  };

  const allSkills = data?.skills ?? [];
  const counts = useMemo(() => {
    let editable = 0;
    let readonly = 0;
    for (const s of allSkills) {
      if (s.editable) editable++;
      else readonly++;
    }
    return { total: allSkills.length, editable, readonly };
  }, [allSkills]);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allSkills.filter((s) => {
      if (filterMode === "editable" && !s.editable) return false;
      if (filterMode === "readonly" && s.editable) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.dirName.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.source.toLowerCase().includes(q)
      );
    });
  }, [allSkills, searchQuery, filterMode]);

  const current = allSkills.find((s) => s.id === selectedId) ?? null;
  const activeScope: ConfigScope = creatingNew
    ? scope
    : current?.source === "project-pi"
      ? "project"
      : "global";
  const canEdit = creatingNew || Boolean(current?.editable);

  const dirtyCount = useMemo(() => {
    if (!canEdit) return 0;
    if (creatingNew) {
      return dirName.trim() || name.trim() || description.trim() || disableModelInvocation || body !== "# Skill Instructions\n\n"
        ? 1
        : 0;
    }
    if (!current) return 0;
    let n = 0;
    if (name !== current.name) n++;
    if (description !== current.description) n++;
    if (disableModelInvocation !== current.disableModelInvocation) n++;
    if (body !== current.body) n++;
    return n;
  }, [canEdit, creatingNew, current, dirName, name, description, disableModelInvocation, body]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: SKILLS_WATCH_RESOURCES,
    isDirty: dirtyCount > 0,
    onReload: load
  });

  const handleSave = useCallback(async () => {
    const cleanDir = (dirName || name).trim();
    if (!cleanDir || !name.trim() || !description.trim()) {
      setErrMsg(uiText("请填写 Skill 目录名、名称与触发描述 (description)"));
      return;
    }
    setSaving(true);
    setErrMsg("");
    try {
      const res = await upsertSkillApi({
        scope: activeScope,
        projectId: project?.projectId,
        dirName: cleanDir,
        name: name.trim(),
        description: description.trim(),
        disableModelInvocation,
        body
      });
      setData(res);
      const nextId = `${activeScope === "project" ? "project-pi" : "global-pi"}:${cleanDir}`;
      const saved = res.skills.find((x) => x.id === nextId);
      if (saved) {
        selectEntry(saved);
      } else {
        setCreatingNew(false);
        setSelectedId(nextId);
      }
      if (res.trustRequired) {
        onTrustRequired?.();
        onNotify(uiText("项目 Skill 已保存（需在「项目信任」中批准后加载）"), "warning");
      } else {
        onNotify(uiText("已保存 Skill {0}", name.trim()), "info");
      }
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存 Skill 失败"));
    } finally {
      setSaving(false);
    }
  }, [activeScope, body, description, dirName, disableModelInvocation, name, onConfigChanged, onNotify, onTrustRequired, project?.projectId, selectEntry]);

  const showEmptyStage = !loading && data !== null && allSkills.length === 0 && !creatingNew;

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

      {showEmptyStage ? (
        <ConfigEmptyState
          icon={<WandIcon size={20} />}
          title={uiText("为 Pi 整理可复用的领域技能")}
          description={uiText("Pi 会在模型判断匹配触发描述时自动加载 SKILL.md，也可通过 /skill:name 显式触发；支持全局 ~/.pi 与项目 .pi 作用域。")}
          actions={
            <>
              <button type="button" class="btn-primary" onClick={() => startCreate()}>
                <PlusIcon size={13} />
                <span>{uiText("新建 Skill")}</span>
              </button>
              <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
                <RefreshIcon size={13} />
                <span>{uiText("刷新")}</span>
              </button>
            </>
          }
        >
          <div class="cfg-starter-section">
            <div class="cfg-starter-heading">{uiText("从常见技能骨架起步")}</div>
            <div class="cfg-starter-grid">
              {STARTER_SKILLS.map((preset) => (
                <button
                  key={preset.dirName}
                  type="button"
                  class="cfg-starter-card"
                  onClick={() => startCreate(preset)}
                >
                  <div class="cfg-starter-card-top">
                    <span class="cfg-starter-code">/skill:{preset.name}</span>
                    <span class="cfg-starter-cta">{uiText("使用此骨架 →")}</span>
                  </div>
                  <div class="cfg-starter-title">{preset.dirName}/SKILL.md</div>
                  <div class="cfg-starter-desc">{uiText(preset.description)}</div>
                </button>
              ))}
            </div>
          </div>
        </ConfigEmptyState>
      ) : (
        <>
          <div class="cfg-action-strip">
            <div class="cfg-action-strip-meta">
              <span class="cfg-nav-badge">{uiText("共 {0} 个 Skill", counts.total)}</span>
              <span class="cfg-action-strip-summary">
                {uiText("可编辑 {0} · 只读来源 {1}；同名按发现优先级覆盖", counts.editable, counts.readonly)}
              </span>
            </div>
            <div class="cfg-row-actions">
              <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
                <RefreshIcon size={13} />
                <span>{uiText("刷新")}</span>
              </button>
              <button type="button" class="btn-primary" onClick={() => startCreate()}>
                <PlusIcon size={13} />
                <span>{uiText("新建 Skill")}</span>
              </button>
            </div>
          </div>

          <div class="cfg-split-pane">
            <div class="cfg-master-pane">
              <div class="cfg-master-head">
                <label class="cfg-master-search" aria-label={uiText("筛选 Skill")}>
                  <SearchIcon size={13} />
                  <input
                    type="text"
                    placeholder={uiText("搜索名称、描述或目录…")}
                    value={searchQuery}
                    onInput={(e) => setSearchQuery(e.currentTarget.value)}
                  />
                  {searchQuery ? (
                    <button
                      type="button"
                      class="cfg-search-clear"
                      aria-label={uiText("清空搜索")}
                      onClick={() => setSearchQuery("")}
                    >
                      <CloseIcon size={12} />
                    </button>
                  ) : null}
                </label>

                <div class="cfg-master-filters" role="group" aria-label={uiText("按来源筛选 Skill")}>
                  <button
                    type="button"
                    class={`cfg-filter-pill ${filterMode === "all" ? "is-active" : ""}`}
                    onClick={() => setFilterMode("all")}
                  >
                    {uiText("全部")} ({counts.total})
                  </button>
                  <button
                    type="button"
                    class={`cfg-filter-pill ${filterMode === "editable" ? "is-active" : ""}`}
                    onClick={() => setFilterMode("editable")}
                  >
                    {uiText("可编辑")} ({counts.editable})
                  </button>
                  <button
                    type="button"
                    class={`cfg-filter-pill ${filterMode === "readonly" ? "is-active" : ""}`}
                    onClick={() => setFilterMode("readonly")}
                  >
                    {uiText("只读")} ({counts.readonly})
                  </button>
                </div>
              </div>

              <div class="cfg-master-list">
                {loading && !data ? (
                  <div class="cfg-master-empty">{uiText("正在扫描 Skills…")}</div>
                ) : filteredSkills.length === 0 ? (
                  <div class="cfg-master-empty">
                    <span>{uiText("未找到匹配的 Skill。")}</span>
                    {(searchQuery || filterMode !== "all") ? (
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        onClick={() => {
                          setSearchQuery("");
                          setFilterMode("all");
                        }}
                      >
                        {uiText("清空筛选")}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  filteredSkills.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      class={`cfg-list-item-btn ${!creatingNew && selectedId === s.id ? "is-selected" : ""}`}
                      onClick={() => selectEntry(s)}
                    >
                      <div class="cfg-list-row-main">
                        <div class="cfg-list-row-title">
                          <span>{s.name}</span>
                          <span class={`cfg-origin-pill ${s.source.startsWith("project") ? "is-project" : ""}`}>
                            {formatSkillSource(s.source)}
                          </span>
                          {s.shadowedBy ? <span class="cfg-origin-pill is-warn">{uiText("被同名覆盖")}</span> : null}
                          {s.validationWarnings.length > 0 ? <span class="cfg-origin-pill is-warn">{uiText("待修正")}</span> : null}
                        </div>
                        <div class="cfg-list-row-sub is-clamped">{s.description || s.path}</div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div class="cfg-detail-pane">
              <div class="cfg-detail-head">
                <div class="cfg-detail-head-main">
                  <div class="cfg-detail-title-row">
                    <WandIcon size={18} /><h2 class="cfg-detail-title">
                      {creatingNew
                        ? uiText("新建 Skill ({0})", scope === "project" ? uiText("项目 .pi/skills") : uiText("全局 ~/.pi/agent/skills"))
                        : current
                          ? current.name
                          : uiText("请选择或新建 Skill")}
                    </h2>
                    {!creatingNew && current ? (
                      <>
                        <span class={`cfg-origin-pill ${current.source.startsWith("project") ? "is-project" : ""}`}>
                          {formatSkillSource(current.source)}
                        </span>
                        <span class="cfg-origin-pill">
                          {current.editable ? uiText("可编辑") : uiText("只读")}
                        </span>
                      </>
                    ) : null}
                  </div>
                  {!creatingNew && current?.path ? <PathCopyChip path={current.path} /> : null}
                </div>

                <div class="cfg-detail-actions">
                  {(creatingNew || current) ? (
                    <div class="cfg-mode-toggle" role="group" aria-label={uiText("正文视图模式")}>
                      <button
                        type="button"
                        class={`cfg-mode-btn ${bodyViewMode === "preview" ? "is-active" : ""}`}
                        onClick={() => setBodyViewMode("preview")}
                      >
                        {canEdit ? uiText("渲染预览") : uiText("阅读视图")}
                      </button>
                      <button
                        type="button"
                        class={`cfg-mode-btn ${bodyViewMode === "source" ? "is-active" : ""}`}
                        onClick={() => setBodyViewMode("source")}
                      >
                        {canEdit ? uiText("编辑正文") : uiText("查看源码")}
                      </button>
                    </div>
                  ) : null}

                  {!creatingNew && current?.editable ? (
                    <button
                      type="button"
                      class="btn-ghost-sm danger"
                      disabled={saving}
                      onClick={async () => {
                        setSaving(true);
                        setErrMsg("");
                        try {
                          const res = await deleteSkillApi({
                            scope: current.source === "project-pi" ? "project" : "global",
                            projectId: project?.projectId,
                            dirName: current.dirName
                          });
                          setData(res);
                          const next = res.skills[0];
                          if (next) selectEntry(next);
                          else setSelectedId("");
                          onNotify(uiText("已删除 Skill {0}", current.name), "info");
                          onConfigChanged?.();
                        } catch (err) {
                          setErrMsg(err instanceof Error ? err.message : uiText("删除 Skill 失败"));
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      <TrashIcon size={13} />
                      <span>{uiText("删除")}</span>
                    </button>
                  ) : null}
                </div>
              </div>

              <div class="cfg-detail-body">
                {!creatingNew && !current ? (
                  <div class="wb-empty-note">{uiText("在左侧选择一个 Skill 查看详情或编辑 Frontmatter 与正文。")}</div>
                ) : (
                  <>
                    {current?.shadowedBy ? (
                      <div class="cfg-banner is-warn">
                        <span>{uiText("此 Skill 已被更高优先级来源覆盖：{0}", current.shadowedBy)}</span>
                      </div>
                    ) : null}
                    {current && current.validationWarnings.length > 0 ? (
                      <div class="cfg-banner is-warn">
                        <div class="cfg-banner-content">
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
                            <WarningIcon size={13} />
                            <span>{uiText("Agent Skills 规范校验提示")}</span>
                          </div>
                          {current.validationWarnings.map((w, i) => (
                            <span key={i} class="cfg-field-hint">
                              • {w}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {!canEdit && bodyViewMode === "preview" ? (
                      <>
                        <div class="cfg-summary-card">
                          <div class="cfg-summary-label">
                            <span>{uiText("触发描述 (description)")}</span>
                            <span class="cfg-origin-pill">
                              {disableModelInvocation ? uiText("仅手动 /skill:{0}", name) : uiText("自动按需加载")}
                            </span>
                          </div>
                          <p class="cfg-summary-text">{description || uiText("（未提供触发描述）")}</p>
                        </div>

                        <div class="cfg-md-preview">
                          <SafeMarkdown text={body || ""} />
                        </div>
                      </>
                    ) : (
                      <>
                        <div class="cfg-detail-meta-grid">
                          <div class="cfg-field">
                            <div class="cfg-field-label-row">
                              <span class="cfg-field-label">{uiText("目录名")}</span>
                              <code class="cfg-key-chip">dirName</code>
                            </div>
                            <input
                              type="text"
                              class="cfg-input is-mono"
                              required
                              pattern="[a-z0-9]+(-[a-z0-9]+)*"
                              disabled={!creatingNew}
                              placeholder="my-code-review"
                              value={dirName}
                              onInput={(e) => {
                                setDirName(e.currentTarget.value);
                                if (creatingNew && !name) setName(e.currentTarget.value);
                              }}
                            />
                          </div>

                          <div class="cfg-field">
                            <div class="cfg-field-label-row">
                              <span class="cfg-field-label">Frontmatter name *</span>
                              <code class="cfg-key-chip">name</code>
                            </div>
                            <input
                              type="text"
                              class="cfg-input is-mono"
                              required
                              readOnly={!canEdit}
                              placeholder="my-code-review"
                              value={name}
                              onInput={(e) => setName(e.currentTarget.value)}
                            />
                          </div>

                          <div class="cfg-field is-span-2">
                            <div class="cfg-field-label-row">
                              <span class="cfg-field-label">{uiText("触发描述（决定模型何时自动加载该 Skill）")}</span>
                              <span class={`cfg-char-count ${description.length > 1024 ? "is-over" : ""}`}>
                                {description.length} / 1024
                              </span>
                            </div>
                            <textarea
                              rows={3}
                              class="cfg-textarea"
                              required
                              readOnly={!canEdit}
                              placeholder={uiText("例如：在用户请求安全审计、审查鉴权或校验 SQL 注入时使用。")}
                              value={description}
                              onInput={(e) => setDescription(e.currentTarget.value)}
                            />
                          </div>
                        </div>

                        <div class="cfg-editor-fields">
                          <div class="cfg-setting-row">
                            <div class="cfg-setting-info">
                              <div class="cfg-setting-label-line">
                                <span class="cfg-setting-label">{uiText("仅手动 /skill 调用")}</span>
                                <code class="cfg-key-chip">disable-model-invocation</code>
                              </div>
                              <p class="cfg-setting-desc">
                                {uiText("禁止模型自动发现与加载，仅由用户通过 /skill:name 显式触发。")}
                              </p>
                            </div>
                            <div class="cfg-setting-control">
                              <ToggleSwitch
                                checked={disableModelInvocation}
                                disabled={!canEdit}
                                ariaLabel={uiText("禁用模型自动调用")}
                                onChange={setDisableModelInvocation}
                              />
                            </div>
                          </div>
                        </div>

                        <div class="cfg-detail-divider">
                          <div class="cfg-field-label-row">
                            <span class="cfg-field-label">{uiText("SKILL.md 指令正文")}</span>
                            <span class="cfg-field-hint">
                              {canEdit
                                ? uiText("支持完整 Markdown 与代码块")
                                : uiText("来自只读来源，仅支持查看")}
                            </span>
                          </div>
                          {bodyViewMode === "preview" ? (
                            <div class="cfg-md-preview">
                              <SafeMarkdown text={body || ""} />
                            </div>
                          ) : (
                            <textarea
                              class="cfg-code-editor"
                              style={{ minHeight: "300px" }}
                              readOnly={!canEdit}
                              value={body}
                              onInput={(e) => setBody(e.currentTarget.value)}
                            />
                          )}
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>

              {dirtyCount > 0 ? (
                <div class="cfg-detail-foot">
                  <DirtySaveBar
                    dirtyCount={dirtyCount}
                    scopeText={creatingNew ? (scope === "project" ? ".pi/skills" : "~/.pi/agent/skills") : current?.dirName || "SKILL.md"}
                    saving={saving}
                    saveLabel={uiText("保存 SKILL.md")}
                    onReset={() => {
                      if (creatingNew) {
                        setCreatingNew(false);
                        if (data?.skills.length) selectEntry(data.skills[0]!);
                      } else if (current) {
                        selectEntry(current);
                      }
                    }}
                    onSave={() => void handleSave()}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
