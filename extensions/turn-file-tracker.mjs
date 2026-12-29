import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readlinkSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_GIT_PRE_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_GIT_PRE_FILES = 200;
export const GIT_TIMEOUT_MS = process.platform === "win32" ? 5000 : 2500;
export const AUTHORIZED_ROOTS_FILE = "authorized-roots.json";
export const ACP_FILE_CHANGES_ENTRY = "pi-studio:acp-file-changes";
const MAX_ACP_FILE_CALLS = 200;
const MAX_ACP_SNAPSHOT_BYTES = 8 * 1024 * 1024;

function normalizeCompare(p) {
  let out = process.platform === "win32" ? p.replaceAll("\\", "/") : p;
  const unc = out.startsWith("//");
  out = out.replace(/\/{2,}/g, "/");
  if (unc) out = "/" + out;
  if (out.length > 1 && out.endsWith("/") && !/^[A-Za-z]:\/$/.test(out)) out = out.slice(0, -1);
  return process.platform === "win32" ? out.toLowerCase() : out;
}

function isInsideStrict(rootReal, candidate) {
  const r = normalizeCompare(rootReal);
  const c = normalizeCompare(candidate);
  if (c === r) return false;
  const prefix = r.endsWith("/") ? r : r + "/";
  return c.startsWith(prefix);
}

function windowsShellPath(raw) {
  if (raw.includes("\\")) return raw;
  return raw.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i, (_, drive, rest) =>
    `${drive.toUpperCase()}:/${rest ?? ""}`
  );
}

function canonicalizeRoots(authorizedRoots) {
  const out = [];
  const seen = new Set();
  for (const raw of authorizedRoots || []) {
    if (!raw || typeof raw !== "string") continue;
    let real;
    try {
      real = realpathSync.native(raw);
    } catch {
      real = resolve(raw);
    }
    const key = normalizeCompare(real);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(real);
    }
  }
  return out;
}

/**
 * Verifies a previously pinned canonical authorized root has not been replaced
 * with or redirected through a symbolic link.
 */
export function verifyPinnedRoot(pinnedCanonicalPath) {
  if (!pinnedCanonicalPath || typeof pinnedCanonicalPath !== "string" || pinnedCanonicalPath.includes("\0")) {
    return null;
  }
  const resolved = resolve(pinnedCanonicalPath);
  let st;
  try {
    st = lstatSync(resolved);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return null;
  try {
    const real = realpathSync.native(resolved);
    return normalizeCompare(real) === normalizeCompare(resolved) ? real : null;
  } catch {
    return null;
  }
}

/**
 * Resolves `absPath` (existing or not-yet-existing) to its canonical path only if
 * its deepest existing ancestor resolves cleanly without broken symlinks escaping roots.
 * Returns `null` on broken-symlink ancestors or invalid paths.
 */
export function resolveCanonicalWithinRoots(absPath, authorizedRoots) {
  if (!absPath || typeof absPath !== "string" || absPath.includes("\0")) return null;
  const roots = canonicalizeRoots(authorizedRoots);
  if (roots.length === 0) return null;

  const resolved = resolve(absPath);
  let stat = null;
  try {
    stat = lstatSync(resolved);
  } catch (err) {
    if (!(err && typeof err === "object" && "code" in err && err.code === "ENOENT")) {
      return null;
    }
  }

  if (stat) {
    if (stat.isSymbolicLink()) {
      let symTarget;
      try {
        symTarget = realpathSync.native(resolved);
      } catch {
        try {
          const rawLink = readlinkSync(resolved);
          const linkAbs = isAbsolute(rawLink) ? resolve(rawLink) : resolve(dirname(resolved), rawLink);
          if (!roots.some((root) => isInsideStrict(root, linkAbs))) return null;
          return null;
        } catch {
          return null;
        }
      }
      if (!roots.some((root) => isInsideStrict(root, symTarget))) return null;
    }
    try {
      const targetReal = realpathSync.native(resolved);
      if (!roots.some((root) => isInsideStrict(root, targetReal))) return null;
      const parentReal = realpathSync.native(dirname(resolved));
      if (!roots.some((root) => normalizeCompare(root) === normalizeCompare(parentReal) || isInsideStrict(root, parentReal))) {
        return null;
      }
      return targetReal;
    } catch {
      return null;
    }
  }

  // Target does not exist yet: walk up ONLY while lstat returns ENOENT.
  let cursor = dirname(resolved);
  const tail = [basename(resolved)];
  while (true) {
    let cStat = null;
    try {
      cStat = lstatSync(cursor);
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        const next = dirname(cursor);
        if (next === cursor) return null;
        tail.push(basename(cursor));
        cursor = next;
        continue;
      }
      return null;
    }

    // Existing ancestor found (including broken symlinks): realpath MUST succeed!
    let realAncestor;
    try {
      realAncestor = realpathSync.native(cursor);
    } catch {
      return null;
    }
    if (cStat.isSymbolicLink()) {
      if (!roots.some((root) => normalizeCompare(root) === normalizeCompare(realAncestor) || isInsideStrict(root, realAncestor))) {
        return null;
      }
    }
    const projected = join(realAncestor, ...tail.slice().reverse());
    return roots.some((root) => isInsideStrict(root, projected)) ? projected : null;
  }
}

