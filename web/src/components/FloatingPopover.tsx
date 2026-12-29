import type { ComponentChildren, JSX, RefObject } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useRef } from "preact/hooks";

const supportsPopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

export interface FloatingPopoverProps {
  open: boolean;
  anchorRef: RefObject<HTMLElement>;
  onClose?: () => void;
  preferredSide?: "up" | "down";
  align?: "start" | "end";
  gap?: number;
  edge?: number;
  className: string;
  role?: JSX.AriaRole;
  ariaLabel?: string;
  /** Keep managing outside-pointerdown & Escape dismissal inside FloatingPopover (default true). */
  manageDismiss?: boolean;
  /** Move keyboard focus inside the popover when opened (default true; set false for hover-opened popovers). */
  autoFocus?: boolean;
  /** Optional extra element ref that counts as "inside" when checking outside clicks. */
  insideRef?: RefObject<HTMLElement>;
  /** Expose the rendered panel DOM node to caller (e.g., for focus management). */
  panelRef?: RefObject<HTMLDivElement>;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  children: ComponentChildren;
}

/**
 * Top-layer floating popover rendered via createPortal(document.body) + Popover API.
 * Escapes all ancestor overflow:hidden and backdrop-filter stacking contexts,
 * auto-flips vertically based on available viewport room, and clamps within viewport bounds.
 */
