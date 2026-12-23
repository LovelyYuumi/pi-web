import { reviewChanges, type ReviewInput } from "./goal-review.js";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  callSnapshotFileName,
  cleanToolPathArg,
  GIT_TIMEOUT_MS,
  isBinaryBuffer,
  isWithinAuthorizedRoots,
  MAX_SNAPSHOT_BYTES,
  mergeGitPorcelainEntries,
  parseGitPorcelainZ,
  readFileSnapshotSync,
  resolveCanonicalWithinRoots,
  resolveToolPathArg,
  verifyPinnedRoot,
  type CapturedAcpFileChange,
  type CapturedFileSnapshot,
  type CapturedGitPreRecord,
  type CapturedToolPreFile
} from "../../extensions/turn-file-tracker.mjs";
import { REDACTED_SENTINEL, redactConfigForBrowser, redactPreviewText } from "../pi/config-redaction.js";
import { isPathInsideDir, pathsEqual } from "../platform/paths.js";
import type {
  CheckpointBlocker,
  CheckpointFilePlanSummary,
  RegisteredProject,
  SessionFileChangeSummary,
  Turn,
  TurnFileChangeKind,
  TurnFileChangeSource,
  TurnFileChangeSummary,
  TurnFileDiffResponse,
  TurnRevertFileOutcome,
  TurnRevertResponse
} from "../shared/types.js";
import { renameAtomicWithRetry, writeAtomicSecure } from "./state-files.js";
import { workspaceFile, workspacePathKey } from "../shared/workspace-path.js";
import { computeContextInvariantDiffFingerprint, computeUnifiedDiff } from "./turn-diff.js";
import { FileConflictError, ForbiddenPathError } from "./workspace-inspector.js";

export const MAX_SESSION_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_FALLBACK_DIFF_BYTES = 64 * 1024;
const DOTENV_SECRET_LINE_RE =
  /^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)(.*)$/;
const DOTENV_SECRET_KEY_RE =
  /(?:token|key|secret|pass|pwd|auth|credential|cookie|bearer|private|api|dsn|connection)/i;

export interface MaterializedSnapshot {
  existed: boolean;
  size: number;
  mtimeMs?: number;
  mode?: number;
  isBinary: boolean;
  tooLarge: boolean;
  sha256: string | null;
  bytes: Buffer | null;
}

interface StoredFileEntry {
  canonicalKey: string;
  absPath: string;
  displayPath: string;
  folderId?: string;
  relPath?: string;
  source: TurnFileChangeSource;
  kind: TurnFileChangeKind;
  before: MaterializedSnapshot | null;
  after: MaterializedSnapshot | null;
  firstCapturedAt: number;
  lastCapturedAt: number;
  capturedTimestamps: number[];
  fallbackDiff?: string;
  fallbackDiffTruncated?: boolean;
  reviewOnly?: boolean;
  added: number;
  removed: number;
  statsUnavailable: boolean;
  isBinary: boolean;
  tooLarge: boolean;
  revertible: boolean;
  reverted: boolean;
  evicted: boolean;
  cachedBytes: number;
  revision: number;
}

interface StoredTurnRecord {
  turnId: string;
  startedAt: number;
  userText?: string;
  toolCallIds: Set<string>;
  tracked: boolean;
  files: Map<string, StoredFileEntry>;
}

export interface ConfinedTarget {
  absPath: string;
  canonicalCwd: string;
  canonicalKey: string;
  displayPath: string;
  folderId?: string;
  relPath?: string;
  folderRoot: string;
}

export interface TurnRevertSelector {
  rawPath?: string;
  folderId?: string;
  relPath?: string;
}

export interface AtomicTailFilePlanItem {
  canonicalKey: string;
  absPath: string;
  displayPath: string;
  action: "restore" | "delete";
  turnCount: number;
  targetBefore: MaterializedSnapshot;
  expectedAfter: MaterializedSnapshot;
  backupCurrent: MaterializedSnapshot;
  entries: StoredFileEntry[];
}

export interface AtomicTailPreflightResult {
  ok: boolean;
  plannedFiles: CheckpointFilePlanSummary[];
  blockers: CheckpointBlocker[];
  planItems: AtomicTailFilePlanItem[];
}

export interface AtomicTailApplyResult {
  checkpointId: string;
  journalPath?: string;
  mutatedItems: AtomicTailFilePlanItem[];
  revertedPaths: string[];
}

export class TurnBusyError extends Error {
  readonly status = 409;
}

export function isBlockedSecretFile(absPath: string): boolean {
  const name = basename(absPath).toLowerCase();
  return (
    name === "auth.json" ||
    name === "mcp-auth.json" ||
    name === "browser-sessions.json" ||
    name.startsWith("browser-sessions.json.tmp.") ||
    name === "control.token" ||
    name.startsWith("control.token.tmp.")
  );
}

function redactDotenvText(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const m = DOTENV_SECRET_LINE_RE.exec(line);
      if (!m) return line;
      const prefix = m[1]!;
      const key = m[2]!;
      const rawVal = m[3]!.trim();
      if (!rawVal || /^\$\{[^}]+\}$/.test(rawVal) || !DOTENV_SECRET_KEY_RE.test(key)) {
        return line;
      }
      return `${prefix}${REDACTED_SENTINEL}`;
    })
    .join("\n");
}

/**
 * Strips literal secrets from diff/config text returned to browsers while
 * leaving server-side rollback snapshots untouched.
 */
export function redactFileTextForBrowser(absPath: string, text: string | null): string | null {
  if (text === null) return null;
  const name = basename(absPath).toLowerCase();
  if (name === "mcp.json" || name === "models.json") {
    try {
      const cleaned = text.replace(/^\uFEFF/, "");
      const parsed = JSON.parse(cleaned) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const redacted = redactConfigForBrowser(name === "mcp.json" ? "mcp" : "models", parsed);
        const formatted = JSON.stringify(redacted, null, 2);
        return text.endsWith("\n") ? `${formatted}\n` : formatted;
      }
    } catch {
      // Fallback to text regex redaction on malformed/partial JSON
    }
    return redactPreviewText(text);
  }
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) {
    return redactPreviewText(redactDotenvText(text));
  }
  return redactPreviewText(text);
}

/** Applies secret redaction line-by-line while preserving leading unified-diff prefixes. */
export function redactRawDiffForBrowser(absPath: string, diffText: string): string {
  const name = basename(absPath).toLowerCase();
  const isDotenv = name === ".env" || name.startsWith(".env.") || name.endsWith(".env");
  return diffText
    .split("\n")
    .map((line) => {
      const prefix = line[0];
      const hasDiffPrefix = prefix === "+" || prefix === "-" || prefix === " ";
      const body = hasDiffPrefix ? line.slice(1) : line;
      const redactedBody = isDotenv ? redactPreviewText(redactDotenvText(body)) : redactPreviewText(body);
      return hasDiffPrefix ? `${prefix}${redactedBody}` : redactedBody;
    })
    .join("\n");
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function nonExistentSnapshot(): MaterializedSnapshot {
  return {
    existed: false,
    size: 0,
    mtimeMs: 0,
    isBinary: false,
    tooLarge: false,
    sha256: null,
    bytes: null
  };
}

function decodeCapturedSnapshot(raw: CapturedFileSnapshot): MaterializedSnapshot {
  const bytes =
    raw.existed && !raw.isBinary && !raw.tooLarge && typeof raw.contentBase64 === "string"
      ? Buffer.from(raw.contentBase64, "base64")
      : null;
  return {
    existed: Boolean(raw.existed),
    size: Number(raw.size || 0),
    ...(raw.mtimeMs !== undefined ? { mtimeMs: Number(raw.mtimeMs) } : {}),
    ...(raw.mode !== undefined ? { mode: Number(raw.mode) } : {}),
    isBinary: Boolean(raw.isBinary),
    tooLarge: Boolean(raw.tooLarge),
    sha256: raw.sha256 ?? (bytes ? sha256Hex(bytes) : null),
    bytes
  };
}

function snapshotsEqual(a: MaterializedSnapshot | null, b: MaterializedSnapshot | null): boolean {
  if (!a || !b) return false;
  if (!a.existed && !b.existed) return true;
  if (a.existed !== b.existed) return false;
  if (a.sha256 && b.sha256) return a.sha256 === b.sha256;
  if ((a.tooLarge || b.tooLarge) && a.mtimeMs !== undefined && b.mtimeMs !== undefined) {
    return a.size === b.size && a.mtimeMs === b.mtimeMs;
  }
  return false;
}

function snapshotByteWeight(entry: StoredFileEntry): number {
  return (entry.before?.bytes?.byteLength ?? 0) + (entry.after?.bytes?.byteLength ?? 0);
}

function deriveKind(before: MaterializedSnapshot | null, after: MaterializedSnapshot | null, toolName?: string): TurnFileChangeKind {
  if (before && after) {
    if (!before.existed && after.existed) return "created";
    if (before.existed && !after.existed) return "deleted";
    return "edited";
  }
  return toolName === "write" ? "created" : "edited";
}

function countDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

function isRegularNonSymlink(absPath: string): boolean {
  try {
    const st = lstatSync(absPath);
    return st.isFile() && !st.isSymbolicLink();
  } catch (err) {
    return Boolean(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT");
  }
}

function writeTempAndReplaceAtomic(targetPath: string, data: Buffer, mode?: number): void {
  const dir = dirname(targetPath);
  const effectiveMode = mode !== undefined ? mode : 0o644;
  const tmpPath = join(dir, `.pi-revert-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tmp`);
  let fd: number | undefined;
  try {
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
    fd = openSync(tmpPath, flags, effectiveMode);
    let offset = 0;
    while (offset < data.byteLength) {
      offset += writeSync(fd, data, offset, data.byteLength - offset);
    }
    closeSync(fd);
    fd = undefined;
    if (process.platform !== "win32" && mode !== undefined) {
      chmodSync(tmpPath, mode);
    }
    renameAtomicWithRetry(tmpPath, targetPath);
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function parseGitDiffNameStatusZ(stdout: string): Array<{ status: string; path: string; origPath?: string }> {
  if (!stdout) return [];
  const tokens = stdout.split("\0");
  if (tokens.length > 0 && tokens[tokens.length - 1] === "") {
    tokens.pop();
  }
  const out: Array<{ status: string; path: string; origPath?: string }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i];
    if (!status) continue;
    const code = status[0];
    if (code === "R" || code === "C") {
      const origPath = tokens[i + 1];
      const nextPath = tokens[i + 2];
      i += 2;
      if (nextPath) {
        out.push({ status: code, path: nextPath, ...(origPath ? { origPath } : {}) });
      }
      continue;
    }
    const nextPath = tokens[i + 1];
    i += 1;
    if (nextPath) {
      out.push({ status: code || "M", path: nextPath });
    }
  }
  return out;
}

function execFileBuffer(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  maxBuffer: number
): Promise<{ ok: true; stdout: Buffer } | { ok: false; code?: string; message: string }> {
  return new Promise((resolvePromise) => {
    execFile(
      file,
      args,
      { cwd, timeout: timeoutMs, maxBuffer, encoding: "buffer" as const, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolvePromise({
            ok: false,
            code: typeof (err as NodeJS.ErrnoException).code === "string" ? (err as NodeJS.ErrnoException).code : undefined,
            message: err.message
          });
          return;
        }
        resolvePromise({ ok: true, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout) });
      }
    );
  });
}

