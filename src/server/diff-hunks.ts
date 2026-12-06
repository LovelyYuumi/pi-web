import { createHash } from "node:crypto";

export interface ParsedUnifiedHunk {
  index: number;
  hunkId: string;
  header: string;
  lines: string[];
}

export interface ParsedUnifiedDiff {
  diffVersion: string;
  headerLines: string[];
  hunks: ParsedUnifiedHunk[];
}

const HUNK_HEADER_RE = /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/;

export function computeDiffVersion(rawDiff: string): string {
  return createHash("sha256").update(rawDiff).digest("hex").slice(0, 16);
}

/**
 * Deterministically parses a single-file unified diff into file headers + discrete hunks
 * with server-issued `diffVersion` and per-hunk `hunkId` tokens.
 */
export function parseUnifiedDiffHunks(rawDiff: string): ParsedUnifiedDiff {
  const normalized = rawDiff.replace(/\n+$/, "");
  const diffVersion = computeDiffVersion(normalized);
  if (!normalized.trim()) {
    return { diffVersion, headerLines: [], hunks: [] };
  }

  const lines = normalized.split("\n");
  const headerLines: string[] = [];
  const hunks: ParsedUnifiedHunk[] = [];
  let current: { header: string; lines: string[] } | null = null;

  for (const line of lines) {
    if (HUNK_HEADER_RE.test(line)) {
      if (current) {
        const idx = hunks.length;
        const hunkHash = createHash("sha256").update(current.lines.join("\n")).digest("hex").slice(0, 10);
        hunks.push({
          index: idx,
          hunkId: `h${idx}:${hunkHash}`,
          header: current.header,
          lines: current.lines
        });
      }
      current = { header: line, lines: [line] };
      continue;
    }

    if (!current) {
      headerLines.push(line);
    } else {
      current.lines.push(line);
    }
  }

  if (current) {
    const idx = hunks.length;
    const hunkHash = createHash("sha256").update(current.lines.join("\n")).digest("hex").slice(0, 10);
    hunks.push({
      index: idx,
      hunkId: `h${idx}:${hunkHash}`,
      header: current.header,
      lines: current.lines
    });
  }

  return { diffVersion, headerLines, hunks };
}

export function buildSingleHunkPatch(parsed: ParsedUnifiedDiff, hunkId: string): string | null {
  const target = parsed.hunks.find((h) => h.hunkId === hunkId);
  if (!target) return null;
  if (!parsed.headerLines.some((l) => l.startsWith("--- ")) || !parsed.headerLines.some((l) => l.startsWith("+++ "))) {
    return null;
  }
  return `${[...parsed.headerLines, ...target.lines].join("\n")}\n`;
}
