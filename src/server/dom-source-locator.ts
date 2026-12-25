import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, posix, relative, resolve } from "node:path";
import type {
  DomSourceCandidate,
  LocateDomSourceResponse,
  PickedDomElementPayload
} from "../shared/types.js";
import type { RepoMapIndexManager } from "./repo-map-index.js";
import { isSensitiveAttachmentPath } from "../shared/secret-file-guard.js";
import { isBlockedSecretFile } from "./turn-file-store.js";

const IGNORED_DIRS = new Set([
  ".git",
  ".pi",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  "vendor",
  "__pycache__"
]);

const UI_SOURCE_EXTENSIONS = new Set([
  ".tsx",
  ".jsx",
  ".vue",
  ".svelte",
  ".astro",
  ".html",
  ".htm",
  ".hbs",
  ".ejs",
  ".ts",
  ".js",
  ".mjs",
  ".css",
  ".scss"
]);

const GENERIC_CLASS_TOKENS = new Set([
  "active",
  "open",
  "closed",
  "disabled",
  "selected",
  "hidden",
  "visible",
  "flex",
  "grid",
  "block",
  "inline",
  "relative",
  "absolute",
  "fixed",
  "container",
  "row",
  "col",
  "card",
  "btn",
  "button",
  "icon",
  "text",
  "title",
  "label",
  "input",
  "mono"
]);

const MAX_SCAN_FILES = 1_400;
const MAX_SCAN_FILE_BYTES = 256 * 1024;
const SCAN_TIME_BUDGET_MS = 140;

function isInsideRealRoot(candidateReal: string, rootReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function toPosixRelPath(workspaceReal: string, targetReal: string): string {
  return relative(workspaceReal, targetReal).split("\\").join(posix.sep);
}

function buildSnippet(lines: readonly string[], hitLine: number): string {
  const start = Math.max(0, hitLine - 2);
  const end = Math.min(lines.length, hitLine + 2);
  return lines
    .slice(start, end)
    .map((text, idx) => `${start + idx + 1}: ${text.slice(0, 140)}`)
    .join("\n");
}

function parseSourceHintLocation(rawHint: string): { filePart: string; line: number } | null {
  const trimmed = rawHint.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith("file://") ? trimmed.slice("file://".length) : trimmed;
  const match = /^(.+?)(?::(\d+)(?::\d+)?)?$/.exec(normalized);
  if (!match) return null;
  const filePart = match[1]!.trim();
  if (!filePart) return null;
  const lineNum = match[2] ? Number.parseInt(match[2], 10) : 1;
  return {
    filePart,
    line: Number.isFinite(lineNum) && lineNum >= 1 ? lineNum : 1
  };
}

interface WeightedClue {
  label: string;
  needle: string;
  needleLower: string;
  weight: number;
}

function extractWeightedClues(element: PickedDomElementPayload): WeightedClue[] {
  const clues: WeightedClue[] = [];
  const seen = new Set<string>();
  const pushClue = (label: string, needle: string, weight: number) => {
    const clean = needle.trim();
    if (clean.length < 2) return;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) return;
    seen.add(lower);
    clues.push({ label, needle: clean, needleLower: lower, weight });
  };

  if (element.testId) {
    pushClue(`data-testid="${element.testId}"`, element.testId, 38);
  }
  if (element.id) {
    pushClue(`#${element.id}`, element.id, 30);
  }
  if (element.componentName) {
    pushClue(`component:${element.componentName}`, element.componentName, 26);
  }
  if (element.ariaLabel && element.ariaLabel.trim().length >= 3 && element.ariaLabel.trim().length <= 80) {
    pushClue(`aria-label="${element.ariaLabel.trim()}"`, element.ariaLabel.trim(), 24);
  }

  for (const cls of element.classList ?? []) {
    const clean = cls.trim();
    if (!clean || clean.length < 3 || clean.length > 72) continue;
    const lower = clean.toLowerCase();
    if (GENERIC_CLASS_TOKENS.has(lower)) {
      pushClue(`.${clean}`, clean, 4);
    } else if (clean.includes("-") || clean.includes("_")) {
      pushClue(`.${clean}`, clean, 18);
    } else {
      pushClue(`.${clean}`, clean, 10);
    }
  }

  const text = (element.textPreview || "").trim();
  if (text.length >= 3 && text.length <= 64) {
    pushClue(`text:"${text.slice(0, 32)}"`, text, 16);
  }

  return clues;
}

