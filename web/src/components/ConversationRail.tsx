import { uiText, useLanguage, serverText } from "../lib/i18n";
import { memo, useSyncExternalStore } from "preact/compat";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import type { SessionViewStore } from "../lib/session-view-store";
import { ChevronDownIcon } from "./Icons";

interface ConversationRailProps {
  sessionView: SessionViewStore;
  activeTurnId: string;
  onJumpToTurn: (turnId: string) => void;
}

function summarizeSnippet(raw: string, maxLen: number): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, uiText(" [代码块] "))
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
    return serverText(turn.liveStatusText) || uiText("正在生成回答…");
  }
  if (turn.errorMessage || turn.status === "error") {
    return uiText("出错：{0}", turn.errorMessage || uiText("模型请求失败"));
  }
  if (turn.stats.toolCallCount > 0) {
    return uiText("调用了 {0} 次工具", turn.stats.toolCallCount);
  }
  return uiText("等待回答");
}

function AnswerSnippet({ sessionView, index }: { sessionView: SessionViewStore; index: number }) {
  const subscribeTurn = useCallback(
    (listener: () => void) => sessionView.subscribeTurn(index, listener),
    [sessionView, index]
  );
  const turn = useSyncExternalStore(subscribeTurn, () => sessionView.getTurns()[index]);
  return turn ? <div class="conv-rail-card-a">{summarizeSnippet(turn.assistantText, 160) || describeTurnFallback(turn)}</div> : null;
}

export const ConversationRail = memo(function ConversationRail({ sessionView, activeTurnId, onJumpToTurn }: ConversationRailProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [cardTopPx, setCardTopPx] = useState(0);
  const [compactOpen, setCompactOpen] = useState(false);
  const trackId = useId();
  const railRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const leaveTimerRef = useRef<number | null>(null);

  const language = useLanguage();
  const turns = useSyncExternalStore(sessionView.subscribeWorkspace, sessionView.getWorkspaceTurns);
  const items = useMemo(
    () =>
      (turns ?? []).map((turn, idx) => ({
        turn,
        index: idx,
        question: summarizeSnippet(turn.userMessage.text, 100) || (turn.userMessage.images?.length ? uiText("（图片提问）") : uiText("第 {0} 轮对话", idx + 1))
      })),
    [turns, language]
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

  useLayoutEffect(() => {
    const track = trackRef.current;
    const current = track?.querySelector<HTMLElement>(".is-active");
    if (!track?.clientHeight || !current || hoveredIdx !== null) return;
    const top = track.getBoundingClientRect().top + track.clientTop;
    const bottom = top + track.clientHeight;
    const tick = current.getBoundingClientRect();
    if (tick.top < top) track.scrollTop -= Math.ceil(top - tick.top);
    else if (tick.bottom > bottom) track.scrollTop += Math.ceil(tick.bottom - bottom);
  }, [activeTurnId, compactOpen, items.length]);

  const cancelLeave = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const scheduleLeave = useCallback(() => {
    cancelLeave();
    leaveTimerRef.current = window.setTimeout(() => {
      setHoveredIdx(null);
      leaveTimerRef.current = null;
    }, 150);
  }, [cancelLeave]);

  const focusTick = useCallback((idx: number, targetEl?: HTMLElement | null) => {
    cancelLeave();
    setHoveredIdx(idx);
    if (targetEl && railRef.current) {
      const railRect = railRef.current.getBoundingClientRect();
      const tickRect = targetEl.getBoundingClientRect();
      const rawTop = tickRect.top - railRect.top - 14;
      const maxTop = Math.max(0, railRect.height - 96);
      setCardTopPx(Math.max(0, Math.min(maxTop, rawTop)));
    }
  }, [cancelLeave]);

  const handleJump = useCallback((turnId: string) => {
    cancelLeave();
    setHoveredIdx(null);
    if (compactOpen && toggleRef.current?.getClientRects().length) {
      setCompactOpen(false);
      toggleRef.current.focus({ preventScroll: true });
    }
    onJumpToTurn(turnId);
  }, [cancelLeave, compactOpen, onJumpToTurn]);

  // Moving across hundreds of entries should only update the preview card.
  const track = useMemo(() => (
    <div class="conv-rail-track" id={trackId} ref={trackRef}>
      {items.map((item) => {
        const isActive = item.turn.id === activeTurnId;
        const isRunning = item.turn.status === "running";
        return (
          <button
            key={item.turn.id}
            type="button"
            tabIndex={isActive ? 0 : -1}
            aria-current={isActive ? "step" : undefined}
            class={`conv-rail-tick ${isActive ? "is-active" : ""} ${isRunning ? "is-running" : ""}`}
            aria-label={uiText("跳转到第 {0} 轮：{1}", item.index + 1, item.question)}
            onMouseEnter={(e) => focusTick(item.index, e.currentTarget)}
            onFocus={(e) => focusTick(item.index, e.currentTarget)}
            onBlur={scheduleLeave}
            onClick={() => handleJump(item.turn.id)}
          >
            <span class="conv-rail-bar" aria-hidden="true" />
            <span class="conv-rail-tick-title" aria-hidden="true">{item.index + 1}. {item.question}</span>
          </button>
        );
      })}
    </div>
  ), [items, trackId, activeTurnId, focusTick, scheduleLeave, handleJump]);

  const activeItem = hoveredIdx !== null ? items[hoveredIdx] : undefined;

  return (
    <nav
      ref={railRef}
      class={compactOpen ? "conv-rail is-compact-open" : "conv-rail"}
      aria-label={uiText("对话快速导航")}
      onMouseEnter={cancelLeave}
      onMouseLeave={scheduleLeave}
      onKeyDown={(event) => {
        const current = event.target as HTMLElement;
        if (current.parentElement === trackRef.current && !event.altKey && !event.metaKey && !event.ctrlKey) {
          const target = event.key === "ArrowDown" ? current.nextElementSibling
            : event.key === "ArrowUp" ? current.previousElementSibling
            : event.key === "Home" ? trackRef.current?.firstElementChild
            : event.key === "End" ? trackRef.current?.lastElementChild : null;
          if (target instanceof HTMLElement) {
            event.preventDefault();
            event.stopPropagation();
            target.focus();
            return;
          }
        }
        if (event.key !== "Escape" || !compactOpen || !toggleRef.current?.getClientRects().length) return;
        event.stopPropagation();
        setCompactOpen(false);
        toggleRef.current.focus({ preventScroll: true });
      }}
    >
      <button type="button" ref={toggleRef} class="conv-rail-toggle"
        aria-controls={trackId} aria-expanded={compactOpen}
        onClick={() => setCompactOpen((value) => !value)}>
        {uiText("对话快速导航")} <ChevronDownIcon size={13} />
      </button>
      {track}

      {activeItem ? (
        <button
          type="button"
          class="conv-rail-card"
          style={{ top: `${cardTopPx}px` }}
          onFocus={cancelLeave}
          onBlur={scheduleLeave}
          onMouseEnter={cancelLeave}
          onMouseLeave={scheduleLeave}
          onClick={() => handleJump(activeItem.turn.id)}
          data-tooltip={uiText("点击跳转到该轮对话")}
        >
          <div class="conv-rail-card-head">
            <span class="conv-rail-card-idx mono">#{activeItem.index + 1}</span>
            <span class="conv-rail-card-q">{activeItem.question}</span>
          </div>
          <AnswerSnippet sessionView={sessionView} index={activeItem.index} />
        </button>
      ) : null}
    </nav>
  );
});
