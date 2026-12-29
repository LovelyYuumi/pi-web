import { useEffect, useRef, useState } from "preact/hooks";
import type { ThinkingLevel } from "@shared/types";
import { prefersReducedMotion, subscribeReducedMotion } from "../../lib/appearance";
import { isUiBackgrounded, subscribeUiVisibility } from "../../lib/desktop-bridge";
import { currentLanguage, thinkingLevelText, uiText } from "../../lib/i18n";

const EN_SHORT_LEVEL: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max"
};

function shortThinkingLabel(level: ThinkingLevel): string {
  return currentLanguage() === "en" ? (EN_SHORT_LEVEL[level] ?? level) : thinkingLevelText(level);
}

interface NebulaThinkingSliderProps {
  levels: ThinkingLevel[];
  value: ThinkingLevel;
  disabled?: boolean;
  onChange: (level: ThinkingLevel) => void;
}

type EnergyTier = 0 | 1 | 2 | 3 | 4 | 5;

function resolveEnergyTier(level: ThinkingLevel, activeIdx: number, total: number): EnergyTier {
  switch (level) {
    case "off":
      return 0;
    case "minimal":
      return 1;
    case "low":
      return 2;
    case "medium":
      return 3;
    case "high":
      return 4;
    case "xhigh":
      return 5;
    default: {
      if (total <= 1) return 3;
      const ratio = activeIdx / Math.max(1, total - 1);
      return Math.max(1, Math.min(5, Math.round(ratio * 5))) as EnergyTier;
    }
  }
}

interface TierParticleSpec {
  count: number;
  speedMin: number;
  speedMax: number;
  sparkChance: number;
  colors: readonly string[];
  burstColor: string;
}

const TIER_SPECS: Record<EnergyTier, TierParticleSpec> = {
  0: { count: 0, speedMin: 0, speedMax: 0, sparkChance: 0, colors: ["#64748b"], burstColor: "#94a3b8" },
  1: { count: 7, speedMin: 0.22, speedMax: 0.45, sparkChance: 0.04, colors: ["#93c5fd", "#a5b4fc", "#e0f2fe"], burstColor: "#60a5fa" },
  2: { count: 14, speedMin: 0.4, speedMax: 0.85, sparkChance: 0.1, colors: ["#7dd3fc", "#a78bfa", "#e0e7ff"], burstColor: "#818cf8" },
  3: { count: 22, speedMin: 0.65, speedMax: 1.35, sparkChance: 0.18, colors: ["#e879f9", "#c084fc", "#7dd3fc", "#ffffff"], burstColor: "#d946ef" },
  4: { count: 34, speedMin: 1.0, speedMax: 2.1, sparkChance: 0.3, colors: ["#f0abfc", "#38bdf8", "#a855f7", "#fef08a", "#ffffff"], burstColor: "#38bdf8" },
  5: { count: 48, speedMin: 1.5, speedMax: 3.1, sparkChance: 0.48, colors: ["#ffffff", "#fef08a", "#38bdf8", "#f0abfc", "#c084fc"], burstColor: "#fde68a" }
};

function resolveTierSpec(tier: EnergyTier): TierParticleSpec {
  const base = TIER_SPECS[tier];
  const palette = getVisualModeColors(tier);
  return { ...base, ...palette };
}

