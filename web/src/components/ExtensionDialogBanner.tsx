import { serverText, uiText } from "../lib/i18n";
import { useEffect, useState } from "preact/hooks";
import type { ExtensionDialogRequest, ExtensionDialogResponsePayload } from "@shared/types";
import { AskQuestionDialog } from "./AskQuestionDialog";

interface ExtensionDialogBannerProps {
  dialogs: ExtensionDialogRequest[];
  onReviewChanges?: (path:string) => void;
  onRespond: (dialogId: string, response: ExtensionDialogResponsePayload) => Promise<void>;
}

function GoalReview({items,busy,respond,onReviewChanges}:{
  onReviewChanges?: () => void;
  items:string[]; busy:boolean; respond:(confirmed:boolean)=>void
}) {
  const [checked,setChecked] = useState<number[]>([]);
  const single = items.length === 1;
  const describe = (item:string) => {
    const split = item.indexOf(" · ");
    if (split < 0) return serverText(item);
    const label = item.slice(0,split).split("、").map(flag=>serverText(flag)).join(" · ");
    return label + " · " + item.slice(split+3);
  };
  return <section class="ext-dialog-banner goal-review" role="group" aria-labelledby="goal-review-title">
    <div class="ext-dialog-head">
      <span id="goal-review-title">{uiText("交付前核对")}</span>
      {onReviewChanges && <button type="button" class="btn-ghost-sm review-changes-link"
        onClick={onReviewChanges}>{uiText("查看变更")}</button>}
      {!single && <span class="num">{checked.length} / {items.length}</span>}
    </div>
    <div class="goal-review-items">
      {single ? <div class="goal-review-single">{describe(items[0])}</div> : items.map((item,i) => <label key={i}>
        <input type="checkbox" checked={checked.includes(i)} disabled={busy}
          onChange={e => setChecked(e.currentTarget.checked ? [...checked,i] : checked.filter(n=>n!==i))}/>
        <span>{describe(item)}</span>
      </label>)}
    </div>
    <div class="ext-dialog-actions">
      <button type="button" class="btn-secondary" disabled={busy}
        onClick={()=>respond(false)}>{uiText("暂不通过")}</button>
      <button type="button" class="btn-primary" disabled={busy || (!single && checked.length!==items.length)}
        onClick={()=>respond(true)}>{uiText(single ? "已核对，通过" : "确认验收")}</button>
    </div>
  </section>;
}

