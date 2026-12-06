import { useEffect, useState } from "preact/hooks";
import type { GitFolderStatus } from "@shared/types";
import { ApiError, commitProjectGitChanges, fetchProjectGit } from "../../lib/api";
import { uiText } from "../../lib/i18n";

interface GitCommitModalProps {
  projectId: string;
  folder: GitFolderStatus;
  onClose: () => void;
  onCommitted: (folders: GitFolderStatus[], summary: string, shortHash: string) => void;
  onFoldersRefreshed: (folders: GitFolderStatus[]) => void;
}

export function GitCommitModal({
  projectId,
  folder,
  onClose,
  onCommitted,
  onFoldersRefreshed
}: GitCommitModalProps) {
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const stagedFiles = folder.changes.filter((c) => c.staged);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, submitting]);

  const handleSubmit = async () => {
    const trimmed = message.trim();
    if (!trimmed || submitting) return;
    if (!folder.indexFingerprint) {
      setErrorText(uiText("暂存区指纹缺失，请先关闭并刷新 Git 状态"));
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      const res = await commitProjectGitChanges(projectId, {
        folderId: folder.folderId,
        message: trimmed,
        expectedFingerprint: folder.indexFingerprint
      });
      onCommitted(res.folders, res.summary, res.shortHash);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        try {
          const fresh = await fetchProjectGit(
            projectId,
            folder.folderId.startsWith("wt:") ? folder.folderId : undefined
          );
          onFoldersRefreshed(fresh.folders);
        } catch {
          // Ignore refresh fallback failure
        }
        setErrorText(
          uiText("暂存区或 HEAD 自上次预览后已变化，已为你自动刷新最新文件列表；请核对后再次点击「确认提交」。")
        );
      } else {
        setErrorText(err instanceof Error ? err.message : uiText("提交失败"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("提交 Git 暂存更改")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("提交已暂存更改")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="git-modal-meta">
          <span>{uiText("目录：{0}", folder.folderName)}</span>
          <span>{uiText("分支：{0}", folder.branch)}</span>
          <span>{uiText("已暂存：{0} 个文件", stagedFiles.length)}</span>
        </div>

        <div class="git-commit-files">
          {stagedFiles.length === 0 ? (
            <div class="wb-empty-note">{uiText("当前暂存区为空，无法提交")}</div>
          ) : (
            stagedFiles.map((file) => (
              <div key={file.path} class="git-commit-file-line">
                <span class={`git-badge st-${file.status[0] || "M"}`}>{file.status[0] || "M"}</span>
                <span>{file.path}</span>
              </div>
            ))
          )}
        </div>

        <textarea
          class="git-commit-textarea"
          placeholder={uiText("输入本次提交的 Commit 说明（⌘/Ctrl + Enter 提交）…")}
          value={message}
          disabled={submitting}
          onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmit();
            }
          }}
        />

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary-sm"
            disabled={submitting || !message.trim() || stagedFiles.length === 0}
            onClick={() => void handleSubmit()}
          >
            {submitting ? uiText("提交中…") : uiText("确认提交")}
          </button>
        </div>
      </div>
    </div>
  );
}