function getVisualModeColors(tier: EnergyTier): { colors: readonly string[]; burstColor: string } {
  const mode = typeof document !== "undefined" ? document.documentElement.dataset.visualMode : "prism";
  if (mode === "forge") {
    const forgeMap: Record<EnergyTier, { colors: readonly string[]; burstColor: string }> = {
      0: { colors: ["#78716c"], burstColor: "#a8a29e" },
      1: { colors: ["#d97706", "#f59e0b", "#fef3c7"], burstColor: "#d97706" },
      2: { colors: ["#f59e0b", "#fbbf24", "#fde68a"], burstColor: "#f59e0b" },
      3: { colors: ["#fb923c", "#fbbf24", "#fde047", "#ffffff"], burstColor: "#fb923c" },
      4: { colors: ["#ea580c", "#f59e0b", "#fde047", "#fffbeb"], burstColor: "#fde047" },
      5: { colors: ["#ffffff", "#fef08a", "#fbbf24", "#fb923c", "#f97316"], burstColor: "#fef08a" }
    };
    return forgeMap[tier];
  }
  if (mode === "aurora") {
    const auroraMap: Record<EnergyTier, { colors: readonly string[]; burstColor: string }> = {
      0: { colors: ["#64748b"], burstColor: "#94a3b8" },
      1: { colors: ["#2dd4bf", "#34d399", "#ccfbf1"], burstColor: "#2dd4bf" },
      2: { colors: ["#34d399", "#38bdf8", "#a7f3d0"], burstColor: "#34d399" },
      3: { colors: ["#10b981", "#2dd4bf", "#38bdf8", "#ffffff"], burstColor: "#38bdf8" },
      4: { colors: ["#34d399", "#67e8f9", "#38bdf8", "#ecfeff"], burstColor: "#67e8f9" },
      5: { colors: ["#ffffff", "#a7f3d0", "#67e8f9", "#38bdf8", "#34d399"], burstColor: "#a7f3d0" }
    };
    return auroraMap[tier];
  }
  if (mode === "sakura") {
    const sakuraMap: Record<EnergyTier, { colors: readonly string[]; burstColor: string }> = {
      0: { colors: ["#9d7c92"], burstColor: "#9d7c92" },
      1: { colors: ["#f9a8d4", "#f472b6", "#fbcfe8"], burstColor: "#f472b6" },
      2: { colors: ["#f472b6", "#ec4899", "#d8b4fe"], burstColor: "#ec4899" },
      3: { colors: ["#db2777", "#f472b6", "#c084fc", "#ffffff"], burstColor: "#db2777" },
      4: { colors: ["#be185d", "#ec4899", "#a855f7", "#38bdf8"], burstColor: "#a855f7" },
      5: { colors: ["#ffffff", "#fbcfe8", "#ec4899", "#a855f7", "#38bdf8"], burstColor: "#ec4899" }
    };
    return sakuraMap[tier];
  }
  return { colors: TIER_SPECS[tier].colors, burstColor: TIER_SPECS[tier].burstColor };
}

interface EnergyParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  phase: number;
  color: string;
  streak: boolean;
}

interface BurstSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  r: number;
  color: string;
}

interface ShockwaveRing {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
  color: string;
}

