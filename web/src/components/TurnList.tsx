import { uiText } from "../lib/i18n";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { ConversationRail } from "./ConversationRail";
import { ChevronRightIcon, FileCodeIcon, FolderIcon, GitBranchIcon, TerminalIcon } from "./Icons";
import { TurnItem } from "./TurnItem";
import type { AnswerLink } from "../lib/answer-links";

interface TurnListProps {
  sessionKey: string;
  projectName: string;
  cwd: string;
  turns: Turn[];
  onPickStarterPrompt: (text: string) => void;
  onOpenChanges: () => void;
  onOpenFile?: (filePath: string, type?: "file" | "diff") => void;
  onOpenAnswerLink?: (link: AnswerLink) => void;
}

const STARTER_PROMPTS = [
  { title: "了解项目", detail: "梳理目录结构与核心入口", prompt: "梳理这个项目的目录结构与核心入口", Icon: FileCodeIcon },
  { title: "审查改动", detail: "检查 Git 工作区与最近改动", prompt: "检查 git status 与最近改动，列出潜在风险", Icon: GitBranchIcon },
  { title: "运行测试", detail: "执行项目测试并定位失败原因", prompt: "运行项目测试并汇报失败原因", Icon: TerminalIcon }
];

function scrollToAsync(scroller: HTMLElement, top: number): Promise<void> {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    scroller.scrollTop = top;
    return Promise.resolve();
  }
  const maybePromise = scroller.scrollTo({ top, behavior: "smooth" }) as unknown;
  if (maybePromise instanceof Promise) {
    return maybePromise;
  }
  return new Promise((resolve) => {
    let timer: number;
    const finish = () => {
      window.clearTimeout(timer);
      scroller.removeEventListener("scrollend", finish);
      scroller.removeEventListener("scroll", onScroll);
      resolve();
    };
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 120);
    };
    scroller.addEventListener("scrollend", finish, { once: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    timer = window.setTimeout(finish, 120);
  });
}