function execFileText(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  maxBuffer: number
): Promise<{ ok: true; stdout: string } | { ok: false; message: string }> {
  return new Promise((resolvePromise) => {
    execFile(
      file,
      args,
      { cwd, timeout: timeoutMs, maxBuffer, encoding: "utf8", windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolvePromise({ ok: false, message: err.message });
          return;
        }
        resolvePromise({ ok: true, stdout: typeof stdout === "string" ? stdout : String(stdout) });
      }
    );
  });
}

/**
 * Per-session in-memory store for turn file changes, snapshot-based Unified Diffs,
 * lazy Git `bash` incremental tracking, and hash-guarded revert.
 */
export class TurnFileStore {
  private readonly cwd: string;
  private readonly getProject?: () => RegisteredProject | undefined;
  private readonly turns = new Map<string, StoredTurnRecord>();
  private readonly pinnedRoots = new Map<string, string>();
  private totalCachedBytes = 0;

  constructor(options: { cwd: string; getProject?: () => RegisteredProject | undefined }) {
    this.cwd = options.cwd;
    this.getProject = options.getProject;
    this.getAuthorizedFolders();
  }

  private canonicalizeFolder(rawPath: string): string {
    try {
      return realpathSync.native(rawPath);
    } catch {
      return resolve(rawPath);
    }
  }

  private resolvePinnedFolder(rawPath: string): string | null {
    const regKey = workspacePathKey(resolve(rawPath));
    let pinned = this.pinnedRoots.get(regKey);
    if (!pinned) {
      const initial = this.canonicalizeFolder(rawPath);
      const verified = verifyPinnedRoot(initial);
      if (!verified) return null;
      this.pinnedRoots.set(regKey, verified);
      pinned = verified;
    }
    const verifiedPinned = verifyPinnedRoot(pinned);
    if (!verifiedPinned) return null;
    try {
      const currentReal = realpathSync.native(rawPath);
      if (workspacePathKey(currentReal) !== workspacePathKey(verifiedPinned)) {
        return null;
      }
    } catch {
      return null;
    }
    return verifiedPinned;
  }

  private getAuthorizedFolders(): Array<{ folderId?: string; name: string; path: string }> {
    const project = this.getProject?.();
    const list = project?.folders?.length
      ? project.folders
      : [{ folderId: undefined, name: basename(this.cwd) || "workspace", path: this.cwd }];
    const active: Array<{ folderId?: string; name: string; path: string }> = [];
    for (const f of list) {
      const pinned = this.resolvePinnedFolder(f.path);
      if (!pinned) continue;
      active.push({ ...f, path: pinned });
    }
    return active;
  }

  /** Returns currently verified canonical folder paths for syncing extension root guards. */
  getPinnedAuthorizedRootPaths(): string[] {
    return this.getAuthorizedFolders().map((f) => f.path);
  }

  private getAuthorizedRoots(): string[] {
    return this.getAuthorizedFolders().map((f) => f.path);
  }

  private relativeIfInside(rootReal: string, canonicalTarget: string): string | undefined {
    if (!isPathInsideDir(rootReal, canonicalTarget) || workspacePathKey(rootReal) === workspacePathKey(canonicalTarget)) {
      return undefined;
    }
    return relative(rootReal, canonicalTarget).split(sep).join("/");
  }

  confineAuthorizedPath(
    rawPath: string,
    hint?: { folderId?: string; relPath?: string }
  ): ConfinedTarget | null {
    const folders = this.getAuthorizedFolders();
    const roots = folders.map((f) => f.path);
    if (roots.length === 0) return null;
    const canonicalCwd = this.resolvePinnedFolder(this.cwd);
    if (!canonicalCwd) return null;

    let hintCanonical: string | null = null;
    if (hint) {
      if (!hint.folderId || !hint.relPath || isAbsolute(hint.relPath) || hint.relPath.includes("\0")) {
        return null;
      }
      const explicit = folders.find((f) => f.folderId === hint.folderId);
      if (!explicit) return null;
      hintCanonical = resolveCanonicalWithinRoots(resolve(explicit.path, hint.relPath), roots);
      if (!hintCanonical) return null;
    }

    let rawCanonical: string | null = null;
    const hasRaw = typeof rawPath === "string" && rawPath.trim().length > 0;
    if (hasRaw) {
      if (rawPath.includes("\0")) return null;
      const cleaned = resolveToolPathArg(rawPath, canonicalCwd, { preferLiteral: true });
      if (!cleaned) return null;
      rawCanonical = resolveCanonicalWithinRoots(resolve(canonicalCwd, cleaned), roots);
      if (!rawCanonical) {
        const legacy = cleanToolPathArg(rawPath);
        if (legacy && legacy !== cleaned) {
          rawCanonical = resolveCanonicalWithinRoots(resolve(canonicalCwd, legacy), roots);
        }
      }
      if (!rawCanonical) return null;
    }

    if (rawCanonical && hintCanonical && workspacePathKey(rawCanonical) !== workspacePathKey(hintCanonical)) {
      return null;
    }

    const canonicalTarget = hintCanonical ?? rawCanonical;
    if (!canonicalTarget) return null;

    const wf = workspaceFile({ folders }, canonicalCwd, canonicalTarget);
    if (!wf || !wf.relPath) return null;

    const cwdRel = this.relativeIfInside(canonicalCwd, canonicalTarget);
    const displayPath = cwdRel ?? canonicalTarget;

    return {
      absPath: canonicalTarget,
      canonicalCwd,
      canonicalKey: workspacePathKey(canonicalTarget),
      displayPath,
      folderId: wf.folder.folderId,
      relPath: wf.relPath,
      folderRoot: wf.folder.path
    };
  }

  private readDiskSnapshot(canonicalAbsPath: string): MaterializedSnapshot | null {
    if (!isWithinAuthorizedRoots(canonicalAbsPath, this.getAuthorizedRoots())) return null;
    const raw = readFileSnapshotSync(canonicalAbsPath, false);
    if (!raw) return null;
    return decodeCapturedSnapshot(raw);
  }

  private ensureTurn(
    turnId: string,
    startedAt: number,
    meta?: { userText?: string; toolCallIds?: string[]; tracked?: boolean }
  ): StoredTurnRecord {
    let record = this.turns.get(turnId);
    if (record) {
      this.turns.delete(turnId);
      if (meta?.userText !== undefined) record.userText = meta.userText;
      if (meta?.tracked) record.tracked = true;
      for (const cid of meta?.toolCallIds ?? []) {
        if (cid) record.toolCallIds.add(cid);
      }
      this.turns.set(turnId, record);
      return record;
    }
    record = {
      turnId,
      startedAt,
      userText: meta?.userText,
      toolCallIds: new Set(meta?.toolCallIds?.filter(Boolean) ?? []),
      tracked: Boolean(meta?.tracked),
      files: new Map()
    };
    this.turns.set(turnId, record);
    return record;
  }

  private updateEntryWeight(entry: StoredFileEntry, nextWeight: number): void {
    this.totalCachedBytes = Math.max(0, this.totalCachedBytes - entry.cachedBytes + nextWeight);
    entry.cachedBytes = nextWeight;
  }

  private createStoredEntry(params: {
    target: ConfinedTarget;
    source: TurnFileChangeSource;
    before: MaterializedSnapshot | null;
    after: MaterializedSnapshot | null;
    firstCapturedAt: number;
    fallbackDiff?: string;
    toolName?: string;
  }): StoredFileEntry {
    return {
      canonicalKey: params.target.canonicalKey,
      absPath: params.target.absPath,
      displayPath: params.target.displayPath,
      folderId: params.target.folderId,
      relPath: params.target.relPath,
      source: params.source,
      kind: deriveKind(params.before, params.after, params.toolName),
      before: params.before,
      after: params.after,
      firstCapturedAt: params.firstCapturedAt,
      lastCapturedAt: params.firstCapturedAt,
      capturedTimestamps: [params.firstCapturedAt],
      fallbackDiff: params.fallbackDiff,
      added: 0,
      removed: 0,
      statsUnavailable: false,
      isBinary: false,
      tooLarge: false,
      revertible: false,
      reverted: false,
      evicted: false,
      cachedBytes: 0,
      revision: 1
    };
  }

  private buildDiffResponse(
    turnId: string,
    entry: StoredFileEntry,
    isGitRepo: boolean,
    overrides: Partial<TurnFileDiffResponse>
  ): TurnFileDiffResponse {
    const base: TurnFileDiffResponse = {
      turnId,
      path: entry.displayPath,
      folderId: entry.folderId,
      relPath: entry.relPath,
      kind: entry.kind,
      source: entry.source,
      isGitRepo,
      isBinary: false,
      diff: "",
      added: entry.added,
      removed: entry.removed,
      revertible: entry.revertible && !entry.reverted,
      reverted: entry.reverted,
      ...overrides
    };
    return {
      ...base,
      fingerprint: base.fingerprint ?? computeContextInvariantDiffFingerprint(base.diff)
    };
  }

  private recomputeEntry(entry: StoredFileEntry, toolName?: string): "keep" | "remove" {
    if (entry.before && entry.after && snapshotsEqual(entry.before, entry.after)) {
      return "remove";
    }
    entry.revision += 1;
    entry.kind = deriveKind(entry.before, entry.after, toolName);
    entry.isBinary = Boolean(entry.before?.isBinary || entry.after?.isBinary);
    entry.tooLarge = Boolean(entry.before?.tooLarge || entry.after?.tooLarge);

    if (entry.isBinary) {
      if (entry.before) entry.before = { ...entry.before, bytes: null };
      if (entry.after) entry.after = { ...entry.after, bytes: null };
      entry.added = 0;
      entry.removed = 0;
      entry.statsUnavailable = false;
      entry.revertible = false;
      this.updateEntryWeight(entry, 0);
      return "keep";
    }

    if (entry.tooLarge) {
      if (entry.before) entry.before = { ...entry.before, bytes: null };
      if (entry.after) entry.after = { ...entry.after, bytes: null };
      entry.added = 0;
      entry.removed = 0;
      entry.statsUnavailable = true;
      entry.revertible = false;
      this.updateEntryWeight(entry, 0);
      return "keep";
    }

    if (entry.before && entry.after) {
      const beforeText = entry.before.existed ? entry.before.bytes?.toString("utf8") ?? "" : null;
      const afterText = entry.after.existed ? entry.after.bytes?.toString("utf8") ?? "" : null;
      const computed = computeUnifiedDiff({
        displayPath: entry.displayPath,
        beforeText,
        afterText
      });
      entry.added = computed.added;
      entry.removed = computed.removed;
      entry.statsUnavailable = computed.statsUnavailable;
      entry.tooLarge = computed.tooLarge;
      // Only direct write/edit tool mutations hold confirmed single-writer pre-snapshots;
      // shell-inferred workspace diffs stay review-only unless merged into an edit/write entry.
      entry.revertible = entry.source !== "shell" && !entry.reviewOnly && !entry.reverted && !entry.evicted;
      this.updateEntryWeight(entry, snapshotByteWeight(entry));
      return "keep";
    }

    if (entry.fallbackDiff) {
      const counts = countDiffLines(entry.fallbackDiff);
      entry.added = counts.added;
      entry.removed = counts.removed;
      entry.statsUnavailable = Boolean(entry.fallbackDiffTruncated);
    } else {
      entry.added = 0;
      entry.removed = 0;
      entry.statsUnavailable = true;
    }
    entry.revertible = false;
    this.updateEntryWeight(entry, snapshotByteWeight(entry));
    return "keep";
  }

  private evictEntry(entry: StoredFileEntry): void {
    if (entry.cachedBytes === 0 && entry.evicted) return;
    if (entry.before) entry.before = { ...entry.before, bytes: null };
    if (entry.after) entry.after = { ...entry.after, bytes: null };
    entry.evicted = true;
    entry.revertible = false;
    entry.revision += 1;
    this.updateEntryWeight(entry, 0);
  }

