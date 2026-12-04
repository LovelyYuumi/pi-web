import type { SessionSnapshot, Turn, WsServerMessage } from "@shared/types";
import { applySessionEvent } from "./session-updates";

type Snapshot = SessionSnapshot | null;
const emptyTurns: Turn[] = [];

/** The feed and live console read streaming text. The workspace needs only structural updates. */
export class SessionViewStore {
  private current: Snapshot = null;
  private workspace: Snapshot = null;
  private readonly listeners = new Set<() => void>();
  private frame?: number;

  getWorkspace = () => this.workspace;
  getTurns = () => this.current?.turns ?? emptyTurns;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private notify = () => {
    this.frame = undefined;
    for (const listener of this.listeners) listener();
  };

  setSnapshot = (update: Snapshot | ((current: Snapshot) => Snapshot)) => {
    const next = typeof update === "function" ? update(this.current) : update;
    if (this.current === next) return;
    this.current = this.workspace = next;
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
    if (event.type !== "turn_delta" && !runningUpdate) {
      this.setSnapshot(next);
      return;
    }
    // Advance the revision now so HTTP responses and reconnects see every accepted update,
    // even while animation frames are suspended in a background tab.
    this.current = next;
    if (runningUpdate) this.workspace = next;
    this.frame ??= requestAnimationFrame(this.notify);
  }

  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.listeners.clear();
  }
}
