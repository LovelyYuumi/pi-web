import type { ComponentChildren, ComponentProps } from "preact";
import { flushSync, memo, useSyncExternalStore } from "preact/compat";
import { uiText } from "../lib/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SubagentRunSummary, TurnFileChangeSummary } from "@shared/types";
import type { SessionViewStore } from "../lib/session-view-store";
import { ConversationRail } from "./ConversationRail";
import { TurnItem } from "./TurnItem";
import type { AuthorizedFolderRef } from "../lib/turn-file-ui";
import type { AnswerLink } from "../lib/answer-links";
import type { LightboxImageItem } from "../lib/image-lightbox";

interface TurnListProps {
  searchJump?: { sessionKey: string; turnId: string } | null;
  sessionKey: string;
  scrollToBottomSeq?: number;
  projectName: string;
  cwd: string;
  projectFolders?: ReadonlyArray<AuthorizedFolderRef>;
  sessionView: SessionViewStore;
  overviewSlot?: ComponentChildren;
  hasExpandedOverview?: boolean;
  cancellingSubagentId?: string | null;
  onOpenFile?: (filePath: string, type?: "file" | "diff", line?: number, override?: { folderId?: string; relPath?: string }) => void;
  onOpenTurnDiff?: (turnId: string, item: TurnFileChangeSummary) => void;
  onReviewTurn?: (turnId: string, items: TurnFileChangeSummary[], focusPath?: string) => void;
  onTurnFilesReverted?: (turnId: string, revertedPaths: string[]) => void;
  onInspectSubagent?: (run: SubagentRunSummary) => void;
  onCancelSubagent?: (runId: string) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onOpenAnswerLink?: (link: AnswerLink) => void;
  sessionBusy?: boolean;
  onCheckpointRevertTurn?: (turnId: string) => void;
  onForkTurn?: (entryId: string) => Promise<void>;
  onEditAndResendTurn?: (entryId: string, editedText: string) => Promise<void>;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
  onSearchJumpConsumed?: () => void;
}

const LiveTurnItem = memo(function LiveTurnItem({
  sessionView, index, ...props
}: ComponentProps<typeof TurnItem> & { sessionView: SessionViewStore; index: number }) {
  const turn = useSyncExternalStore(sessionView.subscribe, () => sessionView.getTurnAt(props.sessionKey, index));
  return <TurnItem {...props} turn={turn?.id === props.turn.id ? turn : props.turn} />;
});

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

