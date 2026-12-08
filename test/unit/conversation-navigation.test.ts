import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { expect, it, vi } from "vitest";
import type { SessionSnapshot, Turn } from "../../src/shared/types.js";
import { TurnList } from "../../web/src/components/TurnList.js";
import { SessionViewStore } from "../../web/src/lib/session-view-store.js";

vi.mock("../../web/src/components/TurnItem.js", () => ({
  TurnItem: ({ turn }: { turn: Turn }) => h("article", { "data-turn-id": turn.id })
}));

it("mounts one navigation mark per turn as the conversation grows", () => {
  const { document, window } = parseHTML("<html><body></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  const store = new SessionViewStore();
  const root = document.body;
  const turn: Turn = {
    id: "first", userMessage: { text: "First question", timestamp: 0 }, status: "completed",
    assistantText: "First answer", thinkingBlocks: [], toolCalls: [],
    summaryLabel: "", liveStatusText: "", startedAt: 0,
    stats: { toolCallCount: 0, toolErrorCount: 0, thinkingBlockCount: 0 }
  };
  const snapshot: SessionSnapshot = {
    sessionKey: "chat", sessionId: "chat", projectId: "project", projectName: "Project", cwd: "/project",
    processState: "ready", availableModels: [], thinkingLevel: "off", availableThinkingLevels: [], commands: [],
    isStreaming: false, isCompacting: false, isRetrying: false, statusLabel: "已完成",
    turns: [turn], queue: { steering: [], followUp: [] }, pendingDialogs: [], extensionStatuses: {},
    extensionWidgets: [], notifications: [], seq: 1
  };
  const rail = () => root.querySelector("nav[aria-label='对话快速导航']");
  try {
    store.setSnapshot(snapshot);
    act(() => render(h(TurnList, {
      sessionKey: "chat", projectName: "Project", cwd: "/project", sessionView: store
    }), root));
    expect(rail()).toBeNull();

    const next = { ...turn, id: "second", userMessage: { text: "Second question", timestamp: 1 } };
    act(() => store.setSnapshot({ ...snapshot, turns: [turn, next], seq: 2 }));
    expect(rail()?.querySelectorAll(".conv-rail-tick")).toHaveLength(2);
    expect(rail()?.querySelector('[aria-current="step"]')?.getAttribute("aria-label")).toContain("Second question");
  } finally {
    act(() => render(null, root));
    store.dispose();
    vi.unstubAllGlobals();
  }
});
