export interface InlineDiffSegment {
  text: string;
  changed: boolean;
}

const MAX_INTRALINE_CHARS = 512;
const MAX_INTRALINE_TOKENS = 160;

function tokenizeLine(line: string): string[] {
  return line.match(/[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g) ?? [];
}

function coalesceSegments(raw: InlineDiffSegment[]): InlineDiffSegment[] {
  const out: InlineDiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      out.push({ text: seg.text, changed: seg.changed });
    }
  }
  return out;
}

/**
 * Computes bounded token-level intra-line diff segments for paired `-` and `+` lines.
 * Returns null if lines are identical, too long, or exceed the token budget.
 */
export function computeIntralineDiff(
  oldLine: string,
  newLine: string
): { oldSegments: InlineDiffSegment[]; newSegments: InlineDiffSegment[] } | null {
  if (oldLine === newLine) return null;
  if (!oldLine && !newLine) return null;
  if (oldLine.length > MAX_INTRALINE_CHARS || newLine.length > MAX_INTRALINE_CHARS) {
    return null;
  }

  const a = tokenizeLine(oldLine);
  const b = tokenizeLine(newLine);
  if (a.length === 0 || b.length === 0) return null;
  if (a.length > MAX_INTRALINE_TOKENS || b.length > MAX_INTRALINE_TOKENS) {
    return null;
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i]![j] = 1 + dp[i + 1]![j + 1]!;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const oldRaw: InlineDiffSegment[] = [];
  const newRaw: InlineDiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      oldRaw.push({ text: a[i]!, changed: false });
      newRaw.push({ text: b[j]!, changed: false });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      oldRaw.push({ text: a[i]!, changed: true });
      i++;
    } else {
      newRaw.push({ text: b[j]!, changed: true });
      j++;
    }
  }
  while (i < m) {
    oldRaw.push({ text: a[i]!, changed: true });
    i++;
  }
  while (j < n) {
    newRaw.push({ text: b[j]!, changed: true });
    j++;
  }

  const oldSegments = coalesceSegments(oldRaw);
  const newSegments = coalesceSegments(newRaw);
  if (!oldSegments.some((s) => !s.changed) && !newSegments.some((s) => !s.changed)) {
    // Entire line replaced cleanly — skip noisy per-token underline highlights.
    return null;
  }
  return { oldSegments, newSegments };
}
