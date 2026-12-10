import { uiText } from "../lib/i18n";
import { useEffect, useRef, useState } from "preact/hooks";
import type { SafeSessionStats, SessionContextBreakdown, TurnMetrics } from "@shared/types";
import { fetchSessionContextBreakdown } from "../lib/api";
import { CompressIcon, GitBranchIcon, RefreshIcon } from "./Icons";

interface ContextMeterProps {
  sessionKey: string;
  stats?: SafeSessionStats;
  latestTurnMetrics?: TurnMetrics;
  contextWindowFallback?: number;
  isStreaming: boolean;
  isCompacting: boolean;
  onCompact: () => Promise<void>;
  onHandoff?: () => void;
}

const SEGMENT_META: ReadonlyArray<{
  id: SessionContextBreakdown["segments"][number]["id"];
  label: string;
  tone: string;
}> = [
  { id: "system", label: "系统提示与项目上下文", tone: "system" },
  { id: "tools", label: "工具与 MCP 定义", tone: "tools" },
  { id: "conversation", label: "对话消息", tone: "conversation" },
  { id: "tool_outputs", label: "工具调用与输出", tone: "tool-outputs" },
  { id: "thinking", label: "思维链", tone: "thinking" }
];

function systemPartLabel(name: string): string {
  if (name === "base_prompt") return uiText("基础系统提示");
  if (name === "project_context") return uiText("项目上下文 (AGENTS.md)");
  if (name === "skills_catalog") return uiText("Skills 目录清单");
  return name;
}

function formatTokenCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function ContextMeter({
  sessionKey,
  stats,
  latestTurnMetrics,
  contextWindowFallback,
  isStreaming,
  isCompacting,
  onCompact,
  onHandoff
}: ContextMeterProps) {
  const [display, setDisplay] = useState<"closed" | "hover" | "pinned">("closed");
  const open = display !== "closed";
  const [compactingManual, setCompactingManual] = useState(false);
  const [breakdown, setBreakdown] = useState<SessionContextBreakdown | null>(null);
  const [loadingBreakdown, setLoadingBreakdown] = useState(false);
  const lastFetchedSigRef = useRef("");
  const wrapRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLProgressElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number | undefined>(undefined);

  const rawPercent = stats?.contextUsage?.percent;
  const clampedPercent = Math.max(0, Math.min(100, Number(rawPercent ?? 0)));
  const displayPercent = rawPercent !== null && rawPercent !== undefined ? Math.round(clampedPercent) : 0;
  const ctxWindow = stats?.contextUsage?.contextWindow || breakdown?.contextWindow || contextWindowFallback || 0;
  const ctxTokens = stats?.contextUsage?.tokens ?? breakdown?.reportedTokens ?? null;
  const remainingPercent = Math.max(0, 100 - displayPercent);

  const breakdownSig = `${sessionKey}:${stats?.totalMessages ?? 0}:${stats?.toolCalls ?? 0}:${stats?.contextUsage?.tokens ?? ""}`;

  useEffect(() => {
    setBreakdown(null);
    lastFetchedSigRef.current = "";
  }, [sessionKey]);

  useEffect(() => {
    if (!open || !sessionKey) return;
    // Avoid flooding breakdown fetches while tool calls stream rapidly; refresh once idle.
    if (isStreaming && lastFetchedSigRef.current) return;
    if (lastFetchedSigRef.current === breakdownSig) return;
    let cancelled = false;
    setLoadingBreakdown(true);
    void fetchSessionContextBreakdown(sessionKey, false)
      .then((res) => {
        if (cancelled) return;
        setBreakdown(res.breakdown);
        lastFetchedSigRef.current = breakdownSig;
      })
      .catch(() => {
        // Keep base stats visible even if breakdown fetch fails.
      })
      .finally(() => {
        if (!cancelled) setLoadingBreakdown(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sessionKey, breakdownSig, isStreaming]);

  useEffect(() => {
    if (progressRef.current) {
      progressRef.current.style.setProperty("--value", String(clampedPercent));
    }
    if (barRef.current) {
      barRef.current.style.setProperty("--fill-scale", String(clampedPercent / 100));
    }
  }, [clampedPercent, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setDisplay("closed");
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setDisplay("closed");
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const cancelHoverClose = () => window.clearTimeout(hoverTimerRef.current);
  useEffect(() => cancelHoverClose, []);

  const handleCompactClick = async () => {
    if (compactingManual || isStreaming || isCompacting) return;
    setCompactingManual(true);
    try {
      await onCompact();
      lastFetchedSigRef.current = "";
    } finally {
      setCompactingManual(false);
    }
  };

  const handleRefreshBreakdown = async () => {
    if (!sessionKey || loadingBreakdown) return;
    setLoadingBreakdown(true);
    try {
      const res = await fetchSessionContextBreakdown(sessionKey, true);
      setBreakdown(res.breakdown);
      lastFetchedSigRef.current = breakdownSig;
    } catch {
      // ignore transient refresh errors
    } finally {
      setLoadingBreakdown(false);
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

  const nonZeroSegments = (breakdown?.segments ?? [])
    .map((seg) => {
      const meta = SEGMENT_META.find((m) => m.id === seg.id);
      return meta && seg.tokens > 0 ? { ...seg, label: meta.label, tone: meta.tone } : null;
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const estimatedTotal = breakdown?.estimatedTotalTokens ?? 0;
  // Scale stacked segments proportionally to the reported fill width (or estimated / contextWindow).
  const totalBarPct =
    rawPercent !== null && rawPercent !== undefined
      ? clampedPercent
      : ctxWindow > 0 && estimatedTotal > 0
        ? Math.min(100, (estimatedTotal / ctxWindow) * 100)
        : 0;
  const hasDetails = Boolean(
    breakdown &&
      (breakdown.systemParts.length > 0 || breakdown.toolGroups.length > 0 || breakdown.topToolOutputs.length > 0)
  );
  const canHandoff = Boolean(onHandoff) && !isStreaming && !busyCompact && (stats?.totalMessages ?? 0) > 0;

  return (
    <div ref={wrapRef} class="ctx-meter-wrap"
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        cancelHoverClose();
        setDisplay((current) => current === "pinned" ? current : "hover");
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "touch") return;
        cancelHoverClose();
        hoverTimerRef.current = window.setTimeout(() => {
          setDisplay((current) => current === "hover" ? "closed" : current);
        }, 220);
      }}>
      <button
        type="button"
        class={`ctx-trigger ${open ? "is-open" : ""} ${ringTone}`}
        aria-expanded={open}
        aria-label={uiText("上下文窗口使用 {0}%", displayPercent)}
        onClick={() => {
          cancelHoverClose();
          setDisplay((current) => current === "pinned" ? "closed" : "pinned");
        }}
        aria-description={
          ctxWindow > 0 && ctxTokens !== null && ctxTokens !== undefined
            ? uiText("上下文窗口：{0} / {1} ({2}%)", formatTokenCount(ctxTokens), formatTokenCount(ctxWindow), displayPercent)
            : uiText("查看上下文窗口详情与压缩")
        }
      >
        <span class="progress-ring-wrapper">
          <progress
            ref={progressRef}
            value={clampedPercent}
            max={100}
            aria-label={uiText("上下文窗口占用率")}
            aria-valuetext={`${displayPercent}%`}
            class={`ctx-progress-ring ${ringTone}`}
          />
        </span>
        <span class="ctx-percent-text">
          {busyCompact ? uiText("压缩中") : `${displayPercent}%`}
        </span>
      </button>

      {open ? (
        <div
          class="ctx-popover"
          role="region"
          aria-label={uiText("上下文窗口详情")}
          onPointerEnter={(event) => {
            if (event.pointerType === "touch") return;
            cancelHoverClose();
          }}
        >
          <div class="ctx-pop-head">
            <span class="ctx-pop-title">{uiText("上下文窗口")}</span>
            <span class="ctx-pop-head-right">
              <button
                type="button"
                class="ctx-refresh-btn"
                disabled={loadingBreakdown || isStreaming}
                onClick={() => {
                  setDisplay("pinned");
                  void handleRefreshBreakdown();
                }}
                aria-label={uiText("刷新上下文构成")}
                data-tooltip={uiText("重新分析上下文构成")}
              >
                <RefreshIcon size={12} class={loadingBreakdown ? "spin-icon" : ""} />
              </button>
              <span class="ctx-pop-pct">{displayPercent}%</span>
            </span>
          </div>

          <p class="ctx-pop-sub">
            {ctxWindow > 0 && ctxTokens !== null && ctxTokens !== undefined ? (
              <>{uiText("已用 ")}{formatTokenCount(ctxTokens)} / {formatTokenCount(ctxWindow)}{uiText(" tokens（剩余 ")}{remainingPercent}%）
              </>
            ) : (
              <>{uiText("展示当前会话的上下文占用与 Token 消耗；压缩会摘要早期历史以释放窗口。")}</>
            )}
          </p>

          {nonZeroSegments.length > 0 && estimatedTotal > 0 ? (
            <div class="ctx-meter-bar ctx-meter-bar-segmented" aria-hidden="true">
              {nonZeroSegments.map((seg) => {
                const widthPct = (seg.tokens / estimatedTotal) * totalBarPct;
                return (
                  <div
                    key={seg.id}
                    class={`ctx-seg-bar is-${seg.tone}`}
                    style={{ width: `${Math.max(widthPct, 0.8)}%` }}
                  />
                );
              })}
            </div>
          ) : (
            <div ref={barRef} class="ctx-meter-bar" aria-hidden="true">
              <div class="ctx-meter-bar-fill" />
            </div>
          )}

          {nonZeroSegments.length > 0 && estimatedTotal > 0 ? (
            <div class="ctx-breakdown-section">
              <div class="ctx-breakdown-head">
                <span>{uiText("上下文构成（估算）")}</span>
                <span class="mono">
                  {breakdown?.live
                    ? uiText("含系统与 {0} 个工具", breakdown.activeToolCount)
                    : uiText("仅当前对话历史")}
                </span>
              </div>
              <div class="ctx-breakdown-list">
                {nonZeroSegments.map((seg) => {
                  const share = Math.round((seg.tokens / estimatedTotal) * 100);
                  return (
                    <div key={seg.id} class="ctx-breakdown-row">
                      <span class="ctx-breakdown-label">
                        <i class={`ctx-seg-dot is-${seg.tone}`} aria-hidden="true" />
                        <span>{uiText(seg.label)}</span>
                      </span>
                      <span class="ctx-breakdown-val mono">
                        ~{formatTokenCount(seg.tokens)} <span class="ctx-breakdown-share">{share}%</span>
                      </span>
                    </div>
                  );
                })}
              </div>

              {hasDetails ? (
                <details
                  class="ctx-breakdown-details"
                  onToggle={(e) => {
                    if (e.currentTarget.open) setDisplay("pinned");
                  }}
                >
                  <summary class="ctx-breakdown-summary">
                    <span>{uiText("查看明细（系统 / MCP / 工具大户）")}</span>
                    <span class="quota-local-chevron" aria-hidden="true">›</span>
                  </summary>
                  <div class="ctx-breakdown-detail-body">
                    {breakdown!.systemParts.length > 0 ? (
                      <div class="ctx-detail-group">
                        <div class="ctx-detail-group-title">{uiText("系统提示")}</div>
                        {breakdown!.systemParts.map((item) => (
                          <div key={item.name} class="ctx-detail-row">
                            <span class="ctx-detail-name">{systemPartLabel(item.name)}</span>
                            <span class="ctx-detail-val mono">~{formatTokenCount(item.tokens)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {breakdown!.toolGroups.length > 0 ? (
                      <div class="ctx-detail-group">
                        <div class="ctx-detail-group-title">
                          {uiText("活跃工具定义 ({0})", breakdown!.activeToolCount)}
                        </div>
                        {breakdown!.toolGroups.map((item) => (
                          <div key={`${item.kind}-${item.name}`} class="ctx-detail-row">
                            <span class="ctx-detail-name">
                              {item.kind === "mcp" ? `MCP · ${item.name}` : uiText("内置与扩展工具")}
                              <span class="ctx-detail-count"> ({item.count})</span>
                            </span>
                            <span class="ctx-detail-val mono">~{formatTokenCount(item.tokens)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {breakdown!.topToolOutputs.length > 0 ? (
                      <div class="ctx-detail-group">
                        <div class="ctx-detail-group-title">{uiText("工具调用与输出 Top")}</div>
                        {breakdown!.topToolOutputs.map((item) => (
                          <div key={item.name} class="ctx-detail-row">
                            <span class="ctx-detail-name mono">
                              {item.name}
                              <span class="ctx-detail-count"> ×{item.count}</span>
                            </span>
                            <span class="ctx-detail-val mono">~{formatTokenCount(item.tokens)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </details>
              ) : null}
            </div>
          ) : null}

          <div class="ctx-stats-list">
            <div class="ctx-stats-row">
              <span class="ctx-stats-label">{uiText(" 输入 / 输出 Tokens")}</span>
              <span class="ctx-stats-val">
                {formatTokenCount(stats?.tokens.input)} / {formatTokenCount(stats?.tokens.output)}
              </span>
            </div>
            <div class="ctx-stats-row">
              <span class="ctx-stats-label">{uiText(" 缓存读取 / 写入")}</span>
              <span class="ctx-stats-val">
                {formatTokenCount(stats?.tokens.cacheRead)} / {formatTokenCount(stats?.tokens.cacheWrite)}
              </span>
            </div>
            <div class="ctx-stats-row">
              <span class="ctx-stats-label">{uiText(" 消息 / 工具调用")}</span>
              <span class="ctx-stats-val">
                {stats?.totalMessages ?? 0}{uiText(" 条 · ")}{stats?.toolCalls ?? 0}{uiText(" 次")}</span>
            </div>
            {latestTurnMetrics?.decodeTps !== undefined ? (
              <div class="ctx-stats-row">
                <span class="ctx-stats-label">{uiText(" 最近输出速度")}</span>
                <span class="ctx-stats-val">{latestTurnMetrics.decodeTps.toFixed(1)} tok/s</span>
              </div>
            ) : null}
            {stats && stats.cost > 0 ? (
              <div class="ctx-stats-row">
                <span class="ctx-stats-label">{uiText(" 会话累计估算")}</span>
                <span class="ctx-stats-val">${stats.cost.toFixed(4)}</span>
              </div>
            ) : null}
          </div>

          <div class="ctx-action-row">
            <button
              type="button"
              class="ctx-compact-btn"
              disabled={busyCompact || isStreaming}
              onClick={() => void handleCompactClick()}
            >
              <CompressIcon />
              <span>
                {busyCompact
                  ? uiText("正在压缩…")
                  : isStreaming
                    ? uiText("生成中…")
                    : uiText("压缩上下文")}
              </span>
            </button>
            {onHandoff ? (
              <button
                type="button"
                class="ctx-compact-btn ctx-handoff-btn"
                disabled={!canHandoff}
                onClick={() => {
                  setDisplay("closed");
                  onHandoff();
                }}
                data-tooltip={uiText("提炼当前上下文并交接到全新会话 (/handoff)")}
              >
                <GitBranchIcon size={13} />
                <span>{uiText("交接新会话")}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
