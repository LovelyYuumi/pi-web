import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";

export interface ReorderMeta {
  kind: "project" | "session";
  key: string;
  label: string;
  projectId?: string;
  group?: "pinned" | "regular";
}

interface PendingFlip {
  listEl: HTMLElement;
  group?: string;
  rects: Map<string, DOMRect>;
  movedKey: string;
  restoreFocusHandle?: boolean;
  generation: number;
}

interface ActivePointerDrag {
  meta: ReorderMeta;
  pointerId: number;
  startX: number;
  startY: number;
  lastClientY: number;
  startScrollTop: number;
  itemEl: HTMLElement;
  listEl: HTMLElement;
  captureEl: HTMLElement;
  started: boolean;
  sourceIndex: number;
  dropIndex: number;
  rafId: number;
  lastFrameTime: number;
  generation: number;
}

export interface KeyboardGrabState {
  meta: ReorderMeta;
  originalOrder: string[];
  listEl: HTMLElement;
}

interface UseSmoothReorderOptions {
  enabled: boolean;
  scrollRef: RefObject<HTMLDivElement>;
  onCommitOrder: (meta: ReorderMeta, fromIndex: number, toIndex: number) => string[] | undefined;
  onRestoreOrder: (meta: ReorderMeta, order: string[]) => void;
  getCurrentOrder: (meta: ReorderMeta) => string[];
  formatMovedAnnouncement: (label: string, position: number, total: number) => string;
  formatGrabbedAnnouncement: (label: string, position: number, total: number) => string;
  formatDroppedAnnouncement: (label: string, position: number, total: number) => string;
  formatCancelledAnnouncement: (label: string) => string;
}

const DRAG_THRESHOLD_PX = 5;
const FLIP_DURATION_MS = 210;
const FLIP_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const MAX_AUTOSCROLL_PX_PER_SEC = 520;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function queryReorderSiblings(listEl: HTMLElement, group?: string): HTMLElement[] {
  const all = Array.from(listEl.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute("data-reorder-item")
  );
  if (!group) return all;
  return all.filter((el) => el.dataset.reorderGroup === group);
}

function isIgnoredDragTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("[data-drag-handle]")) return false;
  return Boolean(
    target.closest(
      ".tree-chevron-btn, .tree-project-actions, .tree-action-btn, .tree-session-menu, [role='menu'], [role='menuitem'], input, textarea, a"
    )
  );
}

