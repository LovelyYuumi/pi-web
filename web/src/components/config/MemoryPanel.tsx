import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import type { MemoryLessonPreviewPayload, MemoryOverviewPayload, MemorySettings, SafeModelInfo } from "@shared/types";
import {
  addMemoryNoteApi,
  adoptMemoryLessonApi,
  consolidateMemoriesApi,
  deleteMemoryNoteApi,
  dismissMemoryLessonApi,
  extractMemoryLessonsApi,
  fetchMemoriesOverview,
  previewMemoryLessonApi,
  readMemoryFileApi,
  resetMemoriesApi,
  updateMemorySettings,
  updateMemorySummary
} from "../../lib/api";
import { uiText } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { BookOpenIcon, PencilIcon, PlusIcon, RefreshIcon, SparklesIcon, TrashIcon } from "../Icons";
import { Select } from "../Select";
import { Dialog } from "../ui/Dialog";
import { ConfigGroup, SettingRow, ToggleSwitch } from "./SettingControls";
import type { NotifyFn } from "./types";

interface MemoryPanelProps {
  active: boolean;
  projectId?: string;
  projectName?: string;
  availableModels: SafeModelInfo[];
  onNotify: NotifyFn;
}

type MemoryViewTab = "summary" | "notes" | "sessions" | "drafts";

function formatShortTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatSlugTitle(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .trim();
}

