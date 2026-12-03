import { useCallback, useEffect, useState } from "preact/hooks";
import type { ConfigScope, SkillEntryInfo, SkillsOverviewPayload } from "@shared/types";
import { deleteSkillApi, fetchSkillsOverview, upsertSkillApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { CheckIcon, PlusIcon, RefreshIcon, TrashIcon, WarningIcon } from "../Icons";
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

  const selectEntry = (s: SkillEntryInfo) => {
    setCreatingNew(false);
    setSelectedId(s.id);
    setDirName(s.dirName);
    setName(s.name);
    setDescription(s.description);
    setDisableModelInvocation(s.disableModelInvocation);
    setBody(s.body);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchSkillsOverview(project?.projectId);
      setData(res);
      if (res.skills.length > 0 && !selectedId && !creatingNew) {
        selectEntry(res.skills[0]!);
      } else if (selectedId) {
        const refreshed = res.skills.find((x) => x.id === selectedId);
        if (refreshed) selectEntry(refreshed);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取 Skills 失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, selectedId, creatingNew]);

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

  const handleSave = async () => {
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
  };

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-banner">
        <div class="cfg-banner-content">
          <strong>{uiText("Pi 1.8.0 Skill 资源发现（全局 / .agents / 项目 / 已安装包）")}</strong>
          <span class="cfg-field-hint">
            {uiText("同名 Skill 按发现优先级自动覆盖；勾选 disable-model-invocation 后仅允许用户显式调用 /skill:name。")}
          </span>
        </div>
        <div class="cfg-banner-actions">
          <button
            type="button"
            class="btn-secondary"
            disabled={loading}
            onClick={() => void load()}
          >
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
        </div>
      </div>

      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <div class="cfg-split">
        <div class="cfg-list">
          {!data || data.skills.length === 0 ? (
            <div class="cfg-list-row">
              <span class="wb-empty-note">{uiText("尚未发现 Skill；点击右上角新建。")}</span>
            </div>
          ) : (
            data.skills.map((s) => (
              <div
                key={s.id}
                class={`cfg-list-row ${!creatingNew && selectedId === s.id ? "is-selected" : ""}`}
                style={{ cursor: "pointer" }}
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
              </div>
            ))
          )}
        </div>

        <div class="settings-card">
          <div class="settings-card-head">
            <span class="settings-card-title">
              {creatingNew
                ? uiText("新建 Skill ({0})", scope === "project" ? uiText("项目 .pi/skills") : uiText("全局 ~/.pi/agent/skills"))
                : current
                  ? `${current.name} · ${current.source}`
                  : uiText("请选择或新建 Skill")}
            </span>
            {!creatingNew && current?.editable ? (
              <button
                type="button"
                class="btn-ghost-sm danger"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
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
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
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

              <div class="cfg-grid-2">
                <div class="cfg-field">
                  <label class="cfg-field-label">{uiText("目录名 (dirName · 小写与连字符)")}</label>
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
                  <label class="cfg-field-label">{uiText("Frontmatter name *")}</label>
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
                  <label class="cfg-field-label">{uiText("触发描述 (description · 决定模型何时自动加载)")}</label>
                  <input
                    type="text"
                    class="cfg-input"
                    required
                    readOnly={!canEdit}
                    placeholder={uiText("例如：在用户请求安全审计、审查鉴权或校验 SQL 注入时使用。")}
                    value={description}
                    onInput={(e) => setDescription(e.currentTarget.value)}
                  />
                </div>
              </div>

              <label class="cfg-check-row">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={disableModelInvocation}
                  onChange={(e) => setDisableModelInvocation(e.currentTarget.checked)}
                />
                <span>{uiText("disable-model-invocation（仅允许通过 /skill:name 手动调用）")}</span>
              </label>

              <textarea
                class="cfg-code-editor"
                readOnly={!canEdit}
                value={body}
                onInput={(e) => setBody(e.currentTarget.value)}
              />

              {canEdit ? (
                <div class="cfg-row-actions" style={{ justifyContent: "flex-end" }}>
                  <button type="button" class="btn-primary" disabled={saving} onClick={() => void handleSave()}>
                    <CheckIcon size={13} />
                    <span>{saving ? uiText("保存中…") : uiText("保存 SKILL.md")}</span>
                  </button>
                </div>
              ) : (
                <div class="wb-empty-note">{uiText("来自只读目录（~/.agents、.agents 或已安装包）的 Skill 仅支持查看。")}</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