export function isWithinAuthorizedRoots(absPath, authorizedRoots) {
  return resolveCanonicalWithinRoots(absPath, authorizedRoots) !== null;
}

/**
 * Pi 1.11+ literal path normalization: preserves leading `@` and Unicode spaces,
 * expanding only `~`, `file://` URLs, and Windows shell drive prefixes.
 */
export function resolveLiteralToolPathArg(rawPath) {
  if (typeof rawPath !== "string" || !rawPath) return "";
  let cleaned = rawPath;
  if (process.platform === "win32") {
    cleaned = windowsShellPath(cleaned);
  }
  if (cleaned === "~") return homedir();
  if (cleaned.startsWith("~/") || (process.platform === "win32" && cleaned.startsWith("~\\"))) {
    return join(homedir(), cleaned.slice(2));
  }
  if (cleaned.startsWith("file://")) {
    try {
      return fileURLToPath(cleaned);
    } catch {
      return "";
    }
  }
  return cleaned;
}

export function cleanToolPathArg(rawPath) {
  if (typeof rawPath !== "string") return "";
  const cleaned = rawPath.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").trim().replace(/^@/, "");
  if (!cleaned) return "";
  if (cleaned === "~") return homedir();
  if (cleaned.startsWith("~/") || (process.platform === "win32" && cleaned.startsWith("~\\"))) {
    return join(homedir(), cleaned.slice(2));
  }
  if (cleaned.startsWith("file://")) {
    try {
      return fileURLToPath(cleaned);
    } catch {
      return "";
    }
  }
  return process.platform === "win32" ? windowsShellPath(cleaned) : cleaned;
}

