import { useEffect } from "preact/hooks";

const DEFAULT_OPEN_DELAY_MS = 280;
const SIDE_OPEN_DELAY_MS = 420;
const WARM_OPEN_DELAY_MS = 80;
const WARM_WINDOW_MS = 180;
const CLOSE_DELAY_MS = 160;

function shouldSkipTruncatedOnlyTooltip(el: HTMLElement): boolean {
  if (el.dataset.tooltipIfTruncated !== "true") return false;
  const target = el.querySelector<HTMLElement>("[data-tooltip-truncate-target]") ?? el;
  return target.scrollWidth <= target.clientWidth + 1;
}

/** One hint surface for the workspace, including controls inside modal dialogs. */
export function TooltipLayer() {
  useEffect(() => {
    const hint = document.createElement("div");
    hint.id = "workspace-tooltip";
    hint.className = "workspace-tooltip";
    hint.setAttribute("role", "tooltip");
    const nativePopover = typeof hint.showPopover === "function";
    if (nativePopover) hint.setAttribute("popover", "hint");

    let anchor: HTMLElement | null = null;
    let pendingAnchor: HTMLElement | null = null;
    let openTimer: number | undefined;
    let closeTimer: number | undefined;
    let lastClosedAt = 0;
    let pointerX = 0;
    let pointerY = 0;
    let dismissedAt: { x: number; y: number } | null = null;
    let dismissedAnchor: HTMLElement | null = null;

    const cancelOpen = () => {
      window.clearTimeout(openTimer);
      openTimer = undefined;
      pendingAnchor = null;
    };
    const cancelClose = () => {
      window.clearTimeout(closeTimer);
      closeTimer = undefined;
    };

    const close = () => {
      cancelOpen();
      cancelClose();
      if (!anchor) return;
      const descriptions = (anchor.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
      if (descriptions.includes(hint.id)) {
        const remaining = descriptions.filter((id) => id !== hint.id);
        if (remaining.length) anchor.setAttribute("aria-describedby", remaining.join(" "));
        else anchor.removeAttribute("aria-describedby");
      }
      if (anchor.hasAttribute("data-tooltip-activate")) {
        anchor.setAttribute("aria-expanded", "false");
        anchor.removeAttribute("aria-controls");
      }
      observer.disconnect();
      visibility.disconnect();
      if (nativePopover && hint.matches(":popover-open")) hint.hidePopover();
      hint.remove();
      delete hint.dataset.placement;
      delete hint.dataset.interactive;
      anchor = null;
      lastClosedAt = Date.now();
    };

    const position = () => {
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const gap = 8;
      const margin = 8;
      const preferred = anchor.dataset.tooltipPlacement;

      if (preferred === "right") {
        // Place sidebar tooltips cleanly outside the left navigation rail so sibling items below are never covered.
        const rail = anchor.closest<HTMLElement>(".sidebar");
        const railRight = rail ? rail.getBoundingClientRect().right : rect.right;
        const anchorRight = Math.max(rect.right, railRight);
        const rightLeft = anchorRight + 10;
        const fitsRight = rightLeft + hint.offsetWidth <= width - margin;
        if (fitsRight) {
          hint.dataset.placement = "right";
          const centeredTop = rect.top + (rect.height - hint.offsetHeight) / 2;
          hint.style.left = `${rightLeft}px`;
          hint.style.top = `${Math.max(margin, Math.min(centeredTop, height - hint.offsetHeight - margin))}px`;
          return;
        }
      }

      const left = rect.left + (rect.width - hint.offsetWidth) / 2;
      const above = rect.top - gap - hint.offsetHeight;
      const placeBelow = rect.bottom + gap + hint.offsetHeight <= height - margin || above < margin;
      hint.dataset.placement = placeBelow ? "bottom" : "top";
      const top = placeBelow ? rect.bottom + gap : above;
      hint.style.left = `${Math.max(margin, Math.min(left, width - hint.offsetWidth - margin))}px`;
      hint.style.top = `${Math.max(margin, Math.min(top, height - hint.offsetHeight - margin))}px`;
    };

    const visibility = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.target === anchor && !entry.isIntersecting)) close();
    });
    const isAnchorDisabled = (el: HTMLElement) =>
      ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) ||
      el.getAttribute("aria-disabled") === "true";

    const observer = new MutationObserver(() => {
      if (!anchor) return;
      const content = anchor.dataset.tooltip;
      if (!anchor.isConnected || !content || isAnchorDisabled(anchor) || anchor.closest("dialog:not([open])")) {
        close();
      } else if (hint.textContent !== content) {
        hint.textContent = content;
        position();
      }
    });

    const trigger = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLElement>("[data-tooltip]") : null;

    const show = (next: HTMLElement | null) => {
      cancelOpen();
      cancelClose();
      if (next === anchor) return;
      if (document.documentElement.classList.contains("is-sidebar-dragging")) {
        close();
        return;
      }
      close();
      if (!next?.isConnected || !next.dataset.tooltip) return;
      if (shouldSkipTruncatedOnlyTooltip(next)) return;
      anchor = next;
      hint.textContent = next.dataset.tooltip;
      hint.dataset.placement = next.dataset.tooltipPlacement === "right" ? "right" : "bottom";
      if (next.hasAttribute("data-tooltip-activate")) {
        hint.dataset.interactive = "true";
      } else {
        delete hint.dataset.interactive;
      }
      (next.closest("dialog[open]:not(.askq-dock)") || document.body).append(hint);
      if (nativePopover) hint.showPopover();
      if (next.hasAttribute("data-tooltip-activate")) {
        next.setAttribute("aria-expanded", "true");
        next.setAttribute("aria-controls", hint.id);
      }
      if ((next.getAttribute("aria-label") || next.textContent || "").trim() !== hint.textContent) {
        const ids = [next.getAttribute("aria-describedby"), hint.id].filter(Boolean);
        next.setAttribute("aria-describedby", ids.join(" "));
      }
      position();
      visibility.observe(next);
      observer.observe(next, { attributes: true, attributeFilter: ["data-tooltip", "disabled", "aria-disabled"] });
    };

    const scheduleShow = (next: HTMLElement) => {
      if (next === anchor) {
        cancelClose();
        return;
      }
      if (next === pendingAnchor) return;
      cancelOpen();
      if (document.documentElement.classList.contains("is-sidebar-dragging")) return;
      if (!next.dataset.tooltip || shouldSkipTruncatedOnlyTooltip(next)) return;

      const isWarm = Boolean(anchor) || Date.now() - lastClosedAt < WARM_WINDOW_MS;
      const rawDelay = next.dataset.tooltipDelay;
      const explicitDelay = rawDelay !== undefined && rawDelay.trim() !== "" ? Number(rawDelay) : NaN;
      const baseDelay = Number.isFinite(explicitDelay) && explicitDelay >= 0
        ? explicitDelay
        : next.dataset.tooltipPlacement === "right"
          ? SIDE_OPEN_DELAY_MS
          : DEFAULT_OPEN_DELAY_MS;
      const delay = isWarm ? Math.min(WARM_OPEN_DELAY_MS, baseDelay) : baseDelay;

      pendingAnchor = next;
      openTimer = window.setTimeout(() => {
        const target = pendingAnchor;
        pendingAnchor = null;
        openTimer = undefined;
        if (target && target.isConnected) show(target);
      }, delay);
    };

    const later = () => {
      cancelOpen();
      cancelClose();
      closeTimer = window.setTimeout(close, CLOSE_DELAY_MS);
    };

    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    hint.addEventListener("toggle", () => {
      if (anchor && nativePopover && !hint.matches(":popover-open")) close();
    }, options);
    document.addEventListener("pointerover", (event) => {
      if (event.pointerType === "touch") return;
      // Removing a hovered hint exposes the control underneath at the same coordinates.
      if (dismissedAt?.x === event.clientX && dismissedAt.y === event.clientY) return;
      dismissedAt = null;
      pointerX = event.clientX;
      pointerY = event.clientY;
      if (event.target === hint || (event.target instanceof Node && hint.contains(event.target))) {
        cancelClose();
        return;
      }
      if (dismissedAnchor && !dismissedAnchor.isConnected) dismissedAnchor = null;
      const next = trigger(event.target);
      if (next && next === dismissedAnchor) return;
      if (dismissedAnchor && next !== dismissedAnchor) dismissedAnchor = null;
      if (next && !isAnchorDisabled(next)) scheduleShow(next);
      else cancelOpen();
    }, options);
    document.addEventListener("pointermove", (event) => {
      if ((anchor || pendingAnchor) && event.pointerType !== "touch") {
        pointerX = event.clientX;
        pointerY = event.clientY;
      }
    }, options);
    document.addEventListener("pointerout", (event) => {
      if (event.pointerType === "touch") return;
      const related = event.relatedTarget;
      const relatedInHint = related === hint || (related instanceof Node && hint.contains(related));
      const relatedTrigger = trigger(related);
      if (dismissedAnchor && trigger(event.target) === dismissedAnchor && relatedTrigger !== dismissedAnchor) {
        dismissedAnchor = null;
      }
      if (pendingAnchor && relatedTrigger !== pendingAnchor) {
        cancelOpen();
      }
      if (!anchor) return;
      if (relatedInHint || relatedTrigger === anchor) return;
      if (event.target === hint || (event.target instanceof Node && hint.contains(event.target)) || trigger(event.target) === anchor) {
        later();
      }
    }, options);
    document.addEventListener("focusin", (event) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible")) {
        show(trigger(event.target));
      }
    }, options);
    document.addEventListener("focusout", (event) => {
      if (anchor && trigger(event.target) === anchor) close();
    }, options);
    document.addEventListener("input", (event) => {
      if (anchor && event.target === anchor) close();
    }, options);
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (anchor) {
        dismissedAt = { x: pointerX, y: pointerY };
        // A drawer's auto-focused close control may also show a passive tooltip.
        // Let its Escape reach the drawer instead of requiring a second key press.
        if (!(event.target instanceof Element && event.target.closest("[data-escape-closes-panel]"))) {
          event.preventDefault();
          event.stopPropagation();
        }
        close();
      } else if (pendingAnchor) {
        dismissedAt = { x: pointerX, y: pointerY };
        cancelOpen();
      }
    }, options);
    document.addEventListener("pointerdown", (event) => {
      const clicked = trigger(event.target);
      if (anchor?.hasAttribute("data-tooltip-activate") && clicked === anchor) return;
      if (event.target !== hint && !(event.target instanceof Node && hint.contains(event.target))) {
        dismissedAt = { x: pointerX, y: pointerY };
        dismissedAnchor = clicked && !clicked.hasAttribute("data-tooltip-activate") ? clicked : null;
        close();
      }
    }, options);
    document.addEventListener("click", (event) => {
      const next = trigger(event.target);
      if (next?.hasAttribute("data-tooltip-activate")) show(next);
    }, options);
    document.addEventListener("close", (event) => {
      if (event.target instanceof HTMLDialogElement && event.target.contains(hint)) close();
    }, options);
    document.addEventListener("scroll", (event) => {
      if (event.target === hint) return;
      // Tabbing to a help button can scroll its settings panel into view.
      if (anchor?.hasAttribute("data-tooltip-activate") && anchor.matches(":focus-visible")) {
        position();
        return;
      }
      if (!anchor && pendingAnchor?.hasAttribute("data-tooltip-activate") && pendingAnchor.matches(":hover")) return;
      close();
    }, options);
    document.addEventListener("pi-studio:popover-open", () => {
      if (!anchor?.hasAttribute("data-tooltip-activate")) close();
    }, options);
    window.addEventListener("resize", close, options);
    window.addEventListener("blur", close, options);
    return () => {
      listeners.abort();
      close();
    };
  }, []);
  return null;
}
