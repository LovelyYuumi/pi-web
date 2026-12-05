import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSnapshot, WsServerMessage } from "../../src/shared/types.js";
import { applySessionEvent, applySessionSnapshot } from "../../web/src/lib/session-updates.js";
import { SessionViewStore } from "../../web/src/lib/session-view-store.js";

const current: SessionSnapshot = {
  sessionKey: "a", sessionId: "a", projectId: "p", projectName: "project", cwd: "/project",
  processState: "ready", thinkingLevel: "off", availableThinkingLevels: [], availableModels: [], commands: [],
  isStreaming: true, isCompacting: false, isRetrying: false, statusLabel: "运行中",
  turns: [{
    id: "turn", userMessage: { text: "hello", timestamp: 0 }, status: "running", assistantText: "ab",
    thinkingBlocks: [], toolCalls: [], summaryLabel: "", liveStatusText: "", startedAt: 0,
    stats: { toolCallCount: 0, toolErrorCount: 0, thinkingBlockCount: 0 }
  }],
  queue: { steering: [], followUp: [] }, pendingDialogs: [], extensionStatuses: {},
  extensionWidgets: [], notifications: [], seq: 10
};

describe("session snapshots and ordered updates", () => {
  it("applies a newer full snapshot before queued deltas without duplicating text", () => {
    const next = { ...current, seq: 12, turns: [{ ...current.turns[0]!, assistantText: "abcd" }] };
    const applied = applySessionSnapshot(current, next);
    const queued = { type: "turn_delta", sessionKey: "a", seq: 11, turnId: "turn", field: "assistantText", delta: "c" } as const;
    expect(applySessionEvent(applied, queued)).toBe(next);
    expect(applySessionEvent(applied, { ...queued, seq: 12, delta: "d" })).toBe(next);
    const latest = applySessionEvent(applied, { ...queued, seq: 13, delta: "e" });
    expect(latest?.turns[0]?.assistantText).toBe("abcde");
    expect(applySessionSnapshot(latest, next)).toBe(latest);
    expect(applySessionEvent(latest, { type: "snapshot", sessionKey: "a", snapshot: next })).toBe(latest);
  });

  it("isolates sessions and accepts a full snapshot enriching the same revision", () => {
    const other = { ...current, sessionKey: "b", seq: 99 };
    expect(applySessionSnapshot(current, other)).toBe(current);
    expect(applySessionSnapshot(null, other)).toBeNull();
    expect(applySessionEvent(current, { type: "state_patch", sessionKey: "b", seq: 99, patch: { sessionName: "B" } })).toBe(current);
    const sameRevision = { ...current, sessionName: "A" };
    expect(applySessionSnapshot(current, sameRevision)).toBe(sameRevision);
  });

  it("tracks widget, status and crash revisions even when an older update arrives afterwards", () => {
    const updates: WsServerMessage[] = [
      { type: "extension_ui", sessionKey: "a", seq: 11, action: "setWidget", payload: { widgetKey: "progress", widgetLines: ["ready"] } },
      { type: "extension_ui", sessionKey: "a", seq: 12, action: "setStatus", payload: { statusKey: "runner", statusText: "done" } },
      { type: "process_crashed", sessionKey: "a", seq: 13, message: "stopped", canRecover: true }
    ];
    const latest = updates.reduce<SessionSnapshot | null>(applySessionEvent, current);
    expect(latest).toMatchObject({
      seq: 13, processState: "crashed", extensionStatuses: { runner: "done" },
      extensionWidgets: [{ widgetKey: "progress", widgetLines: ["ready"], widgetPlacement: "aboveEditor" }]
    });
    for (const event of updates) expect(applySessionEvent(latest, event)).toBe(latest);
    expect(applySessionEvent(latest, { type: "state_patch", seq: 11, sessionKey: "a", patch: { processState: "ready" } })).toBe(latest);
  });
});

