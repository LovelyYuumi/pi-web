import { describe, expect, it } from "vitest";
import type { SessionSnapshot, WsServerMessage } from "../../src/shared/types.js";
import { applySessionEvent, applySessionSnapshot } from "../../web/src/lib/session-updates.js";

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
