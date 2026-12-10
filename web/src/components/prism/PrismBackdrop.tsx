import { useEffect, useRef } from "preact/hooks";
import { prefersReducedMotion, subscribeReducedMotion } from "../../lib/appearance";
import { uiText } from "../../lib/i18n";

interface PrismBackdropProps {
  showMatrix: boolean;
  showSnow: boolean;
  showSnowToggle?: boolean;
  onToggleSnow?: () => void;
}

const MATRIX_TOKENS = [
  "0x1A", "const", "async", "await", "fn()", "=>", "::", "π", "λ", "|>", "{}", "[]",
  "rpc", "diff", "git", "01", "AF", "7E", "3C", "9B", "4D", "sync", "type", "map",
  "ref", "io", "ui", "v2", "ok", "tx", "rx", "0xFF", "0x08", "42", "8F", "E3"
];

const COL_STEP = 46;
const ROW_STEP = 24;
const MATRIX_FONT = '11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const FRAME_INTERVAL_MS = 32; // ~31fps cap during active motion; sleeps completely when idle without snow
const SPOTLIGHT_RADIUS = 260;

// Pre-computed spotlight color buckets to eliminate per-cell string allocations every frame.
const SPOTLIGHT_PALETTE: string[] = Array.from({ length: 16 }, (_, idx) => {
  const k = (idx + 1) / 16;
  const boost = k * k;
  const red = Math.round(145 + boost * 88);
  const green = Math.round(135 + boost * 76);
  const alpha = 0.07 + boost * 0.42;
  return `rgba(${red}, ${green}, 252, ${alpha.toFixed(3)})`;
});

const SNOW_PALETTE: string[] = Array.from({ length: 8 }, (_, idx) => {
  const alpha = 0.28 + (idx / 7) * 0.5;
  return `rgba(236, 242, 255, ${alpha.toFixed(2)})`;
});

interface MatrixCell {
  x: number;
  y: number;
  text: string;
}

interface SnowFlake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  colorIdx: number;
}

