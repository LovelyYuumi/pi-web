import { useEffect, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";
import { Dialog } from "./ui/Dialog";

export interface GoalEditTarget {
  mode: "active" | "paused";
  goal: string;
  round: number;
  maxRounds: number;
  streaming: boolean;
}

interface GoalEditModalProps {
  target: GoalEditTarget | null;
  saving: boolean;
  onClose: () => void;
  onSave: (params: { goal: string; maxRounds: number; steer: boolean }) => Promise<void>;
}

export function GoalEditModal({ target, saving, onClose, onSave }: GoalEditModalProps) {
  const [goalText, setGoalText] = useState("");
  const [maxRoundsText, setMaxRoundsText] = useState("20");
  const [steerNow, setSteerNow] = useState(true);
  const [errMsg, setErrMsg] = useState("");

  useEffect(() => {
    if (!target) return;
    setGoalText(target.goal);
    setMaxRoundsText(String(target.maxRounds));
    setSteerNow(true);
    setErrMsg("");
  }, [target]);

  const minRounds = Math.max(1, target?.round ?? 1);
  const parsedCurrentRounds = Math.trunc(Number(maxRoundsText));
  const unchanged = Boolean(
    target &&
      goalText.trim() === target.goal.trim() &&
      Number.isFinite(parsedCurrentRounds) &&
      parsedCurrentRounds === target.maxRounds
  );

  const submit = async () => {
    if (!target || saving) return;
    if (unchanged) {
      onClose();
      return;
    }
    const cleanGoal = goalText.trim();
    if (!cleanGoal) {
      setErrMsg(uiText("目标描述不能为空。"));
      return;
    }
    const parsedRounds = Math.trunc(Number(maxRoundsText));
    if (!Number.isFinite(parsedRounds) || parsedRounds < minRounds || parsedRounds > 100) {
      setErrMsg(uiText("最大轮次须为 {0}–100 之间的整数。", minRounds));
      return;
    }
    setErrMsg("");
    try {
      await onSave({ goal: cleanGoal, maxRounds: parsedRounds, steer: steerNow });
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("更新目标失败"));
    }
  };

  return (
    <Dialog
      open={Boolean(target)}
      onClose={() => {
        if (!saving) onClose();
      }}
      size="m"
      title={target?.mode === "paused" ? uiText("编辑暂停目标") : uiText("中途编辑目标")}
      description={
        target?.mode === "paused"
          ? uiText("修改目标内容或放宽最大轮次后，点击「继续目标」将按新目标从已保存进度接手。")
          : uiText("无需停止或重置当前进度，保存后立即刷新目标指示并在下一步按新目标纠偏推进。")
      }
      footer={
        <div class="goal-edit-footer">
          <button type="button" class="btn-ghost" disabled={saving} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button type="button" class="btn-primary" disabled={saving || !goalText.trim()} onClick={() => void submit()}>
            {saving ? uiText("保存中…") : uiText("保存目标")}
          </button>
        </div>
      }
    >
      <div class="goal-edit-form">
        {errMsg ? (
          <div class="cfg-banner is-danger" role="alert">
            {errMsg}
          </div>
        ) : null}

        <label class="goal-edit-field">
          <span class="goal-edit-label">{uiText("目标描述")}</span>
          <textarea
            class="ui-input goal-edit-textarea"
            rows={5}
            value={goalText}
            disabled={saving}
            placeholder={uiText("清晰描述希望 Agent 达成的最终目标与约束…")}
            onInput={(e) => setGoalText((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
        </label>

        <div class="goal-edit-row">
          <label class="goal-edit-field goal-edit-rounds-field">
            <span class="goal-edit-label">
              {uiText("最大轮次（{0}–100）", minRounds)}
            </span>
            <input
              type="number"
              class="ui-input"
              min={minRounds}
              max={100}
              value={maxRoundsText}
              disabled={saving}
              onInput={(e) => setMaxRoundsText((e.target as HTMLInputElement).value)}
            />
          </label>
          <span class="goal-edit-hint">
            {target ? uiText("当前进度：第 {0} 轮", target.round) : ""}
          </span>
        </div>

        {target?.mode === "active" && target.streaming ? (
          <label class="goal-edit-steer-check">
            <input
              type="checkbox"
              checked={steerNow}
              disabled={saving}
              onChange={(e) => setSteerNow((e.target as HTMLInputElement).checked)}
            />
            <span>{uiText("立即向运行中的 Agent 推送纠偏指令（steer）")}</span>
          </label>
        ) : null}
      </div>
    </Dialog>
  );
}
