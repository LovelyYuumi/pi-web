import { describe, expect, it } from "vitest";
import { computeUnifiedDiff, isBinaryBuffer, MAX_DIFF_BYTES, MAX_DIFF_LINES } from "../../src/server/turn-diff.js";

describe("turn-diff pure TS Unified Diff engine", () => {
  it("computes standard /dev/null header for newly created files", () => {
    const res = computeUnifiedDiff({
      displayPath: "notes/daily.md",
      beforeText: null,
      afterText: "# Hello\nWorld\n"
    });
    expect(res.tooLarge).toBe(false);
    expect(res.added).toBe(2);
    expect(res.removed).toBe(0);
    expect(res.diff).toBe([
      "--- /dev/null",
      "+++ b/notes/daily.md",
      "@@ -0,0 +1,2 @@",
      "+# Hello",
      "+World"
    ].join("\n"));
  });

  it("computes standard +++ /dev/null header for deleted files", () => {
    const res = computeUnifiedDiff({
      displayPath: "old.txt",
      beforeText: "line1\nline2\n",
      afterText: null
    });
    expect(res.added).toBe(0);
    expect(res.removed).toBe(2);
    expect(res.diff).toBe([
      "--- a/old.txt",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-line1",
      "-line2"
    ].join("\n"));
  });

  it("produces separate contextual hunks for distant edits and accurate counts", () => {
    const baseLines = Array.from({ length: 20 }, (_, i) => `line-${i + 1}`);
    const afterLines = [...baseLines];
    afterLines[1] = "line-2-edited";
    afterLines[17] = "line-18-edited";
    afterLines.splice(18, 0, "inserted-after-18");

    const res = computeUnifiedDiff({
      displayPath: "app.ts",
      beforeText: `${baseLines.join("\n")}\n`,
      afterText: `${afterLines.join("\n")}\n`
    });
    expect(res.tooLarge).toBe(false);
    expect(res.added).toBe(3);
    expect(res.removed).toBe(2);
    expect(res.diff).toContain("--- a/app.ts");
    expect(res.diff).toContain("+++ b/app.ts");
    expect(res.diff).toContain("-line-2");
    expect(res.diff).toContain("+line-2-edited");
    expect(res.diff).toContain("+inserted-after-18");
    const hunkHeaders = res.diff.split("\n").filter((l) => l.startsWith("@@"));
    expect(hunkHeaders.length).toBe(2);
  });

  it("normalizes CRLF and returns empty diff when identical", () => {
    const res = computeUnifiedDiff({
      displayPath: "crlf.txt",
      beforeText: "a\r\nb\r\n",
      afterText: "a\nb\n"
    });
    expect(res.diff).toBe("");
    expect(res.added).toBe(0);
    expect(res.removed).toBe(0);
  });

  it("guards against oversized inputs exceeding MAX_DIFF_BYTES or MAX_DIFF_LINES", () => {
    const bigBytes = "a".repeat(MAX_DIFF_BYTES + 100);
    const overBytesRes = computeUnifiedDiff({
      displayPath: "big.txt",
      beforeText: "a\n",
      afterText: bigBytes
    });
    expect(overBytesRes.tooLarge).toBe(true);
    expect(overBytesRes.statsUnavailable).toBe(true);
    expect(overBytesRes.diff).toBe("");

    const manyLines = Array.from({ length: MAX_DIFF_LINES + 5 }, (_, i) => `${i}`).join("\n");
    const overLinesRes = computeUnifiedDiff({
      displayPath: "many.txt",
      beforeText: "0\n",
      afterText: manyLines
    });
    expect(overLinesRes.tooLarge).toBe(true);
    expect(overLinesRes.diff).toBe("");
  });

  it("detects binary NUL bytes safely", () => {
    expect(isBinaryBuffer(Buffer.from("plain utf-8\n"))).toBe(false);
    expect(isBinaryBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toBe(true);
  });

  it("emits non-empty unified diffs and no-newline markers when trailing newline changes", () => {
    const addedNl = computeUnifiedDiff({
      displayPath: "eol.txt",
      beforeText: "line",
      afterText: "line\n"
    });
    expect(addedNl.added).toBe(1);
    expect(addedNl.removed).toBe(1);
    expect(addedNl.diff).toContain("-line\n\\ No newline at end of file\n+line");

    const removedNl = computeUnifiedDiff({
      displayPath: "eol.txt",
      beforeText: "line\n",
      afterText: "line"
    });
    expect(removedNl.added).toBe(1);
    expect(removedNl.removed).toBe(1);
    expect(removedNl.diff).toContain("-line\n+line\n\\ No newline at end of file");
  });
});
