import crypto from "node:crypto";
import { isBinaryBuffer } from "../../extensions/turn-file-tracker.mjs";

export { isBinaryBuffer };

/**
 * Computes a diff fingerprint invariant between hunk (-U3) and full-file (-U999999) views
 * of the same file change, while changing whenever any added/deleted line or its line number changes.
 */
export function computeContextInvariantDiffFingerprint(diffText: string): string {
  const hash = crypto.createHash("sha256");
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("Binary files ")) {
      hash.update(line).update("\n");
      inHunk = false;
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) {
      hash.update(`+${newLine}:${line.slice(1)}\n`);
      newLine++;
    } else if (line.startsWith("-")) {
      hash.update(`-${oldLine}:${line.slice(1)}\n`);
      oldLine++;
    } else if (line.startsWith(" ")) {
      oldLine++;
      newLine++;
    } else if (line.startsWith("\\")) {
      hash.update(`\\${oldLine}:${newLine}:${line}\n`);
    }
  }
  return hash.digest("hex").slice(0, 16);
}

export const MAX_DIFF_BYTES = 512 * 1024;
export const MAX_DIFF_LINES = 10_000;
export const MAX_OUTPUT_DIFF_BYTES = 256 * 1024;
export const MAX_FULL_OUTPUT_DIFF_BYTES = 1024 * 1024;
export const MAX_MYERS_D = 2500;
export const CONTEXT_LINES = 3;

export interface UnifiedDiffResult {
  diff: string;
  added: number;
  removed: number;
  truncated: boolean;
  tooLarge: boolean;
  statsUnavailable: boolean;
}

type DiffOp =
  | { kind: "equal"; line: string }
  | { kind: "delete"; line: string }
  | { kind: "insert"; line: string };

export function splitLinesNormalized(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts;
}

function buildLinearMyersOps(a: string[], b: string[]): DiffOp[] | null {
  const n = a.length;
  const m = b.length;
  const maxD = Math.min(n + m, MAX_MYERS_D);
  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  // Store only active diagonal values (-d..+d step 2) per step d so trace stays small.
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= maxD; d++) {
    const snap = new Int32Array(d + 1);
    for (let k = -d, idx = 0; k <= d; k += 2, idx++) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) {
        x = v[offset + k + 1]!;
      } else {
        x = v[offset + k - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      snap[idx] = x;
      if (x >= n && y >= m) {
        trace.push(snap);
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
    trace.push(snap);
  }

  if (foundD === -1) return null;

  const opsReversed: DiffOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prevSnap = trace[d - 1]!;
    const prevD = d - 1;
    const k = x - y;
    const prevVal = (diag: number): number => {
      if (diag < -prevD || diag > prevD) return -1;
      return prevSnap[(diag + prevD) >> 1]!;
    };

    const down = k === -d || (k !== d && prevVal(k - 1) < prevVal(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = prevVal(prevK);
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      opsReversed.push({ kind: "equal", line: a[x]! });
    }
    if (x === prevX) {
      y--;
      opsReversed.push({ kind: "insert", line: b[y]! });
    } else {
      x--;
      opsReversed.push({ kind: "delete", line: a[x]! });
    }
  }

  while (x > 0 && y > 0) {
    x--;
    y--;
    opsReversed.push({ kind: "equal", line: a[x]! });
  }
  while (x > 0) {
    x--;
    opsReversed.push({ kind: "delete", line: a[x]! });
  }
  while (y > 0) {
    y--;
    opsReversed.push({ kind: "insert", line: b[y]! });
  }

  opsReversed.reverse();
  return opsReversed;
}

function clipDiffOutput(lines: string[], maxBytes = MAX_OUTPUT_DIFF_BYTES): { diff: string; truncated: boolean } {
  const joined = lines.join("\n");
  const byteLen = Buffer.byteLength(joined, "utf8");
  if (byteLen <= maxBytes) {
    return { diff: joined, truncated: false };
  }
  const clipped = Buffer.from(joined, "utf8").subarray(0, maxBytes).toString("utf8");
  const lastNewline = clipped.lastIndexOf("\n");
  return {
    diff: lastNewline > 0 ? clipped.slice(0, lastNewline) : clipped,
    truncated: true
  };
}

function formatHunkHeader(oldStart: number, oldCount: number, newStart: number, newCount: number): string {
  const oldRange = oldCount === 1 ? `${oldStart}` : `${oldStart},${oldCount}`;
  const newRange = newCount === 1 ? `${newStart}` : `${newStart},${newCount}`;
  return `@@ -${oldRange} +${newRange} @@`;
}

function buildUnifiedHunks(
  displayPath: string,
  ops: DiffOp[],
  options: {
    oldLineCount: number;
    newLineCount: number;
    beforeEndsWithNewline: boolean;
    afterEndsWithNewline: boolean;
  },
  contextLines = CONTEXT_LINES,
  maxOutputBytes = MAX_OUTPUT_DIFF_BYTES
): { diff: string; added: number; removed: number; truncated: boolean } {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.kind === "insert") added++;
    else if (op.kind === "delete") removed++;
  }
  if (added === 0 && removed === 0) {
    return { diff: "", added: 0, removed: 0, truncated: false };
  }

  // Assign 1-based pre/post line numbers to every operation before slicing hunks.
  const indexed: Array<{ op: DiffOp; oldLine: number; newLine: number }> = [];
  let oldCursor = 1;
  let newCursor = 1;
  for (const op of ops) {
    indexed.push({ op, oldLine: oldCursor, newLine: newCursor });
    if (op.kind === "equal") {
      oldCursor++;
      newCursor++;
    } else if (op.kind === "delete") {
      oldCursor++;
    } else {
      newCursor++;
    }
  }

  // Find contiguous ranges of changed ops expanded by `contextLines`, merging overlaps.
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < indexed.length; i++) {
    if (indexed[i]!.op.kind === "equal") continue;
    const start = Math.max(0, i - contextLines);
    const end = Math.min(indexed.length - 1, i + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      ranges.push({ start, end });
    }
  }

  const outLines: string[] = [`--- a/${displayPath}`, `+++ b/${displayPath}`];
  for (const range of ranges) {
    let oldCount = 0;
    let newCount = 0;
    const first = indexed[range.start]!;
    for (let i = range.start; i <= range.end; i++) {
      const k = indexed[i]!.op.kind;
      if (k === "equal") {
        oldCount++;
        newCount++;
      } else if (k === "delete") {
        oldCount++;
      } else {
        newCount++;
      }
    }
    const oldStart = oldCount === 0 ? Math.max(0, first.oldLine - 1) : first.oldLine;
    const newStart = newCount === 0 ? Math.max(0, first.newLine - 1) : first.newLine;
    outLines.push(formatHunkHeader(oldStart, oldCount, newStart, newCount));
    for (let i = range.start; i <= range.end; i++) {
      const item = indexed[i]!;
      const { kind, line } = item.op;
      outLines.push(kind === "equal" ? ` ${line}` : kind === "delete" ? `-${line}` : `+${line}`);
      if (kind === "delete" && !options.beforeEndsWithNewline && item.oldLine === options.oldLineCount) {
        outLines.push("\\ No newline at end of file");
      } else if (kind === "insert" && !options.afterEndsWithNewline && item.newLine === options.newLineCount) {
        outLines.push("\\ No newline at end of file");
      } else if (
        kind === "equal" &&
        !options.beforeEndsWithNewline &&
        !options.afterEndsWithNewline &&
        item.oldLine === options.oldLineCount &&
        item.newLine === options.newLineCount
      ) {
        outLines.push("\\ No newline at end of file");
      }
    }
  }

  const clipped = clipDiffOutput(outLines, maxOutputBytes);
  return {
    diff: clipped.diff,
    added,
    removed,
    truncated: clipped.truncated
  };
}