export function TurnList({ sessionKey, projectName, cwd, turns, onPickStarterPrompt, onOpenFile, onOpenAnswerLink, onOpenChanges }: TurnListProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const jumpSeqRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const [showJumpBtn, setShowJumpBtn] = useState(false);
  const [railAllowed, setRailAllowed] = useState(true);
  const [activeTurnId, setActiveTurnId] = useState<string>("");
  const [highlightedTurnId, setHighlightedTurnId] = useState<string>("");

  const syncActiveTurn = () => {
    const el = scrollRef.current;
    if (!el || !railAllowed || turns.length < 2) return;
    if (nearBottomRef.current) {
      setActiveTurnId(turns[turns.length - 1]!.id);
      return;
    }
    const anchorY = el.getBoundingClientRect().top + Math.min(180, el.clientHeight * 0.35);
    const cards = el.firstElementChild?.children;
    if (!cards?.length) return;
    // Turn cards follow document order. Find the last card starting above the reading line.
    let low = 0;
    let high = cards.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (cards[mid]!.getBoundingClientRect().top <= anchorY) low = mid;
      else high = mid - 1;
    }
    setActiveTurnId(turns[low]!.id);
  };

  const checkNearBottom = () => {
    const el = scrollRef.current;
    if (!el || programmaticScrollRef.current) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distance <= 72;
    nearBottomRef.current = isNear;
    setShowJumpBtn(!isNear && turns.length > 0);
    syncActiveTurn();
  };

  useEffect(() => {
    jumpSeqRef.current++;
    programmaticScrollRef.current = false;
    nearBottomRef.current = true;
    setShowJumpBtn(false);
    setHighlightedTurnId("");
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = turns.length ? el.scrollHeight : 0;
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
      if (!programmaticScrollRef.current && nearBottomRef.current && el.querySelector("[data-turn-id]")) {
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
    if (!el || !lastTurn) return;
    if (!programmaticScrollRef.current && nearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setActiveTurnId(lastTurn.id);
    } else if (!activeTurnId) {
      setActiveTurnId(lastTurn.id);
    }
  }, [turns.length, lastSignature]);

  const scrollToLatest = async () => {
    const el = scrollRef.current;
    if (!el) return;
    const seq = ++jumpSeqRef.current;
    programmaticScrollRef.current = true;
    nearBottomRef.current = true;
    setShowJumpBtn(false);
    if (lastTurn) setActiveTurnId(lastTurn.id);
    const targetTop = el.scrollHeight - el.clientHeight;
    await scrollToAsync(el, targetTop);
    if (seq !== jumpSeqRef.current) return;
    // A streamed reply may have grown while the scroll was settling.
    if (el.scrollTop >= targetTop - 2) el.scrollTop = el.scrollHeight;
    programmaticScrollRef.current = false;
    checkNearBottom();
  };

  const jumpToTurn = async (turnId: string) => {
    const el = scrollRef.current;
    if (!el) return;
    const findTarget = () => el.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
    const target = findTarget();
    if (!target) return;

    const seq = ++jumpSeqRef.current;
    programmaticScrollRef.current = true;
    nearBottomRef.current = false;
    setShowJumpBtn(true);
    setActiveTurnId(turnId);

    const computeTop = (node: HTMLElement) => {
      const elRect = el.getBoundingClientRect();
      const tRect = node.getBoundingClientRect();
      return Math.max(0, el.scrollTop + (tRect.top - elRect.top) - 18);
    };

    const nextTop = computeTop(target);
    await scrollToAsync(el, nextTop);
    if (seq !== jumpSeqRef.current) return;

    // Re-check once after settle in case `content-visibility: auto` changed intrinsic height mid-scroll
    const settledTarget = findTarget();
    if (settledTarget) {
      const elRect = el.getBoundingClientRect();
      const tRect = settledTarget.getBoundingClientRect();
      const drift = tRect.top - elRect.top - 18;
      if (Math.abs(drift) > 24) {
        await scrollToAsync(el, Math.max(0, el.scrollTop + drift));
        if (seq !== jumpSeqRef.current) return;
      }
    }

    programmaticScrollRef.current = false;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottomRef.current = distance <= 72;
    setShowJumpBtn(!nearBottomRef.current && turns.length > 0);
    setActiveTurnId(turnId);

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
          onJumpToTurn={(id) => void jumpToTurn(id)}
        />
      ) : null}

      <div ref={scrollRef} class={`feed-scroll ${turns.length ? "" : "is-empty"}`} onScroll={checkNearBottom}>
        <div class="feed-column">
          {turns.length === 0 ? (
            <section class="empty-hero" aria-labelledby="workspace-title">
              <header class="workspace-heading">
                <p class="workspace-path" data-tooltip={cwd}>
                  <FolderIcon size={13} />
                  <span class="sr-only">{uiText("工作目录 ")}</span>
                  <span class="workspace-path-text" dir="rtl"><bdi dir="ltr">{cwd}</bdi></span>
                </p>
                <h1 id="workspace-title">{projectName}</h1>
              </header>
              <div class="starter-section">
                <div class="starter-head">
                  <h2 class="starter-heading">{uiText("从哪里开始？")}</h2>
                  <p class="starter-hint" id="starter-hint">{uiText("选择一个任务填入草稿，也可以直接输入问题。")}</p>
                </div>
                <div class="starter-actions" role="group" aria-describedby="starter-hint" aria-label={uiText("起草任务")}>
                  {STARTER_PROMPTS.map(({ title, detail, prompt, Icon }) => (
                    <button
                      key={title}
                      type="button"
                      class="starter-action"
                      onClick={() => onPickStarterPrompt(uiText(prompt))}
                    >
                      <span class="starter-action-top">
                        <span class="starter-icon"><Icon size={16} /></span>
                        <ChevronRightIcon size={14} class="starter-chevron" />
                      </span>
                      <span class="starter-copy">
                        <strong>{uiText(title)}</strong>
                        <span>{uiText(detail)}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          ) : (
            turns.map((turn, idx) => (
              <TurnItem
                key={sessionKey + ":" + turn.id}
                cwd={cwd}
                sessionKey={sessionKey}
                turn={turn}
                deferOffscreen={idx < deferCutoff}
                highlighted={turn.id === highlightedTurnId}
                onOpenFile={onOpenFile}
                onOpenAnswerLink={onOpenAnswerLink}
                onOpenChanges={onOpenChanges}
              />
            ))
          )}
        </div>
      </div>

      {showJumpBtn ? (
        <button type="button" class="scroll-latest-btn" onClick={scrollToLatest}>{uiText("↓ 回到最新")}</button>
      ) : null}
    </div>
  );
}