function collectWorkspaceUiFiles(workspaceReal: string, canonicalRoots: readonly string[]): string[] {
  const results: string[] = [];
  const queue: string[] = [workspaceReal];

  while (queue.length > 0 && results.length < MAX_SCAN_FILES) {
    const dir = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= MAX_SCAN_FILES) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        queue.push(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (!UI_SOURCE_EXTENSIONS.has(ext)) continue;
      const fullPath = join(dir, entry.name);
      if (isBlockedSecretFile(fullPath) || isSensitiveAttachmentPath(fullPath)) continue;
      try {
        const st = lstatSync(fullPath);
        if (st.isSymbolicLink() || st.size > MAX_SCAN_FILE_BYTES) continue;
        const real = realpathSync(fullPath);
        if (!canonicalRoots.some((root) => isInsideRealRoot(real, root))) continue;
        results.push(real);
      } catch {
        continue;
      }
    }
  }

  // Prioritize component/view files (.tsx, .jsx, .vue, .svelte, .html) ahead of stylesheets/plain scripts
  const extPriority = (p: string) => {
    const e = extname(p).toLowerCase();
    if (e === ".tsx" || e === ".jsx" || e === ".vue" || e === ".svelte" || e === ".astro" || e === ".html") {
      return 0;
    }
    if (e === ".ts" || e === ".js" || e === ".mjs") return 1;
    return 2;
  };
  results.sort((a, b) => extPriority(a) - extPriority(b));
  return results;
}

/**
 * Zero-plugin DOM element -> workspace `file:line` source locator.
 * Tier 1 resolves framework source hints (`data-source`, React `_debugSource`, Vue `__file`, Svelte)
 * strictly confined within `authorizedRoots`; Tier 2 performs fast multi-signal token matching
 * across UI templates, JSX/TSX components, and stylesheets (< 140ms).
 */
