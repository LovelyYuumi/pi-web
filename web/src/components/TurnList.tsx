import { useEffect, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { ConversationRail } from "./ConversationRail";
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const highlightTimerRef = useRef<number | null>(null);
  const [showJumpBtn, setShowJumpBtn] = useState(false);
  const [railAllowed, setRailAllowed] = useState(true);
  const [activeTurnId, setActiveTurnId] = useState<string>("");
  const [highlightedTurnId, setHighlightedTurnId] = useState<string>("");

  const syncActiveTurn = () => {
    const el = scrollRef.current;
    if (!el || turns.length === 0) return;
    if (nearBottomRef.current) {
      setActiveTurnId(turns[turns.length - 1]!.id);
      return;
    }
    const anchorY = el.getBoundingClientRect().top + Math.min(180, el.clientHeight * 0.35);
    const nodes = el.querySelectorAll<HTMLElement>("[data-turn-id]");
    let bestId = turns[0]!.id;
    let bestDist = Infinity;
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      const dist = rect.top <= anchorY && rect.bottom >= anchorY ? 0 : Math.abs(rect.top - anchorY);
      if (dist < bestDist) {
        bestDist = dist;
        const id = node.getAttribute("data-turn-id");
        if (id) bestId = id;
      }
    }
    setActiveTurnId(bestId);
  };

  const checkNearBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distance <= 72;
    nearBottomRef.current = isNear;
    setShowJumpBtn(!isNear && turns.length > 0);
    syncActiveTurn();
  };

  useEffect(() => {
    nearBottomRef.current = true;
    setShowJumpBtn(false);
    setHighlightedTurnId("");
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [sessionKey]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const updateWidth = (w: number) => setRailAllowed(w >= 720);
    updateWidth(wrap.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) updateWidth(entry.contentRect.width);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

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
      if (lastTurn) setActiveTurnId(lastTurn.id);
    } else if (!activeTurnId && lastTurn) {
      setActiveTurnId(lastTurn.id);
    }
  }, [turns.length, lastSignature, lastTurn, activeTurnId]);

  const scrollToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = true;
    setShowJumpBtn(false);
    if (lastTurn) setActiveTurnId(lastTurn.id);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const jumpToTurn = (turnId: string) => {
    const el = scrollRef.current;
    if (!el) return;
    const target = Array.from(el.querySelectorAll<HTMLElement>("[data-turn-id]")).find(
      (node) => node.getAttribute("data-turn-id") === turnId
    );
    if (!target) return;
    nearBottomRef.current = false;
    setActiveTurnId(turnId);
    const elRect = el.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = Math.max(0, el.scrollTop + (targetRect.top - elRect.top) - 16);
    el.scrollTo({ top: nextTop, behavior: "smooth" });

    setHighlightedTurnId(turnId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedTurnId("");
      highlightTimerRef.current = null;
    }, 1100);
  };

  const deferCutoff = Math.max(0, turns.length - 6);
  const showRail = railAllowed && turns.length >= 2;

  return (
    <div ref={wrapRef} class={`feed-wrap ${showRail ? "has-conv-rail" : ""}`}>
      {showRail ? (
        <ConversationRail
          turns={turns}
          activeTurnId={activeTurnId || (lastTurn?.id ?? "")}
          onJumpToTurn={jumpToTurn}
        />
      ) : null}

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
                highlighted={turn.id === highlightedTurnId}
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
