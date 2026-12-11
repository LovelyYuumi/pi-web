import { useEffect, useRef } from "preact/hooks";
import { uiText } from "../lib/i18n";

export function SingleFileRevertConfirmation({ path, onConfirm, onCancel }: {
  path: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus({ preventScroll: true }); }, [path]);
  return (
    <div class="turn-files-confirm" role="region" aria-label={uiText("确认撤销修改")} onKeyDown={(e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    }}>
      <div style={{ overflowWrap: "anywhere" }}>
        <div>{uiText("确认撤销 {0} 的本轮修改？", path)}</div>
        <div>{uiText("普通撤销只恢复文件，不回退对话。执行前仍需核对磁盘；有冲突的文件会跳过，其他文件仍可撤销。")}</div>
      </div>
      <div class="turn-files-confirm-actions">
        <button type="button" class="btn-danger-sm file-revert-confirm" onClick={onConfirm}>{uiText("确认撤销")}</button>
        <button type="button" class="btn-ghost-sm" ref={cancel} onClick={onCancel}>{uiText("取消")}</button>
      </div>
    </div>
  );
}
