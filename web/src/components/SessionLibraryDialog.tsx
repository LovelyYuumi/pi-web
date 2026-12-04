import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { HistoricalSessionMeta, RegisteredProject, SessionLocation } from "@shared/types";
import { manageSession } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CloseIcon } from "./Icons";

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
