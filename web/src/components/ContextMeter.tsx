import { useEffect, useRef, useState } from "preact/hooks";
import type { SafeSessionStats, TurnMetrics } from "@shared/types";
import { CompressIcon } from "./Icons";

interface ContextMeterProps {
  stats?: SafeSessionStats;
  latestTurnMetrics?: TurnMetrics;
  contextWindowFallback?: number;
  isStreaming: boolean;
  isCompacting: boolean;
  onCompact: () => Promise<void>;
}

function formatTokenCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function ContextMeter({
  stats,
  latestTurnMetrics,
  contextWindowFallback,
  isStreaming,
  isCompacting,
  onCompact
}: ContextMeterProps) {
  const [open, setOpen] = useState(false);
  const [compactingManual, setCompactingManual] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLProgressElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number | undefined>(undefined);

  const rawPercent = stats?.contextUsage?.percent;
  const clampedPercent = Math.max(0, Math.min(100, Number(rawPercent ?? 0)));
  const displayPercent = rawPercent !== null && rawPercent !== undefined ? Math.round(clampedPercent) : 0;
  const ctxWindow = stats?.contextUsage?.contextWindow || contextWindowFallback || 0;
  const ctxTokens = stats?.contextUsage?.tokens;
  const remainingPercent = Math.max(0, 100 - displayPercent);

  useEffect(() => {
    if (progressRef.current) {
      progressRef.current.style.setProperty("--value", String(clampedPercent));
    }
    if (barRef.current) {
      barRef.current.style.setProperty("--fill-pct", `${clampedPercent}%`);
    }
  }, [clampedPercent, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const clearHoverTimer = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = undefined;
    }
  };

  const handleMouseEnter = () => {
    clearHoverTimer();
    hoverTimerRef.current = window.setTimeout(() => setOpen(true), 220);
  };

  const handleMouseLeave = () => {
    clearHoverTimer();
    hoverTimerRef.current = window.setTimeout(() => setOpen(false), 260);
  };

  const handleCompactClick = async () => {
    if (compactingManual || isStreaming || isCompacting) return;
    setCompactingManual(true);
    try {
      await onCompact();
    } finally {
      setCompactingManual(false);
    }
  };

  const busyCompact = isCompacting || compactingManual;
  const ringTone =
    clampedPercent >= 85
      ? "is-danger"
      : clampedPercent >= 65
        ? "is-warn"
        : clampedPercent > 0
          ? "has-usage"
          : "";

  return (
    <div
      ref={wrapRef}
      class="ctx-meter-wrap"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        class={`ctx-trigger ${open ? "is-open" : ""} ${ringTone}`}
        aria-expanded={open}
        aria-label={`上下文窗口使用 ${displayPercent}%`}
        onClick={() => {
          clearHoverTimer();
          setOpen((v) => !v);
        }}
        title={
          ctxWindow > 0 && ctxTokens !== null && ctxTokens !== undefined
            ? `上下文窗口：${formatTokenCount(ctxTokens)} / ${formatTokenCount(ctxWindow)} (${displayPercent}%)`
            : "查看上下文窗口详情与压缩"
        }
      >
        <span class="progress-ring-wrapper">
          <progress
            ref={progressRef}
            value={clampedPercent}
            max={100}
            aria-label="上下文窗口占用率"
            aria-valuetext={`${displayPercent}%`}
            class={`ctx-progress-ring ${ringTone}`}
          />
        </span>
        <span class="ctx-percent-text">
          {busyCompact ? "压缩中" : `${displayPercent}%`}
        </span>
      </button>

      {open ? (
        <div
          class="ctx-popover"
          role="region"
          aria-label="上下文窗口详情"
          onMouseEnter={clearHoverTimer}
          onMouseLeave={handleMouseLeave}
        >
          <div class="ctx-pop-head">
            <span class="ctx-pop-title">上下文窗口</span>
            <span class="ctx-pop-pct">{displayPercent}%</span>
          </div>

          <p class="ctx-pop-sub">
            {ctxWindow > 0 && ctxTokens !== null && ctxTokens !== undefined ? (
              <>
                已用 {formatTokenCount(ctxTokens)} / {formatTokenCount(ctxWindow)} tokens（剩余 {remainingPercent}%）
              </>
            ) : (
              <>展示当前会话的上下文占用与 Token 消耗；压缩会摘要早期历史以释放窗口。</>
            )}
          </p>

          <div ref={barRef} class="ctx-meter-bar" aria-hidden="true">
            <div class="ctx-meter-bar-fill" />
          </div>

          <div class="ctx-stats-list">
            <div class="ctx-stats-row">
              <span class="ctx-stats-label">
                <i class="ctx-dot dot-accent" /> 输入 / 输出 Tokens
              </span>
              <span class="ctx-stats-val">
                {formatTokenCount(stats?.tokens.input)} / {formatTokenCount(stats?.tokens.output)}
              </span>
            </div>
            <div class="ctx-stats-row">
              <span class="ctx-stats-label">
                <i class="ctx-dot dot-muted" /> 缓存读取 / 写入
              </span>
              <span class="ctx-stats-val">
                {formatTokenCount(stats?.tokens.cacheRead)} / {formatTokenCount(stats?.tokens.cacheWrite)}
              </span>
            </div>
            <div class="ctx-stats-row">
              <span class="ctx-stats-label">
                <i class="ctx-dot dot-soft" /> 消息 / 工具调用
              </span>
              <span class="ctx-stats-val">
                {stats?.totalMessages ?? 0} 条 · {stats?.toolCalls ?? 0} 次
              </span>
            </div>
            {latestTurnMetrics?.decodeTps !== undefined ? (
              <div class="ctx-stats-row">
                <span class="ctx-stats-label">
                  <i class="ctx-dot dot-accent" /> 最近输出速度
                </span>
                <span class="ctx-stats-val">{latestTurnMetrics.decodeTps.toFixed(1)} tok/s</span>
              </div>
            ) : null}
            {stats && stats.cost > 0 ? (
              <div class="ctx-stats-row">
                <span class="ctx-stats-label">
                  <i class="ctx-dot dot-soft" /> 会话累计估算
                </span>
                <span class="ctx-stats-val">${stats.cost.toFixed(4)}</span>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            class="ctx-compact-btn"
            disabled={busyCompact || isStreaming}
            onClick={() => void handleCompactClick()}
          >
            <CompressIcon />
            <span>
              {busyCompact
                ? "正在压缩上下文…"
                : isStreaming
                  ? "生成完成后可压缩上下文"
                  : "压缩上下文"}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
