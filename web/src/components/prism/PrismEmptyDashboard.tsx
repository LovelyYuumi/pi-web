import { useEffect, useMemo, useState } from "preact/hooks";
import type { UsageAnalyticsPayload, UsageAnalyticsRange } from "@shared/types";
import { fetchUsageAnalytics } from "../../lib/api";
import { uiText } from "../../lib/i18n";
import { SparklesIcon } from "../Icons";

interface PrismEmptyDashboardProps {
  title?: string;
  onOpenUsageAnalytics?: () => void;
}

const CACHE_TTL_MS = 45_000;
const COLLAPSE_KEY = "pi-studio-prism-dash-collapsed:v1";
const analyticsCache = new Map<UsageAnalyticsRange, { data: UsageAnalyticsPayload; fetchedAt: number }>();

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function PrismEmptyDashboard({ title, onOpenUsageAnalytics }: PrismEmptyDashboardProps) {
  const [range, setRange] = useState<UsageAnalyticsRange>("30d");
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [dataEntry, setDataEntry] = useState<{ range: UsageAnalyticsRange; payload: UsageAnalyticsPayload } | null>(() => {
    const cached = analyticsCache.get("30d");
    return cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS ? { range: "30d", payload: cached.data } : null;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [retrySeq, setRetrySeq] = useState(0);

  useEffect(() => {
    if (collapsed) return;
    setError(false);
    const cached = analyticsCache.get(range);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
      setDataEntry({ range, payload: cached.data });
      setLoading(false);
      return;
    }
    setLoading(true);
    const ctrl = new AbortController();
    void fetchUsageAnalytics(range, ctrl.signal)
      .then((res) => {
        if (ctrl.signal.aborted) return;
        analyticsCache.set(range, { data: res, fetchedAt: Date.now() });
        setDataEntry({ range, payload: res });
        setLoading(false);
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setLoading(false);
        setError(true);
      });
    return () => ctrl.abort();
  }, [range, collapsed, retrySeq]);

  const data = dataEntry && dataEntry.range === range ? dataEntry.payload : null;

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        sessionStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage error
      }
      return next;
    });
  };

  const heatmapCells = useMemo(() => {
    const timeline = data?.timeline ?? [];
    const maxTokens = timeline.reduce((m, b) => Math.max(m, b.totalTokens), 0);
    const slice = timeline.slice(-30);
    const padCount = Math.max(0, 30 - slice.length);
    const cells: Array<{ key: string; level: number; tip: string }> = [];
    for (let i = 0; i < padCount; i++) {
      cells.push({ key: `pad-${i}`, level: 0, tip: "" });
    }
    for (const bucket of slice) {
      let level = 0;
      if (bucket.totalTokens > 0 && maxTokens > 0) {
        const r = bucket.totalTokens / maxTokens;
        level = r >= 0.72 ? 4 : r >= 0.4 ? 3 : r >= 0.16 ? 2 : 1;
      }
      cells.push({
        key: bucket.key,
        level,
        tip: `${bucket.label} · ${formatCompactTokens(bucket.totalTokens)} tokens · ${bucket.calls} ${uiText("次")}`
      });
    }
    return cells;
  }, [data]);

  const topModelName = data?.byModel[0]?.modelName || "—";
  const totalTokens = data?.summary.totalTokens ?? 0;
  // Roughly ~900K tokens ≈ one full Chinese classic novel (~730K CJK chars).
  const bookEquiv = Math.max(0, Math.round(totalTokens / 900_000));

  return (
    <div class="prism-dash-wrap">
      <div class="prism-dash-card">
        <div class="prism-dash-head">
          <span class="prism-dash-title">
            <SparklesIcon size={13} />
            <span>{uiText(title || "黑曜用量概览")}</span>
          </span>
          <div class="prism-dash-controls">
            {!collapsed ? (
              <div class="prism-dash-seg" role="group" aria-label={uiText("用量时间范围")}>
                {([
                  { id: "7d", label: uiText("7 天") },
                  { id: "30d", label: uiText("30 天") },
                  { id: "all", label: uiText("全部") }
                ] as const).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={range === item.id}
                    class={range === item.id ? "is-active" : undefined}
                    onClick={() => setRange(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
            <button type="button" class="prism-dash-collapse-btn" onClick={toggleCollapsed}>
              {collapsed ? uiText("展开") : uiText("收起")}
            </button>
          </div>
        </div>

        {!collapsed ? (
          <div style={loading ? { opacity: 0.62, transition: "opacity 0.15s ease" } : undefined} aria-busy={loading}>
            <div class="prism-dash-kpis">
              <div class="prism-dash-kpi">
                <span class="prism-dash-kpi-label">{uiText("会话数")}</span>
                <span class="prism-dash-kpi-value">{data ? data.summary.sessions : "—"}</span>
              </div>
              <div class="prism-dash-kpi">
                <span class="prism-dash-kpi-label">{uiText("调用次数")}</span>
                <span class="prism-dash-kpi-value">{data ? data.summary.calls : "—"}</span>
              </div>
              <div class="prism-dash-kpi">
                <span class="prism-dash-kpi-label">{uiText("Token 总量")}</span>
                <span class="prism-dash-kpi-value is-accent">
                  {data ? formatCompactTokens(totalTokens) : "—"}
                </span>
              </div>
              <div class="prism-dash-kpi">
                <span class="prism-dash-kpi-label">{uiText("缓存命中率")}</span>
                <span class="prism-dash-kpi-value">
                  {data?.summary.cacheHitRate !== undefined ? `${data.summary.cacheHitRate.toFixed(1)}%` : "—"}
                </span>
              </div>
              <div class="prism-dash-kpi">
                <span class="prism-dash-kpi-label">{uiText("平均速率")}</span>
                <span class="prism-dash-kpi-value">
                  {data?.summary.avgTps !== undefined ? `${data.summary.avgTps.toFixed(1)}/s` : "—"}
                </span>
              </div>
              <div class="prism-dash-kpi">
                <span class="prism-dash-kpi-label">{uiText("最常用模型")}</span>
                <span class="prism-dash-kpi-value" title={topModelName}>
                  {topModelName}
                </span>
              </div>
            </div>

            <div class="prism-dash-heatmap" aria-label={uiText("近期活动热力格")}>
              {heatmapCells.map((cell) => (
                <span
                  key={cell.key}
                  class={`prism-heat-cell ${cell.level > 0 ? `lvl-${cell.level}` : ""}`}
                  title={cell.tip || undefined}
                />
              ))}
            </div>

            <div class="prism-dash-foot">
              <span>
                {error ? (
                  <>
                    {uiText("读取本机用量失败")}
                    {" · "}
                    <button type="button" class="prism-dash-link" onClick={() => setRetrySeq((n) => n + 1)}>
                      {uiText("重试")}
                    </button>
                  </>
                ) : loading ? (
                  uiText("正在加载所选区间用量…")
                ) : bookEquiv >= 1 ? (
                  uiText("你的本地 Token 用量约相当于 {0} 本《红楼梦》", bookEquiv)
                ) : (
                  uiText("仅统计本机已保存的 Pi 会话日志（不上传云端）")
                )}
              </span>
              {onOpenUsageAnalytics ? (
                <button type="button" class="prism-dash-link" onClick={onOpenUsageAnalytics}>
                  {uiText("完整用量统计 ↗")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
