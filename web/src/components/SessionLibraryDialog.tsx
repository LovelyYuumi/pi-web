import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { HistoricalSessionMeta, RegisteredProject, SessionLibrary, SessionLibraryAction, SessionLocation } from "@shared/types";
import { fetchSessionLibrary, manageSession } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CloseIcon } from "./Icons";

interface Props {
  project: RegisteredProject;
  trashTarget?: HistoricalSessionMeta;
  onClose: () => void;
  onChanged: (session: HistoricalSessionMeta, from: SessionLocation) => void;
}

function title(session: HistoricalSessionMeta) {
  return session.name || session.firstMessage || uiText("未命名会话");
}

export function SessionLibraryDialog({ project, trashTarget, onClose, onChanged }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [library, setLibrary] = useState<SessionLibrary>();
  const [target, setTarget] = useState(trashTarget ? { session: trashTarget, from: "active" as SessionLocation } : undefined);
  const [confirm, setConfirm] = useState<"trash" | "purge" | undefined>(trashTarget ? "trash" : undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  useLayoutEffect(() => {
    if (confirm) cancelRef.current?.focus();
  }, [confirm]);
  useEffect(() => {
    if (trashTarget) return;
    const controller = new AbortController();
    void fetchSessionLibrary(project.projectId, controller.signal).then(setLibrary).catch((error: unknown) => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : uiText("读取归档和回收站失败。"));
    });
    return () => controller.abort();
  }, [project.projectId, trashTarget]);

  const perform = async (action: SessionLibraryAction) => {
    if (!target || pending) return;
    setPending(true);
    setError("");
    try {
      setLibrary(await manageSession(project.projectId, target.session, target.from, action));
      setConfirm(undefined);
      setTarget(undefined);
      onChanged(target.session, target.from);
      if (trashTarget) ref.current?.close();
    } catch (error) {
      setError(error instanceof Error ? error.message : uiText("会话操作失败。"));
    } finally {
      setPending(false);
    }
  };
  return (
    <dialog ref={ref} class={`modal-dialog session-library-dialog ${trashTarget ? "session-trash-dialog" : ""}`}
      aria-labelledby={id} onClose={onClose} onCancel={(event) => { if (pending) event.preventDefault(); }}>
      <div class="modal-inner">
        <header class="modal-header">
          <div>
            <h2 id={id} class="modal-title">{uiText(trashTarget ? "移入回收站" : target ? "管理会话" : "归档与回收站")}</h2>
            <p class="modal-subtitle">{target ? title(target.session) : project.name}</p>
          </div>
          <button type="button" class="btn-ghost" autofocus={!trashTarget} disabled={pending}
            onClick={() => ref.current?.close()} aria-label={uiText("关闭")}>
            <CloseIcon />
          </button>
        </header>
        {error ? <p class="modal-section agent-setup-status is-error" role="alert">{error}</p> : null}
        {target ? (
          <div class="modal-section session-library-actions">
            {!confirm ? (
              <>
                <button type="button" class="btn-secondary" disabled={pending} onClick={() => void perform("restore")}>{uiText("恢复到项目")}</button>
                <button type="button" class="btn-danger" disabled={pending} onClick={() => setConfirm(target.from === "trash" ? "purge" : "trash")}>
                  {uiText(target.from === "trash" ? "永久删除" : "移入回收站")}
                </button>
                <button type="button" class="btn-secondary" disabled={pending} onClick={() => { setTarget(undefined); setError(""); }}>{uiText("返回列表")}</button>
              </>
            ) : (
              <>
                <p class="session-delete-explanation">{uiText(confirm === "trash" ? "移入回收站后，可以从这里恢复此会话。" : "永久删除将移除这段会话的本地记录，且无法恢复。")}</p>
                <button ref={cancelRef} type="button" class="btn-secondary" disabled={pending}
                  onClick={() => { if (trashTarget) ref.current?.close(); else setConfirm(undefined); }}>{uiText("取消")}</button>
                <button type="button" class="btn-danger" disabled={pending} onClick={() => void perform(confirm)}>{uiText(confirm === "purge" ? "确认永久删除" : "确认移入回收站")}</button>
              </>
            )}
          </div>
        ) : library ? (
          <div class="modal-section session-library-list">
            {(["archive", "trash"] as const).map((from) => (
              <section key={from}>
                <h3 class="field-label">{uiText(from === "archive" ? "已归档" : "回收站")}</h3>
                {library[from].length ? (
                  <ul>
                    {library[from].map((session) => (
                      <li key={session.filePath}>
                        <button type="button" class="btn-secondary" onClick={() => { setError(""); setTarget({ from, session }); }}>
                          <span>{title(session)}</span>
                          <span class="session-library-folder">{session.folderName}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : <p class="wb-empty-note">{uiText(from === "archive" ? "暂无归档会话" : "回收站为空")}</p>}
              </section>
            ))}
          </div>
        ) : !error ? <p class="modal-section" role="status">{uiText("正在读取归档和回收站…")}</p> : null}
      </div>
    </dialog>
  );
}
