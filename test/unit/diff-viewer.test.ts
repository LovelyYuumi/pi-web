import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDiffComments, type DiffCommentsState } from "../../web/src/components/DiffComments.js";
import { DiffViewer } from "../../web/src/components/diff/DiffViewer.js";
import { getFolderGitDiff } from "../../src/server/workspace-inspector.js";
import { computeContextInvariantDiffFingerprint, computeUnifiedDiff } from "../../src/server/turn-diff.js";
import { computeIntralineDiff } from "../../web/src/components/diff/diff-intraline.js";
import { buildDiffChangeBlocks, buildSplitRows, detectSingleSidedDiff, parseDiffLines, splitDiffPrefix } from "../../web/src/components/diff/diff-parse.js";
import {
  canSyntaxHighlightDiff,
  languageFromFilePath,
  MAX_SYNTAX_DIFF_BYTES,
  MAX_SYNTAX_DIFF_LINES
} from "../../web/src/components/diff/diff-syntax.js";

describe("layered git diff, split diff parser, intraline diff & syntax guard", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("parses unified lines, pairs deletion/addition runs for Split view, and computes bounded intraline spans", () => {
    const patch = [
      "@@ -10,4 +10,4 @@",
      " const stable = true;",
      "-const userName = oldValue;",
      "+const accountName = oldValue;",
      " return accountName;"
    ].join("\n");

    const parsed = parseDiffLines(patch);
    expect(parsed.map((r) => r.cls)).toEqual(["diff-hunk", "diff-ctx", "diff-del", "diff-add", "diff-ctx"]);
    const split = buildSplitRows(parsed);
    expect(split).toHaveLength(4);
    expect(split[2]).toMatchObject({
      kind: "pair",
      left: { oldNo: "11", text: "-const userName = oldValue;" },
      right: { newNo: "11", text: "+const accountName = oldValue;" }
    });

    const pair = split[2]!;
    if (pair.kind === "pair" && pair.left && pair.right) {
      const intra = computeIntralineDiff(splitDiffPrefix(pair.left).code, splitDiffPrefix(pair.right).code);
      expect(intra).not.toBeNull();
      expect(intra!.oldSegments.some((s) => s.changed && s.text.includes("userName"))).toBe(true);
      expect(intra!.newSegments.some((s) => s.changed && s.text.includes("accountName"))).toBe(true);
    }

    expect(languageFromFilePath("src/server/git-ops.ts")).toBe("typescript");
    expect(languageFromFilePath("Dockerfile")).toBe("dockerfile");
    expect(canSyntaxHighlightDiff(100, 4096, false)).toBe(true);
    expect(canSyntaxHighlightDiff(MAX_SYNTAX_DIFF_LINES + 1, 4096, false)).toBe(false);
    expect(canSyntaxHighlightDiff(100, MAX_SYNTAX_DIFF_BYTES + 1, false)).toBe(false);
    expect(canSyntaxHighlightDiff(100, 4096, true)).toBe(false);
  });

  it("keeps numeric code and its indentation intact in both unified patches and Pi display rows", () => {
    const rows = parseDiffLines([
      "@@ -4 +4 @@",
      "- 1 before",
      "+ 2 after",
      "\\ No newline at end of file",
      ""
    ].join("\n"));

    expect(rows.map((r) => r.cls)).toEqual(["diff-hunk", "diff-del", "diff-add", "diff-meta"]);
    expect(rows[1]).toMatchObject({ oldNo: "4", text: "- 1 before" });
    expect(splitDiffPrefix(rows[1]!)).toEqual({ prefix: "-", code: " 1 before" });
    expect(splitDiffPrefix(rows[2]!)).toEqual({ prefix: "+", code: " 2 after" });
    expect(parseDiffLines("@@ -9,2 +9,2 @@\n--- code\n+++ code\n \n").slice(1)).toMatchObject([
      { cls: "diff-del", oldNo: "9", text: "--- code" },
      { cls: "diff-add", newNo: "9", text: "+++ code" },
      { cls: "diff-ctx", oldNo: "10", newNo: "10", text: " " }
    ]);
    expect(parseDiffLines("@@ -10,2 +20,2 @@\n\n-old\n+new\n").slice(1)).toMatchObject([
      { cls: "diff-ctx", oldNo: "10", newNo: "20", text: "" },
      { cls: "diff-del", oldNo: "11", text: "-old" },
      { cls: "diff-add", newNo: "21", text: "+new" }
    ]);
    const piRow = parseDiffLines("+ 14   indented code")[0]!;
    expect(piRow.newNo).toBe("14");
    expect(splitDiffPrefix(piRow)).toEqual({ prefix: "+ 14 ", code: "  indented code" });
  });

  it("separates git-staged and git-unstaged layers with distinct fingerprints on simultaneous edits", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-diff-layers-"));
    dirs.push(repo);

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });

    const target = path.join(repo, "app.ts");
    fs.writeFileSync(target, "line1\nline2\nline3\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    // Staged edit on line 1
    fs.writeFileSync(target, "line1-staged\nline2\nline3\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: repo });

    // Unstaged edit also modifying line 1 further + line 3
    fs.writeFileSync(target, "line1-unstaged\nline2\nline3-unstaged\n", "utf8");

    const res = await getFolderGitDiff("f1", repo, "app.ts");
    expect(res.fingerprint).toBeTruthy();
    expect(res.layers).toHaveLength(2);
    expect(res.layers![0]!.layer).toBe("git-staged");
    expect(res.layers![0]!.diff).toContain("line1-staged");
    expect(res.layers![1]!.layer).toBe("git-unstaged");
    expect(res.layers![1]!.diff).toContain("line3-unstaged");
    expect(res.layers![0]!.fingerprint).not.toBe(res.layers![1]!.fingerprint);
  });
});

