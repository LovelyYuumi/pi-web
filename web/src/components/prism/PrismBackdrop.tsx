import { useEffect, useRef } from "preact/hooks";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
  type SpecialVisualMode
} from "../../lib/appearance";
import { isUiBackgrounded, subscribeUiVisibility } from "../../lib/desktop-bridge";
import { uiText } from "../../lib/i18n";

interface PrismBackdropProps {
  visualMode?: SpecialVisualMode;
  showMatrix: boolean;
  showSnow: boolean;
}

const MATRIX_TOKENS = [
  "0x1A", "const", "async", "await", "fn()", "=>", "::", "π", "λ", "|>", "{}", "[]",
  "rpc", "diff", "git", "01", "AF", "7E", "3C", "9B", "4D", "sync", "type", "map",
  "ref", "io", "ui", "v2", "ok", "tx", "rx", "0xFF", "0x08", "42", "8F", "E3"
];

const COL_STEP = 46;
const ROW_STEP = 24;
const MATRIX_FONT = '11px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const FRAME_INTERVAL_MS = 32; // ~31fps cap during active motion; sleeps when idle
const SPOTLIGHT_RADIUS = 260;

// Pre-computed spotlight color buckets to eliminate per-cell string allocations every frame.
const PRISM_SPOTLIGHT_PALETTE: string[] = Array.from({ length: 16 }, (_, idx) => {
  const k = (idx + 1) / 16;
  const boost = k * k;
  const red = Math.round(145 + boost * 88);
  const green = Math.round(135 + boost * 76);
  const alpha = 0.07 + boost * 0.42;
  return `rgba(${red}, ${green}, 252, ${alpha.toFixed(3)})`;
});

const FORGE_SPOTLIGHT_PALETTE: string[] = Array.from({ length: 16 }, (_, idx) => {
  const k = (idx + 1) / 16;
  const boost = k * k;
  const green = Math.round(150 + boost * 78);
  const blue = Math.round(45 + boost * 80);
  const alpha = 0.08 + boost * 0.46;
  return `rgba(252, ${green}, ${blue}, ${alpha.toFixed(3)})`;
});

const SNOW_PALETTE: string[] = Array.from({ length: 8 }, (_, idx) => {
  const alpha = 0.28 + (idx / 7) * 0.5;
  return `rgba(236, 242, 255, ${alpha.toFixed(2)})`;
});

const EMBER_PALETTE: string[] = [
  "rgba(253, 224, 71, 0.85)",
  "rgba(245, 185, 66, 0.78)",
  "rgba(251, 146, 60, 0.72)",
  "rgba(234, 88, 12, 0.65)",
  "rgba(254, 243, 199, 0.9)"
];

const ICE_MOTE_PALETTE: string[] = [
  "rgba(167, 243, 208, 0.72)",
  "rgba(103, 232, 249, 0.78)",
  "rgba(207, 250, 254, 0.82)",
  "rgba(52, 211, 153, 0.62)"
];

const SAKURA_PETAL_PALETTE: string[] = [
  "rgba(244, 114, 182, 0.52)",
  "rgba(249, 168, 212, 0.62)",
  "rgba(251, 207, 232, 0.74)",
  "rgba(236, 72, 153, 0.42)",
  "rgba(216, 180, 254, 0.44)"
];

interface MatrixCell {
  x: number;
  y: number;
  text: string;
}

interface AmbientParticle {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  rot: number;
  vrot: number;
  colorIdx: number;
}

const PARTICLE_CHIP_ICON: Record<SpecialVisualMode, string> = {
  prism: "❄",
  forge: "✦",
  aurora: "✧",
  sakura: "✿"
};