export function MemoryPanel({ active, projectId, projectName, availableModels, onNotify }: MemoryPanelProps) {
  const [data, setData] = useState<MemoryOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [tab, setTab] = useState<MemoryViewTab>("summary");
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [savingSummary, setSavingSummary] = useState(false);
  const [newNoteText, setNewNoteText] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  const [deletingNote, setDeletingNote] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<{ title: string; content: string } | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [extractingDrafts, setExtractingDrafts] = useState(false);
  const [draftPreviews, setDraftPreviews] = useState<Record<string, MemoryLessonPreviewPayload>>({});
  const [draftActionId, setDraftActionId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchMemoriesOverview();
      setData(res);
      setSummaryDraft(res.summaryMarkdown);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("读取记忆状态失败"), "error");
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const modelOptions = useMemo(() => {
    const opts = [{ value: "", label: uiText("跟随当前默认模型") }];
    const seen = new Set<string>([""]);
    for (const m of availableModels) {
      const value = `${m.provider}/${m.id}`;
      if (seen.has(value)) continue;
      seen.add(value);
      const label = m.label || m.name || m.id;
      opts.push({ value, label: `${label} (${m.provider})` });
    }
    if (data?.settings.model && !seen.has(data.settings.model)) {
      opts.push({ value: data.settings.model, label: data.settings.model });
    }
    return opts;
  }, [availableModels, data?.settings.model]);

  const succeededSummaries = useMemo(
    () => (data?.summaries ?? []).filter((s) => s.status === "succeeded" && s.summaryFile),
    [data?.summaries]
  );

  const lessonDrafts = useMemo(() => data?.lessonDrafts ?? [], [data?.lessonDrafts]);
  const pendingDraftCount = useMemo(
    () => lessonDrafts.filter((d) => d.status === "pending").length,
    [lessonDrafts]
  );

  const handleExtractDrafts = async () => {
    if (extractingDrafts) return;
    setExtractingDrafts(true);
    try {
      const res = await extractMemoryLessonsApi(projectId);
      setData(res.overview);
      onNotify(
        res.addedCount > 0
          ? uiText("已新提炼 {0} 条规则草案，请审阅 Diff 后决定是否采纳", res.addedCount)
          : uiText("已扫描当前记忆，未发现新的未记录规则草案"),
        "info"
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("提炼规则草案失败"), "error");
    } finally {
      setExtractingDrafts(false);
    }
  };

  const handleToggleDraftPreview = async (draftId: string) => {
    if (draftPreviews[draftId]) {
      setDraftPreviews((prev) => {
        const next = { ...prev };
        delete next[draftId];
        return next;
      });
      return;
    }
    if (!projectId) {
      onNotify(uiText("请先在左侧打开一个项目，再预览规则草案 Diff"), "warning");
      return;
    }
    setDraftActionId(draftId);
    try {
      const preview = await previewMemoryLessonApi(draftId, projectId);
      setDraftPreviews((prev) => ({ ...prev, [draftId]: preview }));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("预览规则草案失败"), "error");
    } finally {
      setDraftActionId(null);
    }
  };

  const handleAdoptDraft = async (draftId: string) => {
    if (!projectId) {
      onNotify(uiText("请先在左侧打开一个项目，再采纳规则草案"), "warning");
      return;
    }
    setDraftActionId(draftId);
    try {
      const res = await adoptMemoryLessonApi(draftId, { projectId });
      setData(res.overview);
      setDraftPreviews((prev) => {
        const next = { ...prev };
        delete next[draftId];
        return next;
      });
      onNotify(uiText("已写入 {0}", res.relPath), "saved");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("采纳规则草案失败"), "error");
    } finally {
      setDraftActionId(null);
    }
  };

  const handleDismissDraft = async (draftId: string) => {
    setDraftActionId(draftId);
    try {
      const res = await dismissMemoryLessonApi(draftId);
      setData(res.overview);
      onNotify(uiText("已忽略该规则草案"), "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("忽略规则草案失败"), "error");
    } finally {
      setDraftActionId(null);
    }
  };

  const otherSummaryCount = (data?.summaries.length ?? 0) - succeededSummaries.length;

  const patchSettings = async (patch: Partial<MemorySettings>) => {
    setSavingSettings(true);
    try {
      const updated = await updateMemorySettings(patch);
      setData(updated);
      onNotify(uiText("记忆设置已保存"), "saved");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("保存记忆设置失败"), "error");
    } finally {
      setSavingSettings(false);
    }
  };

  const handleConsolidate = async () => {
    if (consolidating || data?.running) return;
    setConsolidating(true);
    try {
      const updated = await consolidateMemoriesApi();
      setData(updated);
      setSummaryDraft(updated.summaryMarkdown);
      setEditingSummary(false);
      onNotify(uiText("已完成记忆整理"), "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("整理记忆失败"), "error");
    } finally {
      setConsolidating(false);
    }
  };

  const handleSaveSummary = async () => {
    setSavingSummary(true);
    try {
      const updated = await updateMemorySummary(summaryDraft);
      setData(updated);
      setSummaryDraft(updated.summaryMarkdown);
      setEditingSummary(false);
      onNotify(uiText("记忆摘要已保存"), "saved");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("保存记忆摘要失败"), "error");
    } finally {
      setSavingSummary(false);
    }
  };

  const handleAddNote = async () => {
    const text = newNoteText.trim();
    if (!text || addingNote) return;
    setAddingNote(true);
    try {
      const res = await addMemoryNoteApi(text);
      setData(res.overview);
      setNewNoteText("");
      onNotify(uiText("已添加记忆笔记"), "saved");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("添加记忆笔记失败"), "error");
    } finally {
      setAddingNote(false);
    }
  };

  const handleDeleteNote = async (filename: string) => {
    setDeletingNote(filename);
    try {
      const updated = await deleteMemoryNoteApi(filename);
      setData(updated);
      onNotify(uiText("已删除记忆笔记"), "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("删除记忆笔记失败"), "error");
    } finally {
      setDeletingNote(null);
    }
  };

  const handlePreviewFile = async (relPath: string, title: string) => {
    try {
      const file = await readMemoryFileApi(relPath);
      setPreviewFile({ title, content: file.content });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("读取记忆文件失败"), "error");
    }
  };

  const handleResetAll = async () => {
    setResetting(true);
    try {
      const updated = await resetMemoriesApi();
      setData(updated);
      setSummaryDraft("");
      setEditingSummary(false);
      setResetConfirmOpen(false);
      onNotify(uiText("已清空全部本机记忆"), "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("清空记忆失败"), "error");
    } finally {
      setResetting(false);
    }
  };

  const settings = data?.settings;
  const busyPipeline = consolidating || Boolean(data?.running);
  const hasSummary = Boolean(data?.summaryMarkdown.trim());
  const summarySizeText = data
    ? `${(data.summaryBytes / 1024).toFixed(1)} / ${(data.summaryMaxBytes / 1024).toFixed(0)} KB`
    : "";
  const contentMeta = data?.lastPhase2At
    ? uiText("最近整理 {0} · 摘要 {1}", formatShortTime(data.lastPhase2At), summarySizeText)
    : uiText("所有记忆均以透明文本保存在本机，随时可查看或编辑。");

  return (
    <div class="cfg-panel-inner memory-panel">
      <ConfigGroup
        title={uiText("本地记忆")}
        description={uiText("自动记住你的开发偏好与项目背景，全部保存在本机，不上传至第三方。")}
        icon={SparklesIcon}
        actions={
          <button
            type="button"
            class="btn-secondary"
            disabled={busyPipeline || Boolean(data?.offline)}
            onClick={() => void handleConsolidate()}
          >
            <RefreshIcon size={13} class={busyPipeline ? "spin-icon" : ""} />
            <span>{busyPipeline ? uiText("整理中…") : uiText("立即整理")}</span>
          </button>
        }
      >
        {data?.offline ? (
          <div class="cfg-banner is-warn">
            {uiText("当前处于离线模式，已暂停自动整理；仍可查看或手动编辑本机记忆。")}
          </div>
        ) : null}

        {data?.lastError ? (
          <div class="cfg-banner is-danger" role="alert">
            {uiText("最近一次整理失败：{0}", data.lastError)}
          </div>
        ) : null}

        <SettingRow
          label={uiText("启用记忆")}
          description={uiText("在新会话中自动参考已保存的偏好与背景信息。")}
          control={
            <ToggleSwitch
              checked={settings?.useMemories ?? true}
              disabled={savingSettings || !settings}
              onChange={(checked) => void patchSettings({ useMemories: checked })}
              ariaLabel={uiText("启用记忆")}
            />
          }
        />

        <SettingRow
          label={uiText("自动整理历史会话")}
          description={uiText("空闲时后台增量提炼历史对话，无变化时不消耗额外额度。")}
          control={
            <ToggleSwitch
              checked={settings?.generateMemories ?? true}
              disabled={savingSettings || !settings}
              onChange={(checked) => void patchSettings({ generateMemories: checked })}
              ariaLabel={uiText("自动整理历史会话")}
            />
          }
        />

        <SettingRow
          label={uiText("包含外部工具对话")}
          description={uiText("允许从使用过 MCP 或网页搜索的对话中生成记忆。")}
          control={
            <ToggleSwitch
              checked={settings?.allowToolSessions ?? false}
              disabled={savingSettings || !settings}
              onChange={(checked) => void patchSettings({ allowToolSessions: checked })}
              ariaLabel={uiText("包含外部工具对话")}
            />
          }
        />

        <SettingRow
          label={uiText("整理模型")}
          description={uiText("后台整理记忆所使用的模型，留空则跟随默认模型。")}
          control={
            <Select<string>
              id="memory-model-select"
              label={uiText("整理模型")}
              value={settings?.model ?? ""}
              options={modelOptions}
              disabled={savingSettings || !settings}
              onChange={(value) => void patchSettings({ model: value })}
            />
          }
        />

        <SettingRow
          label={uiText("清空全部记忆")}
          description={uiText("删除本机记忆摘要与笔记，不会影响原始对话记录。")}
          control={
            <button
              type="button"
              class="btn-danger-sm"
              disabled={resetting}
              onClick={() => setResetConfirmOpen(true)}
            >
              {uiText("清空记忆")}
            </button>
          }
        />
      </ConfigGroup>

      <ConfigGroup
        bare
        title={uiText("已保存的记忆")}
        description={contentMeta}
        icon={BookOpenIcon}
        actions={
          <div class="cfg-tristate memory-tabs" role="tablist" aria-label={uiText("记忆内容视图")}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "summary"}
              class={`cfg-tristate-btn${tab === "summary" ? " is-active" : ""}`}
              onClick={() => setTab("summary")}
            >
              {uiText("摘要")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "notes"}
              class={`cfg-tristate-btn${tab === "notes" ? " is-active" : ""}`}
              onClick={() => setTab("notes")}
            >
              {data && data.notes.length > 0 ? uiText("笔记 {0}", data.notes.length) : uiText("笔记")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "sessions"}
              class={`cfg-tristate-btn${tab === "sessions" ? " is-active" : ""}`}
              onClick={() => setTab("sessions")}
            >
              {succeededSummaries.length > 0 ? uiText("会话 {0}", succeededSummaries.length) : uiText("会话")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "drafts"}
              class={`cfg-tristate-btn${tab === "drafts" ? " is-active" : ""}`}
              onClick={() => setTab("drafts")}
            >
              {pendingDraftCount > 0 ? uiText("规则草案 {0}", pendingDraftCount) : uiText("规则草案")}
            </button>
          </div>
        }
      >
        {tab === "summary" ? (
          <div class="memory-card">
            {editingSummary ? (
              <div class="memory-editor-wrap">
                <textarea
                  class="ui-input memory-summary-editor mono"
                  rows={12}
                  value={summaryDraft}
                  disabled={savingSummary}
                  placeholder={uiText("输入希望助手长期记住的偏好、常用命令或项目约定…")}
                  onInput={(e) => setSummaryDraft(e.currentTarget.value)}
                />
                <div class="memory-editor-bar">
                  <span class="memory-meta-hint mono">{summarySizeText}</span>
                  <div class="memory-head-actions">
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      disabled={savingSummary}
                      onClick={() => {
                        setSummaryDraft(data?.summaryMarkdown ?? "");
                        setEditingSummary(false);
                      }}
                    >
                      {uiText("取消")}
                    </button>
                    <button
                      type="button"
                      class="btn-primary-sm"
                      disabled={savingSummary}
                      onClick={() => void handleSaveSummary()}
                    >
                      {savingSummary ? uiText("保存中…") : uiText("保存")}
                    </button>
                  </div>
                </div>
              </div>
            ) : hasSummary ? (
              <>
                <div class="memory-card-bar">
                  <span class="memory-meta-hint">
                    {uiText("新会话将自动参考以下摘要")}
                  </span>
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={loading}
                    onClick={() => {
                      setSummaryDraft(data?.summaryMarkdown ?? "");
                      setEditingSummary(true);
                    }}
                  >
                    <PencilIcon size={12} />
                    <span>{uiText("编辑")}</span>
                  </button>
                </div>
                <div class="memory-markdown-body">
                  <SafeMarkdown text={data?.summaryMarkdown ?? ""} />
                </div>
              </>
            ) : (
              <div class="memory-empty">
                <p class="memory-empty-title">{uiText("还没有记忆摘要")}</p>
                <p class="memory-empty-desc">
                  {uiText("点击「立即整理」从历史会话自动生成，或直接手动编写。")}
                </p>
                <div class="memory-empty-actions">
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => {
                      setSummaryDraft("");
                      setEditingSummary(true);
                    }}
                  >
                    <PencilIcon size={12} />
                    <span>{uiText("手动编写")}</span>
                  </button>
                  <button
                    type="button"
                    class="btn-primary-sm"
                    disabled={busyPipeline || Boolean(data?.offline)}
                    onClick={() => void handleConsolidate()}
                  >
                    <SparklesIcon size={12} />
                    <span>{busyPipeline ? uiText("整理中…") : uiText("立即整理")}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}

        {tab === "notes" ? (
          <div class="memory-card">
            <div class="memory-note-composer">
              <input
                type="text"
                class="ui-input"
                value={newNoteText}
                disabled={addingNote}
                placeholder={uiText("记一条希望助手记住的偏好或约定…")}
                onInput={(e) => setNewNoteText(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.isComposing) {
                    e.preventDefault();
                    void handleAddNote();
                  }
                }}
              />
              <button
                type="button"
                class="btn-primary-sm"
                disabled={!newNoteText.trim() || addingNote}
                onClick={() => void handleAddNote()}
              >
                <PlusIcon size={13} />
                <span>{addingNote ? uiText("添加中…") : uiText("添加")}</span>
              </button>
            </div>

            {data && data.notes.length > 0 ? (
              <div class="memory-rows">
                {data.notes.map((note) => (
                  <div key={note.filename} class="memory-row">
                    <button
                      type="button"
                      class="memory-row-main"
                      onClick={() => void handlePreviewFile(note.relPath, uiText("记忆笔记"))}
                    >
                      <span class="memory-row-text">{note.preview}</span>
                      <span class="memory-row-sub mono">{formatShortTime(note.createdAt)}</span>
                    </button>
                    <button
                      type="button"
                      class="btn-ghost-sm danger memory-row-del"
                      disabled={deletingNote === note.filename}
                      aria-label={uiText("删除笔记")}
                      onClick={() => void handleDeleteNote(note.filename)}
                    >
                      <TrashIcon size={13} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div class="memory-empty is-compact">
                <p class="memory-empty-desc">
                  {uiText("暂无手动笔记。也可以在对话里直接说「记住：…」由助手自动保存。")}
                </p>
              </div>
            )}
          </div>
        ) : null}

        {tab === "sessions" ? (
          <div class="memory-card">
            {succeededSummaries.length > 0 ? (
              <>
                <div class="memory-rows">
                  {succeededSummaries.map((item) => (
                    <div key={item.sessionId} class="memory-row">
                      <button
                        type="button"
                        class="memory-row-main"
                        onClick={() =>
                          item.summaryFile &&
                          void handlePreviewFile(item.summaryFile, formatSlugTitle(item.slug) || item.projectName)
                        }
                      >
                        <span class="memory-row-head">
                          <span class="memory-project-pill">{item.projectName}</span>
                          <span class="memory-row-title">{formatSlugTitle(item.slug)}</span>
                        </span>
                        {item.preview ? <span class="memory-row-preview">{item.preview}</span> : null}
                      </button>
                      <div class="memory-row-aside mono">
                        {item.usageCount > 0 ? <span>{uiText("引用 {0}", item.usageCount)}</span> : null}
                        <span>{formatShortTime(item.generatedAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                {otherSummaryCount > 0 ? (
                  <div class="memory-card-foot">
                    {uiText("另有 {0} 条会话未纳入提炼", otherSummaryCount)}
                  </div>
                ) : null}
              </>
            ) : (
              <div class="memory-empty is-compact">
                <p class="memory-empty-desc">
                  {otherSummaryCount > 0
                    ? uiText("暂无可展示的会话记忆（{0} 条会话未纳入提炼）。", otherSummaryCount)
                    : uiText("暂无已整理的会话记忆。")}
                </p>
              </div>
            )}
          </div>
        ) : null}

        {tab === "drafts" ? (
          <div class="memory-card">
            <div class="memory-card-bar">
              <span class="memory-meta-hint">
                {projectName
                  ? uiText("目标项目：{0}（仅在点击「一键采纳」时写入 AGENTS.md 或 .pi/skills，绝不静默改动仓库）", projectName)
                  : uiText("请先在左侧打开一个项目，再预览 Diff 并采纳到 AGENTS.md 或项目 Skill。")}
              </span>
              <button
                type="button"
                class="btn-primary-sm"
                disabled={extractingDrafts}
                onClick={() => void handleExtractDrafts()}
              >
                <SparklesIcon size={12} />
                <span>{extractingDrafts ? uiText("提炼中…") : uiText("提炼规则草案")}</span>
              </button>
            </div>

            {lessonDrafts.length > 0 ? (
              <div class="memory-draft-list">
                {lessonDrafts.map((draft) => {
                  const preview = draftPreviews[draft.id];
                  const busy = draftActionId === draft.id;
                  return (
                    <div key={draft.id} class={`memory-draft-item is-${draft.status}`}>
                      <div class="memory-draft-head">
                        <span class="memory-draft-title">{draft.title}</span>
                        <div class="memory-draft-badges">
                          <span class={`cfg-origin-pill ${draft.target === "project-skill" ? "is-project" : "is-global"}`}>
                            {draft.target === "project-skill"
                              ? `.pi/skills/${draft.skillName || "skill"}/SKILL.md`
                              : "AGENTS.md"}
                          </span>
                          {draft.status === "adopted" ? (
                            <span class="cfg-origin-pill is-project">{uiText("已采纳")}</span>
                          ) : draft.status === "dismissed" ? (
                            <span class="cfg-origin-pill">{uiText("已忽略")}</span>
                          ) : (
                            <span class="cfg-origin-pill is-warn">{uiText("待审阅")}</span>
                          )}
                        </div>
                      </div>
                      <p class="memory-draft-rationale">{draft.rationale}</p>
                      <pre class="memory-draft-body">{draft.proposedContent}</pre>
                      {preview ? (
                        <div class="memory-draft-diff">
                          <div class="memory-draft-diff-head">
                            <span>{preview.isNewFile ? uiText("将新建：{0}", preview.relPath) : uiText("将更新：{0}", preview.relPath)}</span>
                          </div>
                          <pre class="memory-draft-diff-pre">{preview.unifiedDiff || preview.proposedContent}</pre>
                        </div>
                      ) : null}
                      {draft.status === "pending" ? (
                        <div class="memory-draft-actions">
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            disabled={busy || !projectId}
                            onClick={() => void handleToggleDraftPreview(draft.id)}
                          >
                            {preview ? uiText("收起 Diff") : uiText("预览 Diff")}
                          </button>
                          <button
                            type="button"
                            class="btn-primary-sm"
                            disabled={busy || !projectId}
                            onClick={() => void handleAdoptDraft(draft.id)}
                          >
                            {busy ? uiText("写入中…") : uiText("一键采纳")}
                          </button>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            disabled={busy}
                            onClick={() => void handleDismissDraft(draft.id)}
                          >
                            {uiText("忽略")}
                          </button>
                        </div>
                      ) : draft.adoptedPath ? (
                        <div class="memory-draft-foot">{uiText("已写入：{0}", draft.adoptedPath)}</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div class="memory-empty is-compact">
                <p class="memory-empty-title">{uiText("暂无规则草案")}</p>
                <p class="memory-empty-desc">
                  {uiText("添加包含约定/避坑点的笔记或完成历史整理后，点击右上角「提炼规则草案」生成可审查 Diff 的 AGENTS.md / Skill 建议。")}
                </p>
              </div>
            )}
          </div>
        ) : null}
      </ConfigGroup>

      <Dialog
        open={Boolean(previewFile)}
        onClose={() => setPreviewFile(null)}
        size="l"
        title={previewFile?.title || uiText("记忆详情")}
        footer={
          <button type="button" class="btn-secondary" onClick={() => setPreviewFile(null)}>
            {uiText("关闭")}
          </button>
        }
      >
        <div class="memory-dialog-markdown">
          <SafeMarkdown text={previewFile?.content ?? ""} />
        </div>
      </Dialog>

      <Dialog
        open={resetConfirmOpen}
        onClose={() => setResetConfirmOpen(false)}
        size="s"
        title={uiText("确认清空全部记忆？")}
        description={uiText("将删除所有本机记忆摘要、会话记忆与手动笔记且无法撤销；原始对话历史不会被删除。")}
        footer={
          <div class="handoff-footer">
            <button type="button" class="btn-ghost" disabled={resetting} onClick={() => setResetConfirmOpen(false)}>
              {uiText("取消")}
            </button>
            <button type="button" class="btn-danger" disabled={resetting} onClick={() => void handleResetAll()}>
              {resetting ? uiText("清空中…") : uiText("确认清空")}
            </button>
          </div>
        }
      />
    </div>
  );
}
