import { useMemo, useState } from "preact/hooks";
import { cacheRate } from "@shared/execution";
import { apiFetch } from "../lib/api";
import type { Turn, TurnToolCall } from "@shared/types";
import { checkEvidence, primaryCheck, checkLabel, toolWallTime } from "../lib/verification";
import { uiText } from "../lib/i18n";
import { redactExportSecrets } from "@shared/export-redact";
import { strategyLabel } from "./ExecutionDialog";
import { ChevronRightIcon } from "./Icons";

function CheckVersion({sessionKey,base}: {sessionKey: string; base: NonNullable<TurnToolCall["checkBase"]>}) {
  const [busy,setBusy] = useState(false);
  const [result,setResult] = useState("");
  async function compare() {
    setBusy(true);
    setResult("");
    try {
      const {base:now} = await apiFetch<{base?: typeof base}>(`/api/sessions/${encodeURIComponent(sessionKey)}/check-version`);
      setResult(!now ? uiText("无法读取当前 Git 状态。") :
        now.head !== base.head ? uiText("提交已变化，请复测。") :
        now.dirty || base.dirty ? uiText("存在未提交变更，无法确认内容一致，请复测。") :
        uiText("提交相同，两次检查时均无可见改动。"));
    } catch { setResult(uiText("无法读取当前 Git 状态。")); }
    finally { setBusy(false); }
  }
  return <div class="task-times">
    <button type="button" class="btn-ghost-sm task-retest" disabled={busy} onClick={compare}>
      {busy ? uiText("检测中…") : uiText("核对当前版本")}
    </button>
    <span role="status">{result}</span>
  </div>;
}

