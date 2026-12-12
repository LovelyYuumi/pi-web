import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  MemoryNoteInfo,
  MemoryRolloutSummaryInfo,
  MemorySettings
} from "../shared/types.js";

export const MEMORY_SUMMARY_MAX_BYTES = 10_000;
export const MEMORY_ROLLOUT_MAX_BYTES = 9_000;
export const MEMORY_NOTE_MAX_BYTES = 4_000;
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
  useMemories: true,
  generateMemories: true,
  allowToolSessions: false,
  maxSummaries: 40,
  maxUnusedDays: 30
};

export interface MemoryRolloutRecord {
  sessionId: string;
  filePath: string;
  projectName: string;
  cwd: string;
  sourceMtimeMs: number;
  sourceSize: number;
  sourceDigest?: string;
  status: "succeeded" | "empty" | "skipped_tools" | "failed";
  slug: string;
  summaryFile?: string;
  generatedAt: number;
  usageCount: number;
  lastUsedAt?: number;
  retryAfter?: number;
  error?: string;
}

export interface MemoryIndexState {
  version: 1;
  records: Record<string, MemoryRolloutRecord>;
  lastPhase1At?: number;
  lastPhase2At?: number;
  lastConsolidatedFingerprint?: string;
  lastPhase2Error?: string;
}

export function resolveMemoryRoot(stateDir: string): string {
  return join(stateDir, "memories");
}

function ensureSafeDir(dir: string): void {
  if (existsSync(dir)) {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`记忆目录路径不安全：${dir}`);
    }
    return;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function ensureMemoryDirs(root: string): {
  root: string;
  rolloutsDir: string;
  notesDir: string;
} {
  ensureSafeDir(root);
  const rolloutsDir = join(root, "rollout_summaries");
  const notesDir = join(root, "notes");
  ensureSafeDir(rolloutsDir);
  ensureSafeDir(notesDir);
  return { root, rolloutsDir, notesDir };
}

/**
 * Redacts common API keys, Bearer/JWT tokens, PEM private keys, and credential-bearing URLs
 * before persisting any memory summary or note to disk.
 */
export function redactMemorySecrets(text: string): string {
  if (!text) return "";
  let out = text;
  // PEM private key blocks
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED_PRIVATE_KEY]"
  );
  // Bearer / Basic Authorization tokens
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, "$1 [REDACTED]");
  // JWTs (three base64url segments)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]");
  // Well-known provider API keys
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|sk-proj-[A-Za-z0-9_-]{16,})\b/g, "[REDACTED_KEY]");
  out = out.replace(/\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED_TOKEN]");
  out = out.replace(/\b(AIza[0-9A-Za-z_-]{24,}|AKIA[0-9A-Z]{16})\b/g, "[REDACTED_KEY]");
  // URL userinfo credentials (https://user:pass@host)
  out = out.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[REDACTED]@");
  // Secret query parameters (?token=..., &api_key=..., &access_token=...)
  out = out.replace(
    /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|key)=)([^&\s#]+)/gi,
    "$1[REDACTED]"
  );
  return out;
}

/**
 * Truncates a string to at most `maxBytes` UTF-8 bytes without splitting multi-byte code points.
 */
export function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const buf = Buffer.from(text, "utf8");
  let end = Math.max(0, maxBytes);
  // Step back over UTF-8 continuation bytes (10xxxxxx)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end--;
  }
  return buf.subarray(0, end).toString("utf8");
}

