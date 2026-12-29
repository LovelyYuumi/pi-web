import type { ComponentChildren, ComponentProps } from "preact";
import { flushSync, memo, useSyncExternalStore } from "preact/compat";
import { BookOpenIcon, GitBranchIcon, SearchIcon } from "./Icons";
import { uiText } from "../lib/i18n";
import { prefersReducedMotion } from "../lib/appearance";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { DEFER_HISTORY_AT, RECENT_TURN_COUNT, type SubagentRunSummary, type Turn } from "@shared/types";
import type { SessionViewStore } from "../lib/session-view-store";
import { ConversationFind } from "./ConversationFind";
import { ConversationRail } from "./ConversationRail";
import { TurnItem } from "./TurnItem";
import type { AuthorizedFolderRef } from "../lib/turn-file-ui";
import type { AnswerLink } from "../lib/answer-links";
import type { LightboxImageItem } from "../lib/image-lightbox";

// Both scrolling and keyboard jumps use the same ordered list, including
// placeholders for turns whose contents have not yet been hydrated.
function turnAtLine(cards: HTMLCollection, line: number) {
  let low = 0;
  let high = cards.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (cards[mid]!.getBoundingClientRect().top <= line) low = mid;
    else high = mid - 1;
  }
  return low;
}

interface TurnListProps {
  findRequest?: { close: () => void };
  suggestProjectTasks?: boolean;
  searchJump?: { sessionKey: string; turnId: string; checks?: boolean } | null;
  sessionKey: string;
  pendingHistory?: number;
  scrollToBottomSeq?: number;
  projectName: string;
  cwd: string;
  projectFolders?: ReadonlyArray<AuthorizedFolderRef>;
  sessionView: SessionViewStore;
  emptySlot?: ComponentChildren;
  cancellingSubagentId?: string | null;
  onOpenFile?: (filePath: string, type?: "file" | "diff", line?: number, override?: { folderId?: string; relPath?: string }) => void;
  onOpenTurnDiff?: ComponentProps<typeof TurnItem>["onOpenTurnDiff"];
  onReviewTurn?: ComponentProps<typeof TurnItem>["onReviewTurn"];
  onRepair?: ComponentProps<typeof TurnItem>["onRepair"];
  onTurnFilesReverted?: (turnId: string, revertedPaths: string[]) => void;
  onInspectSubagent?: (run: SubagentRunSummary) => void;
  onCancelSubagent?: (runId: string) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onOpenAnswerLink?: (link: AnswerLink) => void;
  sessionBusy?: boolean;
  onRewindTurnToComposer?: (turn: Turn) => Promise<void> | void;
  onOpenProviderSettings?: () => void;
  onForkTurn?: (entryId: string) => Promise<void>;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
  onSearchJumpConsumed?: () => void;
}

const LiveTurnItem = memo(function LiveTurnItem({
  sessionView, index, ...props
}: ComponentProps<typeof TurnItem> & { sessionView: SessionViewStore; index: number }) {
  const subscribeTurn = useCallback(
    (listener: () => void) => sessionView.subscribeTurn(index, listener),
    [sessionView, index]
  );
  const turn = useSyncExternalStore(subscribeTurn, () => sessionView.getTurnAt(props.sessionKey, index));
  return <TurnItem {...props} turn={turn?.id === props.turn.id ? turn : props.turn} />;
});

