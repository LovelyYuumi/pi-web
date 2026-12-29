import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import { PLAN_STATUS_KEY } from "../../extensions/plan-mode.mjs";
import { SessionRuntime } from "../../src/server/session-runtime.js";
import type { SessionPermissionState, SessionSnapshot, WsServerMessage } from "../../src/shared/types.js";
import { applySessionEvent, applySessionSnapshot, HistoryDeltaBuffer } from "../../web/src/lib/session-updates.js";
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
  it("merges only the unseen contiguous tail of a live history request",()=>{
    const buf = new HistoryDeltaBuffer();
    const delta = {type:"turn_delta",sessionKey:"a",turnId:"turn",field:"assistantText",seq:11,delta:"c"} as const;
    buf.record(delta);
    buf.record({...delta,seq:12,delta:"d"});
    const mid = applySessionEvent(current,delta)!;
    for (const start of [current,mid]) {
      const result = buf.merge(start,12)!;
      expect(result.turns[0]?.assistantText).toBe("abcd");
      expect(buf.merge(result,12)).toBe(result);
    }
    expect(current.turns[0]?.assistantText).toBe("ab");
    expect(buf.merge(current,13)).toBeUndefined();
    buf.record({type:"state_patch",seq:13,sessionKey:"a",patch:{isStreaming:false}});
    expect(buf.merge(current,13)).toBeUndefined();
    for (const change of [{seq:12},{turnId:"other"},{sessionKey:"other"},{delta:"a".repeat(131073)}]) {
      const other = new HistoryDeltaBuffer();
      other.record({...delta,...change});
      expect(other.merge(current,change.seq ?? 11)).toBeUndefined();
    }
  });

  it("rejects missing thought blocks and oversized queues while preserving valid thinking text",()=>{
    const buf = new HistoryDeltaBuffer();
    const delta = {type:"thinking_delta",sessionKey:"a",turnId:"turn",blockIndex:0,seq:11,delta:"abc"} as const;
    buf.record(delta);
    expect(buf.merge(current,11)).toBeUndefined();
    const withThought = {...current,turns:[{...current.turns[0]!,thinkingBlocks:[{index:0,text:"x"}]}]};
    expect(buf.merge(withThought,11)?.turns[0]?.thinkingBlocks[0]?.text).toBe("xabc");
    for(let seq=12;seq<=267;seq++) buf.record({...delta,seq});
    expect(buf.merge(withThought,267)).toBeUndefined();
  });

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

  it("retains the initial preview marker across deltas and clears it only on complete history", () => {
    const preview={...current,pendingHistory:94};
    const streamed=applySessionEvent(preview,{type:"turn_delta",sessionKey:"a",seq:11,turnId:"turn",field:"assistantText",delta:"c"});
    expect(streamed?.pendingHistory).toBe(94);
    expect(applySessionSnapshot(streamed,current)).toBe(streamed);
    const full={...current,seq:11,turns:[{...current.turns[0]!,id:"older"},streamed!.turns[0]!]};
    expect(applySessionSnapshot(streamed,full)).toBe(full);
    expect(applySessionSnapshot(full,streamed!)).toBe(full);
    const synced=applySessionEvent(streamed,{type:"turns_sync",sessionKey:"a",seq:12,turns:full.turns,
      statusLabel:"运行中",isStreaming:true,isCompacting:false,isRetrying:false});
    expect(synced?.pendingHistory).toBeUndefined();
    expect(synced?.turns.at(-1)?.assistantText).toBe("abc");
  });

  it("publishes only the latest settled turn on long branches and resyncs a multi-turn revision", async () => {
    const rt = new SessionRuntime({sessionKey:"a",projectId:"p",projectName:"project",cwd:process.cwd(),piBin:"unused"});
    const entries = Array.from({length:60},(_,i)=>({
      type:"message",id:"user-"+i,parentId:i ? "user-"+(i-1) : null,
      message:{role:"user",timestamp:100+i,content:"Question "+i}
    }));
    const agg=rt["aggregator"];
    agg.loadFromAgentMessages(entries.map(e=>e.message));
    expect(agg.getTurns()).toHaveLength(60);
    rt["applyEntriesMeta"](entries.slice(0,-1),entries.at(-2)!.id);
    const events:WsServerMessage[]=[];
    rt.on("broadcast",event=>events.push(event));
    rt["rpc"]={isAlive:true,sendCommand: async ({type}:{type:string}) =>
      type==="get_entries" ? {entries,leafId:entries.at(-1)!.id} : undefined} as any;
    await rt["refreshStateAndStatsAfterSettle"]();
    expect(events[0]).toMatchObject({type:"turn_upsert",turn:{userEntryId:"user-59"}});
    events.length=0;
    entries[1]!.id="revised";
    entries[2]!.parentId="revised";
    entries[59]!.id="revised-end";
    await rt["refreshStateAndStatsAfterSettle"]();
    expect(events[0]?.type).toBe("turns_sync");
  });

  it("isolates sessions and accepts a full snapshot enriching the same revision", () => {
    const other = { ...current, sessionKey: "b", seq: 99 };
    expect(applySessionSnapshot(current, other)).toBe(current);
    expect(applySessionSnapshot(null, other)).toBeNull();
    expect(applySessionEvent(current, { type: "state_patch", sessionKey: "b", seq: 99, patch: { sessionName: "B" } })).toBe(current);
    const sameRevision = { ...current, sessionName: "A" };
    expect(applySessionSnapshot(current, sameRevision)).toBe(sameRevision);
  });

  it("publishes the server permission projection on mode, plan lock and global default changes", async () => {
    const runtime = new SessionRuntime({
      sessionKey: "a", projectId: "p", projectName: "project", cwd: process.cwd(), piBin: "unused"
    });
    const publishStatus = (statusKey: string, statusText?: string) => runtime["handleExtensionUIRequest"]({
      type: "extension_ui_request", id: "", method: "setStatus", statusKey, statusText
    });
    await runtime.syncDefaultPermissionMode("ask-risky");
    publishStatus(PERMISSION_STATUS_KEY, JSON.stringify({ baseMode: "ask-risky", explicitMode: false }));
    const initial = runtime.getSnapshot();
    expect(initial.permission).toMatchObject({ baseMode: "ask-risky", defaultMode: "ask-risky" });
    let browser: SessionSnapshot | null = initial;
    runtime.on("broadcast", (event) => { browser = applySessionEvent(browser, event); });

    const standardStatus = { baseMode: "standard", explicitMode: true };
    publishStatus(PERMISSION_STATUS_KEY, JSON.stringify(standardStatus));
    expect(browser?.permission).toMatchObject({ baseMode: "standard", defaultMode: "ask-risky", effectiveReadOnly: false });
    expect(browser?.extensionStatuses[PERMISSION_STATUS_KEY]).toBe(JSON.stringify(standardStatus));

    publishStatus(PERMISSION_STATUS_KEY, JSON.stringify({ ...standardStatus, effectiveReadOnly: true, locks: ["plan"] }));
    publishStatus(PLAN_STATUS_KEY, JSON.stringify({ active: true }));
    expect(browser?.permission).toMatchObject({ effectiveReadOnly: true, locks: ["plan"] });
    publishStatus(PERMISSION_STATUS_KEY, JSON.stringify(standardStatus));
    expect(browser?.permission?.effectiveReadOnly).toBe(true); // The plan status has not cleared yet.
    publishStatus(PLAN_STATUS_KEY);
    expect(browser?.permission).toMatchObject({ effectiveReadOnly: false, locks: [] });

    const beforeDefaultChange = runtime.getSnapshot();
    await runtime.syncDefaultPermissionMode("read-only");
    expect(browser?.permission).toEqual(runtime.getSnapshot().permission);
    expect(browser?.permission).toMatchObject({ baseMode: "standard", defaultMode: "read-only", effectiveReadOnly: false });
    expect(browser?.seq).toBeGreaterThan(beforeDefaultChange.seq);
    expect(applySessionSnapshot(browser, beforeDefaultChange)).toBe(browser);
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

  it("publishes authoritative permission during streaming without losing text or trusting stale status", () => {
    const store = new SessionViewStore();
    const permission = {
      baseMode: "ask-risky", defaultMode: "ask-risky", effectiveReadOnly: false, locks: [], forced: false, sessionRuleCount: 0
    } satisfies SessionPermissionState;
    const initial = { ...current, permission };
    store.setSnapshot(initial);
    const listener = vi.fn();
    store.subscribe(listener);
    const status = {
      type: "extension_ui", sessionKey: "a", seq: 12, action: "setStatus",
      payload: { statusKey: PERMISSION_STATUS_KEY, statusText: JSON.stringify(permission) }
    } as const;
    store.applyEvent(delta(11, "c"));
    const patch = {
      type: "state_patch", sessionKey: "a", seq: 13,
      patch: { permission: { ...permission, baseMode: "read-only", effectiveReadOnly: true } }
    } as const;
    store.applyEvent(patch);
    const latest = store.getWorkspace();
    expect(latest).toMatchObject({ seq: 13, permission: patch.patch.permission, isStreaming: true });
    expect(latest?.turns[0]?.assistantText).toBe("abc");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(paint).toBeUndefined();

    store.applyEvent(status);
    store.applyEvent({ ...patch, seq: 12, patch: { permission } });
    expect(store.getWorkspace()).toBe(latest);
    store.applyEvent({ ...status, seq: 14 });
    expect(store.getWorkspace()?.permission).toEqual(patch.patch.permission);
    store.applyEvent(delta(15, "d"));
    expect(store.getTurns()[0]?.assistantText).toBe("abcd");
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

  it("notifies only the streaming turn subscriber and skips workspace/older-turn listeners on text deltas", () => {
    const store = new SessionViewStore();
    const older = { ...current.turns[0]!, id: "older" };
    const tail = { ...current.turns[0]!, id: "turn" };
    store.setSnapshot({ ...current, turns: [older, tail] });

    const workspaceListener = vi.fn();
    const olderTurnListener = vi.fn();
    const tailTurnListener = vi.fn();
    const liveListener = vi.fn();

    const u1 = store.subscribeWorkspace(workspaceListener);
    const u2 = store.subscribeTurn(0, olderTurnListener);
    const u3 = store.subscribeTurn(1, tailTurnListener);
    const u4 = store.subscribe(liveListener);

    store.applyEvent(delta(11, "x"));
    store.applyEvent(delta(12, "y"));
    paint!();

    expect(workspaceListener).not.toHaveBeenCalled();
    expect(olderTurnListener).not.toHaveBeenCalled();
    expect(tailTurnListener).toHaveBeenCalledTimes(1);
    expect(liveListener).toHaveBeenCalledTimes(1);
    expect(store.getTurnAt("a", 1)?.assistantText).toBe("abxy");

    // Structural change (new session snapshot) notifies workspace and all turn listeners cleanly.
    store.setSnapshot({ ...current, seq: 13, turns: [older, { ...tail, assistantText: "done", status: "completed" }] });
    expect(workspaceListener).toHaveBeenCalledTimes(1);
    expect(olderTurnListener).toHaveBeenCalledTimes(1);
    expect(tailTurnListener).toHaveBeenCalledTimes(2);

    u1();
    u2();
    u3();
    u4();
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
