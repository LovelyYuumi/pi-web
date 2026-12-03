import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { HistoricalSessionMeta, RegisteredProject, SessionLibrary, SessionLibraryAction, SessionLocation } from "@shared/types";
import { fetchSessionLibrary, manageSession } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CloseIcon } from "./Icons";

interface Props {
  project: RegisteredProject;
  deleteTarget?: HistoricalSessionMeta;
  onClose: () => void;
  onChanged: (session: HistoricalSessionMeta, from: SessionLocation, action: SessionLibraryAction) => void;
}

interface LibraryTarget {
  session: HistoricalSessionMeta;
  from: SessionLocation;
  confirmDelete?: boolean;
}

function title(session: HistoricalSessionMeta) {
  return session.name || session.firstMessage || uiText("未命名会话");
}

export function SessionLibraryDialog({ project, deleteTarget, onClose, onChanged }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [library, setLibrary] = useState<SessionLibrary>();
  const [target, setTarget] = useState<LibraryTarget | undefined>(deleteTarget
    ? { session: deleteTarget, from: "active", confirmDelete: true }
    : undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  const confirmingDelete = Boolean(target?.confirmDelete);
  useLayoutEffect(() => {
    if (confirmingDelete) cancelRef.current?.focus();
  }, [confirmingDelete]);
  useEffect(() => {
    if (deleteTarget) return;
    const controller = new AbortController();
    void fetchSessionLibrary(project.projectId, controller.signal).then(setLibrary).catch((error: unknown) => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : uiText("读取归档失败。"));
    });
    return () => controller.abort();
  }, [project.projectId, deleteTarget]);

  // Old trash entries stay reachable from the archive without a filesystem migration.
  const archived = library && [
    ...library.archive.map(session => ({ session, from: "archive" as const })),
    ...library.trash.map(session => ({ session, from: "trash" as const }))
  ].sort((a, b) => b.session.modifiedAt.localeCompare(a.session.modifiedAt));

  const perform = async (action: SessionLibraryAction) => {
    if (!target || pending) return;
    setPending(true);
    setError("");
    try {
      setLibrary(await manageSession(project.projectId, target.session, target.from, action));
      setTarget(undefined);
      if (deleteTarget) ref.current?.close();
      onChanged(target.session, target.from, action);
    } catch (error) {
      setError(error instanceof Error ? error.message : uiText("会话操作失败。"));
    } finally {
      setPending(false);
    }
  };
  return (
    <dialog ref={ref} class={`modal-dialog session-library-dialog ${deleteTarget ? "session-delete-dialog" : ""}`}
      aria-labelledby={id} aria-describedby={confirmingDelete ? id + "-delete" : undefined}
      onClose={onClose} onCancel={(event) => { if (pending) event.preventDefault(); }}>
      <div class="modal-inner">
        <header class="modal-header">
          <div>
            <h2 id={id} class="modal-title">{uiText(confirmingDelete ? "删除会话" : target ? "管理会话" : "已归档的会话")}</h2>
            <p class="modal-subtitle">{target ? title(target.session) : project.name}</p>
          </div>
          <button type="button" class="btn-ghost" autofocus={!deleteTarget} disabled={pending}
            onClick={() => ref.current?.close()} aria-label={uiText("关闭")}>
            <CloseIcon />
          </button>
        </header>
        {error ? <p class="modal-section agent-setup-status is-error" role="alert">{error}</p> : null}
        {target ? (
          <div class="modal-section">
            {!confirmingDelete ? (
              <>
                <button type="button" class="btn-secondary" disabled={pending} onClick={() => void perform("restore")}>{uiText("恢复到项目")}</button>
                <button type="button" class="btn-danger" disabled={pending} onClick={() => setTarget({ ...target, confirmDelete: true })}>
                  {uiText("永久删除")}
                </button>
                <button type="button" class="btn-secondary" disabled={pending} onClick={() => { setTarget(undefined); setError(""); }}>{uiText("返回列表")}</button>
              </>
            ) : (
              <>
                <p id={id + "-delete"} class="session-delete-explanation">{uiText("永久删除将移除这段会话的本地记录，且无法恢复。")}</p>
                <div class="session-delete-actions">
                  <button ref={cancelRef} type="button" class="btn-secondary" autofocus={confirmingDelete} disabled={pending}
                    onClick={() => { if (deleteTarget) ref.current?.close(); else setTarget({ ...target, confirmDelete: false }); }}>{uiText("取消")}</button>
                  <button type="button" class="btn-danger" disabled={pending} onClick={() => void perform("delete")}>
                    {uiText(pending ? "正在删除…" : "永久删除")}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : archived ? (
          <div class="modal-section session-library-list">
            {archived.length ? (
              <ul>
                {archived.map(({ from, session }) => (
                  <li key={session.filePath}>
                    <button type="button" class="btn-secondary" onClick={() => { setError(""); setTarget({ from, session }); }}>
                      <span>{title(session)}</span>
                      <span class="session-library-folder">{session.folderName}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p class="wb-empty-note">{uiText("暂无归档会话")}</p>}
          </div>
        ) : !error ? <p class="modal-section" role="status">{uiText("正在读取归档…")}</p> : null}
      </div>
    </dialog>
  );
}
