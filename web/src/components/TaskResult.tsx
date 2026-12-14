import { useMemo, useState } from "preact/hooks";
import { apiFetch } from "../lib/api";
import type { Turn, TurnToolCall } from "@shared/types";
import { checkEvidence, primaryCheck, checkLabel } from "../lib/verification";
import { uiText } from "../lib/i18n";
import { redactExportSecrets } from "@shared/export-redact";
import { formatDurationMs } from "./TurnDetails";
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

export function TaskResult({ turn, sessionKey, onRepair }: {
  turn: Turn;
  sessionKey: string;
  onRepair?: (sessionKey: string, text: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const checks = useMemo(() => checkEvidence(turn.toolCalls), [turn.toolCalls]);
  const accepted = turn.toolCalls.find(call => call.goalAcceptance)?.goalAcceptance;
  if (!accepted && !checks.length) return null;
  const latest = primaryCheck(checks);
  const title = checkLabel(latest, turn);
  const retestedCommand = latest?.status === "reported" && !turn.fileChanges?.some(f => f.reverted)
    ? latest.command : undefined;
  const problem = latest?.status === "failed";
  const repair = problem && onRepair && <button type="button" class="ui-btn ui-btn-secondary task-repair" onClick={() =>
    onRepair(sessionKey, uiText("请根据本轮失败记录继续修复，并重新验证 {0}。", redactExportSecrets(latest.command)))}>
    {uiText("继续修复")}
  </button>;
  return <div class="turn-assistant-wrap task-result">
    <details onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <ChevronRightIcon size={13} />
        {accepted && <span class="task-acceptance">{accepted.partial ? uiText("部分复核") : accepted.reviewed
          ? uiText("已复核 {0} 个文件",accepted.reviewed) : uiText("方案验收记录")}</span>}
        {latest && <span class={problem ? "check-failed" : ""}>{title}</span>}
        <span>{problem ? uiText("失败详情") : uiText("查看验收记录")}</span>
      </summary>
      {expanded && <>
        {accepted && <div class="task-times">
          {!!accepted.requirements && <strong>{uiText("已关联 {0} 项需求",accepted.requirements)}</strong>}
          <span>{uiText("命令成功 {0} 项 · 手动确认 {1} 项",accepted.commands,accepted.manual)}</span>
          {!!accepted.repairs && <span>{uiText("自动修复 {0} 次",accepted.repairs)}</span>}
          {!!accepted.outside && <span>{uiText("已确认 {0} 个计划外文件",accepted.outside)}</span>}
          {accepted.partial && <span>{uiText("已复核 {0} 个文件",accepted.reviewed ?? 0)} · {uiText("部分改动未纳入本地复核，请查看文件差异。")}</span>}
          <span>{uiText("仅反映当时的验收结果。")}</span>
        </div>}
        {repair}
        {!!checks.length && <p>{uiText("以下为本轮执行记录，不代表当前文件已通过验证。")}</p>}
        {checks.length > 1 && <p>{uiText("优先显示尚未解决的失败，检查记录按时间倒序排列。")}</p>}
        {latest && [latest,...checks.filter(check => check !== latest).reverse()].map((check,i) => <div class="task-check" key={i}>
          <div class="task-times">
            <strong class={check.status === "failed" ? "check-failed" : ""}>{check.status === "changed" && retestedCommand === check.command
              ? uiText("历史记录 · 已重新测试") : checkLabel(check, turn)}</strong>
            {check.recordedAt && Number.isFinite(check.recordedAt) ? <span>{new Date(check.recordedAt).toLocaleString()}</span> : null}
            {check.durationMs !== undefined && check.durationMs >= 0 && <span>{formatDurationMs(check.durationMs)}</span>}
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
      </>}
    </details>
    {!expanded && repair}
  </div>;
}
