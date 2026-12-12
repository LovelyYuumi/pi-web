import type { SessionSnapshot, Turn, WsServerMessage } from "@shared/types";
import { applySessionEvent } from "./session-updates";

type Snapshot = SessionSnapshot | null;
const emptyTurns: Turn[] = [];

// Upserts are JSON, so even unchanged metadata arrives with new object identities.
function samePayload(before: unknown, after: unknown): boolean {
  if (before === after) return true;
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return false;
  if (Array.isArray(before) || Array.isArray(after)) {
    return Array.isArray(before) && Array.isArray(after) && before.length === after.length
      && before.every((item, i) => samePayload(item, after[i]));
  }
  const previous = before as Record<string, unknown>;
  const next = after as Record<string, unknown>;
  const keys = Object.keys(previous);
  return keys.length === Object.keys(after).length
    && keys.every(key => Object.hasOwn(next, key) && samePayload(previous[key], next[key]));
}

function sameRunningTurnMetadata(before: Turn | undefined, after: Turn | undefined): boolean {
  if (!before || !after || before.id !== after.id) return false;
  // Only the transcript consumers use these text fields. Compare the rest so
  // a change to tools, generated images, or file review still reaches the workspace.
  const { assistantText: _beforeText, thinkingBlocks: _beforeThinking, ...oldMetadata } = before;
  const { assistantText: _afterText, thinkingBlocks: _afterThinking, ...newMetadata } = after;
  return samePayload(oldMetadata, newMetadata);
}

/** The feed and live console read streamed content. The workspace needs structural updates. */
export class SessionViewStore {
  private current: Snapshot = null;
  private workspace: Snapshot = null;
  private pendingWorkspace?: SessionSnapshot;
  private readonly listeners = new Set<() => void>();
  private frame?: number;

  getSnapshot = () => this.current;
  getWorkspace = () => this.workspace;
  getWorkspaceTurns = () => this.workspace?.turns ?? emptyTurns;
  getTurns = () => this.current?.turns ?? emptyTurns;
  getTurnAt = (sessionKey: string, index: number) =>
    this.current?.sessionKey === sessionKey ? this.current.turns[index] : undefined;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private notify = () => {
    this.frame = undefined;
    const pending = this.pendingWorkspace;
    this.pendingWorkspace = undefined;
    if (pending && (!this.workspace || pending.turns.length !== this.workspace.turns.length
      || !sameRunningTurnMetadata(this.workspace.turns.at(-1), pending.turns.at(-1))
      || !samePayload(this.workspace.sessionFileChanges, pending.sessionFileChanges))) {
      this.workspace = pending;
    }
    for (const listener of this.listeners) listener();
  };

  setSnapshot = (update: Snapshot | ((current: Snapshot) => Snapshot)) => {
    const next = typeof update === "function" ? update(this.current) : update;
    if (this.current === next) return;
    this.current = this.workspace = next;
    this.pendingWorkspace = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.notify();
  };

  applyEvent(event: WsServerMessage) {
    const current = this.current;
    const next = applySessionEvent(current, event);
    if (next === current) return;
    const runningUpdate = event.type === "turn_upsert" && event.turn.status === "running"
      && current?.isStreaming && event.isStreaming && event.statusLabel === current.statusLabel
      && event.isCompacting === current.isCompacting && event.isRetrying === current.isRetrying;
    if (event.type !== "turn_delta" && event.type !== "thinking_delta" && !runningUpdate) {
      this.setSnapshot(next);
      return;
    }
    // Advance the revision now so HTTP responses and reconnects see every accepted update,
    // even while animation frames are suspended in a background tab.
    this.current = next;
    if (runningUpdate && next) {
      if (next.turns.at(-1) === event.turn) {
        this.pendingWorkspace = next;
      } else {
        // A change to an earlier turn may affect the workbench and navigation.
        this.workspace = next;
        this.pendingWorkspace = undefined;
      }
    }
    this.frame ??= requestAnimationFrame(this.notify);
  }

  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.pendingWorkspace = undefined;
    this.listeners.clear();
  }
}
