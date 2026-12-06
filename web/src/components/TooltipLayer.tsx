import { useEffect } from "preact/hooks";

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
    let closeTimer: number | undefined;
    let pointerX = 0;
    let pointerY = 0;
    let dismissedAt: { x: number; y: number } | null = null;
    const cancelClose = () => window.clearTimeout(closeTimer);
    const close = () => {
      cancelClose();
      if (!anchor) return;
      const descriptions = (anchor.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
      if (descriptions.includes(hint.id)) {
        const remaining = descriptions.filter((id) => id !== hint.id);
        if (remaining.length) anchor.setAttribute("aria-describedby", remaining.join(" "));
        else anchor.removeAttribute("aria-describedby");
      }
      observer.disconnect();
      visibility.disconnect();
      if (nativePopover && hint.matches(":popover-open")) hint.hidePopover();
      hint.remove();
      anchor = null;
    };

    const position = () => {
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const gap = 6;
      const margin = 8;
      const left = rect.left + (rect.width - hint.offsetWidth) / 2;
      const above = rect.top - gap - hint.offsetHeight;
      const top = rect.bottom + gap + hint.offsetHeight <= height - margin || above < margin
        ? rect.bottom + gap : above;
      hint.style.left = Math.max(margin, Math.min(left, width - hint.offsetWidth - margin)) + "px";
      hint.style.top = Math.max(margin, Math.min(top, height - hint.offsetHeight - margin)) + "px";
    };

    const visibility = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.target === anchor && !entry.isIntersecting)) close();
    });
    const observer = new MutationObserver(() => {
      if (!anchor) return;
      const content = anchor.dataset.tooltip;
      if (!anchor.isConnected || !content || anchor.closest("dialog:not([open])")) {
        close();
      } else if (hint.textContent !== content) {
        hint.textContent = content;
        position();
      }
    });

    const trigger = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLElement>("[data-tooltip]") : null;
    const show = (next: HTMLElement | null) => {
      cancelClose();
      if (next === anchor) return;
      close();
      if (!next?.dataset.tooltip) return;
      anchor = next;
      hint.textContent = next.dataset.tooltip;
      (next.closest("dialog[open]:not(.askq-dock)") || document.body).append(hint);
      if (nativePopover) hint.showPopover();
      if ((next.getAttribute("aria-label") || next.textContent || "").trim() !== hint.textContent) {
        const ids = [next.getAttribute("aria-describedby"), hint.id].filter(Boolean);
        next.setAttribute("aria-describedby", ids.join(" "));
      }
      position();
      visibility.observe(next);
      observer.observe(next, { attributes: true, attributeFilter: ["data-tooltip"] });
    };
    const later = () => {
      cancelClose();
      closeTimer = window.setTimeout(close, 125);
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
      if (event.target === hint) cancelClose();
      else {
        const next = trigger(event.target);
        if (next) show(next);
      }
    }, options);
    document.addEventListener("pointermove", (event) => {
      if (anchor && event.pointerType !== "touch") {
        pointerX = event.clientX;
        pointerY = event.clientY;
      }
    }, options);
    document.addEventListener("pointerout", (event) => {
      if (!anchor || event.pointerType === "touch") return;
      if (event.relatedTarget === hint || trigger(event.relatedTarget) === anchor) return;
      if (event.target === hint || trigger(event.target) === anchor) later();
    }, options);
    document.addEventListener("focusin", (event) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible")) show(trigger(event.target));
    }, options);
    document.addEventListener("focusout", (event) => {
      if (anchor && trigger(event.target) === anchor) close();
    }, options);
    document.addEventListener("input", (event) => {
      if (anchor && event.target === anchor) close();
    }, options);
    document.addEventListener("keydown", (event) => {
      if (anchor && event.key === "Escape" && !event.isComposing) {
        dismissedAt = { x: pointerX, y: pointerY };
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }, options);
    document.addEventListener("pointerdown", (event) => {
      if (event.target !== hint) {
        dismissedAt = { x: pointerX, y: pointerY };
        close();
      }
    }, options);
    document.addEventListener("close", (event) => {
      if (event.target instanceof HTMLDialogElement && event.target.contains(hint)) close();
    }, options);
    document.addEventListener("scroll", (event) => {
      if (event.target !== hint) close();
    }, options);
    window.addEventListener("resize", close, options);
    window.addEventListener("blur", close, options);
    return () => { listeners.abort(); close(); };
  }, []);
  return null;
}
