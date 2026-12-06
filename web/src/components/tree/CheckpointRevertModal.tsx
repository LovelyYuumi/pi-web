import { useEffect, useState } from "preact/hooks";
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
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadPreview = (preserveError = false) => {
    setLoading(true);
    if (!preserveError) setErrorText(null);
    void fetchCheckpointPreview(sessionKey, turnId)
      .then(setPreview)
      .catch((err) => {
        setErrorText(err instanceof Error ? serverText(err.message) : uiText("预检联合 Checkpoint 失败"));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadPreview();
  }, [sessionKey, turnId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

  const handleConfirm = async () => {
    if (!preview?.canRevert || submitting) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      const res = await revertSessionCheckpoint(sessionKey, {
        turnId: preview.targetTurnId,
        expectedLeafId: preview.activeLeafId,
        ...(preview.planFingerprint ? { planFingerprint: preview.planFingerprint } : {})
      });
      onReverted(res);
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("联合原子回退失败"));
      loadPreview(true);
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
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("原子联合 Checkpoint 回退")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("原子联合 Checkpoint 回退")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="wb-empty-note" style={{ textAlign: "left", padding: 0 }}>
          {uiText("将从当前活跃叶节点连续倒序回退所选轮次及之后全部对话节点与工作区文件，并把原提问放回输入框；两阶段预检必须 100% 通过才写盘，失败自动补偿恢复。")}
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在执行两阶段文件指纹与叶节点预检…")}</div>
        ) : preview ? (
          <>
            <div class="git-modal-meta">
              <span>{uiText("回退轮次：{0} 轮", preview.tailTurnCount)}</span>
              <span>{uiText("涉及文件：{0} 个", preview.plannedFiles.length)}</span>
            </div>

            {preview.blockers.length > 0 ? (
              <div class="wt-modal-warn-box">
                <strong>{uiText("预检未通过（已阻止全部写盘，零文件被改动）：")}</strong>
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
            ) : (
              <div class="wb-empty-note">
                {uiText("这 {0} 轮未产生需要回滚的工作区文件修改，仅将对话叶节点回退至此轮之前。", preview.tailTurnCount)}
              </div>
            )}
          </>
        ) : null}

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={loading || submitting} onClick={() => loadPreview()}>
            {uiText("重新预检")}
          </button>
          <button type="button" class="btn-ghost-sm" disabled={submitting} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-danger-sm"
            disabled={!preview?.canRevert || loading || submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting ? uiText("原子回退中…") : uiText("确认原子回退")}
          </button>
        </div>
      </div>
    </div>
  );
}