function scrollToAsync(scroller: HTMLElement, top: number): Promise<void> {
  if (prefersReducedMotion()) {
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

export const TurnList = memo(function TurnList({
  findRequest,
  searchJump,
  sessionKey,
  pendingHistory,
  scrollToBottomSeq = 0,
  projectName,
  cwd,
  projectFolders,
  sessionView,
  emptySlot,
  suggestProjectTasks,
  cancellingSubagentId,
  onOpenFile,
  onOpenTurnDiff,
  onReviewTurn,
  onRepair,
  onTurnFilesReverted,
  onInspectSubagent,
  onCancelSubagent,
  onNotify,
  onOpenAnswerLink,
  sessionBusy = false,
  onRewindTurnToComposer,
  onOpenProviderSettings,
  onForkTurn,
  onPreviewImages,
  onSearchJumpConsumed
}: TurnListProps) {
  const needsScrollFallback = typeof ResizeObserver === "undefined";
  const turns = useSyncExternalStore(
    needsScrollFallback ? sessionView.subscribe : sessionView.subscribeWorkspace,
    needsScrollFallback ? sessionView.getTurns : sessionView.getWorkspaceTurns
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hydrated, setHydrated] = useState<ReadonlySet<string>>(() => new Set());
  // The socket may deliver a large history after the initial empty frame.
  // Never replace already rendered turns when a live chat grows past the threshold.
  const startedUnderDeferThresholdRef = useRef(false);
  if (turns.length < DEFER_HISTORY_AT) startedUnderDeferThresholdRef.current = !pendingHistory && turns.length > 0;
  const deferHistory =
    turns.length >= DEFER_HISTORY_AT &&
    !startedUnderDeferThresholdRef.current &&
    typeof IntersectionObserver !== "undefined";
  const hydrate = useCallback((ids: string[]) => {
    setHydrated(prev => ids.every(id => prev.has(id)) ? prev : new Set([...prev, ...ids]));
  }, []);

  const focusCard = useCallback((id: string) => {
    const card = scrollRef.current?.querySelector<HTMLElement>('[data-turn-id="' + CSS.escape(id) + '"]');
    (card?.querySelector<HTMLElement>("button:not(:disabled),a[href],summary") ?? card)?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!deferHistory || !root) return;
    const observer = new IntersectionObserver(entries => {
      const ids = entries.filter(entry => entry.isIntersecting).map(entry => (entry.target as HTMLElement).dataset.turnId!);
      if (ids.length) {
        const focusedTurnId = document.activeElement instanceof Element
          ? document.activeElement.closest<HTMLElement>("[data-deferred-turn]")?.dataset.turnId
          : undefined;
        if (focusedTurnId && ids.includes(focusedTurnId)) {
          flushSync(() => hydrate(ids));
          focusCard(focusedTurnId);
        } else {
          hydrate(ids);
        }
      }
      for (const entry of entries) if (entry.isIntersecting) observer.unobserve(entry.target);
    }, { root, rootMargin: "400px 0px" });
    for (const el of root.querySelectorAll("[data-deferred-turn]")) observer.observe(el);
    // Native Find, print and transcript-wide selection need the complete semantic Markdown.
    const revealAll = () => flushSync(() => hydrate(Array.from(root.querySelectorAll<HTMLElement>("[data-deferred-turn]"), el => el.dataset.turnId!)));
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented || event.isComposing) return;
      const key = event.key.toLowerCase();
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (key === "f" && !event.shiftKey) {
        revealAll();
      } else if (key === "a" && !target?.closest("input,textarea,[contenteditable]")) revealAll();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("beforeprint", revealAll);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("beforeprint", revealAll);
    };
  }, [sessionKey, turns.length, deferHistory, hydrate, focusCard]);
  const nearBottomRef = useRef(true);
  const userScrolledUpRef = useRef(false);
  const sendPinUntilRef = useRef(0);
  const prevMetricsRef = useRef({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 });
  const programmaticScrollRef = useRef(false);
  const jumpSeqRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number>(0);
  const activeTurnIdRef = useRef("");
  const [showJumpBtn, setShowJumpBtn] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState("");
  const [highlightedTurnId, setHighlightedTurnId] = useState<string>("");

  const updateActiveTurnId = useCallback((id: string) => {
    if (id && id !== activeTurnIdRef.current) {
      activeTurnIdRef.current = id;
      setActiveTurnId(id);
    }
  }, []);

  const syncActiveTurn = useCallback((scroller: HTMLElement, nearBottom = nearBottomRef.current) => {
    const cards = scroller.firstElementChild?.children;
    if (!cards || cards.length < 2) return;
    const index = nearBottom ? cards.length - 1
      : turnAtLine(cards, scroller.getBoundingClientRect().top + Math.min(180, scroller.clientHeight * 0.35));
    const id = (cards[index] as HTMLElement).dataset.turnId;
    if (id) updateActiveTurnId(id);
  }, [updateActiveTurnId]);

  const syncScrollBottom = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    prevMetricsRef.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    };
    syncActiveTurn(el, true);
  }, [syncActiveTurn]);

  const preserveTracePosition = useCallback((anchor: HTMLElement, change: () => void) => {
    const scroller = scrollRef.current;
    if (!scroller || !scroller.contains(anchor)) {
      change();
      return;
    }

    jumpSeqRef.current++;
    programmaticScrollRef.current = false;
    userScrolledUpRef.current = true;
    sendPinUntilRef.current = 0;
    const topBefore = anchor.getBoundingClientRect().top;
    const overflowAnchor = scroller.style.overflowAnchor;
    scroller.style.overflowAnchor = "none";
    try {
      flushSync(change);
      scroller.scrollTop += anchor.getBoundingClientRect().top - topBefore;
    } finally {
      scroller.style.overflowAnchor = overflowAnchor;
    }

    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    nearBottomRef.current = distance <= 72;
    prevMetricsRef.current = {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight
    };
    setShowJumpBtn(!nearBottomRef.current);
    syncActiveTurn(scroller);
  }, [syncActiveTurn]);

  const checkNearBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el || programmaticScrollRef.current) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const prev = prevMetricsRef.current;
    const layoutChanged = el.scrollHeight !== prev.scrollHeight || el.clientHeight !== prev.clientHeight;
    const inSendGrace = Date.now() < sendPinUntilRef.current;
    if (!userScrolledUpRef.current && (nearBottomRef.current || inSendGrace) && distance > 72 && (layoutChanged || inSendGrace)) {
      syncScrollBottom(el);
      nearBottomRef.current = true;
      setShowJumpBtn(false);
      return;
    }
    const isNear = distance <= 72;
    nearBottomRef.current = isNear;
    if (isNear) {
      userScrolledUpRef.current = false;
      sendPinUntilRef.current = 0;
    }
    setShowJumpBtn(!isNear && turns.length > 0);
    prevMetricsRef.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    };
    syncActiveTurn(el);
  }, [syncScrollBottom, syncActiveTurn, turns.length]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      checkNearBottom();
    });
  }, [checkNearBottom]);

  useLayoutEffect(() => {
    jumpSeqRef.current++;
    programmaticScrollRef.current = false;
    nearBottomRef.current = true;
    userScrolledUpRef.current = false;
    sendPinUntilRef.current = 0;
    setShowJumpBtn(false);
    activeTurnIdRef.current = "";
    setActiveTurnId("");
    setHighlightedTurnId("");
    const el = scrollRef.current;
    if (el) {
      if (turns.length) {
        syncScrollBottom(el);
      } else {
        el.scrollTop = 0;
        prevMetricsRef.current = { scrollTop: 0, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
      }
    }
  }, [sessionKey, syncScrollBottom]);

  useLayoutEffect(() => {
    if (scrollToBottomSeq <= 0) return;
    jumpSeqRef.current++;
    programmaticScrollRef.current = false;
    nearBottomRef.current = true;
    userScrolledUpRef.current = false;
    sendPinUntilRef.current = Date.now() + 1400;
    setShowJumpBtn(false);
    const el = scrollRef.current;
    if (!el) return;
    syncScrollBottom(el);
    const raf = requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (node && nearBottomRef.current && !userScrolledUpRef.current && !programmaticScrollRef.current) {
        syncScrollBottom(node);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [scrollToBottomSeq, syncScrollBottom]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    const column = el?.firstElementChild;
    if (!el || !column || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (
        !programmaticScrollRef.current &&
        !userScrolledUpRef.current &&
        (nearBottomRef.current || Date.now() < sendPinUntilRef.current) &&
        column.firstElementChild?.hasAttribute("data-turn-id")
      ) {
        syncScrollBottom(el);
        nearBottomRef.current = true;
        setShowJumpBtn(false);
      }
    });
    ro.observe(el);
    ro.observe(column);
    return () => ro.disconnect();
  }, [syncScrollBottom]);

  const lastTurn = turns[turns.length - 1];

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !lastTurn) return;
    if (!programmaticScrollRef.current && !userScrolledUpRef.current && (nearBottomRef.current || Date.now() < sendPinUntilRef.current)) {
      syncScrollBottom(el);
      nearBottomRef.current = true;
      setShowJumpBtn(false);
    }
  }, [turns.length, lastTurn?.id, syncScrollBottom, needsScrollFallback ? lastTurn : null]);

  const scrollToLatest = async () => {
    const el = scrollRef.current;
    if (!el) return;
    const seq = ++jumpSeqRef.current;
    programmaticScrollRef.current = true;
    nearBottomRef.current = true;
    userScrolledUpRef.current = false;
    sendPinUntilRef.current = 0;
    setShowJumpBtn(false);
    const targetTop = el.scrollHeight - el.clientHeight;
    await scrollToAsync(el, targetTop);
    if (seq !== jumpSeqRef.current) return;
    // A streamed reply may have grown while the scroll was settling.
    if (el.scrollTop >= targetTop - 2) syncScrollBottom(el);
    programmaticScrollRef.current = false;
    checkNearBottom();
  };

  const jumpToTurn = useCallback(async (turnId: string, checks = false, instant = false) => {
    const el = scrollRef.current;
    if (!el) return;
    const findTarget = () => el.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
    const anchor = findTarget();
    if (anchor?.hasAttribute("data-deferred-turn")) {
      // Reveal only the target and adjacent placeholders. Visible turns are already hydrated.
      const ids = [anchor.previousElementSibling,anchor,anchor.nextElementSibling]
        .filter(node => node?.hasAttribute("data-deferred-turn"))
        .map(node => node!.getAttribute("data-turn-id")!);
      flushSync(() => hydrate(ids));
    }
    const card = findTarget();
    if (!card) return;
    const details = checks ? card.querySelector<HTMLDetailsElement>(".task-result details") : null;
    if (details) {
      details.open = true;
      details.querySelector("summary")?.focus({ preventScroll: true });
    }
    const target = details ?? (checks ? card.querySelector<HTMLElement>(".turn-files") : null) ?? card;

    const seq = ++jumpSeqRef.current;
    programmaticScrollRef.current = true;
    nearBottomRef.current = false;
    userScrolledUpRef.current = true;
    sendPinUntilRef.current = 0;
    setShowJumpBtn(true);

    const computeTop = (node: HTMLElement) => {
      const elRect = el.getBoundingClientRect();
      const tRect = node.getBoundingClientRect();
      return Math.max(0, el.scrollTop + (tRect.top - elRect.top) - 18);
    };

    const nextTop = computeTop(target);
    if (instant) el.scrollTop = nextTop;
    else await scrollToAsync(el, nextTop);
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (seq !== jumpSeqRef.current) return;

    // Re-check once after settle in case `content-visibility: auto` changed intrinsic height mid-scroll
    const settledTarget = details?.isConnected ? details : findTarget();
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
    setShowJumpBtn(!nearBottomRef.current);
    setActiveTurnId(turnId);

    setHighlightedTurnId(turnId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedTurnId("");
      highlightTimerRef.current = null;
    }, 1100);
    return card;
  }, []);

  useEffect(() => {
    if (searchJump?.sessionKey === sessionKey) {
      void jumpToTurn(searchJump.turnId, searchJump.checks);
      onSearchJumpConsumed?.();
    }
  }, [searchJump, sessionKey, jumpToTurn, onSearchJumpConsumed]);

  // Alt+ArrowUp / Alt+ArrowDown (⌥↑ / ⌥↓) jump between conversation turns
  useEffect(() => {
    if (turns.length < 2) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || target?.closest?.("input, textarea, select, .terminal-host, dialog[open]")) return;
      const el = scrollRef.current;
      if (!el?.getClientRects().length) return;
      const anchorY = el.getBoundingClientRect().top + 96;
      const cards = el.firstElementChild?.children;
      if (!cards?.length) return;
      const currentIdx = turnAtLine(cards, anchorY);
      const nextIdx = e.key === "ArrowUp"
        ? Math.max(0, currentIdx - 1)
        : Math.min(cards.length - 1, currentIdx + 1);
      const nextId = cards[nextIdx]?.getAttribute("data-turn-id");
      if (nextId) {
        e.preventDefault();
        void jumpToTurn(nextId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [turns.length, jumpToTurn]);

  const expandForKeyboard = (id: string) => {
    flushSync(() => hydrate([id]));
    focusCard(id);
  };

  const findTurn = useCallback(async (id: string, pattern: RegExp) => {
    const target = await jumpToTurn(id, false, true);
    const feed = scrollRef.current;
    const input = feed?.parentElement?.querySelector<HTMLInputElement>(".conversation-find input");
    if (!feed || !target?.isConnected || !input || !pattern.test(input.value.trim()) || !("highlights" in CSS)) return;
    for (const block of target.querySelectorAll(".turn-user-bubble, .turn-answer, .turn-system-text")) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const match = pattern.exec(node.nodeValue ?? "");
        if (!match) continue;
        const range = new Range();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const hit = range.getBoundingClientRect();
        if (!hit.height) continue;
        CSS.highlights.set("pi-chat-match", new Highlight(range));
        const box = feed.getBoundingClientRect();
        if (hit.bottom > box.bottom - 40 || hit.top < box.top) {
          feed.scrollTop += hit.top - box.top - box.height / 3;
        }
        return;
      }
    }
  }, [jumpToTurn]);
  const deferCutoff = Math.max(0, turns.length - RECENT_TURN_COUNT);
  const hasRail = !pendingHistory && turns.length >= 2;
  const [emptyPromptBefore = "", emptyPromptAfter = ""] = uiText("在 {0} 中，想做点什么？", "\u0000").split("\u0000");

  return (
    <div class={hasRail ? "feed-wrap has-conv-rail" : "feed-wrap"}>
      {findRequest && <ConversationFind view={sessionView} loadingHistory={!!pendingHistory} jump={findTurn} request={findRequest} />}
      {!!pendingHistory && <div class="history-loading" role="status">{uiText("正在加载较早的 {0} 轮对话…",pendingHistory)}</div>}
      <div class="feed-navigation">
        {hasRail && <ConversationRail key={sessionKey} sessionView={sessionView}
          activeTurnId={turns.some((turn) => turn.id === activeTurnId) ? activeTurnId : lastTurn?.id ?? ""}
          onJumpToTurn={jumpToTurn} />}
        {showJumpBtn && <button type="button" class="scroll-latest-btn" onClick={scrollToLatest}>{uiText("↓ 回到最新")}</button>}
      </div>
      <div
        ref={scrollRef}
        class={`feed-scroll${!turns.length ? " is-empty" : showJumpBtn ? " has-more-below" : ""}`}
        onScroll={handleScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) {
            userScrolledUpRef.current = true;
            sendPinUntilRef.current = 0;
          }
        }}
        onTouchMove={() => {
          userScrolledUpRef.current = true;
          sendPinUntilRef.current = 0;
        }}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (e.clientX >= rect.right - 20) {
            userScrolledUpRef.current = true;
            sendPinUntilRef.current = 0;
          }
        }}
      >
        <div class="feed-column">
          {turns.length === 0 ? (
            emptySlot ?? (
              <section class="empty-hero" aria-labelledby="workspace-title">
                <h1 id="workspace-title" class="empty-hero-title">
                  {emptyPromptBefore}
                  <span class="empty-hero-project" data-tooltip={cwd}>{projectName}</span>
                  {emptyPromptAfter}
                </h1>
                {suggestProjectTasks && onRepair && !sessionBusy &&
                  <div class="empty-actions" role="group" aria-label={uiText("添加到草稿")}>
                    {([
                      [BookOpenIcon,"了解项目","请先只读查看项目，介绍主要入口、目录结构和本地运行方式。"],
                      [GitBranchIcon,"审查变更","请只读审查当前未提交的改动，指出可能的回归和遗漏的测试。"],
                      [SearchIcon,"排查问题","请先帮我定位下面的问题，列出可能原因和验证步骤，暂时不要修改代码。"]
                    ] as const).map(([Icon,label,text]) =>
                      <button key={label} type="button" title={uiText("添加到草稿")} onClick={()=>onRepair(sessionKey,uiText(text))}>
                        <Icon size={14}/>{uiText(label)}
                      </button>)}
                  </div>}
              </section>
            )
          ) : (
            turns.map((turn, idx) => deferHistory && idx < deferCutoff && !hydrated.has(turn.id) ? (
              <article key={sessionKey + ":" + turn.id} tabIndex={-1} class="turn-card turn-deferred turn-summary"
                data-turn-id={turn.id} data-deferred-turn="" aria-label={uiText("对话轮次")}>
                <div class="turn-summary-text">{turn.userMessage.text}</div>
                <div class="turn-summary-text">{turn.assistantText}</div>
                <button type="button" class="btn-ghost-sm" onClick={() => expandForKeyboard(turn.id)}>{uiText("展开第 {0} 轮", idx + 1)}</button>
              </article>
            ) : (
              <LiveTurnItem
                key={sessionKey + ":" + turn.id}
                sessionView={sessionView}
                index={idx}
                cwd={cwd}
                projectFolders={projectFolders}
                sessionKey={sessionKey}
                turn={turn}
                deferOffscreen={!deferHistory && idx < deferCutoff}
                highlighted={turn.id === highlightedTurnId}
                cancellingSubagentId={cancellingSubagentId}
                onOpenFile={onOpenFile}
                preserveTracePosition={preserveTracePosition}
                onOpenTurnDiff={onOpenTurnDiff}
                onReviewTurn={onReviewTurn}
                onRepair={onRepair}
                onTurnFilesReverted={onTurnFilesReverted}
                onInspectSubagent={onInspectSubagent}
                onCancelSubagent={onCancelSubagent}
                onNotify={onNotify}
                onOpenAnswerLink={onOpenAnswerLink}
                sessionBusy={sessionBusy}
                onRewindTurnToComposer={onRewindTurnToComposer}
                onOpenProviderSettings={onOpenProviderSettings}
                onForkTurn={onForkTurn}
                onPreviewImages={onPreviewImages}
              />
            ))
          )}
        </div>
      </div>

    </div>
  );
});