  private evictIfNeeded(protectedTurnId?: string, protectedCanonicalKey?: string): void {
    if (this.totalCachedBytes <= MAX_SESSION_CACHE_BYTES) return;

    // Pass 1: evict entries from older turns first (LRU order).
    for (const [turnId, record] of this.turns) {
      if (this.totalCachedBytes <= MAX_SESSION_CACHE_BYTES) break;
      if (turnId === protectedTurnId) continue;
      for (const entry of record.files.values()) {
        if (this.totalCachedBytes <= MAX_SESSION_CACHE_BYTES) break;
        if (entry.cachedBytes === 0) continue;
        this.evictEntry(entry);
      }
    }

    // Pass 2: enforce hard 16 MiB cap even within a massive single turn (evict older entries first).
    if (this.totalCachedBytes > MAX_SESSION_CACHE_BYTES && protectedTurnId) {
      const protectedTurn = this.turns.get(protectedTurnId);
      if (protectedTurn) {
        for (const [key, entry] of protectedTurn.files) {
          if (this.totalCachedBytes <= MAX_SESSION_CACHE_BYTES) break;
          if (key === protectedCanonicalKey || entry.cachedBytes === 0) continue;
          this.evictEntry(entry);
        }
        if (this.totalCachedBytes > MAX_SESSION_CACHE_BYTES && protectedCanonicalKey) {
          const latest = protectedTurn.files.get(protectedCanonicalKey);
          if (latest && latest.cachedBytes > 0) {
            this.evictEntry(latest);
          }
        }
      }
    }
  }

  private buildSummaries(record: StoredTurnRecord | undefined): TurnFileChangeSummary[] {
    if (!record || record.files.size === 0) return [];
    const out: TurnFileChangeSummary[] = [];
    for (const entry of record.files.values()) {
      out.push({
        path: entry.displayPath,
        ...(entry.folderId ? { folderId: entry.folderId } : {}),
        ...(entry.relPath ? { relPath: entry.relPath } : {}),
        kind: entry.kind,
        source: entry.source,
        added: entry.added,
        removed: entry.removed,
        ...(entry.statsUnavailable ? { statsUnavailable: true } : {}),
        ...(entry.isBinary ? { isBinary: true } : {}),
        ...(entry.tooLarge ? { tooLarge: true } : {}),
        revertible: entry.revertible && !entry.reverted,
        ...(entry.reverted ? { reverted: true } : {}),
        revision: entry.revision
      });
    }
    return out;
  }

