import { useEffect, useRef, useState } from "preact/hooks";
import type { ProviderQuotaEntry, ProviderQuotasPayload } from "@shared/types";
import { ActivityIcon, RefreshIcon } from "./Icons";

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
  if (diffMs <= 0) return "即将重置";
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}分钟后重置`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `${hours}小时${remMins}分后重置` : `${hours}小时后重置`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}天${remHours}小时后重置` : `${days}天后重置`;
}

function formatUpdatedAgo(ts?: number): string {
  if (!ts) return "";
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 30) return "刚刚更新";
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  return `${Math.floor(min / 60)} 小时前`;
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
      fillRef.current.style.setProperty("--quota-pct", `${pct}%`);
    }
  }, [pct]);

  return (
    <div class="quota-bar-track" aria-hidden="true">
      <div ref={fillRef} class={`quota-bar-fill ${barToneClass(pct)}`} />
    </div>
  );
}

/**
 * Compact inline quota rows embedded inside ready Provider cards in SettingsModal.
 */
export function InlineProviderQuota({ entry }: { entry?: ProviderQuotaEntry }) {
  if (!entry) return null;

  const hasWindows = entry.windows.length > 0;
  const hasUsage = Boolean(entry.localUsage && entry.localUsage.weekTokens > 0);
  if (!hasWindows && !entry.balanceText && !hasUsage && !entry.note) return null;

  return (
    <div class="provider-inline-quota">
      {entry.balanceText ? (
        <div class="provider-inline-quota-row">
          <span class="quota-win-label">账户余额</span>
          <span class="quota-win-pct mono">{entry.balanceText}</span>
        </div>
      ) : null}

      {entry.windows.map((w) => {
        const resetText = formatResetCountdown(w.resetAt);
        return (
          <div key={w.id} class="quota-win-item">
            <div class="quota-win-row">
              <span class="quota-win-label">{w.label}</span>
              <span class="quota-win-right">
                {resetText ? <span class="quota-win-reset">{resetText}</span> : null}
                {w.remainingPercent !== undefined ? (
                  <span class={`quota-win-pct mono ${barToneClass(w.remainingPercent)}`}>
                    {w.remainingPercent}%
                  </span>
                ) : w.detail ? (
                  <span class="quota-win-pct mono">{w.detail}</span>
                ) : null}
              </span>
            </div>
            {w.remainingPercent !== undefined ? (
              <QuotaProgressFill remaining={w.remainingPercent} />
            ) : null}
          </div>
        );
      })}

      {hasUsage ? (
        <div class="quota-local-meta">
          本机 Pi 用量：今日 {formatCompactTokens(entry.localUsage!.todayTokens)} · 近7天{" "}
          {formatCompactTokens(entry.localUsage!.weekTokens)} tokens
        </div>
      ) : null}

      {entry.status !== "ok" && entry.note ? (
        <div class="quota-local-note">{entry.note}</div>
      ) : null}
    </div>
  );
}

interface QuotaPopoverProps {
  quotas: ProviderQuotasPayload | null;
  loading: boolean;
  onEnsureFresh: () => void;
  onRefresh: () => void;
  onOpenProviderSettings: () => void;
}

