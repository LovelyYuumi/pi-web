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
  if (before === after) return true;
  if (
    before.status !== after.status ||
    before.liveStatusText !== after.liveStatusText ||
    before.summaryLabel !== after.summaryLabel ||
    before.completedAt !== after.completedAt ||
    before.errorMessage !== after.errorMessage ||
    before.toolCalls.length !== after.toolCalls.length ||
    (before.fileChanges?.length ?? 0) !== (after.fileChanges?.length ?? 0)
  ) {
    return false;
  }
  // Only the transcript consumers use assistantText/thinkingBlocks. Compare the rest without
  // allocating shallow rest-clone objects on every streamed turn_upsert.
  const prev = before as unknown as Record<string, unknown>;
  const next = after as unknown as Record<string, unknown>;
  const prevKeys = Object.keys(prev);
  let prevCount = 0;
  for (let i = 0; i < prevKeys.length; i++) {
    const key = prevKeys[i]!;
    if (key === "assistantText" || key === "thinkingBlocks") continue;
    prevCount++;
    if (!Object.hasOwn(next, key) || !samePayload(prev[key], next[key])) return false;
  }
  const nextKeys = Object.keys(next);
  let nextCount = 0;
  for (let i = 0; i < nextKeys.length; i++) {
    const key = nextKeys[i]!;
    if (key === "assistantText" || key === "thinkingBlocks") continue;
    nextCount++;
  }
  return prevCount === nextCount;
}

/** The feed and live console read streamed content. The workspace needs structural updates. */
export class SessionViewStore {
  private current: Snapshot = null;
  private workspace: Snapshot = null;
  private pendingWorkspace?: SessionSnapshot;
  private readonly liveListeners = new Set<() => void>();
  private readonly workspaceListeners = new Set<() => void>();
  private readonly turnListeners = new Map<number, Set<() => void>>();
  private readonly dirtyTurnIndices = new Set<number>();
  private notifyAllTurns = false;
  private workspaceDirty = false;
  private frame?: number;

  getSnapshot = () => this.current;
  getWorkspace = () => this.workspace;
  getWorkspaceTurns = () => this.workspace?.turns ?? emptyTurns;
  getTurns = () => this.current?.turns ?? emptyTurns;
  getTurnAt = (sessionKey: string, index: number) =>
    this.current?.sessionKey === sessionKey ? this.current.turns[index] : undefined;

  subscribe = (listener: () => void) => {
    this.liveListeners.add(listener);
    return () => { this.liveListeners.delete(listener); };
  };

  subscribeWorkspace = (listener: () => void) => {
    this.workspaceListeners.add(listener);
    return () => { this.workspaceListeners.delete(listener); };
  };

  subscribeTurn = (index: number, listener: () => void) => {
    let bucket = this.turnListeners.get(index);
    if (!bucket) {
      bucket = new Set();
      this.turnListeners.set(index, bucket);
    }
    bucket.add(listener);
    return () => {
      const currentBucket = this.turnListeners.get(index);
      if (!currentBucket) return;
      currentBucket.delete(listener);
      if (currentBucket.size === 0) this.turnListeners.delete(index);
    };
  };

  private notify = () => {
    this.frame = undefined;
    const pending = this.pendingWorkspace;
    this.pendingWorkspace = undefined;
    let workspaceChanged = this.workspaceDirty;
    this.workspaceDirty = false;

    if (pending && (!this.workspace || pending.turns.length !== this.workspace.turns.length
      || !sameRunningTurnMetadata(this.workspace.turns.at(-1), pending.turns.at(-1))
      || !samePayload(this.workspace.sessionFileChanges, pending.sessionFileChanges))) {
      this.workspace = pending;
      workspaceChanged = true;
    }

    const notifyAll = this.notifyAllTurns;
    this.notifyAllTurns = false;
    const dirtyIndices = notifyAll ? null : Array.from(this.dirtyTurnIndices);
    this.dirtyTurnIndices.clear();

    if (workspaceChanged) {
      for (const listener of this.workspaceListeners) listener();
    }
    for (const listener of this.liveListeners) listener();

    if (notifyAll) {
      for (const bucket of this.turnListeners.values()) {
        for (const listener of bucket) listener();
      }
    } else if (dirtyIndices) {
      for (let i = 0; i < dirtyIndices.length; i++) {
        const bucket = this.turnListeners.get(dirtyIndices[i]!);
        if (!bucket) continue;
        for (const listener of bucket) listener();
      }
    }
  };

  setSnapshot = (update: Snapshot | ((current: Snapshot) => Snapshot)) => {
    const next = typeof update === "function" ? update(this.current) : update;
    if (this.current === next) return;
    this.current = this.workspace = next;
    this.pendingWorkspace = undefined;
    this.workspaceDirty = true;
    this.notifyAllTurns = true;
    this.dirtyTurnIndices.clear();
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
    if (next) {
      const targetTurnId = event.type === "turn_upsert" ? event.turn.id : event.turnId;
      const tailIdx = next.turns.length - 1;
      if (tailIdx >= 0 && next.turns[tailIdx]?.id === targetTurnId) {
        this.dirtyTurnIndices.add(tailIdx);
      } else {
        const idx = next.turns.findIndex((t) => t.id === targetTurnId);
        if (idx >= 0) this.dirtyTurnIndices.add(idx);
        else this.notifyAllTurns = true;
      }
    }
    if (runningUpdate && next) {
      if (next.turns.at(-1) === event.turn) {
        this.pendingWorkspace = next;
      } else {
        // A change to an earlier turn may affect the workbench and navigation.
        this.workspace = next;
        this.workspaceDirty = true;
        this.pendingWorkspace = undefined;
      }
    }
    this.frame ??= requestAnimationFrame(this.notify);
  }

  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.pendingWorkspace = undefined;
    this.workspaceDirty = false;
    this.notifyAllTurns = false;
    this.dirtyTurnIndices.clear();
    this.liveListeners.clear();
    this.workspaceListeners.clear();
    this.turnListeners.clear();
  }
}
