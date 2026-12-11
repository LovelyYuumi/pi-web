import { afterEach, describe, expect, it, vi } from "vitest";
import type { Turn, TurnRevertResponse } from "../../src/shared/types.js";

vi.mock("@shared/workspace-path", async () => await import("../../src/shared/workspace-path.js"));
vi.mock("@shared/generated-images", async () => await import("../../src/shared/generated-images.js"));

import {
  executeTurnFileRevert,
  fileTypeTag,
  getTurnDisplayFileChangesWithImages,
  isGeneratedImageChange,
  normalizeLegacyTurnChanges,
  turnFileRevertLabel
} from "../../web/src/lib/turn-file-ui.js";

describe("turn-file revert evidence", () => {
  const runRevert = (body: unknown, status = 200) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
    const onNotify = vi.fn();
    const onReverted = vi.fn();
    return {
      onNotify,
      onReverted,
      result: executeTurnFileRevert({ sessionKey: "p:s", turnId: "turn-1", onNotify, onReverted })
    };
  };
  const empty: TurnRevertResponse = { turnId: "turn-1", revertedPaths: [], outcomes: [], conflicts: [], fileChanges: [] };
  const conflict = { path: "newer.txt", status: "conflict", message: "磁盘内容已变化" } as const;

  afterEach(() => vi.unstubAllGlobals());

  it("distinguishes Shell and generic review-only changes without inferring a writer or snapshot loss", () => {
    expect(turnFileRevertLabel({ source: "edit", revertible: false })?.label).toBe("仅可审阅");
    expect(turnFileRevertLabel({ source: "shell", revertible: false })?.label).toBe("Shell 变更 · 仅可审阅");
    expect(turnFileRevertLabel({ source: "edit", revertible: false, external: true })?.detail).toContain("项目外");
    expect(turnFileRevertLabel({ source: "edit", revertible: true })?.detail).toContain("仍需核对");
    expect(turnFileRevertLabel({ source: "shell", revertible: false, reverted: true })).toBeNull();
  });

  it("reports actual restored, skipped, conflicting and failed paths together on partial success", async () => {
    const body: TurnRevertResponse = {
      ...empty,
      revertedPaths: ["restored.txt"],
      conflicts: [conflict],
      outcomes: [
        { path: "restored.txt", status: "reverted" },
        { path: "readonly.txt", status: "skipped", message: "仅可审阅" },
        conflict,
        { path: "unwritable.txt", status: "error", message: "写入失败" }
      ]
    };
    const { result, onNotify, onReverted } = runRevert(body);
    expect(await result).toEqual(body);
    expect(onReverted).toHaveBeenCalledExactlyOnceWith(body);
    expect(onNotify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/已撤销 1 个文件：restored\.txt.*已跳过 1 个文件：readonly\.txt.*冲突保护.*newer\.txt.*未能撤销 1 个文件：unwritable\.txt.*写入失败/), "error");
  });

  it("uses the structured 409 conflict result, but does not classify a busy 409 as a conflict", async () => {
    const body = { ...empty, conflicts: [conflict], outcomes: [conflict], error: conflict.message };
    const blocked = runRevert(body, 409);
    expect(await blocked.result).toEqual(body);
    expect(blocked.onReverted).not.toHaveBeenCalled();
    expect(blocked.onNotify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("冲突保护拦截 1 个文件：newer.txt"), "warning");

    const busy = runRevert({ error: "会话仍在执行" }, 409);
    expect(await busy.result).toBeNull();
    expect(busy.onNotify).toHaveBeenCalledExactlyOnceWith("会话仍在执行", "warning");
  });

  it("does not claim any files were restored when only skips are returned", async () => {
    const body = { ...empty, outcomes: [{ path: "already.txt", status: "skipped", message: "该文件已撤销。" }] };
    const { result, onNotify, onReverted } = runRevert(body);
    await result;
    expect(onReverted).not.toHaveBeenCalled();
    expect(onNotify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("已跳过 1 个文件：already.txt"), "warning");
  });
});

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

  it("includes generated images as non-revertible created file entries without duplicating tracked files", () => {
    const img1 = ".pi-studio-images/622f8d55-693a-4cc9-a9ba-35907c8244ce.png";
    const img2 = ".pi-studio-images/306ff491-4ca4-4c44-bd7c-e9eeba29834b.jpg";
    const turn: Turn = {
      ...makeTurn(["/work/proj-a/src/index.ts"]),
      fileChanges: [
        {
          path: "src/index.ts",
          folderId: "f1",
          relPath: "src/index.ts",
          kind: "edited",
          source: "edit",
          added: 2,
          removed: 1,
          statsUnavailable: false,
          revertible: true,
          reverted: false
        },
        {
          path: img1,
          folderId: "f1",
          relPath: img1,
          kind: "created",
          source: "git",
          added: 0,
          removed: 0,
          statsUnavailable: true,
          isBinary: true,
          revertible: false,
          reverted: false
        }
      ],
      generatedImages: [img1, img2]
    };

    const items = getTurnDisplayFileChangesWithImages(turn, cwd, folders);
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.path)).toEqual(["src/index.ts", img1, img2]);
    expect(items[2]).toMatchObject({
      path: img2,
      folderId: "f1",
      relPath: img2,
      kind: "created",
      isBinary: true,
      statsUnavailable: true,
      revertible: false
    });
    expect(isGeneratedImageChange(items[0]!)).toBe(false);
    expect(isGeneratedImageChange(items[1]!)).toBe(true);
    expect(isGeneratedImageChange(items[2]!)).toBe(true);
    expect(fileTypeTag(img1)).toEqual({ label: "PNG", tone: "tone-md" });
    expect(fileTypeTag(img2)).toEqual({ label: "JPG", tone: "tone-md" });
  });
});
