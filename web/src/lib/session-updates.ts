import type { SessionSnapshot, Turn, WsServerMessage } from "@shared/types";

function indexOfTurn(turns: Turn[], id: string) {
  const last = turns.length - 1;
  return turns[last]?.id === id ? last : turns.findIndex(turn => turn.id === id);
}

type TextDelta = Extract<WsServerMessage, {type:"turn_delta" | "thinking_delta"}>;

// Only the contiguous text suffix can outlive the HTTP snapshot. A structural
// change, an unknown target or a missing sequence number requires ordered resync.
export class HistoryDeltaBuffer {
  private deltas: TextDelta[] = [];
  private chars = 0;
  private invalid = false;

  record(event: WsServerMessage) {
    if (event.type === "subagent_update") this.invalid = true; // no sequence number
    if (event.type !== "turn_delta" && event.type !== "thinking_delta") {
      if ("seq" in event) {
        this.deltas.length = 0;
        this.chars = 0;
      }
      return;
    }
    if (this.invalid || this.deltas.length >= 256 || this.chars + event.delta.length > 128 * 1024) {
      this.invalid = true;
      return;
    }
    this.chars += event.delta.length;
    this.deltas.push(event);
  }

  merge(snapshot: SessionSnapshot, revision: number) {
    if (this.invalid) return;
    if (snapshot.seq >= revision) return snapshot;
    let result = snapshot;
    for (const event of this.deltas) {
      if (event.seq <= snapshot.seq) continue;
      const turn = result.turns.at(-1);
      if (event.seq !== result.seq + 1 || event.sessionKey !== result.sessionKey || turn?.id !== event.turnId ||
          (event.type === "thinking_delta" && !turn.thinkingBlocks.some(block => block.index === event.blockIndex))) return;
      result = applySessionEvent(result,event)!;
    }
    return result.seq === revision ? result : undefined;
  }
}

/** A full snapshot can enrich the current revision. A delta must advance it. */
export function applySessionSnapshot(current: SessionSnapshot | null, next: SessionSnapshot) {
  if (next.pendingHistory && !current?.pendingHistory) return current;
  return current && current.sessionKey === next.sessionKey && current.seq <= next.seq ? next : current;
}

export function applySessionEvent(current: SessionSnapshot | null, event: WsServerMessage): SessionSnapshot | null {
  if (event.type === "snapshot") return applySessionSnapshot(current, event.snapshot);
  if (event.type === "subagent_update") {
    if (!current || event.sessionKey !== current.sessionKey) return current;
    const turns = current.turns.slice();
    const targetId = event.turnId || event.run.turnId;
    let index = targetId ? indexOfTurn(turns, targetId) : -1;
    if (index < 0 && turns.length > 0) {
      // Fallback: check any turn already referencing this runId, else active/latest turn
      index = turns.findIndex((t) => t.subagentRuns?.some((r) => r.runId === event.run.runId));
      if (index < 0) index = turns.length - 1;
    }
    if (index < 0) return current;
    const turn = turns[index]!;
    const existing = turn.subagentRuns ?? [];
    const runIdx = existing.findIndex((r) => r.runId === event.run.runId);
    const nextRuns =
      runIdx === -1
        ? [...existing, event.run]
        : existing.map((r, i) => (i === runIdx ? event.run : r));
    turns[index] = { ...turn, subagentRuns: nextRuns };
    return { ...current, turns };
  }
  if (!current || !("seq" in event) || event.sessionKey !== current.sessionKey || event.seq <= current.seq) {
    return current;
  }
  const seq = event.seq;
  switch (event.type) {
    case "thinking_delta": {
      const index = indexOfTurn(current.turns, event.turnId);
      const turn = current.turns[index];
      if (!turn) return { ...current, seq };
      const thinkingBlocks = turn.thinkingBlocks.map(block => block.index === event.blockIndex
        ? { ...block, text: block.text + event.delta } : block);
      const turns = current.turns.slice();
      turns[index] = { ...turn, thinkingBlocks };
      return { ...current, seq, turns };
    }
    case "turn_delta": {
      const index = indexOfTurn(current.turns, event.turnId);
      if (index < 0) return { ...current, seq };
      const turn = current.turns[index]!;
      const turns = current.turns.slice();
      turns[index] = { ...turn, assistantText: turn.assistantText + event.delta };
      return { ...current, seq, turns };
    }
    case "turns_sync":
    case "turn_upsert": {
      let turns;
      if (event.type === "turns_sync") {
        turns = event.turns;
      } else {
        turns = current.turns.slice();
        const index = indexOfTurn(turns, event.turn.id);
        if (index < 0) turns.push(event.turn);
        else turns[index] = event.turn;
      }
      return {
        ...current, seq, turns,
        ...(event.type === "turns_sync" && current.pendingHistory ? { pendingHistory: undefined } : {}),
        ...(event.sessionFileChanges !== undefined ? { sessionFileChanges: event.sessionFileChanges } : {}),
        statusLabel: event.statusLabel,
        isStreaming: event.isStreaming,
        isCompacting: event.isCompacting,
        isRetrying: event.isRetrying
      };
    }
    case "state_patch":
      return { ...current, ...event.patch, seq };
    case "queue_update":
      return { ...current, queue: event.queue, seq };
    case "dialog_request":
      return {
        ...current, seq, statusLabel: "等待输入",
        pendingDialogs: current.pendingDialogs.some((dialog) => dialog.id === event.dialog.id)
          ? current.pendingDialogs : [...current.pendingDialogs, event.dialog]
      };
    case "dialog_resolved":
      return { ...current, seq, pendingDialogs: current.pendingDialogs.filter((dialog) => dialog.id !== event.dialogId) };
    case "extension_ui": {
      if (event.action === "setStatus") {
        const key = String(event.payload.statusKey || "");
        const text = event.payload.statusText;
        const extensionStatuses = { ...current.extensionStatuses };
        if (typeof text === "string" && text) extensionStatuses[key] = text;
        else delete extensionStatuses[key];
        return { ...current, seq, extensionStatuses };
      }
      if (event.action === "setWidget") {
        const key = String(event.payload.widgetKey || "");
        const lines = event.payload.widgetLines;
        const extensionWidgets = current.extensionWidgets.filter((widget) => widget.widgetKey !== key);
        if (Array.isArray(lines)) {
          const placement = event.payload.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor";
          extensionWidgets.push({ widgetKey: key, widgetLines: lines, widgetPlacement: placement });
        }
        return { ...current, seq, extensionWidgets };
      }
      return current;
    }
    case "process_crashed":
      return {
        ...current, seq, processState: "crashed", processError: event.message, statusLabel: "已中断",
        isStreaming: false, isCompacting: false, isRetrying: false, pendingDialogs: []
      };
  }
}
