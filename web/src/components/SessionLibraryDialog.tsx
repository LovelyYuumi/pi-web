import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  STANDALONE_SCOPE_ID,
  type BatchManageSessionsResult,
  type HistoricalSessionMeta,
  type RegisteredProject,
  type SessionLocation
} from "@shared/types";
import { manageSession, manageSessionsBatch } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CloseIcon, PinIcon } from "./Icons";

interface Props {
  project: RegisteredProject;
  session: HistoricalSessionMeta;
  from: SessionLocation;
  onClose: () => void;
  onDeleted: (session: HistoricalSessionMeta, from: SessionLocation) => void;
}

function sessionTitle(session: HistoricalSessionMeta): string {
  return session.name || session.firstMessage || uiText("未命名会话");
}

function isOutsideDialog(dialog: HTMLDialogElement, event: PointerEvent): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

/** Focused native `<dialog>` confirmation for permanently deleting a session. */
export function SessionLibraryDialog({ project, session, from, onClose, onDeleted }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const pressedOutsideRef = useRef(false);
  const id = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
  }, []);

  const handleConfirmDelete = async () => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await manageSession(project.projectId, session, from, "delete");
      ref.current?.close();
      onDeleted(session, from);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("会话操作失败。"));
    } finally {
      setPending(false);
    }
  };

  const supportsClosedBy = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;

  return (
    <dialog
      ref={ref}
      class="modal-dialog session-delete-dialog"
      aria-labelledby={id}
      aria-describedby={`${id}-delete`}
      {...({ closedby: "any" } as Record<string, string>)}
      onPointerDown={(e) => {
        if (supportsClosedBy || pending || !ref.current) {
          pressedOutsideRef.current = false;
          return;
        }
        pressedOutsideRef.current = isOutsideDialog(ref.current, e);
      }}
      onPointerUp={(e) => {
        if (!supportsClosedBy && pressedOutsideRef.current && !pending && ref.current && isOutsideDialog(ref.current, e)) {
          ref.current.close();
        }
        pressedOutsideRef.current = false;
      }}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      onClose={() => {
        if (ref.current) ref.current.returnValue = "";
        onClose();
      }}
    >
      <div class="modal-inner">
        <header class="modal-header">
          <div>
            <h1 id={id} class="modal-title">{uiText("删除会话")}</h1>
            <p class="modal-subtitle">{sessionTitle(session)}</p>
          </div>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            disabled={pending}
            onClick={() => ref.current?.close()}
            aria-label={uiText("关闭")}
          >
            <CloseIcon />
          </button>
        </header>

        {error ? <p class="modal-section agent-setup-status is-error" role="alert">{error}</p> : null}

        <div class="modal-section">
          <p id={`${id}-delete`} class="session-delete-explanation">
            {uiText("永久删除将移除这段会话的本地记录，且无法恢复。")}
          </p>
          <div class="session-delete-actions">
            <button
              ref={cancelRef}
              type="button"
              class="btn-secondary"
              autofocus
              disabled={pending}
              onClick={() => ref.current?.close()}
            >
              {uiText("取消")}
            </button>
            <button
              type="button"
              class="btn-danger"
              disabled={pending}
              onClick={() => void handleConfirmDelete()}
            >
              {uiText(pending ? "正在删除…" : "永久删除")}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

interface BatchDeleteProps {
  project: RegisteredProject;
  sessions: HistoricalSessionMeta[];
  pinnedPaths: ReadonlySet<string>;
  from: SessionLocation;
  onClose: () => void;
  onCompleted: (result: BatchManageSessionsResult, sessions: HistoricalSessionMeta[]) => void;
}

/** Focused native `<dialog>` confirmation for permanently deleting multiple sessions in a project. */
export function SessionBatchDeleteDialog({
  project,
  sessions,
  pinnedPaths,
  from,
  onClose,
  onCompleted
}: BatchDeleteProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const pressedOutsideRef = useRef(false);
  const id = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
  }, []);

  const pinnedCount = sessions.reduce((count, s) => count + (pinnedPaths.has(s.filePath) ? 1 : 0), 0);
  const scopeName = project.projectId === STANDALONE_SCOPE_ID ? uiText("无项目会话") : project.name;

  const handleConfirmDelete = async () => {
    if (pending || sessions.length === 0) return;
    setPending(true);
    setError("");
    try {
      const result = await manageSessionsBatch(project.projectId, sessions, from, "delete");
      ref.current?.close();
      onCompleted(result, sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("批量删除会话失败。"));
    } finally {
      setPending(false);
    }
  };

  const supportsClosedBy = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;

  return (
    <dialog
      ref={ref}
      class="modal-dialog session-delete-dialog session-batch-delete-dialog"
      aria-labelledby={id}
      aria-describedby={`${id}-batch-delete`}
      {...({ closedby: "any" } as Record<string, string>)}
      onPointerDown={(e) => {
        if (supportsClosedBy || pending || !ref.current) {
          pressedOutsideRef.current = false;
          return;
        }
        pressedOutsideRef.current = isOutsideDialog(ref.current, e);
      }}
      onPointerUp={(e) => {
        if (!supportsClosedBy && pressedOutsideRef.current && !pending && ref.current && isOutsideDialog(ref.current, e)) {
          ref.current.close();
        }
        pressedOutsideRef.current = false;
      }}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      onClose={() => {
        if (ref.current) ref.current.returnValue = "";
        onClose();
      }}
    >
      <div class="modal-inner">
        <header class="modal-header">
          <div>
            <h1 id={id} class="modal-title">{uiText("批量删除 {0} 条会话", sessions.length)}</h1>
            <p class="modal-subtitle">{scopeName}</p>
          </div>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            disabled={pending}
            onClick={() => ref.current?.close()}
            aria-label={uiText("关闭")}
          >
            <CloseIcon />
          </button>
        </header>

        {error ? <p class="modal-section agent-setup-status is-error" role="alert">{error}</p> : null}

        <div class="modal-section">
          {pinnedCount > 0 ? (
            <p class="session-batch-pinned-warning" role="alert">
              <PinIcon size={12} />
              <span>{uiText("注意：选中的会话中包含 {0} 条已置顶会话。", pinnedCount)}</span>
            </p>
          ) : null}

          <ul class="session-batch-preview-list" aria-label={uiText("即将删除的会话列表")}>
            {sessions.map((s) => {
              const pinned = pinnedPaths.has(s.filePath);
              return (
                <li key={s.filePath} class="session-batch-preview-item">
                  <span class="session-batch-preview-title">{sessionTitle(s)}</span>
                  {pinned ? (
                    <span class="session-batch-preview-pin">
                      <PinIcon size={10} />
                      {uiText("已置顶")}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <p id={`${id}-batch-delete`} class="session-delete-explanation">
            {uiText("永久删除将移除这些会话的本地记录，且无法恢复。正在运行或打开终端的会话会自动跳过。")}
          </p>
          <div class="session-delete-actions">
            <button
              ref={cancelRef}
              type="button"
              class="btn-secondary"
              autofocus
              disabled={pending}
              onClick={() => ref.current?.close()}
            >
              {uiText("取消")}
            </button>
            <button
              type="button"
              class="btn-danger"
              disabled={pending}
              onClick={() => void handleConfirmDelete()}
            >
              {pending ? uiText("正在删除…") : uiText("永久删除 ({0})", sessions.length)}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
