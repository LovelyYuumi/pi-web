import { useRef, useState } from "preact/hooks";
import { serverText, uiText } from "../lib/i18n";
import { ChevronDownIcon, ClockIcon, PencilIcon } from "./Icons";

const reasons = {
  blocked: ["目标已暂停", "核对暂停原因，准备好后继续。"],
  interrupted: ["执行已中断", "先核对工作区，继续时会从已保存的进度接手。"],
  uncertain: ["有操作尚未确认结果", "请先核对文件和外部操作是否已完成，避免重复执行。"],
  auth: ["模型认证失败", "请检查账号登录状态和模型访问权限。"],
  quota: ["模型额度不足", "等待额度恢复，或切换到已授权的模型。"],
  rate: ["模型请求受限", "请稍后继续，当前目标不会再自动发起请求。"],
  provider: ["模型服务异常", "确认模型服务恢复后再继续。"],
  network: ["连接中断或超时", "请检查网络和代理，连接恢复后继续。"],
  context: ["上下文已满", "请先压缩会话上下文，再继续目标。"],
  dependency: ["缺少命令或依赖", "请检查运行环境和项目依赖。"],
  permission: ["环境或权限受限", "请检查目录权限和可用磁盘空间。"],
  check: ["验证命令未通过", "请查看失败输出，确认需要修复的内容。"],
  repeated: ["工具多次失败", "请先核对失败记录，避免重复执行。"],
  authorization: ["修复授权已变化", "请检查执行策略和授权模型。"],
  budget: ["修复费用待核对", "请核对当前预算和可用额度。"],
  repair: ["已到修复上限", "请核对改动。继续后将重新计算修复次数。"],
  review: ["验收未通过", "请核对未完成的验收项。"],
  limit: ["已到轮次上限", "确认仍需执行的工作后，可再授权一轮任务。"]
} as const;

interface Checkpoint {
  checkpoint: string;
  goal: string;
  title?: string;
  verification?: string[];
  reason?: string;
  round: number;
  maxRounds: number;
  cause?: keyof typeof reasons;
  edits?: number;
  progress?: { total: number; passed: number; failed?: number };
}

export function PausedGoal({raw, busy, send, onEdit}: {
  raw: string;
  busy: boolean;
  send: (params:{message:string}) => Promise<void>;
  onEdit?: (goal: { goal: string; round: number; maxRounds: number }) => void;
}) {
  const [sending,setSending] = useState<"resume" | "dismiss">();
  const pending = useRef(false);
  let item: Checkpoint;
  try { item = JSON.parse(raw); } catch { return null; }
  if (!item || !/^[a-f0-9-]{36}$/.test(item.checkpoint) || typeof item.goal !== "string" ||
      !item.goal || !Number.isInteger(item.round) || !Number.isInteger(item.maxRounds)) return null;
  const run = async (action:"resume"|"dismiss") => {
    if (busy || pending.current) return;
    pending.current = true;
    setSending(action);
    try { await send({message:"/goal " + action + " --checkpoint " + item.checkpoint}); }
    catch { /* The caller shows the error and keeps the checkpoint. */ }
    finally { pending.current = false; setSending(undefined); }
  };
  const {cause,progress,edits} = item;
  const [heading, hint] = cause && Object.hasOwn(reasons,cause) ? reasons[cause] : reasons.blocked;
  const title = typeof item.title === "string" && item.title || item.goal;
  const reason = typeof item.reason === "string" ? serverText(item.reason) : "";
  const uncertain = cause === "uncertain";
  return <section class="goal-recovery" aria-label={uiText("目标已暂停")}>
    <details key={item.checkpoint} open={uncertain}>
      <summary>
        <ClockIcon size={15}/>
        <strong>{uiText(heading)}</strong>
        <span>{title}</span>
        <ChevronDownIcon size={14} class="recovery-chevron"/>
      </summary>
      <div class="recovery-body">
        {reason && <p>{reason}</p>}
        <p>{uiText(hint)} {item.verification?.length ? uiText("继续后会重新验证已批准的命令。") : null}</p>
        <div class="recovery-progress">
          <span>{uiText("第 {0}/{1} 轮",item.round,item.maxRounds)}</span>
          {typeof edits === "number" && edits > 0 && <span>{uiText("已记录 {0} 次编辑",edits)}</span>}
          {progress && Number.isInteger(progress.total) && Number.isInteger(progress.passed) &&
            <span>{uiText("暂停前命令通过 {0}/{1} 项",progress.passed,progress.total)}</span>}
          {Number.isInteger(progress?.failed) && <span>{uiText("第 {0} 项未通过",progress?.failed)}</span>}
        </div>
      </div>
    </details>
    <div class="recovery-actions">
      {onEdit ? (
        <button
          type="button"
          class="btn-ghost-sm"
          disabled={busy || !!sending}
          onClick={() => onEdit({ goal: item.goal, round: item.round, maxRounds: item.maxRounds })}
        >
          <PencilIcon size={12} />
          <span>{uiText("编辑目标")}</span>
        </button>
      ) : null}
      <button type="button" class="btn-ghost-sm" disabled={busy || !!sending}
        title={uiText("搁置仅隐藏提醒，保留历史记录。")} onClick={() => run("dismiss")}>
        {uiText(sending==="dismiss" ? "正在搁置…" : "搁置")}
      </button>
      <button type="button" class="btn-primary-sm" disabled={busy || !!sending} onClick={() => run("resume")}>
        {sending==="resume" ? uiText("正在继续…") : item.round >= item.maxRounds
          ? uiText("再授权最多 {0} 轮",item.maxRounds) : uiText(uncertain ? "核对后继续" : "继续目标")}
      </button>
    </div>
  </section>;
}
