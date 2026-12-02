import { memo } from "preact/compat";
import type { Turn } from "@shared/types";
import { SafeMarkdown } from "../lib/markdown";
import { TurnProcessPanel } from "./TurnProcessPanel";

interface TurnItemProps {
  sessionKey: string;
  turn: Turn;
  deferOffscreen: boolean;
  onOpenFile?: (filePath: string) => void;
}

const STATUS_BADGE: Record<Turn["status"], string> = {
  running: "运行中",
  waiting_input: "等待输入",
  completed: "已完成",
  interrupted: "已中断",
  error: "出错"
};

export const TurnItem = memo(function TurnItem({ sessionKey, turn, deferOffscreen, onOpenFile }: TurnItemProps) {
  return (
    <article class={`turn-card ${deferOffscreen ? "turn-deferred" : ""}`} aria-label="对话轮次">
      <div class="turn-question">
        <div class="turn-question-meta">
          <span>
            {turn.userMessage.kind === "command"
              ? "命令"
              : turn.userMessage.kind === "compaction"
                ? "上下文摘要"
                : turn.userMessage.kind === "branch_summary"
                  ? "分支摘要"
                  : "提问"}
          </span>
          <span>{STATUS_BADGE[turn.status]}</span>
        </div>
        <div>{turn.userMessage.text}</div>
        {turn.userMessage.images?.length ? (
          <div class="turn-images">
            {turn.userMessage.images.map((img, idx) => (
              <img key={idx} src={`data:${img.mimeType};base64,${img.data}`} alt={`附件图片 ${idx + 1}`} />
            ))}
          </div>
        ) : null}
      </div>

      <TurnProcessPanel sessionKey={sessionKey} turn={turn} onOpenFile={onOpenFile} />

      {turn.assistantText ? (
        <SafeMarkdown text={turn.assistantText} />
      ) : turn.status === "running" || turn.status === "waiting_input" ? (
        <div style={{ fontSize: "14px", color: "var(--text-muted)" }}>
          {turn.liveStatusText || "正在等待模型响应…"}
        </div>
      ) : null}

      {turn.errorMessage ? (
        <div class="turn-error-box">
          {turn.status === "interrupted" ? "任务已中断：" : "执行出错："}
          {turn.errorMessage}
        </div>
      ) : null}
    </article>
  );
});
