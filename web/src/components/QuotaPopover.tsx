import { uiText, serverText } from "../lib/i18n";
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  ProviderLocalUsageSummary,
  ProviderQuotaEntry,
  ProviderQuotaResetCards,
  ProviderQuotasPayload,
  ProviderQuotaWindow
} from "@shared/types";
import { BarChartIcon, ChevronRightIcon, RefreshIcon } from "./Icons";
import { FloatingPopover } from "./FloatingPopover";

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function formatResetCountdown(resetAt?: string): string {
  if (!resetAt) return "";
  const ts = Date.parse(resetAt);
  if (!Number.isFinite(ts)) return resetAt;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return uiText("即将重置");
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return uiText("{0}分钟后重置", Math.max(1, mins));
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? uiText("{0}小时{1}分后重置", hours, remMins) : uiText("{0}小时后重置", hours);
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? uiText("{0}天{1}小时后重置", days, remHours) : uiText("{0}天后重置", days);
}

function formatUpdatedAgo(ts?: number): string {
  if (!ts) return "";
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 30) return uiText("刚刚更新");
  if (sec < 60) return uiText("{0} 秒前", sec);
  const min = Math.floor(sec / 60);
  if (min < 60) return uiText("{0} 分钟前", min);
  return uiText("{0} 小时前", Math.floor(min / 60));
}

