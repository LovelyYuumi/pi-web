export interface DiffLineRange {
  start: number;
  count: number;
}

interface DiffHunk {
  index: number;
  old: DiffLineRange;
  new: DiffLineRange;
}

export interface ParsedDiffLine {
  cls: "diff-hunk" | "diff-meta" | "diff-add" | "diff-del" | "diff-ctx";
  oldNo: string;
  newNo: string;
  text: string;
  prefixLength?: number;
  hunk?: DiffHunk;
  noNewline?: boolean;
}

export type DiffSplitRow =
  | { kind: "banner"; row: ParsedDiffLine }
  | { kind: "context"; row: ParsedDiffLine }
  | { kind: "pair"; left: ParsedDiffLine | null; right: ParsedDiffLine | null };

export interface DiffChangeBlock {
  hunk?: DiffHunk;
  lines: ParsedDiffLine[];
}

const PATCH_META = /^(?:--- |\+\+\+ |diff |index |(?:new|deleted) file mode |(?:old|new) mode |(?:dis)?similarity index |(?:rename|copy) (?:from|to) |Binary files |GIT binary patch$)/;

/** Parses unified diff text (plus Pi display-style edit lines) without changing any row's source text. */
export function parseDiffLines(diffText: string): ParsedDiffLine[] {
  const rawLines = diffText.split("\n");
  // The final delimiter isn't a source row; a bare blank inside a hunk may be context.
  if (rawLines.at(-1) === "") rawLines.pop();
  const out: ParsedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let oldRem = 0;
  let newRem = 0;
  let hunkIndex = 0;

  for (const line of rawLines) {
    const hunkMatch = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(line);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      oldRem = Number(hunkMatch[2] ?? 1);
      newLine = Number(hunkMatch[3]);
      newRem = Number(hunkMatch[4] ?? 1);
      out.push({
        cls: "diff-hunk", oldNo: "", newNo: "", text: line,
        hunk: { index: hunkIndex++, old: { start: oldLine, count: oldRem }, new: { start: newLine, count: newRem } }
      });
      continue;
    }

    if (/^\\ No newline at end of file\r?$/.test(line)) {
      out.push({ cls: "diff-meta", oldNo: "", newNo: "", text: line, noNewline: true });
      continue;
    }

    if (newRem > 0 && line.startsWith("+")) {
      out.push({ cls: "diff-add", oldNo: "", newNo: String(newLine++), text: line, prefixLength: 1 });
      newRem--;
      continue;
    }
    if (oldRem > 0 && line.startsWith("-")) {
      out.push({ cls: "diff-del", oldNo: String(oldLine++), newNo: "", text: line, prefixLength: 1 });
      oldRem--;
      continue;
    }
    if (oldRem > 0 && newRem > 0 && (line === "" || line.startsWith(" "))) {
      out.push({ cls: "diff-ctx", oldNo: String(oldLine++), newNo: String(newLine++), text: line, prefixLength: line ? 1 : 0 });
      oldRem--;
      newRem--;
      continue;
    }

    oldRem = newRem = 0;
    if (PATCH_META.test(line)) {
      out.push({ cls: "diff-meta", oldNo: "", newNo: "", text: line });
      continue;
    }

    const piLine = /^(([+-])\s*(\d+)\s)/.exec(line);
    if (piLine) {
      out.push({
        cls: piLine[2] === "+" ? "diff-add" : "diff-del",
        oldNo: piLine[2] === "-" ? piLine[3]! : "",
        newNo: piLine[2] === "+" ? piLine[3]! : "",
        text: line,
        prefixLength: piLine[1]!.length
      });
      continue;
    }
    out.push({
      cls: line === "..." ? "diff-hunk" : "diff-ctx", oldNo: "", newNo: "", text: line,
      ...(line.startsWith(" ") ? { prefixLength: 1 } : {})
    });
  }
  return out;
}

