import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import { expandPromptTemplate } from "@shared/prompt-template";
import type { ConfigScope, PromptTemplateEntry, PromptsOverviewPayload } from "@shared/types";
import { deletePromptApi, fetchPromptsOverview, upsertPromptApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { CheckIcon, PlusIcon, RefreshIcon, TrashIcon } from "../Icons";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface PromptsPanelProps {
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onConfigChanged?: () => void;
}

export function PromptsPanel({
  scope,
  project,
  onNotify,
  onTrustRequired,
  onConfigChanged
}: PromptsPanelProps) {
  const [data, setData] = useState<PromptsOverviewPayload | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [creatingNew, setCreatingNew] = useState(false);
  const [fileName, setFileName] = useState("");
  const [description, setDescription] = useState("");
  const [argumentHint, setArgumentHint] = useState("");
  const [body, setBody] = useState("");
  const [sampleArgs, setSampleArgs] = useState('Button "check accessibility" src/Button.tsx');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const selectPrompt = (p: PromptTemplateEntry) => {
    setCreatingNew(false);
    setSelectedId(p.id);
    setFileName(p.fileName);
    setDescription(p.description);
    setArgumentHint(p.argumentHint || "");
    setBody(p.body);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchPromptsOverview(project?.projectId);
      setData(res);
      if (res.prompts.length > 0 && !selectedId && !creatingNew) {
        selectPrompt(res.prompts[0]!);
      } else if (selectedId) {
        const refreshed = res.prompts.find((x) => x.id === selectedId);
        if (refreshed) selectPrompt(refreshed);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取提示词模板失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, selectedId, creatingNew]);

  useEffect(() => {
    void load();
  }, [load]);

  const current = data?.prompts.find((p) => p.id === selectedId) ?? null;
  const activeScope: ConfigScope = creatingNew ? scope : current?.source === "project" ? "project" : "global";
  const canEdit = creatingNew || Boolean(current?.editable);

  const previewText = useMemo(() => expandPromptTemplate(body, sampleArgs), [body, sampleArgs]);

  const handleSave = async () => {
    const cleanFile = fileName.trim();
    if (!cleanFile) {
      setErrMsg(uiText("请填写模板文件名（如 review.md）"));
      return;
    }
    setSaving(true);
    setErrMsg("");
    try {
      const res = await upsertPromptApi({
        scope: activeScope,
        projectId: project?.projectId,
        fileName: cleanFile,
        description: description.trim(),
        argumentHint: argumentHint.trim() || undefined,
        body
      });
      setData(res);
      setCreatingNew(false);
      const norm = cleanFile.endsWith(".md") ? cleanFile : `${cleanFile}.md`;
      setSelectedId(`${activeScope}:${norm}`);
      if (res.trustRequired) {
        onTrustRequired?.();
        onNotify(uiText("项目模板已保存（需在「项目信任」中批准后加载）"), "warning");
      } else {
        onNotify(uiText("已保存提示词模板 /{0}", norm.replace(/\.md$/, "")), "info");
      }
      onConfigChanged?.();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("保存提示词模板失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-banner">
        <div class="cfg-banner-content">
          <strong>{uiText("Pi 提示词模板 (prompts/*.md)")}</strong>
          <span class="cfg-field-hint">
            {uiText("支持 /name 参数调用，语法支持 $1、$2、$@、$ARGUMENTS、${1:-default} 与 ${@:2}。")}
          </span>
        </div>
        <div class="cfg-banner-actions">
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
              setFileName("review.md");
              setDescription("Review component code quality");
              setArgumentHint("<component> [focus]");
              setBody("Review $1 in $3 with focus on ${2:-correctness and accessibility}.\nExtra args: ${@:3}");
            }}
          >
            <PlusIcon size={13} />
            <span>{uiText("新建模板")}</span>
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
          {!data || data.prompts.length === 0 ? (
            <div class="cfg-list-row">
              <span class="wb-empty-note">{uiText("尚未发现提示词模板；点击右上角新建。")}</span>
            </div>
          ) : (
            data.prompts.map((p) => (
              <div
                key={p.id}
                class={`cfg-list-row ${!creatingNew && selectedId === p.id ? "is-selected" : ""}`}
                style={{ cursor: "pointer" }}
                onClick={() => selectPrompt(p)}
              >
                <div class="cfg-list-row-main">
                  <div class="cfg-list-row-title">
                    <code>/{p.commandName}</code>
                    <span class={`cfg-origin-pill ${p.source === "project" ? "is-project" : ""}`}>{p.source}</span>
                  </div>
                  <div class="cfg-list-row-sub">{p.description || p.fileName}</div>
                </div>
              </div>
            ))
          )}
        </div>

        <div class="settings-card">
          <div class="settings-card-head">
            <span class="settings-card-title">
              {creatingNew
                ? uiText("新建模板 ({0})", scope === "project" ? uiText("项目 .pi/prompts") : uiText("全局 ~/.pi/agent/prompts"))
                : current
                  ? `/${current.commandName} · ${current.fileName}`
                  : uiText("请选择或新建模板")}
            </span>
            {!creatingNew && current?.editable ? (
              <button
                type="button"
                class="btn-ghost-sm danger"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  try {
                    const res = await deletePromptApi({
                      scope: current.source === "project" ? "project" : "global",
                      projectId: project?.projectId,
                      fileName: current.fileName
                    });
                    setData(res);
                    setSelectedId("");
                    onNotify(uiText("已删除模板 {0}", current.fileName), "info");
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
            <div class="wb-empty-note">{uiText("在左侧选择一个模板即可编辑，并可在下方沙箱实时预览参数展开效果。")}</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div class="cfg-grid-2">
                <div class="cfg-field">
                  <label class="cfg-field-label">{uiText("文件名 (*.md) *")}</label>
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    required
                    disabled={!creatingNew}
                    placeholder="review.md"
                    value={fileName}
                    onInput={(e) => setFileName(e.currentTarget.value)}
                  />
                </div>
                <div class="cfg-field">
                  <label class="cfg-field-label">{uiText("参数提示 (argument-hint · 可选)")}</label>
                  <input
                    type="text"
                    class="cfg-input is-mono"
                    readOnly={!canEdit}
                    placeholder="<file> [focus]"
                    value={argumentHint}
                    onInput={(e) => setArgumentHint(e.currentTarget.value)}
                  />
                </div>
                <div class="cfg-field is-span-2">
                  <label class="cfg-field-label">{uiText("斜杠命令摘要 (description)")}</label>
                  <input
                    type="text"
                    class="cfg-input"
                    readOnly={!canEdit}
                    value={description}
                    onInput={(e) => setDescription(e.currentTarget.value)}
                  />
                </div>
              </div>

              <textarea
                class="cfg-code-editor"
                style={{ minHeight: "200px" }}
                readOnly={!canEdit}
                value={body}
                onInput={(e) => setBody(e.currentTarget.value)}
              />

              <div class="cfg-field">
                <label class="cfg-field-label">{uiText("参数展开实时预览（模拟斜杠调用传参）")}</label>
                <input
                  type="text"
                  class="cfg-input is-mono"
                  value={sampleArgs}
                  onInput={(e) => setSampleArgs(e.currentTarget.value)}
                  placeholder='arg1 "quoted arg2" arg3'
                />
                <pre class="cfg-pre-preview">{previewText}</pre>
              </div>

              {canEdit ? (
                <div class="cfg-row-actions" style={{ justifyContent: "flex-end" }}>
                  <button type="button" class="btn-primary" disabled={saving} onClick={() => void handleSave()}>
                    <CheckIcon size={13} />
                    <span>{saving ? uiText("保存中…") : uiText("保存模板")}</span>
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
