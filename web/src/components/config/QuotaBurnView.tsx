import { memo } from "preact/compat";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type {
  QuotaHistoryPayload,
  QuotaHistoryProviderSeries,
  QuotaHistorySample,
  QuotaHistoryWindowSeries
} from "@shared/types";
import { fetchQuotaHistory, QUOTA_REQUEST_TIMEOUT_MS } from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";
import { BarChartIcon, ChevronDownIcon, RefreshIcon } from "../Icons";
import { Select } from "../Select";

const PROVIDER_PALETTE: Record<string, string> = {
  "openai-codex": "#5b9cf6",
  openai: "#5b9cf6",
  magpie: "#8b7ae8",
  "qoder-acp": "#16a37f",
  "kimi-coding": "#e09152",
  minimax: "#d96c87",
  "minimax-cn": "#d96c87",
  zai: "#2aa89b",
  "zai-coding-cn": "#2aa89b"
};

const FALLBACK_COLORS = ["#5b9cf6", "#8b7ae8", "#16a37f", "#e09152", "#d96c87", "#2aa89b"] as const;

function colorForProvider(providerId: string, idx: number): string {
  return PROVIDER_PALETTE[providerId] ?? FALLBACK_COLORS[idx % FALLBACK_COLORS.length]!;
}

function formatBurn(value: number): string {
  return uiText("约 {0} 个百分点", Number(value.toFixed(1)));
}

function formatSampleTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

interface StepChartProps {
  samples: readonly QuotaHistorySample[];
  days: 7 | 30;
  color: string;
  startDateLabel: string;
  endDateLabel: string;
}

const StepAreaChart = memo(function StepAreaChart({
  samples,
  days,
  color,
  startDateLabel,
  endDateLabel
}: StepChartProps) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const W = 680;
  const H = 104;
  const padL = 6;
  const padR = 6;
  const padT = 8;
  const padB = 6;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { nowMs, startMs } = useMemo(() => {
    const latest = samples.length > 0 ? Math.max(Date.now(), samples[samples.length - 1]!.ts) : Date.now();
    const d = new Date(latest);
    d.setHours(0, 0, 0, 0);
    const s = d.setDate(d.getDate() - days + 1);
    return { nowMs: Math.max(latest, s + 60_000), startMs: s };
  }, [samples, days]);

  const spanMs = Math.max(60_000, nowMs - startMs);
  const xForTs = useCallback(
    (ts: number) => padL + Math.max(0, Math.min(1, (ts - startMs) / spanMs)) * plotW,
    [startMs, spanMs, plotW]
  );
  const yForPct = useCallback(
    (pct: number) => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH,
    [plotH]
  );

  const points = useMemo(
    () =>
      samples.map((s) => ({
        ...s,
        x: xForTs(s.ts),
        y: yForPct(s.remainingPercent)
      })),
    [samples, xForTs, yForPct]
  );

  const { linePath, areaPath } = useMemo(() => {
    if (points.length === 0) return { linePath: "", areaPath: "" };
    const baselineY = padT + plotH;
    const lines: string[] = [];
    const areas: string[] = [];
    let start = points[0]!;
    let path = "";
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!;
      if (!path) {
        start = p;
        path = "M " + p.x.toFixed(1) + " " + p.y.toFixed(1);
      } else {
        path += " H " + p.x.toFixed(1) + " V " + p.y.toFixed(1);
      }
      const next = points[i + 1];
      if (next && !next.breakBefore) continue;
      const end = next ? p.x : padL + plotW;
      if (end > p.x) path += " H " + end.toFixed(1);
      lines.push(path);
      areas.push(path + " L " + end.toFixed(1) + " " + baselineY + " L " + start.x.toFixed(1) + " " + baselineY + " Z");
      path = "";
    }
    return { linePath: lines.join(" "), areaPath: areas.join(" ") };
  }, [points, padL, padT, plotW, plotH]);

  const activePoint = hoverIdx !== null ? points[hoverIdx] : null;

  const handleMouseMove = (e: MouseEvent) => {
    if (points.length === 0) return;
    const svg = e.currentTarget as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    // Find latest point with x <= relX (step-after semantics), or closest first point.
    let best = 0;
    for (let i = 0; i < points.length; i++) {
      if (points[i]!.x <= relX + 4) best = i;
      else break;
    }
    setHoverIdx(best);
  };

  return (
    <div class="qburn-chart-block">
      <div class="qburn-chart-wrap">
        <svg
          class="qburn-chart-svg"
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={uiText("剩余额度走势图")}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={color} stop-opacity="0.26" />
              <stop offset="100%" stop-color={color} stop-opacity="0.02" />
            </linearGradient>
          </defs>
          <line x1={padL} y1={padT} x2={W - padR} y2={padT} class="qburn-grid-line" />
          <line x1={padL} y1={padT + plotH / 2} x2={W - padR} y2={padT + plotH / 2} class="qburn-grid-line" />
          <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} class="qburn-grid-line" />

          {areaPath ? <path d={areaPath} fill={`url(#${gradId})`} /> : null}
          {linePath ? (
            <path d={linePath} fill="none" stroke={color} stroke-width="1.8" stroke-linejoin="round" />
          ) : null}

          {activePoint ? (
            <>
              <line
                x1={activePoint.x}
                y1={padT}
                x2={activePoint.x}
                y2={padT + plotH}
                stroke={color}
                stroke-width="1"
                stroke-dasharray="3 3"
                stroke-opacity="0.7"
              />
              <circle
                cx={activePoint.x}
                cy={activePoint.y}
                r="3.8"
                fill="var(--bg-surface)"
                stroke={color}
                stroke-width="2"
              />
            </>
          ) : points.length > 0 ? (
            <circle
              cx={points[points.length - 1]!.x}
              cy={points[points.length - 1]!.y}
              r="3"
              fill={color}
            />
          ) : null}
        </svg>

        {activePoint ? (
          <div class="qburn-hover-pill mono">
            <span>{formatSampleTime(activePoint.ts)}</span>
            <strong style={{ color }}>{uiText("剩余 {0}%", activePoint.remainingPercent.toFixed(1))}</strong>
          </div>
        ) : null}
      </div>

      <div class="qburn-chart-axis">
        <span class="mono">{startDateLabel}</span>
        <span>{uiText("{0} 天剩余走势", days)}</span>
        <span class="mono">{endDateLabel}</span>
      </div>
    </div>
  );
});