export function PrismBackdrop({ showMatrix, showSnow, showSnowToggle = true, onToggleSnow }: PrismBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || (!showMatrix && !showSnow)) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    // Offscreen static matrix layer: drawn once on resize and blitted in O(1) per frame,
    // replacing ~1,200 fillText calls/frame with a single drawImage + ~45 spotlight cells.
    const baseCanvas = document.createElement("canvas");
    const baseCtx = baseCanvas.getContext("2d", { alpha: true });

    let reduced = prefersReducedMotion();
    let width = window.innerWidth;
    let height = window.innerHeight;
    let cols = 0;
    let rows = 0;
    // Dense spatial grid indexed by [r * cols + c] for O(1) spotlight window queries.
    let grid: Array<MatrixCell | null> = [];
    let populatedIndices: number[] = [];
    let flakes: SnowFlake[] = [];

    const pointer = {
      tx: width * 0.52,
      ty: height * 0.42,
      x: width * 0.52,
      y: height * 0.42,
      active: false,
      lastMovedAt: 0
    };

    const drawStaticCell = (cell: MatrixCell) => {
      if (!baseCtx) return;
      baseCtx.fillStyle = "rgba(148, 163, 212, 0.048)";
      baseCtx.fillText(cell.text, cell.x, cell.y);
    };

    const rebuildScene = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      // Ambient soft backdrop renders at 1x CSS pixels (2.25x less GPU upload vs dpr 1.5, visually identical behind glass).
      canvas.width = width;
      canvas.height = height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      grid = [];
      populatedIndices = [];
      if (showMatrix) {
        cols = Math.ceil(width / COL_STEP) + 1;
        rows = Math.ceil(height / ROW_STEP) + 1;
        grid = new Array<MatrixCell | null>(rows * cols).fill(null);

        baseCanvas.width = width;
        baseCanvas.height = height;
        if (baseCtx) {
          baseCtx.clearRect(0, 0, width, height);
          baseCtx.font = MATRIX_FONT;
          baseCtx.textBaseline = "middle";
        }

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            if ((r * 17 + c * 31) % 3 === 0) continue;
            const cell: MatrixCell = {
              x: c * COL_STEP + ((r % 2) * 14),
              y: r * ROW_STEP + 14,
              text: MATRIX_TOKENS[(r * 13 + c * 7) % MATRIX_TOKENS.length]!
            };
            const flatIdx = r * cols + c;
            grid[flatIdx] = cell;
            populatedIndices.push(flatIdx);
            drawStaticCell(cell);
          }
        }
      }

      flakes = [];
      if (showSnow) {
        const count = Math.min(56, Math.max(24, Math.round((width * height) / 32000)));
        for (let i = 0; i < count; i++) {
          flakes.push({
            x: Math.random() * width,
            y: Math.random() * height,
            r: 1.1 + Math.random() * 2.0,
            vy: 0.34 + Math.random() * 0.72,
            vx: -0.14 + Math.random() * 0.28,
            phase: Math.random() * Math.PI * 2,
            colorIdx: Math.floor(Math.random() * SNOW_PALETTE.length)
          });
        }
      }
    };

    rebuildScene();

    let rafId = 0;
    let lastFrame = 0;
    let glyphTimer = 0;

    const renderFrame = (ts: number): boolean => {
      ctx.clearRect(0, 0, width, height);

      const targetX = pointer.active ? pointer.tx : width * 0.52;
      const targetY = pointer.active ? pointer.ty : height * 0.36;
      const dxPtr = targetX - pointer.x;
      const dyPtr = targetY - pointer.y;
      const ptrMoving = Math.abs(dxPtr) > 0.45 || Math.abs(dyPtr) > 0.45;
      if (ptrMoving) {
        pointer.x += dxPtr * 0.16;
        pointer.y += dyPtr * 0.16;
      } else {
        pointer.x = targetX;
        pointer.y = targetY;
      }

      if (showMatrix) {
        // 1. Single GPU blit of the full static matrix layer.
        ctx.drawImage(baseCanvas, 0, 0);

        // 2. Bounded radial aura (only covers 2R x 2R instead of full viewport).
        const auraR = SPOTLIGHT_RADIUS * 1.12;
        const auraLeft = Math.max(0, Math.floor(pointer.x - auraR));
        const auraTop = Math.max(0, Math.floor(pointer.y - auraR));
        const auraW = Math.min(width - auraLeft, Math.ceil(auraR * 2) + 2);
        const auraH = Math.min(height - auraTop, Math.ceil(auraR * 2) + 2);
        if (auraW > 0 && auraH > 0) {
          const aura = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, auraR);
          aura.addColorStop(0, "rgba(139, 92, 246, 0.13)");
          aura.addColorStop(0.45, "rgba(56, 189, 248, 0.055)");
          aura.addColorStop(1, "rgba(7, 8, 13, 0)");
          ctx.fillStyle = aura;
          ctx.fillRect(auraLeft, auraTop, auraW, auraH);
        }

        // 3. Spatial-window spotlight pass: only touch cells inside [pointer - R, pointer + R].
        ctx.font = MATRIX_FONT;
        ctx.textBaseline = "middle";
        const rSq = SPOTLIGHT_RADIUS * SPOTLIGHT_RADIUS;
        const cMin = Math.max(0, Math.floor((pointer.x - SPOTLIGHT_RADIUS - 14) / COL_STEP));
        const cMax = Math.min(cols - 1, Math.ceil((pointer.x + SPOTLIGHT_RADIUS) / COL_STEP));
        const rMin = Math.max(0, Math.floor((pointer.y - SPOTLIGHT_RADIUS - 14) / ROW_STEP));
        const rMax = Math.min(rows - 1, Math.ceil((pointer.y + SPOTLIGHT_RADIUS) / ROW_STEP));

        for (let r = rMin; r <= rMax; r++) {
          const rowOffset = r * cols;
          for (let c = cMin; c <= cMax; c++) {
            const cell = grid[rowOffset + c];
            if (!cell) continue;
            const dx = cell.x - pointer.x;
            const dy = cell.y - pointer.y;
            const distSq = dx * dx + dy * dy;
            if (distSq >= rSq) continue;
            const k = 1 - Math.sqrt(distSq) / SPOTLIGHT_RADIUS;
            const bucket = Math.min(15, Math.max(0, Math.floor(k * 16)));
            ctx.fillStyle = SPOTLIGHT_PALETTE[bucket]!;
            ctx.fillText(cell.text, cell.x, cell.y);
          }
        }
      }

      if (showSnow) {
        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i]!;
          if (!reduced) {
            f.y += f.vy;
            f.x += f.vx + Math.sin(ts * 0.0012 + f.phase) * 0.24;
            if (f.y > height + 8) {
              f.y = -6;
              f.x = Math.random() * width;
            }
            if (f.x < -8) f.x = width + 6;
            else if (f.x > width + 8) f.x = -6;
          }
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = SNOW_PALETTE[f.colorIdx]!;
          ctx.fill();
        }
      }

      // Keep rAF running only while snow is falling or spotlight inertia is still converging.
      return !reduced && (showSnow || ptrMoving);
    };

    const tick = (ts: number) => {
      rafId = 0;
      if (document.hidden) return;
      if (ts - lastFrame >= FRAME_INTERVAL_MS) {
        lastFrame = ts;
        const keepGoing = renderFrame(ts);
        if (keepGoing) {
          rafId = window.requestAnimationFrame(tick);
        }
      } else if (!reduced) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const wakeLoop = () => {
      if (document.hidden) return;
      if (reduced) {
        renderFrame(performance.now());
        return;
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    // Periodically flip 4 random glyphs directly on the cached offscreen baseCanvas when visible.
    const scheduleGlyphFlip = () => {
      if (!showMatrix || reduced) return;
      glyphTimer = window.setInterval(() => {
        if (document.hidden || reduced || !baseCtx || populatedIndices.length === 0) return;
        baseCtx.font = MATRIX_FONT;
        baseCtx.textBaseline = "middle";
        for (let i = 0; i < 4; i++) {
          const flatIdx = populatedIndices[Math.floor(Math.random() * populatedIndices.length)]!;
          const cell = grid[flatIdx];
          if (!cell) continue;
          cell.text = MATRIX_TOKENS[Math.floor(Math.random() * MATRIX_TOKENS.length)]!;
          baseCtx.clearRect(cell.x - 2, cell.y - 9, COL_STEP - 2, 18);
          drawStaticCell(cell);
        }
        if (!rafId) renderFrame(performance.now());
      }, 1500);
    };

    const onResize = () => {
      rebuildScene();
      if (!pointer.active) {
        pointer.x = width * 0.52;
        pointer.y = height * 0.36;
      }
      const keepGoing = renderFrame(performance.now());
      if (keepGoing) wakeLoop();
    };
    const onPointerMove = (e: PointerEvent) => {
      pointer.tx = e.clientX;
      pointer.ty = e.clientY;
      pointer.active = true;
      pointer.lastMovedAt = performance.now();
      wakeLoop();
    };
    const onPointerLeave = () => {
      pointer.active = false;
      wakeLoop();
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        wakeLoop();
      }
    };

    const unsubscribeMotion = subscribeReducedMotion((nextReduced) => {
      reduced = nextReduced;
      if (glyphTimer) {
        window.clearInterval(glyphTimer);
        glyphTimer = 0;
      }
      if (reduced) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        renderFrame(0);
      } else {
        scheduleGlyphFlip();
        wakeLoop();
      }
    });

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    scheduleGlyphFlip();
    renderFrame(performance.now());
    if (!reduced && showSnow) wakeLoop();

    return () => {
      unsubscribeMotion();
      if (rafId) window.cancelAnimationFrame(rafId);
      if (glyphTimer) window.clearInterval(glyphTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [showMatrix, showSnow]);

  return (
    <>
      {showMatrix || showSnow ? (
        <canvas ref={canvasRef} class="prism-backdrop-canvas" aria-hidden="true" />
      ) : null}
      {showSnow && showSnowToggle && onToggleSnow ? (
        <button
          type="button"
          class="prism-snow-chip"
          onClick={onToggleSnow}
          data-tooltip={uiText("关闭黑曜棱镜飘雪粒子彩蛋")}
        >
          <span aria-hidden="true">❄</span>
          <span>{uiText("隐藏飘雪")}</span>
        </button>
      ) : null}
    </>
  );
}
