/**
 * Visual helpers for the sidebar project & session hierarchy:
 * - Deterministic architectural mineral tone (0..5) + crisp 1-char monogram for projects
 * - Leading slash-command / skill prefix extraction for clean session titles
 */

const TONE_COUNT = 6;

export function projectAccentTone(projectId: string, name: string): number {
  const seed = name.trim().toLowerCase() || projectId;
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) + hash + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % TONE_COUNT;
}

export function projectMonogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "P";
  const match = trimmed.match(/[\p{L}\p{N}]/u);
  const ch = match ? match[0] : Array.from(trimmed)[0] ?? "P";
  return ch.toLocaleUpperCase();
}

export interface ParsedSessionTitle {
  badges: string[];
  text: string;
}

const LEADING_CMD_RE = /^\/(skill:[a-zA-Z0-9._-]+|goal|plan|review|grill-me|export|team|agent|generate-image)(?:\s+|$)/;

/**
 * Extracts leading slash-command / skill prefixes and surfaces 1 concise primary micro-pill
 * (never squishing short tokens like `goal`) while leaving maximum room for the readable task title.
 */
export function parseSessionDisplayTitle(raw: string): ParsedSessionTitle {
  const original = raw.trim();
  if (!original.startsWith("/")) {
    return { badges: [], text: raw };
  }
  const found: string[] = [];
  let rest = original;
  while (found.length < 3) {
    const m = LEADING_CMD_RE.exec(rest);
    if (!m) break;
    const token = m[1]!;
    if (token.startsWith("skill:")) {
      found.push(token.slice("skill:".length));
    } else if (token === "generate-image") {
      found.push("image");
    } else {
      found.push(token);
    }
    rest = rest.slice(m[0].length).trimStart();
  }
  if (found.length === 0 || !rest) {
    return { badges: [], text: raw };
  }
  // Keep 1 crisp primary pill so short badges (`goal`, `plan`) never get clipped next to long skill names.
  return {
    badges: [found[0]!],
    text: rest
  };
}
