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

const XUAN_PARTICLE_PALETTE: string[] = [
  "rgba(58, 46, 34, 0.42)",
  "rgba(92, 74, 54, 0.32)",
  "rgba(180, 35, 24, 0.36)",
  "rgba(184, 140, 66, 0.62)",
  "rgba(206, 166, 88, 0.5)"
];

const FIZZ_BUBBLE_PALETTE: string[] = [
  "rgba(167, 243, 208, 0.78)",
  "rgba(255, 255, 255, 0.92)",
  "rgba(190, 242, 100, 0.62)",
  "rgba(125, 211, 252, 0.66)"
];

const HONEY_POLLEN_PALETTE: string[] = [
  "rgba(253, 230, 138, 0.8)",
  "rgba(251, 191, 36, 0.68)",
  "rgba(253, 186, 116, 0.62)",
  "rgba(255, 247, 237, 0.74)"
];

const ASTRAL_DUST_PALETTE: string[] = [
  "rgba(240, 217, 168, 0.82)",
  "rgba(190, 200, 255, 0.72)",
  "rgba(255, 255, 255, 0.88)",
  "rgba(142, 168, 255, 0.66)"
];

const ECLIPSE_FIREFLY_PALETTE: string[] = [
  "rgba(255, 150, 130, 0.82)",
  "rgba(240, 86, 122, 0.72)",
  "rgba(232, 166, 192, 0.78)",
  "rgba(255, 224, 206, 0.84)"
];

const ABYSS_PLANKTON_PALETTE: string[] = [
  "rgba(91, 216, 240, 0.78)",
  "rgba(94, 234, 212, 0.68)",
  "rgba(165, 243, 252, 0.84)",
  "rgba(129, 140, 248, 0.58)"
];

interface SceneStar {
  x: number;
  y: number;
  r: number;
  phase: number;
  color: string;
}

interface NebulaSpot {
  x: number;
  y: number;
  r: number;
  inner: string;
  mid: string;
  outer: string;
}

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
  astral: "★",
  eclipse: "☾",
  abyss: "✺",
  sakura: "✿",
  xuan: "❈",
  fizz: "○",
  honey: "❋"
};

interface GlowSpriteSpec {
  r: number;
  stops: ReadonlyArray<readonly [number, string]>;
}

// Cached radial-gradient sprites replace per-frame createRadialGradient + full-quad fills,
// which were the dominant Canvas cost on WebKit's GPU process for the 10 special themes.
const POINTER_GLOW_SPECS: Partial<Record<SpecialVisualMode, GlowSpriteSpec>> = {
  prism: {
    r: 291,
    stops: [[0, "rgba(139, 92, 246, 0.13)"], [0.45, "rgba(56, 189, 248, 0.055)"], [1, "rgba(7, 8, 13, 0)"]]
  },
  forge: {
    r: 291,
    stops: [[0, "rgba(245, 158, 11, 0.15)"], [0.45, "rgba(234, 88, 12, 0.06)"], [1, "rgba(10, 8, 6, 0)"]]
  },
  aurora: {
    r: 260,
    stops: [[0, "rgba(52, 211, 153, 0.11)"], [0.5, "rgba(56, 189, 248, 0.05)"], [1, "rgba(5, 11, 14, 0)"]]
  },
  sakura: {
    r: 240,
    stops: [[0, "rgba(251, 182, 206, 0.16)"], [0.55, "rgba(255, 240, 248, 0.05)"], [1, "rgba(250, 245, 248, 0)"]]
  },
  xuan: {
    r: 280,
    stops: [[0, "rgba(60, 48, 36, 0.11)"], [0.45, "rgba(180, 35, 24, 0.045)"], [1, "rgba(247, 243, 234, 0)"]]
  },
  fizz: {
    r: 240,
    stops: [[0, "rgba(190, 255, 214, 0.18)"], [0.55, "rgba(255, 255, 255, 0.08)"], [1, "rgba(245, 251, 246, 0)"]]
  },
  honey: {
    r: 240,
    stops: [[0, "rgba(253, 211, 110, 0.16)"], [0.55, "rgba(255, 255, 255, 0.06)"], [1, "rgba(251, 245, 234, 0)"]]
  },
  astral: {
    r: 280,
    stops: [[0, "rgba(142, 168, 255, 0.16)"], [0.5, "rgba(240, 217, 168, 0.06)"], [1, "rgba(6, 10, 23, 0)"]]
  },
  eclipse: {
    r: 260,
    stops: [[0, "rgba(240, 86, 122, 0.14)"], [0.5, "rgba(232, 166, 192, 0.06)"], [1, "rgba(18, 10, 14, 0)"]]
  },
  abyss: {
    r: 260,
    stops: [[0, "rgba(91, 216, 240, 0.16)"], [0.5, "rgba(94, 234, 212, 0.06)"], [1, "rgba(4, 16, 26, 0)"]]
  }
};