export function sanitizeSlug(raw: string, maxLen = 48): string {
  const cleaned = (raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return cleaned || "session";
}

export function formatUtcTimestampPrefix(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}`;
}

export function validateNoteFilename(filename: string): string {
  const trimmed = filename.trim();
  if (!trimmed || trimmed.length > 128 || trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) {
    throw new Error("无效的记忆笔记文件名");
  }
  if (!trimmed.endsWith(".md")) {
    throw new Error("记忆笔记文件名必须以 .md 结尾");
  }
  return trimmed;
}

export function resolveSafeMemoryFile(root: string, relPath: string): string {
  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned || cleaned.includes("..") || cleaned.startsWith(".")) {
    throw new Error("非法的记忆文件路径");
  }
  const absRoot = resolve(root);
  const absTarget = resolve(absRoot, cleaned);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + sep)) {
    throw new Error("记忆文件路径超出允许范围");
  }
  const allowed =
    cleaned === "memory_summary.md" ||
    cleaned.startsWith("rollout_summaries/") ||
    cleaned.startsWith("notes/");
  if (!allowed || !cleaned.endsWith(".md")) {
    throw new Error("仅允许访问记忆摘要与笔记 Markdown 文件");
  }
  if (existsSync(absTarget) && lstatSync(absTarget).isSymbolicLink()) {
    throw new Error("拒绝读取符号链接记忆文件");
  }
  return absTarget;
}

export function readMemorySettings(root: string): MemorySettings {
  const file = join(root, "config.json");
  if (!existsSync(file)) return { ...DEFAULT_MEMORY_SETTINGS };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<MemorySettings>;
    return {
      useMemories: typeof raw.useMemories === "boolean" ? raw.useMemories : DEFAULT_MEMORY_SETTINGS.useMemories,
      generateMemories:
        typeof raw.generateMemories === "boolean" ? raw.generateMemories : DEFAULT_MEMORY_SETTINGS.generateMemories,
      allowToolSessions:
        typeof raw.allowToolSessions === "boolean" ? raw.allowToolSessions : DEFAULT_MEMORY_SETTINGS.allowToolSessions,
      ...(typeof raw.model === "string" && raw.model.trim() ? { model: raw.model.trim() } : {}),
      maxSummaries:
        typeof raw.maxSummaries === "number" && Number.isFinite(raw.maxSummaries)
          ? Math.max(5, Math.min(100, Math.round(raw.maxSummaries)))
          : DEFAULT_MEMORY_SETTINGS.maxSummaries,
      maxUnusedDays:
        typeof raw.maxUnusedDays === "number" && Number.isFinite(raw.maxUnusedDays)
          ? Math.max(1, Math.min(365, Math.round(raw.maxUnusedDays)))
          : DEFAULT_MEMORY_SETTINGS.maxUnusedDays
    };
  } catch {
    return { ...DEFAULT_MEMORY_SETTINGS };
  }
}

export function writeMemorySettings(root: string, patch: Partial<MemorySettings>): MemorySettings {
  ensureMemoryDirs(root);
  const current = readMemorySettings(root);
  const next: MemorySettings = {
    useMemories: patch.useMemories ?? current.useMemories,
    generateMemories: patch.generateMemories ?? current.generateMemories,
    allowToolSessions: patch.allowToolSessions ?? current.allowToolSessions,
    maxSummaries:
      patch.maxSummaries !== undefined
        ? Math.max(5, Math.min(100, Math.round(patch.maxSummaries)))
        : current.maxSummaries,
    maxUnusedDays:
      patch.maxUnusedDays !== undefined
        ? Math.max(1, Math.min(365, Math.round(patch.maxUnusedDays)))
        : current.maxUnusedDays
  };
  const modelVal = patch.model !== undefined ? patch.model.trim() : (current.model ?? "");
  if (modelVal) next.model = modelVal;
  writeAtomicSecure(join(root, "config.json"), JSON.stringify(next, null, 2) + "\n");
  return next;
}

export function readMemoryIndex(root: string): MemoryIndexState {
  const file = join(root, "index.json");
  if (!existsSync(file)) return { version: 1, records: {} };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<MemoryIndexState>;
    const records =
      raw.records && typeof raw.records === "object" && !Array.isArray(raw.records)
        ? (raw.records as Record<string, MemoryRolloutRecord>)
        : {};
    return {
      version: 1,
      records,
      ...(typeof raw.lastPhase1At === "number" ? { lastPhase1At: raw.lastPhase1At } : {}),
      ...(typeof raw.lastPhase2At === "number" ? { lastPhase2At: raw.lastPhase2At } : {}),
      ...(typeof raw.lastConsolidatedFingerprint === "string"
        ? { lastConsolidatedFingerprint: raw.lastConsolidatedFingerprint }
        : {}),
      ...(typeof raw.lastPhase2Error === "string" ? { lastPhase2Error: raw.lastPhase2Error } : {})
    };
  } catch {
    return { version: 1, records: {} };
  }
}

export function writeMemoryIndex(root: string, state: MemoryIndexState): void {
  ensureMemoryDirs(root);
  writeAtomicSecure(join(root, "index.json"), JSON.stringify(state, null, 2) + "\n");
}

export function readMemorySummary(root: string): { markdown: string; updatedAt?: number; bytes: number } {
  const file = join(root, "memory_summary.md");
  if (!existsSync(file)) return { markdown: "", bytes: 0 };
  try {
    if (lstatSync(file).isSymbolicLink()) return { markdown: "", bytes: 0 };
    const markdown = readFileSync(file, "utf8");
    const st = statSync(file);
    return { markdown, updatedAt: Math.round(st.mtimeMs), bytes: Buffer.byteLength(markdown, "utf8") };
  } catch {
    return { markdown: "", bytes: 0 };
  }
}

export function writeMemorySummary(root: string, markdown: string): { markdown: string; bytes: number } {
  ensureMemoryDirs(root);
  const clean = truncateUtf8Bytes(redactMemorySecrets(markdown.trim()), MEMORY_SUMMARY_MAX_BYTES);
  const content = clean ? `${clean}\n` : "";
  writeAtomicSecure(join(root, "memory_summary.md"), content);
  return { markdown: content.trimEnd(), bytes: Buffer.byteLength(content, "utf8") };
}

export function listMemoryNotes(root: string): MemoryNoteInfo[] {
  const notesDir = join(root, "notes");
  if (!existsSync(notesDir)) return [];
  const out: MemoryNoteInfo[] = [];
  for (const name of readdirSync(notesDir)) {
    if (!name.endsWith(".md")) continue;
    const full = join(notesDir, name);
    try {
      const lst = lstatSync(full);
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
      const content = readFileSync(full, "utf8").trim();
      out.push({
        filename: name,
        relPath: `notes/${name}`,
        createdAt: Math.round(lst.mtimeMs),
        sizeBytes: lst.size,
        preview: content.replace(/\s+/g, " ").slice(0, 180)
      });
    } catch {
      // skip unreadable note
    }
  }
  out.sort((a, b) => b.createdAt - a.createdAt || b.filename.localeCompare(a.filename));
  return out;
}

export function addMemoryNote(root: string, noteText: string, slugHint?: string, now = new Date()): MemoryNoteInfo {
  const { notesDir } = ensureMemoryDirs(root);
  const clean = truncateUtf8Bytes(redactMemorySecrets(noteText.trim()), MEMORY_NOTE_MAX_BYTES);
  if (!clean) throw new Error("记忆笔记内容不能为空");
  const slug = sanitizeSlug(slugHint || clean.slice(0, 40), 40);
  const prefix = formatUtcTimestampPrefix(now);
  let filename = `${prefix}-${slug}.md`;
  let full = join(notesDir, filename);
  for (let i = 1; existsSync(full) && i < 20; i++) {
    filename = `${prefix}-${slug}-${i}.md`;
    full = join(notesDir, filename);
  }
  validateNoteFilename(filename);
  const body = `${clean}\n`;
  writeFileSync(full, body, { flag: "wx", mode: 0o600 });
  const st = statSync(full);
  return {
    filename,
    relPath: `notes/${filename}`,
    createdAt: Math.round(st.mtimeMs),
    sizeBytes: st.size,
    preview: clean.replace(/\s+/g, " ").slice(0, 180)
  };
}

export function deleteMemoryNote(root: string, filename: string): boolean {
  const valid = validateNoteFilename(filename);
  const full = resolveSafeMemoryFile(root, `notes/${valid}`);
  if (!existsSync(full)) return false;
  rmSync(full, { force: true });
  return true;
}

export function readMemoryFileContent(
  root: string,
  relPath: string,
  offset = 1,
  limit = 200
): { relPath: string; content: string; totalLines: number; truncated: boolean } {
  const full = resolveSafeMemoryFile(root, relPath);
  if (!existsSync(full)) throw new Error(`找不到记忆文件：${relPath}`);
  const raw = readFileSync(full, "utf8");
  const lines = raw.split(/\r?\n/);
  const start = Math.max(0, Math.floor(offset) - 1);
  const maxLines = Math.max(1, Math.min(400, Math.floor(limit)));
  const slice = lines.slice(start, start + maxLines);
  return {
    relPath: relative(resolve(root), full).replace(/\\/g, "/"),
    content: slice.join("\n"),
    totalLines: lines.length,
    truncated: start + slice.length < lines.length
  };
}

export function recordRolloutSummaryUsage(root: string, relPath: string, nowMs = Date.now()): void {
  const normalized = relPath.replace(/\\/g, "/");
  if (!normalized.startsWith("rollout_summaries/")) return;
  const index = readMemoryIndex(root);
  let changed = false;
  for (const rec of Object.values(index.records)) {
    if (rec.summaryFile === normalized) {
      rec.usageCount = (rec.usageCount || 0) + 1;
      rec.lastUsedAt = nowMs;
      changed = true;
    }
  }
  if (changed) writeMemoryIndex(root, index);
}

/**
 * Selects eligible rollout summaries for Phase 2 consolidation using Codex v2's ranking rules:
 * drop memories unused beyond `maxUnusedDays`, rank by `usageCount` desc then recency desc.
 */
export function selectRolloutsForPhase2(
  records: Record<string, MemoryRolloutRecord>,
  settings: Pick<MemorySettings, "maxSummaries" | "maxUnusedDays">,
  nowMs = Date.now()
): MemoryRolloutRecord[] {
  const cutoffMs = nowMs - settings.maxUnusedDays * 24 * 60 * 60 * 1000;
  const eligible = Object.values(records).filter((rec) => {
    if (rec.status !== "succeeded" || !rec.summaryFile) return false;
    const effectiveTs = rec.lastUsedAt ?? rec.generatedAt;
    return effectiveTs >= cutoffMs;
  });
  eligible.sort((a, b) => {
    if (b.usageCount !== a.usageCount) return b.usageCount - a.usageCount;
    const aTs = a.lastUsedAt ?? a.generatedAt;
    const bTs = b.lastUsedAt ?? b.generatedAt;
    if (bTs !== aTs) return bTs - aTs;
    return a.sessionId.localeCompare(b.sessionId);
  });
  return eligible.slice(0, settings.maxSummaries);
}

export function computeConsolidationFingerprint(
  root: string,
  selected: MemoryRolloutRecord[],
  notes: MemoryNoteInfo[]
): string {
  const hash = createHash("sha256");
  // Sort by stable sessionId/filename to avoid churn from usage-rank reordering (Codex v2 design).
  const stableRollouts = [...selected].sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  for (const rec of stableRollouts) {
    if (!rec.summaryFile) continue;
    const full = join(root, rec.summaryFile);
    if (!existsSync(full)) continue;
    hash.update(`R:${rec.summaryFile}\0`);
    hash.update(readFileSync(full));
    hash.update("\0");
  }
  const stableNotes = [...notes].sort((a, b) => a.filename.localeCompare(b.filename));
  for (const note of stableNotes) {
    const full = join(root, note.relPath);
    if (!existsSync(full)) continue;
    hash.update(`N:${note.relPath}\0`);
    hash.update(readFileSync(full));
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function listRolloutSummaryInfos(root: string, index: MemoryIndexState): MemoryRolloutSummaryInfo[] {
  const items: MemoryRolloutSummaryInfo[] = [];
  for (const rec of Object.values(index.records)) {
    let preview: string | undefined;
    if (rec.summaryFile) {
      const full = join(root, rec.summaryFile);
      if (existsSync(full)) {
        try {
          preview = readFileSync(full, "utf8").replace(/\s+/g, " ").trim().slice(0, 180);
        } catch {
          // ignore
        }
      }
    }
    items.push({
      sessionId: rec.sessionId,
      projectName: rec.projectName,
      slug: rec.slug,
      ...(rec.summaryFile ? { summaryFile: rec.summaryFile } : {}),
      generatedAt: rec.generatedAt,
      usageCount: rec.usageCount,
      ...(rec.lastUsedAt ? { lastUsedAt: rec.lastUsedAt } : {}),
      status: rec.status,
      ...(preview ? { preview } : {})
    });
  }
  items.sort((a, b) => b.generatedAt - a.generatedAt);
  return items.slice(0, 80);
}

/**
 * Clears all generated memories, rollout summaries, notes, and index while preserving
 * user settings (`config.json`) and never touching native Pi JSONL sessions.
 */
export function resetAllMemories(root: string): void {
  if (!existsSync(root)) return;
  for (const rel of ["memory_summary.md", "index.json"]) {
    const full = join(root, rel);
    if (existsSync(full)) rmSync(full, { force: true });
  }
  for (const dir of ["rollout_summaries", "notes"]) {
    const full = join(root, dir);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
    }
  }
  ensureMemoryDirs(root);
}

export function writeRolloutSummaryFile(
  root: string,
  sessionId: string,
  slug: string,
  content: string,
  generatedAtMs: number
): string {
  const { rolloutsDir } = ensureMemoryDirs(root);
  const d = new Date(generatedAtMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const shortId = sessionId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "chat";
  const safeSlug = sanitizeSlug(slug, 40);
  const filename = `${datePart}-${safeSlug}-${shortId}.md`;
  const clean = truncateUtf8Bytes(redactMemorySecrets(content.trim()), MEMORY_ROLLOUT_MAX_BYTES);
  writeAtomicSecure(join(rolloutsDir, filename), `${clean}\n`);
  return `rollout_summaries/${filename}`;
}

export function pruneUnselectedRolloutFiles(root: string, keepRelPaths: ReadonlySet<string>): number {
  const rolloutsDir = join(root, "rollout_summaries");
  if (!existsSync(rolloutsDir)) return 0;
  let removed = 0;
  for (const name of readdirSync(rolloutsDir)) {
    if (!name.endsWith(".md")) continue;
    const rel = `rollout_summaries/${name}`;
    if (!keepRelPaths.has(rel)) {
      rmSync(join(rolloutsDir, name), { force: true });
      removed++;
    }
  }
  return removed;
}

export function searchMemoryFiles(
  root: string,
  query: string,
  maxResults = 12
): Array<{ relPath: string; line: number; snippet: string }> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const cap = Math.max(1, Math.min(30, Math.floor(maxResults)));
  const hits: Array<{ relPath: string; line: number; snippet: string }> = [];
  const scanDir = (subDir: string) => {
    const dir = join(root, subDir);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort().reverse()) {
      if (!name.endsWith(".md")) continue;
      const full = join(dir, name);
      try {
        const lst = lstatSync(full);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
        const lines = readFileSync(full, "utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]!.toLowerCase().includes(needle)) {
            hits.push({
              relPath: `${subDir}/${basename(name)}`,
              line: i + 1,
              snippet: lines[i]!.trim().slice(0, 220)
            });
            if (hits.length >= cap) return;
          }
        }
      } catch {
        // skip
      }
    }
  };
  scanDir("notes");
  if (hits.length < cap) scanDir("rollout_summaries");
  return hits;
}