  private consumeCallSnapshot(snapDir: string | undefined, toolCallId: string, runEpoch?: number): CapturedToolPreFile | null {
    if (!snapDir || !toolCallId) return null;
    const filePath = join(snapDir, callSnapshotFileName(toolCallId));
    try {
      const raw = readFileSync(filePath, "utf8");
      unlinkSync(filePath);
      const parsed = JSON.parse(raw) as CapturedToolPreFile;
      if (
        runEpoch !== undefined &&
        typeof parsed.runEpoch === "number" &&
        parsed.runEpoch !== runEpoch
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Records a `write` or `edit` tool mutation once `tool_execution_end` fires,
   * consuming the pre-mutation snapshot written by `extensions/turn-file-tracker.mjs`.
   */
  recordToolMutation(params: {
    turnId: string;
    startedAt: number;
    snapDir?: string;
    runEpoch?: number;
    toolCallId: string;
    toolName: "write" | "edit";
    filePath: string;
    fallbackDiff?: string;
    turnMeta?: { userText?: string; toolCallIds?: string[] };
  }): TurnFileChangeSummary[] | null {
    const target = this.confineAuthorizedPath(params.filePath);
    const preRecord = this.consumeCallSnapshot(params.snapDir, params.toolCallId, params.runEpoch);
    if (!target) return null;

    let verifiedPreRecord: CapturedToolPreFile | null = null;
    if (preRecord?.absPath) {
      const preTarget = this.confineAuthorizedPath(preRecord.absPath);
      if (preTarget && preTarget.canonicalKey === target.canonicalKey) {
        verifiedPreRecord = preRecord;
      }
    }

    const after = this.readDiskSnapshot(target.absPath);
    if (!after) return null;

    const record = this.ensureTurn(params.turnId, params.startedAt, {
      userText: params.turnMeta?.userText,
      toolCallIds: [...(params.turnMeta?.toolCallIds ?? []), params.toolCallId],
      tracked: true
    });
    const before = verifiedPreRecord?.snapshot ? decodeCapturedSnapshot(verifiedPreRecord.snapshot) : null;
    this.recordFileMutation(record, target, {
      toolName: params.toolName,
      before,
      after,
      capturedAt: verifiedPreRecord?.capturedAt ?? Date.now(),
      fallbackDiff: params.fallbackDiff
    });
    return this.buildSummaries(record);
  }

  private recordFileMutation(record: StoredTurnRecord, target: ConfinedTarget, mutation: {
    toolName: "write" | "edit";
    before: MaterializedSnapshot | null;
    after: MaterializedSnapshot;
    capturedAt: number;
    fallbackDiff?: string;
    reviewOnly?: boolean;
  }): void {
    const existing = record.files.get(target.canonicalKey);
    if (existing) {
      existing.after = mutation.after;
      existing.lastCapturedAt = Math.max(existing.lastCapturedAt, mutation.capturedAt);
      if (existing.capturedTimestamps.length < 64) {
        existing.capturedTimestamps.push(mutation.capturedAt);
      } else {
        existing.capturedTimestamps[existing.capturedTimestamps.length - 1] = mutation.capturedAt;
      }
      existing.reverted = false;
      existing.evicted = false;
      if (mutation.reviewOnly) existing.reviewOnly = true;
      if (existing.source === "shell") {
        existing.source = mutation.toolName;
      }
      if (mutation.fallbackDiff && !existing.before) {
        existing.fallbackDiff = existing.fallbackDiff
          ? `${existing.fallbackDiff}\n\n${mutation.fallbackDiff}`
          : mutation.fallbackDiff;
        if (Buffer.byteLength(existing.fallbackDiff, "utf8") > MAX_FALLBACK_DIFF_BYTES) {
          existing.fallbackDiff = Buffer.from(existing.fallbackDiff, "utf8")
            .subarray(0, MAX_FALLBACK_DIFF_BYTES)
            .toString("utf8");
          existing.fallbackDiffTruncated = true;
        }
      }
      if (this.recomputeEntry(existing, mutation.toolName) === "remove") {
        this.updateEntryWeight(existing, 0);
        record.files.delete(target.canonicalKey);
      }
    } else {
      const entry = this.createStoredEntry({
        target,
        source: mutation.toolName,
        before: mutation.before,
        after: mutation.after,
        firstCapturedAt: mutation.capturedAt,
        fallbackDiff: mutation.fallbackDiff,
        toolName: mutation.toolName
      });
      entry.reviewOnly = mutation.reviewOnly;
      if (this.recomputeEntry(entry, mutation.toolName) === "keep") {
        record.files.set(target.canonicalKey, entry);
      }
    }

    this.evictIfNeeded(record.turnId, target.canonicalKey);
  }

  private consumeAcpFileChanges(
    snapDir: string | undefined,
    startedAt: number,
    cutoffMs = Infinity,
    runEpoch?: number
  ): CapturedAcpFileChange[] {
    if (!snapDir) return [];
    let names: string[];
    try {
      names = readdirSync(snapDir);
    } catch {
      return [];
    }
    const changes: CapturedAcpFileChange[] = [];
    for (const name of names.sort()) {
      if (!name.startsWith("acp-file-") || !name.endsWith(".json")) continue;
      const path = join(snapDir, name);
      try {
        const change = JSON.parse(readFileSync(path, "utf8")) as CapturedAcpFileChange;
        if (change.completedAt > cutoffMs) continue;
        unlinkSync(path);
        if (change.completedAt >= startedAt && change.runEpoch === runEpoch) changes.push(change);
      } catch {
        // A corrupt or unavailable transient record must not block finalization.
      }
    }
    return changes;
  }

  private consumeGitPreRecords(
    snapDir: string | undefined,
    cutoffMs = Infinity,
    runEpoch?: number
  ): CapturedGitPreRecord[] {
    if (!snapDir) return [];
    let entries: string[];
    try {
      entries = readdirSync(snapDir);
    } catch {
      return [];
    }
    const gitPreFiles = entries.filter((name) => name.startsWith("git-pre-") && name.endsWith(".json")).sort();
    const out: CapturedGitPreRecord[] = [];
    for (const name of gitPreFiles) {
      const full = join(snapDir, name);
      try {
        const parsed = JSON.parse(readFileSync(full, "utf8")) as CapturedGitPreRecord;
        if (typeof parsed.runEpoch === "number" && runEpoch !== undefined) {
          if (parsed.runEpoch > runEpoch) continue;
          if (parsed.runEpoch < runEpoch) {
            try { unlinkSync(full); } catch {}
            continue;
          }
        }
        if (typeof parsed.capturedAt === "number" && parsed.capturedAt > cutoffMs) continue;
        out.push(parsed);
      } catch {
        // Ignore corrupt snap file and unlink
      }
      try { unlinkSync(full); } catch {}
    }
    for (const name of entries) {
      if (name.startsWith("call-") && name.endsWith(".json")) {
        const full = join(snapDir, name);
        try {
          const parsed = JSON.parse(readFileSync(full, "utf8")) as Partial<CapturedToolPreFile>;
          if (typeof parsed.runEpoch === "number" && runEpoch !== undefined && parsed.runEpoch > runEpoch) {
            continue;
          }
          if (typeof parsed.capturedAt === "number" && parsed.capturedAt > cutoffMs) continue;
        } catch {
          // Remove unreadable orphan
        }
        try { unlinkSync(full); } catch {}
      }
    }
    return out;
  }

  private async readGitBlob(
    repoRoot: string,
    revision: string,
    gitRelPath: string
  ): Promise<MaterializedSnapshot | null> {
    const res = await execFileBuffer(
      "git",
      ["--literal-pathspecs", "show", `${revision}:${gitRelPath}`],
      repoRoot,
      GIT_TIMEOUT_MS,
      MAX_SNAPSHOT_BYTES + 8192
    );
    if (!res.ok) {
      if (res.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        return {
          existed: true,
          size: MAX_SNAPSHOT_BYTES + 1,
          isBinary: false,
          tooLarge: true,
          sha256: null,
          bytes: null
        };
      }
      return null;
    }
    const buf = res.stdout;
    if (buf.byteLength > MAX_SNAPSHOT_BYTES) {
      return {
        existed: true,
        size: buf.byteLength,
        isBinary: isBinaryBuffer(buf),
        tooLarge: true,
        sha256: null,
        bytes: null
      };
    }
    const binary = isBinaryBuffer(buf);
    return {
      existed: true,
      size: buf.byteLength,
      isBinary: binary,
      tooLarge: false,
      sha256: sha256Hex(buf),
      bytes: binary ? null : buf
    };
  }

  /**
   * Returns canonical keys of files directly mutated by explicit write/edit/ACP tools
   * (excluding passive `shell` git-status sweeps) whose discrete mutation timestamps overlap
   * `[windowStartMs, windowEndMs]`.
   */
  getDirectMutatedCanonicalKeys(
    windowStartMs: number,
    windowEndMs: number,
    snapDir?: string,
    runEpoch?: number
  ): Set<string> {
    const out = new Set<string>();
    const padStart = windowStartMs - 2_000;
    const padEnd = windowEndMs + 2_000;
    for (const rec of this.turns.values()) {
      for (const entry of rec.files.values()) {
        if (entry.source === "shell") continue;
        if (entry.capturedTimestamps.some((ts) => ts >= padStart && ts <= padEnd)) {
          out.add(entry.canonicalKey);
        }
      }
    }
    if (snapDir) {
      let names: string[];
      try {
        names = readdirSync(snapDir);
      } catch {
        names = [];
      }
      for (const name of names) {
        const isCall = name.startsWith("call-") && name.endsWith(".json");
        const isAcp = name.startsWith("acp-file-") && name.endsWith(".json");
        if (!isCall && !isAcp) continue;
        try {
          const parsed = JSON.parse(readFileSync(join(snapDir, name), "utf8")) as {
            absPath?: unknown;
            capturedAt?: unknown;
            completedAt?: unknown;
            runEpoch?: unknown;
            snapshot?: CapturedFileSnapshot;
          };
          if (typeof parsed.absPath !== "string" || !parsed.absPath) continue;
          if (
            runEpoch !== undefined &&
            typeof parsed.runEpoch === "number" &&
            parsed.runEpoch !== runEpoch
          ) {
            continue;
          }
          const ts =
            typeof parsed.completedAt === "number"
              ? parsed.completedAt
              : typeof parsed.capturedAt === "number"
                ? parsed.capturedAt
                : Date.now();
          if (ts < padStart || ts > padEnd) continue;
          const target = this.confineAuthorizedPath(parsed.absPath);
          if (!target) continue;
          // For pre-mutation `call-*.json` snapshots, only treat as a claim when the file on disk
          // actually diverged from the pre-snapshot (avoids aborted/failed calls claiming files).
          if (isCall && parsed.snapshot) {
            const currentDisk = this.readDiskSnapshot(target.absPath);
            if (currentDisk && snapshotsEqual(decodeCapturedSnapshot(parsed.snapshot), currentDisk)) {
              continue;
            }
          }
          out.add(target.canonicalKey);
        } catch {
          // Ignore partially written or unrelated snapshot files.
        }
      }
    }
    return out;
  }

  /**
   * Reconciles reported ACP edits and lazy Git snapshots after the agent settles.
   * Turns without shell snapshots do no Git work.
   */
  async finalizeTurnFromSnapDir(params: {
    turnId: string;
    startedAt: number;
    snapDir?: string;
    cutoffMs?: number;
    runEpoch?: number;
    turnMeta?: { userText?: string; toolCallIds?: string[] };
    externalOverlap?: {
      claimedFileKeys?: ReadonlySet<string>;
      activePrimaryRoots?: ReadonlyArray<string>;
      bashCommands?: ReadonlyArray<string>;
    };
  }): Promise<TurnFileChangeSummary[] | null> {
    const gitPres = this.consumeGitPreRecords(params.snapDir, params.cutoffMs, params.runEpoch);
    const acpChanges = this.consumeAcpFileChanges(params.snapDir, params.startedAt, params.cutoffMs, params.runEpoch);
    if (gitPres.length === 0 && acpChanges.length === 0) {
      return null;
    }

    gitPres.sort((a, b) => a.capturedAt - b.capturedAt);
    const repoPreInfo = new Map<
      string,
      {
        repoRoot: string;
        headCommit: string | null;
        capturedAt: number;
        dirtyMap: Map<string, { status: string; relPath: string; origRelPath?: string; absPath: string; snapshot: CapturedFileSnapshot }>;
      }
    >();

    for (const pre of gitPres) {
      for (const repo of pre.repos || []) {
        const verifiedRepoRoot = verifyPinnedRoot(repo.repoRoot);
        if (!verifiedRepoRoot) continue;
        const repoKey = workspacePathKey(verifiedRepoRoot);
        if (repoPreInfo.has(repoKey)) continue;
        const dirtyMap = new Map<string, { status: string; relPath: string; origRelPath?: string; absPath: string; snapshot: CapturedFileSnapshot }>();
        for (const item of repo.dirtyFiles || []) {
          const target = this.confineAuthorizedPath(item.absPath);
          if (target) {
            dirtyMap.set(target.canonicalKey, { ...item, absPath: target.absPath });
          }
        }
        repoPreInfo.set(repoKey, {
          repoRoot: verifiedRepoRoot,
          headCommit: typeof repo.headCommit === "string" && repo.headCommit ? repo.headCommit : null,
          capturedAt: pre.capturedAt,
          dirtyMap
        });
      }
    }

    const roots = this.getAuthorizedRoots();
    const record = this.ensureTurn(params.turnId, params.startedAt, {
      userText: params.turnMeta?.userText,
      toolCallIds: params.turnMeta?.toolCallIds,
      tracked: true
    });
    let mutated = false;

    for (const change of acpChanges) {
      const target = this.confineAuthorizedPath(change.absPath);
      if (!target || !pathsEqual(change.absPath, target.absPath)) continue;
      const before = decodeCapturedSnapshot(change.before);
      const after = decodeCapturedSnapshot(change.after);
      if (snapshotsEqual(before, after)) continue;
      this.recordFileMutation(record, target, {
        toolName: change.toolName,
        before,
        after,
        capturedAt: change.completedAt,
        reviewOnly: true
      });
      mutated = true;
    }

    const primaryCwd = this.canonicalizeFolder(this.cwd);
    const externalClaimedKeys = params.externalOverlap?.claimedFileKeys;
    const activeExternalPrimaryRoots = (params.externalOverlap?.activePrimaryRoots ?? []).map((r) =>
      this.canonicalizeFolder(r)
    );
    const bashCommandsLower = (params.externalOverlap?.bashCommands ?? [])
      .filter((cmd): cmd is string => typeof cmd === "string" && cmd.length > 0)
      .map((cmd) => cmd.toLowerCase());

    for (const { repoRoot, headCommit: preHeadCommit, capturedAt: gitPreCapturedAt, dirtyMap } of repoPreInfo.values()) {
      // Layer 2 guard: if this repo is a secondary linked folder (not this session's own primary cwd repo)
      // AND another concurrent session owns a primary cwd inside this repo AND none of this turn's bash
      // commands even referenced this repo/folder name, skip passive git-status attribution to prevent
      // cross-session file leakage (explicit write/edit tool calls are already tracked directly).
      const isPrimaryRepo = pathsEqual(primaryCwd, repoRoot) || isPathInsideDir(repoRoot, primaryCwd);
      if (!isPrimaryRepo && activeExternalPrimaryRoots.length > 0) {
        const ownedByActiveSibling = activeExternalPrimaryRoots.some(
          (otherRoot) => pathsEqual(otherRoot, repoRoot) || isPathInsideDir(repoRoot, otherRoot)
        );
        if (ownedByActiveSibling) {
          const repoRootLower = repoRoot.toLowerCase();
          const repoBaseLower = basename(repoRoot).toLowerCase();
          const mentionedInBash = bashCommandsLower.some(
            (cmd) =>
              cmd.includes(repoRootLower) ||
              (repoBaseLower.length > 0 && cmd.includes(repoBaseLower))
          );
          if (!mentionedInBash) {
            continue;
          }
        }
      }

      const statusRes = await execFileText(
        "git",
        ["status", "--porcelain=v1", "-z", "-uall"],
        repoRoot,
        GIT_TIMEOUT_MS,
        4 * 1024 * 1024
      );
      if (!statusRes.ok) continue;

      const currentEntries = mergeGitPorcelainEntries(parseGitPorcelainZ(statusRes.stdout));
      const candidateEntries = [...currentEntries];
      const knownPaths = new Set(currentEntries.map((e) => e.path));

      // Check whether a commit happened inside bash during this turn so committed
      // changes don't disappear or lose their pre-turn HEAD baseline.
      const headNowRes = await execFileText(
        "git",
        ["rev-parse", "--verify", "HEAD"],
        repoRoot,
        GIT_TIMEOUT_MS,
        4096
      );
      const currentHead = headNowRes.ok && headNowRes.stdout.trim() ? headNowRes.stdout.trim() : null;
      if (currentHead && currentHead !== preHeadCommit) {
        if (preHeadCommit) {
          const commitDiffRes = await execFileText(
            "git",
            ["diff", "--name-status", "-z", preHeadCommit, currentHead],
            repoRoot,
            GIT_TIMEOUT_MS,
            4 * 1024 * 1024
          );
          if (commitDiffRes.ok) {
            for (const cItem of parseGitDiffNameStatusZ(commitDiffRes.stdout)) {
              if (!knownPaths.has(cItem.path)) {
                knownPaths.add(cItem.path);
                candidateEntries.push({
                  status: cItem.status,
                  statuses: [cItem.status],
                  hasTrackedStatus: true,
                  hasUntracked: false,
                  path: cItem.path,
                  ...(cItem.origPath ? { origPath: cItem.origPath } : {})
                });
              }
              if (cItem.origPath && !knownPaths.has(cItem.origPath)) {
                knownPaths.add(cItem.origPath);
                candidateEntries.push({
                  status: "D",
                  statuses: ["D"],
                  hasTrackedStatus: true,
                  hasUntracked: false,
                  path: cItem.origPath
                });
              }
            }
          }
        } else {
          const lsRes = await execFileText(
            "git",
            ["ls-tree", "-r", "--name-only", "-z", currentHead],
            repoRoot,
            GIT_TIMEOUT_MS,
            4 * 1024 * 1024
          );
          if (lsRes.ok) {
            for (const p of lsRes.stdout.split("\0").filter(Boolean)) {
              if (!knownPaths.has(p)) {
                knownPaths.add(p);
                candidateEntries.push({
                  status: "A",
                  statuses: ["A"],
                  hasTrackedStatus: true,
                  hasUntracked: false,
                  path: p
                });
              }
            }
          }
        }
      }

      const visitedKeys = new Set<string>();
      const effectiveHead = preHeadCommit ?? currentHead;

      const resolvePreTurnBaseline = async (
        targetKey: string,
        gitRelPath: string
      ): Promise<MaterializedSnapshot | null> => {
        const preDirty = dirtyMap.get(targetKey);
        if (preDirty) {
          return decodeCapturedSnapshot(preDirty.snapshot);
        }
        if (preHeadCommit) {
          const headBlob = await this.readGitBlob(repoRoot, preHeadCommit, gitRelPath);
          if (headBlob) return headBlob;
          return nonExistentSnapshot();
        }
        if (effectiveHead) {
          // Born repo where no preHeadCommit existed: files in initial commit did not exist before the turn.
          return nonExistentSnapshot();
        }
        return nonExistentSnapshot();
      };

      const processTarget = async (
        absPath: string,
        status: string,
        gitRelPath: string,
        origRelPath?: string
      ) => {
        // Never dereference symlinks reported by git status onto real target files.
        if (!isRegularNonSymlink(absPath)) return;
        if (!isWithinAuthorizedRoots(absPath, roots)) return;
        const target = this.confineAuthorizedPath(absPath);
        if (!target) return;
        visitedKeys.add(target.canonicalKey);

        const current = this.readDiskSnapshot(target.absPath);
        if (!current) return;

        const existing = record.files.get(target.canonicalKey);
        if (existing) {
          // P1 guard: if another concurrent session directly mutated this exact file during the
          // overlapping turn window, never overwrite this session's `after` snapshot with the
          // sibling's disk content (which would let revert silently clobber sibling edits).
          if (externalClaimedKeys?.has(target.canonicalKey)) {
            if (!existing.reviewOnly) {
              existing.reviewOnly = true;
              this.recomputeEntry(existing);
              mutated = true;
            }
            return;
          }
          let touchedExisting = false;
          if (!snapshotsEqual(existing.after, current)) {
            existing.after = current;
            existing.lastCapturedAt = Date.now();
            existing.reverted = false;
            existing.evicted = false;
            touchedExisting = true;
          }
          // If bash ran BEFORE the recorded edit/write, backfill the earlier pre-bash baseline.
          if (gitPreCapturedAt <= existing.firstCapturedAt) {
            const earlierBefore = await resolvePreTurnBaseline(target.canonicalKey, gitRelPath);
            if (earlierBefore) {
              existing.before = earlierBefore;
              existing.firstCapturedAt = gitPreCapturedAt;
              touchedExisting = true;
            }
          }
          if (touchedExisting) {
            mutated = true;
            if (this.recomputeEntry(existing) === "remove") {
              this.updateEntryWeight(existing, 0);
              record.files.delete(target.canonicalKey);
            }
          }
          return;
        }

        // Layer 1 guard: do not passively attribute a file that another concurrent session directly
        // modified via explicit write/edit/ACP tools during the overlapping turn window.
        if (externalClaimedKeys?.has(target.canonicalKey)) {
          return;
        }

        const preDirty = dirtyMap.get(target.canonicalKey);
        let before: MaterializedSnapshot | null = null;
        if (preDirty) {
          const decodedPre = decodeCapturedSnapshot(preDirty.snapshot);
          if (snapshotsEqual(decodedPre, current)) {
            return; // Untouched pre-existing dirty file: zero noise
          }
          before = decodedPre;
        } else {
          if (status.startsWith("R") && origRelPath) {
            const origAbs = resolve(repoRoot, origRelPath);
            if (!dirtyMap.has(workspacePathKey(origAbs))) {
              await processTarget(origAbs, "D ", origRelPath);
            }
          }
          before = await resolvePreTurnBaseline(target.canonicalKey, gitRelPath);
          if (!before && !current.existed) return;
          if (before && snapshotsEqual(before, current)) return;
        }

        const entry = this.createStoredEntry({
          target,
          source: "shell",
          before,
          after: current,
          firstCapturedAt: gitPreCapturedAt
        });
        if (this.recomputeEntry(entry) === "keep") {
          record.files.set(target.canonicalKey, entry);
          mutated = true;
        }
      };

      for (const item of candidateEntries) {
        await processTarget(resolve(repoRoot, item.path), item.status, item.path, item.origPath);
      }

      // Check pre-existing dirty/untracked files that disappeared from `git status`
      // (e.g., deleted or reverted via bash).
      for (const [key, preItem] of dirtyMap) {
        if (visitedKeys.has(key)) continue;
        if (!isRegularNonSymlink(preItem.absPath)) continue;
        const target = this.confineAuthorizedPath(preItem.absPath);
        if (!target) continue;
        const current = this.readDiskSnapshot(target.absPath);
        if (!current) continue;
        const decodedPre = decodeCapturedSnapshot(preItem.snapshot);

        const existing = record.files.get(key);
        if (existing) {
          if (externalClaimedKeys?.has(key)) {
            if (!existing.reviewOnly) {
              existing.reviewOnly = true;
              this.recomputeEntry(existing);
              mutated = true;
            }
            continue;
          }
          if (!snapshotsEqual(existing.after, current) || gitPreCapturedAt <= existing.firstCapturedAt) {
            existing.after = current;
            if (gitPreCapturedAt <= existing.firstCapturedAt) {
              existing.before = decodedPre;
              existing.firstCapturedAt = gitPreCapturedAt;
            }
            existing.reverted = false;
            existing.evicted = false;
            mutated = true;
            if (this.recomputeEntry(existing) === "remove") {
              this.updateEntryWeight(existing, 0);
              record.files.delete(key);
            }
          }
          continue;
        }

        if (snapshotsEqual(decodedPre, current)) continue;
        if (externalClaimedKeys?.has(key)) continue;
        const entry = this.createStoredEntry({
          target,
          source: "shell",
          before: decodedPre,
          after: current,
          firstCapturedAt: gitPreCapturedAt
        });
        if (this.recomputeEntry(entry) === "keep") {
          record.files.set(key, entry);
          mutated = true;
        }
      }
    }

    this.evictIfNeeded(params.turnId);
    if (record.files.size === 0) {
      return mutated ? [] : null;
    }
    return mutated ? this.buildSummaries(record) : null;
  }

  reviewGoal(turns: readonly {id:string; paths:(string | undefined)[]}[], paths: string[], partial: boolean) {
    const planned = new Set(paths.map(p=>this.confineAuthorizedPath(p)?.canonicalKey).filter(Boolean));
    const changes = new Map<string,ReviewInput>();
    const uncovered = new Set<string>();
    for (const turn of turns) {
      const record = this.turns.get(turn.id);
      // A single turn can contain both tracked project files and external edits.
      // Never read an external file or expose its name through the review dialog.
      for (const path of turn.paths) {
        const target = path && this.confineAuthorizedPath(path);
        if (!target) {
          uncovered.add(path || "");
          partial = true;
        } else if (!record?.files.has(target.canonicalKey)) {
          partial = true;
          if (!planned.has(target.canonicalKey)) uncovered.add(target.canonicalKey);
        }
      }
      if (!record) continue;
      for (const file of record.files.values()) {
        if (file.reverted) continue;
        if (changes.size >= 48 && !changes.has(file.canonicalKey)) { partial=true; continue; }
        const prior = changes.get(file.canonicalKey);
        const before = prior ? prior.before : file.before?.existed === false ? Buffer.alloc(0) : file.before?.bytes ?? null;
        const after = file.after?.bytes ?? null;
        if (before && after && before.equals(after)) { changes.delete(file.canonicalKey); continue; }
        changes.set(file.canonicalKey,{
          path:file.displayPath, before, after, planned:planned.has(file.canonicalKey),
          sensitive:isBlockedSecretFile(file.absPath)
        });
      }
    }
    const report = reviewChanges(changes.values(),partial);
    if (uncovered.size) {
      report.outside += uncovered.size;
      report.manual.push("未覆盖的计划外改动，请核对工作区和外部文件 · "+uncovered.size);
    }
    return report;
  }

  getTurnSummaries(turnId: string): TurnFileChangeSummary[] | undefined {
    const rec = this.turns.get(turnId);
    if (!rec) return undefined;
    if (rec.files.size === 0) return rec.tracked ? [] : undefined;
    return this.buildSummaries(rec);
  }

  /**
   * Unambiguously re-keys tracked turn records onto a rebuilt `Turn[]` sequence
   * (e.g. after compaction or `loadFromAgentMessages`). Ambiguous turns drop
   * revertible snapshots and degrade safely to read-only history.
   */
  rekeyTurns(turns: Turn[]): Map<string, TurnFileChangeSummary[]> {
    const out = new Map<string, TurnFileChangeSummary[]>();
    if (this.turns.size === 0) return out;

    const pool = new Map(this.turns);
    this.turns.clear();

    const turnToolSets = turns.map(
      (t) =>
        new Set(
          t.toolCalls
            .flatMap((c) => [c.toolCallId, ...(c.nestedCalls?.map((n) => n.toolCallId) ?? [])])
            .filter(Boolean)
        )
    );

    const dropRecord = (rec: StoredTurnRecord) => {
      for (const entry of rec.files.values()) {
        this.totalCachedBytes = Math.max(0, this.totalCachedBytes - entry.cachedBytes);
      }
    };

    const claimRecord = (turn: Turn, rec: StoredTurnRecord) => {
      pool.delete(rec.turnId);
      rec.turnId = turn.id;
      this.turns.set(turn.id, rec);
      out.set(turn.id, rec.files.size > 0 ? this.buildSummaries(rec) : []);
    };

    const candidateOverlapsTurn = (rec: StoredTurnRecord, toolSet: Set<string>): boolean => {
      if (rec.toolCallIds.size === 0 || toolSet.size === 0) return false;
      for (const cid of rec.toolCallIds) {
        if (toolSet.has(cid)) return true;
      }
      return false;
    };

    // Pass 1: strictly unambiguous 1-to-1 matching by toolCallId intersection.
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i]!;
      const toolSet = turnToolSets[i]!;
      if (toolSet.size === 0) continue;

      const matchingRecs: StoredTurnRecord[] = [];
      for (const rec of pool.values()) {
        if (candidateOverlapsTurn(rec, toolSet)) matchingRecs.push(rec);
      }
      if (matchingRecs.length !== 1) continue;
      const candidate = matchingRecs[0]!;

      let competingTurns = 0;
      for (let j = 0; j < turns.length; j++) {
        if (candidateOverlapsTurn(candidate, turnToolSets[j]!)) competingTurns++;
      }
      if (competingTurns === 1) {
        claimRecord(turn, candidate);
      }
    }

    // Pass 2: strictly unique 1-to-1 fallback ONLY for records without toolCallIds (exact prompt + 2s window).
    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i]!;
      if (this.turns.has(turn.id)) continue;

      const matches: StoredTurnRecord[] = [];
      for (const rec of pool.values()) {
        if (rec.toolCallIds.size > 0) continue;
        if (rec.userText !== undefined && rec.userText !== turn.userMessage.text) continue;
        if (Math.abs(rec.startedAt - turn.userMessage.timestamp) <= 2000) {
          matches.push(rec);
        }
      }
      if (matches.length !== 1) continue;
      const candidate = matches[0]!;

      let competingTurns = 0;
      for (const other of turns) {
        if (this.turns.has(other.id)) continue;
        if (candidate.userText !== undefined && candidate.userText !== other.userMessage.text) continue;
        if (Math.abs(candidate.startedAt - other.userMessage.timestamp) <= 2000) {
          competingTurns++;
        }
      }
      if (competingTurns === 1) {
        claimRecord(turn, candidate);
      }
    }

