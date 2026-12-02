import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";

interface ConversationRailProps {
  turns: Turn[];
  activeTurnId: string;
  onJumpToTurn: (turnId: string) => void;
}

function summarizeSnippet(raw: string, maxLen: number): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " [代码块] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function describeTurnFallback(turn: Turn): string {
  if (turn.status === "running" || turn.status === "waiting_input") {
    return turn.liveStatusText || "正在生成回答…";
  }
  if (turn.errorMessage) {
    return `出错：${turn.errorMessage}`;
  }
  if (turn.stats.toolCallCount > 0) {
    return `调用了 ${turn.stats.toolCallCount} 次工具`;
  }
  return "等待回答";
}

export function ConversationRail({ turns, activeTurnId, onJumpToTurn }: ConversationRailProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [cardTopPx, setCardTopPx] = useState(0);
  const railRef = useRef<HTMLDivElement>(null);
  const leaveTimerRef = useRef<number | null>(null);

  const items = useMemo(
    () =>
      turns.map((turn, idx) => ({
        turn,
        index: idx,
        question: summarizeSnippet(turn.userMessage.text, 100) || (turn.userMessage.images?.length ? "（图片提问）" : `第 ${idx + 1} 轮对话`),
        answer: summarizeSnippet(turn.assistantText, 160) || describeTurnFallback(turn)
      })),
    [turns]
  );

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (hoveredIdx !== null && hoveredIdx >= items.length) {
      setHoveredIdx(null);
    }
  }, [items.length, hoveredIdx]);

  const cancelLeave = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const scheduleLeave = () => {
    cancelLeave();
    leaveTimerRef.current = window.setTimeout(() => {
      setHoveredIdx(null);
      leaveTimerRef.current = null;
    }, 150);
  };

  const focusTick = (idx: number, targetEl?: HTMLElement | null) => {
    cancelLeave();
    setHoveredIdx(idx);
    if (targetEl && railRef.current) {
      const railRect = railRef.current.getBoundingClientRect();
      const tickRect = targetEl.getBoundingClientRect();
      const rawTop = tickRect.top - railRect.top - 14;
      const maxTop = Math.max(0, railRect.height - 96);
      setCardTopPx(Math.max(0, Math.min(maxTop, rawTop)));
    }
  };

  const handleJump = (turnId: string) => {
    cancelLeave();
    setHoveredIdx(null);
    onJumpToTurn(turnId);
  };

  const activeItem = hoveredIdx !== null ? items[hoveredIdx] : undefined;

  return (
    <nav
      ref={railRef}
      class="conv-rail"
      aria-label="对话快速导航"
      onMouseEnter={cancelLeave}
      onMouseLeave={scheduleLeave}
    >
      <div class="conv-rail-track" role="list">
        {items.map((item) => {
          const isActive = item.turn.id === activeTurnId;
          const isHovered = hoveredIdx === item.index;
          const isRunning = item.turn.status === "running";
          return (
            <button
              key={item.turn.id}
              type="button"
              role="listitem"
              class={`conv-rail-tick ${isActive ? "is-active" : ""} ${isHovered ? "is-hovered" : ""} ${isRunning ? "is-running" : ""}`}
              aria-label={`跳转到第 ${item.index + 1} 轮：${item.question}`}
              onMouseEnter={(e) => focusTick(item.index, e.currentTarget)}
              onFocus={(e) => focusTick(item.index, e.currentTarget)}
              onClick={() => handleJump(item.turn.id)}
            >
              <span class="conv-rail-bar" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {activeItem ? (
        <button
          type="button"
          class="conv-rail-card"
          style={{ top: `${cardTopPx}px` }}
          onMouseEnter={cancelLeave}
          onMouseLeave={scheduleLeave}
          onClick={() => handleJump(activeItem.turn.id)}
          title="点击跳转到该轮对话"
        >
          <div class="conv-rail-card-head">
            <span class="conv-rail-card-idx mono">#{activeItem.index + 1}</span>
            <span class="conv-rail-card-q">{activeItem.question}</span>
          </div>
          <div class="conv-rail-card-a">{activeItem.answer}</div>
        </button>
      ) : null}
    </nav>
  );
}