function pathExistsOnDisk(absPath) {
  try {
    lstatSync(absPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a tool file argument across both Pi 1.11+ (literal `@` and Unicode spaces)
 * and Pi 1.0–1.10 (stripped `@` and ASCII-normalized spaces). An existing literal entry
 * always wins; for new files, `preferLiteral` follows Pi 1.11+ semantics.
 */
export function resolveToolPathArg(rawPath, cwd, { preferLiteral = false, toolName } = {}) {
  if (typeof rawPath !== "string" || !rawPath) return "";
  const literal = resolveLiteralToolPathArg(rawPath);
  const legacy = cleanToolPathArg(rawPath);
  if (!literal) return legacy;
  if (!legacy || literal === legacy) return literal;
  const baseCwd = cwd || process.cwd();
  if (pathExistsOnDisk(resolve(baseCwd, literal))) return literal;
  if (toolName !== "write" && pathExistsOnDisk(resolve(baseCwd, legacy))) return legacy;
  return preferLiteral ? literal : legacy;
}

// Keep only the Git base and dirty bit. Status output can contain private filenames.
export async function currentCheckBase(cwd) {
  try {
    const {stdout} = await promisify(execFile)("git", ["--no-optional-locks","status","--porcelain=v2","--branch","-z","-unormal","--","."],
      {cwd, timeout:750, maxBuffer:256*1024, windowsHide:true, encoding:"utf8"});
    const head = /^# branch\.oid ([0-9a-f]{40}|[0-9a-f]{64})\x00/.exec(stdout)?.[1];
    if (head) return {head,dirty:stdout.split("\0").some(row => row && !row.startsWith("# "))};
  } catch { /* Git evidence is optional. */ }
}

export async function captureCheckBase(snapDir, cwd, runEpoch, id, command) {
  if (!snapDir || !id || typeof command !== "string" ||
      !/^(?:(?:npx|pnpm exec|bunx) )?(?:vitest|jest|pytest|python3? -m (?:pytest|unittest)|go test|cargo test|node --test|(?:npm|pnpm|yarn|bun) (?:run )?test)(?: |$)/.test(command)) return;
  try {
    const base = await currentCheckBase(cwd);
    if (base) atomicWriteJson(join(snapDir,"check-"+callSnapshotFileName(id)), {runEpoch,...base});
  } catch { /* Missing Git or a slow repository must not block a test. */ }
}

export function takeCheckBase(snapDir, runEpoch, id) {
  if (!snapDir || !id) return;
  const path = join(snapDir,"check-"+callSnapshotFileName(id));
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 512) return;
    const data = JSON.parse(readFileSync(path,"utf8"));
    if (data.runEpoch === runEpoch && typeof data.head === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(data.head)
        && typeof data.dirty === "boolean") return { head:data.head, dirty:data.dirty };
  } catch { /* Only recognized checks have a snapshot. */ }
  finally { try { unlinkSync(path); } catch {} }
}

export function callSnapshotFileName(toolCallId) {
  const digest = crypto.createHash("sha256").update(String(toolCallId)).digest("hex").slice(0, 16);
  return `call-${digest}.json`;
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameWithRetry(tmpPath, filePath) {
  const maxAttempts = 6;
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= maxAttempts) throw err;
      sleepSync(10 * attempt);
    }
  }
}

function atomicWriteJson(filePath, payload) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    renameWithRetry(tmpPath, filePath);
  } catch (err) {
    try { unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function probeHeadBinary(absPath, size) {
  let fd;
  try {
    fd = openSync(absPath, "r");
    const tmp = Buffer.allocUnsafe(Math.min(size, 8192));
    const headLen = readSync(fd, tmp, 0, tmp.length, 0);
    return isBinaryBuffer(tmp.subarray(0, headLen));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function readFileSnapshotSync(absPath, metadataOnly = false) {
  let lstat;
  try {
    lstat = lstatSync(absPath);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return { existed: false, size: 0, mtimeMs: 0, isBinary: false, tooLarge: false, sha256: null, contentBase64: null };
    }
    return null;
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    return null;
  }

  let fd;
  try {
    const flags = fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
    fd = openSync(absPath, flags);
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return { existed: false, size: 0, mtimeMs: 0, isBinary: false, tooLarge: false, sha256: null, contentBase64: null };
    }
    return null;
  }

  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const size = stat.size;
    const mtimeMs = Math.trunc(stat.mtimeMs);
    const mode = process.platform === "win32" ? undefined : (stat.mode & 0o777);

    if (metadataOnly || size > MAX_SNAPSHOT_BYTES) {
      let binary = false;
      if (!metadataOnly && size > 0) {
        const headBuf = Buffer.allocUnsafe(Math.min(size, 8192));
        const headRead = readSync(fd, headBuf, 0, headBuf.length, 0);
        binary = isBinaryBuffer(headBuf.subarray(0, headRead));
      }
      return {
        existed: true,
        size,
        mtimeMs,
        ...(mode !== undefined ? { mode } : {}),
        isBinary: binary,
        tooLarge: true,
        sha256: null,
        contentBase64: null
      };
    }

    const chunks = [];
    let totalRead = 0;
    const chunkBuf = Buffer.allocUnsafe(64 * 1024);
    while (totalRead <= MAX_SNAPSHOT_BYTES) {
      const n = readSync(fd, chunkBuf, 0, chunkBuf.length, totalRead);
      if (n <= 0) break;
      totalRead += n;
      if (totalRead > MAX_SNAPSHOT_BYTES) {
        const firstChunk = chunks.length > 0 ? chunks[0] : chunkBuf.subarray(0, Math.min(n, 8192));
        return {
          existed: true,
          size: totalRead,
          mtimeMs,
          ...(mode !== undefined ? { mode } : {}),
          isBinary: isBinaryBuffer(firstChunk),
          tooLarge: true,
          sha256: null,
          contentBase64: null
        };
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, n)));
    }

    const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalRead);
    const binary = isBinaryBuffer(buf);
    return {
      existed: true,
      size: buf.byteLength,
      mtimeMs,
      ...(mode !== undefined ? { mode } : {}),
      isBinary: binary,
      tooLarge: false,
      sha256: sha256Hex(buf),
      contentBase64: binary ? null : buf.toString("base64")
    };
  } catch {
    return null;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error
    }
  }
}

