import { useCallback, useEffect, useState } from "preact/hooks";
import type { ContextFileContent, ContextFileEntry } from "@shared/types";
import { fetchContextFileContent, fetchContextFiles, saveContextFileContent } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { RefreshIcon } from "../Icons";
import { MarkdownResourceEditor } from "./MarkdownResourceEditor";
import type { ActiveProjectSummary, NotifyFn } from "./types";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./useConfigAutoRefresh";

const CONTEXT_WATCH_RESOURCES = ["context"] as const;

interface ContextFilesPanelProps {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
}

export function ContextFilesPanel({
  active = true,
  configRevision = 0,
  lastConfigResource,
  project,
  onNotify,
  onTrustRequired
}: ContextFilesPanelProps) {
  const [files, setFiles] = useState<ContextFileEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [opened, setOpened] = useState<ContextFileContent | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchContextFiles(project?.projectId);
      setFiles(res.files);
      setSelectedId((prev) => (prev && res.files.some((f) => f.id === prev) ? prev : res.files[0]?.id || ""));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取上下文文件链失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const reloadAll = useCallback(async () => {
    await loadList();
    if (selectedId) {
      try {
        const res = await fetchContextFileContent(selectedId, project?.projectId);
        setOpened(res);
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : uiText("读取文件内容失败"));
      }
    }
  }, [loadList, selectedId, project?.projectId]);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: CONTEXT_WATCH_RESOURCES,
    isDirty: editorDirty,
    onReload: reloadAll
  });

  useEffect(() => {
    if (!selectedId) {
      setOpened(null);
      setErrMsg("");
      return;
    }
    let cancelled = false;
    setErrMsg("");
    void fetchContextFileContent(selectedId, project?.projectId)
      .then((res) => {
        if (!cancelled) setOpened(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setOpened(null);
          setErrMsg(err instanceof Error ? err.message : uiText("读取文件内容失败"));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, project?.projectId]);

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-action-strip">
        <div class="cfg-action-strip-meta">
          <span class="cfg-nav-badge">{uiText("加载链路 · {0} 个位置", files.length)}</span>
          <span class="cfg-action-strip-summary">
            {uiText("同目录优先级 AGENTS.override.md > AGENTS.md > CLAUDE.md；项目级 .pi/SYSTEM.md 受 trust.json 保护。")}
          </span>
        </div>
        <div class="cfg-row-actions">
          <button type="button" class="btn-secondary" disabled={loading} onClick={() => void loadList()}>
            <RefreshIcon size={13} />
            <span>{uiText("刷新")}</span>
          </button>
        </div>
      </div>

      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <ExternalUpdateBanner
        visible={hasExternalUpdate}
        onReload={acceptExternalUpdate}
        onDismiss={dismissExternalUpdate}
      />

      <div class="cfg-split-pane">
        <div class="cfg-master-pane">
          <div class="cfg-master-list">
            {files.length === 0 ? (
              <div class="cfg-master-empty">{loading ? uiText("正在扫描上下文文件链…") : uiText("未发现上下文文件条目。")}</div>
            ) : (
              files.map((f, idx) => (
                <button
                  key={f.id}
                  type="button"
                  class={`cfg-list-item-btn ${selectedId === f.id ? "is-selected" : ""}`}
                  onClick={() => setSelectedId(f.id)}
                >
                  <div class="cfg-list-row-main">
                    <div class="cfg-list-row-title">
                      <span class="cfg-step-num">{idx + 1}</span>
                      <span>{f.name}</span>
                      <span class={`cfg-origin-pill ${f.scope === "project" ? "is-project" : ""}`}>
                        {f.scope === "global" ? uiText("全局") : f.scope === "project" ? uiText("项目") : uiText("上级")}
                      </span>
                      {f.effective ? <span class="primary-badge">{uiText("生效中")}</span> : null}
                      {f.isSymlink ? (
                        <span
                          class={`cfg-origin-pill ${f.symlinkBlockedReason ? "is-warn" : ""}`}
                          title={f.symlinkBlockedReason || (f.symlinkTarget ? uiText("符号链接目标：{0}", f.symlinkTarget) : undefined)}
                        >
                          {f.symlinkBlockedReason ? uiText("受限软链") : uiText("软链")}
                        </span>
                      ) : null}
                      {!f.exists ? <span class="mini-tag">{uiText("未创建")}</span> : null}
                      {f.trustGated ? <span class="cfg-origin-pill is-warn">{uiText("受信任门禁")}</span> : null}
                    </div>
                    {f.note ? <div class="cfg-list-row-sub is-clamped">{f.note}</div> : null}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {opened ? (
          <MarkdownResourceEditor
            embedded
            title={opened.entry.name}
            filePath={opened.entry.path}
            symlinkTarget={opened.entry.isSymlink ? opened.entry.symlinkTarget : undefined}
            initialContent={opened.content}
            saving={saving}
            onDirtyChange={setEditorDirty}
            placeholder={uiText("在此编写 Markdown 指令或系统提示词，保存后自动创建文件…")}
            onSave={async (nextContent) => {
              setSaving(true);
              setErrMsg("");
              try {
                const res = await saveContextFileContent({
                  id: opened.entry.id,
                  content: nextContent,
                  projectId: project?.projectId
                });
                setOpened(res);
                await loadList();
                if (opened.entry.trustGated) onTrustRequired?.();
                onNotify(uiText("已保存 {0}", opened.entry.name), "info");
              } catch (err) {
                setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
                throw err;
              } finally {
                setSaving(false);
              }
            }}
          />
        ) : (
          <div class="cfg-detail-pane">
            <div class="cfg-detail-body">
              <div class="wb-empty-note">{uiText("请从左侧选择上下文或系统提示词文件进行查看和编辑。")}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