it("presents numbered change blocks while preserving raw text, annotation anchors and Git hunk actions", async () => {
  const { document, window } = parseHTML("<html><body><div id='app'></div></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { fn(0); });
  const root = document.getElementById("app")!;
  const unstaged = [
    "diff --git a/daily.txt b/daily.txt",
    "index 0aaa..0bbb 100644",
    "--- a/daily.txt",
    "+++ b/daily.txt",
    "@@ -4 +4 @@ function example()",
    "-  old code",
    "+  new code",
    "@@ -30,0 +31,2 @@",
    "+\tindented",
    "+long".padEnd(280, "x"),
    ""
  ].join("\n");
  const staged = "@@ -2 +2,0 @@\n-deleted";
  const diff = {
    diff: unstaged + staged,
    isBinary: false,
    layers: [
      { layer: "git-unstaged" as const, diff: unstaged, diffVersion: "unstaged-v", hunkIds: ["unstaged-0", "unstaged-1"], fingerprint: "raw-un" },
      { layer: "git-staged" as const, diff: staged, diffVersion: "staged-v", hunkIds: ["staged-0"], fingerprint: "raw-st" }
    ]
  };
  const onHunkAction = vi.fn(async () => {});
  const select = vi.fn(() => "annotation");
  const onLoadContextSlice = vi.fn(async () => ["\tcontext"]);
  const click = (selector: string) => act(() => root.querySelector<HTMLButtonElement>(selector)!.click());
  function Preview() {
    const review: DiffCommentsState = { ...useDiffComments("session"), select };
    return h(DiffViewer, {
      diff, path: "daily.txt", source: "git", oldLine: 4, review, onHunkAction, onLoadContextSlice,
      onAdd: () => {}, verify: async () => new Map()
    });
  }

  try {
    act(() => render(h(Preview, {}), root));
    const changes = Array.from(root.querySelectorAll(".wb-diff-change"));
    expect(changes.map((change) => change.querySelector("h3")?.textContent)).toEqual([
      "第 1 块旧版 4 → 新版 4", "第 2 块旧版 — → 新版 31–32", "第 3 块旧版 2 → 新版 —"
    ]);
    expect(changes[0]?.textContent).not.toContain("@@");
    expect(changes[0]?.textContent).not.toContain("---");
    expect(root.querySelector(".wb-diff-patch-fallback")).toBeNull();
    const dialog = root.querySelector<HTMLDialogElement>(".wb-diff-patch-dialog")!;
    dialog.showModal = vi.fn(() => dialog.setAttribute("open", ""));
    dialog.close = vi.fn(() => dialog.removeAttribute("open"));
    expect(dialog.querySelector("pre")).toBeNull();
    const menu = root.querySelector<HTMLDivElement & { hidePopover(): void }>(".wb-diff-toolbar [role=menu]")!;
    menu.hidePopover = vi.fn();
    const beforeToggle = Object.assign(new window.Event("beforetoggle"), { newState: "open" });
    act(() => menu.dispatchEvent(beforeToggle));
    expect(menu.querySelector("[role=menuitem]")?.textContent).toBe("查看原始补丁");
    click(".wb-diff-toolbar [role=menuitem]");
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(Array.from(dialog.querySelectorAll("pre"), pre => pre.textContent)).toEqual([unstaged, staged]);
    act(() => dialog.dispatchEvent(new window.Event("close")));
    expect(dialog.querySelector("pre")).toBeNull();
    click(".wb-diff-toolbar [role=combobox]");
    expect(document.querySelectorAll("[role=listbox] [role=option]")).toHaveLength(4);
    click(".wb-diff-toolbar [role=combobox]");

    // Default mode is Split (side-by-side).
    expect(root.querySelectorAll(".wb-diff-split-viewer")).toHaveLength(3);
    expect(root.querySelectorAll(".wb-diff-split-row.is-reference-line .wb-diff-split-cell")).toHaveLength(2);
    expect(root.querySelector(".wb-diff-split-cell.diff-del .wb-diff-split-code")?.textContent).toBe("  old code");
    expect(root.querySelector(".wb-diff-split-cell.diff-add .wb-diff-split-code")?.textContent).toBe("  new code");
    act(() => root.querySelectorAll<HTMLButtonElement>(".wb-hunk-action-btn")[2]!.click());
    expect(onHunkAction).toHaveBeenLastCalledWith("git-staged", "staged-v", "staged-0");

    // Switch to Unified mode and verify wrap toggle, inline comment selection, hunk action, and context expansion.
    click(".wb-diff-mode-btn[aria-pressed='false']");
    expect(root.querySelectorAll(".wb-diff-viewer.is-wrap")).toHaveLength(3);
    expect(root.querySelector(".is-reference-line .wb-line-code")?.textContent).toBe("  old code");
    expect(changes[1]?.querySelector(".diff-add .wb-line-code")?.textContent).toBe("\tindented");
    click("button.wb-diff-control");
    expect(root.querySelectorAll(".wb-diff-viewer.is-nowrap")).toHaveLength(3);
    click(".is-reference-line .wb-diff-old-no");
    expect(select).toHaveBeenCalledWith({
      path: "daily.txt", source: "git", layer: "git-unstaged", fingerprint: "raw-un", side: "old", line: "4", code: "-  old code"
    });
    click(".wb-diff-layer-block .wb-diff-change:nth-of-type(2) .wb-hunk-action-btn");
    expect(onHunkAction).toHaveBeenLastCalledWith("git-unstaged", "unstaged-v", "unstaged-1");
    await act(async () => root.querySelector<HTMLButtonElement>(".wb-diff-context-expander button")!.click());
    expect(onLoadContextSlice).toHaveBeenCalledWith(5, 24);
    expect(changes[1]?.querySelector(".diff-ctx .wb-line-code")?.textContent).toBe("\tcontext");
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});

it("explains an unavailable historical diff without describing it as unchanged", () => {
  const { document, window } = parseHTML("<html><body><div id='app'></div></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  const root = document.getElementById("app")!;
  const diff = { diff: "", isBinary: false };
  const note = "Could not verify the historical file path.";
  const emptyMessage = "The file has no text changes.";

  function Preview({ note, input = diff }: { note?: string; input?: typeof diff }) {
    const review = useDiffComments("session");
    return h(DiffViewer, {
      diff: input, path: "daily.md", source: "turn", review, verify: async () => new Map(), note, emptyMessage
    });
  }

  try {
    act(() => render(h(Preview, { note }), root));
    expect(root.querySelector('[role="status"]')?.textContent).toBe(note);
    expect(root.textContent).not.toContain(emptyMessage);

    act(() => render(h(Preview, {}), root));
    expect(root.textContent).not.toContain(note);
    expect(root.textContent).toContain(emptyMessage);
    expect(root.querySelector(".wb-diff-patch-dialog")).toBeNull();

    const metadata = "diff --git a/daily.md b/daily.md\nold mode 100644\nnew mode 100755\n@@ -0,0 +0,0 @@\n";
    act(() => render(h(Preview, { input: { diff: metadata, isBinary: false } }), root));
    expect(root.querySelector(".wb-diff-toolbar")).toBeNull();
    expect(root.textContent).not.toContain(emptyMessage);
    const fallback = root.querySelector<HTMLButtonElement>(".wb-diff-patch-fallback button")!;
    const dialog = root.querySelector<HTMLDialogElement>(".wb-diff-patch-dialog")!;
    dialog.showModal = vi.fn();
    act(() => fallback.click());
    expect(dialog.querySelector("pre")?.textContent).toBe(metadata);

    act(() => render(h(Preview, { input: { diff: metadata, isBinary: true } }), root));
    expect(root.querySelector(".wb-diff-patch-dialog, .wb-diff-patch-fallback")).toBeNull();
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});

it("auto-renders added/deleted files in single-pane mode and supports toggling full-file diff context", async () => {
  const addedPatch = "--- /dev/null\n+++ b/new.ts\n@@ -0,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;\n";
  const deletedPatch = "--- a/old.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-export const a = 1;\n-export const b = 2;\n";
  const modifiedPatch = [
    "--- a/mod.ts",
    "+++ b/mod.ts",
    "@@ -1,12 +1,12 @@",
    ...Array.from({ length: 10 }, (_, i) => ` const c${i + 1} = ${i + 1};`),
    "-const tail = 1;",
    "+const tail = 2;",
    " export { tail };"
  ].join("\n");

  const toLayer = (patch: string) => {
    const lines = parseDiffLines(patch);
    return [{ lines, changes: buildDiffChangeBlocks(lines) }];
  };
  expect(detectSingleSidedDiff(toLayer(addedPatch))).toBe("added");
  expect(detectSingleSidedDiff(toLayer(deletedPatch))).toBe("deleted");
  expect(detectSingleSidedDiff(toLayer(modifiedPatch))).toBeNull();

  // Zero-context insertion/deletion inside an existing file MUST NOT be misclassified as added/deleted
  const zeroCtxInsert = "@@ -10,0 +11,2 @@\n+const x = 1;\n+const y = 2;\n";
  const zeroCtxDelete = "@@ -10,2 +9,0 @@\n-const x = 1;\n-const y = 2;\n";
  expect(detectSingleSidedDiff(toLayer(zeroCtxInsert))).toBeNull();
  expect(detectSingleSidedDiff(toLayer(zeroCtxDelete))).toBeNull();

  // Context-invariant fingerprint stays identical across hunk (-U3) and full-file (-U999999) views
  const beforeDoc = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const afterDoc = beforeDoc.replace("line 10", "line 10 updated");
  const hunkDiff = computeUnifiedDiff({ displayPath: "doc.ts", beforeText: beforeDoc, afterText: afterDoc });
  const fullDiff = computeUnifiedDiff({ displayPath: "doc.ts", beforeText: beforeDoc, afterText: afterDoc, contextLines: 999_999 });
  expect(computeContextInvariantDiffFingerprint(hunkDiff.diff)).toBe(
    computeContextInvariantDiffFingerprint(fullDiff.diff)
  );
  const changedAfterDoc = beforeDoc.replace("line 10", "line 10 changed again");
  const changedDiff = computeUnifiedDiff({ displayPath: "doc.ts", beforeText: beforeDoc, afterText: changedAfterDoc });
  expect(computeContextInvariantDiffFingerprint(changedDiff.diff)).not.toBe(
    computeContextInvariantDiffFingerprint(hunkDiff.diff)
  );

  // Added/deleted fast paths honor maxOutputBytes in full-context mode (> 256 KB up to 1 MB)
  const bigAdded = "x".repeat(300) + "\n";
  const bigFileText = bigAdded.repeat(1000); // ~301 KB
  const addedDefault = computeUnifiedDiff({ displayPath: "big.txt", beforeText: null, afterText: bigFileText });
  const addedFull = computeUnifiedDiff({ displayPath: "big.txt", beforeText: null, afterText: bigFileText, contextLines: 999_999 });
  expect(addedDefault.truncated).toBe(true);
  expect(addedFull.truncated).toBe(false);

  const { document, window } = parseHTML("<html><body><div id='app'></div></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  const root = document.getElementById("app")!;
  const onToggleFull = vi.fn();

  function Harness({ patch, fullContext = false }: { patch: string; fullContext?: boolean }) {
    const review = useDiffComments("session");
    return h(DiffViewer, {
      diff: { diff: patch, isBinary: false },
      path: "sample.ts",
      source: "git",
      review,
      verify: async () => new Map(),
      fullContext,
      onToggleFullContext: onToggleFull
    });
  }

  try {
    // Even with default stored Split preference, added file renders single-pane with no split cells or mode switch
    act(() => render(h(Harness, { patch: addedPatch }), root));
    expect(root.querySelector(".wb-diff-split-viewer")).toBeNull();
    expect(root.querySelector(".wb-diff-viewer")).not.toBeNull();
    expect(root.textContent).toContain("新增文件 · 单栏");
    expect(root.querySelector(".wb-diff-old-no")).toBeNull();
    expect(root.querySelectorAll(".wb-diff-new-no").length).toBe(2);
    expect(root.querySelectorAll(".wb-diff-line.is-single-gutter").length).toBe(2);

    // Deleted file also renders single-pane with only old line numbers and single-gutter layout
    act(() => render(h(Harness, { patch: deletedPatch }), root));
    expect(root.querySelector(".wb-diff-split-viewer")).toBeNull();
    expect(root.textContent).toContain("删除文件 · 单栏");
    expect(root.querySelector(".wb-diff-new-no")).toBeNull();
    expect(root.querySelectorAll(".wb-diff-old-no").length).toBe(2);
    expect(root.querySelectorAll(".wb-diff-line.is-single-gutter").length).toBe(2);

    // Modified file renders Split Diff by default and offers the Hunks / Full file toggle
    act(() => render(h(Harness, { patch: modifiedPatch, fullContext: false }), root));
    expect(root.querySelector(".wb-diff-split-viewer")).not.toBeNull();
    const fullBtn = Array.from(root.querySelectorAll<HTMLButtonElement>(".wb-diff-mode-btn")).find(
      (btn) => btn.textContent === "完整文件"
    )!;
    expect(fullBtn).toBeTruthy();
    act(() => fullBtn.click());
    expect(onToggleFull).toHaveBeenCalledWith(true);

    // In fullContext mode, long unchanged context runs are NOT re-collapsed
    act(() => render(h(Harness, { patch: modifiedPatch, fullContext: true }), root));
    expect(root.textContent).toContain("完整文件对比");
    expect(root.querySelector(".wb-diff-context-expander")).toBeNull();
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});
