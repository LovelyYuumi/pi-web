import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { expandPromptTemplate } from "@shared/prompt-template";
import type { ConfigScope, PromptTemplateEntry, PromptsOverviewPayload } from "@shared/types";
import { deletePromptApi, fetchPromptsOverview, upsertPromptApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { CloseIcon, PlusIcon, RefreshIcon, SearchIcon, SlashIcon, TrashIcon } from "../Icons";
import { ConfigEmptyState, DirtySaveBar, PathCopyChip } from "./SettingControls";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const PROMPTS_WATCH_RESOURCES = ["prompts"] as const;

interface PromptsPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
  onConfigChanged?: () => void;
}

interface StarterPromptPreset {
  fileName: string;
  commandName: string;
  title: string;
  description: string;
  argumentHint: string;
  sampleArgs: string;
  body: string;
}

const STARTER_PROMPTS: ReadonlyArray<StarterPromptPreset> = [
  {
    fileName: "review.md",
    commandName: "review",
    title: "代码与改动审查",
    description: "针对指定文件或目录开展聚焦式代码审查，默认聚焦正确性与可维护性。",
    argumentHint: "<path> [focus]",
    sampleArgs: 'src/server/auth.ts "concurrency and error paths"',
    body: [
      "请重点审查 `$1` 的实现与近期改动。",
      "审查焦点：${2:-正确性、边界条件与异常处理}。",
      "补充要求：${@:3}"
    ].join("\n\n")
  },
  {
    fileName: "test.md",
    commandName: "test",
    title: "补充单元测试",
    description: "围绕目标模块设计与编写高信号单元测试，覆盖正常路径与回归边界。",
    argumentHint: "<module> [framework]",
    sampleArgs: "src/pi/frontmatter.ts vitest",
    body: [
      "请为 `$1` 补充完整的单元测试（测试框架：${2:-vitest}）。",
      "重点覆盖边界输入、错误分支和回归场景；附加上下文：${@:3}"
    ].join("\n\n")
  },
  {
    fileName: "explain.md",
    commandName: "explain",
    title: "架构与数据流解读",
    description: "用清晰的模块边界与调用链梳理目标目录或符号的工作原理。",
    argumentHint: "<target>",
    sampleArgs: "web/src/components/TurnList.tsx",
    body: [
      "请结合实际代码解读 `$ARGUMENTS` 的核心职责、数据流向与关键状态切换。",
      "只基于真实读到的代码事实作答，最后列出相关文件与符号清单。"
    ].join("\n\n")
  }
];

const TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; hint: string }> = [
  { token: "$1", hint: "第 1 个参数" },
  { token: "$2", hint: "第 2 个参数" },
  { token: "$@", hint: "全部参数" },
  { token: "$ARGUMENTS", hint: "全部参数（同 $@）" },
  { token: "${1:-default}", hint: "带默认值的第 1 个参数" },
  { token: "${@:2}", hint: "从第 2 个起的剩余参数" }
];

