import type { ComponentChildren } from "preact";
import { useEffect, useId, useLayoutEffect, useRef } from "preact/hooks";
import { cacheRate } from "@shared/execution";
import type { Turn, TurnModelInfo } from "@shared/types";
import { thinkingLevelText, uiText, useLanguage, type Language } from "../lib/i18n";
import { toolWallTime } from "../lib/verification";
import { strategyLabel } from "./ExecutionDialog";
import { BoltIcon, CloseIcon, InfoIcon } from "./Icons";

const supportsPopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype;

type Tab = "performance" | "usage" | "models";
export type DetailsState = { tab: Tab; pinned: boolean };

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return <div class="tps-tooltip-row"><span>{label}</span><span class="mono">{children}</span></div>;
}

function Performance({ turn }: { turn: Turn }) {
  const m = turn.metrics;
  const sent = formatMessageTimestamp(turn.userMessage.timestamp);
  const completed = formatMessageTimestamp(turn.completedAt);
  const times = [
    [uiText("首字延迟 (TTFT)"), m?.ttftMs],
    [uiText("纯生成耗时"), m?.decodeDurationMs],
    [uiText("模型响应"), m?.llmDurationMs],
    [uiText("工具执行"), toolWallTime(turn.toolCalls)],
    [uiText("等待确认"), turn.inputWaitMs],
    [uiText("重试等待（{0} 次）", turn.retryCount), turn.retryWaitMs]
  ] as const;
  return <>
    <div class="tps-tooltip-grid">
      {m?.decodeTps !== undefined && <Row label={uiText("输出速度（Decode TPS）")}>{m.decodeTps.toFixed(1)} tok/s</Row>}
      {m?.e2eTps !== undefined && <Row label={uiText("含首字均速 (E2E)")}>{m.e2eTps.toFixed(1)} tok/s</Row>}
      {times.map(([label, ms]) => ms !== undefined && Number.isFinite(ms) && ms >= 0 &&
        <Row key={label} label={label}>{formatDurationMs(ms)}</Row>)}
      {!!m?.llmCallCount && <Row label={uiText("模型调用步数")}>{m.llmCallCount}{uiText(" 次")}</Row>}
    </div>
    {(sent || completed) && <div class="tps-tooltip-grid">
      {sent && <Row label={uiText("发送时间")}>{sent}</Row>}
      {completed && <Row label={uiText("完成时间")}>{completed}</Row>}
    </div>}
    {m && <details class="turn-metric-help">
      <summary>{uiText("如何计算速度和耗时？")}</summary>
      <p>{uiText("模型响应包含首字等待和生成时间。工具执行与等待可能重叠，各项耗时不能直接相加。")}</p>
      {m.decodeTps !== undefined && <p>{uiText("生成速度用模型报告的输出 Token 除以生成耗时。缺少首字时间或生成时间过短时，改用该次模型调用的完整耗时。")}</p>}
    </details>}
  </>;
}