export async function locateDomElementSource(opts: {
  workspaceRoot: string;
  authorizedRoots?: readonly string[];
  element: PickedDomElementPayload;
  repoMapIndex?: RepoMapIndexManager;
  limit?: number;
}): Promise<LocateDomSourceResponse> {
  const startedAt = performance.now();
  const limit = Math.max(1, Math.min(5, opts.limit ?? 3));

  if (!opts.workspaceRoot || !existsSync(opts.workspaceRoot)) {
    return { candidates: [], scannedFiles: 0, durationMs: 0 };
  }
  const workspaceReal = realpathSync(opts.workspaceRoot);
  const canonicalRoots = (
    opts.authorizedRoots && opts.authorizedRoots.length > 0 ? opts.authorizedRoots : [workspaceReal]
  )
    .filter((r) => existsSync(r))
    .map((r) => realpathSync(r));

  if (!canonicalRoots.some((root) => isInsideRealRoot(workspaceReal, root))) {
    return { candidates: [], scannedFiles: 0, durationMs: 0 };
  }

  const candidatesByFile = new Map<string, DomSourceCandidate>();

  // Tier 1: Exact framework debug source hint (confined to authorizedRoots & secret-file guard)
  if (opts.element.sourceHint) {
    const parsedHint = parseSourceHintLocation(opts.element.sourceHint);
    if (parsedHint) {
      const candidatePath = isAbsolute(parsedHint.filePart)
        ? parsedHint.filePart
        : resolve(workspaceReal, parsedHint.filePart);
      try {
        if (existsSync(candidatePath) && !lstatSync(candidatePath).isSymbolicLink()) {
          const realFile = realpathSync(candidatePath);
          if (
            canonicalRoots.some((root) => isInsideRealRoot(realFile, root)) &&
            isInsideRealRoot(realFile, workspaceReal) &&
            !isBlockedSecretFile(realFile) &&
            !isSensitiveAttachmentPath(realFile) &&
            UI_SOURCE_EXTENSIONS.has(extname(realFile).toLowerCase())
          ) {
            const st = lstatSync(realFile);
            if (st.isFile() && st.size <= MAX_SCAN_FILE_BYTES) {
              const lines = readFileSync(realFile, "utf8").split(/\r?\n/);
              const clampedLine = Math.max(1, Math.min(lines.length || 1, parsedHint.line));
              const relPath = toPosixRelPath(workspaceReal, realFile);
              candidatesByFile.set(relPath, {
                relPath,
                line: clampedLine,
                confidence: "high",
                score: 100,
                matchedSignals: ["framework:sourceHint"],
                snippet: buildSnippet(lines, clampedLine)
              });
            }
          }
        }
      } catch {
        // Fall through to Tier 2 heuristic scan
      }
    }
  }

  // Optional RepoMap symbol boost when componentName is available
  const repoMapBoostPaths = new Map<string, number>();
  if (opts.repoMapIndex && opts.element.componentName) {
    try {
      const res = await opts.repoMapIndex.searchCodebase({
        workspaceRoot: workspaceReal,
        authorizedRoots: canonicalRoots,
        query: opts.element.componentName,
        kind: "symbol",
        limit: 5
      });
      if (res.ok) {
        for (const hit of res.hits) {
          repoMapBoostPaths.set(hit.path, hit.line);
        }
      }
    } catch {
      // Ignore RepoMap fallback errors
    }
  }

  // Tier 2: Fast zero-plugin token scan across UI/component files
  const clues = extractWeightedClues(opts.element);
  const tagLower = (opts.element.tagName || "").trim().toLowerCase();
  const tagPattern = tagLower ? `<${tagLower}` : "";
  const routeSegments = (opts.element.route || "")
    .split(/[/?#]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 3);

  const files = collectWorkspaceUiFiles(workspaceReal, canonicalRoots);
  let scannedFiles = 0;

  for (const fileReal of files) {
    if (performance.now() - startedAt > SCAN_TIME_BUDGET_MS) break;
    const relPath = toPosixRelPath(workspaceReal, fileReal);
    if (candidatesByFile.get(relPath)?.confidence === "high") continue;

    let rawText: string;
    try {
      rawText = readFileSync(fileReal, "utf8");
    } catch {
      continue;
    }
    scannedFiles++;
    const lowerText = rawText.toLowerCase();

    const matchedClues = clues.filter((c) => lowerText.includes(c.needleLower));
    const hasRepoMapHit = repoMapBoostPaths.has(relPath);
    if (matchedClues.length === 0 && !hasRepoMapHit) continue;

    let fileScore = matchedClues.reduce((sum, c) => sum + c.weight, 0);
    const matchedSignals = matchedClues.map((c) => c.label);

    if (hasRepoMapHit) {
      fileScore += 22;
      if (!matchedSignals.includes(`symbol:${opts.element.componentName}`)) {
        matchedSignals.push(`symbol:${opts.element.componentName}`);
      }
    }

    const relLower = relPath.toLowerCase();
    for (const seg of routeSegments) {
      if (relLower.includes(seg)) {
        fileScore += 8;
        break;
      }
    }

    const ext = extname(relPath).toLowerCase();
    const isStylesheet = ext === ".css" || ext === ".scss";
    if (isStylesheet) {
      // Deprioritize pure CSS files slightly relative to TSX/HTML templates when both match the same class
      fileScore = Math.round(fileScore * 0.72);
    }

    const lines = rawText.split(/\r?\n/);
    let bestLine = repoMapBoostPaths.get(relPath) ?? 1;
    let bestLineScore = -1;

    for (let i = 0; i < lines.length; i++) {
      const lineLower = lines[i]!.toLowerCase();
      let lineScore = 0;
      for (const c of matchedClues) {
        if (lineLower.includes(c.needleLower)) {
          lineScore += c.weight;
        }
      }
      if (lineScore > 0 && tagPattern) {
        const windowText = [lines[i - 1], lines[i], lines[i + 1]]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (windowText.includes(tagPattern)) {
          lineScore += 8;
        }
      }
      if (lineScore > bestLineScore) {
        bestLineScore = lineScore;
        bestLine = i + 1;
      }
    }

    if (bestLineScore > 0 && tagPattern) {
      const windowText = [lines[bestLine - 2], lines[bestLine - 1], lines[bestLine]]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (windowText.includes(tagPattern)) {
        fileScore += 8;
      }
    }

    if (fileScore < 10) continue;

    const confidence: DomSourceCandidate["confidence"] =
      fileScore >= 36 ? "high" : fileScore >= 20 ? "medium" : "low";

    candidatesByFile.set(relPath, {
      relPath,
      line: bestLine,
      confidence,
      score: fileScore,
      matchedSignals: matchedSignals.slice(0, 5),
      snippet: buildSnippet(lines, bestLine)
    });
  }

  const candidates = Array.from(candidatesByFile.values())
    .sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
    .slice(0, limit);

  return {
    candidates,
    scannedFiles,
    durationMs: Math.round((performance.now() - startedAt) * 10) / 10
  };
}
