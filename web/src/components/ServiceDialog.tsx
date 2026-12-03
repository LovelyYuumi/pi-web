import { uiText } from "../lib/i18n";
import { useEffect, useRef, useState } from "preact/hooks";
import type { DaemonStatusPayload } from "@shared/types";
import { fetchServiceStatus, stopService } from "../lib/api";

interface ServiceDialogProps {
  open: boolean;
  onClose: () => void;
  onServiceStopped: () => void;
}

export function ServiceDialog({ open, onClose, onServiceStopped }: ServiceDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const [status, setStatus] = useState<DaemonStatusPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setLoading(true);
      setError("");
      void fetchServiceStatus()
        .then((data) => setStatus(data))
        .catch((err) => setError(err instanceof Error ? err.message : uiText("加载状态失败")))
        .finally(() => setLoading(false));
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = "";
    }
    onClose();
  };

  const isOutsideDialog = (e: PointerEvent): boolean => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    setError("");
    try {
      await stopService(true);
      onServiceStopped();
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("停止服务失败"));
    } finally {
      setStopping(false);
    }
  };

  const busyCount = status?.busySessions.length ?? 0;

  return (
    <dialog
      ref={dialogRef}
      class="modal-dialog service-dialog"
      aria-labelledby="service-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onPointerDown={(e) => {
        pressedOutsideRef.current = isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isOutsideDialog(e)) {
          dialogRef.current?.close();
        }
        pressedOutsideRef.current = false;
      }}
      onClose={handleClose}
    >
      <div class="dialog-inner">
        <h1 id="service-dialog-title" class="dialog-title">{uiText("本地 Pi Studio 服务状态")}</h1>

        <ul class="dialog-desc-list">
          <li><strong>{uiText("关闭浏览器标签页")}</strong>{uiText("：不会停止任务，后台 Pi 进程会继续执行；重新打开页面即可接回现场。")}</li>
          <li><strong>{uiText("停止生成")}</strong>{uiText("：仅中止当前会话正在进行的回复与排队。")}</li>
          <li><strong>{uiText("停止本地服务")}</strong>{uiText("：结束本机后台守护进程及所有活跃 Pi 子进程。")}</li>
        </ul>

        {loading ? (
          <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>{uiText("正在读取服务状态…")}</div>
        ) : status ? (
          <div class="service-stats-box">
            <div>{uiText("监听地址：")}<code>{status.url}</code>（PID {status.pid}）</div>
            <div>Pi CLI：<code>{status.piBin}</code>（v{status.piVersion}）</div>
            <div>{uiText("已打开项目：")}{status.projects.length}{uiText(" 个 · 活跃 Pi 会话：")}{status.activeSessions.length}{uiText(" 个")}</div>

            {busyCount > 0 ? (
              <div class="turn-error-box">{uiText("警告：当前仍有 ")}{busyCount}{uiText(" 个运行中或等待确认的任务，停止服务会中断它们：")}<ul style={{ margin: "6px 0 0", paddingLeft: "18px" }}>
                  {status.busySessions.map((b) => (
                    <li key={b.sessionKey}>
                      [{b.status}] {b.sessionName || b.sessionId}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? <div class="turn-error-box">{error}</div> : null}

        <div class="dialog-footer">
          <button type="button" class="btn-secondary" autofocus onClick={() => dialogRef.current?.close()}>{uiText("保持运行")}</button>
          <button type="button" class="btn-danger" disabled={stopping || loading} onClick={() => void handleStop()}>
            {stopping ? uiText("正在停止…") : busyCount > 0 ? uiText("仍要中断任务并停止服务") : uiText("停止本地服务")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
