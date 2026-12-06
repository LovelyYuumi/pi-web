import { useEffect } from "preact/hooks";
import type { TextAttachmentPreviewResponse } from "@shared/types";
import { MAX_TEXT_ATTACHMENT_FILES, MAX_TOTAL_TEXT_ATTACHMENT_CHARS } from "@shared/secret-file-guard";
import { uiText } from "../lib/i18n";

interface TextAttachmentModalProps {
  candidate: TextAttachmentPreviewResponse;
  usedChars: number;
  usedFiles: number;
  onConfirm: (item: TextAttachmentPreviewResponse) => void;
  onClose: () => void;
}

export function TextAttachmentModal({
  candidate,
  usedChars,
  usedFiles,
  onConfirm,
  onClose
}: TextAttachmentModalProps) {
  const nextChars = usedChars + candidate.charCount;
  const exceedsQuota = nextChars > MAX_TOTAL_TEXT_ATTACHMENT_CHARS || usedFiles + 1 > MAX_TEXT_ATTACHMENT_FILES;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("外部文本附件安全预览")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("确认附加外部文本文件")}</h3>
          <button type="button" class="btn-ghost-sm" onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="git-modal-meta">
          <span>{uiText("文件：{0}", candidate.fileName)}</span>
          <span>{uiText("字符数：{0}", candidate.charCount)}</span>
          <span>
            {uiText("总配额：{0} / {1} 字（{2}/{3} 个文件）", nextChars, MAX_TOTAL_TEXT_ATTACHMENT_CHARS, usedFiles + 1, MAX_TEXT_ATTACHMENT_FILES)}
          </span>
        </div>

        {candidate.redactedCount > 0 ? (
          <div class="wt-modal-warn-box">
            <span>{uiText("已自动脱敏 {0} 处疑似密钥、Token 或私钥片段（替换为 [REDACTED]）。发送前请再次核对以下预览内容。", candidate.redactedCount)}</span>
          </div>
        ) : (
          <div class="wb-empty-note" style={{ margin: 0, lineHeight: 1.5 }}>
            {uiText("请核对即将随本轮消息发送给模型的文本预览内容；确认无敏感信息后再附加。")}
          </div>
        )}

        {candidate.truncated ? (
          <div class="wb-empty-note" style={{ margin: 0 }}>
            {uiText("文件超过单文件字符上限，已自动截断至前 {0} 字。", candidate.charCount)}
          </div>
        ) : null}

        {exceedsQuota ? (
          <div class="git-commit-error">
            {uiText("附加此文件将超出单轮外部文本附件配额（最多 {0} 个文件且总计不超过 {1} 字），请先移除已有附件。", MAX_TEXT_ATTACHMENT_FILES, MAX_TOTAL_TEXT_ATTACHMENT_CHARS)}
          </div>
        ) : null}

        <pre class="wt-modal-code">{candidate.sanitized}</pre>

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary-sm"
            disabled={exceedsQuota}
            onClick={() => onConfirm(candidate)}
          >
            {uiText("确认附加")}
          </button>
        </div>
      </div>
    </div>
  );
}