function formatLocalMonthDayTime(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function formatShortRemaining(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return uiText("已到期");
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return uiText("{0}分钟后", Math.max(1, mins));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return uiText("{0}小时后", hours);
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? uiText("{0}天{1}小时后", days, remHours) : uiText("{0}天后", days);
}

function barToneClass(remaining?: number): string {
  if (remaining === undefined) return "is-ok";
  if (remaining < 15) return "is-danger";
  if (remaining < 35) return "is-warn";
  return "is-ok";
}

function QuotaProgressFill({ remaining }: { remaining: number }) {
  const fillRef = useRef<HTMLDivElement>(null);
  const pct = Math.max(0, Math.min(100, remaining));

  useEffect(() => {
    if (fillRef.current) {
      fillRef.current.style.setProperty("--quota-scale", String(pct / 100));
    }
  }, [pct]);

  return (
    <div class="quota-bar-track" aria-hidden="true">
      <div ref={fillRef} class={`quota-bar-fill ${barToneClass(pct)}`} />
    </div>
  );
}

function QuotaWindowItem({ w }: { w: ProviderQuotaWindow }) {
  const resetText = formatResetCountdown(w.resetAt);
  const showDetailRow = w.remainingPercent !== undefined && Boolean(w.detail);
  const showUsedRatio = showDetailRow && Boolean(w.detail?.startsWith("已用 ")) && w.usedPercent !== undefined;
  return (
    <div class="quota-win-item">
      <div class="quota-win-row">
        <span class="quota-win-label">{serverText(w.label)}</span>
        <span class="quota-win-right">
          {resetText ? <span class="quota-win-reset">{resetText}</span> : null}
          {w.remainingPercent !== undefined ? (
            <span class={`quota-win-pct mono ${barToneClass(w.remainingPercent)}`}>
              {w.remainingPercent}%
            </span>
          ) : w.detail ? (
            <span class="quota-win-pct mono">{serverText(w.detail)}</span>
          ) : null}
        </span>
      </div>
      {w.remainingPercent !== undefined ? <QuotaProgressFill remaining={w.remainingPercent} /> : null}
      {showDetailRow ? (
        <div class="quota-win-detail-row">
          <span class="quota-win-detail mono">{serverText(w.detail!)}</span>
          {showUsedRatio ? (
            <span class="quota-win-detail mono">{uiText("已用 {0}%", w.usedPercent!)}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function QoderReference({ entry, separate }: { entry: ProviderQuotaEntry; separate?: boolean }) {
  if (!entry.qoderQuotaMissing) return null;
  const reference = entry.qoderCliReference;
  if (!reference) {
    return (
      <div class="quota-local-note">
        {uiText("暂未读到 Qoder 组织额度。可在「设置 → 连接账号」安装 Qoder CLI，登录对应的企业账号后刷新。")}
      </div>
    );
  }
  if (separate) {
    return <div class="quota-local-note">{uiText("组织额度请参阅 Qoder CLI，两个渠道的账号可能不同。")}</div>;
  }
  return (
    <div class="quota-win-list">
      <div class="quota-local-note">
        {uiText("来自本机 Qoder CLI，账号可能与 Magpie 不同。")}
        {reference.stale ? ` ${uiText("缓存")} · ${formatUpdatedAgo(reference.fetchedAt)}` : null}
      </div>
      <QuotaWindowItem w={reference.window} />
    </div>
  );
}

function splitQuotaWindows(entry: ProviderQuotaEntry): {
  primary: ProviderQuotaWindow[];
  secondary: ProviderQuotaWindow[];
} {
  return { primary: entry.windows, secondary: [] };
}

function formatSubWindowsSummary(windows: ProviderQuotaWindow[]): string {
  const parts = windows.map((w) => {
    const shortWin = /周/.test(w.label) ? uiText("周") : /5小时|5h/i.test(w.label) ? "5h" : w.label;
    const val = w.remainingPercent !== undefined ? `${w.remainingPercent}%` : w.detail || "";
    return val ? `${shortWin} ${val}` : shortWin;
  });
  return `Claude & GPT · ${parts.join(" · ")}`;
}

function ResetCardsRow({ cards }: { cards?: ProviderQuotaResetCards }) {
  const [open, setOpen] = useState(false);
  if (!cards || cards.count <= 0) return null;
  const nearestIso = cards.expiresAt[0];
  const nearestText = nearestIso
    ? `${formatLocalMonthDayTime(nearestIso)} · ${formatShortRemaining(nearestIso)}`
    : "";

  return (
    <div class="quota-reset-cards">
      <button
        type="button"
        class="quota-reset-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-tooltip={nearestText ? uiText("最近一张将于 {0} 到期", nearestText) : uiText("查看可用重置卡")}
      >
        <span class="quota-reset-left">
          <RefreshIcon size={12} />
          <span class="quota-reset-title">{uiText("重置卡")}</span>
          <span class="quota-reset-count mono">{cards.count}{uiText(" 张")}</span>
        </span>
        <span class="quota-reset-right">
          {nearestText ? <span class="quota-reset-exp mono">{nearestText}</span> : null}
          <span class={`quota-reset-chevron ${open ? "is-open" : ""}`} aria-hidden="true">
            <ChevronRightIcon size={12} />
          </span>
        </span>
      </button>

      {open ? (
        <div class="quota-reset-list">
          {cards.expiresAt.length > 0 ? (
            cards.expiresAt.map((iso, idx) => (
              <div key={`${iso}-${idx}`} class="quota-reset-item">
                <span class="quota-reset-item-left">
                  <span class="quota-reset-idx mono">{idx + 1}</span>
                  <span>{uiText("完整重置")}</span>
                </span>
                <span class="quota-reset-exp mono">
                  {formatLocalMonthDayTime(iso)} · {formatShortRemaining(iso)}
                </span>
              </div>
            ))
          ) : (
            <div class="quota-local-note">{uiText("当前共 ")}{cards.count}{uiText(" 张可用完整重置卡")}</div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function LocalUsageBreakdown({
  localUsage,
  mode = "week",
  prefix = "本机 Pi：",
  compactSummary = false
}: {
  localUsage?: ProviderLocalUsageSummary;
  mode?: "week" | "month";
  prefix?: string;
  compactSummary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);

  if (!localUsage) return null;
  const isMonth = mode === "month";
  const hasSummary = isMonth
    ? localUsage.weekTokens > 0 || (localUsage.monthTokens ?? 0) > 0
    : localUsage.weekTokens > 0;
  if (!hasSummary) return null;

  const rawModels = (localUsage.byModel ?? []).filter((m) =>
    isMonth
      ? (m.monthTokens ?? m.weekTokens) > 0 || (m.monthTurns ?? m.weekTurns) > 0
      : m.weekTokens > 0 || m.weekTurns > 0
  );
  const models = [...rawModels].sort((a, b) => {
    const bPrimary = isMonth ? (b.monthTokens ?? b.weekTokens) : b.weekTokens;
    const aPrimary = isMonth ? (a.monthTokens ?? a.weekTokens) : a.weekTokens;
    if (bPrimary !== aPrimary) return bPrimary - aPrimary;
    if (b.todayTokens !== a.todayTokens) return b.todayTokens - a.todayTokens;
    const bTurns = isMonth ? (b.monthTurns ?? b.weekTurns) : b.weekTurns;
    const aTurns = isMonth ? (a.monthTurns ?? a.weekTurns) : a.weekTurns;
    return bTurns - aTurns;
  });

  const denomTokens = models.reduce(
    (sum, m) => sum + (isMonth ? (m.monthTokens ?? m.weekTokens) : m.weekTokens),
    0
  );
  const denomTurns = models.reduce(
    (sum, m) => sum + (isMonth ? (m.monthTurns ?? m.weekTurns) : m.weekTurns),
    0
  );
  const visibleModels = showAll ? models : models.slice(0, 6);

  return (
    <div class="quota-local-breakdown">
      <div class="quota-local-meta-row">
        <div class="quota-local-meta">
          {compactSummary ? (
            uiText("按模型查看用量明细")
          ) : localUsage.weekTokens > 0 ? (
            <>
              {prefix ? uiText(prefix) : null}
              {uiText("今日 ")}{formatCompactTokens(localUsage.todayTokens)}{uiText(" · 近7天")}{" "}
              {formatCompactTokens(localUsage.weekTokens)} tokens
            </>
          ) : (
            uiText("本月按模型分布")
          )}
        </div>
        {models.length > 0 ? (
          <button
            type="button"
            class={`quota-model-toggle ${open ? "is-open" : ""}`}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <span>{uiText("按模型 ({0})", models.length)}</span>
            <ChevronRightIcon size={11} />
          </button>
        ) : null}
      </div>

      {open && models.length > 0 ? (
        <div class="quota-model-list">
          {visibleModels.map((m) => {
            const primaryTokens = isMonth ? (m.monthTokens ?? m.weekTokens) : m.weekTokens;
            const primaryTurns = isMonth ? (m.monthTurns ?? m.weekTurns) : m.weekTurns;
            const ratio =
              denomTokens > 0
                ? primaryTokens / denomTokens
                : denomTurns > 0
                  ? primaryTurns / denomTurns
                  : 0;
            const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
            const tooltip = isMonth
              ? uiText("{0} · 本月 {1} tokens（{2} 次）· 今日 {3} · 近7天 {4}", m.modelId, formatCompactTokens(primaryTokens), primaryTurns, formatCompactTokens(m.todayTokens), formatCompactTokens(m.weekTokens))
              : uiText("{0} · 今日 {1} · 近7天 {2} tokens（{3} 次）", m.modelId, formatCompactTokens(m.todayTokens), formatCompactTokens(m.weekTokens), m.weekTurns);
            return (
              <div key={m.modelId} class="quota-model-item" title={tooltip}>
                <div class="quota-model-row">
                  <span class="quota-model-name">{m.modelName}</span>
                  <span class="quota-model-metrics mono">
                    {isMonth ? (
                      <>
                        {formatCompactTokens(primaryTokens)}
                        {uiText(" · {0}次", primaryTurns)}
                      </>
                    ) : m.todayTokens > 0 ? (
                      <>
                        {uiText("今 {0}", formatCompactTokens(m.todayTokens))}
                        {" · "}
                        {uiText("7天 {0}", formatCompactTokens(m.weekTokens))}
                      </>
                    ) : (
                      <>
                        {uiText("7天 {0}", formatCompactTokens(m.weekTokens))}
                        {uiText(" · {0}次", m.weekTurns)}
                      </>
                    )}
                    {models.length > 1 ? <span class="quota-model-share">{pct}%</span> : null}
                  </span>
                </div>
                <div class="quota-model-bar-track" aria-hidden="true">
                  <div
                    class="quota-model-bar-fill"
                    style={{ "--quota-scale": `${Math.max(0.03, Math.min(1, ratio))}` } as Record<string, string>}
                  />
                </div>
              </div>
            );
          })}
          {models.length > 6 ? (
            <button
              type="button"
              class="quota-model-more-btn"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? uiText("收起部分模型") : uiText("展开全部 {0} 个模型", models.length)}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Compact inline quota rows embedded inside ready Provider cards in SettingsModal.
 */
export function InlineProviderQuota({ entry }: { entry?: ProviderQuotaEntry }) {
  if (!entry) return null;

  const isMonthlySub = entry.providerId === "google-ai-ultra";
  const hasWindows = entry.windows.length > 0;
  const hasUsage = Boolean(
    entry.localUsage &&
      (entry.localUsage.weekTokens > 0 || (isMonthlySub && (entry.localUsage.monthTokens ?? 0) > 0))
  );
  const hasCards = Boolean(entry.resetCards && entry.resetCards.count > 0);
  if (!hasWindows && !entry.balanceText && !hasUsage && !hasCards && !entry.note && !isMonthlySub && !entry.qoderQuotaMissing) return null;

  const { primary, secondary } = splitQuotaWindows(entry);
  const monthTokens = entry.localUsage?.monthTokens ?? entry.localUsage?.weekTokens ?? 0;
  const monthTurns = entry.localUsage?.monthTurns ?? entry.localUsage?.weekTurns ?? 0;

  return (
    <div class="provider-inline-quota">
      {entry.balanceText ? (
        <div class="provider-inline-quota-row">
          <span class="quota-win-label">{uiText("账户余额")}</span>
          <span class="quota-win-pct mono">{serverText(entry.balanceText)}</span>
        </div>
      ) : null}

      {primary.map((w) => (
        <QuotaWindowItem key={w.id} w={w} />
      ))}

      {secondary.length > 0 ? (
        <details class="quota-sub-details">
          <summary class="quota-sub-summary">
            <span>{formatSubWindowsSummary(secondary)}</span>
            <span class="quota-local-chevron" aria-hidden="true">›</span>
          </summary>
          <div class="quota-win-list" style={{ marginTop: "6px" }}>
            {secondary.map((w) => (
              <QuotaWindowItem key={w.id} w={w} />
            ))}
          </div>
        </details>
      ) : null}

      <QoderReference entry={entry} />
      <ResetCardsRow cards={entry.resetCards} />

      {isMonthlySub ? (
        <>
          <div class="provider-inline-quota-row">
            <span class="quota-win-label">{uiText("本月本机累计")}</span>
            <span class="quota-win-pct mono">
              {monthTokens > 0 || monthTurns > 0
                ? uiText("{0} tokens · {1} 次", formatCompactTokens(monthTokens), monthTurns)
                : uiText("本月暂无记录")}
            </span>
          </div>
          <LocalUsageBreakdown localUsage={entry.localUsage} mode="month" prefix="" />
        </>
      ) : hasUsage ? (
        <LocalUsageBreakdown localUsage={entry.localUsage} mode="week" prefix="本机 Pi 用量：" />
      ) : null}

      {(entry.status !== "ok" || isMonthlySub) && entry.note && !entry.qoderQuotaMissing ? (
        <div class="quota-local-note">{serverText(entry.note)}</div>
      ) : null}
    </div>
  );
}

interface QuotaPopoverProps {
  quotas: ProviderQuotasPayload | null;
  loading: boolean;
  failed: boolean;
  connectionState?: "connecting" | "connected" | "disconnected";
  onEnsureFresh: () => void;
  onRefresh: () => void;
  onOpenProviderSettings: () => void;
  onOpenUsageAnalytics?: () => void;
  onOpenServiceDialog?: () => void;
}

export function QuotaPopover({
  quotas,
  loading,
  failed,
  connectionState = "connected",
  onEnsureFresh,
  onRefresh,
  onOpenProviderSettings,
  onOpenUsageAnalytics,
  onOpenServiceDialog
}: QuotaPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const badges = quotas?.headerBadges?.slice(0, 2) ?? [];
  const lowest = badges[0]?.remainingPercent ?? quotas?.lowestRemainingPercent;
  const pillTone =
    lowest !== undefined
      ? lowest < 15
        ? "is-danger"
        : lowest < 35
          ? "is-warn"
          : ""
      : "";

  const pillBadgeText =
    failed && !quotas
      ? uiText("重试")
      : badges.length > 0
        ? badges.map((b) => `${b.label} ${b.remainingPercent}%`).join(" · ")
        : lowest !== undefined
          ? `${lowest}%`
          : quotas && quotas.live.length > 0 && quotas.live[0]?.balanceText
            ? serverText(quotas.live[0].balanceText.replace(/^余额\s*/, ""))
            : quotas && quotas.localOnly.length > 0
              ? uiText("本机")
              : "--";

  const pillTooltip =
    failed
      ? uiText("额度刷新失败，点击查看并重试")
      : badges.length > 0
        ? uiText("{0}（点击查看全部）", badges.map((b) => `${b.label} (${serverText(b.windowLabel)}) ${b.remainingPercent}%`).join(" ｜ "))
        : lowest !== undefined && quotas?.lowestProviderLabel
          ? uiText("{0} 最低剩余额度 {1}%（点击查看全部）", quotas.lowestProviderLabel, lowest)
          : uiText("查看已登录 Provider 额度与本机用量");

  const hasAnyProvider = Boolean(quotas && (quotas.live.length > 0 || quotas.localOnly.length > 0));
  const featuredLocal = quotas ? quotas.localOnly.filter((e) => e.providerId === "google-ai-ultra") : [];
  const otherLocal = quotas ? quotas.localOnly.filter((e) => e.providerId !== "google-ai-ultra") : [];

  const statusDotClass =
    connectionState === "disconnected"
      ? "ui-dot ui-dot-error"
      : connectionState === "connecting"
        ? "ui-dot ui-dot-wait"
        : pillTone === "is-danger"
          ? "ui-dot ui-dot-error"
          : pillTone === "is-warn"
            ? "ui-dot ui-dot-wait"
            : "ui-dot ui-dot-active";
  const meterPct = lowest !== undefined ? Math.max(0, Math.min(100, lowest)) : null;

  return (
    <div ref={wrapRef} class="header-quota-wrap">
      <button
        type="button"
        class={`header-quota-pill ${open ? "is-open" : ""} ${pillTone}`}
        aria-expanded={open}
        aria-label={pillTooltip}
        onClick={() => {
          if (!open && !loading) {
            if (failed) onRefresh();
            else onEnsureFresh();
          }
          setOpen(!open);
        }}
        data-tooltip={pillTooltip}
      >
        <span class={statusDotClass} aria-hidden="true" />
        <span class="header-quota-title">{uiText("额度")}</span>
        {loading && !quotas ? (
          <RefreshIcon size={11} class="spin-icon header-quota-val" aria-hidden="true" />
        ) : (
          <span class="header-quota-val num">{pillBadgeText}</span>
        )}
        {meterPct !== null ? (
          <span class={`header-quota-meter ${pillTone}`} aria-hidden="true">
            <i style={{ width: `${meterPct}%` }} />
          </span>
        ) : null}
      </button>

      <FloatingPopover
        open={open}
        anchorRef={wrapRef}
        onClose={() => setOpen(false)}
        preferredSide="down"
        align="end"
        className="quota-popover"
        role="region"
        ariaLabel={uiText("Provider 订阅额度详情")}
      >
          <div class="quota-pop-head">
            <div>
              <div class="quota-pop-title">{uiText("Provider 额度与用量")}</div>
              <div class="quota-pop-sub">
                {failed ? (
                  <span role="status">{quotas ? uiText("刷新失败，显示上次结果") : uiText("刷新失败")}</span>
                ) : quotas ? formatUpdatedAgo(quotas.fetchedAt) : uiText("正在读取已登录状态…")}
                {quotas?.offline ? uiText(" · 离线模式") : ""}
              </div>
            </div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
              {onOpenUsageAnalytics ? (
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => {
                    setOpen(false);
                    onOpenUsageAnalytics();
                  }}
                  data-tooltip={uiText("打开用量统计与订阅每日消耗")}
                >
                  <BarChartIcon size={12} />
                  <span>{uiText("用量统计")}</span>
                  <span aria-hidden="true">↗</span>
                </button>
              ) : null}
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={loading}
                onClick={onRefresh}
                data-tooltip={uiText("强制刷新各 Provider 额度")}
                aria-label={uiText("刷新额度")}
              >
                <RefreshIcon size={13} class={loading ? "spin-icon" : ""} />
                <span>{loading ? uiText("刷新中") : failed ? uiText("重试") : uiText("刷新")}</span>
              </button>
            </div>
          </div>

          {quotas?.offline ? (
            <div class="quota-offline-banner">{uiText("当前处于离线模式（")}<code>--offline</code>{uiText("），跳过联网额度请求，仅展示本机 Pi 用量。")}</div>
          ) : null}

          {!quotas && loading ? (
            <div class="wb-empty-note" style={{ padding: "12px 2px" }}>{uiText("正在查询已登录 Provider 额度…")}</div>
          ) : !quotas && failed ? (
            <div class="wb-empty-note" style={{ padding: "8px 2px" }}>{uiText("暂时无法读取额度，请检查连接后重试。")}</div>
          ) : !hasAnyProvider ? (
            <div class="wb-empty-note" style={{ padding: "8px 2px" }}>{uiText("暂未检测到已登录或启用的 Provider，可在设置中心完成登录或配置 API Key。")}</div>
          ) : (
            <div class="quota-scroll-body">
              {quotas!.live.length > 0 ? (
                <div class="quota-group">
                  <div class="quota-group-label">{uiText("实时订阅额度 / 余额 (")}{quotas!.live.length})</div>
                  {quotas!.live.map((entry) => {
                    const { primary, secondary } = splitQuotaWindows(entry);
                    return (
                      <div key={entry.providerId} class="quota-card">
                        <div class="quota-card-head">
                          <div class="quota-card-title-wrap">
                            <span class="quota-card-name">{entry.providerId === "qoder-acp" ? "Qoder CLI" : entry.label}</span>
                            {entry.plan ? <span class="mini-tag is-accent">{entry.plan}</span> : null}
                            {entry.stale ? <span class="mini-tag">{uiText("缓存")}</span> : null}
                          </div>
                          {entry.balanceText ? (
                            <span class="quota-card-balance mono">{serverText(entry.balanceText)}</span>
                          ) : null}
                        </div>

                        {entry.windows.length > 0 ? (
                          <div class="quota-win-list">
                            {primary.map((w) => (
                              <QuotaWindowItem key={w.id} w={w} />
                            ))}
                            {secondary.length > 0 ? (
                              <details class="quota-sub-details">
                                <summary class="quota-sub-summary">
                                  <span>{formatSubWindowsSummary(secondary)}</span>
                                  <span class="quota-local-chevron" aria-hidden="true">›</span>
                                </summary>
                                <div class="quota-win-list" style={{ marginTop: "6px" }}>
                                  {secondary.map((w) => (
                                    <QuotaWindowItem key={w.id} w={w} />
                                  ))}
                                </div>
                              </details>
                            ) : null}
                          </div>
                        ) : entry.status === "unavailable" && !entry.qoderQuotaMissing ? (
                          <div class="quota-local-note">{serverText(entry.note) || uiText("暂无法读取实时额度")}</div>
                        ) : null}

                        <QoderReference entry={entry} separate={quotas!.live.some(q => q.providerId === "qoder-acp")} />
                        <ResetCardsRow cards={entry.resetCards} />

                        <LocalUsageBreakdown localUsage={entry.localUsage} mode="week" prefix="本机 Pi：" />
                        {entry.providerId === "qoder-acp" ? (
                          <a class="quota-details-link" href="https://qoder.com/account/usage" target="_blank" rel="noreferrer">
                            {uiText("Qoder 用量明细")} <ChevronRightIcon size={12} />
                          </a>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {featuredLocal.length > 0 ? (
                <div class="quota-group">
                  <div class="quota-group-label">{uiText("订阅月度本机用量 (")}{featuredLocal.length})</div>
                  {featuredLocal.map((entry) => {
                    const monthTokens = entry.localUsage?.monthTokens ?? entry.localUsage?.weekTokens ?? 0;
                    const monthTurns = entry.localUsage?.monthTurns ?? entry.localUsage?.weekTurns ?? 0;
                    const exhausted = Boolean(entry.localUsage?.allowanceExhausted);
                    return (
                      <div key={entry.providerId} class="quota-card">
                        <div class="quota-card-head">
                          <div class="quota-card-title-wrap">
                            <span class="quota-card-name">{entry.label}</span>
                            {entry.plan ? <span class="mini-tag is-accent">{entry.plan}</span> : null}
                            {exhausted ? (
                              <span class="quota-win-pct is-danger">{uiText("已达月度上限")}</span>
                            ) : (
                              <span class="mini-tag">{uiText("月度共享额度")}</span>
                            )}
                          </div>
                        </div>

                        {entry.windows.length > 0 ? (
                          <div class="quota-win-list">
                            {entry.windows.map((w) => (
                              <QuotaWindowItem key={w.id} w={w} />
                            ))}
                          </div>
                        ) : null}

                        <div class="quota-win-row">
                          <span class="quota-win-label">{uiText("本月本机累计")}</span>
                          <span class="quota-win-pct mono">
                            {monthTokens > 0 || monthTurns > 0
                              ? uiText("{0} tokens · {1} 次", formatCompactTokens(monthTokens), monthTurns)
                              : uiText("本月暂无记录")}
                          </span>
                        </div>

                        <LocalUsageBreakdown localUsage={entry.localUsage} mode="month" prefix="本机 Pi：" />

                        {entry.note ? <div class="quota-local-note">{serverText(entry.note)}</div> : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {otherLocal.length > 0 ? (
                <details class="quota-local-details" open={quotas!.live.length === 0 && featuredLocal.length === 0}>
                  <summary class="quota-local-summary">
                    <span>{uiText("无公开额度接口的已登录项 (")}{otherLocal.length})</span>
                    <span class="quota-local-chevron" aria-hidden="true">›</span>
                  </summary>
                  <div class="quota-local-list">
                    {otherLocal.map((entry) => (
                      <div key={entry.providerId} class="quota-local-card">
                        <div class="quota-local-head">
                          <span class="quota-local-name">{entry.label}</span>
                          <span class="quota-local-tokens mono">
                            {entry.localUsage && entry.localUsage.weekTokens > 0
                              ? uiText("今日 {0} · 7天 {1}", formatCompactTokens(entry.localUsage.todayTokens), formatCompactTokens(entry.localUsage.weekTokens))
                              : uiText("7天无本地记录")}
                          </span>
                        </div>
                        {entry.localUsage?.byModel && entry.localUsage.byModel.length > 0 ? (
                          <LocalUsageBreakdown localUsage={entry.localUsage} mode="week" compactSummary />
                        ) : null}
                        {entry.note ? <div class="quota-local-note">{serverText(entry.note)}</div> : null}
                      </div>
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          )}

          <div class="quota-pop-foot">
            <button
              type="button"
              class="picker-footer-btn is-primary-link"
              onClick={() => {
                setOpen(false);
                onOpenProviderSettings();
              }}
            >{uiText("管理账号与自定义端点 →")}</button>
            {onOpenServiceDialog ? (
              <button
                type="button"
                class="picker-footer-btn"
                onClick={() => {
                  setOpen(false);
                  onOpenServiceDialog();
                }}
              >{uiText("本地服务状态")}</button>
            ) : null}
          </div>
      </FloatingPopover>
    </div>
  );
}
