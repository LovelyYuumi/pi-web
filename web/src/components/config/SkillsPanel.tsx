import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigScope, SkillEntryInfo, SkillsOverviewPayload } from "@shared/types";
import { deleteSkillApi, fetchSkillsOverview, upsertSkillApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { PlusIcon, RefreshIcon, TrashIcon, WarningIcon } from "../Icons";
import { ConfigBlock, DirtySaveBar, SettingRow, ToggleSwitch } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface SkillsPanelProps {
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onConfigChanged?: () => void;
}

export function SkillsPanel({
  scope,
  project,
  onNotify,
  onTrustRequired,
  onConfigChanged
}: SkillsPanelProps) {
  const [data, setData] = useState<SkillsOverviewPayload | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [creatingNew, setCreatingNew] = useState(false);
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

  const current = data?.skills.find((s) => s.id === selectedId) ?? null;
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
      setCreatingNew(false);
      setSelectedId(`${activeScope === "project" ? "project-pi" : "global-pi"}:${cleanDir}`);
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
  }, [activeScope, body, description, dirName, disableModelInvocation, name, onConfigChanged, onNotify, onTrustRequired, project?.projectId]);

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ConfigBlock
        title={uiText("Pi 1.8.0 Skill 资源发现（全局 / .agents / 项目 / 已安装包）")}
        description={uiText("同名 Skill 按发现优先级自动覆盖；启用禁止自动调用后仅允许用户显式触发 /skill:name。")}
        badge={<span class="cfg-nav-badge">{data?.skills.length ?? 0}</span>}
        actions={
          <>
            <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
              <RefreshIcon size={13} />
              <span>{uiText("刷新")}</span>
            </button>
            <button
              type="button"
              class="btn-primary"
              onClick={() => {
                setCreatingNew(true);
                setSelectedId("");
                setDirName("");
                setName("");
                setDescription("");
                setDisableModelInvocation(false);
                setBody("# Skill Instructions\n\n");
              }}
            >
              <PlusIcon size={13} />
              <span>{uiText("新建 Skill")}</span>
            </button>
          </>
        }
      >
        <div class="cfg-split">
          <div class="cfg-inset-list">
            {!data || data.skills.length === 0 ? (
              <div class="cfg-list-row">
                <span class="wb-empty-note">{uiText("尚未发现 Skill；点击右上角新建。")}</span>
              </div>
            ) : (
              data.skills.map((s) => (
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
                        {s.source}
                      </span>
                      {s.shadowedBy ? <span class="cfg-origin-pill is-warn">{uiText("被同名覆盖")}</span> : null}
                      {s.validationWarnings.length > 0 ? <span class="cfg-origin-pill is-warn">{uiText("待修正")}</span> : null}
                    </div>
                    <div class="cfg-list-row-sub">{s.description || s.path}</div>
                  </div>
                </button>
              ))
            )}
          </div>

          <div class="cfg-editor-card">
            <div class="cfg-section-head">
              <div>
                <h4 class="cfg-section-title">
                  {creatingNew
                    ? uiText("新建 Skill ({0})", scope === "project" ? uiText("项目 .pi/skills") : uiText("全局 ~/.pi/agent/skills"))
                    : current
                      ? `${current.name} · ${current.source}`
                      : uiText("请选择或新建 Skill")}
                </h4>
                {current?.path ? <code class="cfg-field-hint">{current.path}</code> : null}
              </div>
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
                      setSelectedId("");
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

                <div class="cfg-inset-list">
                  <SettingRow
                    label={uiText("目录名")}
                    keyName="dirName"
                    description={uiText("仅限小写字母与连字符")}
                    control={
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
                    }
                  />
                  <SettingRow
                    label="Frontmatter name *"
                    keyName="name"
                    control={
                      <input
                        type="text"
                        class="cfg-input is-mono"
                        required
                        readOnly={!canEdit}
                        placeholder="my-code-review"
                        value={name}
                        onInput={(e) => setName(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("触发描述")}
                    keyName="description"
                    description={uiText("决定模型何时自动加载该 Skill")}
                    vertical
                    control={
                      <input
                        type="text"
                        class="cfg-input"
                        required
                        readOnly={!canEdit}
                        placeholder={uiText("例如：在用户请求安全审计、审查鉴权或校验 SQL 注入时使用。")}
                        value={description}
                        onInput={(e) => setDescription(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("仅手动 /skill 调用")}
                    keyName="disable-model-invocation"
                    description={uiText("禁止模型自动发现与加载，仅由用户通过 /skill:name 显式触发。")}
                    control={
                      <ToggleSwitch
                        checked={disableModelInvocation}
                        disabled={!canEdit}
                        ariaLabel={uiText("禁用模型自动调用")}
                        onChange={setDisableModelInvocation}
                      />
                    }
                  />
                </div>

                <textarea
                  class="cfg-code-editor"
                  readOnly={!canEdit}
                  value={body}
                  onInput={(e) => setBody(e.currentTarget.value)}
                />

                {!canEdit ? (
                  <div class="wb-empty-note">{uiText("来自只读目录（~/.agents、.agents 或已安装包）的 Skill 仅支持查看。")}</div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </ConfigBlock>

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
  );
}