export function TurnList({
  searchJump,
  sessionKey,
  scrollToBottomSeq = 0,
  projectName,
  cwd,
  projectFolders,
  sessionView,
  overviewSlot,
  hasExpandedOverview = false,
  cancellingSubagentId,
  onOpenFile,
  onOpenTurnDiff,
  onReviewTurn,
  onTurnFilesReverted,
  onInspectSubagent,
  onCancelSubagent,
  onNotify,
  onOpenAnswerLink,
  sessionBusy = false,
  onCheckpointRevertTurn,
  onForkTurn,
  onEditAndResendTurn,
  onPreviewImages,
  onSearchJumpConsumed
}: TurnListProps) {
  const needsScrollFallback = typeof ResizeObserver === "undefined";
  const turns = useSyncExternalStore(sessionView.subscribe, needsScrollFallback ? sessionView.getTurns : sessionView.getWorkspaceTurns);
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hydrated, setHydrated] = useState<ReadonlySet<string>>(() => new Set());
  const startedUnderDeferThresholdRef = useRef(turns.length < 48);
  if (turns.length < 48) {
    startedUnderDeferThresholdRef.current = true;
  }
  const deferHistory =
    turns.length >= 48 &&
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
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "f" || (key === "a" && !(event.target instanceof HTMLElement && event.target.closest("input,textarea,[contenteditable]")))) revealAll();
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
  const [showJumpBtn, setShowJumpBtn] = useState(false);
  const [railAllowed, setRailAllowed] = useState(true);
  const [activeTurnId, setActiveTurnId] = useState<string>("");
  const [highlightedTurnId, setHighlightedTurnId] = useState<string>("");

  const syncScrollBottom = useCallback((el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    prevMetricsRef.current = {
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    };
  }, []);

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
    const prev = prevMetricsRef.current;
    const layoutChanged = el.scrollHeight !== prev.scrollHeight || el.clientHeight !== prev.clientHeight;
    const inSendGrace = Date.now() < sendPinUntilRef.current;
    if (!userScrolledUpRef.current && (nearBottomRef.current || inSendGrace) && distance > 72 && (layoutChanged || inSendGrace)) {
      syncScrollBottom(el);
      nearBottomRef.current = true;
      setShowJumpBtn(false);
      syncActiveTurn();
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
    syncActiveTurn();
  };

  useLayoutEffect(() => {
    jumpSeqRef.current++;
    programmaticScrollRef.current = false;
    nearBottomRef.current = true;
    userScrolledUpRef.current = false;
    sendPinUntilRef.current = 0;
    setShowJumpBtn(false);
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
      setActiveTurnId(lastTurn.id);
    } else if (!activeTurnId) {
      setActiveTurnId(lastTurn.id);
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
    if (lastTurn) setActiveTurnId(lastTurn.id);
    const targetTop = el.scrollHeight - el.clientHeight;
    await scrollToAsync(el, targetTop);
    if (seq !== jumpSeqRef.current) return;
    // A streamed reply may have grown while the scroll was settling.
    if (el.scrollTop >= targetTop - 2) syncScrollBottom(el);
    programmaticScrollRef.current = false;
    checkNearBottom();
  };

  const jumpToTurn = useCallback(async (turnId: string) => {
    const el = scrollRef.current;
    if (!el) return;
    const findTarget = () => el.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(turnId)}"]`);
    const column = el.firstElementChild;
    const anchor = findTarget();
    if (column && anchor && column.querySelector("[data-deferred-turn]")) {
      // Resolve neighbouring heights before measuring the destination of a long jump.
      const siblings = Array.from(column.children) as HTMLElement[];
      const index = siblings.indexOf(anchor);
      flushSync(() => hydrate(siblings.slice(Math.max(0, index - 12), index + 13).map(row => row.dataset.turnId!)));
    }
    const target = findTarget();
    if (!target) return;

    const seq = ++jumpSeqRef.current;
    programmaticScrollRef.current = true;
    nearBottomRef.current = false;
    userScrolledUpRef.current = true;
    sendPinUntilRef.current = 0;
    setShowJumpBtn(true);
    setActiveTurnId(turnId);

    const computeTop = (node: HTMLElement) => {
      const elRect = el.getBoundingClientRect();
      const tRect = node.getBoundingClientRect();
      return Math.max(0, el.scrollTop + (tRect.top - elRect.top) - 18);
    };

    const nextTop = computeTop(target);
    await scrollToAsync(el, nextTop);
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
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
  }, []);

  useEffect(() => {
    if (searchJump?.sessionKey === sessionKey) {
      void jumpToTurn(searchJump.turnId);
      onSearchJumpConsumed?.();
    }
  }, [searchJump, sessionKey, jumpToTurn, onSearchJumpConsumed]);

  const expandForKeyboard = (id: string) => {
    flushSync(() => hydrate([id]));
    focusCard(id);
  };

  const deferCutoff = Math.max(0, turns.length - 6);
  const showRail = railAllowed && turns.length >= 2;
  const [emptyPromptBefore = "", emptyPromptAfter = ""] = uiText("想在 {0} 中处理什么？", "\u0000").split("\u0000");

  return (
    <div
      ref={wrapRef}
      class={`feed-wrap ${showRail ? "has-conv-rail" : ""} ${hasExpandedOverview ? "has-overview-card" : ""}`}
    >
      {showRail ? (
        <ConversationRail
          sessionView={sessionView}
          activeTurnId={activeTurnId || (lastTurn?.id ?? "")}
          onJumpToTurn={jumpToTurn}
        />
      ) : null}

      {overviewSlot}

      <div
        ref={scrollRef}
        class={`feed-scroll ${turns.length ? "" : "is-empty"}`}
        onScroll={checkNearBottom}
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
            <section class="empty-hero" aria-labelledby="workspace-title">
              <span class="empty-hero-mark" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 4.25h11M5.75 4.25v6.85c0 .9-.35 1.65-1.15 2.15M10.25 4.25v6.65c0 1.25.55 1.85 1.55 1.85.45 0 .85-.12 1.15-.32"
                    stroke="currentColor"
                    stroke-width="1.65"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </span>
              <h1 id="workspace-title" class="empty-hero-title">
                {emptyPromptBefore}
                <span class="empty-hero-project" data-tooltip={cwd}>{projectName}</span>
                {emptyPromptAfter}
              </h1>
            </section>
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
                onOpenTurnDiff={onOpenTurnDiff}
                onReviewTurn={onReviewTurn}
                onTurnFilesReverted={onTurnFilesReverted}
                onInspectSubagent={onInspectSubagent}
                onCancelSubagent={onCancelSubagent}
                onNotify={onNotify}
                onOpenAnswerLink={onOpenAnswerLink}
                sessionBusy={sessionBusy}
                canCheckpointRevert={idx > 0 && Boolean(turn.userEntryId)}
                onCheckpointRevertTurn={onCheckpointRevertTurn}
                onForkTurn={onForkTurn}
                onEditAndResendTurn={onEditAndResendTurn}
                onPreviewImages={onPreviewImages}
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
