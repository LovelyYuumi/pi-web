import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { SideQuestionMessage } from "@shared/types";
import { askSessionSideQuestion } from "../lib/api";
import { currentLanguage, uiText } from "../lib/i18n";
import { SafeMarkdown } from "../lib/markdown";
import { ArrowUpIcon, CloseIcon, CopyIcon, SparklesIcon, TrashIcon } from "./Icons";

interface SideQuestionDrawerProps {
  open: boolean;
  sessionKey: string;
  initialQuestion?: string;
  triggerSeq: number;
  onClose: () => void;
  onCopied?: () => void;
}

export function SideQuestionDrawer({
  open,
  sessionKey,
  initialQuestion,
  triggerSeq,
  onClose,
  onCopied
}: SideQuestionDrawerProps) {
  const [messages, setMessages] = useState<SideQuestionMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [modelLabel, setModelLabel] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef(sessionKey);
  const messagesRef = useRef<SideQuestionMessage[]>(messages);
  messagesRef.current = messages;
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastHandledTriggerRef = useRef(0);

  // Reset ephemeral thread when switching sessions
  useEffect(() => {
    if (sessionRef.current !== sessionKey) {
      sessionRef.current = sessionKey;
      abortRef.current?.abort();
      abortRef.current = null;
      reqSeqRef.current++;
      setMessages([]);
      setInput("");
      setLoading(false);
      setError("");
      setModelLabel(undefined);
    }
  }, [sessionKey]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
    }
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [open]);

  const sendQuestion = useCallback(
    async (rawQuestion: string, priorHistory: SideQuestionMessage[]) => {
      const q = rawQuestion.trim();
      if (!q) return;
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const seq = ++reqSeqRef.current;
      const nextHistory: SideQuestionMessage[] = [...priorHistory, { role: "user", content: q }];
      setMessages(nextHistory);
      setInput("");
      setLoading(true);
      setError("");

      try {
        const res = await askSessionSideQuestion(
          sessionKey,
          {
            question: q,
            history: priorHistory,
            language: currentLanguage() === "en" ? "en" : "zh-CN"
          },
          ac.signal
        );
        if (seq !== reqSeqRef.current || ac.signal.aborted) return;
        setMessages([...nextHistory, { role: "assistant", content: res.answer }]);
        setModelLabel(res.modelLabel);
      } catch (err) {
        if (seq !== reqSeqRef.current || ac.signal.aborted) return;
        setError(err instanceof Error ? err.message : uiText("旁白快问失败"));
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [sessionKey]
  );

  // Handle `/btw <question>` auto-dispatch without stealing focus on subsequent message updates
  useEffect(() => {
    if (!open) return;
    if (triggerSeq !== lastHandledTriggerRef.current) {
      lastHandledTriggerRef.current = triggerSeq;
      const q = (initialQuestion || "").trim();
      if (q) {
        void sendQuestion(q, messagesRef.current);
        return;
      }
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, triggerSeq, initialQuestion, sendQuestion]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [open, messages, loading]);

  if (!open) return null;

  const handleCopy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => onCopied?.());
  };

  return (
    <aside class="btw-drawer" role="dialog" aria-label={uiText("旁白快问 (/btw)")}>
      <header class="btw-head">
        <div class="btw-head-title">
          <SparklesIcon size={14} />
          <strong>{uiText("旁白快问")}</strong>
          <span class="btw-badge">{uiText("不写入主会话")}</span>
        </div>
        <div class="btw-head-actions">
          {messages.length > 0 ? (
            <button
              type="button"
              class="btn-ghost-sm"
              disabled={loading}
              aria-label={uiText("清空对话")}
              onClick={() => {
                reqSeqRef.current++;
                setMessages([]);
                setError("");
                setLoading(false);
              }}
            >
              <TrashIcon size={13} />
            </button>
          ) : null}
          <button
            type="button"
            class="btn-ghost-sm"
            aria-label={uiText("关闭")}
            onClick={onClose}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </header>

      <div class="btw-messages" ref={listRef}>
        {messages.length === 0 && !loading ? (
          <div class="btw-empty">
            <p class="btw-empty-title">{uiText("顺手问个小问题，不打断主对话")}</p>
            <p class="btw-empty-desc">
              {uiText("自动携带当前会话只读上下文，哪怕主任务正在运行也能并行提问；关闭后不会污染主历史。")}
            </p>
          </div>
        ) : (
          messages.map((msg, idx) => (
            <div key={idx} class={`btw-msg is-${msg.role}`}>
              {msg.role === "user" ? (
                <div class="btw-msg-user">{msg.content}</div>
              ) : (
                <div class="btw-msg-assistant">
                  <SafeMarkdown text={msg.content} nested />
                  <button
                    type="button"
                    class="btn-ghost-sm btw-copy-btn"
                    aria-label={uiText("复制回答")}
                    onClick={() => handleCopy(msg.content)}
                  >
                    <CopyIcon size={12} />
                  </button>
                </div>
              )}
            </div>
          ))
        )}
        {loading ? (
          <div class="btw-loading">
            <span class="btw-pulse" aria-hidden="true" />
            <span>{uiText("思考中…")}</span>
          </div>
        ) : null}
        {error ? (
          <div class="btw-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>

      <form
        class="btw-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!loading && input.trim()) {
            void sendQuestion(input, messages);
          }
        }}
      >
        <input
          ref={inputRef}
          type="text"
          class="ui-input btw-input"
          value={input}
          disabled={loading}
          placeholder={uiText("输入旁白问题，按 Enter 发送…")}
          onInput={(e) => setInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <button
          type="submit"
          class="btn-primary-sm btw-send-btn"
          disabled={loading || !input.trim()}
          aria-label={uiText("发送")}
        >
          <ArrowUpIcon size={14} />
        </button>
      </form>
      {modelLabel ? <div class="btw-foot mono">{modelLabel}</div> : null}
    </aside>
  );
}