export function ExtensionDialogBanner({ dialogs, onRespond, onReviewChanges }: ExtensionDialogBannerProps) {
  const active = dialogs[0];
  const [textVal, setTextVal] = useState("");
  const [busy, setBusy] = useState(false);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);

  const activeTimeout = active && "timeout" in active && typeof active.timeout === "number" ? active.timeout : undefined;

  useEffect(() => {
    if (!active) {
      setRemainingSec(null);
      return;
    }
    if (active.method === "editor") {
      setTextVal(active.prefill || "");
    } else {
      setTextVal("");
    }
    setBusy(false);

    if (!activeTimeout || activeTimeout <= 0) {
      setRemainingSec(null);
      return;
    }
    const deadline = active.createdAt + activeTimeout;
    const syncRemaining = () => {
      const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemainingSec(secs);
    };
    syncRemaining();
    const timer = window.setInterval(syncRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [active?.id, activeTimeout, active?.createdAt]);

  if (!active) return null;
  if (active.method === "ask_question") {
    return <AskQuestionDialog dialog={active} queueRemaining={dialogs.length - 1} onRespond={onRespond} />;
  }

  const cost = active.method === "confirm" ? active.executionCost : undefined;
  const submit = async (payload: ExtensionDialogResponsePayload) => {
    if (busy) return;
    setBusy(true);
    try {
      await onRespond(active.id, payload);
    } finally {
      setBusy(false);
    }
  };

  if (active.method === "confirm" && active.goalReview?.length) {
    const path = active.goalReviewPath;
    const review = path && onReviewChanges ? () => onReviewChanges(path) : undefined;
    return <GoalReview onReviewChanges={review} key={active.id} items={active.goalReview} busy={busy}
      respond={confirmed => void submit({confirmed})}/>;
  }
  return (
    <section class="ext-dialog-banner" role="alertdialog" aria-labelledby="ext-dialog-title">
      <div class="ext-dialog-head">
        <span id="ext-dialog-title">{cost ? uiText("仅允许本次任务使用？") : <>{uiText("扩展交互请求 · ")}{active.title}</>}</span>
        <div style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
          {remainingSec !== null ? (
            <span class="ext-dialog-timeout">{uiText("剩余 {0}s · 超时默认拒绝", remainingSec)}</span>
          ) : null}
          {dialogs.length > 1 ? <span style={{ fontSize: "12px" }}>{uiText("队列中还有 ")}{dialogs.length - 1}{uiText(" 项")}</span> : null}
        </div>
      </div>

      {active.method === "confirm" ? (
        <>
          {cost ? <div class="ext-dialog-body">
            <strong>{cost.model}</strong>
            {cost.estimate !== undefined && <> · {uiText("预估 ${0}",cost.estimate.toFixed(4))}</>}
            <div>{cost.decision === "unknown" ? uiText("费用未知，无法保证实际花费在预算内。") :
              cost.decision === "budget" ? uiText("预计超出已设预算。") : uiText("尚未授权自动付费。")}</div>
          </div> : active.message ? <div class="ext-dialog-body">{active.message}</div> : null}
          <div class="ext-dialog-actions">
            <button type="button" class="btn-primary" disabled={busy} onClick={() => void submit({ confirmed: true })}>{cost ? uiText("仅本次任务使用") : uiText("确认同意")}</button>
            {active.acpPermission ? (
              <>
                <button type="button" class="btn-secondary" disabled={busy} onClick={() => void submit({ confirmed: true, acpRemember: "session" })}>
                  {uiText("本会话自动同意")}
                </button>
                <button type="button" class="btn-secondary" disabled={busy} onClick={() => void submit({ confirmed: true, acpRemember: "always" })}>
                  {uiText("始终自动放行")}
                </button>
              </>
            ) : null}
            <button type="button" class="btn-secondary" disabled={busy} onClick={() => void submit({ confirmed: false })}>{uiText("拒绝")}</button>
            {!cost && <button type="button" class="btn-ghost" disabled={busy} onClick={() => void submit({ cancelled: true })}>{uiText("取消")}</button>}
          </div>
        </>
      ) : null}

      {active.method === "select" ? (
        <div class="ext-dialog-actions">
          {active.options.map((opt, idx) => (
            <button
              key={opt}
              type="button"
              class={idx === 0 ? "btn-primary" : "btn-secondary"}
              disabled={busy}
              onClick={() => void submit({ value: opt })}
            >
              {serverText(opt)}
            </button>
          ))}
          {active.acpPermission ? (
            <>
              <button type="button" class="btn-secondary" disabled={busy} onClick={() => void submit({ acpRemember: "session" })}>
                {uiText("本会话自动同意")}
              </button>
              <button type="button" class="btn-secondary" disabled={busy} onClick={() => void submit({ acpRemember: "always" })}>
                {uiText("始终自动放行")}
              </button>
            </>
          ) : null}
          <button type="button" class="btn-ghost" disabled={busy} onClick={() => void submit({ cancelled: true })}>{uiText("取消")}</button>
        </div>
      ) : null}

      {active.method === "input" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit({ value: textVal });
          }}
          style={{ display: "flex", flexDirection: "column", gap: "8px" }}
        >
          <input
            class="ext-dialog-input"
            type="text"
            value={textVal}
            placeholder={active.placeholder || uiText("请输入内容")}
            onInput={(e) => setTextVal((e.target as HTMLInputElement).value)}
            autofocus
          />
          <div class="ext-dialog-actions">
            <button type="submit" class="btn-primary" disabled={busy}>{uiText("提交")}</button>
            <button type="button" class="btn-ghost" disabled={busy} onClick={() => void submit({ cancelled: true })}>{uiText("取消")}</button>
          </div>
        </form>
      ) : null}

      {active.method === "editor" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <textarea
            class="ext-dialog-textarea"
            rows={5}
            value={textVal}
            onInput={(e) => setTextVal((e.target as HTMLTextAreaElement).value)}
            autofocus
          />
          <div class="ext-dialog-actions">
            <button type="button" class="btn-primary" disabled={busy} onClick={() => void submit({ value: textVal })}>{uiText("保存并提交")}</button>
            <button type="button" class="btn-ghost" disabled={busy} onClick={() => void submit({ cancelled: true })}>{uiText("取消")}</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
