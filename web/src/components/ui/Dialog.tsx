import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { CloseIcon } from "../Icons";

export type DialogSize = "s" | "m" | "l" | "xl";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ComponentChildren;
  description?: ComponentChildren;
  size?: DialogSize;
  lightDismiss?: boolean;
  closeLabel?: string;
  footer?: ComponentChildren;
  children?: ComponentChildren;
  className?: string;
}

function isPointerOutside(e: PointerEvent, dialog: HTMLDialogElement): boolean {
  const r = dialog.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

/**
 * Native <dialog> modal wrapper following modern-web-guidance:
 * - No redundant role="dialog" / aria-modal (native showModal provides them).
 * - Progressive closedby="any" + Safari bounding-box pointerdown/pointerup fallback.
 * - Resets dialog.returnValue on close so stale values never leak.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  size = "m",
  lightDismiss = true,
  closeLabel,
  footer,
  children,
  className = ""
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = "";
      onCloseRef.current();
      const prev = triggerRef.current;
      triggerRef.current = null;
      // Only restore focus to real tabbable controls; avoid bouncing focus back onto
      // programmatic-only containers like `<article class="turn-card" tabIndex={-1}>`
      // that receive focus on pointer clicks in Safari/WKWebView.
      if (prev?.isConnected && prev.tabIndex >= 0 && document.activeElement === document.body) {
        prev.focus({ preventScroll: true });
      }
    };
    dialog.addEventListener("close", handleClose);

    // Light-dismiss fallback when closedby is unsupported (e.g., Safari)
    let removeFallback: (() => void) | undefined;
    if (lightDismiss && typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const onDown = (e: PointerEvent) => {
        pressedOutside = isPointerOutside(e, dialog);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isPointerOutside(e, dialog)) dialog.close();
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onDown);
      dialog.addEventListener("pointerup", onUp);
      removeFallback = () => {
        dialog.removeEventListener("pointerdown", onDown);
        dialog.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      removeFallback?.();
    };
  }, [lightDismiss]);

  const dialogAttrs: Record<string, unknown> = {
    closedby: lightDismiss ? "any" : "closerequest"
  };

  return (
    <dialog
      ref={ref}
      class={`ui-dialog ui-dialog-${size} ${className}`.trim()}
      aria-labelledby={titleId}
      {...dialogAttrs}
    >
      <div class="ui-dialog-head">
        <div>
          <h1 class="ui-dialog-title" id={titleId}>
            {title}
          </h1>
          {description ? <p class="ui-dialog-desc">{description}</p> : null}
        </div>
        <button
          type="button"
          class="ui-icon-btn ui-icon-btn-sm"
          aria-label={closeLabel ?? uiText("关闭")}
          onClick={() => ref.current?.close()}
        >
          <CloseIcon size={16} />
        </button>
      </div>
      <div class="ui-dialog-body">{children}</div>
      {footer ? <div class="ui-dialog-foot">{footer}</div> : null}
    </dialog>
  );
}