function Usage({ turn, language }: { turn: Turn; language: Language }) {
  const { taskUsage: usage, cacheUsage, metrics } = turn;
  // Child calls are included in task totals, but never in the main conversation's hit rate.
  const cache = cacheUsage ?? (usage && !usage.children ? usage : undefined);
  const rate = cache && cacheRate(cache);
  const number = (n: number) => n.toLocaleString(language);
  const separateTotals = usage && (usage.children > 0 || !cache ||
    usage.input !== cache.input || usage.cacheRead !== cache.cacheRead || usage.cacheWrite !== cache.cacheWrite ||
    (metrics && metrics.outputTokens !== usage.output));
  const output = metrics?.outputTokens ?? (!separateTotals ? usage?.output : undefined);
  return <>
    {usage && <div class="turn-usage-heading">
      <span>{strategyLabel(usage.strategy)}</span>
      <strong>{usage.unknown ? uiText("费用未知") : usage.subscription
        ? uiText("订阅额度") : uiText("预估 ${0}", usage.estimatedUsd.toFixed(4))}</strong>
    </div>}
    {(cache || output !== undefined) && <div class="tps-tooltip-grid">
      {cache && rate !== undefined && <>
        <strong class="turn-usage-rate">{uiText("主对话缓存命中 {0}%", (rate * 100).toFixed(1))}</strong>
        <div class="turn-cache-track" aria-hidden="true"><div style={{width: rate * 100 + "%"}} /></div>
      </>}
      {cache && <>
        <Row label={uiText("输入合计")}>{number(cache.input + cache.cacheRead + cache.cacheWrite)}</Row>
        <Row label={uiText("缓存读取")}>{number(cache.cacheRead)}</Row>
        <Row label={uiText("新输入")}>{number(cache.input)}</Row>
        <Row label={uiText("缓存写入")}>{number(cache.cacheWrite)}</Row>
      </>}
      {output !== undefined && <Row label={uiText("输出 Tokens")}>
        {number(output)}{metrics?.reasoningTokens ? uiText("（含思考 {0}）", number(metrics.reasoningTokens)) : ""}
      </Row>}
      {rate !== undefined && <small>{uiText("按主对话输入 Token 加权，不含输出和子任务。")}</small>}
    </div>}
    {usage && <div class="turn-usage-notes">
      {rate !== undefined && usage.priorCacheRate !== undefined && usage.priorCacheRate - rate >= .2 &&
        <span class="task-cache-drop">{uiText("较上轮下降 {0} 个百分点，后续请求可能需要重新写入缓存。",((usage.priorCacheRate-rate)*100).toFixed(1))}</span>}
      {usage.cacheDeltaUsd !== undefined && !usage.subscription && !usage.unknown && !usage.children &&
        Math.abs(usage.cacheDeltaUsd) >= .00005 && <span>{uiText(usage.cacheDeltaUsd > 0
          ? "按目录价计，缓存读写比全按普通输入少约 ${0}。"
          : "按目录价计，缓存读写比全按普通输入多约 ${0}。",Math.abs(usage.cacheDeltaUsd).toFixed(4))}</span>}
      {separateTotals && <>
        <strong>{usage.children ? uiText("任务合计（含子任务）") : uiText("任务合计")}</strong>
        <span>{uiText("输入 {0} · 输出 {1} · 缓存读取 {2} · 写入 {3}",
          number(usage.input),number(usage.output),number(usage.cacheRead),number(usage.cacheWrite))}</span>
      </>}
      {(!!usage.children || usage.calls !== metrics?.llmCallCount) &&
        <span>{uiText("{0} 次响应 · {1} 个子任务", usage.calls,usage.children)}</span>}
      <span>{usage.model} · {usage.reason === "locked" ? uiText("手动锁定模型")
        : usage.reason === "speed" ? uiText("参考近期模型响应耗时")
        : usage.reason === "current" ? uiText("沿用当前模型")
        : usage.reason === "capability" ? uiText("根据输入与推理能力选择")
        : usage.reason === "pool" ? uiText("优先使用可用套餐") : uiText("按预估成本选择")}</span>
      {usage.cacheDecision && <span>{usage.cacheDecision === "reuse"
        ? uiText("选模时参考了上轮缓存，实际命中以本轮记录为准。")
        : uiText("本轮切换了模型，选模时按无缓存比较。")}</span>}
    </div>}
    {turn.contextReuse && <ContextDetails info={turn.contextReuse} />}
  </>;
}

export function formatDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