export function PrismBackdrop({
  visualMode = "prism",
  showMatrix,
  showSnow
}: PrismBackdropProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || (!showMatrix && !showSnow)) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const baseCanvas = document.createElement("canvas");
    const baseCtx = baseCanvas.getContext("2d", { alpha: true });

    let reduced = prefersReducedMotion();
    let width = window.innerWidth;
    let height = window.innerHeight;
    let cols = 0;
    let rows = 0;
    let grid: Array<MatrixCell | null> = [];
    let populatedIndices: number[] = [];
    let particles: AmbientParticle[] = [];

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
      if (visualMode === "forge") {
        baseCtx.fillStyle = "rgba(245, 185, 66, 0.065)";
        baseCtx.fillRect(cell.x - 1, cell.y - 1, 2, 2);
      } else {
        baseCtx.fillStyle = "rgba(148, 163, 212, 0.048)";
        baseCtx.fillText(cell.text, cell.x, cell.y);
      }
    };

    const drawAuroraBands = (targetCtx: CanvasRenderingContext2D, t: number) => {
      const bands = [
        { yBase: height * 0.22, amp: 44, freq: 0.0028, speed: 1.0, width: 170, c0: "rgba(16, 185, 129, 0.15)", c1: "rgba(56, 189, 248, 0.08)" },
        { yBase: height * 0.36, amp: 54, freq: 0.0021, speed: -0.75, width: 200, c0: "rgba(45, 212, 191, 0.12)", c1: "rgba(16, 185, 129, 0.05)" },
        { yBase: height * 0.14, amp: 32, freq: 0.0034, speed: 1.35, width: 130, c0: "rgba(56, 189, 248, 0.13)", c1: "rgba(167, 243, 208, 0.04)" }
      ];
      for (const b of bands) {
        targetCtx.save();
        targetCtx.beginPath();
        const step = Math.max(40, Math.round(width / 18));
        targetCtx.moveTo(0, b.yBase - b.width * 0.5);
        for (let x = 0; x <= width + step; x += step) {
          const wave = Math.sin(x * b.freq + t * b.speed) * b.amp + Math.cos(x * b.freq * 0.6 - t * b.speed * 0.8) * (b.amp * 0.45);
          targetCtx.lineTo(x, b.yBase + wave);
        }
        targetCtx.lineTo(width, b.yBase + b.width);
        targetCtx.lineTo(0, b.yBase + b.width);
        targetCtx.closePath();
        const grad = targetCtx.createLinearGradient(0, b.yBase - b.amp - 20, 0, b.yBase + b.width);
        grad.addColorStop(0, "rgba(5, 11, 14, 0)");
        grad.addColorStop(0.38, b.c0);
        grad.addColorStop(0.72, b.c1);
        grad.addColorStop(1, "rgba(5, 11, 14, 0)");
        targetCtx.fillStyle = grad;
        targetCtx.fill();
        targetCtx.restore();
      }
    };

    const drawSakuraStaticPools = (targetCtx: CanvasRenderingContext2D, t: number) => {
      const spots = [
        { x: width * 0.22 + Math.sin(t) * 42, y: height * 0.18 + Math.cos(t * 0.8) * 24, r: 280, c: "rgba(244, 114, 182, 0.11)" },
        { x: width * 0.78 + Math.cos(t * 0.7) * 48, y: height * 0.26 + Math.sin(t * 0.9) * 28, r: 300, c: "rgba(192, 132, 252, 0.09)" }
      ];
      for (const s of spots) {
        const g = targetCtx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
        g.addColorStop(0, s.c);
        g.addColorStop(0.55, "rgba(255, 240, 248, 0.05)");
        g.addColorStop(1, "rgba(250, 245, 248, 0)");
        targetCtx.fillStyle = g;
        targetCtx.fillRect(Math.max(0, s.x - s.r), Math.max(0, s.y - s.r), s.r * 2, s.r * 2);
      }
    };

    const rebuildScene = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      // Ambient soft backdrop renders at 1x CSS pixels (2.25x less GPU upload vs dpr 1.5).
      canvas.width = width;
      canvas.height = height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      grid = [];
      populatedIndices = [];
      if (showMatrix && (visualMode === "aurora" || visualMode === "sakura")) {
        baseCanvas.width = width;
        baseCanvas.height = height;
        if (baseCtx) {
          baseCtx.clearRect(0, 0, width, height);
          if (visualMode === "aurora") drawAuroraBands(baseCtx, 0);
          else drawSakuraStaticPools(baseCtx, 0);
        }
      } else if (showMatrix && (visualMode === "prism" || visualMode === "forge")) {
        const colStep = visualMode === "forge" ? 38 : COL_STEP;
        const rowStep = visualMode === "forge" ? 32 : ROW_STEP;
        cols = Math.ceil(width / colStep) + 1;
        rows = Math.ceil(height / rowStep) + 1;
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
            if (visualMode === "prism" && (r * 17 + c * 31) % 3 === 0) continue;
            const cell: MatrixCell = {
              x: c * colStep + ((r % 2) * (visualMode === "forge" ? 19 : 14)),
              y: r * rowStep + 14,
              text: visualMode === "forge" ? "·" : MATRIX_TOKENS[(r * 13 + c * 7) % MATRIX_TOKENS.length]!
            };
            const flatIdx = r * cols + c;
            grid[flatIdx] = cell;
            populatedIndices.push(flatIdx);
            drawStaticCell(cell);
          }
        }
      }

      particles = [];
      if (showSnow) {
        const densityDiv = visualMode === "sakura" ? 42000 : 32000;
        const maxCount = visualMode === "sakura" ? 34 : 56;
        const minCount = visualMode === "sakura" ? 16 : 24;
        const count = Math.min(maxCount, Math.max(minCount, Math.round((width * height) / densityDiv)));
        const paletteLen =
          visualMode === "forge"
            ? EMBER_PALETTE.length
            : visualMode === "aurora"
              ? ICE_MOTE_PALETTE.length
              : visualMode === "sakura"
                ? SAKURA_PETAL_PALETTE.length
                : SNOW_PALETTE.length;

        for (let i = 0; i < count; i++) {
          if (visualMode === "forge") {
            // Rising golden ember sparks
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.0 + Math.random() * 1.9,
              vy: -(0.38 + Math.random() * 0.85),
              vx: -0.18 + Math.random() * 0.36,
              phase: Math.random() * Math.PI * 2,
              rot: 0,
              vrot: 0,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "aurora") {
            // Weightless drifting glacial ice-crystal motes
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.0 + Math.random() * 1.8,
              vy: -0.18 + Math.random() * 0.36,
              vx: 0.1 + Math.random() * 0.34,
              phase: Math.random() * Math.PI * 2,
              rot: Math.random() * Math.PI,
              vrot: (Math.random() - 0.5) * 0.02,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "sakura") {
            // Translucent cherry-blossom petals drifting diagonally
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 3.4 + Math.random() * 3.2,
              vy: 0.42 + Math.random() * 0.62,
              vx: 0.24 + Math.random() * 0.44,
              phase: Math.random() * Math.PI * 2,
              rot: Math.random() * Math.PI * 2,
              vrot: (Math.random() - 0.5) * 0.032,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else {
            // Obsidian Prism starlight snowflakes
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.1 + Math.random() * 2.0,
              vy: 0.34 + Math.random() * 0.72,
              vx: -0.14 + Math.random() * 0.28,
              phase: Math.random() * Math.PI * 2,
              rot: 0,
              vrot: 0,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          }
        }
      }
    };

    rebuildScene();

    let rafId = 0;
    let lastFrame = 0;
    let glyphTimer = 0;

    const renderAuroraRibbons = (ts: number) => {
      if (!showSnow || reduced) {
        ctx.drawImage(baseCanvas, 0, 0);
      } else {
        drawAuroraBands(ctx, ts * 0.00038);
      }
      // Subtle cursor refraction glow
      const auraR = 260;
      const aura = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, auraR);
      aura.addColorStop(0, "rgba(52, 211, 153, 0.11)");
      aura.addColorStop(0.5, "rgba(56, 189, 248, 0.05)");
      aura.addColorStop(1, "rgba(5, 11, 14, 0)");
      ctx.fillStyle = aura;
      ctx.fillRect(Math.max(0, pointer.x - auraR), Math.max(0, pointer.y - auraR), auraR * 2, auraR * 2);
    };

    const renderSakuraCaustics = (ts: number) => {
      if (!showSnow || reduced) {
        ctx.drawImage(baseCanvas, 0, 0);
      } else {
        drawSakuraStaticPools(ctx, ts * 0.00045);
      }
      const r = 240;
      const g = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, r);
      g.addColorStop(0, "rgba(251, 182, 206, 0.16)");
      g.addColorStop(0.55, "rgba(255, 240, 248, 0.05)");
      g.addColorStop(1, "rgba(250, 245, 248, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(Math.max(0, pointer.x - r), Math.max(0, pointer.y - r), r * 2, r * 2);
    };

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
        if (visualMode === "aurora") {
          renderAuroraRibbons(ts);
        } else if (visualMode === "sakura") {
          renderSakuraCaustics(ts);
        } else {
          // Prism or Forge: O(1) static offscreen blit + bounded cursor aura + spatial-window highlight
          ctx.drawImage(baseCanvas, 0, 0);

          const auraR = SPOTLIGHT_RADIUS * 1.12;
          const auraLeft = Math.max(0, Math.floor(pointer.x - auraR));
          const auraTop = Math.max(0, Math.floor(pointer.y - auraR));
          const auraW = Math.min(width - auraLeft, Math.ceil(auraR * 2) + 2);
          const auraH = Math.min(height - auraTop, Math.ceil(auraR * 2) + 2);
          if (auraW > 0 && auraH > 0) {
            const aura = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, auraR);
            if (visualMode === "forge") {
              aura.addColorStop(0, "rgba(245, 158, 11, 0.15)");
              aura.addColorStop(0.45, "rgba(234, 88, 12, 0.06)");
              aura.addColorStop(1, "rgba(10, 8, 6, 0)");
            } else {
              aura.addColorStop(0, "rgba(139, 92, 246, 0.13)");
              aura.addColorStop(0.45, "rgba(56, 189, 248, 0.055)");
              aura.addColorStop(1, "rgba(7, 8, 13, 0)");
            }
            ctx.fillStyle = aura;
            ctx.fillRect(auraLeft, auraTop, auraW, auraH);
          }

          const colStep = visualMode === "forge" ? 38 : COL_STEP;
          const rowStep = visualMode === "forge" ? 32 : ROW_STEP;
          const spotlightPalette = visualMode === "forge" ? FORGE_SPOTLIGHT_PALETTE : PRISM_SPOTLIGHT_PALETTE;
          ctx.font = MATRIX_FONT;
          ctx.textBaseline = "middle";
          const rSq = SPOTLIGHT_RADIUS * SPOTLIGHT_RADIUS;
          const cMin = Math.max(0, Math.floor((pointer.x - SPOTLIGHT_RADIUS - 19) / colStep));
          const cMax = Math.min(cols - 1, Math.ceil((pointer.x + SPOTLIGHT_RADIUS) / colStep));
          const rMin = Math.max(0, Math.floor((pointer.y - SPOTLIGHT_RADIUS - 14) / rowStep));
          const rMax = Math.min(rows - 1, Math.ceil((pointer.y + SPOTLIGHT_RADIUS) / rowStep));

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
              ctx.fillStyle = spotlightPalette[bucket]!;
              if (visualMode === "forge") {
                const sz = 1.6 + k * 2.2;
                ctx.fillRect(cell.x - sz * 0.5, cell.y - sz * 0.5, sz, sz);
              } else {
                ctx.fillText(cell.text, cell.x, cell.y);
              }
            }
          }
        }
      }

      if (showSnow) {
        for (let i = 0; i < particles.length; i++) {
          const f = particles[i]!;
          if (!reduced) {
            f.y += f.vy;
            f.x += f.vx + Math.sin(ts * 0.0012 + f.phase) * (visualMode === "sakura" ? 0.36 : 0.24);
            f.rot += f.vrot;
            if (visualMode === "forge") {
              if (f.y < -10) {
                f.y = height + 8;
                f.x = Math.random() * width;
              }
            } else {
              if (f.y > height + 12) {
                f.y = -10;
                f.x = Math.random() * width;
              } else if (f.y < -12) {
                f.y = height + 10;
                f.x = Math.random() * width;
              }
            }
            if (f.x < -12) f.x = width + 10;
            else if (f.x > width + 12) f.x = -10;
          }

          if (visualMode === "sakura") {
            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.rot);
            const scaleY = 0.55 + 0.35 * Math.abs(Math.cos(ts * 0.0014 + f.phase));
            ctx.scale(1, scaleY);
            ctx.beginPath();
            ctx.ellipse(0, 0, f.r, f.r * 0.62, 0, 0, Math.PI * 2);
            ctx.fillStyle = SAKURA_PETAL_PALETTE[f.colorIdx]!;
            ctx.fill();
            ctx.restore();
          } else if (visualMode === "forge") {
            const flicker = 0.65 + 0.35 * Math.sin(ts * 0.005 + f.phase);
            ctx.save();
            ctx.globalAlpha = flicker;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.fillStyle = EMBER_PALETTE[f.colorIdx]!;
            ctx.fill();
            ctx.restore();
          } else if (visualMode === "aurora") {
            const twinkle = 0.45 + 0.55 * Math.abs(Math.sin(ts * 0.0018 + f.phase));
            ctx.save();
            ctx.globalAlpha = twinkle;
            ctx.translate(f.x, f.y);
            ctx.rotate(f.rot);
            ctx.fillStyle = ICE_MOTE_PALETTE[f.colorIdx]!;
            ctx.fillRect(-f.r, -0.5, f.r * 2, 1);
            ctx.fillRect(-0.5, -f.r, 1, f.r * 2);
            ctx.restore();
          } else {
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.fillStyle = SNOW_PALETTE[f.colorIdx]!;
            ctx.fill();
          }
        }
      }

      // When particles are disabled, aurora & sakura blit their cached static baseCanvas
      // and sleep at 0% CPU once pointer motion settles.
      return !reduced && (showSnow || ptrMoving);
    };

    const tick = (ts: number) => {
      rafId = 0;
      if (document.hidden) return;
      if (reduced) {
        renderFrame(0);
        return;
      }
      if (ts - lastFrame >= FRAME_INTERVAL_MS) {
        lastFrame = ts;
        const keepGoing = renderFrame(ts);
        if (keepGoing) {
          rafId = window.requestAnimationFrame(tick);
        }
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const wakeLoop = () => {
      if (isUiBackgrounded()) return;
      if (!rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const scheduleGlyphFlip = () => {
      if (!showMatrix || visualMode !== "prism" || reduced) return;
      glyphTimer = window.setInterval(() => {
        if (isUiBackgrounded() || reduced || !baseCtx || populatedIndices.length === 0) return;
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

    let resizeTimer = 0;
    const onResize = () => {
      // Debounce full-viewport HiDPI canvas reallocation while dragging window edges;
      // CSS 100vw/100vh keeps the existing frame smoothly scaled until resize settles.
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = 0;
        rebuildScene();
        if (!pointer.active) {
          pointer.x = width * 0.52;
          pointer.y = height * 0.36;
        }
        const keepGoing = renderFrame(performance.now());
        if (keepGoing) wakeLoop();
      }, 120);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (isUiBackgrounded()) return;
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
      if (isUiBackgrounded()) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        wakeLoop();
      }
    };
    const unsubscribeDesktopVis = subscribeUiVisibility(onVisibility);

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
    const needsLoop = renderFrame(performance.now());
    if (needsLoop) wakeLoop();

    return () => {
      unsubscribeMotion();
      unsubscribeDesktopVis();
      if (resizeTimer) window.clearTimeout(resizeTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
      if (glyphTimer) window.clearInterval(glyphTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [visualMode, showMatrix, showSnow]);

  return showMatrix || showSnow ? (
    <canvas ref={canvasRef} class="prism-backdrop-canvas" aria-hidden="true" />
  ) : null;
}

export function ParticleToggle({ mode, label, onHide }: {
  mode: SpecialVisualMode;
  label: string;
  onHide: () => void;
}) {
  const text = uiText(label);
  return (
    <div class="prism-particle-slot">
      <button type="button" class="prism-snow-chip" onClick={onHide} aria-label={text} data-tooltip={text}>
        <span aria-hidden="true">{PARTICLE_CHIP_ICON[mode]}</span>
        <span>{text}</span>
      </button>
    </div>
  );
}