export function PromptsPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  scope,
  project,
  onNotify,
  onTrustRequired,
  onConfigChanged
}: PromptsPanelProps) {
  const [data, setData] = useState<PromptsOverviewPayload | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [creatingNew, setCreatingNew] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [fileName, setFileName] = useState("");
  const [description, setDescription] = useState("");
  const [argumentHint, setArgumentHint] = useState("");
  const [body, setBody] = useState("");
  const [sampleArgs, setSampleArgs] = useState('Button "check accessibility" src/Button.tsx');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);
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

  const startCreate = (preset?: StarterPromptPreset) => {
    const activePreset = preset ?? STARTER_PROMPTS[0]!;
    setCreatingNew(true);
    setSelectedId("");
    setFileName(preset ? activePreset.fileName : "custom.md");
    setDescription(preset ? uiText(activePreset.description) : "");
    setArgumentHint(preset ? activePreset.argumentHint : "<target> [focus]");
    setBody(
      preset
        ? activePreset.body
        : "针对 `$1` 完成以下任务，重点关注 ${2:-准确性与清晰度}。\n\n补充参数：${@:3}"
    );
    if (preset) setSampleArgs(preset.sampleArgs);
    setErrMsg("");
  };

  const allPrompts = data?.prompts ?? [];
  const filteredPrompts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allPrompts;
    return allPrompts.filter(
      (p) =>
        p.commandName.toLowerCase().includes(q) ||
        p.fileName.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
  }, [allPrompts, searchQuery]);

  const current = allPrompts.find((p) => p.id === selectedId) ?? null;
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

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: PROMPTS_WATCH_RESOURCES,
    isDirty: dirtyCount > 0,
    onReload: load
  });

  const previewText = useMemo(() => expandPromptTemplate(body, sampleArgs), [body, sampleArgs]);
  const displayCommandName = useMemo(() => {
    if (!creatingNew && current) return current.commandName;
    return fileName.trim().replace(/\.md$/i, "") || "command";
  }, [creatingNew, current, fileName]);

  const insertVariable = (token: string) => {
    if (!canEdit) return;
    const el = bodyTextareaRef.current;
    if (!el) {
      setBody((prev) => (prev ? `${prev} ${token}` : token));
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? start;
    const next = `${body.slice(0, start)}${token}${body.slice(end)}`;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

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
      const norm = cleanFile.endsWith(".md") ? cleanFile : `${cleanFile}.md`;
      const nextId = `${activeScope}:${norm}`;
      const saved = res.prompts.find((x) => x.id === nextId);
      if (saved) {
        selectPrompt(saved);
      } else {
        setCreatingNew(false);
        setSelectedId(nextId);
      }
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
  }, [activeScope, argumentHint, body, description, fileName, onConfigChanged, onNotify, onTrustRequired, project?.projectId, selectPrompt]);

  const showEmptyStage = !loading && data !== null && allPrompts.length === 0 && !creatingNew;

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
          icon={<SlashIcon size={20} />}
          title={uiText("用斜杠命令复用高频提示词")}
          description={uiText("在 prompts/*.md 中定义模板后，即可在对话输入框输入 /模板名 参数 快速展开并发送；支持全局 ~/.pi 与项目 .pi 作用域。")}
          actions={
            <>
              <button type="button" class="btn-primary" onClick={() => startCreate()}>
                <PlusIcon size={13} />
                <span>{uiText("新建空白模板")}</span>
              </button>
              <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
                <RefreshIcon size={13} />
                <span>{uiText("刷新")}</span>
              </button>
            </>
          }
        >
          <div class="cfg-starter-section">
            <div class="cfg-starter-heading">{uiText("选择一个常用模板直接开始编辑")}</div>
            <div class="cfg-starter-grid">
              {STARTER_PROMPTS.map((preset) => (
                <button
                  key={preset.fileName}
                  type="button"
                  class="cfg-starter-card"
                  onClick={() => startCreate(preset)}
                >
                  <div class="cfg-starter-card-top">
                    <span class="cfg-starter-code">/{preset.commandName}</span>
                    <span class="cfg-starter-cta">{uiText("使用此模板 →")}</span>
                  </div>
                  <div class="cfg-starter-title">{uiText(preset.title)}</div>
                  <div class="cfg-starter-desc">{uiText(preset.description)}</div>
                </button>
              ))}
            </div>
          </div>

          <div class="cfg-syntax-ref" aria-label={uiText("支持的参数占位符")}>
            {TEMPLATE_VARIABLES.slice(0, 5).map((v) => (
              <span key={v.token} class="cfg-syntax-item">
                <code>{v.token}</code>
                <span>{uiText(v.hint)}</span>
              </span>
            ))}
          </div>
        </ConfigEmptyState>
      ) : (
        <>
          <div class="cfg-action-strip">
            <div class="cfg-action-strip-meta">
              <span class="cfg-nav-badge">{uiText("共 {0} 个模板", allPrompts.length)}</span>
              <span class="cfg-action-strip-summary">
                {uiText("支持在输入框通过 /name 传参调用，右侧提供参数展开实时预览。")}
              </span>
            </div>
            <div class="cfg-row-actions">
              <button type="button" class="btn-secondary" disabled={loading} onClick={() => void load()}>
                <RefreshIcon size={13} />
                <span>{uiText("刷新")}</span>
              </button>
              <button type="button" class="btn-primary" onClick={() => startCreate()}>
                <PlusIcon size={13} />
                <span>{uiText("新建模板")}</span>
              </button>
            </div>
          </div>

          <div class="cfg-split-pane">
            <div class="cfg-master-pane">
              <div class="cfg-master-head">
                <label class="cfg-master-search" aria-label={uiText("筛选提示词模板")}>
                  <SearchIcon size={13} />
                  <input
                    type="text"
                    placeholder={uiText("搜索 /命令名 或说明…")}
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
              </div>

              <div class="cfg-master-list">
                {loading && !data ? (
                  <div class="cfg-master-empty">{uiText("正在加载提示词模板…")}</div>
                ) : filteredPrompts.length === 0 ? (
                  <div class="cfg-master-empty">
                    <span>{uiText("未找到匹配的提示词模板。")}</span>
                    {searchQuery ? (
                      <button type="button" class="btn-ghost-sm" onClick={() => setSearchQuery("")}>
                        {uiText("清空搜索")}
                      </button>
                    ) : null}
                  </div>
                ) : (
                  filteredPrompts.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      class={`cfg-list-item-btn ${!creatingNew && selectedId === p.id ? "is-selected" : ""}`}
                      onClick={() => selectPrompt(p)}
                    >
                      <div class="cfg-list-row-main">
                        <div class="cfg-list-row-title">
                          <code class="cfg-starter-code">/{p.commandName}</code>
                          <span class={`cfg-origin-pill ${p.source === "project" ? "is-project" : ""}`}>
                            {p.source === "project" ? uiText("项目") : p.source === "package" ? uiText("扩展包") : uiText("全局")}
                          </span>
                        </div>
                        <div class="cfg-list-row-sub is-clamped">{p.description || p.fileName}</div>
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
                    <SlashIcon size={18} /><h2 class="cfg-detail-title">
                      {creatingNew
                        ? uiText("新建模板 ({0})", scope === "project" ? uiText("项目 .pi/prompts") : uiText("全局 ~/.pi/agent/prompts"))
                        : current
                          ? `/${current.commandName}`
                          : uiText("请选择或新建模板")}
                    </h2>
                    {!creatingNew && current ? (
                      <span class={`cfg-origin-pill ${current.source === "project" ? "is-project" : ""}`}>
                        {current.source === "project" ? uiText("项目") : current.source === "package" ? uiText("扩展包") : uiText("全局")}
                      </span>
                    ) : null}
                    {argumentHint ? <code class="cfg-key-chip">{argumentHint}</code> : null}
                  </div>
                  {!creatingNew && current?.path ? <PathCopyChip path={current.path} /> : null}
                </div>

                {!creatingNew && current?.editable ? (
                  <div class="cfg-detail-actions">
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
                          const next = res.prompts[0];
                          if (next) selectPrompt(next);
                          else setSelectedId("");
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
                  </div>
                ) : null}
              </div>

              <div class="cfg-detail-body">
                {!creatingNew && !current ? (
                  <div class="wb-empty-note">{uiText("在左侧选择一个模板即可编辑，并可在下方沙箱实时预览参数展开效果。")}</div>
                ) : (
                  <>
                    <div class="cfg-detail-meta-grid">
                      <div class="cfg-field">
                        <div class="cfg-field-label-row">
                          <span class="cfg-field-label">{uiText("文件名 (*.md) *")}</span>
                          <code class="cfg-key-chip">fileName</code>
                        </div>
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
                        <div class="cfg-field-label-row">
                          <span class="cfg-field-label">{uiText("参数提示")}</span>
                          <code class="cfg-key-chip">argument-hint</code>
                        </div>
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
                        <div class="cfg-field-label-row">
                          <span class="cfg-field-label">{uiText("斜杠命令摘要")}</span>
                          <code class="cfg-key-chip">description</code>
                        </div>
                        <input
                          type="text"
                          class="cfg-input"
                          readOnly={!canEdit}
                          placeholder={uiText("在斜杠菜单中显示的简短用途说明")}
                          value={description}
                          onInput={(e) => setDescription(e.currentTarget.value)}
                        />
                      </div>
                    </div>

                    <div class="cfg-detail-divider">
                      <div class="cfg-var-strip">
                        <span class="cfg-field-label">{uiText("模板正文")}</span>
                        <div class="cfg-var-chips" aria-label={uiText("点击插入模板变量")}>
                          {TEMPLATE_VARIABLES.map((v) => (
                            <button
                              key={v.token}
                              type="button"
                              class="cfg-var-chip"
                              disabled={!canEdit}
                              data-tooltip={uiText(v.hint)}
                              onClick={() => insertVariable(v.token)}
                            >
                              {v.token}
                            </button>
                          ))}
                        </div>
                      </div>

                      <textarea
                        ref={bodyTextareaRef}
                        class="cfg-code-editor"
                        style={{ minHeight: "200px" }}
                        readOnly={!canEdit}
                        value={body}
                        onInput={(e) => setBody(e.currentTarget.value)}
                      />
                    </div>

                    <div class="cfg-prompt-sandbox">
                      <div class="cfg-field-label-row">
                        <span class="cfg-field-label">{uiText("参数展开实时沙箱")}</span>
                        <span class="cfg-field-hint">{uiText("模拟在对话框输入斜杠命令并传参")}</span>
                      </div>
                      <div class="cfg-sandbox-cmd">
                        <span class="cfg-sandbox-prefix">/{displayCommandName}</span>
                        <input
                          type="text"
                          aria-label={uiText("模拟调用参数")}
                          value={sampleArgs}
                          onInput={(e) => setSampleArgs(e.currentTarget.value)}
                          placeholder='arg1 "quoted arg2" arg3'
                        />
                      </div>
                      <pre class="cfg-pre-preview">{previewText || uiText("（当前模板正文为空）")}</pre>
                    </div>
                  </>
                )}
              </div>

              {dirtyCount > 0 ? (
                <div class="cfg-detail-foot">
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
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
