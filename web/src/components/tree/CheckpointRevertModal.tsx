import { useEffect, useRef, useState } from "preact/hooks";
import type { CheckpointPreviewResponse, CheckpointRevertResponse, ResendRequest, ResendResult } from "@shared/types";
import { fetchCheckpointPreview, revertSessionCheckpoint, rewindAndResend } from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";

interface CheckpointRevertModalProps {
  sessionKey: string;
  turnId: string;
  edit?: Pick<ResendRequest, "entryId" | "message">;
  onResent: (res: ResendResult) => void;
  onClose: () => void;
  onReverted: (res: CheckpointRevertResponse) => void;
}

export function CheckpointRevertModal({
  sessionKey,
  turnId,
  edit,
  onResent,
  onClose,
  onReverted
}: CheckpointRevertModalProps) {
  const [preview, setPreview] = useState<CheckpointPreviewResponse | null>(null);
  const [mode, setMode] = useState<ResendRequest["mode"]>();
  const title = edit ? uiText("在当前会话重新提问") : uiText("原子联合 Checkpoint 回退");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const submitInFlight = useRef(false);
  const previewRequest = useRef<object | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const loadPreview = async () => {
    if (previewRequest.current || submitInFlight.current) return;
    const request = {};
    previewRequest.current = request;
    setLoading(true);
    setPreview(null);
    setMode(undefined);
    setPreviewError(null);
    setSubmitError(null);
    try {
      const next = await fetchCheckpointPreview(sessionKey, turnId);
      if (previewRequest.current === request) setPreview(next);
    } catch (err) {
      if (previewRequest.current === request) {
        setPreviewError(err instanceof Error ? serverText(err.message) : uiText("预检联合 Checkpoint 失败"));
      }
    } finally {
      if (previewRequest.current === request) {
        previewRequest.current = null;
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    closeButton.current?.focus();
    void loadPreview();
    return () => { previewRequest.current = null; };
  }, [sessionKey, turnId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

  const validTarget = !!preview?.activeLeafId && preview.targetEntryId === edit?.entryId;
  const canSubmit = edit ? validTarget && (mode === "conversation" || (mode === "both" && preview?.canRevert))
    : preview?.canRevert;
  const handleConfirm = async () => {
    if (!preview || !canSubmit || submitInFlight.current || submitError) return;
    submitInFlight.current = true;
    setSubmitting(true);
    try {
      if (edit) {
        if (!mode || !preview.activeLeafId) return;
        const result = await rewindAndResend(sessionKey, {
          turnId, entryId: edit.entryId, message: edit.message, mode, expectedLeafId: preview.activeLeafId,
          ...(mode === "both" ? { planFingerprint: preview.planFingerprint } : {})
        });
        onResent(result);
        return;
      }
      const res = await revertSessionCheckpoint(sessionKey, {
        turnId: preview.targetTurnId,
        expectedLeafId: preview.activeLeafId,
        ...(preview.planFingerprint ? { planFingerprint: preview.planFingerprint } : {})
      });
      onReverted(res);
    } catch (err) {
      setSubmitError(err instanceof Error ? serverText(err.message) : uiText("联合原子回退失败"));
    } finally {
      submitInFlight.current = false;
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
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={title}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{title}</h3>
          <button ref={closeButton} type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="wb-empty-note" style={{ textAlign: "left", padding: 0 }}>
          {edit ? uiText("回到这条提问之前，发送修改后的内容。原回答和后续对话可在 /tree 中查看。")
            : uiText("联合回退处理所选轮次及之后的对话和文件，并把原提问放回输入框。所有检查通过才会修改文件，不允许部分撤销；若文件恢复或对话回退中途失败，会尝试恢复已改动的文件。")}
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在执行两阶段文件指纹与叶节点预检…")}</div>
        ) : preview && !submitError ? (
          <>
            <div class="git-modal-meta">
              <span>{uiText("回退轮次：{0} 轮", preview.tailTurnCount)}</span>
              <span>{uiText(preview.canRevert ? "涉及文件：{0} 个" : "通过文件检查：{0} 个", preview.plannedFiles.length)}</span>
            </div>

            {edit && (
              <div class="rewind-options" role="radiogroup" aria-label={uiText("选择回退范围")}>
                <label>
                  <input type="radio" name="rewind" checked={mode === "conversation"} disabled={submitting || !validTarget}
                    onChange={() => setMode("conversation")} />
                  <span>{uiText("仅回退对话")}<small>{uiText("保留工作区当前的文件。")}</small></span>
                </label>
                <label>
                  <input type="radio" name="rewind" checked={mode === "both"} disabled={submitting || !validTarget || !preview.canRevert}
                    onChange={() => setMode("both")} />
                  <span>{uiText("同时回退文件")}<small>{uiText("恢复从这一轮开始的文件改动，发送前再次核对。")}</small></span>
                </label>
              </div>
            )}
            {edit && !validTarget && !preview.blockers.length && <div role="alert">{uiText("原提问或会话已变化，请刷新后重试。")}</div>}
            {preview.blockers.length > 0 && mode !== "conversation" ? (
              <div class="wt-modal-warn-box">
                <strong>{edit ? uiText("暂时无法同时回退文件") : uiText("预检未通过，不会修改文件或回退对话：")}</strong>
                {preview.blockers.map((b, idx) => (
                  <span key={`${b.code}-${b.path ?? idx}`}>· {serverText(b.message)}</span>
                ))}
              </div>
            ) : null}

            {edit && mode !== "both" ? null : preview.plannedFiles.length > 0 ? (
              <div class="git-commit-files">
                {preview.plannedFiles.map((f) => (
                  <div key={f.path} class="git-commit-file-line">
                    <span class={`git-badge ${f.action === "delete" ? "st-D" : "st-M"}`}>
                      {f.action === "delete" ? "D" : "R"}
                    </span>
                    <span>{f.path}</span>
                    <span style={{ marginLeft: "auto", color: "var(--text-muted)" }}>
                      {f.action === "delete" ? uiText("删除新建文件") : uiText("恢复至修改前")}
                    </span>
                  </div>
                ))}
              </div>
            ) : preview.canRevert ? (
              <div class="wb-empty-note">
                {uiText("没有需要恢复的工作区文件；确认后只回退对话。")}
              </div>
            ) : null}
          </>
        ) : null}

        {previewError ? <div class="git-commit-error" role="alert">{previewError}</div> : null}
        {submitError ? (
          <div class="git-commit-error" role="alert">
            <div>{submitError}</div>
            <div>{uiText("请先核对工作区状态，再重新预检。")}</div>
          </div>
        ) : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={loading || submitting} onClick={() => void loadPreview()}>
            {uiText("重新预检")}
          </button>
          <button type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class={edit && mode !== "both" ? "btn-primary btn-xs" : "btn-danger-sm"}
            disabled={!canSubmit || loading || submitting || Boolean(submitError)}
            onClick={() => void handleConfirm()}
          >
            {edit ? submitting ? uiText("正在重新提问…") : uiText("回退并发送")
              : submitting ? uiText("原子回退中…") : uiText("确认原子回退")}
          </button>
        </div>
      </div>
    </div>
  );
}