/**
 * Synchronously captures pre-mutation state of a target file for `write` / `edit`
 * before Pi modifies the file on disk.
 */
export function captureToolPreSnapshot({ snapDir, toolCallId, toolName, rawPath, cwd, authorizedRoots, runEpoch }) {
  if (!snapDir || !toolCallId) return { recorded: false, reason: "missing_args" };
  const baseCwd = cwd || process.cwd();
  const preferLiteral = process.env.PI_STUDIO_LITERAL_TOOL_PATHS === "1";
  const cleaned = resolveToolPathArg(rawPath, baseCwd, { preferLiteral, toolName });
  if (!cleaned || cleaned.includes("\0")) return { recorded: false, reason: "invalid_path" };
  const absPath = resolve(baseCwd, cleaned);
  const roots = Array.isArray(authorizedRoots) && authorizedRoots.length > 0 ? authorizedRoots : [baseCwd];
  const canonicalAbs = resolveCanonicalWithinRoots(absPath, roots);
  if (!canonicalAbs) {
    return { recorded: false, reason: "outside_authorized_roots" };
  }
  const snapshot = readFileSnapshotSync(canonicalAbs);
  if (!snapshot) {
    return { recorded: false, reason: "unsupported_target" };
  }
  const outPath = join(snapDir, callSnapshotFileName(toolCallId));
  atomicWriteJson(outPath, {
    toolCallId,
    toolName,
    absPath: canonicalAbs,
    capturedAt: Date.now(),
    ...(typeof runEpoch === "number" && Number.isFinite(runEpoch) ? { runEpoch } : {}),
    snapshot
  });
  return { recorded: true, absPath: canonicalAbs, outPath };
}

/**
 * Parses `git status --porcelain=v1 -z -uall` output safely, including 2-token `R`/`C` entries.
 */
export function parseGitPorcelainZ(stdout) {
  if (!stdout) return [];
  const rawTokens = stdout.split("\0");
  if (rawTokens.length > 0 && rawTokens[rawTokens.length - 1] === "") {
    rawTokens.pop();
  }
  const out = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const entry = rawTokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    let origPath;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      origPath = rawTokens[i + 1];
      i++;
    }
    const status = `${x}${y}`.trim() || "?";
    out.push({ status, path: filePath, ...(origPath ? { origPath } : {}) });
  }
  return out;
}

/**
 * Merges duplicate `git status --porcelain=v1 -z` records pointing to the same path
 * (for example `D ` staged deletion paired with `??` untracked file from `git rm --cached`).
 */
