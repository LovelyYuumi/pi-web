import { useEffect, useRef } from "preact/hooks";
import { prefersReducedMotion, subscribeReducedMotion } from "../../lib/appearance";
import { uiText } from "../../lib/i18n";

interface PrismBackdropProps {
  showMatrix: boolean;
  showSnow: boolean;
  onToggleSnow?: () => void;
}

const MATRIX_TOKENS = [
  "0x1A", "const", "async", "await", "fn()", "=>", "::", "π", "λ", "|>", "{}", "[]",
  "rpc", "diff", "git", "01", "AF", "7E", "3C", "9B", "4D", "sync", "type", "map",
  "ref", "io", "ui", "v2", "ok", "tx", "rx", "0xFF", "0x08", "42", "8F", "E3"
];

interface MatrixCell {
  x: number;
  y: number;
  text: string;
  phase: number;
}

interface SnowFlake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
}

const FRAME_INTERVAL_MS = 28; // ~35fps cap for buttery visuals with minimal laptop CPU/GPU load
const SPOTLIGHT_RADIUS = 270;

export function PrismBackdrop({ showMatrix, showSnow, onToggleSnow }: PrismBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || (!showMatrix && !showSnow)) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    let reduced = prefersReducedMotion();
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let cells: MatrixCell[] = [];
    let flakes: SnowFlake[] = [];

    const pointer = {
      tx: width * 0.52,
      ty: height * 0.42,
      x: width * 0.52,
      y: height * 0.42,
      active: false
    };

    const rebuildScene = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      cells = [];
      if (showMatrix) {
        const colStep = 46;
        const rowStep = 24;
        const cols = Math.ceil(width / colStep) + 1;
        const rows = Math.ceil(height / rowStep) + 1;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            // Keep sparse density so dark canvas stays breathable and ultra-fast to draw.
            if ((r * 17 + c * 31) % 3 === 0) continue;
            cells.push({
              x: c * colStep + ((r % 2) * 14),
              y: r * rowStep + 14,
              text: MATRIX_TOKENS[(r * 13 + c * 7) % MATRIX_TOKENS.length]!,
              phase: ((r * 3 + c * 5) % 100) / 100
            });
          }
        }
      }

      flakes = [];
      if (showSnow) {
        const count = Math.min(64, Math.max(28, Math.round((width * height) / 28000)));
        for (let i = 0; i < count; i++) {
          flakes.push({
            x: Math.random() * width,
            y: Math.random() * height,
            r: 1.1 + Math.random() * 2.1,
            vy: 0.32 + Math.random() * 0.72,
            vx: -0.15 + Math.random() * 0.3,
            phase: Math.random() * Math.PI * 2,
            alpha: 0.28 + Math.random() * 0.5
          });
        }
      }
    };

    rebuildScene();

    const onResize = () => {
      rebuildScene();
      if (reduced) renderFrame(0);
    };
    const onPointerMove = (e: PointerEvent) => {
      pointer.tx = e.clientX;
      pointer.ty = e.clientY;
      pointer.active = true;
    };
    const onPointerLeave = () => {
      pointer.active = false;
    };

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });

    let rafId = 0;
    let lastFrame = 0;
    let lastGlyphFlip = 0;

    const renderFrame = (ts: number) => {
      ctx.clearRect(0, 0, width, height);

      // Smooth cursor spotlight inertia
      const targetX = pointer.active ? pointer.tx : width * 0.52 + Math.sin(ts * 0.00035) * 90;
      const targetY = pointer.active ? pointer.ty : height * 0.36 + Math.cos(ts * 0.00028) * 50;
      pointer.x += (targetX - pointer.x) * 0.14;
      pointer.y += (targetY - pointer.y) * 0.14;

      if (showMatrix) {
        // Soft ambient cursor prism aura
        const aura = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, SPOTLIGHT_RADIUS * 1.15);
        aura.addColorStop(0, "rgba(139, 92, 246, 0.13)");
        aura.addColorStop(0.45, "rgba(56, 189, 248, 0.055)");
        aura.addColorStop(1, "rgba(7, 8, 13, 0)");
        ctx.fillStyle = aura;
        ctx.fillRect(0, 0, width, height);

        if (!reduced && ts - lastGlyphFlip > 900 && cells.length > 0) {
          lastGlyphFlip = ts;
          for (let i = 0; i < 6; i++) {
            const idx = Math.floor(Math.random() * cells.length);
            cells[idx]!.text = MATRIX_TOKENS[Math.floor(Math.random() * MATRIX_TOKENS.length)]!;
          }
        }

        ctx.font = '11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = "middle";
        const rSq = SPOTLIGHT_RADIUS * SPOTLIGHT_RADIUS;

        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i]!;
          const dx = cell.x - pointer.x;
          const dy = cell.y - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < rSq) {
            const k = 1 - Math.sqrt(distSq) / SPOTLIGHT_RADIUS;
            const boost = k * k;
            const red = Math.round(145 + boost * 88);
            const green = Math.round(135 + boost * 76);
            const blue = 252;
            const alpha = 0.065 + boost * 0.42;
            ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, ${alpha.toFixed(3)})`;
          } else {
            const pulse = reduced ? 0.05 : 0.036 + 0.024 * Math.sin(ts * 0.001 + cell.phase * 6.28);
            ctx.fillStyle = `rgba(148, 163, 212, ${pulse.toFixed(3)})`;
          }
          ctx.fillText(cell.text, cell.x, cell.y);
        }
      }

      if (showSnow) {
        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i]!;
          if (!reduced) {
            f.y += f.vy;
            f.x += f.vx + Math.sin(ts * 0.0012 + f.phase) * 0.25;
            if (f.y > height + 8) {
              f.y = -6;
              f.x = Math.random() * width;
            }
            if (f.x < -8) f.x = width + 6;
            else if (f.x > width + 8) f.x = -6;
          }
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(236, 242, 255, ${f.alpha.toFixed(2)})`;
          ctx.fill();
        }
      }
    };

    const tick = (ts: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      if (ts - lastFrame >= FRAME_INTERVAL_MS) {
        lastFrame = ts;
        renderFrame(ts);
      }
      if (!reduced) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const startLoop = () => {
      if (reduced) {
        renderFrame(0);
        return;
      }
      if (!rafId && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        startLoop();
      }
    };

    const unsubscribeMotion = subscribeReducedMotion((nextReduced) => {
      reduced = nextReduced;
      if (reduced) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        renderFrame(0);
      } else {
        startLoop();
      }
    });

    document.addEventListener("visibilitychange", onVisibility);
    startLoop();

    return () => {
      unsubscribeMotion();
      if (rafId) window.cancelAnimationFrame(rafId);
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
      {showSnow && onToggleSnow ? (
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