/**
 * Computes a standard Unified Diff between two text states without invoking `git`.
 * Applies strict size, line, and Myers edit-distance guardrails.
 */
export function computeUnifiedDiff(params: {
  displayPath: string;
  beforeText: string | null;
  afterText: string | null;
  contextLines?: number;
  maxOutputBytes?: number;
}): UnifiedDiffResult {
  const { displayPath, beforeText, afterText } = params;
  const effectiveContext =
    typeof params.contextLines === "number" && Number.isFinite(params.contextLines) && params.contextLines >= 0
      ? Math.floor(params.contextLines)
      : CONTEXT_LINES;
  const maxOutputBytes =
    typeof params.maxOutputBytes === "number" && Number.isFinite(params.maxOutputBytes) && params.maxOutputBytes > 0
      ? Math.floor(params.maxOutputBytes)
      : effectiveContext > CONTEXT_LINES
        ? MAX_FULL_OUTPUT_DIFF_BYTES
        : MAX_OUTPUT_DIFF_BYTES;
  if (beforeText === afterText) {
    return { diff: "", added: 0, removed: 0, truncated: false, tooLarge: false, statsUnavailable: false };
  }

  // Fast path: newly created file
  if (beforeText === null && afterText !== null) {
    const afterLines = splitLinesNormalized(afterText);
    const added = afterLines.length;
    if (Buffer.byteLength(afterText, "utf8") > MAX_DIFF_BYTES || added > MAX_DIFF_LINES) {
      return { diff: "", added, removed: 0, truncated: false, tooLarge: true, statsUnavailable: false };
    }
    if (added === 0) {
      return {
        diff: `--- /dev/null\n+++ b/${displayPath}\n@@ -0,0 +0,0 @@`,
        added: 0,
        removed: 0,
        truncated: false,
        tooLarge: false,
        statsUnavailable: false
      };
    }
    const afterEndsWithNewline = afterText.endsWith("\n");
    const lines = [
      "--- /dev/null",
      `+++ b/${displayPath}`,
      `@@ -0,0 +1,${added} @@`,
      ...afterLines.map((line) => `+${line}`),
      ...(!afterEndsWithNewline ? ["\\ No newline at end of file"] : [])
    ];
    const clipped = clipDiffOutput(lines, maxOutputBytes);
    return { diff: clipped.diff, added, removed: 0, truncated: clipped.truncated, tooLarge: false, statsUnavailable: false };
  }

  // Fast path: deleted file
  if (beforeText !== null && afterText === null) {
    const beforeLines = splitLinesNormalized(beforeText);
    const removed = beforeLines.length;
    if (Buffer.byteLength(beforeText, "utf8") > MAX_DIFF_BYTES || removed > MAX_DIFF_LINES) {
      return { diff: "", added: 0, removed, truncated: false, tooLarge: true, statsUnavailable: false };
    }
    if (removed === 0) {
      return {
        diff: `--- a/${displayPath}\n+++ /dev/null\n@@ -0,0 +0,0 @@`,
        added: 0,
        removed: 0,
        truncated: false,
        tooLarge: false,
        statsUnavailable: false
      };
    }
    const beforeEndsWithNewline = beforeText.endsWith("\n");
    const lines = [
      `--- a/${displayPath}`,
      "+++ /dev/null",
      `@@ -1,${removed} +0,0 @@`,
      ...beforeLines.map((line) => `-${line}`),
      ...(!beforeEndsWithNewline ? ["\\ No newline at end of file"] : [])
    ];
    const clipped = clipDiffOutput(lines, maxOutputBytes);
    return { diff: clipped.diff, added: 0, removed, truncated: clipped.truncated, tooLarge: false, statsUnavailable: false };
  }

  const before = beforeText ?? "";
  const after = afterText ?? "";
  if (Buffer.byteLength(before, "utf8") > MAX_DIFF_BYTES || Buffer.byteLength(after, "utf8") > MAX_DIFF_BYTES) {
    return { diff: "", added: 0, removed: 0, truncated: false, tooLarge: true, statsUnavailable: true };
  }

  const beforeEndsWithNewline = before.length > 0 && before.endsWith("\n");
  const afterEndsWithNewline = after.length > 0 && after.endsWith("\n");
  const a = splitLinesNormalized(before);
  const b = splitLinesNormalized(after);
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return { diff: "", added: 0, removed: 0, truncated: false, tooLarge: true, statsUnavailable: true };
  }

  // Trim common prefix and suffix in O(N) before running Myers.
  let prefixLen = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefixLen < minLen && a[prefixLen] === b[prefixLen]) {
    prefixLen++;
  }
  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    a[a.length - 1 - suffixLen] === b[b.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const aMid = a.slice(prefixLen, a.length - suffixLen);
  const bMid = b.slice(prefixLen, b.length - suffixLen);

  let midOps: DiffOp[] | null;
  if (aMid.length === 0) {
    midOps = bMid.map((line) => ({ kind: "insert", line }));
  } else if (bMid.length === 0) {
    midOps = aMid.map((line) => ({ kind: "delete", line }));
  } else {
    midOps = buildLinearMyersOps(aMid, bMid);
  }

  if (!midOps) {
    return { diff: "", added: 0, removed: 0, truncated: false, tooLarge: true, statsUnavailable: true };
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefixLen; i++) ops.push({ kind: "equal", line: a[i]! });
  ops.push(...midOps);
  for (let i = a.length - suffixLen; i < a.length; i++) ops.push({ kind: "equal", line: a[i]! });

  if (a.length > 0 && b.length > 0) {
    let oldPos = 0;
    let newPos = 0;
    const expanded: DiffOp[] = [];
    for (const op of ops) {
      if (op.kind === "equal") {
        oldPos++;
        newPos++;
        const oldAtEndNoNl = oldPos === a.length && !beforeEndsWithNewline;
        const newAtEndNoNl = newPos === b.length && !afterEndsWithNewline;
        const isLastOp = oldPos === a.length && newPos === b.length;
        const eolMismatchAtEnd = isLastOp && beforeEndsWithNewline !== afterEndsWithNewline;
        const oldEofGainedNewline = oldAtEndNoNl && newPos < b.length;
        const newEofLostNewline = newAtEndNoNl && oldPos < a.length;
        if (eolMismatchAtEnd || oldEofGainedNewline || newEofLostNewline) {
          expanded.push({ kind: "delete", line: op.line }, { kind: "insert", line: op.line });
          continue;
        }
      } else if (op.kind === "delete") {
        oldPos++;
      } else {
        newPos++;
      }
      expanded.push(op);
    }
    ops.length = 0;
    ops.push(...expanded);
  }

  const built = buildUnifiedHunks(
    displayPath,
    ops,
    {
      oldLineCount: a.length,
      newLineCount: b.length,
      beforeEndsWithNewline,
      afterEndsWithNewline
    },
    effectiveContext,
    maxOutputBytes
  );
  return {
    diff: built.diff,
    added: built.added,
    removed: built.removed,
    truncated: built.truncated,
    tooLarge: false,
    statsUnavailable: false
  };
}
