import { uiText, useLanguage, serverText } from "../lib/i18n";
import { TurnFiles } from "./TurnFiles";
import { memo } from "preact/compat";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { SafeMarkdown } from "../lib/markdown";
import { BoltIcon, CheckIcon, CopyIcon, InfoIcon } from "./Icons";
import { TurnProcessPanel } from "./TurnProcessPanel";

interface TurnItemProps {
  cwd: string;
  sessionKey: string;
  turn: Turn;
  deferOffscreen: boolean;
  highlighted?: boolean;
  onOpenChanges: () => void;
  onOpenFile?: (filePath: string, type?: "file" | "diff") => void;
}

const SYSTEM_KIND_LABEL: Record<"command" | "compaction" | "branch_summary", string> = {
  command: "扩展命令",
  compaction: "上下文压缩摘要",
  branch_summary: "分支摘要"
};

function formatDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

export const TurnItem = memo(function TurnItem({ cwd, sessionKey, turn, deferOffscreen, highlighted = false, onOpenFile, onOpenChanges }: TurnItemProps) {
  const language = useLanguage();
  const [copied, setCopied] = useState(false);
  const [tpsTipOpen, setTpsTipOpen] = useState(false);
  const [tpsHover, setTpsHover] = useState(false);
  const [tpsDirDown, setTpsDirDown] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const tpsWrapRef = useRef<HTMLDivElement>(null);

  const updateTpsDirection = () => {
    const rect = tpsWrapRef.current?.getBoundingClientRect();
    if (rect) {
      setTpsDirDown(rect.top < 310);
    }
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!tpsTipOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (tpsWrapRef.current && !tpsWrapRef.current.contains(e.target as Node)) {
        setTpsTipOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTpsTipOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tpsTipOpen]);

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
  const answer = useMemo(() => <SafeMarkdown text={turn.assistantText} />, [turn.assistantText, language]);
  const metrics = turn.metrics;
  const hasDecodeTps = metrics?.decodeTps !== undefined && turn.status !== "running";
  const shouldDefer = deferOffscreen && !tpsTipOpen && !tpsHover;

  return (
    <article
      data-turn-id={turn.id}
      class={`turn-card ${shouldDefer ? "turn-deferred" : ""} ${highlighted ? "is-jump-highlight" : ""}`}
      aria-label={uiText("对话轮次")}
    >
      {isSystemEntry ? (
        <div class="turn-system-row">
          <div class="turn-system-chip">
            <span class="turn-system-kind">{uiText(SYSTEM_KIND_LABEL[kind])}</span>
            <span class="turn-system-text">{kind === "command" ? turn.userMessage.text : uiText(turn.userMessage.text)}</span>
          </div>
        </div>
      ) : (
        <div class="turn-user-row">
          {turn.userMessage.images?.length ? (
            <div class="turn-user-images">
              {turn.userMessage.images.map((img, idx) => (
                <img key={idx} src={`data:${img.mimeType};base64,${img.data}`} alt={uiText("附件图片 {0}", idx + 1)} />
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
          {answer}
          {(canShowCopy || hasDecodeTps) ? (
            <div class="turn-assistant-actions">
              {canShowCopy ? (
                <button
                  type="button"
                  class="turn-action-icon-btn"
                  onClick={() => void handleCopyReply()}
                  data-tooltip={copied ? uiText("已复制回答") : uiText("复制回答内容")}
                  aria-label={copied ? uiText("已复制回答") : uiText("复制回答内容")}
                >
                  {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  <span>{copied ? uiText("已复制") : uiText("复制")}</span>
                </button>
              ) : null}

              {hasDecodeTps && metrics ? (
                <div
                  ref={tpsWrapRef}
                  class={`turn-tps-wrap ${tpsTipOpen ? "is-open" : ""}`}
                  onMouseEnter={() => {
                    updateTpsDirection();
                    setTpsHover(true);
                  }}
                  onMouseLeave={() => setTpsHover(false)}
                  onFocusIn={updateTpsDirection}
                >
                  <span class="turn-tps-pill" aria-label={uiText("输出速度 {0} tokens 每秒", metrics.decodeTps!.toFixed(1))}>
                    <BoltIcon size={12} />
                    <span class="mono">{metrics.decodeTps!.toFixed(1)}</span>
                    <span>tok/s</span>
                  </span>
                  <button
                    type="button"
                    class="turn-tps-info-btn"
                    aria-label={uiText("查看 TPS 计算说明")}
                    aria-expanded={tpsTipOpen}
                    onClick={() => {
                      updateTpsDirection();
                      setTpsTipOpen((v) => !v);
                    }}
                  >
                    <InfoIcon size={13} />
                  </button>

                  <div class={`tps-tooltip ${tpsDirDown ? "dir-down" : ""}`} role="tooltip">
                    <div class="tps-tooltip-head">
                      <span>{uiText("输出速度（Decode TPS）")}</span>
                      <span class="tps-tooltip-value mono">{metrics.decodeTps!.toFixed(1)} tok/s</span>
                    </div>
                    <p class="tps-tooltip-desc">{uiText("公式：输出总 Tokens ÷ 纯生成耗时。Token 数取自模型返回的权威 ")}<code>usage.output</code>{uiText("（含思考、正文与工具调用参数），耗时仅统计首个输出分片到达至流结束的纯解码时间，自动剔除首字等待（TTFT）与本地工具执行耗时。")}</p>
                    <div class="tps-tooltip-grid">
                      <div class="tps-tooltip-row">
                        <span>{uiText("输出 Tokens")}</span>
                        <span class="mono">
                          {metrics.outputTokens.toLocaleString(language)}
                          {metrics.reasoningTokens ? uiText("（含思考 {0}）", metrics.reasoningTokens.toLocaleString(language)) : ""}
                        </span>
                      </div>
                      {metrics.decodeDurationMs ? (
                        <div class="tps-tooltip-row">
                          <span>{uiText("纯生成耗时")}</span>
                          <span class="mono">{formatDurationMs(metrics.decodeDurationMs)}</span>
                        </div>
                      ) : null}
                      {metrics.ttftMs !== undefined ? (
                        <div class="tps-tooltip-row">
                          <span>{uiText("首字延迟 (TTFT)")}</span>
                          <span class="mono">{formatDurationMs(metrics.ttftMs)}</span>
                        </div>
                      ) : null}
                      {metrics.e2eTps !== undefined ? (
                        <div class="tps-tooltip-row">
                          <span>{uiText("含首字均速 (E2E)")}</span>
                          <span class="mono">{metrics.e2eTps.toFixed(1)} tok/s</span>
                        </div>
                      ) : null}
                      {metrics.llmCallCount > 1 ? (
                        <div class="tps-tooltip-row">
                          <span>{uiText("模型调用步数")}</span>
                          <span class="mono">{metrics.llmCallCount}{uiText(" 次")}</span>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : turn.status === "running" || turn.status === "waiting_input" ? (
        turn.thinkingBlocks.length === 0 && turn.toolCalls.length === 0 ? null : (
          <div class="turn-live-wait">
            {serverText(turn.liveStatusText) || uiText("正在生成回复…")}
          </div>
        )
      ) : null}

      {turn.errorMessage || turn.status === "error" ? (
        <div class="turn-error-box">
          {turn.status === "interrupted" ? uiText("任务已中断：") : uiText("执行出错：")}
          {turn.errorMessage || uiText("模型请求失败")}
        </div>
      ) : null}
      {turn.status !== "running" && turn.status !== "waiting_input" && (
        <TurnFiles sessionKey={sessionKey} cwd={cwd} turn={turn} onOpenFile={onOpenFile} onOpenChanges={onOpenChanges} />
      )}
    </article>
  );
});
