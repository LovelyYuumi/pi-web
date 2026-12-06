export interface ParsedDiffLine {
  cls: "diff-hunk" | "diff-meta" | "diff-add" | "diff-del" | "diff-ctx";
  oldNo: string;
  newNo: string;
  text: string;
}

export type DiffSplitRow =
  | { kind: "banner"; row: ParsedDiffLine }
  | { kind: "context"; row: ParsedDiffLine }
  | { kind: "pair"; left: ParsedDiffLine | null; right: ParsedDiffLine | null };

/**
 * Parses unified diff text (plus Pi display-style edit lines) into structured row metadata.
 */
export function parseDiffLines(diffText: string): ParsedDiffLine[] {
  const rawLines = diffText.split("\n");
  const out: ParsedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let oldRem = 0;
  let newRem = 0;
  let inHunk = false;

  for (const line of rawLines) {
    const hunkMatch = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(line);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      oldRem = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      newLine = Number(hunkMatch[3]);
      newRem = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      inHunk = true;
      out.push({ cls: "diff-hunk", oldNo: "··", newNo: "··", text: line });
      if (oldRem === 0 && newRem === 0) inHunk = false;
      continue;
    }

    if (inHunk && (oldRem > 0 || newRem > 0)) {
      if (line === "\\ No newline at end of file") {
        out.push({ cls: "diff-meta", oldNo: "", newNo: "", text: line });
        continue;
      }
      if (line.startsWith("+")) {
        out.push({ cls: "diff-add", oldNo: "", newNo: String(newLine++), text: line });
        if (newRem > 0) newRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (line.startsWith("-")) {
        out.push({ cls: "diff-del", oldNo: String(oldLine++), newNo: "", text: line });
        if (oldRem > 0) oldRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      out.push({ cls: "diff-ctx", oldNo: String(oldLine++), newNo: String(newLine++), text: line });
      if (oldRem > 0) oldRem--;
      if (newRem > 0) newRem--;
      if (oldRem === 0 && newRem === 0) inHunk = false;
      continue;
    }

    inHunk = false;
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("new file ") ||
      line.startsWith("deleted file ")
    ) {
      out.push({ cls: "diff-meta", oldNo: "", newNo: "", text: line });
      continue;
    }

    const piLine = /^([+-])\s*(\d+)\s(.*)$/.exec(line);
    if (piLine) {
      out.push({
        cls: piLine[1] === "+" ? "diff-add" : "diff-del",
        oldNo: piLine[1] === "-" ? piLine[2]! : "",
        newNo: piLine[1] === "+" ? piLine[2]! : "",
        text: line
      });
      continue;
    }
    out.push({ cls: line === "..." ? "diff-hunk" : "diff-ctx", oldNo: "", newNo: "", text: line });
  }
  return out;
}

/**
 * Splits diff prefix (`+` / `-` / ` `) from actual source code text for syntax & intraline rendering.
 */
export function splitDiffPrefix(row: ParsedDiffLine): { prefix: string; code: string } {
  if (row.cls === "diff-add" || row.cls === "diff-del") {
    const piLine = /^([+-]\s*\d+\s)(.*)$/.exec(row.text);
    if (piLine) return { prefix: piLine[1]!, code: piLine[2]! };
    if (row.text.startsWith("+") || row.text.startsWith("-")) {
      return { prefix: row.text[0]!, code: row.text.slice(1) };
    }
  }
  if (row.cls === "diff-ctx" && row.text.startsWith(" ")) {
    return { prefix: " ", code: row.text.slice(1) };
  }
  return { prefix: "", code: row.text };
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
