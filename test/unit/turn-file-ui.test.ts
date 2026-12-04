import { describe, expect, it, vi } from "vitest";
import type { Turn } from "../../src/shared/types.js";

vi.mock("@shared/workspace-path", async () => await import("../../src/shared/workspace-path.js"));

import { normalizeLegacyTurnChanges } from "../../web/src/lib/turn-file-ui.js";

describe("turn-file-ui multi-folder external detection", () => {
  const cwd = "/work/proj-a";
  const folders = [
    { folderId: "f1", path: "/work/proj-a" },
    { folderId: "f2", path: "/work/proj-b" }
  ];

  const makeTurn = (filePaths: string[]): Turn => ({
    id: "t1",
    index: 0,
    startedAt: 1000,
    completedAt: 2000,
    status: "completed",
    userMessage: { text: "edit files", timestamp: 1000 },
    thinkingBlocks: [],
    toolCalls: filePaths.map((p, idx) => ({
      toolCallId: `c-${idx}`,
      toolName: "edit",
      status: "completed",
      isError: false,
      filePath: p,
      fileChange: { lines: { added: 2, removed: 1 } }
    })),
    assistantText: "done",
    assistantSegments: []
  });

  it("treats secondary authorized project folders as in-project rather than external", () => {
    const turn = makeTurn(["/work/proj-a/src/index.ts", "/work/proj-b/README.md"]);
    const items = normalizeLegacyTurnChanges(turn, cwd, folders);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      path: "src/index.ts",
      folderId: "f1",
      relPath: "src/index.ts"
    });
    expect(items[0]?.external).toBeUndefined();

    expect(items[1]).toMatchObject({
      path: "/work/proj-b/README.md",
      folderId: "f2",
      relPath: "README.md"
    });
    expect(items[1]?.external).toBeUndefined();
  });

  it("marks paths outside every authorized project folder as external", () => {
    const turn = makeTurn(["/Users/demo/.agents/AGENTS.md", "~/.npmrc"]);
    const items = normalizeLegacyTurnChanges(turn, cwd, folders);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      path: "/Users/demo/.agents/AGENTS.md",
      external: true
    });
    expect(items[1]).toMatchObject({
      path: "~/.npmrc",
      external: true
    });
  });
});
