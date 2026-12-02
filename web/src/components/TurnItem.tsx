import { memo } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { SafeMarkdown } from "../lib/markdown";
import { CheckIcon, CopyIcon } from "./Icons";
import { TurnProcessPanel } from "./TurnProcessPanel";

interface TurnItemProps {
  sessionKey: string;
  turn: Turn;
  deferOffscreen: boolean;
  onOpenFile?: (filePath: string) => void;
}

const SYSTEM_KIND_LABEL: Record<"command" | "compaction" | "branch_summary", string> = {
  command: "扩展命令",
  compaction: "上下文压缩摘要",
  branch_summary: "分支摘要"
};

export const TurnItem = memo(function TurnItem({ sessionKey, turn, deferOffscreen, onOpenFile }: TurnItemProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const kind = turn.userMessage.kind;
  const isSystemEntry =
    kind === "command" || kind === "compaction" || kind === "branch_summary";

  const handleCopyReply = async () => {
    if (!turn.assistantText) return;
    try {
      await navigator.clipboard.writeText(turn.assistantText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const canShowCopy = Boolean(turn.assistantText) && turn.status !== "running";

  return (
    <article class={`turn-card ${deferOffscreen ? "turn-deferred" : ""}`} aria-label="对话轮次">
      {isSystemEntry ? (
        <div class="turn-system-row">
          <div class="turn-system-chip">
            <span class="turn-system-kind">{SYSTEM_KIND_LABEL[kind]}</span>
            <span class="turn-system-text">{turn.userMessage.text}</span>
          </div>
        </div>
      ) : (
        <div class="turn-user-row">
          {turn.userMessage.images?.length ? (
            <div class="turn-user-images">
              {turn.userMessage.images.map((img, idx) => (
                <img key={idx} src={`data:${img.mimeType};base64,${img.data}`} alt={`附件图片 ${idx + 1}`} />
              ))}
            </div>
          ) : null}
          {turn.userMessage.text ? (
            <div class="turn-user-bubble">{turn.userMessage.text}</div>
          ) : null}
        </div>
      )}

      <TurnProcessPanel sessionKey={sessionKey} turn={turn} onOpenFile={onOpenFile} />

      {turn.assistantText ? (
        <div class="turn-assistant-wrap">
          <SafeMarkdown text={turn.assistantText} />
          {canShowCopy ? (
            <div class="turn-assistant-actions">
              <button
                type="button"
                class="turn-action-icon-btn"
                onClick={() => void handleCopyReply()}
                title={copied ? "已复制回答" : "复制回答内容"}
                aria-label={copied ? "已复制回答" : "复制回答内容"}
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : turn.status === "running" || turn.status === "waiting_input" ? (
        turn.thinkingBlocks.length === 0 && turn.toolCalls.length === 0 ? null : (
          <div class="turn-live-wait">
            {turn.liveStatusText || "正在生成回复…"}
          </div>
        )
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