function ContextDetails({info}: {info: NonNullable<Turn["contextReuse"]>}) {
  const changes = [info.systemChanged && uiText("系统提示词"), info.toolsChanged && uiText("工具定义"),
    info.modelChanged && uiText("模型")].filter(Boolean).join(" · ");
  return <div class="task-cost context-details">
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

function TaskTimings({ turn }: { turn: Turn }) {
  const metrics = turn.metrics;
  const parts = [
    [uiText("首次输出"),metrics?.ttftMs],
    [uiText("模型响应"),metrics?.llmDurationMs],
    [uiText("生成用时"),metrics?.decodeDurationMs],
    [uiText("工具执行"),toolWallTime(turn.toolCalls)],
    [uiText("等待确认"),turn.inputWaitMs],
    [uiText("重试等待（{0} 次）",turn.retryCount),turn.retryWaitMs]
  ] as const;
  return <div class="task-times">{parts.map(([name,ms]) =>
    ms !== undefined && Number.isFinite(ms) && ms >= 0 && <span key={name}>{name} <b class="num">{duration(ms)}</b></span>
  )}</div>;
}

function duration(ms: number) {
  return ms < 1000 ? Math.round(ms) + " ms" : (ms/1000).toFixed(2) + " s";
}

export function TaskResult({ turn, sessionKey, onRepair }: {
  turn: Turn;
  sessionKey: string;
  onRepair?: (sessionKey: string, text: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const checks = useMemo(() => checkEvidence(turn.toolCalls), [turn.toolCalls]);
  const usage = turn.taskUsage;
  const cache = turn.cacheUsage;
  const rate = cache && cacheRate(cache);
  const cacheText = rate !== undefined ? uiText("主对话缓存命中 {0}%", (rate*100).toFixed(1)) : undefined;
  const accepted = turn.toolCalls.find(call => call.goalAcceptance)?.goalAcceptance;
  if (!accepted && !checks.length && !usage && !cache?.cacheRead && !turn.contextReuse?.bytes && !turn.fileChanges?.length && !turn.inputWaitMs && !turn.retryCount) return null;
  const latest = primaryCheck(checks);
  const title = checkLabel(latest, turn);
  const retestedCommand = latest?.status === "reported" && !turn.fileChanges?.some(f => f.reverted)
    ? latest.command : undefined;
  const problem = latest?.status === "failed";
  return <div class="turn-assistant-wrap task-result">
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <ChevronRightIcon size={13} />
        {accepted && <span class="task-acceptance">{accepted.partial ? uiText("部分复核") : accepted.reviewed
          ? uiText("已复核 {0} 个文件",accepted.reviewed) : uiText("方案验收记录")}</span>}
        {checks.length || turn.fileChanges?.length ? <span class={problem ? "check-failed" : ""}>{title}</span> : null}
        {usage && <span>{strategyLabel(usage.strategy)} · {usage.unknown ? uiText("费用未知") :
          usage.subscription ? uiText("订阅额度") : uiText("预估 ${0}", usage.estimatedUsd.toFixed(4))}</span>}
        {cacheText && <span class="task-cache-rate num">{cacheText}</span>}
        {!!turn.contextReuse?.bytes && <span class="num">{uiText("少传 {0} KiB",(turn.contextReuse.bytes/1024).toFixed(1))}</span>}
        <span>{problem ? uiText("失败详情") : uiText("任务明细")}</span>
      </summary>
      {expanded && <>
        <TaskTimings turn={turn} />
        {accepted && <div class="task-times">
          {!!accepted.requirements && <strong>{uiText("已关联 {0} 项需求",accepted.requirements)}</strong>}
          <span>{uiText("命令成功 {0} 项 · 手动确认 {1} 项",accepted.commands,accepted.manual)}</span>
          {!!accepted.repairs && <span>{uiText("自动修复 {0} 次",accepted.repairs)}</span>}
          {!!accepted.outside && <span>{uiText("已确认 {0} 个计划外文件",accepted.outside)}</span>}
          {accepted.partial && <span>{uiText("已复核 {0} 个文件",accepted.reviewed ?? 0)} · {uiText("部分改动未纳入本地复核，请查看文件差异。")}</span>}
          <span>{uiText("仅反映当时的验收结果。")}</span>
        </div>}
        {problem && latest && onRepair && <button type="button" class="ui-btn ui-btn-secondary task-repair" onClick={() =>
          onRepair(sessionKey, uiText("请根据本轮失败记录继续修复，并重新验证 {0}。", redactExportSecrets(latest.command)))}>
          {uiText("继续修复")}
        </button>}
        {!!checks.length && <p>{uiText("以下为本轮执行记录，不代表当前文件已通过验证。")}</p>}
        {checks.length > 1 && <p>{uiText("优先显示尚未解决的失败，检查记录按时间倒序排列。")}</p>}
        {latest && [latest,...checks.filter(check => check !== latest).reverse()].map((check,i) => <div class="task-check" key={i}>
          <div class="task-times">
            <strong class={check.status === "failed" ? "check-failed" : ""}>{check.status === "changed" && retestedCommand === check.command
              ? uiText("历史记录 · 已重新测试") : checkLabel(check, turn)}</strong>
            {check.recordedAt && Number.isFinite(check.recordedAt) ? <span>{new Date(check.recordedAt).toLocaleString()}</span> : null}
            {check.durationMs !== undefined && check.durationMs >= 0 && <span>{duration(check.durationMs)}</span>}
          </div>
          <code>{redactExportSecrets(check.command)}</code>
          <span>{check.exitCode === undefined ? uiText("未提供退出码") : uiText("退出码 {0}", check.exitCode)}
            {" · "}{check.checkBase ? uiText("执行前 {0}",check.checkBase.head.slice(0,10)) : uiText("版本未记录")}
            {check.checkBase?.dirty && uiText(" · 含未提交内容")}</span>
          {check.checkBase && <CheckVersion key={check.checkBase.head + ":" + check.recordedAt} sessionKey={sessionKey} base={check.checkBase} />}
          {check.output && <pre>{redactExportSecrets(check.output)}</pre>}
          {onRepair && <button type="button" class="btn-ghost-sm task-retest" onClick={() => onRepair(sessionKey,
            uiText("请核对当前工作目录和权限，复测这条历史命令并报告结果。命令可能已脱敏，请先确认参数。\n{0}",redactExportSecrets(check.command)))}>
            {uiText("添加复测请求到草稿")}
          </button>}
          {check.partial && <span>{uiText("仅显示部分输出，请在执行步骤中查看详情。")}</span>}
        </div>)}
        {(cacheText || turn.contextReuse) && <div class="task-input-report">
          {cache && cacheText && <div class="task-cost">
            <strong>{cacheText}</strong>
            <span>{uiText("读取 {0} / 输入合计 {1} · 含新输入 {2} 和缓存写入 {3}",cache.cacheRead,cache.input+cache.cacheRead+cache.cacheWrite,cache.input,cache.cacheWrite)}</span>
            <span>{uiText("按主对话输入 Token 加权，不含输出和子任务。")}</span>
            {rate !== undefined && usage?.priorCacheRate !== undefined && usage.priorCacheRate - rate >= .2 &&
              <span class="task-cache-drop">{uiText("较上轮下降 {0} 个百分点，后续请求可能需要重新写入缓存。",((usage.priorCacheRate-rate)*100).toFixed(1))}</span>}
            {usage?.cacheDeltaUsd !== undefined && !usage.subscription && !usage.unknown && !usage.children &&
              Math.abs(usage.cacheDeltaUsd) >= .00005 && <span>{uiText(usage.cacheDeltaUsd > 0
                ? "按目录价计，缓存读写比全按普通输入少约 ${0}。"
                : "按目录价计，缓存读写比全按普通输入多约 ${0}。",Math.abs(usage.cacheDeltaUsd).toFixed(4))}</span>}
            {usage?.cacheDecision && <span>{usage.cacheDecision === "reuse"
              ? uiText("选模时参考了上轮缓存，实际命中以本轮记录为准。")
              : uiText("本轮切换了模型，选模时按无缓存比较。")}</span>}
          </div>}
          {turn.contextReuse && <ContextDetails info={turn.contextReuse} />}
        </div>}
        {usage && <div class="task-cost task-model-line">
          <strong>{usage.model}</strong>
          <span>{usage.reason === "locked" ? uiText("手动锁定模型")
            : usage.reason === "speed" ? uiText("参考近期模型响应耗时")
            : usage.reason === "current" ? uiText("沿用当前模型")
            : usage.reason === "capability" ? uiText("根据输入与推理能力选择")
            : usage.reason === "pool" ? uiText("优先使用可用套餐") : uiText("按预估成本选择")}</span>
          <span>{uiText("{0} 次响应 · {1} 个子任务", usage.calls,usage.children)}</span>
          <span>{uiText("输入 {0} · 输出 {1} · 缓存读取 {2} · 写入 {3}", usage.input, usage.output, usage.cacheRead, usage.cacheWrite)}</span>
        </div>}
        {!checks.length && !!turn.fileChanges?.length && <p>{uiText("没有可核实的测试摘要，请查看执行记录。")}</p>}
      </>}
    </details>
  </div>;
}