export function mergeGitPorcelainEntries(entries) {
  const byPath = new Map();
  for (const entry of entries || []) {
    if (!entry || !entry.path) continue;
    const isUntracked = entry.status === "??";
    const existing = byPath.get(entry.path);
    if (!existing) {
      byPath.set(entry.path, {
        status: entry.status,
        statuses: [entry.status],
        hasTrackedStatus: !isUntracked,
        hasUntracked: isUntracked,
        path: entry.path,
        ...(entry.origPath ? { origPath: entry.origPath } : {})
      });
      continue;
    }
    if (!existing.statuses.includes(entry.status)) {
      existing.statuses.push(entry.status);
    }
    existing.hasTrackedStatus ||= !isUntracked;
    existing.hasUntracked ||= isUntracked;
    if (existing.status === "??" && !isUntracked) {
      existing.status = entry.status;
    }
    if (!existing.origPath && entry.origPath) {
      existing.origPath = entry.origPath;
    }
  }
  return Array.from(byPath.values());
}

/**
 * Lazily captures Git pre-mutation status + pre-existing dirty file contents on the first
 * `bash` / `powershell` tool call of an agent run.
 */
export function captureGitPreSnapshot({ snapDir, cwd, authorizedRoots, runEpoch }) {
  if (!snapDir) return { captured: false, reason: "missing_snap_dir" };
  const baseCwd = cwd || process.cwd();
  const roots = Array.isArray(authorizedRoots) && authorizedRoots.length > 0 ? authorizedRoots : [baseCwd];
  const candidateRoots = Array.from(new Set([baseCwd, ...roots]));

  const seenRepos = new Map();
  for (const folder of candidateRoots) {
    try {
      const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
        windowsHide: true,
        cwd: folder,
        timeout: GIT_TIMEOUT_MS,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      }).trim();
      if (!top) continue;
      let repoReal;
      try {
        repoReal = realpathSync.native(top);
      } catch {
        repoReal = resolve(top);
      }
      const key = normalizeCompare(repoReal);
      if (!seenRepos.has(key)) {
        seenRepos.set(key, repoReal);
      }
    } catch {
      // Not a git repository or git unavailable
    }
  }

  if (seenRepos.size === 0) {
    return { captured: false, reason: "no_git_repo" };
  }

  const repos = [];
  let totalPreBytes = 0;

  for (const repoRoot of seenRepos.values()) {
    let headCommit = null;
    try {
      const head = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
        windowsHide: true,
        cwd: repoRoot,
        timeout: GIT_TIMEOUT_MS,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      }).trim();
      if (head) headCommit = head;
    } catch {
      headCommit = null;
    }

    let stdout = "";
    try {
      stdout = execFileSync("git", ["status", "--porcelain=v1", "-z", "-uall"], {
        windowsHide: true,
        cwd: repoRoot,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      });
    } catch {
      continue;
    }

    const entries = mergeGitPorcelainEntries(parseGitPorcelainZ(stdout));
    const dirtyFiles = [];
    for (const entry of entries) {
      const rawAbs = resolve(repoRoot, entry.path);
      let entryLstat = null;
      try {
        entryLstat = lstatSync(rawAbs);
      } catch (err) {
        if (!(err && typeof err === "object" && "code" in err && err.code === "ENOENT")) {
          continue;
        }
      }
      if (entryLstat && (entryLstat.isSymbolicLink() || !entryLstat.isFile())) {
        continue;
      }

      const canonicalAbs = resolveCanonicalWithinRoots(rawAbs, roots);
      if (!canonicalAbs) continue;

      const overCountCap = dirtyFiles.length >= MAX_GIT_PRE_FILES;
      let snapshot = readFileSnapshotSync(canonicalAbs, overCountCap);
      if (!snapshot) continue;

      if (snapshot.contentBase64 !== null) {
        const estimated = Buffer.byteLength(snapshot.contentBase64, "utf8");
        if (totalPreBytes + estimated > MAX_GIT_PRE_TOTAL_BYTES) {
          snapshot = {
            ...snapshot,
            tooLarge: true,
            contentBase64: null
          };
        } else {
          totalPreBytes += estimated;
        }
      }

      dirtyFiles.push({
        status: entry.status,
        relPath: entry.path,
        ...(entry.origPath ? { origRelPath: entry.origPath } : {}),
        absPath: canonicalAbs,
        snapshot
      });
    }

    repos.push({ repoRoot, headCommit, dirtyFiles });
  }

  if (repos.length === 0) {
    return { captured: false, reason: "status_failed" };
  }

  const outPath = join(snapDir, `git-pre-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.json`);
  atomicWriteJson(outPath, {
    capturedAt: Date.now(),
    ...(typeof runEpoch === "number" && Number.isFinite(runEpoch) ? { runEpoch } : {}),
    repos
  });
  return { captured: true, repoCount: repos.length, outPath };
}