    for (const leftover of pool.values()) {
      dropRecord(leftover);
    }
    return out;
  }

  /**
   * Aggregates net per-file changes across chronological turns in the current session,
   * comparing the pre-first-edit baseline against the latest post-turn snapshot.
   */
  getSessionFileSummaries(orderedTurnIds: string[]): SessionFileChangeSummary[] {
    interface Acc {
      canonicalKey: string;
      firstEntry: StoredFileEntry;
      lastEntry: StoredFileEntry;
      lastTurnId: string;
      turnCount: number;
      lastOrderIdx: number;
      anyBinary: boolean;
      anyTooLarge: boolean;
      anyEvicted: boolean;
    }

    const byKey = new Map<string, Acc>();
    for (let i = 0; i < orderedTurnIds.length; i++) {
      const turnId = orderedTurnIds[i]!;
      const rec = this.turns.get(turnId);
      if (!rec) continue;
      for (const entry of rec.files.values()) {
        if (entry.reverted) continue;
        const existing = byKey.get(entry.canonicalKey);
        if (!existing) {
          byKey.set(entry.canonicalKey, {
            canonicalKey: entry.canonicalKey,
            firstEntry: entry,
            lastEntry: entry,
            lastTurnId: turnId,
            turnCount: 1,
            lastOrderIdx: i,
            anyBinary: entry.isBinary,
            anyTooLarge: entry.tooLarge,
            anyEvicted: entry.evicted
          });
        } else {
          existing.lastEntry = entry;
          existing.lastTurnId = turnId;
          existing.turnCount += 1;
          existing.lastOrderIdx = i;
          existing.anyBinary ||= entry.isBinary;
          existing.anyTooLarge ||= entry.tooLarge;
          existing.anyEvicted ||= entry.evicted;
        }
      }
    }

    const results: Array<{ orderIdx: number; summary: SessionFileChangeSummary }> = [];
    for (const acc of byKey.values()) {
      const { firstEntry, lastEntry } = acc;
      if (firstEntry.before && lastEntry.after && snapshotsEqual(firstEntry.before, lastEntry.after)) {
        continue;
      }

      if (acc.turnCount === 1) {
        results.push({
          orderIdx: acc.lastOrderIdx,
          summary: {
            path: lastEntry.displayPath,
            ...(lastEntry.folderId ? { folderId: lastEntry.folderId } : {}),
            ...(lastEntry.relPath ? { relPath: lastEntry.relPath } : {}),
            kind: lastEntry.kind,
            source: lastEntry.source,
            added: lastEntry.added,
            removed: lastEntry.removed,
            ...(lastEntry.statsUnavailable ? { statsUnavailable: true } : {}),
            ...(lastEntry.isBinary ? { isBinary: true } : {}),
            ...(lastEntry.tooLarge ? { tooLarge: true } : {}),
            revertible: lastEntry.revertible && !lastEntry.reverted,
            revision: lastEntry.revision,
            latestTurnId: acc.lastTurnId,
            turnCount: 1
          }
        });
        continue;
      }

      const netKind = deriveKind(firstEntry.before, lastEntry.after, firstEntry.source === "write" ? "write" : "edit");
      if (acc.anyBinary) {
        results.push({
          orderIdx: acc.lastOrderIdx,
          summary: {
            path: lastEntry.displayPath,
            ...(lastEntry.folderId ? { folderId: lastEntry.folderId } : {}),
            ...(lastEntry.relPath ? { relPath: lastEntry.relPath } : {}),
            kind: netKind,
            source: lastEntry.source,
            added: 0,
            removed: 0,
            isBinary: true,
            revertible: false,
            revision: lastEntry.revision,
            latestTurnId: acc.lastTurnId,
            turnCount: acc.turnCount
          }
        });
        continue;
      }

      if (!acc.anyTooLarge && !acc.anyEvicted && firstEntry.before && lastEntry.after) {
        const beforeText = firstEntry.before.existed ? firstEntry.before.bytes?.toString("utf8") ?? "" : null;
        const afterText = lastEntry.after.existed ? lastEntry.after.bytes?.toString("utf8") ?? "" : null;
        const computed = computeUnifiedDiff({
          displayPath: lastEntry.displayPath,
          beforeText,
          afterText
        });
        results.push({
          orderIdx: acc.lastOrderIdx,
          summary: {
            path: lastEntry.displayPath,
            ...(lastEntry.folderId ? { folderId: lastEntry.folderId } : {}),
            ...(lastEntry.relPath ? { relPath: lastEntry.relPath } : {}),
            kind: netKind,
            source: lastEntry.source,
            added: computed.added,
            removed: computed.removed,
            ...(computed.statsUnavailable ? { statsUnavailable: true } : {}),
            ...(computed.tooLarge ? { tooLarge: true } : {}),
            revertible: lastEntry.revertible && !lastEntry.reverted,
            revision: lastEntry.revision,
            latestTurnId: acc.lastTurnId,
            turnCount: acc.turnCount
          }
        });
        continue;
      }

      results.push({
        orderIdx: acc.lastOrderIdx,
        summary: {
          path: lastEntry.displayPath,
          ...(lastEntry.folderId ? { folderId: lastEntry.folderId } : {}),
          ...(lastEntry.relPath ? { relPath: lastEntry.relPath } : {}),
          kind: netKind,
          source: lastEntry.source,
          added: 0,
          removed: 0,
          statsUnavailable: true,
          ...(acc.anyTooLarge ? { tooLarge: true } : {}),
          revertible: false,
          revision: lastEntry.revision,
          latestTurnId: acc.lastTurnId,
          turnCount: acc.turnCount
        }
      });
    }

    results.sort((a, b) => b.orderIdx - a.orderIdx || a.summary.path.localeCompare(b.summary.path));
    return results.map((r) => r.summary);
  }

  /**
   * Computes the cumulative net diff across chronological turns for a single authorized file path.
   */
  async getSessionFileDiff(
    orderedTurnIds: string[],
    rawPath: string,
    hint?: { folderId?: string; relPath?: string },
    options?: { fullContext?: boolean }
  ): Promise<TurnFileDiffResponse | null> {
    const target = this.confineAuthorizedPath(rawPath, hint);
    if (!target) {
      throw new ForbiddenPathError("拒绝访问：文件路径超出当前授权项目目录");
    }
    if (isBlockedSecretFile(target.absPath)) {
      throw new ForbiddenPathError("拒绝访问：禁止查看认证凭据文件 auth.json / mcp-auth.json 差异");
    }

    const matches: Array<{ turnId: string; entry: StoredFileEntry }> = [];
    for (const turnId of orderedTurnIds) {
      const rec = this.turns.get(turnId);
      const entry = rec?.files.get(target.canonicalKey);
      if (entry && !entry.reverted) {
        matches.push({ turnId, entry });
      }
    }
    if (matches.length === 0) {
      return null;
    }
    if (matches.length === 1) {
      return this.getTurnFileDiff(matches[0]!.turnId, rawPath, hint, options);
    }

    const first = matches[0]!;
    const last = matches[matches.length - 1]!;
    const isGitRepo = await this.checkFolderIsGitRepo(target.folderRoot);
    const netKind = deriveKind(first.entry.before, last.entry.after, first.entry.source === "write" ? "write" : "edit");

    if (matches.some((m) => m.entry.isBinary)) {
      return this.buildDiffResponse(last.turnId, last.entry, isGitRepo, {
        kind: netKind,
        isBinary: true,
        added: 0,
        removed: 0,
        revertible: false,
        reverted: false,
        note: "二进制文件变更，不支持文本 Diff。"
      });
    }

    if (matches.some((m) => m.entry.evicted)) {
      return this.buildDiffResponse(last.turnId, last.entry, isGitRepo, {
        kind: netKind,
        tooLarge: last.entry.tooLarge,
        revertible: false,
        reverted: false,
        note: "该文件部分历史快照已超过会话缓存上限并释放，仅保留变更统计。"
      });
    }

    if (matches.some((m) => m.entry.tooLarge)) {
      return this.buildDiffResponse(last.turnId, last.entry, isGitRepo, {
        kind: netKind,
        tooLarge: true,
        revertible: false,
        reverted: false,
        note: "文件体积或变更规模超过单文件 Diff 上限（512 KB / 10,000 行），已跳过文本预览。"
      });
    }

    if (first.entry.before && last.entry.after) {
      const beforeText = redactFileTextForBrowser(
        target.absPath,
        first.entry.before.existed ? first.entry.before.bytes?.toString("utf8") ?? "" : null
      );
      const afterText = redactFileTextForBrowser(
        target.absPath,
        last.entry.after.existed ? last.entry.after.bytes?.toString("utf8") ?? "" : null
      );
      const computed = computeUnifiedDiff({
        displayPath: last.entry.displayPath,
        beforeText,
        afterText,
        ...(options?.fullContext ? { contextLines: 999_999 } : {})
      });
      return this.buildDiffResponse(last.turnId, last.entry, isGitRepo, {
        kind: netKind,
        tooLarge: computed.tooLarge,
        truncated: computed.truncated,
        diff: computed.diff,
        added: computed.added,
        removed: computed.removed,
        revertible: last.entry.revertible && !last.entry.reverted,
        reverted: false
      });
    }

    if (last.entry.fallbackDiff) {
      return this.buildDiffResponse(last.turnId, last.entry, isGitRepo, {
        kind: netKind,
        truncated: last.entry.fallbackDiffTruncated,
        fullContextUnavailable: true,
        diff: redactRawDiffForBrowser(target.absPath, last.entry.fallbackDiff),
        revertible: false,
        reverted: false,
        note: "展示最近一轮记录的写入/编辑内容。"
      });
    }

    return this.buildDiffResponse(last.turnId, last.entry, isGitRepo, {
      kind: netKind,
      revertible: false,
      reverted: false,
      note: "缺少改前快照，无法展示跨轮净文本差异。"
    });
  }

  /**
   * Assembles a bounded, redacted Markdown bundle of actual net diffs for all modified files in the session
   * so read-only `/review --session` reviews concrete changes rather than only filenames.
   */
  async buildSessionReviewBundle(
    orderedTurnIds: string[],
    sessionChanges: readonly TurnFileChangeSummary[],
    maxBytes = 64 * 1024
  ): Promise<string> {
    if (!sessionChanges.length) {
      return "当前会话尚无追踪到的文件改动。";
    }
    const parts: string[] = [];
    let usedBytes = 0;
    let omittedCount = 0;

    for (const item of sessionChanges) {
      let section = "";
      if (item.external || !item.folderId || !item.relPath) {
        section = `### ${item.path} (${item.kind})\n[项目外或未关联授权目录，仅作只读摘要；不可读取磁盘内容]`;
      } else {
        try {
          const diff = await this.getSessionFileDiff(orderedTurnIds, item.path, {
            folderId: item.folderId,
            relPath: item.relPath
          });
          if (diff?.diff) {
            section = `### ${item.path} (+${diff.added}/-${diff.removed})\n\`\`\`diff\n${diff.diff.trimEnd()}\n\`\`\``;
          } else {
            section = `### ${item.path} (${item.kind})\n[${diff?.note || "无文本差异预览（可能是二进制或超限文件）"}]`;
          }
        } catch (err) {
          section = `### ${item.path} (${item.kind})\n[不可读取差异：${err instanceof Error ? err.message : "受保护或不可访问"}]`;
        }
      }

      const sectionBytes = Buffer.byteLength(section, "utf8") + 2;
      if (usedBytes > 0 && usedBytes + sectionBytes > maxBytes) {
        omittedCount++;
        continue;
      }
      if (sectionBytes > maxBytes) {
        const clipped = Buffer.from(section, "utf8").subarray(0, Math.max(1024, maxBytes - 128)).toString("utf8");
        parts.push(`${clipped}\n... [单文件 Diff 超出审查上下文上限已截断]`);
        usedBytes = maxBytes;
        continue;
      }
      parts.push(section);
      usedBytes += sectionBytes;
    }

    if (omittedCount > 0) {
      parts.push(`... [另有 ${omittedCount} 个改动文件超出 64 KiB 上限；请结合 read/grep 工具按需查阅]`);
    }
    return parts.join("\n\n");
  }

  async checkFolderIsGitRepo(folderRoot: string): Promise<boolean> {
    const res = await execFileText("git", ["rev-parse", "--is-inside-work-tree"], folderRoot, GIT_TIMEOUT_MS, 4096);
    return res.ok && res.stdout.trim() === "true";
  }

  async getTurnFileDiff(
    turnId: string,
    rawPath: string,
    hint?: { folderId?: string; relPath?: string },
    options?: { fullContext?: boolean }
  ): Promise<TurnFileDiffResponse | null> {
    const target = this.confineAuthorizedPath(rawPath, hint);
    if (!target) {
      throw new ForbiddenPathError("拒绝访问：文件路径超出当前授权项目目录");
    }
    if (isBlockedSecretFile(target.absPath)) {
      throw new ForbiddenPathError("拒绝访问：禁止查看认证凭据文件 auth.json / mcp-auth.json 差异");
    }

    const record = this.turns.get(turnId);
    const entry = record?.files.get(target.canonicalKey);
    if (!entry) {
      return null;
    }

    const isGitRepo = await this.checkFolderIsGitRepo(target.folderRoot);

    if (entry.isBinary) {
      return this.buildDiffResponse(turnId, entry, isGitRepo, {
        isBinary: true,
        added: 0,
        removed: 0,
        revertible: false,
        note: "二进制文件变更，不支持文本 Diff。"
      });
    }

    if (entry.evicted) {
      return this.buildDiffResponse(turnId, entry, isGitRepo, {
        tooLarge: entry.tooLarge,
        revertible: false,
        note: "该文件快照已超过会话缓存上限并释放，仅保留变更统计。"
      });
    }

    if (entry.tooLarge) {
      return this.buildDiffResponse(turnId, entry, isGitRepo, {
        tooLarge: true,
        note: "文件体积或变更规模超过单文件 Diff 上限（512 KB / 10,000 行），已跳过文本预览。"
      });
    }

    if (entry.before && entry.after) {
      const beforeText = redactFileTextForBrowser(
        target.absPath,
        entry.before.existed ? entry.before.bytes?.toString("utf8") ?? "" : null
      );
      const afterText = redactFileTextForBrowser(
        target.absPath,
        entry.after.existed ? entry.after.bytes?.toString("utf8") ?? "" : null
      );
      const computed = computeUnifiedDiff({
        displayPath: entry.displayPath,
        beforeText,
        afterText,
        ...(options?.fullContext ? { contextLines: 999_999 } : {})
      });
      return this.buildDiffResponse(turnId, entry, isGitRepo, {
        tooLarge: computed.tooLarge,
        truncated: computed.truncated,
        diff: computed.diff,
        added: computed.added,
        removed: computed.removed,
        ...(entry.reverted ? { note: "本轮改动已撤销。" } : undefined)
      });
    }

    if (entry.fallbackDiff) {
      return this.buildDiffResponse(turnId, entry, isGitRepo, {
        truncated: entry.fallbackDiffTruncated,
        fullContextUnavailable: true,
        diff: redactRawDiffForBrowser(target.absPath, entry.fallbackDiff),
        revertible: false
      });
    }

    return this.buildDiffResponse(turnId, entry, isGitRepo, {
      revertible: false,
      note: "缺少改前快照，无法展示本轮文本差异。"
    });
  }

  revertTurnFiles(
    turnId: string,
    selector?: string | TurnRevertSelector,
    legacyHint?: { folderId?: string; relPath?: string }
  ): TurnRevertResponse {
    const roots = this.getAuthorizedRoots();
    let singleTarget: ConfinedTarget | null = null;
    if (typeof selector === "string") {
      singleTarget = this.confineAuthorizedPath(selector, legacyHint);
      if (!singleTarget) {
        throw new ForbiddenPathError("拒绝撤销：目标路径超出当前授权项目目录");
      }
    } else if (selector !== undefined) {
      const hint = selector.folderId && selector.relPath
        ? { folderId: selector.folderId, relPath: selector.relPath }
        : undefined;
      singleTarget = this.confineAuthorizedPath(selector.rawPath ?? "", hint);
      if (!singleTarget) {
        throw new ForbiddenPathError("拒绝撤销：目标路径超出当前授权项目目录");
      }
    }

    const record = this.turns.get(turnId);
    if (!record || record.files.size === 0) {
      return { turnId, revertedPaths: [], conflicts: [], outcomes: [], fileChanges: [] };
    }

    const targets: StoredFileEntry[] = [];
    if (singleTarget) {
      const found = record.files.get(singleTarget.canonicalKey);
      if (found) targets.push(found);
    } else {
      targets.push(...record.files.values());
    }

    // Phase 1: Preflight authorization, symlink checks, and conflict detection for ALL targets before any disk write.
    const revertedPaths: string[] = [];
    const conflicts: TurnRevertFileOutcome[] = [];
    const outcomes: TurnRevertFileOutcome[] = [];
    const readyToWrite: Array<{ entry: StoredFileEntry }> = [];

    for (const entry of targets) {
      if (!isWithinAuthorizedRoots(entry.absPath, roots)) {
        throw new ForbiddenPathError("拒绝撤销：目标路径超出当前授权项目目录");
      }
      if (entry.reverted) {
        outcomes.push({ path: entry.displayPath, status: "skipped", message: "该文件已撤销。" });
        continue;
      }
      if (!entry.revertible || !entry.before || !entry.after || entry.before.tooLarge || entry.before.isBinary) {
        outcomes.push({
          path: entry.displayPath,
          status: "skipped",
          message: "该变更无法自动撤销。"
        });
        continue;
      }

      let existingLstat = null;
      try {
        existingLstat = lstatSync(entry.absPath);
      } catch (err) {
        if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
          outcomes.push({ path: entry.displayPath, status: "error", message: "无法检查目标文件状态。" });
          continue;
        }
      }
      if (existingLstat?.isSymbolicLink()) {
        throw new ForbiddenPathError("拒绝撤销：禁止通过符号链接修改或删除文件");
      }

      const current = this.readDiskSnapshot(entry.absPath);
      if (!current) {
        throw new ForbiddenPathError("拒绝撤销：目标路径处于未授权目录或符号链接之外");
      }

      if (!snapshotsEqual(entry.after, current)) {
        const conflict: TurnRevertFileOutcome = {
          path: entry.displayPath,
          status: "conflict",
          message: "该文件在本轮结束后已被进一步修改，为防止覆盖后续改动，已取消自动撤销。"
        };
        conflicts.push(conflict);
        outcomes.push(conflict);
        continue;
      }

      readyToWrite.push({ entry });
    }

    // Phase 2: Execute validated reverts with atomic same-directory replacement & mode preservation.
    for (const { entry } of readyToWrite) {
      if (!isWithinAuthorizedRoots(entry.absPath, roots)) {
        throw new ForbiddenPathError("拒绝撤销：目标路径超出当前授权项目目录");
      }

      let latestLstat = null;
      try {
        latestLstat = lstatSync(entry.absPath);
      } catch (err) {
        if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
          outcomes.push({ path: entry.displayPath, status: "error", message: "无法复核目标文件状态。" });
          continue;
        }
      }
      if (latestLstat?.isSymbolicLink()) {
        throw new ForbiddenPathError("拒绝撤销：禁止通过符号链接修改或删除文件");
      }
      const latestSnap = this.readDiskSnapshot(entry.absPath);
      if (!latestSnap) {
        throw new ForbiddenPathError("拒绝撤销：目标路径处于未授权目录或符号链接之外");
      }
      if (!snapshotsEqual(entry.after, latestSnap)) {
        const conflict: TurnRevertFileOutcome = {
          path: entry.displayPath,
          status: "conflict",
          message: "该文件在本轮结束后已被进一步修改，为防止覆盖后续改动，已取消自动撤销。"
        };
        conflicts.push(conflict);
        outcomes.push(conflict);
        continue;
      }

      try {
        if (!entry.before!.existed) {
          if (latestLstat?.isFile()) {
            unlinkSync(entry.absPath);
          }
        } else {
          mkdirSync(resolve(entry.absPath, ".."), { recursive: true });
          if (!isWithinAuthorizedRoots(entry.absPath, roots)) {
            throw new ForbiddenPathError("拒绝撤销：父目录或符号链接超出项目授权范围");
          }
          try {
            if (lstatSync(entry.absPath).isSymbolicLink()) {
              throw new ForbiddenPathError("拒绝撤销：目标路径为符号链接");
            }
          } catch (err) {
            if (err instanceof ForbiddenPathError) throw err;
          }
          writeTempAndReplaceAtomic(
            entry.absPath,
            entry.before!.bytes ?? Buffer.alloc(0),
            entry.before!.mode
          );
        }

        entry.reverted = true;
        entry.revertible = false;
        entry.revision += 1;
        revertedPaths.push(entry.displayPath);
        outcomes.push({ path: entry.displayPath, status: "reverted" });
      } catch (err) {
        if (err instanceof ForbiddenPathError) throw err;
        outcomes.push({
          path: entry.displayPath,
          status: "error",
          message: err instanceof Error ? err.message : "恢复文件失败。"
        });
      }
    }

    return {
      turnId,
      revertedPaths,
      conflicts,
      outcomes,
      fileChanges: this.buildSummaries(record)
    };
  }

  hasTurnRecord(turnId: string): boolean {
    return this.turns.has(turnId);
  }

  /**
   * §7.2 Phase 1: All-or-nothing preflight across a contiguous tail of turns (`T_k .. T_n`).
   * Validates 100% of touched files (authorization, symlink guard, snapshot integrity, inter-turn continuity,
   * and exact disk match) BEFORE mutating a single byte on disk.
   */
  preflightAtomicTailRevert(tailTurnIds: string[]): AtomicTailPreflightResult {
    const roots = this.getAuthorizedRoots();
    const blockers: CheckpointBlocker[] = [];
    const grouped = new Map<string, StoredFileEntry[]>();

    for (const turnId of tailTurnIds) {
      const record = this.turns.get(turnId);
      if (!record) continue;
      for (const [key, entry] of record.files.entries()) {
        const list = grouped.get(key) ?? [];
        list.push(entry);
        grouped.set(key, list);
      }
    }

    const planItems: AtomicTailFilePlanItem[] = [];
    const plannedFiles: CheckpointFilePlanSummary[] = [];

    for (const [canonicalKey, chain] of grouped.entries()) {
      const activeChain = chain.filter((e) => !e.reverted);
      if (activeChain.length === 0) continue;

      const first = activeChain[0]!;
      const last = activeChain[activeChain.length - 1]!;
      if (!isWithinAuthorizedRoots(last.absPath, roots)) {
        blockers.push({
          code: "outside_project",
          path: last.displayPath,
          message: `文件 ${last.displayPath} 超出当前授权项目目录，拒绝原子回退。`
        });
        continue;
      }

      const unrevertibleEntry = activeChain.find(
        (e) => !e.revertible || !e.before || !e.after || e.before.tooLarge || e.before.isBinary
      );
      if (unrevertibleEntry || !first.before || !last.after) {
        blockers.push({
          code: "missing_snapshot",
          path: last.displayPath,
          message: `文件 ${last.displayPath} 不具备自动撤销条件，已阻止联合回退。`
        });
        continue;
      }

      // Verify strict continuity between consecutive turns so manual inter-turn edits are NEVER silently wiped
      let interTurnBroken = false;
      for (let idx = 0; idx < activeChain.length - 1; idx++) {
        const prevEntry = activeChain[idx]!;
        const nextEntry = activeChain[idx + 1]!;
        if (!prevEntry.after || !nextEntry.before || !snapshotsEqual(prevEntry.after, nextEntry.before)) {
          interTurnBroken = true;
          break;
        }
      }
      if (interTurnBroken) {
        blockers.push({
          code: "file_conflict",
          path: last.displayPath,
          message: `文件 ${last.displayPath} 在待回退轮次间的快照不连续，已阻止联合回退以保护现有改动。`
        });
        continue;
      }

      let existingLstat = null;
      try {
        existingLstat = lstatSync(last.absPath);
      } catch (err) {
        if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
          blockers.push({
            code: "file_conflict",
            path: last.displayPath,
            message: `无法检查文件 ${last.displayPath} 的磁盘状态。`
          });
          continue;
        }
      }
      if (existingLstat?.isSymbolicLink()) {
        blockers.push({
          code: "symlink",
          path: last.displayPath,
          message: `文件 ${last.displayPath} 是符号链接，禁止原子覆盖或删除。`
        });
        continue;
      }

      const current = this.readDiskSnapshot(last.absPath);
      if (!current) {
        blockers.push({
          code: "outside_project",
          path: last.displayPath,
          message: `文件 ${last.displayPath} 解析路径越界，拒绝原子回退。`
        });
        continue;
      }

      if (!snapshotsEqual(last.after, current)) {
        blockers.push({
          code: "file_conflict",
          path: last.displayPath,
          message: `文件 ${last.displayPath} 在目标轮次之后已被外部或后续操作修改，已阻止回退以防覆盖改动。`
        });
        continue;
      }

      const action: "restore" | "delete" = first.before.existed ? "restore" : "delete";
      planItems.push({
        canonicalKey,
        absPath: last.absPath,
        displayPath: last.displayPath,
        action,
        turnCount: activeChain.length,
        targetBefore: first.before,
        expectedAfter: last.after,
        backupCurrent: current,
        entries: activeChain
      });
      plannedFiles.push({
        path: last.displayPath,
        action,
        turnCount: activeChain.length
      });
    }

    return {
      ok: blockers.length === 0,
      plannedFiles,
      blockers,
      planItems
    };
  }

  /**
   * §7.2 Phase 2: Writes a crash-recovery journal, re-verifies 100% of file fingerprints,
   * and applies every rollback atomically with immediate rollback compensation on any write error.
   */
  applyAtomicTailPlan(
    planItems: AtomicTailFilePlanItem[],
    meta: {
      journalDir?: string;
      sessionKey: string;
      originalLeafId: string | null;
      targetLeafId: string | null;
    }
  ): AtomicTailApplyResult {
    const roots = this.getAuthorizedRoots();
    const checkpointId = crypto.randomUUID();
    let journalPath: string | undefined;

    if (meta.journalDir && planItems.length > 0) {
      mkdirSync(meta.journalDir, { recursive: true, mode: 0o700 });
      journalPath = join(meta.journalDir, `${checkpointId}.json`);
      writeAtomicSecure(
        journalPath,
        JSON.stringify(
          {
            version: 1,
            status: "applying",
            checkpointId,
            sessionKey: meta.sessionKey,
            originalLeafId: meta.originalLeafId,
            targetLeafId: meta.targetLeafId,
            createdAt: Date.now(),
            files: planItems.map((item) => ({
              absPath: item.absPath,
              displayPath: item.displayPath,
              action: item.action,
              backupExisted: item.backupCurrent.existed,
              backupMode: item.backupCurrent.mode,
              backupBase64: item.backupCurrent.bytes ? item.backupCurrent.bytes.toString("base64") : null
            }))
          },
          null,
          2
        )
      );
    }

    // Re-verify 100% of targets BEFORE mutating the first byte on disk
    for (const item of planItems) {
      if (!isWithinAuthorizedRoots(item.absPath, roots)) {
        if (journalPath) try { unlinkSync(journalPath); } catch {}
        throw new ForbiddenPathError(`拒绝原子回退：${item.displayPath} 超出当前授权目录。`);
      }
      let st = null;
      try {
        st = lstatSync(item.absPath);
      } catch (err) {
        if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
          if (journalPath) try { unlinkSync(journalPath); } catch {}
          throw new Error(`无法复核文件状态：${item.displayPath}`);
        }
      }
      if (st?.isSymbolicLink()) {
        if (journalPath) try { unlinkSync(journalPath); } catch {}
        throw new ForbiddenPathError(`拒绝原子回退：${item.displayPath} 为符号链接。`);
      }
      const latest = this.readDiskSnapshot(item.absPath);
      if (!latest || !snapshotsEqual(item.expectedAfter, latest)) {
        if (journalPath) try { unlinkSync(journalPath); } catch {}
        throw new FileConflictError(`文件 ${item.displayPath} 在执行前发生变化，已取消全部原子回退（零文件被修改）。`);
      }
    }

    const mutatedItems: AtomicTailFilePlanItem[] = [];
    const revertedPaths: string[] = [];

    try {
      for (const item of planItems) {
        if (!item.targetBefore.existed) {
          try {
            if (lstatSync(item.absPath).isFile()) {
              unlinkSync(item.absPath);
            }
          } catch (err) {
            if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
              throw err;
            }
          }
        } else {
          if (!isWithinAuthorizedRoots(item.absPath, roots)) {
            throw new ForbiddenPathError(`拒绝原子回退：${item.displayPath} 路径越界。`);
          }
          const parentDir = resolve(item.absPath, "..");
          if (!roots.some((r) => pathsEqual(r, parentDir))) {
            if (!isWithinAuthorizedRoots(parentDir, roots)) {
              throw new ForbiddenPathError(`拒绝原子回退：${item.displayPath} 父目录越界。`);
            }
            mkdirSync(parentDir, { recursive: true });
          }
          if (!isWithinAuthorizedRoots(item.absPath, roots)) {
            throw new ForbiddenPathError(`拒绝原子回退：${item.displayPath} 父目录越界。`);
          }
          writeTempAndReplaceAtomic(
            item.absPath,
            item.targetBefore.bytes ?? Buffer.alloc(0),
            item.targetBefore.mode
          );
        }
        mutatedItems.push(item);
        revertedPaths.push(item.displayPath);
      }
    } catch (err) {
      const recovery = this.compensateAtomicTailPlan(mutatedItems, journalPath);
      if (mutatedItems.length === 0) throw err;
      const error = err instanceof Error ? err : new Error(String(err));
      error.message += recovery.ok
        ? "；已自动补偿恢复全部磁盘文件。"
        : `；部分文件补偿失败${journalPath ? "（请检查恢复日志）" : ""}：${recovery.failedPaths.join(", ")}`;
      throw error;
    }

    return {
      checkpointId,
      journalPath,
      mutatedItems,
      revertedPaths
    };
  }

  /**
   * Restores all files mutated by Phase 2 back to their exact pre-rollback backup state.
   */
  compensateAtomicTailPlan(
    mutatedItems: AtomicTailFilePlanItem[],
    journalPath?: string
  ): { ok: boolean; failedPaths: string[] } {
    const roots = this.getAuthorizedRoots();
    const failedPaths: string[] = [];
    for (let i = mutatedItems.length - 1; i >= 0; i--) {
      const item = mutatedItems[i]!;
      try {
        if (!isWithinAuthorizedRoots(item.absPath, roots)) {
          failedPaths.push(item.displayPath);
          continue;
        }
        try {
          if (lstatSync(item.absPath).isSymbolicLink()) {
            failedPaths.push(item.displayPath);
            continue;
          }
        } catch (err) {
          if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
            throw err;
          }
        }
        if (!item.backupCurrent.existed) {
          try {
            if (lstatSync(item.absPath).isFile()) unlinkSync(item.absPath);
          } catch (err) {
            if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
              throw err;
            }
          }
        } else {
          const parentDir = resolve(item.absPath, "..");
          if (!roots.some((r) => pathsEqual(r, parentDir))) {
            if (!isWithinAuthorizedRoots(parentDir, roots)) {
              failedPaths.push(item.displayPath);
              continue;
            }
            mkdirSync(parentDir, { recursive: true });
          }
          writeTempAndReplaceAtomic(
            item.absPath,
            item.backupCurrent.bytes ?? Buffer.alloc(0),
            item.backupCurrent.mode
          );
        }
      } catch {
        failedPaths.push(item.displayPath);
      }
    }

    if (journalPath) {
      if (failedPaths.length === 0) {
        try { unlinkSync(journalPath); } catch {}
      } else {
        try {
          const prev = JSON.parse(readFileSync(journalPath, "utf8")) as Record<string, unknown>;
          writeAtomicSecure(
            journalPath,
            JSON.stringify({ ...prev, status: "compensation_failed", failedPaths, updatedAt: Date.now() }, null, 2)
          );
        } catch {
          // Leave original journal intact for manual recovery
        }
      }
    }
    return { ok: failedPaths.length === 0, failedPaths };
  }

  commitAtomicTailPlan(planItems: AtomicTailFilePlanItem[], journalPath?: string): void {
    for (const item of planItems) {
      for (const entry of item.entries) {
        entry.reverted = true;
        entry.revertible = false;
        entry.revision += 1;
      }
    }
    if (journalPath) {
      try { unlinkSync(journalPath); } catch {}
    }
  }

  clear(): void {
    this.turns.clear();
    this.totalCachedBytes = 0;
  }
}

