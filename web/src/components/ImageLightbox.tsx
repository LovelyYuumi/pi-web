import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import {
  clampLightboxPan,
  clampLightboxScale,
  computeFitScale,
  dataUrlToBlob,
  nextZoomStep,
  resolveDownloadFilename,
  type ImageLightboxState
} from "../lib/image-lightbox";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  FileCodeIcon,
  MinusIcon,
  PlusIcon
} from "./Icons";

interface ImageLightboxProps {
  state: ImageLightboxState | null;
  onClose: () => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}

let supportsDisplayTransitionCache: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  supportsDisplayTransitionCache = getComputedStyle(probe).display === "block";
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit(): boolean {
  return Boolean(window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay());
}

function isOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

async function blobToPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");
      ctx.drawImage(bitmap, 0, 0);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((png) => {
          if (png) resolve(png);
          else reject(new Error("PNG conversion failed"));
        }, "image/png");
      });
    } finally {
      bitmap.close();
    }
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || 1;
    canvas.height = img.naturalHeight || 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.drawImage(img, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((png) => {
        if (png) resolve(png);
        else reject(new Error("PNG conversion failed"));
      }, "image/png");
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function ImageLightbox({ state, onClose, onNotify }: ImageLightboxProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const zoomReadoutRef = useRef<HTMLButtonElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const pressedOutsideRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const [activeIndex, setActiveIndex] = useState(0);
  const [mode, setMode] = useState<"fit" | "custom">("fit");
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [copied, setCopied] = useState(false);

  const items = state?.items ?? [];
  const safeIndex = items.length ? Math.max(0, Math.min(activeIndex, items.length - 1)) : 0;
  const current = items[safeIndex];

  const closeDialog = useCallback(async () => {
    const dlg = dialogRef.current;
    if (!dlg || !dlg.open) return;
    if (!supportsTopLayerExit()) {
      dlg.setAttribute("data-closing", "");
      const animations = typeof dlg.getAnimations === "function" ? dlg.getAnimations({ subtree: true }) : [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise<void>((resolve) => window.setTimeout(resolve, 350))
        ]);
      }
      if (!dlg.hasAttribute("data-closing")) return;
      dlg.removeAttribute("data-closing");
    }
    if (dlg.open) dlg.close();
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (state && state.items.length > 0) {
      const nextIdx = Math.max(0, Math.min(state.index, state.items.length - 1));
      setActiveIndex(nextIdx);
      setMode("fit");
      setScale(1);
      setPan({ x: 0, y: 0 });
      setNaturalSize(null);
      setLoadError(false);
      setCopied(false);
      dlg.removeAttribute("data-closing");
      if (!dlg.open && typeof dlg.showModal === "function") {
        dlg.showModal();
      }
    } else if (dlg.open) {
      void closeDialog();
    }
  }, [state, closeDialog]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const updateSize = () => {
      setStageSize({ w: stage.clientWidth, h: stage.clientHeight });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [Boolean(state)]);

  useEffect(() => {
    setMode("fit");
    setScale(1);
    setPan({ x: 0, y: 0 });
    setNaturalSize(null);
    setLoadError(false);
    setCopied(false);
    dragRef.current = null;
    setDragging(false);
  }, [safeIndex, current?.src]);

  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
    }
  }, [safeIndex, current?.src, Boolean(state)]);

  const fitScale = naturalSize ? computeFitScale(naturalSize.w, naturalSize.h, stageSize.w, stageSize.h, 32) : 1;
  const effectiveScale = mode === "fit" ? fitScale : scale;
  const scaledWidth = naturalSize ? naturalSize.w * effectiveScale : 0;
  const scaledHeight = naturalSize ? naturalSize.h * effectiveScale : 0;
  const canPan = mode === "custom" && Boolean(naturalSize) && (scaledWidth > stageSize.w || scaledHeight > stageSize.h);

  useEffect(() => {
    if (mode !== "custom" || !naturalSize) return;
    setPan((prev) => {
      const clamped = clampLightboxPan(
        prev.x,
        prev.y,
        naturalSize.w * scale,
        naturalSize.h * scale,
        stageSize.w,
        stageSize.h
      );
      if (clamped.x === prev.x && clamped.y === prev.y) return prev;
      return clamped;
    });
  }, [mode, scale, naturalSize, stageSize]);

  const applyScale = useCallback((nextScaleValue: number, anchor?: { x: number; y: number }) => {
    const clampedScale = clampLightboxScale(nextScaleValue);
    if (!naturalSize) {
      setMode("custom");
      setScale(clampedScale);
      setPan({ x: 0, y: 0 });
      return;
    }
    const prevScale = mode === "fit" ? fitScale : scale;
    const ratio = prevScale > 0 ? clampedScale / prevScale : 1;
    const rawX = anchor ? anchor.x - (anchor.x - pan.x) * ratio : pan.x * ratio;
    const rawY = anchor ? anchor.y - (anchor.y - pan.y) * ratio : pan.y * ratio;
    const clampedPan = clampLightboxPan(
      rawX,
      rawY,
      naturalSize.w * clampedScale,
      naturalSize.h * clampedScale,
      stageSize.w,
      stageSize.h
    );
    setMode("custom");
    setScale(clampedScale);
    setPan(clampedPan);
  }, [naturalSize, mode, fitScale, scale, pan.x, pan.y, stageSize.w, stageSize.h]);

  const resetToFit = useCallback(() => {
    setMode("fit");
    setScale(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const toggleActualSize = useCallback(() => {
    if (mode === "fit") {
      setMode("custom");
      setScale(1);
      setPan({ x: 0, y: 0 });
    } else {
      resetToFit();
    }
  }, [mode, resetToFit]);

  const toggleDoubleClickZoom = useCallback(() => {
    if (mode === "fit") {
      const targetScale = fitScale < 0.98 ? 1 : 2;
      setMode("custom");
      setScale(targetScale);
      setPan({ x: 0, y: 0 });
    } else {
      resetToFit();
    }
  }, [mode, fitScale, resetToFit]);

  const handleWheel = (e: WheelEvent) => {
    if (!current || loadError) return;
    e.preventDefault();
    const stage = stageRef.current;
    const rect = stage?.getBoundingClientRect();
    const anchor = rect
      ? { x: e.clientX - (rect.left + rect.width / 2), y: e.clientY - (rect.top + rect.height / 2) }
      : undefined;
    const delta = Math.max(-120, Math.min(120, e.deltaY));
    const factor = Math.exp(-delta * 0.0025);
    applyScale(effectiveScale * factor, anchor);
  };

  const handleStagePointerDown = (e: PointerEvent) => {
    if (!canPan || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button")) return;
    const stage = stageRef.current;
    if (!stage) return;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y
    };
    setDragging(true);
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture support
    }
  };

  const handleStagePointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !naturalSize) return;
    const nextX = drag.originX + (e.clientX - drag.startX);
    const nextY = drag.originY + (e.clientY - drag.startY);
    setPan(
      clampLightboxPan(
        nextX,
        nextY,
        naturalSize.w * scale,
        naturalSize.h * scale,
        stageSize.w,
        stageSize.h
      )
    );
  };

  const handleStagePointerEnd = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const stage = stageRef.current;
    if (stage?.hasPointerCapture?.(e.pointerId)) {
      try {
        stage.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
    }
  };

  const handleCopyImage = async () => {
    if (!current || loadError) return;
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("Clipboard image API unavailable");
      }
      const imgSrc = current.src;
      // Pass a Promise<Blob> directly to ClipboardItem synchronously within the click gesture
      // so Safari preserves user activation during fetch + PNG transcoding.
      const pngBlobPromise = (async () => {
        let sourceBlob: Blob | null = null;
        if (imgSrc.startsWith("data:")) {
          sourceBlob = dataUrlToBlob(imgSrc);
        } else {
          const res = await fetch(imgSrc, { credentials: "same-origin" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          sourceBlob = await res.blob();
        }
        if (!sourceBlob) throw new Error("Empty image blob");
        return blobToPngBlob(sourceBlob);
      })();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlobPromise })]);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
      onNotify?.(uiText("已复制图片"), "info");
    } catch {
      onNotify?.(uiText("当前浏览器不支持复制图片，请使用下载"), "warning");
    }
  };

  const handleDownloadImage = () => {
    if (!current || loadError) return;
    const filename = resolveDownloadFilename(current, safeIndex);
    const link = document.createElement("a");
    let objectUrl: string | undefined;
    if (current.src.startsWith("data:")) {
      const blob = dataUrlToBlob(current.src);
      if (!blob) {
        onNotify?.(uiText("当前图片暂时无法下载"), "warning");
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
    } else {
      link.href = current.src;
    }
    link.download = filename;
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
    if (objectUrl) {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl!), 1000);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!current || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowLeft" && items.length > 1) {
      e.preventDefault();
      setActiveIndex((idx) => Math.max(0, idx - 1));
    } else if (e.key === "ArrowRight" && items.length > 1) {
      e.preventDefault();
      setActiveIndex((idx) => Math.min(items.length - 1, idx + 1));
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      applyScale(nextZoomStep(effectiveScale, "in"));
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      applyScale(nextZoomStep(effectiveScale, "out"));
    } else if (e.key === "0") {
      e.preventDefault();
      resetToFit();
    } else if (e.key === "1") {
      e.preventDefault();
      setMode("custom");
      setScale(1);
      setPan({ x: 0, y: 0 });
    }
  };

  const titleText = current?.title || current?.filename || current?.alt || uiText("图片预览");
  const zoomPercent = `${Math.round(effectiveScale * 100)}%`;
  const hintParts = [uiText("滚轮缩放"), uiText("双击缩放")];
  if (items.length > 1) hintParts.push(uiText("← / → 切换图片"));
  hintParts.push(uiText("Esc 关闭"));

  return (
    <dialog
      ref={dialogRef}
      class="image-lightbox"
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onKeyDown={handleKeyDown}
      onCancel={(e) => {
        if (!supportsTopLayerExit()) {
          e.preventDefault();
          void closeDialog();
        }
      }}
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        e.currentTarget.removeAttribute("data-closing");
        pressedOutsideRef.current = false;
        dragRef.current = null;
        setDragging(false);
        onClose();
      }}
      onPointerDown={(e) => {
        if ("closedBy" in HTMLDialogElement.prototype) return;
        const dlg = dialogRef.current;
        pressedOutsideRef.current = Boolean(dlg && !dragRef.current && isOutsideDialog(e, dlg));
      }}
      onPointerUp={(e) => {
        if ("closedBy" in HTMLDialogElement.prototype) return;
        const dlg = dialogRef.current;
        const wasOutside = pressedOutsideRef.current;
        pressedOutsideRef.current = false;
        if (dlg && wasOutside && !dragRef.current && isOutsideDialog(e, dlg)) {
          void closeDialog();
        }
      }}
    >
      {current ? (
        <div class="ilb-shell">
          <header class="ilb-header">
            <div class="ilb-title-group">
              <h1 id={titleId} class="ilb-title" title={titleText}>{titleText}</h1>
              {items.length > 1 ? (
                <span class="ilb-badge">{safeIndex + 1} / {items.length}</span>
              ) : null}
              {naturalSize ? (
                <span class="ilb-dims">{naturalSize.w} × {naturalSize.h}</span>
              ) : null}
            </div>

            <div class="ilb-actions">
              <div class="ilb-zoom-group" role="group" aria-label={uiText("缩放控制")}>
                <button
                  type="button"
                  class="ilb-icon-btn"
                  disabled={loadError || effectiveScale <= 0.25}
                  onClick={() => {
                    const next = nextZoomStep(effectiveScale, "out");
                    applyScale(next);
                    if (next <= 0.25) zoomReadoutRef.current?.focus({ preventScroll: true });
                  }}
                  aria-label={uiText("缩小图片")}
                  data-tooltip={uiText("缩小 (-)")}
                >
                  <MinusIcon size={13} />
                </button>
                <button
                  ref={zoomReadoutRef}
                  type="button"
                  class="ilb-zoom-readout"
                  disabled={loadError}
                  onClick={toggleActualSize}
                  data-tooltip={mode === "fit" ? uiText("点击查看原始尺寸 (1:1)") : uiText("恢复适应窗口")}
                >
                  {zoomPercent}
                </button>
                <button
                  type="button"
                  class="ilb-icon-btn"
                  disabled={loadError || effectiveScale >= 5}
                  onClick={() => {
                    const next = nextZoomStep(effectiveScale, "in");
                    applyScale(next);
                    if (next >= 5) zoomReadoutRef.current?.focus({ preventScroll: true });
                  }}
                  aria-label={uiText("放大图片")}
                  data-tooltip={uiText("放大 (+)")}
                >
                  <PlusIcon size={13} />
                </button>
                <button
                  type="button"
                  class="ilb-text-btn ilb-fit-btn"
                  disabled={loadError || mode === "fit"}
                  onClick={() => {
                    resetToFit();
                    zoomReadoutRef.current?.focus({ preventScroll: true });
                  }}
                  data-tooltip={uiText("适应窗口 (0)")}
                >
                  {uiText("适应")}
                </button>
              </div>

              {current.onOpenInWorkbench ? (
                <button
                  type="button"
                  class="ilb-text-btn"
                  onClick={() => {
                    const action = current.onOpenInWorkbench;
                    void closeDialog().then(() => action?.());
                  }}
                >
                  <FileCodeIcon size={13} />
                  <span>{uiText("在工作台打开")}</span>
                </button>
              ) : null}

              <button
                type="button"
                class="ilb-text-btn"
                disabled={loadError}
                onClick={() => void handleCopyImage()}
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span>{copied ? uiText("已复制") : uiText("复制")}</span>
              </button>

              <button
                type="button"
                class="ilb-text-btn"
                disabled={loadError}
                onClick={handleDownloadImage}
              >
                <DownloadIcon size={13} />
                <span>{uiText("下载")}</span>
              </button>

              <form method="dialog" class="ilb-close-form">
                <button
                  type="submit"
                  class="ilb-close-btn"
                  autofocus
                  aria-label={uiText("关闭图片预览")}
                >
                  <CloseIcon size={15} />
                </button>
              </form>
            </div>
          </header>

          <div
            ref={stageRef}
            class={`ilb-stage${canPan ? " is-pannable" : ""}${dragging ? " is-dragging" : ""}`}
            onWheel={handleWheel}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerEnd}
            onPointerCancel={handleStagePointerEnd}
          >
            {loadError ? (
              <div class="ilb-error">{uiText("无法加载此图片，文件可能已移动、删除或格式不受支持。")}</div>
            ) : (
              <img
                ref={imgRef}
                key={`${safeIndex}:${current.src}`}
                src={current.src}
                alt={current.alt}
                draggable={false}
                class={`ilb-image${mode === "fit" ? " is-fit" : " is-custom"}`}
                style={
                  mode === "custom" && naturalSize
                    ? {
                        width: `${Math.round(naturalSize.w * scale)}px`,
                        height: `${Math.round(naturalSize.h * scale)}px`,
                        transform: `translate3d(${Math.round(pan.x)}px, ${Math.round(pan.y)}px, 0)`
                      }
                    : undefined
                }
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                  }
                }}
                onError={() => setLoadError(true)}
                onDblClick={toggleDoubleClickZoom}
              />
            )}

            {items.length > 1 ? (
              <>
                <button
                  type="button"
                  class="ilb-nav-btn is-prev"
                  disabled={safeIndex <= 0}
                  onClick={() => setActiveIndex((idx) => Math.max(0, idx - 1))}
                  aria-label={uiText("上一张图片")}
                >
                  <ChevronLeftIcon size={18} />
                </button>
                <button
                  type="button"
                  class="ilb-nav-btn is-next"
                  disabled={safeIndex >= items.length - 1}
                  onClick={() => setActiveIndex((idx) => Math.min(items.length - 1, idx + 1))}
                  aria-label={uiText("下一张图片")}
                >
                  <ChevronRightIcon size={18} />
                </button>
              </>
            ) : null}
          </div>

          <footer class="ilb-footer">
            <span class="ilb-path">{current.workspacePath || current.filename || current.alt}</span>
            <span class="ilb-hints">{hintParts.join(" · ")}</span>
          </footer>
        </div>
      ) : null}
    </dialog>
  );
}