export function formatMessageTimestamp(ts: number | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function ReplyModelDetails({ model, language }: { model: TurnModelInfo; language: Language }) {
  return (
    <dl class="tps-tooltip-grid tps-model-fields">
      {model.name && model.name !== model.id ? (
        <div class="tps-tooltip-row"><dt>{uiText("模型名称")}</dt><dd>{model.name}</dd></div>
      ) : null}
      <div class="tps-tooltip-row"><dt>{uiText("模型 ID")}</dt><dd class="mono">{model.id}</dd></div>
      <div class="tps-tooltip-row"><dt>{uiText("供应商")}</dt><dd class="mono">{model.provider}</dd></div>
      {model.thinkingLevel ? (
        <div class="tps-tooltip-row"><dt>{uiText("思考强度")}</dt><dd>{thinkingLevelText(model.thinkingLevel)}</dd></div>
      ) : null}
      {model.contextWindow !== undefined ? (
        <div class="tps-tooltip-row"><dt>{uiText("上下文窗口")}</dt><dd class="mono">{model.contextWindow.toLocaleString(language)}</dd></div>
      ) : null}
      {model.maxTokens !== undefined ? (
        <div class="tps-tooltip-row"><dt>{uiText("模型输出上限")}</dt><dd class="mono">{model.maxTokens.toLocaleString(language)}</dd></div>
      ) : null}
    </dl>
  );
}

function ContextDetails({info}: {info: NonNullable<Turn["contextReuse"]>}) {
  const changes = [info.systemChanged && uiText("系统提示词"), info.toolsChanged && uiText("工具定义"),
    info.modelChanged && uiText("模型")].filter(Boolean).join(" · ");
  return <div class="turn-usage-notes context-details">
    {!info.bytes && <strong>{uiText("请求变化")}</strong>}
    {info.bytes > 0 && <>
      <strong>{uiText("模型输入少传 {0} KiB",(info.bytes/1024).toFixed(1))}</strong>
      {!!info.readReferences && <span>{uiText("各次请求合计引用相同文件内容 {0} 次。每次读取都实际执行。",info.readReferences)}</span>}
      {info.repeats > 0 && <span>{uiText("各次请求合计折叠 {0} 行重复日志。",info.repeats)}</span>}
      <span>{uiText("按文本字节统计，原始记录保留。实际费用取决于模型和缓存命中情况。")}</span>
    </>}
    {info.comparisons > 0 && <span>{changes ? uiText("相邻请求有变化 · {0}",changes)
      : uiText("相邻请求的系统提示词、工具定义和模型一致。")}</span>}
  </div>;
}


interface Props {
  turn: Turn;
  state: DetailsState | null;
  onChange: (next: DetailsState | null) => void;
}

export function TurnDetails({ turn, state, onChange }: Props) {
  const id = useId();
  const language = useLanguage();
  const wrap = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const open = !!state;
  const tps = turn.metrics?.decodeTps?.toFixed(1);
  const mainUsage = turn.cacheUsage ?? (turn.taskUsage?.children === 0 ? turn.taskUsage : undefined);
  const rate = mainUsage && cacheRate(mainUsage);
  const tabs: { key: Tab; label: string }[] = [];
  if (turn.metrics || turn.userMessage.timestamp || turn.completedAt || turn.toolCalls.length || turn.inputWaitMs || turn.retryWaitMs)
    tabs.push({key:"performance", label:uiText("性能概览")});
  if (turn.cacheUsage || turn.metrics || turn.taskUsage || turn.contextReuse)
    tabs.push({key:"usage", label:uiText("Token 与费用")});
  if (turn.modelsUsed?.length) tabs.push({key:"models", label:uiText("模型参数")});
  const first = tabs[0]?.key;
  const active = tabs.find(tab => tab.key === state?.tab)?.key ?? first;

  function close(restore = false) {
    window.clearTimeout(timer.current);
    onChange(null);
    if (restore) opener.current?.focus({ preventScroll: true });
    opener.current = null;
  }

  function toggle(tab: Tab, button: HTMLButtonElement) {
    opener.current = button;
    window.clearTimeout(timer.current);
    if (state?.pinned && active === tab) close();
    else onChange({tab, pinned:true});
  }

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    const box = panel.current;
    const anchor = wrap.current;
    if (!open || !box || !anchor) return;
    const feed = anchor.closest(".feed-scroll");
    // Keep the DOM relationship for hover and focus, but escape the feed's
    // scroll fade and the floating "Back to latest" button in the top layer.
    if (supportsPopover && !box.matches(":popover-open")) box.showPopover();
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = feed?.getBoundingClientRect();
      const left = Math.max(0, bounds?.left ?? 0) + 10;
      const right = Math.min(innerWidth, bounds?.right ?? innerWidth) - 10;
      const top = Math.max(0, bounds?.top ?? 0);
      const bottom = Math.min(innerHeight, bounds?.bottom ?? innerHeight);
      if (rect.bottom < top || rect.top > bottom) {
        close();
        return;
      }
      const above = rect.top - top - 16;
      const below = bottom - rect.bottom - 16;
      const down = above < 360 && below > above;
      box.style.width = Math.min(390, right - left) + "px";
      const x = Math.max(left, Math.min(rect.left, right - box.offsetWidth));
      box.style.left = (supportsPopover ? x : x - rect.left) + "px";
      const room = down ? below : above;
      // On short screens let a pinned panel use the full reading area.
      if (supportsPopover && box.dataset.pinned && room < 220) {
        box.style.top = top + 8 + "px";
        box.style.bottom = "auto";
        box.style.maxHeight = Math.max(100, bottom - top - 16) + "px";
      } else {
        box.style.maxHeight = Math.min(410, Math.max(90, room)) + "px";
        box.style.top = down ? (supportsPopover ? rect.bottom + 8 + "px" : "calc(100% + 8px)") : "auto";
        box.style.bottom = down ? "auto" : (supportsPopover ? innerHeight - rect.top + 8 + "px" : "calc(100% + 8px)");
      }
    };
    place();
    const observer = new ResizeObserver(place);
    if (feed) observer.observe(feed);
    observer.observe(anchor);
    const outside = (e: Event) => {
      if (!anchor.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close(box.contains(document.activeElement));
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    feed?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", place);
      feed?.removeEventListener("scroll", place);
    };
  }, [open, state?.pinned]);

  if (!first) return null;
  const controls = { "aria-expanded":open, "aria-controls":id };
  return <div ref={wrap} class={`turn-tps-wrap${open ? " is-open" : ""}`}
    onPointerEnter={e => {
      window.clearTimeout(timer.current);
      if (e.pointerType === "mouse" && !open && !document.querySelector(".tps-tooltip[data-pinned]")) {
        onChange({tab:first, pinned:false});
      }
    }}
    onPointerLeave={() => {
      if (state?.pinned || panel.current?.contains(document.activeElement)) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => close(), 200);
    }}>
    {tps && <button type="button" class="turn-tps-pill" {...controls}
      aria-label={uiText("输出速度 {0} tokens 每秒", tps)} onClick={e => toggle("performance", e.currentTarget)}>
      <BoltIcon size={12}/><span class="mono">{tps}</span> tok/s
    </button>}
    {rate !== undefined && <button type="button" class="task-cache-rate" {...controls}
      aria-label={uiText("主对话缓存命中 {0}%", (rate * 100).toFixed(1))} onClick={e => toggle("usage", e.currentTarget)}>
      {uiText("缓存 {0}%", (rate * 100).toFixed(1))}
    </button>}
    <button type="button" class="turn-tps-info-btn" {...controls}
      aria-label={uiText("查看本轮详情")} onClick={e => toggle(active, e.currentTarget)}>
      <InfoIcon size={14}/>
    </button>
    {open && <div id={id} ref={panel} class="tps-tooltip" role="region" aria-labelledby={id+"-title"}
      popover={supportsPopover ? "manual" : undefined} data-pinned={state.pinned ? "true" : undefined}>
      <div class="turn-details-head">
        <strong id={id+"-title"}>{uiText("本轮详情")}</strong>
        <button type="button" class="turn-action-icon-btn" aria-label={uiText("关闭")} onClick={() => close(true)}>
          <CloseIcon size={14}/>
        </button>
      </div>
      <div class="turn-detail-tabs" role="tablist" aria-labelledby={id+"-title"} onKeyDown={e => {
        const i = tabs.findIndex(tab => tab.key === active);
        const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 :
          e.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length :
          e.key === "ArrowRight" ? (i + 1) % tabs.length : -1;
        if (next < 0) return;
        e.preventDefault();
        e.stopPropagation();
        onChange({tab:tabs[next]!.key, pinned:true});
        e.currentTarget.querySelectorAll("button")[next]?.focus({ preventScroll:true });
      }}>
        {tabs.map(({ key, label }) => <button key={key} type="button" role="tab" id={id+"-"+key}
          aria-selected={key === active} aria-controls={id+"-body"} tabIndex={key === active ? 0 : -1}
          onClick={() => onChange({tab:key, pinned:true})}>{label}</button>)}
      </div>
      <div key={active} class="turn-details-body" role="tabpanel" id={id+"-body"} aria-labelledby={id+"-"+active} tabIndex={0}>
        {active === "performance" ? <Performance turn={turn}/> : active === "usage"
          ? <Usage turn={turn} language={language}/>
          : turn.modelsUsed?.map((model, i) => <ReplyModelDetails key={i} model={model} language={language}/>)}
      </div>
    </div>}
  </div>;
}
