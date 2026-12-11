import type { DiffLayerKind } from "@shared/types";
import { useEffect, useRef, useState } from "preact/hooks";
import { uiText } from "../lib/i18n";

export interface CommentAnchor {
  path: string;
  source: string;
  layer?: DiffLayerKind;
  fingerprint?: string;
  side: "old" | "new";
  line: string;
  code: string;
}
export interface ReviewComment extends CommentAnchor { id: string; text: string }

const VALID_LAYERS = new Set<DiffLayerKind>(["git-staged", "git-unstaged", "git-untracked", "session", "turn"]);

export function layerDisplayLabel(layer?: DiffLayerKind): string {
  if (layer === "git-staged") return uiText("已暂存");
  if (layer === "git-unstaged") return uiText("未暂存");
  if (layer === "git-untracked") return uiText("新增文件");
  return "";
}

export function useDiffComments(sessionKey: string) {
  const memory = useRef(new Map<string, ReviewComment[]>());
  const [, refresh] = useState(0);
  const storageKey = "pi-studio:review:" + sessionKey;
  function readComments(): ReviewComment[] {
    const previous = memory.current.get(sessionKey);
    if (previous) return previous;
    let saved: ReviewComment[] = [];
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
      if (Array.isArray(parsed)) {
        saved = parsed
          .filter(v => v && typeof v.id === "string" && typeof v.text === "string" &&
            typeof v.path === "string" && typeof v.source === "string" && typeof v.code === "string" && typeof v.line === "string" &&
            (v.side === "old" || v.side === "new"))
          .map(v => ({
            ...v,
            ...(typeof v.layer === "string" && VALID_LAYERS.has(v.layer as DiffLayerKind) ? { layer: v.layer as DiffLayerKind } : {}),
            ...(typeof v.fingerprint === "string" ? { fingerprint: v.fingerprint } : {})
          }));
      }
    } catch { /* In-memory review is available without storage. */ }
    memory.current.set(sessionKey, saved);
    return saved;
  }
  const comments = readComments();
  const update = (next: ReviewComment[]) => {
    memory.current.set(sessionKey, next);
    try {
      if (next.length) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch { /* Keep this workbench's pending comments. */ }
    refresh(n => n + 1);
  };
  const select = (anchor: CommentAnchor) => {
    const current = memory.current.get(sessionKey) ?? comments;
    const existing = current.find(c => c.path === anchor.path && c.source === anchor.source &&
      (c.layer ?? "") === (anchor.layer ?? "") &&
      (c.fingerprint ?? "") === (anchor.fingerprint ?? "") &&
      c.side === anchor.side && c.line === anchor.line && c.code === anchor.code);
    if (existing) return existing.id;
    const id = crypto.randomUUID();
    update([...current, { ...anchor, id, text: "" }]);
    return id;
  };
  const removeSubmitted = (sent: ReviewComment[]) => update((memory.current.get(sessionKey) ?? []).filter(note =>
    !sent.some(item => item.id === note.id && item.text === note.text)));
  const getLatest = () => memory.current.get(sessionKey) ?? [];
  return { sessionKey, comments, update, select, removeSubmitted, getLatest };
}
export type DiffCommentsState = ReturnType<typeof useDiffComments>;

export function DiffComments({ state, isStale, verify, onAdd }: {
  state: DiffCommentsState;
  isStale: (note: CommentAnchor) => boolean;
  verify: (notes: ReviewComment[]) => Promise<Map<string, "changed" | "unavailable">>;
  onAdd: (message: string, onApplied: () => void) => void;
}) {
  const { comments, update } = state;
  const [checking, setChecking] = useState(false);
  const mounted = useRef(true);
  const latestSessionKeyRef = useRef(state.sessionKey);
  latestSessionKeyRef.current = state.sessionKey;
  const submitSeqRef = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (!comments.length) return null;
  const sendable = comments.filter(note => note.text.trim());
  const sideLabel = (side: CommentAnchor["side"]) => side === "old" ? uiText("旧版") : uiText("新版");
  return <section class="wb-review-comments" aria-label={uiText("待发送的批注")}>
    {comments.map(note => {
      const layerLabel = layerDisplayLabel(note.layer);
      return <div key={note.id} class="wb-review-note">
      <div class="wb-review-note-head">
        <label htmlFor={"review-" + note.id} title={note.path}>
          <strong>{note.path.split(/[\\/]/).filter(Boolean).slice(-2).join("/")}:{note.line}</strong>
          {" · "}{sideLabel(note.side)}
          {layerLabel ? <span class="wb-review-layer-pill">{layerLabel}</span> : null}
        </label>
        <button type="button" class="btn-ghost-sm" onClick={() => update(comments.filter(c => c.id !== note.id))}>{uiText("移除批注")}</button>
      </div>
      {isStale(note) && <span class="wb-review-stale">{uiText("原差异行已变动")}</span>}
      <code>{note.code}</code>
      <textarea id={"review-" + note.id} rows={2} value={note.text} placeholder={uiText("给这行代码留意见…")}
        onInput={e => update(comments.map(c => c.id === note.id ? { ...c, text: e.currentTarget.value } : c))} />
    </div>;
    })}
    <button type="button" class="btn-secondary" disabled={!sendable.length || checking} onClick={async () => {
      const seq = ++submitSeqRef.current;
      const startedSessionKey = state.sessionKey;
      setChecking(true);
      let states: Map<string, "changed" | "unavailable">;
      try {
        states = await verify(sendable);
      } catch {
        states = new Map(sendable.map(note => [note.id, "unavailable" as const]));
      } finally {
        if (mounted.current && submitSeqRef.current === seq) {
          setChecking(false);
        }
      }
      if (!mounted.current || submitSeqRef.current !== seq || latestSessionKeyRef.current !== startedSessionKey) return;
      const latest = state.getLatest();
      const stillSendable = sendable.filter(note =>
        latest.some(current => current.id === note.id && current.text === note.text && current.text.trim())
      );
      if (!stillSendable.length) return;
      const text = stillSendable.map(note => {
        const layerLabel = layerDisplayLabel(note.layer);
        const meta = [
          layerLabel,
          sideLabel(note.side),
          states.has(note.id) ? uiText(states.get(note.id) === "changed" ? "原差异行已变动" : "暂无法核对原差异") : ""
        ].filter(Boolean).join(", ");
        return [
          `${note.path}:${note.line} (${meta})`,
          note.code,
          note.text.trim()
        ].join("\n");
      }).join("\n\n");
      onAdd(uiText("代码审查意见") + "\n\n" + text, () => state.removeSubmitted(stillSendable));
    }}>{uiText("将 {0} 条批注加入对话", sendable.length)}</button>
  </section>;
}
