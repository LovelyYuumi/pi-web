import { useCallback, useEffect, useState } from "preact/hooks";
import type { ContextFileContent, ContextFileEntry } from "@shared/types";
import { fetchContextFileContent, fetchContextFiles, saveContextFileContent } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { FolderTreeIcon, LockIcon, RefreshIcon } from "../Icons";
import { Dialog } from "../ui";
import { MarkdownResourceEditor } from "./MarkdownResourceEditor";
import { ConfigBlock } from "./SettingControls";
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
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);
  const [opened, setOpened] = useState<ContextFileContent | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const requestSelectFile = useCallback((nextId: string) => {
    if (!nextId || nextId === selectedId) return;
    if (editorDirty) {
      setPendingSwitchId(nextId);
      return;
    }
    setSelectedId(nextId);
  }, [editorDirty, selectedId]);

  const confirmDiscardAndSwitch = useCallback(() => {
    if (!pendingSwitchId) return;
    const targetId = pendingSwitchId;
    setPendingSwitchId(null);
    setEditorDirty(false);
    setSelectedId(targetId);
  }, [pendingSwitchId]);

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
      <ConfigBlock icon={FolderTreeIcon} title={uiText("加载顺序")}
        description={uiText("同一目录下优先级：AGENTS.override.md › AGENTS.md › CLAUDE.md。项目级的 .pi/ 文件需要先在「项目信任」中授权。")}
        actions={<button type="button" class="btn-secondary" disabled={loading} onClick={() => void loadList()}>
          <RefreshIcon size={14} />{uiText("重新扫描")}
        </button>}>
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

        <div class="cfg-chain-split">
          <div
            class="cfg-chain"
            role="listbox"
            aria-label={uiText("上下文文件")}
            onKeyDown={(e) => {
              if (!files.length) return;
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              const idx = Math.max(0, files.findIndex((f) => f.id === selectedId));
              const nextIdx =
                e.key === "Home"
                  ? 0
                  : e.key === "End"
                    ? files.length - 1
                    : e.key === "ArrowDown"
                      ? (idx + 1) % files.length
                      : (idx - 1 + files.length) % files.length;
              const nextId = files[nextIdx]?.id;
              if (nextId) {
                requestSelectFile(nextId);
                if (!editorDirty) {
                  const opts = e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]');
                  opts[nextIdx]?.focus({ preventScroll: true });
                }
              }
            }}
          >
            {files.length === 0 ? (
              <div class="cfg-master-empty">
                {loading ? uiText("正在扫描上下文文件链…") : uiText("未发现上下文文件条目。")}
              </div>
            ) : (
              files.map((f) => {
                const isSelected = selectedId === f.id;
                const dotClass = f.effective ? "ui-dot-active" : f.exists ? "" : "ui-dot-off";
                const scopeLabel = f.scope === "global" ? uiText("全局") : f.scope === "project" ? uiText("项目") : uiText("上级");
                const subParts: string[] = [];
                if (f.note) subParts.push(f.note);
                if (!f.exists) subParts.push(uiText("未创建"));
                else if (f.isSymlink) subParts.push(f.symlinkBlockedReason ? uiText("受限软链") : uiText("软链"));
                const subText = subParts.join(" · ");

                return (
                  <button
                    key={f.id}
                    type="button"
                    role="option"
                    tabIndex={isSelected ? 0 : -1}
                    aria-selected={isSelected}
                    class={`cfg-chain-item ${isSelected ? "is-selected" : ""} ${!f.exists ? "is-off" : ""}`}
                    onClick={() => requestSelectFile(f.id)}
                  >
                    <span class="cfg-chain-node" aria-hidden="true">
                      <span class={`ui-dot ${dotClass}`} />
                    </span>
                    <span class="cfg-chain-main">
                      <span class="cfg-chain-name">
                        <span>{f.name}</span>
                        {f.trustGated ? (
                          <span
                            class="cfg-chain-lock"
                            data-tooltip={uiText("受信任门禁：需在「项目信任」授权后生效")}
                            aria-label={uiText("需要项目信任")}
                          >
                            <LockIcon size={12} />
                          </span>
                        ) : null}
                      </span>
                      {subText ? <span class="cfg-chain-sub">{subText}</span> : null}
                    </span>
                    <span class="cfg-chain-scope">{scopeLabel}</span>
                  </button>
                );
              })
            )}
          </div>

          {opened ? (
            <MarkdownResourceEditor
              key={opened.entry.id}
              embedded
              title={opened.entry.name}
              filePath={opened.entry.path}
              effective={opened.entry.effective}
              exists={opened.entry.exists}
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
                  onNotify(uiText("已保存 {0}", opened.entry.name), "saved");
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
      </ConfigBlock>

      <Dialog
        open={pendingSwitchId !== null}
        onClose={() => setPendingSwitchId(null)}
        size="s"
        title={uiText("有未保存的更改")}
        footer={
          <>
            <button type="button" class="btn-secondary" onClick={() => setPendingSwitchId(null)}>
              {uiText("留在当前文件")}
            </button>
            <button type="button" class="btn-danger" onClick={confirmDiscardAndSwitch}>
              {uiText("放弃更改并切换")}
            </button>
          </>
        }
      >
        <p class="cfg-field-hint" style={{ margin: 0, lineHeight: 1.6 }}>
          {uiText(
            "当前文件「{0}」有未保存的修改。切换文件会丢弃未保存的草稿，是否继续？",
            opened?.entry.name || ""
          )}
        </p>
      </Dialog>
    </div>
  );
}
