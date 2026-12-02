import { useEffect, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { TurnItem } from "./TurnItem";

interface TurnListProps {
  sessionKey: string;
  projectName: string;
  cwd: string;
  turns: Turn[];
  onPickStarterPrompt: (text: string) => void;
  onOpenFile?: (filePath: string) => void;
}

const STARTER_PROMPTS = [
  "梳理这个项目的目录结构与核心入口",
  "检查 git status 与最近改动，列出潜在风险",
  "运行项目测试并汇报失败原因"
];

export function TurnList({ sessionKey, projectName, cwd, turns, onPickStarterPrompt, onOpenFile }: TurnListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const [showJumpBtn, setShowJumpBtn] = useState(false);

  const checkNearBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distance <= 72;
    nearBottomRef.current = isNear;
    setShowJumpBtn(!isNear && turns.length > 0);
  };

  useEffect(() => {
    nearBottomRef.current = true;
    setShowJumpBtn(false);
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [sessionKey]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (nearBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const lastTurn = turns[turns.length - 1];
  const lastSignature = lastTurn
    ? `${lastTurn.id}:${lastTurn.assistantText.length}:${lastTurn.status}:${lastTurn.toolCalls.length}:${lastTurn.liveStatusText}`
    : "empty";

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (nearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns.length, lastSignature]);

  const scrollToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = true;
    setShowJumpBtn(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const deferCutoff = Math.max(0, turns.length - 6);

  return (
    <div class="feed-wrap">
      <div ref={scrollRef} class="feed-scroll" onScroll={checkNearBottom}>
        <div class="feed-column">
          {turns.length === 0 ? (
            <section class="empty-masthead">
              <div class="empty-monogram" aria-hidden="true">π</div>
              <h1 class="empty-title">{projectName}</h1>
              <div class="empty-path-pill">{cwd}</div>
              <p class="empty-subtitle">
                复用本机已配置好的 Pi 模型、订阅与扩展。每轮回答优先展示结果，工具调用与思考摘要默认收起，需要时可随时展开。
              </p>
              <div class="starter-chips" aria-label="快捷开场提问">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    class="starter-chip"
                    onClick={() => onPickStarterPrompt(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </section>
          ) : (
            turns.map((turn, idx) => (
              <TurnItem
                key={turn.id}
                sessionKey={sessionKey}
                turn={turn}
                deferOffscreen={idx < deferCutoff}
                onOpenFile={onOpenFile}
              />
            ))
          )}
        </div>
      </div>

      {showJumpBtn ? (
        <button type="button" class="scroll-latest-btn" onClick={scrollToLatest}>
          ↓ 回到最新
        </button>
      ) : null}
    </div>
  );
}