function parseAuthorizedRootsEnv(cwd) {
  const raw = process.env.PI_STUDIO_AUTHORIZED_ROOTS;
  if (!raw) return [cwd || process.cwd()];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const list = parsed.filter((item) => typeof item === "string" && item.trim().length > 0);
      if (list.length > 0) return list;
    }
  } catch {
    // Fallback to cwd
  }
  return [cwd || process.cwd()];
}

function resolveCurrentAuthorizedRoots(snapDir, cwd) {
  if (snapDir) {
    try {
      const parsed = JSON.parse(readFileSync(join(snapDir, AUTHORIZED_ROOTS_FILE), "utf8"));
      const rawList = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray(parsed.roots)
          ? parsed.roots
          : null;
      if (rawList) {
        return rawList.filter((item) => typeof item === "string" && item.trim().length > 0);
      }
    } catch {
      // Fallback to initial env roots
    }
  }
  return parseAuthorizedRootsEnv(cwd);
}

export default function turnFileTracker(pi) {
  const snapDir = process.env.PI_STUDIO_TURN_SNAPSHOT_DIR;
  if (!snapDir) return;
  const rawEpoch = Number(process.env.PI_STUDIO_RUN_EPOCH);
  const runEpoch = Number.isFinite(rawEpoch) ? rawEpoch : undefined;

  let gitCapturedForRun = false;
  const acpPending = new Map();
  const acpHistory = new Map();
  let acpCapturedBytes = 0;
  let acpSeenCalls = 0;
  let acpCompletedCalls = 0;

  pi.on("agent_start", () => {
    gitCapturedForRun = false;
    acpPending.clear();
    acpHistory.clear();
    acpCapturedBytes = 0;
    acpSeenCalls = 0;
  });

  // Reset per steered user turn so mid-run steer commands capture a fresh Git baseline.
  pi.on("message_start", (event) => {
    if (event?.message?.role === "user") {
      gitCapturedForRun = false;
    }
  });

  pi.on("agent_end", () => {
    gitCapturedForRun = false;
    acpPending.clear();
  });

  pi.on("turn_end", () => {
    const changes = [];
    for (const { absPath, toolName, before, after } of acpHistory.values()) {
      if (before.existed === after.existed &&
        (before.sha256 && after.sha256 ? before.sha256 === after.sha256 :
          before.size === after.size && before.mtimeMs === after.mtimeMs)) continue;
      const kind = before.existed ? (after.existed ? "edited" : "deleted") : "created";
      const text = kind === "created" ? after.contentBase64 : kind === "deleted" ? before.contentBase64 : null;
      const isBinary = before.isBinary || after.isBinary;
      const lines = text === null || isBinary ? undefined : Buffer.from(text, "base64").toString("utf8").match(/[^\n]*\n|[^\n]+$/g)?.length ?? 0;
      changes.push({ absPath, toolName, kind, isBinary, tooLarge: before.tooLarge || after.tooLarge, lines });
    }
    acpHistory.clear();
    // Keep branch-local metadata without putting file contents or revert snapshots into the JSONL.
    if (changes.length) pi.appendEntry?.(ACP_FILE_CHANGES_ENTRY, changes);
  });

  pi.events.on("pi-studio:acp-file-call", ({ key, toolName, rawPath, cwd, status }) => {
    try {
      if (toolName !== "write" && toolName !== "edit") return;
      if (status === "pending") {
        if (acpSeenCalls >= MAX_ACP_FILE_CALLS) return;
        const preferLiteral = process.env.PI_STUDIO_LITERAL_TOOL_PATHS === "1";
        const cleaned = resolveToolPathArg(rawPath, cwd, { preferLiteral, toolName });
        if (!cleaned || cleaned.includes("\0")) return;
        const roots = resolveCurrentAuthorizedRoots(snapDir, cwd);
        const absPath = resolveCanonicalWithinRoots(resolve(cwd, cleaned), roots);
        if (!absPath) return;
        const before = readFileSnapshotSync(absPath, acpCapturedBytes + MAX_SNAPSHOT_BYTES > MAX_ACP_SNAPSHOT_BYTES);
        if (!before) return;
        if (before.contentBase64 !== null) acpCapturedBytes += before.size;
        acpSeenCalls++;
        acpPending.set(key, { absPath, toolName, before });
        return;
      }

      const pending = acpPending.get(key);
      acpPending.delete(key);
      if (status !== "completed" || !pending) return;
      const roots = resolveCurrentAuthorizedRoots(snapDir, cwd);
      const preferLiteral = process.env.PI_STUDIO_LITERAL_TOOL_PATHS === "1";
      const absPath = resolveCanonicalWithinRoots(resolve(cwd, resolveToolPathArg(rawPath, cwd, { preferLiteral, toolName })), roots);
      if (absPath !== pending.absPath) return;
      const after = readFileSnapshotSync(absPath, acpCapturedBytes + MAX_SNAPSHOT_BYTES > MAX_ACP_SNAPSHOT_BYTES);
      if (!after) return;
      if (after.contentBase64 !== null) acpCapturedBytes += after.size;
      const completedAt = Date.now();
      const sequence = String(++acpCompletedCalls).padStart(8, "0");
      const name = `acp-file-${completedAt}-${sequence}.json`;
      atomicWriteJson(join(snapDir, name), { ...pending, after, completedAt, runEpoch });
      if (!/^(?:auth|mcp-auth)\.json$/i.test(basename(absPath))) {
        const previous = acpHistory.get(absPath);
        acpHistory.set(absPath, { ...pending, before: previous?.before ?? pending.before, after });
      }
    } catch {
      // Tracking is best effort and must never interfere with tool execution.
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    try {
      const toolName = String(event?.toolName || "");
      const cwd = (ctx && typeof ctx.cwd === "string" && ctx.cwd) || process.cwd();
      if (toolName === "write" || toolName === "edit") {
        const input = event?.input && typeof event.input === "object"
          ? event.input
          : (event?.args && typeof event.args === "object" ? event.args : {});
        const rawPath = typeof input.path === "string" ? input.path : "";
        if (rawPath && event?.toolCallId) {
          captureToolPreSnapshot({
            snapDir,
            toolCallId: String(event.toolCallId),
            toolName,
            rawPath,
            cwd,
            authorizedRoots: resolveCurrentAuthorizedRoots(snapDir, cwd),
            runEpoch
          });
        }
        return;
      }

      if (toolName === "bash" || toolName === "powershell") {
        const input = event.input ?? event.args;
        await captureCheckBase(snapDir,cwd,runEpoch,event.toolCallId,input?.command ?? input?.script);
      }
      if ((toolName === "bash" || toolName === "powershell") && !gitCapturedForRun) {
        gitCapturedForRun = true;
        captureGitPreSnapshot({ snapDir, cwd, authorizedRoots: resolveCurrentAuthorizedRoots(snapDir, cwd), runEpoch });
      }
    } catch {
      // Never block or break Pi tool execution on snapshot failures
    }
  });
}