interface PersistedCheckpointJournalFile {
  version?: number;
  status?: string;
  checkpointId?: string;
  files?: Array<{
    absPath?: string;
    displayPath?: string;
    backupExisted?: boolean;
    backupMode?: number;
    backupBase64?: string | null;
  }>;
}

/**
 * Startup crash recovery for interrupted §7.2 Checkpoint journals.
 * Any `status === "applying"` journal means the daemon crashed before `navigateTree` committed;
 * this safely compensates disk files back to their pre-rollback backup within authorized roots
 * and removes the journal so raw backups are never orphaned on disk.
 */
export function reconcileInterruptedCheckpointJournals(
  journalDir: string,
  authorizedRoots: string[]
): { recovered: number; failed: number } {
  let recovered = 0;
  let failed = 0;
  let entries: string[];
  try {
    entries = readdirSync(journalDir).filter((name) => name.endsWith(".json"));
  } catch {
    return { recovered, failed };
  }

  for (const name of entries) {
    const journalPath = join(journalDir, name);
    let parsed: PersistedCheckpointJournalFile;
    try {
      parsed = JSON.parse(readFileSync(journalPath, "utf8")) as PersistedCheckpointJournalFile;
    } catch {
      continue;
    }
    if (parsed.status !== "applying" || !Array.isArray(parsed.files)) {
      continue;
    }

    const failedPaths: string[] = [];
    for (let i = parsed.files.length - 1; i >= 0; i--) {
      const f = parsed.files[i];
      if (!f?.absPath) continue;
      const absPath = resolve(f.absPath);
      const displayPath = f.displayPath || basename(absPath);
      try {
        if (!isWithinAuthorizedRoots(absPath, authorizedRoots)) {
          failedPaths.push(displayPath);
          continue;
        }
        try {
          if (lstatSync(absPath).isSymbolicLink()) {
            failedPaths.push(displayPath);
            continue;
          }
        } catch (err) {
          if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
            throw err;
          }
        }
        if (!f.backupExisted) {
          try {
            if (lstatSync(absPath).isFile()) unlinkSync(absPath);
          } catch (err) {
            if (!(err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")) {
              throw err;
            }
          }
        } else {
          const parentDir = resolve(absPath, "..");
          if (!authorizedRoots.some((r) => pathsEqual(r, parentDir))) {
            if (!isWithinAuthorizedRoots(parentDir, authorizedRoots)) {
              failedPaths.push(displayPath);
              continue;
            }
            mkdirSync(parentDir, { recursive: true });
          }
          const bytes = typeof f.backupBase64 === "string" ? Buffer.from(f.backupBase64, "base64") : Buffer.alloc(0);
          writeTempAndReplaceAtomic(absPath, bytes, typeof f.backupMode === "number" ? f.backupMode : undefined);
        }
      } catch {
        failedPaths.push(displayPath);
      }
    }

    if (failedPaths.length === 0) {
      try { unlinkSync(journalPath); } catch {}
      recovered += 1;
    } else {
      failed += 1;
      try {
        writeAtomicSecure(
          journalPath,
          JSON.stringify(
            {
              version: parsed.version ?? 1,
              status: "recovery_failed",
              checkpointId: parsed.checkpointId,
              failedPaths,
              updatedAt: Date.now()
            },
            null,
            2
          )
        );
      } catch {
        // Ignore write error during best-effort startup recovery
      }
    }
  }

  return { recovered, failed };
}