export function useSmoothReorder({
  enabled,
  scrollRef,
  onCommitOrder,
  onRestoreOrder,
  getCurrentOrder,
  formatMovedAnnouncement,
  formatGrabbedAnnouncement,
  formatDroppedAnnouncement,
  formatCancelledAnnouncement
}: UseSmoothReorderOptions) {
  const dragRef = useRef<ActivePointerDrag | null>(null);
  const pendingFlipRef = useRef<PendingFlip | null>(null);
  const generationRef = useRef(0);
  const suppressClickUntilRef = useRef(0);
  const ignoringBlurRef = useRef(false);
  const announceTimerRef = useRef<number | null>(null);

  const [announcement, setAnnouncement] = useState("");
  const [keyboardGrab, setKeyboardGrab] = useState<KeyboardGrabState | null>(null);
  const keyboardGrabRef = useRef<KeyboardGrabState | null>(null);
  keyboardGrabRef.current = keyboardGrab;

  // Keep latest callbacks in refs so long-lived pointer listeners never go stale.
  const callbacksRef = useRef({
    onCommitOrder,
    onRestoreOrder,
    getCurrentOrder,
    formatMovedAnnouncement,
    formatGrabbedAnnouncement,
    formatDroppedAnnouncement,
    formatCancelledAnnouncement
  });
  callbacksRef.current = {
    onCommitOrder,
    onRestoreOrder,
    getCurrentOrder,
    formatMovedAnnouncement,
    formatGrabbedAnnouncement,
    formatDroppedAnnouncement,
    formatCancelledAnnouncement
  };

  const announce = useCallback((message: string, delayMs = 60) => {
    if (announceTimerRef.current !== null) window.clearTimeout(announceTimerRef.current);
    setAnnouncement("");
    announceTimerRef.current = window.setTimeout(() => {
      announceTimerRef.current = null;
      setAnnouncement(message);
    }, delayMs);
  }, []);

  useEffect(() => () => {
    if (announceTimerRef.current !== null) window.clearTimeout(announceTimerRef.current);
  }, []);

  const clearDropMarker = (listEl: HTMLElement) => {
    listEl.removeAttribute("data-drop");
    listEl.style.removeProperty("--drop-x");
    listEl.style.removeProperty("--drop-y");
    listEl.style.removeProperty("--drop-w");
  };

  const computeAndRenderDropSpot = (drag: ActivePointerDrag) => {
    const scrollEl = scrollRef.current;
    const siblings = queryReorderSiblings(drag.listEl, drag.meta.group);
    if (siblings.length <= 1) {
      drag.dropIndex = drag.sourceIndex;
      clearDropMarker(drag.listEl);
      return;
    }

    const scrollRect = scrollEl?.getBoundingClientRect();
    const clampedClientY = scrollRect
      ? Math.max(scrollRect.top, Math.min(scrollRect.bottom, drag.lastClientY))
      : drag.lastClientY;

    const listRect = drag.listEl.getBoundingClientRect();
    const pointerInList = clampedClientY - listRect.top + drag.listEl.scrollTop - drag.listEl.clientTop;

    let dropIndex = siblings.length;
    for (let i = 0; i < siblings.length; i++) {
      const sibling = siblings[i]!;
      const mid = sibling.offsetTop + sibling.offsetHeight / 2;
      if (pointerInList < mid) {
        dropIndex = i;
        break;
      }
    }
    drag.dropIndex = dropIndex;

    // Skip no-op drops (item's own slot).
    if (dropIndex === drag.sourceIndex || dropIndex === drag.sourceIndex + 1) {
      clearDropMarker(drag.listEl);
      return;
    }

    const prev = dropIndex > 0 ? siblings[dropIndex - 1] : undefined;
    const next = dropIndex < siblings.length ? siblings[dropIndex] : undefined;
    const prevRect = prev?.getBoundingClientRect();
    const nextRect = next?.getBoundingClientRect();
    const refRect = nextRect ?? prevRect;
    if (!refRect) {
      clearDropMarker(drag.listEl);
      return;
    }

    const rawY = prevRect && nextRect
      ? (prevRect.bottom + nextRect.top) / 2
      : nextRect
        ? nextRect.top - 1
        : prevRect!.bottom + 1;
    const y = scrollRect
      ? Math.max(scrollRect.top + 1, Math.min(scrollRect.bottom - 1, rawY))
      : rawY;

    drag.listEl.setAttribute("data-drop", "active");
    drag.listEl.style.setProperty("--drop-x", `${Math.round(refRect.left)}px`);
    drag.listEl.style.setProperty("--drop-y", `${Math.round(y)}px`);
    drag.listEl.style.setProperty("--drop-w", `${Math.round(refRect.width)}px`);
  };

  const updateDraggedPosition = (drag: ActivePointerDrag) => {
    const scrollEl = scrollRef.current;
    const scrollDelta = scrollEl ? scrollEl.scrollTop - drag.startScrollTop : 0;
    const dy = drag.lastClientY - drag.startY + scrollDelta;
    drag.itemEl.style.translate = `0px ${dy}px`;
  };

  const animateItemBack = (itemEl: HTMLElement, fromRect: DOMRect, generation: number) => {
    if (prefersReducedMotion()) {
      itemEl.removeAttribute("data-dropping");
      return;
    }
    itemEl.getAnimations().forEach((a) => a.finish());
    const toRect = itemEl.getBoundingClientRect();
    const dx = fromRect.left - toRect.left;
    const dy = fromRect.top - toRect.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
      itemEl.removeAttribute("data-dropping");
      return;
    }
    itemEl.setAttribute("data-dropping", "true");
    const anim = itemEl.animate(
      [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
      { duration: FLIP_DURATION_MS, easing: FLIP_EASING }
    );
    const cleanup = () => {
      if (dragRef.current?.itemEl === itemEl && dragRef.current.generation !== generation) return;
      itemEl.removeAttribute("data-dropping");
    };
    anim.finished.then(cleanup, cleanup);
  };

  const recordFlipSnapshot = (
    listEl: HTMLElement,
    movedKey: string,
    generation: number,
    group?: string,
    restoreFocusHandle = false
  ): PendingFlip => {
    const rects = new Map<string, DOMRect>();
    for (const el of queryReorderSiblings(listEl, group)) {
      const k = el.dataset.reorderItem;
      if (k) rects.set(k, el.getBoundingClientRect());
    }
    return { listEl, group, rects, movedKey, restoreFocusHandle, generation };
  };

  const finishPointerDrag = useCallback((mode: "commit" | "cancel") => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (drag.rafId) cancelAnimationFrame(drag.rafId);

    document.removeEventListener("pointermove", onDocumentPointerMove);
    document.removeEventListener("pointerup", onDocumentPointerUp);
    document.removeEventListener("pointercancel", onDocumentPointerCancel);
    document.removeEventListener("keydown", onDocumentKeyDown);
    drag.captureEl.removeEventListener("lostpointercapture", onLostPointerCapture);

    if (!drag.started) return;

    try {
      if (drag.captureEl.hasPointerCapture?.(drag.pointerId)) {
        drag.captureEl.releasePointerCapture(drag.pointerId);
      }
    } catch {
      // Ignore if pointer capture already ended.
    }

    document.documentElement.classList.remove("is-sidebar-dragging");
    clearDropMarker(drag.listEl);
    suppressClickUntilRef.current = performance.now() + 260;

    const visualRect = drag.itemEl.getBoundingClientRect();
    const isRealMove =
      mode === "commit" &&
      drag.dropIndex !== drag.sourceIndex &&
      drag.dropIndex !== drag.sourceIndex + 1;

    if (isRealMove) {
      const flip = recordFlipSnapshot(drag.listEl, drag.meta.key, drag.generation, drag.meta.group);
      // Use the lifted visual rect for the moved item so it glides smoothly from cursor to slot.
      flip.rects.set(drag.meta.key, visualRect);
      drag.itemEl.style.translate = "";
      drag.itemEl.removeAttribute("data-dragging");
      drag.itemEl.setAttribute("data-dropping", "true");
      pendingFlipRef.current = flip;

      const targetIndex = drag.dropIndex > drag.sourceIndex ? drag.dropIndex - 1 : drag.dropIndex;
      const nextOrder = callbacksRef.current.onCommitOrder(drag.meta, drag.sourceIndex, targetIndex);
      if (nextOrder) {
        announce(callbacksRef.current.formatMovedAnnouncement(drag.meta.label, targetIndex + 1, nextOrder.length));
      }
      return;
    }

    // No-op drop or Escape cancel: glide smoothly back to original slot.
    drag.itemEl.style.translate = "";
    drag.itemEl.removeAttribute("data-dragging");
    if (mode === "cancel") {
      drag.itemEl.scrollIntoView({ block: "nearest", inline: "nearest" });
      announce(callbacksRef.current.formatCancelledAnnouncement(drag.meta.label));
    }
    animateItemBack(drag.itemEl, visualRect, drag.generation);
  }, [announce]);

  const finishPointerDragRef = useRef(finishPointerDrag);
  finishPointerDragRef.current = finishPointerDrag;

  function onDocumentPointerMove(event: PointerEvent) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;

    drag.lastClientY = event.clientY;

    if (!drag.started) {
      const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (dist < DRAG_THRESHOLD_PX) return;

      const siblings = queryReorderSiblings(drag.listEl, drag.meta.group);
      const sourceIndex = siblings.indexOf(drag.itemEl);
      if (sourceIndex < 0 || siblings.length <= 1) {
        finishPointerDragRef.current("cancel");
        return;
      }

      drag.started = true;
      drag.sourceIndex = sourceIndex;
      drag.dropIndex = sourceIndex;
      drag.startScrollTop = scrollRef.current?.scrollTop ?? 0;
      drag.lastFrameTime = performance.now();

      try {
        drag.captureEl.setPointerCapture(drag.pointerId);
        drag.captureEl.addEventListener("lostpointercapture", onLostPointerCapture);
      } catch {
        // Synthetic events in tests may not support pointer capture.
      }

      drag.itemEl.setAttribute("data-dragging", "true");
      document.documentElement.classList.add("is-sidebar-dragging");
      document.addEventListener("keydown", onDocumentKeyDown);

      const stepAutoScroll = (now: number) => {
        const current = dragRef.current;
        if (!current || !current.started) return;
        const dt = Math.min(0.05, Math.max(0.001, (now - current.lastFrameTime) / 1000));
        current.lastFrameTime = now;

        const scrollEl = scrollRef.current;
        if (scrollEl) {
          const rect = scrollEl.getBoundingClientRect();
          const itemHeight = current.itemEl.offsetHeight || 36;
          const zone = Math.min(Math.max(44, itemHeight), rect.height / 3);
          let velocity = 0;
          if (current.lastClientY < rect.top + zone) {
            const depth = Math.min(1.5, (rect.top + zone - current.lastClientY) / zone);
            velocity = -MAX_AUTOSCROLL_PX_PER_SEC * depth;
          } else if (current.lastClientY > rect.bottom - zone) {
            const depth = Math.min(1.5, (current.lastClientY - (rect.bottom - zone)) / zone);
            velocity = MAX_AUTOSCROLL_PX_PER_SEC * depth;
          }
          if (velocity !== 0) {
            const prevTop = scrollEl.scrollTop;
            scrollEl.scrollTop = prevTop + velocity * dt;
            if (scrollEl.scrollTop !== prevTop) {
              updateDraggedPosition(current);
              computeAndRenderDropSpot(current);
            }
          }
        }
        current.rafId = requestAnimationFrame(stepAutoScroll);
      };
      drag.rafId = requestAnimationFrame(stepAutoScroll);
    }

    event.preventDefault();
    updateDraggedPosition(drag);
    computeAndRenderDropSpot(drag);
  }

  function onDocumentPointerUp(event: PointerEvent) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    finishPointerDragRef.current("commit");
  }

  function onDocumentPointerCancel(event: PointerEvent) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    finishPointerDragRef.current("cancel");
  }

  function onLostPointerCapture() {
    if (dragRef.current?.started) {
      finishPointerDragRef.current("cancel");
    }
  }

  function onDocumentKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && dragRef.current?.started) {
      event.preventDefault();
      event.stopPropagation();
      finishPointerDragRef.current("cancel");
    }
  }

  useEffect(() => () => {
    finishPointerDragRef.current("cancel");
  }, []);

  // Run FLIP animations synchronously after Preact commits reordered DOM nodes.
  useLayoutEffect(() => {
    const flip = pendingFlipRef.current;
    if (!flip) return;
    pendingFlipRef.current = null;

    const siblings = queryReorderSiblings(flip.listEl, flip.group);
    const movedEl = siblings.find((el) => el.dataset.reorderItem === flip.movedKey);

    if (movedEl) {
      movedEl.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (flip.restoreFocusHandle) {
        const handle = movedEl.querySelector<HTMLElement>("[data-drag-handle]");
        if (handle) {
          ignoringBlurRef.current = true;
          handle.focus({ preventScroll: true });
          ignoringBlurRef.current = false;
        }
      }
    }

    if (prefersReducedMotion()) {
      movedEl?.removeAttribute("data-dropping");
      return;
    }

    for (const el of siblings) {
      const k = el.dataset.reorderItem;
      if (!k) continue;
      const oldRect = flip.rects.get(k);
      if (!oldRect) continue;
      el.getAnimations().forEach((a) => a.finish());
      const newRect = el.getBoundingClientRect();
      const dx = oldRect.left - newRect.left;
      const dy = oldRect.top - newRect.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
        if (el === movedEl) el.removeAttribute("data-dropping");
        continue;
      }
      const anim = el.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }],
        { duration: FLIP_DURATION_MS, easing: FLIP_EASING }
      );
      if (el === movedEl) {
        const clear = () => {
          if (dragRef.current?.itemEl === el && dragRef.current.generation !== flip.generation) return;
          el.removeAttribute("data-dropping");
        };
        anim.finished.then(clear, clear);
      }
    }
  });

  const startPointerDrag = useCallback((event: PointerEvent, meta: ReorderMeta) => {
    if (!enabled) return;
    if (event.button !== 0) return;
    if (dragRef.current) return;

    const target = event.target instanceof Element ? event.target : null;
    const isHandle = Boolean(target?.closest("[data-drag-handle]"));
    if (event.pointerType === "touch" && !isHandle) return;
    if (!isHandle && isIgnoredDragTarget(target)) return;

    const itemEl = (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>("[data-reorder-item]");
    const listEl = itemEl?.parentElement;
    if (!itemEl || !listEl) return;

    const siblings = queryReorderSiblings(listEl, meta.group);
    if (siblings.length <= 1) return;

    if (keyboardGrabRef.current) setKeyboardGrab(null);

    const generation = ++generationRef.current;
    const captureEl = (target?.closest<HTMLElement>("[data-drag-handle]") ?? itemEl);
    dragRef.current = {
      meta,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastClientY: event.clientY,
      startScrollTop: scrollRef.current?.scrollTop ?? 0,
      itemEl,
      listEl,
      captureEl,
      started: false,
      sourceIndex: siblings.indexOf(itemEl),
      dropIndex: siblings.indexOf(itemEl),
      rafId: 0,
      lastFrameTime: performance.now(),
      generation
    };

    document.addEventListener("pointermove", onDocumentPointerMove);
    document.addEventListener("pointerup", onDocumentPointerUp);
    document.addEventListener("pointercancel", onDocumentPointerCancel);
  }, [enabled, scrollRef]);

  const shouldSuppressClick = useCallback(() => performance.now() < suppressClickUntilRef.current, []);

  const handleKeyDown = useCallback((event: KeyboardEvent, meta: ReorderMeta) => {
    if (!enabled) return;
    const handle = event.currentTarget as HTMLElement | null;
    const itemEl = handle?.closest<HTMLElement>("[data-reorder-item]");
    const listEl = itemEl?.parentElement;
    if (!itemEl || !listEl) return;

    const currentGrab = keyboardGrabRef.current;
    const isThisGrabbed =
      currentGrab !== null &&
      currentGrab.meta.kind === meta.kind &&
      currentGrab.meta.key === meta.key &&
      currentGrab.meta.projectId === meta.projectId;

    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const order = callbacksRef.current.getCurrentOrder(meta);
      const pos = order.indexOf(meta.key) + 1;
      if (!isThisGrabbed) {
        if (order.length <= 1) return;
        setKeyboardGrab({ meta, originalOrder: [...order], listEl });
        announce(callbacksRef.current.formatGrabbedAnnouncement(meta.label, pos, order.length), 100);
      } else {
        setKeyboardGrab(null);
        announce(callbacksRef.current.formatDroppedAnnouncement(meta.label, pos, order.length), 100);
      }
      return;
    }

    if (!isThisGrabbed) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      const generation = ++generationRef.current;
      pendingFlipRef.current = recordFlipSnapshot(listEl, meta.key, generation, meta.group, true);
      callbacksRef.current.onRestoreOrder(meta, currentGrab.originalOrder);
      setKeyboardGrab(null);
      announce(callbacksRef.current.formatCancelledAnnouncement(meta.label), 180);
      return;
    }

    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const order = callbacksRef.current.getCurrentOrder(meta);
      const fromIndex = order.indexOf(meta.key);
      if (fromIndex < 0) return;
      const toIndex = event.key === "ArrowUp" ? fromIndex - 1 : fromIndex + 1;
      if (toIndex < 0 || toIndex >= order.length) return;

      const generation = ++generationRef.current;
      pendingFlipRef.current = recordFlipSnapshot(listEl, meta.key, generation, meta.group, true);
      const nextOrder = callbacksRef.current.onCommitOrder(meta, fromIndex, toIndex);
      if (nextOrder) {
        announce(callbacksRef.current.formatMovedAnnouncement(meta.label, toIndex + 1, nextOrder.length), 240);
      }
    }
  }, [enabled, announce]);

  const handleBlur = useCallback((meta: ReorderMeta) => {
    if (ignoringBlurRef.current) return;
    const current = keyboardGrabRef.current;
    if (
      current &&
      current.meta.kind === meta.kind &&
      current.meta.key === meta.key &&
      current.meta.projectId === meta.projectId
    ) {
      setKeyboardGrab(null);
    }
  }, []);

  const isKeyboardGrabbed = useCallback(
    (kind: "project" | "session", key: string, projectId?: string) =>
      keyboardGrab !== null &&
      keyboardGrab.meta.kind === kind &&
      keyboardGrab.meta.key === key &&
      keyboardGrab.meta.projectId === projectId,
    [keyboardGrab]
  );

  return {
    announcement,
    startPointerDrag,
    shouldSuppressClick,
    handleKeyDown,
    handleBlur,
    isKeyboardGrabbed
  };
}
