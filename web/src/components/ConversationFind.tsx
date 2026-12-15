import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionViewStore } from "../lib/session-view-store";
import { uiText } from "../lib/i18n";
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, SearchIcon } from "./Icons";

interface Props {
  view: SessionViewStore;
  loadingHistory: boolean;
  jump: (id: string, pattern: RegExp) => void;
  request: { close: () => void };
}
interface Match { id: string; snippet: string; pattern: RegExp }

export function ConversationFind({ view, loadingHistory, jump, request }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[]>([]);
  const [selected, setSelected] = useState(0);
  const [searching, setSearching] = useState(false);

  useLayoutEffect(() => { input.current?.focus({ preventScroll:true }); }, [request]);
  useEffect(() => {
    CSS.highlights?.delete("pi-chat-match");
    const needle = query.trim();
    if (!needle) {
      setMatches([]);
      setSearching(false);
      return;
    }
    // Search the text already held by the page. Yield between chunks on large histories.
    const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const found: Match[] = [];
    // Rescan when the initial history arrives, without restarting on every streamed token.
    setSearching(true);
    const turns = view.getTurns();
    let i = turns.length - 1;
    let timer: number;
    const scan = () => {
      const until = performance.now() + 6;
      while (i >= 0) {
        const turn = turns[i--]!;
        for (const text of [turn.userMessage.text, turn.assistantText]) {
          const offset = text.search(pattern);
          if (offset < 0) continue;
          found.push({id: turn.id, pattern, snippet: text.slice(Math.max(0, offset - 22), offset + 60)});
          break;
        }
        if (i >= 0 && performance.now() >= until) {
          timer = window.setTimeout(scan, 0);
          return;
        }
      }
      setMatches(found);
      setSearching(false);
      setSelected(0);
      if (found.length) jump(found[0]!.id, pattern);
    };
    timer = window.setTimeout(scan, 45);
    return () => {
      window.clearTimeout(timer);
      CSS.highlights?.delete("pi-chat-match");
    };
  }, [view, query, jump, loadingHistory]);

  const move = (direction: number) => {
    if (searching || !matches.length) return;
    const next = (selected + direction + matches.length) % matches.length;
    CSS.highlights?.delete("pi-chat-match");
    setSelected(next);
    jump(matches[next]!.id, matches[next]!.pattern);
  };
  const waitingForHistory = loadingHistory && !!query.trim() && !matches.length;
  const resultCount = matches.length ? (selected + 1) + "/" + matches.length : query.trim() ? "0" : "";
  return <div class="conversation-find" role="search" onKeyDown={e => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      request.close();
    } else if (e.key === "Enter" && e.target === input.current) {
      e.preventDefault();
      move(e.shiftKey ? -1 : 1);
    }
  }}>
    <div class="conversation-find-row">
      <SearchIcon />
      <input maxLength={512} ref={input} value={query} aria-label={uiText("查找对话正文")} placeholder={uiText("查找对话正文")}
        onInput={e => {
          const value = e.currentTarget.value;
          if (value === query) return;
          setQuery(value);
          setSearching(!!value.trim());
        }} />
      <span role="status" class="num">{searching || waitingForHistory ? "…" : resultCount}</span>
      <button type="button" disabled={searching || !matches.length} aria-label={uiText("上一个匹配轮次")} onClick={() => move(-1)}><ArrowUpIcon /></button>
      <button type="button" disabled={searching || !matches.length} aria-label={uiText("下一个匹配轮次")} onClick={() => move(1)}><ArrowDownIcon /></button>
      <button type="button" aria-label={uiText("关闭查找")} onClick={request.close}><CloseIcon /></button>
    </div>
    <small>{!searching && matches[selected]?.snippet || uiText("搜索已加载的问题和回复，按 Enter 切换轮次")}</small>
  </div>;
}