function buildGlowSprite(stops: GlowSpriteSpec["stops"], size = 160): HTMLCanvasElement | null {
  const sprite = document.createElement("canvas");
  sprite.width = size;
  sprite.height = size;
  const g = sprite.getContext("2d");
  if (!g) return null;
  const half = size / 2;
  const grad = g.createRadialGradient(half, half, 0, half, half, half);
  for (const [offset, color] of stops) grad.addColorStop(offset, color);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return sprite;
}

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
    const pointerGlowSpec = POINTER_GLOW_SPECS[visualMode];
    const pointerGlow = pointerGlowSpec ? buildGlowSprite(pointerGlowSpec.stops) : null;
    const starGlow = visualMode === "astral"
      ? buildGlowSprite([[0, "rgba(240, 217, 168, 0.5)"], [1, "rgba(142, 168, 255, 0)"]], 64)
      : null;
    const drawPointerGlow = () => {
      if (!pointerGlow || !pointerGlowSpec) return;
      const r = pointerGlowSpec.r;
      ctx.drawImage(pointerGlow, pointer.x - r, pointer.y - r, r * 2, r * 2);
    };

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

    let stars: SceneStar[] = [];

    const drawSoftSpots = (targetCtx: CanvasRenderingContext2D, spots: NebulaSpot[]) => {
      for (const s of spots) {
        const g = targetCtx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
        g.addColorStop(0, s.inner);
        g.addColorStop(0.55, s.mid);
        g.addColorStop(1, s.outer);
        targetCtx.fillStyle = g;
        targetCtx.fillRect(Math.max(0, s.x - s.r), Math.max(0, s.y - s.r), s.r * 2, s.r * 2);
      }
    };

    const drawXuanPools = (targetCtx: CanvasRenderingContext2D) => {
      drawSoftSpots(targetCtx, [
        { x: width * 0.18, y: height * 0.2, r: 330, inner: "rgba(58, 46, 34, 0.10)", mid: "rgba(120, 96, 64, 0.045)", outer: "rgba(247, 243, 234, 0)" },
        { x: width * 0.84, y: height * 0.14, r: 300, inner: "rgba(180, 35, 24, 0.06)", mid: "rgba(206, 150, 90, 0.04)", outer: "rgba(247, 243, 234, 0)" },
        { x: width * 0.72, y: height * 0.88, r: 380, inner: "rgba(58, 46, 34, 0.07)", mid: "rgba(140, 112, 74, 0.035)", outer: "rgba(247, 243, 234, 0)" }
      ]);
      targetCtx.save();
      targetCtx.strokeStyle = "rgba(50, 40, 30, 0.06)";
      targetCtx.lineWidth = 1.5;
      for (let i = 0; i < 3; i++) {
        targetCtx.beginPath();
        targetCtx.arc(width * 0.16, height * 0.78, 118 + i * 44, Math.PI * 1.08, Math.PI * 1.72);
        targetCtx.stroke();
      }
      targetCtx.restore();
    };

    const drawFizzPools = (targetCtx: CanvasRenderingContext2D, t: number) => {
      drawSoftSpots(targetCtx, [
        { x: width * 0.18 + Math.sin(t * 0.7) * 30, y: height * 0.16 + Math.cos(t * 0.6) * 18, r: 300, inner: "rgba(253, 230, 138, 0.24)", mid: "rgba(190, 242, 100, 0.09)", outer: "rgba(245, 251, 246, 0)" },
        { x: width * 0.82 + Math.cos(t * 0.6) * 34, y: height * 0.22 + Math.sin(t * 0.8) * 20, r: 300, inner: "rgba(125, 211, 252, 0.18)", mid: "rgba(167, 243, 208, 0.09)", outer: "rgba(245, 251, 246, 0)" },
        { x: width * 0.66 + Math.sin(t * 0.5) * 26, y: height * 0.86 + Math.cos(t * 0.7) * 22, r: 320, inner: "rgba(167, 243, 208, 0.22)", mid: "rgba(125, 211, 252, 0.06)", outer: "rgba(245, 251, 246, 0)" }
      ]);
    };

    const drawFizzCaustics = (targetCtx: CanvasRenderingContext2D, t: number) => {
      targetCtx.save();
      targetCtx.lineWidth = 1.2;
      for (let i = 0; i < 4; i++) {
        targetCtx.strokeStyle = i % 2 === 0 ? "rgba(255, 255, 255, 0.42)" : "rgba(120, 220, 160, 0.16)";
        targetCtx.beginPath();
        const yBase = height * (0.16 + i * 0.22);
        for (let x = 0; x <= width + 24; x += 24) {
          const y = yBase + Math.sin(x * 0.008 + t * (1 + i * 0.18) + i) * 18 + Math.cos(x * 0.017 - t * 0.8) * 8;
          if (x === 0) targetCtx.moveTo(x, y);
          else targetCtx.lineTo(x, y);
        }
        targetCtx.stroke();
      }
      targetCtx.restore();
    };

    const drawHoneyBeam = (targetCtx: CanvasRenderingContext2D) => {
      const beam = targetCtx.createLinearGradient(width * 0.05, 0, width * 0.6, height);
      beam.addColorStop(0, "rgba(253, 230, 138, 0.16)");
      beam.addColorStop(0.5, "rgba(253, 186, 116, 0.06)");
      beam.addColorStop(1, "rgba(251, 245, 234, 0)");
      targetCtx.save();
      targetCtx.fillStyle = beam;
      targetCtx.beginPath();
      targetCtx.moveTo(width * 0.06, 0);
      targetCtx.lineTo(width * 0.38, 0);
      targetCtx.lineTo(width * 0.86, height);
      targetCtx.lineTo(width * 0.44, height);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.restore();
    };

    const drawHoneyBokeh = (targetCtx: CanvasRenderingContext2D, t: number) => {
      drawSoftSpots(targetCtx, [
        { x: width * 0.18 + Math.sin(t) * 40, y: height * 0.18 + Math.cos(t * 0.8) * 24, r: 280, inner: "rgba(242, 180, 65, 0.18)", mid: "rgba(253, 186, 116, 0.06)", outer: "rgba(251, 245, 234, 0)" },
        { x: width * 0.8 + Math.cos(t * 0.7) * 46, y: height * 0.24 + Math.sin(t * 0.9) * 26, r: 300, inner: "rgba(253, 186, 116, 0.16)", mid: "rgba(253, 230, 138, 0.06)", outer: "rgba(251, 245, 234, 0)" },
        { x: width * 0.7 + Math.sin(t * 0.6) * 30, y: height * 0.88 + Math.cos(t * 0.5) * 20, r: 320, inner: "rgba(254, 243, 199, 0.34)", mid: "rgba(242, 180, 65, 0.05)", outer: "rgba(251, 245, 234, 0)" }
      ]);
      targetCtx.save();
      const rings: Array<[number, number, number, number]> = [
        [0.12, 0.42, 52, 0.1], [0.86, 0.54, 68, 0.08], [0.28, 0.72, 40, 0.09], [0.62, 0.2, 34, 0.1], [0.76, 0.76, 58, 0.07]
      ];
      targetCtx.lineWidth = 1.2;
      for (const [px, py, rr, alpha] of rings) {
        targetCtx.beginPath();
        targetCtx.arc(width * px + Math.sin(t + px * 9) * 10, height * py + Math.cos(t * 0.8 + py * 7) * 8, rr, 0, Math.PI * 2);
        targetCtx.strokeStyle = `rgba(245, 190, 92, ${alpha})`;
        targetCtx.stroke();
      }
      targetCtx.restore();
    };

    const drawAstralStars = (targetCtx: CanvasRenderingContext2D) => {
      drawSoftSpots(targetCtx, [
        { x: width * 0.2, y: height * 0.14, r: 360, inner: "rgba(101, 124, 255, 0.17)", mid: "rgba(142, 168, 255, 0.05)", outer: "rgba(6, 10, 23, 0)" },
        { x: width * 0.82, y: height * 0.22, r: 320, inner: "rgba(240, 217, 168, 0.10)", mid: "rgba(142, 168, 255, 0.04)", outer: "rgba(6, 10, 23, 0)" },
        { x: width * 0.6, y: height * 0.84, r: 380, inner: "rgba(75, 95, 204, 0.12)", mid: "rgba(142, 168, 255, 0.04)", outer: "rgba(6, 10, 23, 0)" }
      ]);
      stars = [];
      const count = Math.min(170, Math.max(80, Math.round((width * height) / 11000)));
      const colors = ["#FFFFFF", "#E8EEFF", "#F0D9A8", "#B8C8FF"];
      for (let i = 0; i < count; i++) {
        const star: SceneStar = {
          x: Math.random() * width,
          y: Math.random() * height,
          r: 0.55 + Math.random() * 1.35,
          phase: Math.random() * Math.PI * 2,
          color: colors[Math.floor(Math.random() * colors.length)]!
        };
        stars.push(star);
        targetCtx.globalAlpha = 0.35 + Math.random() * 0.4;
        targetCtx.fillStyle = star.color;
        targetCtx.beginPath();
        targetCtx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
        targetCtx.fill();
      }
      targetCtx.globalAlpha = 1;
    };

    const drawEclipseHalo = (targetCtx: CanvasRenderingContext2D, t: number) => {
      const cx = width * 0.78;
      const cy = height * 0.2;
      const breathe = 1 + Math.sin(t) * 0.05;
      const R = Math.min(width, height) * 0.24 * breathe;
      const haze = targetCtx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 2.4);
      haze.addColorStop(0, "rgba(240, 86, 122, 0.2)");
      haze.addColorStop(0.45, "rgba(159, 29, 60, 0.08)");
      haze.addColorStop(1, "rgba(18, 10, 14, 0)");
      targetCtx.fillStyle = haze;
      targetCtx.fillRect(0, 0, width, height);
      targetCtx.save();
      const ring = targetCtx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
      ring.addColorStop(0, "rgba(255, 179, 196, 0.6)");
      ring.addColorStop(0.5, "rgba(240, 86, 122, 0.24)");
      ring.addColorStop(1, "rgba(232, 166, 192, 0.05)");
      targetCtx.strokeStyle = ring;
      targetCtx.lineWidth = 2;
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, R, 0, Math.PI * 2);
      targetCtx.stroke();
      const disc = targetCtx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, 0, cx, cy, R);
      disc.addColorStop(0, "rgba(255, 236, 240, 0.16)");
      disc.addColorStop(0.7, "rgba(240, 86, 122, 0.12)");
      disc.addColorStop(1, "rgba(18, 10, 14, 0)");
      targetCtx.fillStyle = disc;
      targetCtx.beginPath();
      targetCtx.arc(cx, cy, R, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.restore();
      drawSoftSpots(targetCtx, [
        { x: width * 0.2, y: height * 0.88, r: 340, inner: "rgba(232, 166, 192, 0.08)", mid: "rgba(240, 86, 122, 0.03)", outer: "rgba(18, 10, 14, 0)" }
      ]);
    };

    const drawAbyssPools = (targetCtx: CanvasRenderingContext2D, t: number) => {
      drawSoftSpots(targetCtx, [
        { x: width * 0.2 + Math.sin(t * 0.8) * 36, y: height * 0.16 + Math.cos(t * 0.6) * 20, r: 320, inner: "rgba(91, 216, 240, 0.16)", mid: "rgba(14, 116, 144, 0.06)", outer: "rgba(4, 16, 26, 0)" },
        { x: width * 0.84 + Math.cos(t * 0.6) * 40, y: height * 0.26 + Math.sin(t * 0.8) * 24, r: 320, inner: "rgba(94, 234, 212, 0.13)", mid: "rgba(91, 216, 240, 0.05)", outer: "rgba(4, 16, 26, 0)" },
        { x: width * 0.66 + Math.sin(t * 0.5) * 30, y: height * 0.88 + Math.cos(t * 0.7) * 22, r: 360, inner: "rgba(14, 116, 144, 0.18)", mid: "rgba(94, 234, 212, 0.05)", outer: "rgba(4, 16, 26, 0)" }
      ]);
      targetCtx.save();
      targetCtx.lineWidth = 1.4;
      for (let i = 0; i < 5; i++) {
        targetCtx.strokeStyle = i % 2 === 0 ? "rgba(91, 216, 240, 0.13)" : "rgba(94, 234, 212, 0.09)";
        targetCtx.beginPath();
        const yBase = height * (0.12 + i * 0.19);
        for (let x = 0; x <= width + 26; x += 26) {
          const y = yBase + Math.sin(x * 0.0075 + t * (1.1 + i * 0.2) + i * 1.7) * 20 + Math.cos(x * 0.016 - t * 0.8) * 9;
          if (x === 0) targetCtx.moveTo(x, y);
          else targetCtx.lineTo(x, y);
        }
        targetCtx.stroke();
      }
      targetCtx.restore();
    };

    const renderXuanWash = (ts: number) => {
      // Base pools/ink arcs are cached in baseCanvas; only the pointer wash + pulse animate.
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
      const pulse = (ts * 0.00022) % 1;
      ctx.save();
      ctx.strokeStyle = `rgba(70, 54, 38, ${(0.16 * (1 - pulse)).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, 28 + pulse * 86, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };

    const renderFizzCaustics = (ts: number) => {
      // Pools + caustic ripples are static in baseCanvas; avoids 3 radial gradients and
      // 4 full-width sine paths per frame on WebKit.
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
      const pulse = (ts * 0.0005) % 1;
      ctx.save();
      ctx.strokeStyle = `rgba(44, 122, 63, ${(0.18 * (1 - pulse)).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, 20 + pulse * 72, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };

    const renderHoneyBeams = () => {
      // Static bokeh rings + morning beam live in baseCanvas; only the pointer glow animates.
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
    };

    const renderAstralConstellations = (ts: number) => {
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
      if (!stars.length) return;
      ctx.save();
      for (let i = 0; i < stars.length; i += 3) {
        const s = stars[i]!;
        const tw = 0.25 + 0.5 * Math.abs(Math.sin(ts * 0.0011 + s.phase));
        ctx.globalAlpha = tw;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Squared-distance prefilter avoids sqrt on all ~170 stars and only sorts nearby hits.
      const near: Array<{ s: SceneStar; d2: number }> = [];
      for (const s of stars) {
        const dx = s.x - pointer.x;
        const dy = s.y - pointer.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 90000) near.push({ s, d2 });
      }
      if (!near.length) {
        ctx.restore();
        return;
      }
      near.sort((a, b) => a.d2 - b.d2);
      const picked = near.length > 6 ? near.slice(0, 6) : near;
      ctx.strokeStyle = "rgba(142, 168, 255, 0.34)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pointer.x, pointer.y);
      for (let i = 0; i < picked.length; i++) {
        const s = picked[i]!.s;
        ctx.lineTo(s.x, s.y);
        if (i < picked.length - 1) ctx.lineTo(picked[i + 1]!.s.x, picked[i + 1]!.s.y);
      }
      ctx.stroke();
      for (const { s } of picked) {
        if (starGlow) ctx.drawImage(starGlow, s.x - 12, s.y - 12, 24, 24);
        ctx.fillStyle = "#FFFFFF";
        ctx.beginPath();
        ctx.arc(s.x, s.y, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    const renderEclipseHalo = (ts: number) => {
      // The full-screen halo + ring + disc are cached; keep only a cheap breathing rim stroke.
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
      const cx = width * 0.78;
      const cy = height * 0.2;
      const baseR = Math.min(width, height) * 0.24;
      const sin = Math.sin(ts * 0.0005);
      const breathe = 1 + sin * 0.05;
      ctx.save();
      ctx.strokeStyle = `rgba(255, 179, 196, ${(0.2 + sin * 0.12).toFixed(3)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * breathe, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };

    const renderAbyssCaustics = (ts: number) => {
      // Deep-sea pools + 5 caustic waves are cached; only pointer glow + pulse ring animate.
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
      const pulse = (ts * 0.00045) % 1;
      ctx.save();
      ctx.strokeStyle = `rgba(165, 243, 252, ${(0.18 * (1 - pulse)).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, 22 + pulse * 80, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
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
      if (showMatrix && visualMode !== "prism" && visualMode !== "forge") {
        baseCanvas.width = width;
        baseCanvas.height = height;
        if (baseCtx) {
          baseCtx.clearRect(0, 0, width, height);
          if (visualMode === "aurora") drawAuroraBands(baseCtx, 0);
          else if (visualMode === "sakura") drawSakuraStaticPools(baseCtx, 0);
          else if (visualMode === "xuan") drawXuanPools(baseCtx);
          else if (visualMode === "fizz") {
            drawFizzPools(baseCtx, 0);
            drawFizzCaustics(baseCtx, 0);
          }
          else if (visualMode === "honey") {
            drawHoneyBokeh(baseCtx, 0);
            drawHoneyBeam(baseCtx);
          }
          else if (visualMode === "astral") drawAstralStars(baseCtx);
          else if (visualMode === "eclipse") drawEclipseHalo(baseCtx, 0);
          else if (visualMode === "abyss") drawAbyssPools(baseCtx, 0);
        }
      } else if (showMatrix) {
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
        const particlePalette =
          visualMode === "forge"
            ? EMBER_PALETTE
            : visualMode === "aurora"
              ? ICE_MOTE_PALETTE
              : visualMode === "astral"
                ? ASTRAL_DUST_PALETTE
                : visualMode === "eclipse"
                  ? ECLIPSE_FIREFLY_PALETTE
                  : visualMode === "abyss"
                    ? ABYSS_PLANKTON_PALETTE
                    : visualMode === "sakura"
                      ? SAKURA_PETAL_PALETTE
                      : visualMode === "xuan"
                        ? XUAN_PARTICLE_PALETTE
                        : visualMode === "fizz"
                          ? FIZZ_BUBBLE_PALETTE
                          : visualMode === "honey"
                            ? HONEY_POLLEN_PALETTE
                            : SNOW_PALETTE;
        const paletteLen = particlePalette.length;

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
          } else if (visualMode === "xuan") {
            // Drifting pine-soot ink flecks & gold-leaf flakes
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.0 + Math.random() * 2.0,
              vy: 0.16 + Math.random() * 0.32,
              vx: -0.12 + Math.random() * 0.24,
              phase: Math.random() * Math.PI * 2,
              rot: Math.random() * Math.PI,
              vrot: (Math.random() - 0.5) * 0.02,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "fizz") {
            // Translucent soda bubbles rising gently
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 2.4 + Math.random() * 4.2,
              vy: -(0.32 + Math.random() * 0.72),
              vx: -0.1 + Math.random() * 0.2,
              phase: Math.random() * Math.PI * 2,
              rot: 0,
              vrot: 0,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "honey") {
            // Warm honey pollen motes floating in morning light
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.1 + Math.random() * 1.9,
              vy: -0.14 + Math.random() * 0.32,
              vx: 0.08 + Math.random() * 0.3,
              phase: Math.random() * Math.PI * 2,
              rot: 0,
              vrot: 0,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "astral") {
            // Drifting stardust motes & meteor fragments
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.0 + Math.random() * 1.6,
              vy: -0.1 + Math.random() * 0.28,
              vx: -0.18 + Math.random() * 0.36,
              phase: Math.random() * Math.PI * 2,
              rot: Math.random() * Math.PI,
              vrot: (Math.random() - 0.5) * 0.016,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "eclipse") {
            // Glowing crimson fireflies drifting slowly
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.2 + Math.random() * 2.2,
              vy: -0.16 + Math.random() * 0.34,
              vx: -0.14 + Math.random() * 0.28,
              phase: Math.random() * Math.PI * 2,
              rot: 0,
              vrot: 0,
              colorIdx: Math.floor(Math.random() * paletteLen)
            });
          } else if (visualMode === "abyss") {
            // Bioluminescent plankton drifting in deep water
            particles.push({
              x: Math.random() * width,
              y: Math.random() * height,
              r: 1.0 + Math.random() * 1.8,
              vy: -0.12 + Math.random() * 0.26,
              vx: -0.16 + Math.random() * 0.32,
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
      // Subtle cursor refraction glow (pre-rendered sprite, no per-frame gradient allocation)
      drawPointerGlow();
    };

    const renderSakuraCaustics = () => {
      // Static blossom pools are cached in baseCanvas; petals still drift in the particle pass.
      ctx.drawImage(baseCanvas, 0, 0);
      drawPointerGlow();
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
          renderSakuraCaustics();
        } else if (visualMode === "xuan") {
          renderXuanWash(ts);
        } else if (visualMode === "fizz") {
          renderFizzCaustics(ts);
        } else if (visualMode === "honey") {
          renderHoneyBeams();
        } else if (visualMode === "astral") {
          renderAstralConstellations(ts);
        } else if (visualMode === "eclipse") {
          renderEclipseHalo(ts);
        } else if (visualMode === "abyss") {
          renderAbyssCaustics(ts);
        } else {
          // Prism or Forge: O(1) static offscreen blit + bounded cursor aura + spatial-window highlight
          ctx.drawImage(baseCanvas, 0, 0);
          drawPointerGlow();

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
          } else if (visualMode === "xuan") {
            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.rot + Math.sin(ts * 0.0008 + f.phase) * 0.25);
            ctx.fillStyle = XUAN_PARTICLE_PALETTE[f.colorIdx]!;
            if (f.colorIdx >= 3) {
              ctx.fillRect(-f.r, -f.r * 0.55, f.r * 2, f.r * 1.1);
            } else {
              ctx.beginPath();
              ctx.arc(0, 0, f.r * 0.7, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          } else if (visualMode === "fizz") {
            const wobble = 0.7 + 0.3 * Math.sin(ts * 0.002 + f.phase);
            ctx.globalAlpha = wobble;
            ctx.strokeStyle = FIZZ_BUBBLE_PALETTE[f.colorIdx]!;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
            ctx.beginPath();
            ctx.arc(f.x - f.r * 0.34, f.y - f.r * 0.34, Math.max(0.7, f.r * 0.2), 0, Math.PI * 2);
            ctx.fill();
          } else if (visualMode === "honey") {
            const glimmer = 0.5 + 0.5 * Math.abs(Math.sin(ts * 0.0014 + f.phase));
            ctx.fillStyle = HONEY_POLLEN_PALETTE[f.colorIdx]!;
            ctx.globalAlpha = glimmer * 0.28;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * 1.9, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = glimmer;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * 0.85, 0, Math.PI * 2);
            ctx.fill();
          } else if (visualMode === "astral") {
            const twinkle = 0.4 + 0.6 * Math.abs(Math.sin(ts * 0.0016 + f.phase));
            ctx.globalAlpha = twinkle;
            ctx.fillStyle = ASTRAL_DUST_PALETTE[f.colorIdx]!;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * 0.8, 0, Math.PI * 2);
            ctx.fill();
            if (f.r > 1.6) {
              ctx.fillRect(f.x - f.r * 2.2, f.y - 0.4, f.r * 4.4, 0.8);
              ctx.fillRect(f.x - 0.4, f.y - f.r * 2.2, 0.8, f.r * 4.4);
            }
          } else if (visualMode === "eclipse") {
            const pulse = 0.45 + 0.55 * Math.abs(Math.sin(ts * 0.0018 + f.phase));
            ctx.fillStyle = ECLIPSE_FIREFLY_PALETTE[f.colorIdx]!;
            ctx.globalAlpha = pulse * 0.26;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * 2.8, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = pulse;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.fill();
          } else if (visualMode === "abyss") {
            const dx = f.x - pointer.x;
            const dy = f.y - pointer.y;
            const d2 = dx * dx + dy * dy;
            const near = d2 < 78400 ? Math.max(0, 1 - Math.sqrt(d2) / 280) : 0;
            const glow = 0.35 + 0.4 * Math.abs(Math.sin(ts * 0.0016 + f.phase)) + near * 0.6;
            ctx.fillStyle = ABYSS_PLANKTON_PALETTE[f.colorIdx]!;
            ctx.globalAlpha = Math.min(1, glow * 0.3);
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * (2.4 + near * 1.6), 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = Math.min(1, glow);
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.fill();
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
        ctx.globalAlpha = 1;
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
