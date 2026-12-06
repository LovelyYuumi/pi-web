import { useEffect, useState } from "preact/hooks";
import type { GitFolderStatus } from "@shared/types";
import {
  ApiError,
  commitProjectGitChanges,
  fetchProjectGit,
  generateAiGitCommitMessage
} from "../../lib/api";
import { currentLanguage, serverText, uiText } from "../../lib/i18n";
import { SparklesIcon } from "../Icons";

interface GitCommitModalProps {
  projectId: string;
  folder: GitFolderStatus;
  preferredModel?: { provider: string; modelId: string };
  onClose: () => void;
  onCommitted: (folders: GitFolderStatus[], summary: string, shortHash: string) => void;
  onFoldersRefreshed: (folders: GitFolderStatus[]) => void;
}

export function GitCommitModal({
  projectId,
  folder,
  preferredModel,
  onClose,
  onCommitted,
  onFoldersRefreshed
}: GitCommitModalProps) {
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiProvenance, setAiProvenance] = useState<{
    provider: string;
    modelId: string;
    redactedCount: number;
    truncated: boolean;
  } | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const stagedFiles = folder.changes.filter((c) => c.staged);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting && !aiLoading) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, submitting, aiLoading]);

  const handleGenerateAiMessage = async () => {
    if (aiLoading || submitting || stagedFiles.length === 0) return;
    setAiLoading(true);
    setErrorText(null);
    try {
      const res = await generateAiGitCommitMessage(projectId, {
        folderId: folder.folderId,
        provider: preferredModel?.provider,
        modelId: preferredModel?.modelId,
        language: currentLanguage() === "en" ? "en" : "zh-CN",
        expectedFingerprint: folder.indexFingerprint
      });
      setMessage(res.message);
      setAiProvenance({
        provider: res.provider,
        modelId: res.modelId,
        redactedCount: res.redactedCount,
        truncated: res.truncated
      });
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("AI 生成提交说明失败"));
    } finally {
      setAiLoading(false);
    }
  };

  const handleSubmit = async () => {
    const trimmed = message.trim();
    if (!trimmed || submitting || aiLoading) return;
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
        setErrorText(err instanceof Error ? serverText(err.message) : uiText("提交失败"));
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
        if (e.target === e.currentTarget && !submitting && !aiLoading) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("提交 Git 暂存更改")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("提交已暂存更改")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={submitting || aiLoading} onClick={onClose}>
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

        <div class="git-ai-row">
          <span class="git-ai-hint">
            {aiProvenance
              ? uiText(
                  "由 {0}/{1} 仅基于已暂存更改生成{2}",
                  aiProvenance.provider,
                  aiProvenance.modelId,
                  aiProvenance.redactedCount > 0
                    ? uiText("（已脱敏 {0} 处）", aiProvenance.redactedCount)
                    : ""
                )
              : uiText("仅发送当前已暂存 Diff（脱敏后）供模型起草，由你核对后再提交")}
          </span>
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={submitting || aiLoading || stagedFiles.length === 0}
            onClick={() => void handleGenerateAiMessage()}
          >
            <SparklesIcon size={12} />
            <span>{aiLoading ? uiText("生成中…") : uiText("AI 生成说明")}</span>
          </button>
        </div>

        <textarea
          class="git-commit-textarea"
          placeholder={uiText("输入本次提交的 Commit 说明（⌘/Ctrl + Enter 提交）…")}
          value={message}
          disabled={submitting || aiLoading}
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
          <button type="button" class="btn-ghost-sm" disabled={submitting || aiLoading} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary-sm"
            disabled={submitting || aiLoading || !message.trim() || stagedFiles.length === 0}
            onClick={() => void handleSubmit()}
          >
            {submitting ? uiText("提交中…") : uiText("确认提交")}
          </button>
        </div>
      </div>
    </div>
  );
}