export function QuotaPopover({
  quotas,
  loading,
  onEnsureFresh,
  onRefresh,
  onOpenProviderSettings
}: QuotaPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    onEnsureFresh();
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
  }, [open, onEnsureFresh]);

  const lowest = quotas?.lowestRemainingPercent;
  const pillTone =
    lowest !== undefined
      ? lowest < 15
        ? "is-danger"
        : lowest < 35
          ? "is-warn"
          : ""
      : "";

  const pillBadgeText =
    loading && !quotas
      ? "…"
      : lowest !== undefined
        ? `${lowest}%`
        : quotas && quotas.live.length > 0 && quotas.live[0]?.balanceText
          ? quotas.live[0].balanceText.replace(/^余额\s*/, "")
          : quotas && quotas.localOnly.length > 0
            ? "本机"
            : "--";

  const hasAnyProvider = Boolean(quotas && (quotas.live.length > 0 || quotas.localOnly.length > 0));

  return (
    <div ref={wrapRef} class="header-quota-wrap">
      <button
        type="button"
        class={`header-quota-pill ${open ? "is-open" : ""} ${pillTone}`}
        aria-expanded={open}
        aria-label="查看各 Provider 额度与用量"
        onClick={() => setOpen((v) => !v)}
        title={
          lowest !== undefined && quotas?.lowestProviderLabel
            ? `${quotas.lowestProviderLabel} 最低剩余额度 ${lowest}%（点击查看全部）`
            : "查看已登录 Provider 额度与本机用量"
        }
      >
        <ActivityIcon size={13} />
        <span class="header-quota-title">额度</span>
        <span class="header-quota-val mono">{pillBadgeText}</span>
      </button>

      {open ? (
        <div class="quota-popover" role="region" aria-label="Provider 订阅额度详情">
          <div class="quota-pop-head">
            <div>
              <div class="quota-pop-title">Provider 额度与用量</div>
              <div class="quota-pop-sub">
                {quotas ? formatUpdatedAgo(quotas.fetchedAt) : "正在读取已登录状态…"}
                {quotas?.offline ? " · 离线模式" : ""}
              </div>
            </div>
            <button
              type="button"
              class="btn-ghost-sm"
              disabled={loading}
              onClick={onRefresh}
              title="强制刷新各 Provider 额度"
              aria-label="刷新额度"
            >
              <RefreshIcon size={13} class={loading ? "spin-icon" : ""} />
              <span>{loading ? "刷新中" : "刷新"}</span>
            </button>
          </div>

          {quotas?.offline ? (
            <div class="quota-offline-banner">
              当前处于离线模式（<code>--offline</code>），跳过联网额度请求，仅展示本机 Pi 用量。
            </div>
          ) : null}

          {!quotas && loading ? (
            <div class="wb-empty-note" style={{ padding: "12px 2px" }}>
              正在查询已登录 Provider 额度…
            </div>
          ) : !hasAnyProvider ? (
            <div class="wb-empty-note" style={{ padding: "8px 2px" }}>
              暂未检测到已登录或启用的 Provider，可在设置中心完成登录或配置 API Key。
            </div>
          ) : (
            <div class="quota-scroll-body">
              {quotas!.live.length > 0 ? (
                <div class="quota-group">
                  <div class="quota-group-label">实时订阅额度 / 余额 ({quotas!.live.length})</div>
                  {quotas!.live.map((entry) => (
                    <div key={entry.providerId} class="quota-card">
                      <div class="quota-card-head">
                        <div class="quota-card-title-wrap">
                          <span class="quota-card-name">{entry.label}</span>
                          {entry.plan ? <span class="mini-tag is-accent">{entry.plan}</span> : null}
                          {entry.stale ? <span class="mini-tag">缓存</span> : null}
                        </div>
                        {entry.balanceText ? (
                          <span class="quota-card-balance mono">{entry.balanceText}</span>
                        ) : null}
                      </div>

                      {entry.windows.length > 0 ? (
                        <div class="quota-win-list">
                          {entry.windows.map((w) => {
                            const resetText = formatResetCountdown(w.resetAt);
                            return (
                              <div key={w.id} class="quota-win-item">
                                <div class="quota-win-row">
                                  <span class="quota-win-label">{w.label}</span>
                                  <span class="quota-win-right">
                                    {resetText ? <span class="quota-win-reset">{resetText}</span> : null}
                                    {w.remainingPercent !== undefined ? (
                                      <span class={`quota-win-pct mono ${barToneClass(w.remainingPercent)}`}>
                                        {w.remainingPercent}%
                                      </span>
                                    ) : w.detail ? (
                                      <span class="quota-win-pct mono">{w.detail}</span>
                                    ) : null}
                                  </span>
                                </div>
                                {w.remainingPercent !== undefined ? (
                                  <QuotaProgressFill remaining={w.remainingPercent} />
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : entry.status === "unavailable" ? (
                        <div class="quota-local-note">{entry.note || "暂无法读取实时额度"}</div>
                      ) : null}

                      {entry.localUsage && entry.localUsage.weekTokens > 0 ? (
                        <div class="quota-local-meta">
                          本机 Pi：今日 {formatCompactTokens(entry.localUsage.todayTokens)} · 近7天{" "}
                          {formatCompactTokens(entry.localUsage.weekTokens)} tokens
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {quotas!.localOnly.length > 0 ? (
                <details class="quota-local-details" open={quotas!.live.length === 0}>
                  <summary class="quota-local-summary">
                    <span>无公开额度接口的已登录项 ({quotas!.localOnly.length})</span>
                    <span class="quota-local-chevron" aria-hidden="true">›</span>
                  </summary>
                  <div class="quota-local-list">
                    {quotas!.localOnly.map((entry) => (
                      <div key={entry.providerId} class="quota-local-card">
                        <div class="quota-local-head">
                          <span class="quota-local-name">{entry.label}</span>
                          <span class="quota-local-tokens mono">
                            {entry.localUsage && entry.localUsage.weekTokens > 0
                              ? `今日 ${formatCompactTokens(entry.localUsage.todayTokens)} · 7天 ${formatCompactTokens(entry.localUsage.weekTokens)}`
                              : "7天无本地记录"}
                          </span>
                        </div>
                        {entry.note ? <div class="quota-local-note">{entry.note}</div> : null}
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
            >
              管理 Provider 认证与自定义端点 →
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
