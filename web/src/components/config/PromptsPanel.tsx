import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { expandPromptTemplate } from "@shared/prompt-template";
import type { ConfigScope, PromptTemplateEntry, PromptsOverviewPayload } from "@shared/types";
import { deletePromptApi, fetchPromptsOverview, upsertPromptApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { PlusIcon, RefreshIcon, TrashIcon } from "../Icons";
import { ConfigBlock, DirtySaveBar, SettingRow } from "./SettingControls";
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

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const creatingNewRef = useRef(creatingNew);
  creatingNewRef.current = creatingNew;

  const selectPrompt = useCallback((p: PromptTemplateEntry) => {
    setCreatingNew(false);
    setSelectedId(p.id);
    setFileName(p.fileName);
    setDescription(p.description);
    setArgumentHint(p.argumentHint || "");
    setBody(p.body);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchPromptsOverview(project?.projectId);
      setData(res);
      const curId = selectedIdRef.current;
      if (res.prompts.length > 0 && !curId && !creatingNewRef.current) {
        selectPrompt(res.prompts[0]!);
      } else if (curId) {
        const refreshed = res.prompts.find((x) => x.id === curId);
        if (refreshed) selectPrompt(refreshed);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取提示词模板失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId, selectPrompt]);

  useEffect(() => {
    void load();
  }, [load]);

  const current = data?.prompts.find((p) => p.id === selectedId) ?? null;
  const activeScope: ConfigScope = creatingNew ? scope : current?.source === "project" ? "project" : "global";
  const canEdit = creatingNew || Boolean(current?.editable);

  const dirtyCount = useMemo(() => {
    if (!canEdit) return 0;
    if (creatingNew) return 1;
    if (!current) return 0;
    let n = 0;
    if (description !== current.description) n++;
    if (argumentHint !== (current.argumentHint || "")) n++;
    if (body !== current.body) n++;
    return n;
  }, [canEdit, creatingNew, current, description, argumentHint, body]);

  const previewText = useMemo(() => expandPromptTemplate(body, sampleArgs), [body, sampleArgs]);

  const handleSave = useCallback(async () => {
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
  }, [activeScope, argumentHint, body, description, fileName, onConfigChanged, onNotify, onTrustRequired, project?.projectId]);

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ConfigBlock
        title={uiText("Pi 提示词模板 (prompts/*.md)")}
        description={uiText("支持 /name 参数调用，语法支持 $1、$2、$@、$ARGUMENTS、${1:-default} 与 ${@:2}。")}
        badge={<span class="cfg-nav-badge">{data?.prompts.length ?? 0}</span>}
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
                setFileName("review.md");
                setDescription("Review component code quality");
                setArgumentHint("<component> [focus]");
                setBody("Review $1 in $3 with focus on ${2:-correctness and accessibility}.\nExtra args: ${@:3}");
              }}
            >
              <PlusIcon size={13} />
              <span>{uiText("新建模板")}</span>
            </button>
          </>
        }
      >
        <div class="cfg-split">
          <div class="cfg-inset-list">
            {!data || data.prompts.length === 0 ? (
              <div class="cfg-list-row">
                <span class="wb-empty-note">{uiText("尚未发现提示词模板；点击右上角新建。")}</span>
              </div>
            ) : (
              data.prompts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  class={`cfg-list-item-btn ${!creatingNew && selectedId === p.id ? "is-selected" : ""}`}
                  onClick={() => selectPrompt(p)}
                >
                  <div class="cfg-list-row-main">
                    <div class="cfg-list-row-title">
                      <code>/{p.commandName}</code>
                      <span class={`cfg-origin-pill ${p.source === "project" ? "is-project" : ""}`}>{p.source}</span>
                    </div>
                    <div class="cfg-list-row-sub">{p.description || p.fileName}</div>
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
                    ? uiText("新建模板 ({0})", scope === "project" ? uiText("项目 .pi/prompts") : uiText("全局 ~/.pi/agent/prompts"))
                    : current
                      ? `/${current.commandName} · ${current.fileName}`
                      : uiText("请选择或新建模板")}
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
                      const res = await deletePromptApi({
                        scope: current.source === "project" ? "project" : "global",
                        projectId: project?.projectId,
                        fileName: current.fileName
                      });
                      setData(res);
                      setSelectedId("");
                      onNotify(uiText("已删除模板 {0}", current.fileName), "info");
                      onConfigChanged?.();
                    } catch (err) {
                      setErrMsg(err instanceof Error ? err.message : uiText("删除模板失败"));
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
              <>
                <div class="cfg-inset-list">
                  <SettingRow
                    label={uiText("文件名 (*.md) *")}
                    keyName="fileName"
                    control={
                      <input
                        type="text"
                        class="cfg-input is-mono"
                        required
                        disabled={!creatingNew}
                        placeholder="review.md"
                        value={fileName}
                        onInput={(e) => setFileName(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("参数提示")}
                    keyName="argument-hint"
                    control={
                      <input
                        type="text"
                        class="cfg-input is-mono"
                        readOnly={!canEdit}
                        placeholder="<file> [focus]"
                        value={argumentHint}
                        onInput={(e) => setArgumentHint(e.currentTarget.value)}
                      />
                    }
                  />
                  <SettingRow
                    label={uiText("斜杠命令摘要")}
                    keyName="description"
                    vertical
                    control={
                      <input
                        type="text"
                        class="cfg-input"
                        readOnly={!canEdit}
                        value={description}
                        onInput={(e) => setDescription(e.currentTarget.value)}
                      />
                    }
                  />
                </div>

                <textarea
                  class="cfg-code-editor"
                  style={{ minHeight: "200px" }}
                  readOnly={!canEdit}
                  value={body}
                  onInput={(e) => setBody(e.currentTarget.value)}
                />

                <div class="cfg-subcard">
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
              </>
            )}
          </div>
        </div>
      </ConfigBlock>

      <DirtySaveBar
        dirtyCount={dirtyCount}
        scopeText={creatingNew ? (scope === "project" ? ".pi/prompts" : "~/.pi/agent/prompts") : current?.fileName || "prompts/*.md"}
        saving={saving}
        saveLabel={uiText("保存模板")}
        onReset={() => {
          if (creatingNew) {
            setCreatingNew(false);
            if (data?.prompts.length) selectPrompt(data.prompts[0]!);
          } else if (current) {
            selectPrompt(current);
          }
        }}
        onSave={() => void handleSave()}
      />
    </div>
  );
}
