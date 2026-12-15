import { useEffect, useMemo, useState } from "preact/hooks";
import type {
  UsageAnalyticsPayload,
  UsageAnalyticsRange,
  UsageModelBreakdown,
  UsageProviderBreakdown
} from "@shared/types";
import { chartCursor } from "./usage-chart";
import { useUsageQuery } from "./use-usage-query";
import { fetchUsageAnalytics } from "../../lib/api";
import { uiText } from "../../lib/i18n";
import { BarChartIcon, RefreshIcon } from "../Icons";
import { QuotaBurnView } from "./QuotaBurnView";
import "../../styles/usage.css";

interface UsagePanelProps {
  active?: boolean;
}

const RANGE_OPTIONS: ReadonlyArray<{ id: UsageAnalyticsRange; label: string }> = [
  { id: "today", label: "今天" },
  { id: "7d", label: "近 7 天" },
  { id: "30d", label: "近 30 天" },
  { id: "all", label: "全部" }
];

const PROVIDER_COLORS = [
  "var(--accent)",
  "#5b8def",
  "#e09152",
  "#8d7ae6",
  "#4ca982",
  "#d96c87"
] as const;

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 100_000_000 ? 0 : 1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(tokens));
}

function formatLatency(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function formatCost(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "";
  if (cost < 0.0001) return "<$0.0001";
  if (cost >= 1) return `$${cost.toFixed(2)}`;
  if (cost >= 0.01) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(4)}`;
}

function FollowUpComparison({groups}: {groups: NonNullable<UsageAnalyticsPayload["followUps"]>}) {
  return <details class="usage-follow-ups">
    <summary>{uiText("连续调用的缓存命中率")}</summary>
    <div class="usage-follow-grid">
      {(["same","switched"] as const).map(key => {
        const group = groups[key];
        const rate = group.inputTokens ? group.cacheReadTokens * 100 / group.inputTokens : undefined;
        return <div class="usage-follow-group" key={key}>
          <div class="usage-card-head">
            <strong>{key === "same" ? uiText("沿用模型") : uiText("切换模型后")}</strong>
            {rate !== undefined && <b>{rate.toFixed(1)}%</b>}
          </div>
          {rate === undefined ? <span>{uiText("所选时间内暂无可比较的记录")}</span> : <>
            {group.calls < 5 && <small>{uiText("样本较少，仅供参考")}</small>}
            <div class="usage-follow-track" aria-hidden="true"><div style={{width:rate+"%"}} /></div>
            <span>{uiText("{0} 次调用 · 读取缓存 {1} / 总输入 {2}",group.calls,
              formatCompactTokens(group.cacheReadTokens),formatCompactTokens(group.inputTokens))}</span>
            {group.timedCalls > 0 && <span>{uiText("平均首字延迟 {0}（{1} 次）",
              formatLatency(group.totalTtftMs / group.timedCalls),group.timedCalls)}</span>}
            {group.pricedCalls > 0 && <span>{uiText("平均估算费用 {0}（{1} 次）",
              formatCost(group.estimatedCost / group.pricedCalls),group.pricedCalls)}</span>}
          </>}
        </div>;
      })}
    </div>
    <p>{uiText("仅比较同一分支内间隔不超过 5 分钟、输入记录完整的相邻调用。按后一次的总输入加权，含缓存写入。任务内容和间隔也会影响结果。费用只统计有正额估算的调用，实际扣费以账单为准。")}</p>
  </details>;
}

async function readUsage(range: UsageAnalyticsRange, _refresh: boolean, signal: AbortSignal): Promise<UsageAnalyticsPayload> {
  const payload = await fetchUsageAnalytics(range, signal);
  if (payload?.range !== range || !Number.isFinite(payload.summary?.calls) ||
      ![payload.timeline, payload.hourly, payload.byProvider, payload.byModel].every(Array.isArray)) {
    throw new Error(uiText("读取用量统计失败"));
  }
  return payload;
}

export function UsagePanel({ active = true }: UsagePanelProps) {
  const [subView, setSubView] = useState<"tokens" | "quotas">("tokens");
  const [range, setRange] = useState<UsageAnalyticsRange>("7d");
  const { data, loading, error, refresh } = useUsageQuery(
    active && subView === "tokens", range, readUsage, uiText("读取用量统计失败")
  );
  const [trendMetric, setTrendMetric] = useState<"tokens" | "calls">("tokens");
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null);
  const [hoveredProviderIdx, setHoveredProviderIdx] = useState<number | null>(null);
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);
  const [modelSort, setModelSort] = useState<"tokens" | "calls" | "tps">("tokens");
  const [showAllModels, setShowAllModels] = useState(false);

  useEffect(() => {
    setHoveredBucketIdx(null);
    setHoveredProviderIdx(null);
    setHoveredHour(null);
  }, [data]);

  const donutSlices = useMemo(() => {
    if (!data || data.byProvider.length === 0) return [];
    const top = data.byProvider.slice(0, 5);
    const rest = data.byProvider.slice(5);
    const items: UsageProviderBreakdown[] = [...top];
    if (rest.length > 0) {
      const restTokens = rest.reduce((acc, p) => acc + p.totalTokens, 0);
      const restCalls = rest.reduce((acc, p) => acc + p.calls, 0);
      const restShare = Math.round(rest.reduce((acc, p) => acc + p.sharePercent, 0) * 10) / 10;
      items.push({
        id: "__other__",
        label: uiText("其他"),
        totalTokens: restTokens,
        inputTokens: rest.reduce((acc, p) => acc + p.inputTokens, 0),
        outputTokens: rest.reduce((acc, p) => acc + p.outputTokens, 0),
        cacheReadTokens: rest.reduce((acc, p) => acc + p.cacheReadTokens, 0),
        calls: restCalls,
        sharePercent: restShare
      });
    }
    const sumMetric = items.reduce((acc, p) => acc + (p.totalTokens > 0 ? p.totalTokens : p.calls), 0);
    let offset = 0;
    return items.map((item, idx) => {
      const weight = item.totalTokens > 0 ? item.totalTokens : item.calls;
      const fraction = sumMetric > 0 ? weight / sumMetric : 0;
      const start = offset;
      offset += fraction;
      return {
        ...item,
        color: PROVIDER_COLORS[idx % PROVIDER_COLORS.length]!,
        fraction,
        start
      };
    });
  }, [data]);

  const sortedModels = useMemo<UsageModelBreakdown[]>(() => {
    if (!data) return [];
    const list = [...data.byModel];
    if (modelSort === "calls") {
      list.sort((a, b) => b.calls - a.calls || b.totalTokens - a.totalTokens);
    } else if (modelSort === "tps") {
      list.sort((a, b) => (b.avgTps ?? -1) - (a.avgTps ?? -1) || b.totalTokens - a.totalTokens);
    } else {
      list.sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls);
    }
    return list;
  }, [data, modelSort]);

  const visibleModels = showAllModels ? sortedModels : sortedModels.slice(0, 8);
  const maxModelTokens = useMemo(
    () => sortedModels.reduce((max, m) => Math.max(max, m.totalTokens), 0),
    [sortedModels]
  );

  const peakHour = useMemo(() => {
    if (!data) return null;
    let best = data.hourly[0];
    for (const h of data.hourly) {
      if (!best || h.tokens > best.tokens || (h.tokens === best.tokens && h.calls > best.calls)) {
        best = h;
      }
    }
    return best && (best.tokens > 0 || best.calls > 0) ? best : null;
  }, [data]);

  const maxHourVal = useMemo(() => {
    if (!data) return 0;
    return data.hourly.reduce((max, h) => Math.max(max, h.tokens > 0 ? h.tokens : h.calls), 0);
  }, [data]);

  // Trend SVG geometry
  const timeline = data?.timeline ?? [];
  const chartW = 540;
  const chartH = 186;
  const padL = 42;
  const padR = 10;
  const padT = 12;
  const padB = 26;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const maxTrendValue = useMemo(() => {
    let m = 0;
    for (const b of timeline) {
      const v = trendMetric === "tokens" ? b.totalTokens : b.calls;
      if (v > m) m = v;
    }
    return m;
  }, [timeline, trendMetric]);
  const yMax = maxTrendValue > 0 ? maxTrendValue : 1;
  const xTickStep = timeline.length <= 8 ? 1 : timeline.length <= 16 ? 2 : Math.ceil(timeline.length / 7);
  const activeBucket = hoveredBucketIdx !== null ? timeline[hoveredBucketIdx] : undefined;

  const bucketDetail = activeBucket && (trendMetric === "tokens"
    ? uiText("{0} · 总计 {1}（输出 {2} / 输入 {3} / 缓存 {4}）", activeBucket.label,
        formatCompactTokens(activeBucket.totalTokens), formatCompactTokens(activeBucket.outputTokens),
        formatCompactTokens(activeBucket.inputTokens), formatCompactTokens(activeBucket.cacheReadTokens))
    : uiText("{0} · {1} 次调用", activeBucket.label, activeBucket.calls));

  // Donut SVG geometry
  const donutRadius = 56;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const activeSlice =
    hoveredProviderIdx !== null ? donutSlices[hoveredProviderIdx] : donutSlices[0];

  const summary = data?.summary;
  const hasAnyActivity = Boolean(summary && summary.calls > 0);
  const hoveredHourData = hoveredHour !== null && data ? data.hourly[hoveredHour] : undefined;

  return (
    <div class="cfg-panel-inner usage-panel">
      {/* Dual-view switcher: Token Analytics vs Subscription Quota Burn */}
      <div class="usage-view-tabs" role="tablist" aria-label={uiText("用量统计视图")}>
        <button
          type="button"
          role="tab"
          aria-selected={subView === "tokens"}
          class={`usage-view-tab${subView === "tokens" ? " is-active" : ""}`}
          onClick={() => setSubView("tokens")}
        >
          {uiText("模型与 Token")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subView === "quotas"}
          class={`usage-view-tab${subView === "quotas" ? " is-active" : ""}`}
          onClick={() => setSubView("quotas")}
        >
          {uiText("订阅额度消耗")}
        </button>
      </div>

      {subView === "quotas" ? (
        <QuotaBurnView active={active && subView === "quotas"} />
      ) : (
        <>
          {error ? (
            <div class="cfg-banner is-danger" role="alert">
              <span>{error}</span>
              <button type="button" class="btn-secondary" onClick={refresh}>
                {uiText("重试")}
              </button>
            </div>
          ) : null}

          {/* Top filter bar */}
          <div class="usage-toolbar">
            <div class="usage-segmented" role="tablist" aria-label={uiText("统计时间范围")}>
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={range === opt.id}
                  class={`usage-seg-btn${range === opt.id ? " is-active" : ""}`}
                  onClick={() => setRange(opt.id)}
                >
                  {uiText(opt.label)}
                </button>
              ))}
            </div>
            <button
              type="button"
              class="btn-secondary"
              disabled={loading}
              onClick={refresh}
            >
              <RefreshIcon size={13} />
              <span>{loading ? uiText("统计中…") : uiText("刷新统计")}</span>
            </button>
          </div>

      {!data && error ? null : !data ? (
        <div class="usage-empty" role="status">
          <p class="usage-empty-title">{uiText("正在整理本机用量记录…")}</p>
        </div>
      ) : !hasAnyActivity ? (
        <div class="usage-empty">
          <BarChartIcon size={22} />
          <p class="usage-empty-title">{uiText("该时间范围内暂无模型用量记录")}</p>
          <p class="usage-empty-sub">
            {uiText("完成对话后，Pi Studio 会直接从本机 Pi 原生会话中统计 Token、缓存命中率与生成速度。")}
          </p>
        </div>
      ) : (
        <>
          {/* Layer 1: 4 clean KPI cards */}
          <div class="usage-kpi-grid">
            <article class="usage-kpi-card">
              <span class="usage-kpi-label">{uiText("总 Token 用量")}</span>
              <strong class="usage-kpi-value">{formatCompactTokens(summary!.totalTokens)}</strong>
              <span class="usage-kpi-sub">
                {uiText(
                  "输入 {0} · 输出 {1}",
                  formatCompactTokens(summary!.inputTokens + summary!.cacheReadTokens + summary!.cacheWriteTokens),
                  formatCompactTokens(summary!.outputTokens)
                )}
              </span>
            </article>

            <article class="usage-kpi-card">
              <span class="usage-kpi-label">{uiText("缓存命中率")}</span>
              <strong class="usage-kpi-value is-accent">
                {summary!.cacheHitRate !== undefined ? `${summary!.cacheHitRate.toFixed(1)}%` : "—"}
              </strong>
              <span class="usage-kpi-sub">
                {summary!.cacheReadTokens > 0
                  ? summary!.cacheWriteTokens > 0
                    ? uiText(
                        "缓存读 {0} · 写 {1}",
                        formatCompactTokens(summary!.cacheReadTokens),
                        formatCompactTokens(summary!.cacheWriteTokens)
                      )
                    : uiText("缓存读取 {0} Tokens", formatCompactTokens(summary!.cacheReadTokens))
                  : summary!.cacheWriteTokens > 0
                    ? uiText("缓存写入 {0} Tokens", formatCompactTokens(summary!.cacheWriteTokens))
                    : uiText("暂无缓存命中记录")}
              </span>
            </article>

            <article class="usage-kpi-card">
              <span class="usage-kpi-label">{uiText("模型调用")}</span>
              <strong class="usage-kpi-value">{summary!.calls.toLocaleString()}</strong>
              <span class="usage-kpi-sub">
                {uiText("覆盖 {0} 个会话", summary!.sessions)}
              </span>
            </article>

            <article class="usage-kpi-card">
              <span class="usage-kpi-label">
                {summary!.avgTps !== undefined
                  ? uiText("平均生成速度")
                  : summary!.totalCost > 0
                    ? uiText("估算费用")
                    : uiText("平均生成速度")}
              </span>
              <strong class="usage-kpi-value">
                {summary!.avgTps !== undefined
                  ? `${summary!.avgTps.toFixed(1)} tok/s`
                  : summary!.totalCost > 0
                    ? formatCost(summary!.totalCost)
                    : "—"}
              </strong>
              <span class="usage-kpi-sub">
                {summary!.avgTps !== undefined
                  ? summary!.avgTtftMs !== undefined
                    ? uiText("平均首字延迟 {0}", formatLatency(summary!.avgTtftMs))
                    : uiText("基于 {0} 次带计时调用", summary!.timedCalls)
                  : summary!.totalCost > 0 ? uiText("Pi 记录的估算值，实际扣费以账单为准") : uiText("来自 Pi 原生会话计时")}
              </span>
            </article>
          </div>

          {data?.followUps && <FollowUpComparison groups={data.followUps} />}

          {/* Layer 2: Trend Bar Chart + Provider Donut */}
          <div class="usage-charts-grid">
            <section class="usage-card" aria-label={uiText("用量趋势")}>
              <div class="usage-card-head">
                <div>
                  <h3 class="usage-card-title">
                    {data!.granularity === "hour" ? uiText("今日分时趋势") : uiText("每日用量趋势")}
                  </h3>
                </div>
                <div class="usage-segmented usage-seg-sm">
                  <button
                    type="button"
                    class={`usage-seg-btn${trendMetric === "tokens" ? " is-active" : ""}`}
                    onClick={() => setTrendMetric("tokens")}
                  >
                    Tokens
                  </button>
                  <button
                    type="button"
                    class={`usage-seg-btn${trendMetric === "calls" ? " is-active" : ""}`}
                    onClick={() => setTrendMetric("calls")}
                  >
                    {uiText("调用次数")}
                  </button>
                </div>
              </div>

              <div class="usage-trend-legend">
                {trendMetric === "tokens" ? (
                  <div class="usage-legend-dots">
                    <span class="usage-legend-item">
                      <span class="usage-dot is-output" />
                      {uiText("输出")}
                    </span>
                    <span class="usage-legend-item">
                      <span class="usage-dot is-input" />
                      {uiText("新输入")}
                    </span>
                    <span class="usage-legend-item">
                      <span class="usage-dot is-cache" />
                      {uiText("缓存读取")}
                    </span>
                  </div>
                ) : (
                  <div class="usage-legend-dots">
                    <span class="usage-legend-item">
                      <span class="usage-dot is-output" />
                      {uiText("调用次数")}
                    </span>
                  </div>
                )}

                <span class="usage-hover-readout">
                  {bucketDetail ?? uiText("点按或用方向键查看明细")}
                </span>
              </div>

              <div class="usage-chart-wrap">
                <svg
                  class="usage-svg"
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  {...chartCursor(timeline.length, hoveredBucketIdx, setHoveredBucketIdx, bucketDetail)}
                  aria-label={uiText("模型用量趋势柱状图")}
                >
                  {[0, 0.5, 1].map((ratio) => {
                    const y = padT + plotH * (1 - ratio);
                    const tickVal = yMax * ratio;
                    return (
                      <g key={ratio}>
                        <line x1={padL} y1={y} x2={chartW - padR} y2={y} class="usage-grid-line" />
                        <text x={padL - 6} y={y + 3} text-anchor="end" class="usage-axis-label">
                          {trendMetric === "tokens" ? formatCompactTokens(tickVal) : Math.round(tickVal)}
                        </text>
                      </g>
                    );
                  })}

                  {timeline.map((bucket, idx) => {
                    const stepW = timeline.length > 0 ? plotW / timeline.length : plotW;
                    const barW = Math.max(4, Math.min(26, stepW * 0.62));
                    const cx = padL + idx * stepW + stepW / 2;
                    const x = cx - barW / 2;
                    const isHovered = hoveredBucketIdx === idx;
                    const dimOthers = hoveredBucketIdx !== null && !isHovered;

                    if (trendMetric === "calls") {
                      const h = bucket.calls > 0 ? Math.max(2, (bucket.calls / yMax) * plotH) : 0;
                      const y = padT + plotH - h;
                      return (
                        <g
                          key={bucket.key}
                          class="usage-bar-hit"
                          opacity={dimOthers ? 0.35 : 1}
                          onMouseEnter={() => setHoveredBucketIdx(idx)}
                          onClick={() => setHoveredBucketIdx(idx)}
                        >
                          <rect x={padL + idx * stepW} y={padT} width={stepW} height={plotH} fill="transparent" />
                          {h > 0 ? <rect x={x} y={y} width={barW} height={h} rx={3} fill="var(--accent)" /> : null}
                          {idx % xTickStep === 0 || idx === timeline.length - 1 ? (
                            <text x={cx} y={chartH - 7} text-anchor="middle" class="usage-axis-label">
                              {bucket.label}
                            </text>
                          ) : null}
                        </g>
                      );
                    }

                    const totalH = bucket.totalTokens > 0 ? Math.max(2, (bucket.totalTokens / yMax) * plotH) : 0;
                    const denom = bucket.outputTokens + bucket.inputTokens + bucket.cacheReadTokens || 1;
                    const cacheH = (bucket.cacheReadTokens / denom) * totalH;
                    const inputH = (bucket.inputTokens / denom) * totalH;
                    const outputH = Math.max(0, totalH - cacheH - inputH);

                    const baseY = padT + plotH;
                    const cacheY = baseY - cacheH;
                    const inputY = cacheY - inputH;
                    const outputY = inputY - outputH;

                    return (
                      <g
                        key={bucket.key}
                        class="usage-bar-hit"
                        opacity={dimOthers ? 0.35 : 1}
                        onMouseEnter={() => setHoveredBucketIdx(idx)}
                        onClick={() => setHoveredBucketIdx(idx)}
                      >
                        <rect x={padL + idx * stepW} y={padT} width={stepW} height={plotH} fill="transparent" />
                        {cacheH > 0 ? (
                          <rect
                            x={x}
                            y={cacheY}
                            width={barW}
                            height={cacheH}
                            rx={inputH === 0 && outputH === 0 ? 3 : 0}
                            fill="color-mix(in oklab, var(--accent) 30%, var(--line-strong))"
                          />
                        ) : null}
                        {inputH > 0 ? (
                          <rect
                            x={x}
                            y={inputY}
                            width={barW}
                            height={inputH}
                            rx={outputH === 0 ? 3 : 0}
                            fill="#5b8def"
                          />
                        ) : null}
                        {outputH > 0 ? (
                          <rect x={x} y={outputY} width={barW} height={outputH} rx={3} fill="var(--accent)" />
                        ) : null}
                        {idx % xTickStep === 0 || idx === timeline.length - 1 ? (
                          <text x={cx} y={chartH - 7} text-anchor="middle" class="usage-axis-label">
                            {bucket.label}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </section>

            {/* Provider Share Donut */}
            <section class="usage-card" aria-label={uiText("供应商占比")}>
              <div class="usage-card-head">
                <h3 class="usage-card-title">{uiText("供应商占比")}</h3>
                <span class="usage-card-sub">{uiText("{0} 个来源", data!.byProvider.length)}</span>
              </div>

              <div class="usage-donut-layout">
                <div class="usage-donut-ring">
                  <svg width="156" height="156" viewBox="0 0 156 156" role="img" aria-label={uiText("供应商占比环形图")}>
                    <circle
                      cx="78"
                      cy="78"
                      r={donutRadius}
                      fill="none"
                      stroke="var(--surface)"
                      stroke-width="18"
                    />
                    {donutSlices.map((slice, idx) => {
                      const dash = Math.max(1.5, slice.fraction * donutCircumference);
                      const gap = Math.max(0, donutCircumference - dash);
                      const isActive = hoveredProviderIdx === idx;
                      const dim = hoveredProviderIdx !== null && !isActive;
                      return (
                        <circle
                          key={slice.id}
                          cx="78"
                          cy="78"
                          r={donutRadius}
                          fill="none"
                          stroke={slice.color}
                          stroke-width={isActive ? 21 : 18}
                          stroke-dasharray={`${dash} ${gap}`}
                          stroke-dashoffset={-slice.start * donutCircumference}
                          transform="rotate(-90 78 78)"
                          opacity={dim ? 0.35 : 1}
                          style={{ cursor: "pointer", transition: "stroke-width 0.14s ease, opacity 0.14s ease" }}
                          onClick={() => setHoveredProviderIdx(idx)}
                          onMouseEnter={() => setHoveredProviderIdx(idx)}
                          onMouseLeave={() => setHoveredProviderIdx(null)}
                        />
                      );
                    })}
                  </svg>
                  <div class="usage-donut-center">
                    <span class="usage-donut-pct">
                      {activeSlice ? `${activeSlice.sharePercent.toFixed(activeSlice.sharePercent >= 10 ? 0 : 1)}%` : "0%"}
                    </span>
                    <span class="usage-donut-name" title={activeSlice?.label}>
                      {activeSlice?.label ?? ""}
                    </span>
                  </div>
                </div>

                <div class="usage-provider-list">
                  {donutSlices.map((slice, idx) => (
                    <button type="button"
                      onClick={() => setHoveredProviderIdx(idx)}
                      onFocus={() => setHoveredProviderIdx(idx)}
                      onBlur={() => setHoveredProviderIdx(null)}
                      key={slice.id}
                      class={`usage-provider-row${hoveredProviderIdx === idx ? " is-active" : ""}`}
                      onMouseEnter={() => setHoveredProviderIdx(idx)}
                      onMouseLeave={() => setHoveredProviderIdx(null)}
                    >
                      <span class="usage-provider-left">
                        <span class="usage-dot" style={{ background: slice.color }} />
                        <span class="usage-provider-label" title={slice.label}>{slice.label}</span>
                      </span>
                      <span class="usage-provider-right">
                        <span class="usage-provider-tokens">{formatCompactTokens(slice.totalTokens)}</span>
                        <span class="usage-provider-share">{slice.sharePercent.toFixed(1)}%</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* Layer 3: Compact 24h Activity Rhythm */}
          <section class="usage-card" aria-label={uiText("24 小时活跃节奏")}>
            <div class="usage-card-head">
              <h3 class="usage-card-title">{uiText("24 小时活跃节奏")}</h3>
              <span class="usage-card-sub">
                {hoveredHourData
                  ? uiText(
                      "{0}:00–{1}:00 · {2} Tokens · {3} 次调用",
                      String(hoveredHourData.hour).padStart(2, "0"),
                      String((hoveredHourData.hour + 1) % 24).padStart(2, "0"),
                      formatCompactTokens(hoveredHourData.tokens),
                      hoveredHourData.calls
                    )
                  : peakHour
                    ? uiText(
                        "最活跃时段 {0}:00–{1}:00",
                        String(peakHour.hour).padStart(2, "0"),
                        String((peakHour.hour + 1) % 24).padStart(2, "0")
                      )
                    : ""}
              </span>
            </div>
            <div class="usage-hourly-bars" aria-label={uiText("24 小时活跃节奏")}
              {...chartCursor(data.hourly.length, hoveredHour, setHoveredHour, hoveredHourData
                ? uiText("{0} · {1} 次调用", hoveredHourData.hour + ":00 · " + formatCompactTokens(hoveredHourData.tokens) + " Tokens", hoveredHourData.calls)
                : undefined)}>
              {data!.hourly.map((bucket) => {
                const value = bucket.tokens > 0 ? bucket.tokens : bucket.calls;
                const heightPct = maxHourVal > 0 && value > 0 ? Math.max(10, Math.round((value / maxHourVal) * 100)) : 5;
                const isPeak = peakHour?.hour === bucket.hour;
                return (
                  <div
                    key={bucket.hour}
                    class={`usage-hour-col${hoveredHour === bucket.hour ? " is-selected" : ""}`}
                    onClick={() => setHoveredHour(bucket.hour)}
                    onMouseEnter={() => setHoveredHour(bucket.hour)}
                  >
                    <div
                      class={`usage-hour-bar${isPeak ? " is-peak" : ""}`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
            <div class="usage-hourly-ticks" aria-hidden="true">
              <span>00:00</span>
              <span>06:00</span>
              <span>12:00</span>
              <span>18:00</span>
              <span>23:00</span>
            </div>
          </section>

          {/* Layer 4: Top Models Comparison */}
          <section class="usage-card" aria-label={uiText("模型使用排行")}>
            <div class="usage-card-head">
              <div>
                <h3 class="usage-card-title">{uiText("模型使用排行")}</h3>
              </div>
              <div class="usage-segmented usage-seg-sm">
                <button
                  type="button"
                  class={`usage-seg-btn${modelSort === "tokens" ? " is-active" : ""}`}
                  onClick={() => setModelSort("tokens")}
                >
                  {uiText("按用量")}
                </button>
                <button
                  type="button"
                  class={`usage-seg-btn${modelSort === "calls" ? " is-active" : ""}`}
                  onClick={() => setModelSort("calls")}
                >
                  {uiText("按次数")}
                </button>
                <button
                  type="button"
                  class={`usage-seg-btn${modelSort === "tps" ? " is-active" : ""}`}
                  onClick={() => setModelSort("tps")}
                >
                  {uiText("按速度")}
                </button>
              </div>
            </div>

            <div class="usage-model-list">
              {visibleModels.map((m, idx) => {
                const totalWidthPct = maxModelTokens > 0 && m.totalTokens > 0 ? Math.max(2, (m.totalTokens / maxModelTokens) * 100) : 0;
                const denom = m.outputTokens + m.inputTokens + m.cacheReadTokens || 1;
                const outPct = (m.outputTokens / denom) * totalWidthPct;
                const inPct = (m.inputTokens / denom) * totalWidthPct;
                const cachePct = Math.max(0, totalWidthPct - outPct - inPct);

                return (
                  <div key={m.key} class="usage-model-row">
                    <div class="usage-model-top">
                      <div class="usage-model-identity">
                        <span class="usage-model-rank">{idx + 1}</span>
                        <span class="usage-model-name" title={m.modelId}>{m.modelName}</span>
                        <code class="cfg-key-chip">{m.providerLabel}</code>
                      </div>
                      <div class="usage-model-metrics">
                        <span class="usage-metric-primary">
                          {m.totalTokens > 0 ? `${formatCompactTokens(m.totalTokens)} tok` : uiText("{0} 次（未上报 Token）", m.calls)}
                        </span>
                        {m.totalTokens > 0 ? (
                          <span class="usage-metric-chip">{uiText("{0} 次", m.calls)}</span>
                        ) : null}
                        {m.cacheHitRate !== undefined && m.cacheReadTokens > 0 ? (
                          <span class="usage-metric-chip">{uiText("缓存 {0}%", m.cacheHitRate.toFixed(0))}</span>
                        ) : null}
                        {m.avgTps !== undefined ? (
                          <span class="usage-metric-tps">{m.avgTps.toFixed(1)} tok/s</span>
                        ) : null}
                      </div>
                    </div>
                    {totalWidthPct > 0 ? (
                      <div class="usage-model-bar-track" aria-hidden="true">
                        {outPct > 0 ? <div class="usage-model-bar-output" style={{ width: `${outPct}%` }} /> : null}
                        {inPct > 0 ? <div class="usage-model-bar-input" style={{ width: `${inPct}%` }} /> : null}
                        {cachePct > 0 ? <div class="usage-model-bar-cache" style={{ width: `${cachePct}%` }} /> : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {sortedModels.length > 8 ? (
              <div>
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => setShowAllModels((v) => !v)}
                >
                  {showAllModels ? uiText("收起列表") : uiText("展开全部 {0} 个模型", sortedModels.length)}
                </button>
              </div>
            ) : null}
          </section>

          <p class="usage-footnote">
            {summary!.unmeteredCalls > 0
              ? uiText(
                  "数据来自本机 Pi 原生会话记录（~/.pi/agent/sessions）。其中 {0} 次调用未返回 Token 统计（如部分 ACP 模式），已计入调用次数但不估算 Token。",
                  summary!.unmeteredCalls
                )
              : uiText("数据来自本机 Pi 原生会话记录（~/.pi/agent/sessions），按文件变更增量缓存，仅在打开本页时统计。")}
          </p>
        </>
      )}
        </>
      )}
    </div>
  );
}
