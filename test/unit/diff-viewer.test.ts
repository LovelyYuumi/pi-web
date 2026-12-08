import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDiffComments } from "../../web/src/components/DiffComments.js";
import { DiffViewer } from "../../web/src/components/diff/DiffViewer.js";
import { getFolderGitDiff } from "../../src/server/workspace-inspector.js";
import { computeIntralineDiff } from "../../web/src/components/diff/diff-intraline.js";
import { buildSplitRows, parseDiffLines, splitDiffPrefix } from "../../web/src/components/diff/diff-parse.js";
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

it("explains an unavailable historical diff without describing it as unchanged", () => {
  const { document, window } = parseHTML("<html><body><div id='app'></div></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  const root = document.getElementById("app")!;
  const diff = { diff: "", isBinary: false };
  const note = "Could not verify the historical file path.";
  const emptyMessage = "The file has no text changes.";

  function Preview({ note }: { note?: string }) {
    const review = useDiffComments("session");
    return h(DiffViewer, {
      diff, path: "daily.md", source: "turn", review, verify: async () => new Map(), note, emptyMessage
    });
  }

  try {
    act(() => render(h(Preview, { note }), root));
    expect(root.querySelector('[role="status"]')?.textContent).toBe(note);
    expect(root.textContent).not.toContain(emptyMessage);

    act(() => render(h(Preview, {}), root));
    expect(root.textContent).not.toContain(note);
    expect(root.textContent).toContain(emptyMessage);
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});
