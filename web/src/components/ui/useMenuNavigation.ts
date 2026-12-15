import type { RefObject } from "preact";
import { useLayoutEffect } from "preact/hooks";

/**
 * Shared accessible menu behavior for every role="menu" surface:
 * - ArrowDown / ArrowUp / Home / End navigation across enabled [role="menuitem"] elements
 * - Escape closes menu, stops immediate propagation, and restores focus to triggerRef
 * - Outside pointerdown closes menu cleanly
 */
export function useMenuNavigation(
  open: boolean,
  onClose: () => void,
  wrapRef: RefObject<HTMLElement>,
  triggerRef: RefObject<HTMLElement>
) {
  // Release the capture listener before a newly focused control receives Escape.
  useLayoutEffect(() => {
    if (!open) return;

    const getItems = () =>
      Array.from(
        wrapRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []
      );

    // Move initial focus to first menuitem when opened via keyboard
    const raf = requestAnimationFrame(() => {
      const first = getItems()[0];
      if (first && wrapRef.current && !wrapRef.current.contains(document.activeElement)) {
        first.focus({ preventScroll: true });
      }
    });

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        // A deferred restore could steal the next click from the composer.
        triggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      const items = getItems();
      if (items.length === 0) return;
      e.preventDefault();
      const idx = items.indexOf(document.activeElement as HTMLElement);
      let nextIdx = 0;
      if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = items.length - 1;
      else if (e.key === "ArrowDown") nextIdx = idx < 0 ? 0 : (idx + 1) % items.length;
      else if (e.key === "ArrowUp") nextIdx = idx <= 0 ? items.length - 1 : idx - 1;
      items[nextIdx]?.focus({ preventScroll: true });
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, wrapRef, triggerRef]);
}
