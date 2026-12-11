import { useEffect, useRef, useState } from "preact/hooks";
import type { CheckpointPreviewResponse, CheckpointRevertResponse } from "@shared/types";
import { fetchCheckpointPreview, revertSessionCheckpoint } from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";

interface CheckpointRevertModalProps {
  sessionKey: string;
  turnId: string;
  onClose: () => void;
  onReverted: (res: CheckpointRevertResponse) => void;
}

export function CheckpointRevertModal({
  sessionKey,
  turnId,
  onClose,
  onReverted
}: CheckpointRevertModalProps) {
  const [preview, setPreview] = useState<CheckpointPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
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

  const handleConfirm = async () => {
    if (!preview?.canRevert || submitInFlight.current || submitError) return;
    submitInFlight.current = true;
    setSubmitting(true);
    try {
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
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("原子联合 Checkpoint 回退")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("原子联合 Checkpoint 回退")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="wb-empty-note" style={{ textAlign: "left", padding: 0 }}>
          {uiText("联合回退处理所选轮次及之后的对话和文件，并把原提问放回输入框。所有检查通过才会修改文件，不允许部分撤销；若文件恢复或对话回退中途失败，会尝试恢复已改动的文件。")}
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在执行两阶段文件指纹与叶节点预检…")}</div>
        ) : preview && !submitError ? (
          <>
            <div class="git-modal-meta">
              <span>{uiText("回退轮次：{0} 轮", preview.tailTurnCount)}</span>
              <span>{uiText(preview.canRevert ? "涉及文件：{0} 个" : "通过文件检查：{0} 个", preview.plannedFiles.length)}</span>
            </div>

            {preview.blockers.length > 0 ? (
              <div class="wt-modal-warn-box">
                <strong>{uiText("预检未通过，不会修改文件或回退对话：")}</strong>
                {preview.blockers.map((b, idx) => (
                  <span key={`${b.code}-${b.path ?? idx}`}>· {serverText(b.message)}</span>
                ))}
              </div>
            ) : null}

            {preview.plannedFiles.length > 0 ? (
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
            class="btn-danger-sm"
            disabled={!preview?.canRevert || loading || submitting || Boolean(submitError)}
            onClick={() => void handleConfirm()}
          >
            {submitting ? uiText("原子回退中…") : uiText("确认原子回退")}
          </button>
        </div>
      </div>
    </div>
  );
}