/** Keeps patch metadata in the parsed input, not in the normal code rows. */
export function buildDiffChangeBlocks(lines: readonly ParsedDiffLine[]): DiffChangeBlock[] {
  const blocks: DiffChangeBlock[] = [];
  let block: DiffChangeBlock | undefined;
  for (const row of lines) {
    if (row.cls === "diff-hunk") {
      block = row.hunk ? { hunk: row.hunk, lines: [] } : undefined;
      if (block) blocks.push(block);
    } else if (row.cls !== "diff-meta" || row.noNewline) {
      if (!block) {
        block = { lines: [] };
        blocks.push(block);
      }
      block.lines.push(row);
    }
  }
  return blocks.filter(block => block.lines.some(row => row.cls !== "diff-meta"));
}

/** Splits the prefix recognized by the parser, never a numeric-looking part of the code. */
export function splitDiffPrefix(row: ParsedDiffLine): { prefix: string; code: string } {
  const length = row.prefixLength ?? 0;
  return { prefix: row.text.slice(0, length), code: row.text.slice(length) };
}

/**
 * Pairs adjacent deletion and addition blocks side-by-side for Split Diff mode while keeping
 * hunk headers and context rows aligned.
 */
export function buildSplitRows(lines: readonly ParsedDiffLine[]): DiffSplitRow[] {
  const out: DiffSplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const row = lines[i]!;
    if (row.cls === "diff-hunk" || row.cls === "diff-meta") {
      out.push({ kind: "banner", row });
      i++;
      continue;
    }
    if (row.cls === "diff-ctx") {
      out.push({ kind: "context", row });
      i++;
      continue;
    }

    const dels: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i]!.cls === "diff-del") {
      dels.push(lines[i]!);
      i++;
    }
    const adds: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i]!.cls === "diff-add") {
      adds.push(lines[i]!);
      i++;
    }

    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      out.push({
        kind: "pair",
        left: dels[k] ?? null,
        right: adds[k] ?? null
      });
    }
  }

  return out;
}

/**
 * Detects whether a parsed diff represents a purely added or purely deleted file.
 * Pure additions/deletions have no before/after counterpart to compare side-by-side,
 * so the viewer automatically renders them in clean single-pane mode without overwriting
 * the user's Split Diff preference for modified files.
 */
export function detectSingleSidedDiff(
  layers: ReadonlyArray<{ layer?: string; lines: readonly ParsedDiffLine[]; changes: readonly DiffChangeBlock[] }>
): "added" | "deleted" | null {
  if (layers.length === 0) return null;
  let allAdded = true;
  let allDeleted = true;
  let hasAnyContent = false;

  for (const item of layers) {
    if (item.changes.length === 0) continue;
    hasAnyContent = true;
    const metaAdded =
      item.layer === "git-untracked" ||
      item.lines.some((l) => l.cls === "diff-meta" && (l.text === "--- /dev/null" || l.text.startsWith("new file mode ")));
    const metaDeleted = item.lines.some(
      (l) => l.cls === "diff-meta" && (l.text === "+++ /dev/null" || l.text.startsWith("deleted file mode "))
    );
    let adds = 0;
    let dels = 0;
    let ctx = 0;
    let allOldZeroOrigin = true;
    let allNewZeroOrigin = true;
    for (const ch of item.changes) {
      if (!ch.hunk || ch.hunk.old.start !== 0 || ch.hunk.old.count !== 0) allOldZeroOrigin = false;
      if (!ch.hunk || ch.hunk.new.start !== 0 || ch.hunk.new.count !== 0) allNewZeroOrigin = false;
      for (const row of ch.lines) {
        if (row.cls === "diff-add") adds++;
        else if (row.cls === "diff-del") dels++;
        else if (row.cls === "diff-ctx") ctx++;
      }
    }
    const isAdded = metaAdded || (allOldZeroOrigin && adds > 0 && dels === 0 && ctx === 0);
    const isDeleted = metaDeleted || (allNewZeroOrigin && dels > 0 && adds === 0 && ctx === 0);
    if (!isAdded || isDeleted) allAdded = false;
    if (!isDeleted || isAdded) allDeleted = false;
  }

  if (!hasAnyContent) return null;
  if (allAdded) return "added";
  if (allDeleted) return "deleted";
  return null;
}