describe("streaming view notifications", () => {
  let paint: (() => void) | undefined;
  beforeEach(() => {
    paint = undefined;
    vi.stubGlobal("requestAnimationFrame", vi.fn((callback: () => void) => { paint = callback; return 1; }));
    vi.stubGlobal("cancelAnimationFrame", vi.fn(() => { paint = undefined; }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const delta = (seq: number, text: string, turnId = "turn"): WsServerMessage => ({
    type: "turn_delta", sessionKey: "a", seq, turnId, field: "assistantText", delta: text
  });

  it("paints a burst once and keeps unrelated workspace state and turns stable", () => {
    const store = new SessionViewStore();
    const older = { ...current.turns[0]!, id: "older" };
    const initial = { ...current, turns: [older, ...current.turns] };
    store.setSnapshot(initial);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    for (let seq = 11; seq <= 50; seq++) store.applyEvent(delta(seq, "."));
    store.applyEvent(delta(49, "duplicate"));
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    paint!();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getTurns()[1]?.assistantText).toBe("ab" + ".".repeat(40));
    expect(store.getWorkspace()).toBe(initial);
    expect(store.getTurns()[0]).toBe(older);

    store.applyEvent(delta(51, " update", "older"));
    expect(store.getTurns()[0]?.assistantText).toBe("ab update");
    unsubscribe();
    paint!();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("orders HTTP snapshots, control events and session switches even with a suspended frame", () => {
    const store = new SessionViewStore();
    store.setSnapshot(current);
    const listener = vi.fn();
    store.subscribe(listener);
    store.applyEvent(delta(11, "c"));
    store.setSnapshot(latest => applySessionSnapshot(latest, current));
    expect(listener).not.toHaveBeenCalled();
    store.applyEvent({ type: "dialog_request", sessionKey: "a", seq: 12,
      dialog: { id: "q", method: "confirm", title: "Continue?", message: "Ready?", createdAt: 0 } });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getWorkspace()?.turns[0]?.assistantText).toBe("abc");
    expect(store.getWorkspace()?.pendingDialogs[0]?.id).toBe("q");
    expect(paint).toBeUndefined();

    store.applyEvent(delta(13, "d"));
    const enriched = { ...current, seq: 13, turns: store.getTurns(), sessionName: "Updated" };
    store.applyEvent({ type: "snapshot", sessionKey: "a", snapshot: enriched });
    expect(store.getWorkspace()).toBe(enriched);
    expect(paint).toBeUndefined();
    store.applyEvent(delta(14, "e"));
    const other = { ...current, sessionKey: "b", turns: [] };
    store.setSnapshot(other);
    store.applyEvent(delta(15, "old session"));
    expect(store.getWorkspace()).toBe(other);
    expect(store.getTurns()).toBe(other.turns);
    expect(paint).toBeUndefined();

    store.setSnapshot(current);
    store.applyEvent(delta(16, "f"));
    store.dispose();
    expect(paint).toBeUndefined();
  });

  it("coalesces live tool updates and immediately delivers the finished state", () => {
    const store = new SessionViewStore();
    store.setSnapshot(current);
    const listener = vi.fn();
    store.subscribe(listener);
    const upsert = {
      type: "turn_upsert", sessionKey: "a", seq: 11, turn: current.turns[0]!,
      statusLabel: "运行中", isStreaming: true, isCompacting: false, isRetrying: false
    } as const;
    store.applyEvent(upsert);
    store.applyEvent({ ...upsert, seq: 12, turn: { ...upsert.turn, liveStatusText: "Writing" } });
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    paint!();
    expect(store.getWorkspace()?.turns[0]?.liveStatusText).toBe("Writing");
    store.applyEvent(delta(13, "c"));
    store.applyEvent({ ...upsert, seq: 14, turn: { ...upsert.turn, status: "completed", assistantText: "abc" },
      statusLabel: "已完成", isStreaming: false, sessionFileChanges: [] });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getWorkspace()).toMatchObject({ seq: 14, isStreaming: false, sessionFileChanges: [] });
    expect(paint).toBeUndefined();
  });

  it("isolates thinking text in freshly decoded upserts while publishing changed workspace metadata", () => {
    const store = new SessionViewStore();
    const initial = { ...current, sessionFileChanges: [] };
    store.setSnapshot(initial);
    const update = {
      type: "turn_upsert", sessionKey: "a", seq: 11, turn: structuredClone(current.turns[0]!),
      sessionFileChanges: [], statusLabel: "运行中", isStreaming: true, isCompacting: false, isRetrying: false
    } as const;
    store.applyEvent({ ...update, sessionFileChanges: [], turn: {
      ...update.turn, thinkingBlocks: [{ index: 0, text: "Planning" }]
    } });
    paint!();
    expect(store.getWorkspace()).toBe(initial);
    expect(store.getTurns()[0]?.thinkingBlocks[0]?.text).toBe("Planning");

    store.applyEvent({ ...update, seq: 12, sessionFileChanges: [], turn: {
      ...update.turn, generatedImages: ["/project/test.png"]
    } });
    paint!();
    expect(store.getWorkspace()?.turns[0]?.generatedImages).toEqual(["/project/test.png"]);
  });

  it("keeps an earlier turn's file changes when it updates in the same frame as the live turn", () => {
    const store = new SessionViewStore();
    const last = current.turns[0]!;
    const first = { ...last, id: "first" };
    store.setSnapshot({ ...current, turns: [first, last] });
    const upsert = {
      type: "turn_upsert", sessionKey: "a", statusLabel: "运行中", isStreaming: true, isCompacting: false, isRetrying: false
    } as const;
    store.applyEvent({ ...upsert, seq: 11, turn: { ...first, fileChanges: [] } });
    store.applyEvent({ ...upsert, seq: 12, turn: { ...last, thinkingBlocks: [{ index: 0, text: "Continue" }] } });
    paint!();
    expect(store.getWorkspace()?.turns[0]?.fileChanges).toEqual([]);
    expect(store.getTurnAt("a", 1)?.thinkingBlocks[0]?.text).toBe("Continue");
    expect(store.getTurnAt("b", 1)).toBeUndefined();
  });
});

it("applies a thinking delta once to the selected block without touching answer text or the prior snapshot", () => {
  const turn = { ...current.turns[0]!, thinkingBlocks: [{ index: 2, text: "x" }, { index: 5, text: "y" }] };
  const before = { ...current, turns: [turn] };
  const event = { type: "thinking_delta", sessionKey: current.sessionKey, seq: current.seq + 1, turnId: turn.id, blockIndex: 5, delta: "z" } as const;
  const after = applySessionEvent(before, event)!;
  expect(after.turns[0]).toMatchObject({ assistantText: turn.assistantText, thinkingBlocks: [{ text: "x" }, { text: "yz" }] });
  expect(before.turns[0]!.thinkingBlocks[1]!.text).toBe("y");
  expect(applySessionEvent(after, event)).toBe(after);
});
