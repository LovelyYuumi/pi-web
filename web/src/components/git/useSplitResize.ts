import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";

interface UseSplitResizeOptions {
  storageKey: string;
  cssVar: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  maxRatio?: number;
  containerRef: RefObject<HTMLElement>;
}

function clampWidth(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? clampWidth(parsed, min, max) : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredWidth(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(Math.round(value)));
  } catch {
    // Storage optional.
  }
}

export function useSplitResize({
  storageKey,
  cssVar,
  defaultWidth,
  minWidth,
  maxWidth,
  maxRatio = 0.48,
  containerRef
}: UseSplitResizeOptions) {
  const [width, setWidth] = useState<number>(() => readStoredWidth(storageKey, defaultWidth, minWidth, maxWidth));
  const [dragging, setDragging] = useState(false);
  const widthRef = useRef(width);
  widthRef.current = width;

  const computeEffectiveMax = useCallback(() => {
    const containerWidth = containerRef.current?.clientWidth ?? 0;
    if (containerWidth > 0) {
      return Math.max(minWidth, Math.min(maxWidth, Math.floor(containerWidth * maxRatio)));
    }
    return maxWidth;
  }, [containerRef, maxRatio, maxWidth, minWidth]);

  // Keep width inside container bounds if the pane shrinks (e.g. exiting full-screen).
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(() => {
      const cap = computeEffectiveMax();
      if (widthRef.current > cap) {
        widthRef.current = cap;
        el.style.setProperty(cssVar, `${cap}px`);
        setWidth(cap);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [containerRef, computeEffectiveMax, cssVar]);

  const onPointerDown = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const target = e.currentTarget as HTMLElement | null;
      const container = containerRef.current;
      target?.setPointerCapture?.(e.pointerId);
      const startX = e.clientX;
      const startWidth = widthRef.current;
      const effectiveMax = computeEffectiveMax();
      let latest = startWidth;
      let rafId = 0;

      setDragging(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      // Mutate the CSS custom property directly during pointermove (0 Preact re-renders while dragging).
      const applyFrame = () => {
        rafId = 0;
        container?.style.setProperty(cssVar, `${latest}px`);
      };

      const handleMove = (ev: PointerEvent) => {
        const next = clampWidth(startWidth + (ev.clientX - startX), minWidth, effectiveMax);
        if (next === latest) return;
        latest = next;
        if (!rafId) {
          rafId = typeof requestAnimationFrame === "function" ? requestAnimationFrame(applyFrame) : 0;
          if (!rafId) applyFrame();
        }
      };

      const finish = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
        target?.releasePointerCapture?.(e.pointerId);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        container?.style.setProperty(cssVar, `${latest}px`);
        widthRef.current = latest;
        setWidth(latest);
        setDragging(false);
        writeStoredWidth(storageKey, latest);
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [computeEffectiveMax, containerRef, cssVar, minWidth, storageKey]
  );

  const onDoubleClick = useCallback(() => {
    const reset = clampWidth(defaultWidth, minWidth, computeEffectiveMax());
    widthRef.current = reset;
    containerRef.current?.style.setProperty(cssVar, `${reset}px`);
    setWidth(reset);
    writeStoredWidth(storageKey, reset);
  }, [computeEffectiveMax, containerRef, cssVar, defaultWidth, minWidth, storageKey]);

  const onKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home") return;
      e.preventDefault();
      const cap = computeEffectiveMax();
      const next =
        e.key === "Home"
          ? clampWidth(defaultWidth, minWidth, cap)
          : clampWidth(widthRef.current + (e.key === "ArrowRight" ? 20 : -20), minWidth, cap);
      widthRef.current = next;
      containerRef.current?.style.setProperty(cssVar, `${next}px`);
      setWidth(next);
      writeStoredWidth(storageKey, next);
    },
    [computeEffectiveMax, containerRef, cssVar, defaultWidth, minWidth, storageKey]
  );

  return {
    width,
    dragging,
    handleProps: {
      role: "separator" as const,
      "aria-orientation": "vertical" as const,
      "aria-valuemin": minWidth,
      "aria-valuemax": maxWidth,
      "aria-valuenow": width,
      tabIndex: 0,
      onPointerDown,
      onDoubleClick,
      onKeyDown
    }
  };
}