export function NebulaThinkingSlider({
  levels,
  value,
  disabled = false,
  onChange
}: NebulaThinkingSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [dragging, setDragging] = useState(false);
  const [dragLevel, setDragLevel] = useState<ThinkingLevel | null>(null);
  const lastEmittedRef = useRef<ThinkingLevel>(value);

  useEffect(() => {
    if (!dragging) {
      setDragLevel(null);
      lastEmittedRef.current = value;
    }
  }, [value, dragging]);

  if (levels.length === 0) return null;
  const displayValue = dragging && dragLevel ? dragLevel : value;
  const activeIdx = Math.max(0, levels.indexOf(displayValue));
  const maxIdx = Math.max(1, levels.length - 1);
  const isOff = displayValue === "off";
  const tier = resolveEnergyTier(displayValue, activeIdx, levels.length);
  const pct = levels.length === 1 ? 100 : isOff ? 10 : Math.round((activeIdx / maxIdx) * 86 + 14);
  const intensity = tier === 0 ? 0.08 : Number((0.2 + (tier / 5) * 0.8).toFixed(2));

  const stateRef = useRef({ tier, pct, dragging });
  const prevTierRef = useRef(tier);
  const burstQueueRef = useRef<{ tier: EnergyTier; pct: number } | null>(null);
  const wakeRef = useRef<(() => void) | null>(null);

  stateRef.current = { tier, pct, dragging };

  useEffect(() => {
    if (tier !== prevTierRef.current) {
      if (tier > 0) {
        burstQueueRef.current = { tier, pct };
      }
      prevTierRef.current = tier;
    }
    if (tier > 0) {
      wakeRef.current?.();
    }
  }, [tier, pct]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = trackRef.current;
    if (!canvas || !track) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    let reduced = prefersReducedMotion();
    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let lastFrame = 0;

    const particles: EnergyParticle[] = [];
    const sparks: BurstSpark[] = [];
    const rings: ShockwaveRing[] = [];

    const resize = () => {
      const rect = track.getBoundingClientRect();
      width = Math.max(60, Math.round(rect.width));
      height = Math.max(24, Math.round(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const spawnParticle = (fillW: number, spec: TierParticleSpec, startAtLeft: boolean): EnergyParticle => {
      const speed = spec.speedMin + Math.random() * Math.max(0.05, spec.speedMax - spec.speedMin);
      const color = spec.colors[Math.floor(Math.random() * spec.colors.length)] ?? "#ffffff";
      return {
        x: startAtLeft ? Math.random() * 14 : Math.random() * Math.max(20, fillW),
        y: 4 + Math.random() * Math.max(6, height - 8),
        vx: speed,
        vy: (Math.random() - 0.5) * (0.14 + stateRef.current.tier * 0.06),
        r: 0.75 + Math.random() * (0.65 + stateRef.current.tier * 0.22),
        alpha: 0.35 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
        color,
        streak: stateRef.current.tier >= 4 && Math.random() < 0.42
      };
    };

    const emitBurst = (burstTier: EnergyTier, burstPct: number) => {
      const spec = resolveTierSpec(burstTier);
      const cx = Math.max(14, Math.min(width - 14, (width * burstPct) / 100));
      const cy = height / 2;
      rings.push({
        x: cx,
        y: cy,
        r: 6,
        maxR: 18 + burstTier * 8,
        alpha: 0.55 + burstTier * 0.08,
        color: spec.burstColor
      });
      const count = 6 + burstTier * 4;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
        const speed = 0.9 + Math.random() * (1.2 + burstTier * 0.45);
        sparks.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed * 0.65,
          life: 0,
          maxLife: 16 + Math.random() * 16,
          r: 0.9 + Math.random() * 1.3,
          color: spec.colors[i % spec.colors.length] ?? "#ffffff"
        });
      }
    };

    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(track);

    const render = (now: number) => {
      rafId = 0;
      if (reduced) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      if (isUiBackgrounded()) return;
      const { tier: curTier, pct: curPct, dragging: isDragging } = stateRef.current;
      // Sleep at 0% CPU when reasoning is Off and all transition particles have settled.
      if (curTier === 0 && !burstQueueRef.current && particles.length === 0 && sparks.length === 0 && rings.length === 0) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      rafId = requestAnimationFrame(render);
      if (now - lastFrame < 24) return; // ~40fps smooth cap
      lastFrame = now;

      const spec = resolveTierSpec(curTier);
      const fillW = Math.max(18, (width * curPct) / 100);
      const thumbX = Math.max(14, Math.min(width - 14, fillW));
      const cy = height / 2;

      if (burstQueueRef.current) {
        const b = burstQueueRef.current;
        burstQueueRef.current = null;
        emitBurst(b.tier, b.pct);
      }

      // Synchronize ambient particle count to current tier
      const targetCount = isDragging ? Math.round(spec.count * 1.25) : spec.count;
      while (particles.length < targetCount) {
        particles.push(spawnParticle(fillW, spec, false));
      }
      if (particles.length > targetCount) {
        particles.length = targetCount;
      }

      // Emit continuous plasma sparks from thumb core on high / overdrive tiers (4 & 5)
      if (curTier >= 4 && sparks.length < 36 && Math.random() < (isDragging ? 0.65 : spec.sparkChance)) {
        const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 1.7;
        const spd = 0.55 + Math.random() * (curTier === 5 ? 1.85 : 1.15);
        sparks.push({
          x: thumbX + (Math.random() - 0.5) * 4,
          y: cy + (Math.random() - 0.5) * 5,
          vx: Math.cos(angle) * spd - 0.45,
          vy: Math.sin(angle) * spd * 0.55,
          life: 0,
          maxLife: 14 + Math.random() * 14,
          r: 0.75 + Math.random() * 1.2,
          color: spec.colors[Math.floor(Math.random() * spec.colors.length)] ?? "#ffffff"
        });
      }

      ctx.clearRect(0, 0, width, height);

      // Draw energy stream particles clipped inside active fill length
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, fillW + 4, height);
      ctx.clip();

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]!;
        p.x += p.vx * (isDragging ? 1.35 : 1);
        p.y += p.vy + Math.sin(now * 0.004 + p.phase) * (0.08 + curTier * 0.03);
        if (p.x > fillW + 2 || p.y < 2 || p.y > height - 2) {
          particles[i] = spawnParticle(fillW, spec, true);
          continue;
        }
        const twinkle = 0.5 + 0.5 * Math.sin(now * (0.004 + curTier * 0.0014) + p.phase);
        const a = Math.min(1, p.alpha * (0.45 + twinkle * 0.65));
        ctx.globalAlpha = a;
        ctx.fillStyle = p.color;

        if (p.streak) {
          const len = 4 + p.vx * 3.2;
          const grad = ctx.createLinearGradient(p.x - len, p.y, p.x, p.y);
          grad.addColorStop(0, "transparent");
          grad.addColorStop(1, p.color);
          ctx.strokeStyle = grad;
          ctx.lineWidth = Math.max(1, p.r * 0.9);
          ctx.beginPath();
          ctx.moveTo(p.x - len, p.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // Draw expanding shockwave rings
      for (let i = rings.length - 1; i >= 0; i--) {
        const ring = rings[i]!;
        ring.r += 1.65;
        ring.alpha *= 0.87;
        if (ring.r >= ring.maxR || ring.alpha <= 0.02) {
          rings.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = ring.alpha;
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(ring.x, ring.y, ring.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Draw burst & core plasma sparks
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]!;
        s.life += 1;
        if (s.life >= s.maxLife) {
          sparks.splice(i, 1);
          continue;
        }
        s.x += s.vx;
        s.y += s.vy;
        s.vx *= 0.96;
        s.vy *= 0.96;
        const progress = 1 - s.life / s.maxLife;
        ctx.save();
        ctx.globalAlpha = progress;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * (0.4 + progress * 0.6), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    };

    const start = () => {
      if (reduced) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      if (isUiBackgrounded()) return;
      if (!rafId) rafId = requestAnimationFrame(render);
    };
    wakeRef.current = start;

    const onVisibilityChange = () => {
      if (isUiBackgrounded()) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        start();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const unsubscribeDesktopVis = subscribeUiVisibility(onVisibilityChange);

    const unsubscribeMotion = subscribeReducedMotion((nextReduced) => {
      reduced = nextReduced;
      if (reduced) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        ctx.clearRect(0, 0, width, height);
      } else {
        start();
      }
    });

    start();
    return () => {
      wakeRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribeDesktopVis();
      unsubscribeMotion();
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, []);

  const pickFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || disabled || levels.length <= 1) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * maxIdx);
    const next = levels[idx];
    if (next) {
      setDragLevel(next);
      if (next !== lastEmittedRef.current) {
        lastEmittedRef.current = next;
        onChange(next);
      }
    }
  };

  return (
    <div
      class={`nebula-slider-box${dragging ? " is-dragging" : ""}`}
      data-tier={tier}
      style={{ "--nebula-intensity": `${intensity}` } as Record<string, string>}
    >
      <div class="nebula-slider-head">
        <span class="nebula-slider-title">{uiText("推理强度")}</span>
        <span class={`nebula-slider-badge${isOff ? " is-off" : ""}`} data-tier={tier}>
          {tier >= 3 ? <span class="nebula-badge-pulse" aria-hidden="true" /> : null}
          <span>{thinkingLevelText(displayValue)}</span>
        </span>
      </div>

      <div
        ref={trackRef}
        class={`nebula-slider-track${dragging ? " is-dragging" : ""}`}
        data-tier={tier}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={uiText("推理强度")}
        aria-valuemin={0}
        aria-valuemax={maxIdx}
        aria-valuenow={activeIdx}
        aria-valuetext={thinkingLevelText(displayValue)}
        aria-disabled={disabled}
        style={
          {
            "--nebula-pct": `${pct}%`,
            "--nebula-intensity": `${intensity}`
          } as Record<string, string>
        }
        onPointerDown={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragging(true);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore pointer capture errors in synthetic events
          }
          pickFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!dragging || disabled) return;
          pickFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          if (!dragging) return;
          setDragging(false);
          setDragLevel(null);
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // Ignore release errors
          }
        }}
        onPointerCancel={() => {
          setDragging(false);
          setDragLevel(null);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            const next = levels[Math.min(maxIdx, activeIdx + 1)];
            if (next && next !== value) onChange(next);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            const next = levels[Math.max(0, activeIdx - 1)];
            if (next && next !== value) onChange(next);
          } else if (e.key === "Home") {
            e.preventDefault();
            if (levels[0] && levels[0] !== value) onChange(levels[0]);
          } else if (e.key === "End") {
            e.preventDefault();
            const last = levels[maxIdx];
            if (last && last !== value) onChange(last);
          }
        }}
      >
        <div class={`nebula-slider-fill${isOff ? " is-off" : ""}`} data-tier={tier}>
          {!isOff ? <span class="nebula-slider-shimmer" aria-hidden="true" /> : null}
          {tier >= 4 ? <span class="nebula-slider-arc" aria-hidden="true" /> : null}
        </div>

        <canvas ref={canvasRef} class="nebula-slider-canvas" aria-hidden="true" />

        <div class="nebula-slider-stops" aria-hidden="true">
          {levels.map((lvl, idx) => (
            <span key={lvl} class={`nebula-stop-dot${idx <= activeIdx && !isOff ? " is-reached" : ""}`} />
          ))}
        </div>

        <div class="nebula-slider-thumb" data-tier={tier} aria-hidden="true">
          {tier >= 4 ? <span class="nebula-thumb-orbit" /> : null}
          {tier >= 5 ? <span class="nebula-thumb-orbit is-outer" /> : null}
        </div>
      </div>

      <div class="nebula-slider-labels">
        {levels.map((lvl) => (
          <button
            key={lvl}
            type="button"
            class={`nebula-slider-step-btn${lvl === value ? " is-active" : ""}`}
            disabled={disabled}
            onClick={() => {
              if (!disabled && lvl !== value) onChange(lvl);
            }}
          >
            {shortThinkingLabel(lvl)}
          </button>
        ))}
      </div>
    </div>
  );
}
