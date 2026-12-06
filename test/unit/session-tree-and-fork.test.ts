import { describe, expect, it, vi } from "vitest";
import sessionTreeExtension, {
  parseTreeNavPayload,
  TREE_NAV_COMMAND,
  TREE_NAV_STATUS_KEY
} from "../../extensions/session-tree.mjs";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";
import { detectTuiOnlyCommand } from "../../web/src/lib/commands.js";

describe("session-tree extension & branch entry mapping", () => {
  it("keeps /fork and /tree out of TUI_ONLY_COMMANDS", () => {
    expect(detectTuiOnlyCommand("/fork", [])).toBeNull();
    expect(detectTuiOnlyCommand("/tree", [])).toBeNull();
  });

  it("maps Turn userEntryId and assistantLeafEntryId along active branch on load & sync", () => {
    const aggregator = new TurnAggregator();
    aggregator.loadFromAgentMessages([
      { role: "user", content: [{ type: "text", text: "first question" }], timestamp: 1000 },
      { role: "assistant", content: [{ type: "text", text: "first answer" }], timestamp: 1100, stopReason: "stop" },
      { role: "user", content: [{ type: "text", text: "second question" }], timestamp: 2000 },
      { role: "assistant", content: [{ type: "text", text: "second branch answer" }], timestamp: 2100, stopReason: "stop" }
    ]);

    const entries = [
      { type: "message", id: "e-u1", parentId: null, message: { role: "user", content: "first question" } },
      { type: "message", id: "e-a1", parentId: "e-u1", message: { role: "assistant", content: "first answer" } },
      // Old dead branch child of e-a1
      { type: "message", id: "e-u2-old", parentId: "e-a1", message: { role: "user", content: "old branch" } },
      // Active branch child of e-a1
      { type: "message", id: "e-u2", parentId: "e-a1", message: { role: "user", content: "second question" } },
      { type: "message", id: "e-a2", parentId: "e-u2", message: { role: "assistant", content: "second branch answer" } }
    ];

    const changed = aggregator.syncBranchEntries(entries, "e-a2");
    expect(changed).toBe(true);
    const turns = aggregator.getTurns();
    expect(turns).toHaveLength(2);
    expect(turns[0]!.userEntryId).toBe("e-u1");
    expect(turns[0]!.assistantLeafEntryId).toBe("e-a1");
    expect(turns[1]!.userEntryId).toBe("e-u2");
    expect(turns[1]!.assistantLeafEntryId).toBe("e-a2");

    // Re-syncing identical branch returns false (no redundant WS broadcast)
    expect(aggregator.syncBranchEntries(entries, "e-a2")).toBe(false);
  });

  it("bridges internal tree navigation commands and emits structured status receipts", async () => {
    expect(parseTreeNavPayload('{"reqId":"r1","targetId":"e-2","summarize":true,"label":"chk"}')).toEqual({
      reqId: "r1",
      targetId: "e-2",
      summarize: true,
      label: "chk"
    });
    expect(parseTreeNavPayload("not-json")).toBeNull();

    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    const statuses: Array<{ key: string; value?: string }> = [];
    const navigateTree = vi.fn(async () => ({ cancelled: false }));

    sessionTreeExtension({
      registerCommand(name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) {
        commands.set(name, def);
      }
    });

    const cmd = commands.get(TREE_NAV_COMMAND);
    expect(cmd).toBeDefined();

    await cmd!.handler('{"reqId":"req-99","targetId":"node-a","summarize":true}', {
      navigateTree,
      sessionManager: { getLeafId: () => "node-a" },
      ui: {
        setStatus(key: string, value?: string) {
          statuses.push({ key, value });
        }
      }
    });

    expect(navigateTree).toHaveBeenCalledWith("node-a", { summarize: true });
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.key).toBe(TREE_NAV_STATUS_KEY);
    expect(JSON.parse(statuses[0]!.value!)).toEqual({
      reqId: "req-99",
      targetId: "node-a",
      leafId: "node-a",
      cancelled: false
    });
  });
});
