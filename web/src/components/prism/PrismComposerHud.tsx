import { useEffect, useRef, useState } from "preact/hooks";
import type { ProviderQuotasPayload, SafeSessionStats, TurnMetrics } from "@shared/types";
import { uiText } from "../../lib/i18n";
import { ActivityIcon, BoltIcon, SparklesIcon } from "../Icons";
import { FloatingPopover } from "../FloatingPopover";

interface PrismComposerHudProps {
  latestTurnMetrics?: TurnMetrics;
  stats?: SafeSessionStats;
  quotas?: ProviderQuotasPayload | null;
  onOpenUsageAnalytics?: () => void;
}

type HudCardKey = "tps" | "cache" | "quota";

function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function PrismComposerHud({
  latestTurnMetrics,
  stats,
  quotas,
  onOpenUsageAnalytics
}: PrismComposerHudProps) {
  const [openCard, setOpenCard] = useState<HudCardKey | null>(null);
  const tpsBtnRef = useRef<HTMLButtonElement>(null);
  const cacheBtnRef = useRef<HTMLButtonElement>(null);
  const quotaBtnRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    clearTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpenCard(null);
      closeTimerRef.current = null;
    }, 180);
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  const rawTps = latestTurnMetrics?.decodeTps ?? latestTurnMetrics?.e2eTps;
  const tps = rawTps !== undefined && Number.isFinite(rawTps) && rawTps > 0 ? rawTps : undefined;

  const cacheRead = stats?.tokens.cacheRead ?? 0;
  const rawInput = (stats?.tokens.input ?? 0) + (stats?.tokens.cacheWrite ?? 0);
  const cacheBase = cacheRead + rawInput;
  const cachePct = cacheBase > 0 ? Math.round((cacheRead / cacheBase) * 100) : undefined;

  const liveWindows: Array<{ label: string; pct: number }> = [];
  for (const entry of quotas?.live ?? []) {
    for (const w of entry.windows) {
      if (typeof w.remainingPercent === "number" && Number.isFinite(w.remainingPercent)) {
        liveWindows.push({
          label: `${entry.label} · ${w.label}`,
          pct: Math.max(0, Math.min(100, Math.round(w.remainingPercent)))
        });
      }
    }
  }
  const primaryQuota = liveWindows[0];

  if (tps === undefined && cachePct === undefined && !primaryQuota) {
    return null;
  }

  return (
    <div class="prism-hud-bar">
      {tps !== undefined ? (
        <div
          class="prism-hud-pill-wrap"
          onMouseEnter={() => {
            clearTimer();
            setOpenCard("tps");
          }}
          onMouseLeave={scheduleClose}
        >
          <button
            ref={tpsBtnRef}
            type="button"
            class="prism-hud-pill is-tps"
            aria-expanded={openCard === "tps"}
            onClick={() => setOpenCard((cur) => (cur === "tps" ? null : "tps"))}
          >
            <BoltIcon size={11} />
            <span>{Math.round(tps)}/s</span>
          </button>

          <FloatingPopover
            open={openCard === "tps"}
            anchorRef={tpsBtnRef}
            onClose={() => setOpenCard(null)}
            preferredSide="up"
            align="end"
            autoFocus={false}
            className="prism-hud-popover"
            role="dialog"
            ariaLabel={uiText("Token 与生成速率")}
            onMouseEnter={clearTimer}
            onMouseLeave={scheduleClose}
          >
              <div class="prism-hud-pop-head">
                <span>{uiText("Token 与生成速率")}</span>
                <BoltIcon size={13} />
              </div>
              <div class="prism-hud-pop-hero">
                <span class="prism-hud-pop-big">{tps.toFixed(1)} tok/s</span>
                <span style={{ fontSize: "11px", color: "#8b95bb" }}>
                  {formatCompact(latestTurnMetrics?.outputTokens ?? 0)} out
                </span>
              </div>
              <div class="prism-hud-pop-grid">
                <div class="prism-hud-pop-cell">
                  <span>{uiText("首字延迟")}</span>
                  <strong>
                    {latestTurnMetrics?.ttftMs !== undefined
                      ? `${(latestTurnMetrics.ttftMs / 1000).toFixed(2)}s`
                      : "—"}
                  </strong>
                </div>
                <div class="prism-hud-pop-cell">
                  <span>{uiText("解码耗时")}</span>
                  <strong>
                    {latestTurnMetrics?.decodeDurationMs !== undefined
                      ? `${(latestTurnMetrics.decodeDurationMs / 1000).toFixed(1)}s`
                      : "—"}
                  </strong>
                </div>
              </div>
              {onOpenUsageAnalytics ? (
                <button
                  type="button"
                  class="prism-hud-pop-foot-btn"
                  onClick={() => {
                    setOpenCard(null);
                    onOpenUsageAnalytics();
                  }}
                >
                  {uiText("打开用量统计 ↗")}
                </button>
              ) : null}
          </FloatingPopover>
        </div>
      ) : null}

      {cachePct !== undefined ? (
        <div
          class="prism-hud-pill-wrap"
          onMouseEnter={() => {
            clearTimer();
            setOpenCard("cache");
          }}
          onMouseLeave={scheduleClose}
        >
          <button
            ref={cacheBtnRef}
            type="button"
            class="prism-hud-pill is-cache"
            aria-expanded={openCard === "cache"}
            onClick={() => setOpenCard((cur) => (cur === "cache" ? null : "cache"))}
          >
            <ActivityIcon size={11} />
            <span>{cachePct}%</span>
          </button>

          <FloatingPopover
            open={openCard === "cache"}
            anchorRef={cacheBtnRef}
            onClose={() => setOpenCard(null)}
            preferredSide="up"
            align="end"
            autoFocus={false}
            className="prism-hud-popover"
            role="dialog"
            ariaLabel={uiText("本会话缓存命中")}
            onMouseEnter={clearTimer}
            onMouseLeave={scheduleClose}
          >
              <div class="prism-hud-pop-head">
                <span>{uiText("本会话缓存命中")}</span>
                <ActivityIcon size={13} />
              </div>
              <div class="prism-hud-pop-hero">
                <span class="prism-hud-pop-big is-cyan">{cachePct}%</span>
                <span style={{ fontSize: "11px", color: "#8b95bb" }}>
                  {formatCompact(stats?.tokens.total ?? 0)} total
                </span>
              </div>
              <div class="prism-hud-pop-grid">
                <div class="prism-hud-pop-cell">
                  <span>{uiText("缓存读取")}</span>
                  <strong>{formatCompact(cacheRead)}</strong>
                </div>
                <div class="prism-hud-pop-cell">
                  <span>{uiText("新增输入")}</span>
                  <strong>{formatCompact(rawInput)}</strong>
                </div>
              </div>
              {onOpenUsageAnalytics ? (
                <button
                  type="button"
                  class="prism-hud-pop-foot-btn"
                  onClick={() => {
                    setOpenCard(null);
                    onOpenUsageAnalytics();
                  }}
                >
                  {uiText("打开用量统计 ↗")}
                </button>
              ) : null}
          </FloatingPopover>
        </div>
      ) : null}

      {primaryQuota ? (
        <div
          class="prism-hud-pill-wrap"
          onMouseEnter={() => {
            clearTimer();
            setOpenCard("quota");
          }}
          onMouseLeave={scheduleClose}
        >
          <button
            ref={quotaBtnRef}
            type="button"
            class={`prism-hud-pill is-quota ${primaryQuota.pct <= 15 ? "is-danger" : primaryQuota.pct <= 35 ? "is-warn" : ""}`}
            aria-expanded={openCard === "quota"}
            onClick={() => setOpenCard((cur) => (cur === "quota" ? null : "quota"))}
          >
            <SparklesIcon size={11} />
            <span>{primaryQuota.pct}%</span>
          </button>

          <FloatingPopover
            open={openCard === "quota"}
            anchorRef={quotaBtnRef}
            onClose={() => setOpenCard(null)}
            preferredSide="up"
            align="end"
            autoFocus={false}
            className="prism-hud-popover"
            role="dialog"
            ariaLabel={uiText("实时订阅配额")}
            onMouseEnter={clearTimer}
            onMouseLeave={scheduleClose}
          >
              <div class="prism-hud-pop-head">
                <span>{uiText("实时订阅配额")}</span>
                <SparklesIcon size={13} />
              </div>
              {liveWindows.slice(0, 3).map((item) => (
                <div key={item.label} style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#cbd5f5" }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "176px" }}>
                      {item.label}
                    </span>
                    <strong class="mono">{item.pct}%</strong>
                  </div>
                  <div class="quota-model-bar-track">
                    <div
                      class="quota-model-bar-fill"
                      style={{
                        "--quota-scale": `${Math.max(0.02, item.pct / 100)}`,
                        background: item.pct <= 15 ? "#f43f5e" : item.pct <= 35 ? "#fbbf24" : "linear-gradient(90deg, #8b5cf6, #38bdf8)"
                      } as Record<string, string>}
                    />
                  </div>
                </div>
              ))}
              {onOpenUsageAnalytics ? (
                <button
                  type="button"
                  class="prism-hud-pop-foot-btn"
                  onClick={() => {
                    setOpenCard(null);
                    onOpenUsageAnalytics();
                  }}
                >
                  {uiText("查看订阅消耗曲线 ↗")}
                </button>
              ) : null}
          </FloatingPopover>
        </div>
      ) : null}
    </div>
  );
}