interface ProviderBurnCardProps {
  provider: QuotaHistoryProviderSeries;
  color: string;
  days: 7 | 30;
  defaultOpen: boolean;
}

const ProviderBurnCard = memo(function ProviderBurnCard({
  provider,
  color,
  days,
  defaultOpen
}: ProviderBurnCardProps) {
  const selectId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const [selectedWinId, setSelectedWinId] = useState(provider.defaultWindowId);
  const [showAllDays, setShowAllDays] = useState(false);

  useEffect(() => {
    if (!provider.windows.some((w) => w.windowId === selectedWinId)) {
      setSelectedWinId(provider.defaultWindowId);
    }
  }, [provider.defaultWindowId, provider.windows, selectedWinId]);

  const activeWindow: QuotaHistoryWindowSeries =
    provider.windows.find((w) => w.windowId === selectedWinId) ?? provider.windows[0]!;

  // 7-day micro sparkline bars (chronological: oldest -> today)
  const sparkDays = useMemo(() => activeWindow.daily.slice(0, 7).reverse(), [activeWindow.daily]);
  const sparkMax = useMemo(
    () => Math.max(5, ...sparkDays.map((d) => d.consumedPercent)),
    [sparkDays]
  );

  const visibleDays = useMemo(() => {
    if (days <= 7 || showAllDays) return activeWindow.daily;
    return activeWindow.daily.slice(0, 7);
  }, [activeWindow.daily, days, showAllDays]);

  const maxBarBurn = useMemo(
    () => Math.max(10, ...activeWindow.daily.map((d) => d.consumedPercent)),
    [activeWindow.daily]
  );

  const startDateLabel = activeWindow.daily[activeWindow.daily.length - 1]?.dateKey.slice(5) ?? "";
  const endDateLabel = activeWindow.daily[0]?.dateKey.slice(5) ?? "";
  const isColdStart = activeWindow.samples.length <= 1 && activeWindow.periodConsumedPercent === 0;

  return (
    <section class={`qburn-card${open ? " is-open" : ""}`}>
      <div
        class="qburn-card-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <div class="qburn-head-left">
          <span class="qburn-dot" style={{ background: color }} aria-hidden="true" />
          <span class="qburn-name">{provider.label}</span>
          {provider.plan ? <span class="mini-tag is-accent">{provider.plan}</span> : null}
          {activeWindow.currentRemainingPercent !== undefined ? (
            <span class="qburn-rem-tag mono">
              {uiText("剩余 {0}%", Math.round(activeWindow.currentRemainingPercent))}
            </span>
          ) : null}
        </div>

        <div class="qburn-head-right">
          <span class="qburn-today-val mono" style={activeWindow.todayConsumedPercent > 0 ? { color } : undefined}>
            {uiText("今日")} {activeWindow.daily[0]?.sampleCount ? formatBurn(activeWindow.todayConsumedPercent) : "—"}
          </span>
          <span class="qburn-spark" aria-hidden="true">
            {sparkDays.map((d) => {
              const hPct = d.consumedPercent > 0 ? Math.max(18, Math.round((d.consumedPercent / sparkMax) * 100)) : 12;
              return (
                <i
                  key={d.dateKey}
                  style={{
                    height: `${hPct}%`,
                    background: d.consumedPercent > 0 ? color : "var(--border-strong)",
                    opacity: !d.sampleCount ? 0 : d.consumedPercent > 0 ? 0.9 : 0.45
                  }}
                />
              );
            })}
          </span>
          <span class={`qburn-chevron${open ? " is-open" : ""}`} aria-hidden="true">
            <ChevronDownIcon size={14} />
          </span>
        </div>
      </div>

      {open ? (
        <div class="qburn-card-body">
          {provider.windows.length > 1 ? (
            <div class="qburn-win-bar">
              <Select
                id={selectId}
                label={uiText("选择配额窗口")}
                value={activeWindow.windowId}
                options={provider.windows.map((w) => ({
                  value: w.windowId,
                  label: serverText(w.windowLabel)
                }))}
                onChange={setSelectedWinId}
                className="studio-select-sm"
              />
              <span class="qburn-period-sum mono">
                {uiText("{0} 天累计消耗 {1}", days, formatBurn(activeWindow.periodConsumedPercent))}
                {activeWindow.resetCount > 0 ? ` · ${uiText("回升 ×{0}", activeWindow.resetCount)}` : ""}
              </span>
            </div>
          ) : (
            <div class="qburn-win-bar">
              <span class="qburn-win-single">{serverText(activeWindow.windowLabel)}</span>
              <span class="qburn-period-sum mono">
                {uiText("{0} 天累计消耗 {1}", days, formatBurn(activeWindow.periodConsumedPercent))}
                {activeWindow.resetCount > 0 ? ` · ${uiText("回升 ×{0}", activeWindow.resetCount)}` : ""}
              </span>
            </div>
          )}

          <StepAreaChart
            samples={activeWindow.samples}
            days={days}
            color={color}
            startDateLabel={startDateLabel}
            endDateLabel={endDateLabel}
          />

          <div class="qburn-daily-list">
            {visibleDays.map((day) => {
              const barPct =
                day.consumedPercent > 0
                  ? Math.max(3, Math.min(100, (day.consumedPercent / maxBarBurn) * 100))
                  : 0;
              return (
                <div key={day.dateKey} class="qburn-daily-row">
                  <span class={`qburn-day-label mono${day.label === "今天" ? " is-today" : ""}`}>
                    {day.label === "今天" ? uiText("今天") : day.label}
                  </span>
                  <div class="qburn-day-track" aria-hidden="true">
                    {barPct > 0 ? (
                      <div class="qburn-day-fill" style={{ width: `${barPct}%`, background: color }} />
                    ) : day.sampleCount ? (
                      <div class="qburn-day-zero" style={{ background: color }} />
                    ) : null}
                  </div>
                  <div class="qburn-day-right mono">
                    <span class={day.consumedPercent > 0 ? "is-nonzero" : "is-zero"}>
                      {day.sampleCount ? formatBurn(day.consumedPercent) : "—"}
                    </span>
                    {day.resetCount > 0 ? (
                      <span class="qburn-reset-tag">{uiText("回升 ×{0}", day.resetCount)}</span>
                    ) : null}
                  </div>
                  {day.parts && (
                    <small class="qburn-day-note">
                      {uiText("分段累计 {0} 个百分点", day.parts.join(" + "))}
                    </small>
                  )}
                  {!!day.unassigned && (
                    <small class="qburn-day-note">
                      {uiText("另有 {0} 个百分点跨日，未计入", day.unassigned)}
                    </small>
                  )}
                </div>
              );
            })}
          </div>

          {days > 7 && activeWindow.daily.length > 7 ? (
            <div class="qburn-more-row">
              <button
                type="button"
                class="btn-ghost-xs"
                onClick={() => setShowAllDays((v) => !v)}
              >
                {showAllDays ? uiText("仅看近 7 天") : uiText("展开全部 {0} 天", activeWindow.daily.length)}
              </button>
            </div>
          ) : null}

          {isColdStart ? (
            <p class="qburn-cold-note">
              {uiText("已记录首个本机实时锚点；后台每 15 分钟及每轮对话结束后会自动增量采样，逐步生成完整的剩余曲线与每日消耗明细。")}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
});

interface QuotaBurnViewProps {
  active?: boolean;
}

export function QuotaBurnView({ active = true }: QuotaBurnViewProps) {
  const [days, setDays] = useState<7 | 30>(7);
  const [result, setResult] = useState<QuotaHistoryPayload | null>(null);
  const data = result?.days === days ? result : null;
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (targetDays: 7 | 30, refresh = false) => {
    pending.current?.abort();
    const ctrl = new AbortController();
    pending.current = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), QUOTA_REQUEST_TIMEOUT_MS);
    setLoading(true);
    setError("");
    try {
      const payload = await fetchQuotaHistory(targetDays, refresh, ctrl.signal);
      if (pending.current !== ctrl) return;
      if (ctrl.signal.aborted || payload?.days !== targetDays || !Array.isArray(payload.providers)) {
        throw new Error(uiText("读取订阅额度消耗历史失败"));
      }
      setResult(payload);
    } catch (err) {
      if (pending.current === ctrl) {
        setError(!ctrl.signal.aborted && err instanceof Error ? err.message : uiText("读取订阅额度消耗历史失败"));
      }
    } finally {
      window.clearTimeout(timer);
      if (pending.current === ctrl) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load(days);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [active, days, load]);

  const providers = data?.providers ?? [];

  return (
    <div class="qburn-view">
      <div class="qburn-toolbar">
        <div class="usage-segmented" role="tablist" aria-label={uiText("额度历史周期")}>
          {([7, 30] as const).map((d) => (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={days === d}
              class={`usage-seg-btn${days === d ? " is-active" : ""}`}
              onClick={() => setDays(d)}
            >
              {uiText("近 {0} 天", d)}
            </button>
          ))}
        </div>

        <button
          type="button"
          class="btn-secondary"
          disabled={loading}
          onClick={() => void load(days, true)}
        >
          <RefreshIcon size={13} class={loading ? "spin-icon" : ""} />
          <span>{loading ? uiText("采样中…") : uiText("立即刷新")}</span>
        </button>
      </div>

      {error ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{error}</span>
          <button type="button" class="btn-secondary" onClick={() => void load(days, true)}>
            {uiText("重试")}
          </button>
        </div>
      ) : null}

      {!data && error ? null : !data ? (
        <div class="usage-empty" role="status">
          <p class="usage-empty-title">{uiText("正在读取本机订阅额度历史…")}</p>
        </div>
      ) : providers.length === 0 ? (
        <div class="usage-empty">
          <BarChartIcon size={22} />
          <p class="usage-empty-title">{uiText("暂无可追踪的订阅额度记录")}</p>
          <p class="usage-empty-sub">
            {uiText("已登录 OpenAI Codex、Magpie 网关（含 Qoder / Antigravity / Codex）、Qoder ACP、Kimi 等带百分比额度的订阅后，服务会在后台自动记录本机每日消耗走势。")}
          </p>
        </div>
      ) : (
        <div class="qburn-card-list">
          {providers.map((prov, idx) => (
            <ProviderBurnCard
              key={prov.providerId}
              provider={prov}
              color={colorForProvider(prov.providerId, idx)}
              days={days}
              defaultOpen={idx < 2}
            />
          ))}
        </div>
      )}

      <p class="qburn-footer-note">
        {uiText("仅累计同一周期内采样到的下降。回升不抵扣消耗，短时波动可能影响估算。切换周期和无法归属的跨日变化不计入。横线表示当天没有有效采样。")}
      </p>
    </div>
  );
}