export function FloatingPopover({
  open,
  anchorRef,
  onClose,
  preferredSide = "up",
  align = "start",
  gap = 8,
  edge = 10,
  className,
  role = "dialog",
  ariaLabel,
  manageDismiss = true,
  autoFocus = true,
  insideRef,
  panelRef: externalPanelRef,
  onMouseEnter,
  onMouseLeave,
  children
}: FloatingPopoverProps) {
  const internalPanelRef = useRef<HTMLDivElement>(null);
  const panelRef = externalPanelRef ?? internalPanelRef;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!open || !anchor || !panel) return;

    // Use native Top-Layer Popover API only when an enclosing or active modal <dialog>
    // exists. On macOS Chromium native fullscreen Spaces ("单应用桌面"), non-dialog
    // Top-Layer popovers anchored near the viewport bottom suffer from Blink's fullscreen
    // toolbar hit-test clipping; rendering as a standard document.body fixed layer still
    // escapes every app-shell overflow/backdrop-filter trap without triggering that bug.
    const useNativePopover =
      supportsPopover &&
      Boolean(anchor.closest("dialog") || document.querySelector("dialog[open]:not(.askq-dock)"));

    if (useNativePopover) {
      panel.setAttribute("popover", "manual");
      try {
        if (!panel.matches(":popover-open")) panel.showPopover();
      } catch {
        // Ignore if browser rejects showPopover in synthetic/detached environments
      }
    } else {
      panel.removeAttribute("popover");
    }

    // Dismiss any active passive hover tooltip (e.g. trigger button hint) so it never
    // overlaps controls near the edge of the newly opened popover.
    document.dispatchEvent(new CustomEvent("pi-studio:popover-open"));

    let frame = 0;
    const place = () => {
      const box = anchor.getBoundingClientRect();
      const vv = window.visualViewport;
      const vw = vv?.width ?? document.documentElement.clientWidth;
      const vh = vv?.height ?? document.documentElement.clientHeight;
      const vTop = vv?.offsetTop ?? 0;
      const vLeft = vv?.offsetLeft ?? 0;

      const rawAbove = Math.max(0, Math.floor(box.top - vTop - gap - edge));
      const rawBelow = Math.max(0, Math.floor(vTop + vh - box.bottom - gap - edge));

      // Measure un-transformed layout dimensions so entrance animations never skew anchoring.
      panel.style.maxHeight = "";
      panel.style.maxWidth = `${Math.max(0, Math.floor(vw - edge * 2))}px`;
      const naturalHeight = Math.max(panel.offsetHeight, panel.scrollHeight);

      // Pick the side using real unfloored space so short viewports never mis-flip.
      let side: "up" | "down" = preferredSide;
      if (preferredSide === "down" && naturalHeight > rawBelow && rawAbove > rawBelow) {
        side = "up";
      } else if (preferredSide === "up" && naturalHeight > rawAbove && rawBelow > rawAbove) {
        side = "down";
      }

      const maxH = Math.max(40, side === "up" ? rawAbove : rawBelow);
      if (naturalHeight > maxH) {
        panel.style.maxHeight = `${maxH}px`;
      }

      // Compute explicit top coordinates for both sides (avoiding bottom-pinned ICB drift
      // in Chromium macOS fullscreen Spaces); ResizeObserver keeps top aligned whenever
      // async or conditional sections change panel height.
      const renderedHeight = Math.min(panel.offsetHeight || naturalHeight, maxH);
      panel.style.bottom = "auto";
      if (side === "up") {
        const minTop = vTop + edge;
        const maxTop = Math.max(minTop, Math.round(box.top - gap - renderedHeight));
        panel.style.top = `${Math.max(minTop, Math.min(maxTop, vTop + vh - renderedHeight - edge))}px`;
      } else {
        const minTop = vTop + edge;
        const maxTop = Math.max(minTop, Math.round(vTop + vh - renderedHeight - edge));
        panel.style.top = `${Math.max(minTop, Math.min(Math.round(box.bottom + gap), maxTop))}px`;
      }

      const panelWidth = panel.offsetWidth || panel.getBoundingClientRect().width;
      const desiredLeft = align === "end" ? box.right - panelWidth : box.left;
      const minLeft = vLeft + edge;
      const maxLeft = Math.max(minLeft, vLeft + vw - panelWidth - edge);
      const left = Math.max(minLeft, Math.min(desiredLeft, maxLeft));

      panel.style.left = `${Math.round(left)}px`;
      panel.style.right = "auto";
      panel.dataset.side = side;
    };

    place();

    // Move keyboard focus into interactive popovers when opened so Tab walks popover controls
    // rather than skipping past the portaled panel back into the underlying document.
    const focusRaf = manageDismiss && autoFocus
      ? requestAnimationFrame(() => {
          if (!panel.contains(document.activeElement)) {
            const firstFocusable = panel.querySelector<HTMLElement>(
              'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"]), a[href]'
            );
            (firstFocusable ?? panel).focus({ preventScroll: true });
          }
        })
      : 0;

    const schedulePlace = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };

    const onScroll = (e: Event) => {
      // Scrolling inside the popover itself should not trigger container re-layout/jitter.
      if (e.target instanceof Node && panel.contains(e.target)) return;
      schedulePlace();
    };

    const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedulePlace) : null;
    resizeObserver?.observe(panel);
    resizeObserver?.observe(anchor);

    const onPointerDown = (e: PointerEvent) => {
      if (!manageDismiss) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (anchor.contains(target) || panel.contains(target) || insideRef?.current?.contains(target)) {
        return;
      }
      onCloseRef.current?.();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!manageDismiss) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        const restoreFocus = panel.contains(document.activeElement) || document.activeElement === document.body;
        onCloseRef.current?.();
        if (!restoreFocus) return;
        const focusTarget = anchor.matches("button, [tabindex], a, input")
          ? anchor
          : anchor.querySelector<HTMLElement>("button, [tabindex], a, input:not([hidden],[type=hidden])");
        focusTarget?.focus({ preventScroll: true });
      }
    };

    const dialog = anchor.closest("dialog");
    const onDialogClose = () => onCloseRef.current?.();

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", schedulePlace);
    window.addEventListener("scroll", onScroll, true);
    window.visualViewport?.addEventListener("resize", schedulePlace);
    window.visualViewport?.addEventListener("scroll", schedulePlace);
    dialog?.addEventListener("close", onDialogClose);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (focusRaf) cancelAnimationFrame(focusRaf);
      resizeObserver?.disconnect();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", schedulePlace);
      window.removeEventListener("scroll", onScroll, true);
      window.visualViewport?.removeEventListener("resize", schedulePlace);
      window.visualViewport?.removeEventListener("scroll", schedulePlace);
      dialog?.removeEventListener("close", onDialogClose);
      if (supportsPopover) {
        try {
          if (panel.matches(":popover-open")) panel.hidePopover();
        } catch {
          // Ignore teardown error
        }
      }
    };
  }, [open, anchorRef, panelRef, preferredSide, align, gap, edge, manageDismiss, autoFocus, insideRef]);

  if (!open || typeof document === "undefined") return null;

  // Mount inside an enclosing modal <dialog> when present so the popover stays
  // outside HTML's inert subtree rule while still escaping overflow via portal/Popover API.
  const portalHost = anchorRef.current?.closest("dialog") ?? document.body;
  const needsDialogTopLayer =
    supportsPopover && Boolean(portalHost !== document.body || document.querySelector("dialog[open]:not(.askq-dock)"));

  return createPortal(
    <div
      ref={panelRef}
      class={`floating-popover-layer ${className}`}
      role={role}
      aria-label={ariaLabel}
      tabIndex={-1}
      popover={needsDialogTopLayer ? "manual" : undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </div>,
    portalHost
  );
}
