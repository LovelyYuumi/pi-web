import { lstatSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { canonicalRealpath, isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { GENERATED_IMAGE_DIRECTORY } from "../shared/generated-images.js";
import type { ProjectFolder, WorkspaceFileIndexResponse, WorkspaceIndexedFile } from "../shared/types.js";
import { isBlockedSecretFile } from "./turn-file-store.js";
import { ForbiddenPathError } from "./workspace-inspector.js";

const IGNORED_INDEX_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".DS_Store"
]);

const MAX_FILES_PER_FOLDER = 15_000;
const MAX_CACHED_FOLDERS = 24;
const WATCHED_TTL_MS = 120_000;
const FALLBACK_TTL_MS = 15_000;
const WATCH_DEBOUNCE_MS = 250;

interface InternalIndexedEntry {
  relPath: string;
  relPathLower: string;
  name: string;
  nameLower: string;
  ext?: string;
  depth: number;
  isHidden: boolean;
}

interface FolderIndexCache {
  folderPath: string;
  rootReal: string;
  entries: InternalIndexedEntry[];
  truncated: boolean;
  builtAt: number;
  lastUsedAt: number;
  dirty: boolean;
  watchedRecursive: boolean;
  pendingWatchPaths: Set<string>;
  watcher?: FSWatcher;
  debounceTimer?: NodeJS.Timeout;
  inflight?: Promise<void>;
}

function verifyUnchangedFolderRoot(folderPath: string): string {
  let st;
  try {
    st = lstatSync(folderPath);
  } catch {
    throw new ForbiddenPathError("项目目录已改变");
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  const jsReal = realpathSync(folderPath);
  if (!pathsEqual(jsReal, folderPath)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  return canonicalRealpath(folderPath);
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      rejectPromise(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolvePromise(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        rejectPromise(err);
      }
    );
  });
}

function isHiddenPath(relPath: string): boolean {
  const parts = relPath.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.startsWith(".") && !(i === 0 && part === GENERATED_IMAGE_DIRECTORY)) {
      return true;
    }
  }
  return false;
}

function scoreSubsequence(haystack: string, needle: string): number {
  let hi = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    const ch = needle[ni]!;
    const found = haystack.indexOf(ch, hi);
    if (found < 0) return 0;
    if (found === hi) {
      consecutive++;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 1;
    }
    hi = found + 1;
  }
  return 160 + maxConsecutive * 18 - Math.min(80, haystack.length - needle.length);
}

export function scoreIndexedFileMatch(
  entry: Pick<InternalIndexedEntry, "nameLower" | "relPathLower" | "depth">,
  queryLower: string
): number {
  if (!queryLower) {
    return Math.max(1, 200 - entry.depth * 18 - Math.min(90, entry.relPathLower.length));
  }
  if (entry.nameLower === queryLower) return 1000 - entry.depth * 2;
  if (entry.nameLower.startsWith(queryLower)) return 820 - entry.depth * 3 - Math.min(40, entry.nameLower.length);
  const nameIdx = entry.nameLower.indexOf(queryLower);
  if (nameIdx >= 0) return 660 - nameIdx * 4 - entry.depth * 3;
  if (entry.relPathLower.startsWith(queryLower)) return 560 - entry.depth * 2;
  const pathIdx = entry.relPathLower.indexOf(queryLower);
  if (pathIdx >= 0) return 460 - Math.min(60, pathIdx) - entry.depth * 2;

  const tokens = queryLower.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    let allMatched = true;
    let total = 340;
    for (const token of tokens) {
      if (entry.nameLower.includes(token)) {
        total += 35;
      } else if (entry.relPathLower.includes(token)) {
        total += 18;
      } else {
        allMatched = false;
        break;
      }
    }
    if (allMatched) return total - entry.depth * 2;
  }

  const compactNeedle = queryLower.replace(/\s+/g, "");
  if (compactNeedle.length >= 2) {
    const nameFuzzy = scoreSubsequence(entry.nameLower, compactNeedle);
    if (nameFuzzy > 0) return nameFuzzy + 60 - entry.depth * 2;
  }
  return 0;
}

/**
 * Lightweight, security-confined incremental file index for instant ⌘K command palette
 * and workspace file lookups without walking the filesystem on every keystroke.
 */
export class WorkspaceFileIndex {
  private readonly caches = new Map<string, FolderIndexCache>();
  private disposed = false;

  private closeCache(cache: FolderIndexCache): void {
    if (cache.debounceTimer) {
      clearTimeout(cache.debounceTimer);
      cache.debounceTimer = undefined;
    }
    try {
      cache.watcher?.close();
    } catch {
      // Ignore watcher close errors
    }
    cache.watcher = undefined;
    cache.watchedRecursive = false;
  }

  private evictIfNeeded(): void {
    if (this.caches.size < MAX_CACHED_FOLDERS) return;
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [key, cache] of this.caches.entries()) {
      if (cache.lastUsedAt < oldestTs) {
        oldestTs = cache.lastUsedAt;
        oldestKey = key;
      }
    }
    if (oldestKey) {
      const removed = this.caches.get(oldestKey);
      if (removed) this.closeCache(removed);
      this.caches.delete(oldestKey);
    }
  }

  private async flushIncrementalWatchPaths(cache: FolderIndexCache): Promise<void> {
    if (this.disposed || cache.dirty || cache.inflight) {
      cache.pendingWatchPaths.clear();
      return;
    }
    const batch = Array.from(cache.pendingWatchPaths);
    cache.pendingWatchPaths.clear();
    if (batch.length === 0) return;
    if (batch.length > 32 || cache.truncated) {
      cache.dirty = true;
      return;
    }

    for (const rawRel of batch) {
      const rel = rawRel.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
      if (!rel || rel.startsWith("..")) {
        cache.dirty = true;
        return;
      }
      const parts = rel.split("/");
      if (parts.some((p) => IGNORED_INDEX_DIRS.has(p))) continue;

      const absPath = join(cache.rootReal, ...parts);
      if (!isPathInsideDir(cache.rootReal, absPath)) continue;

      const existingIdx = cache.entries.findIndex((e) => e.relPath === rel);
      let lst;
      try {
        lst = await lstat(absPath);
      } catch (err) {
        if (err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
          if (existingIdx >= 0) {
            cache.entries.splice(existingIdx, 1);
          } else {
            // Possibly a deleted directory -> remove all entries under `rel/`
            const prefix = `${rel}/`;
            cache.entries = cache.entries.filter((e) => !e.relPath.startsWith(prefix));
          }
          cache.builtAt = Date.now();
          continue;
        }
        cache.dirty = true;
        return;
      }

      if (lst.isDirectory()) {
        // Directory created/renamed -> trigger full refresh so nested files are indexed
        cache.dirty = true;
        return;
      }

      let resolvedPath = absPath;
      if (lst.isSymbolicLink()) {
        try {
          resolvedPath = canonicalRealpath(absPath);
          if (!isPathInsideDir(cache.rootReal, resolvedPath) || isBlockedSecretFile(resolvedPath)) {
            if (existingIdx >= 0) cache.entries.splice(existingIdx, 1);
            continue;
          }
          const targetStat = await stat(resolvedPath);
          if (targetStat.isDirectory()) {
            cache.dirty = true;
            return;
          }
          if (!targetStat.isFile()) continue;
        } catch {
          if (existingIdx >= 0) cache.entries.splice(existingIdx, 1);
          continue;
        }
      } else if (!lst.isFile()) {
        continue;
      }

      if (isBlockedSecretFile(absPath) || isBlockedSecretFile(resolvedPath)) {
        if (existingIdx >= 0) cache.entries.splice(existingIdx, 1);
        continue;
      }

      const name = basename(rel);
      const nextEntry: InternalIndexedEntry = {
        relPath: rel,
        relPathLower: rel.toLowerCase(),
        name,
        nameLower: name.toLowerCase(),
        ext: extname(name).toLowerCase() || undefined,
        depth: parts.length - 1,
        isHidden: isHiddenPath(rel)
      };
      if (existingIdx >= 0) {
        cache.entries[existingIdx] = nextEntry;
      } else if (cache.entries.length < MAX_FILES_PER_FOLDER) {
        cache.entries.push(nextEntry);
      } else {
        cache.truncated = true;
      }
      cache.builtAt = Date.now();
    }
  }

  private attachWatcher(cache: FolderIndexCache): void {
    // Per PI-INTEGRATION.md: NEVER hold directory handles via fs.watch on Windows (blocks moving/deleting folders)
    if (this.disposed || cache.watcher || process.platform === "win32") return;
    const supportsRecursive = process.platform === "darwin";
    try {
      const watcher = watch(
        cache.rootReal,
        { recursive: supportsRecursive, persistent: false },
        (_eventType, filename) => {
          const name = typeof filename === "string" ? filename : "";
          if (name) {
            const firstSeg = name.split(/[\\/]/)[0] || "";
            if (IGNORED_INDEX_DIRS.has(firstSeg)) return;
            if (supportsRecursive) {
              cache.pendingWatchPaths.add(name);
            } else {
              cache.dirty = true;
            }
          } else {
            cache.dirty = true;
          }
          if (cache.debounceTimer) clearTimeout(cache.debounceTimer);
          cache.debounceTimer = setTimeout(() => {
            cache.debounceTimer = undefined;
            if (supportsRecursive && !cache.dirty && cache.pendingWatchPaths.size > 0) {
              void this.flushIncrementalWatchPaths(cache);
            } else {
              cache.pendingWatchPaths.clear();
              cache.dirty = true;
            }
          }, WATCH_DEBOUNCE_MS);
          cache.debounceTimer.unref?.();
        }
      );
      watcher.on("error", () => {
        this.closeCache(cache);
        cache.dirty = true;
      });
      cache.watcher = watcher;
      cache.watchedRecursive = supportsRecursive;
    } catch {
      cache.watchedRecursive = false;
    }
  }

  private async rebuildFolderCache(cache: FolderIndexCache): Promise<void> {
    const rootReal = verifyUnchangedFolderRoot(cache.folderPath);
    cache.rootReal = rootReal;
    cache.pendingWatchPaths.clear();

    const entries: InternalIndexedEntry[] = [];
    let truncated = false;
    const queue: string[] = [rootReal];
    const visitedDirs = new Set<string>([rootReal]);

    for (let qi = 0; qi < queue.length; qi++) {
      if (this.disposed) return;
      const dir = queue[qi]!;
      let dirents;
      try {
        dirents = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of dirents) {
        if (this.disposed) return;
        if (IGNORED_INDEX_DIRS.has(child.name)) continue;
        let fullPath = join(dir, child.name);
        if (isBlockedSecretFile(fullPath)) continue;

        let isDir = child.isDirectory();
        if (child.isSymbolicLink()) {
          try {
            fullPath = canonicalRealpath(fullPath);
            if (!isPathInsideDir(rootReal, fullPath) || isBlockedSecretFile(fullPath)) continue;
            const info = await stat(fullPath);
            isDir = info.isDirectory();
            if (!isDir && !info.isFile()) continue;
          } catch {
            continue;
          }
        } else if (!isDir && !child.isFile()) {
          continue;
        }

        const rel = relative(rootReal, fullPath).split(sep).join("/");
        if (!rel || rel.startsWith("..")) continue;
        const parts = rel.split("/");
        if (parts.some((p) => IGNORED_INDEX_DIRS.has(p))) continue;

        if (isDir) {
          if (!visitedDirs.has(fullPath)) {
            visitedDirs.add(fullPath);
            queue.push(fullPath);
          }
          continue;
        }

        if (entries.length >= MAX_FILES_PER_FOLDER) {
          truncated = true;
          break;
        }
        entries.push({
          relPath: rel,
          relPathLower: rel.toLowerCase(),
          name: child.name,
          nameLower: child.name.toLowerCase(),
          ext: extname(child.name).toLowerCase() || undefined,
          depth: parts.length - 1,
          isHidden: isHiddenPath(rel)
        });
      }
      if (truncated) break;
    }

    cache.entries = entries;
    cache.truncated = truncated;
    cache.builtAt = Date.now();
    cache.dirty = false;
    this.attachWatcher(cache);
  }

  private async ensureFolderIndex(folderPath: string, signal?: AbortSignal): Promise<FolderIndexCache> {
    const rootReal = verifyUnchangedFolderRoot(folderPath);

    let cache = this.caches.get(folderPath);
    if (!cache) {
      this.evictIfNeeded();
      cache = {
        folderPath,
        rootReal,
        entries: [],
        truncated: false,
        builtAt: 0,
        lastUsedAt: Date.now(),
        dirty: true,
        watchedRecursive: false,
        pendingWatchPaths: new Set()
      };
      this.caches.set(folderPath, cache);
    }
    cache.lastUsedAt = Date.now();

    const ttl = cache.watchedRecursive ? WATCHED_TTL_MS : FALLBACK_TTL_MS;
    const stale = cache.dirty || cache.builtAt === 0 || Date.now() - cache.builtAt > ttl;
    if (stale) {
      if (!cache.inflight) {
        const target = cache;
        target.inflight = this.rebuildFolderCache(target).finally(() => {
          target.inflight = undefined;
        });
      }
      const inflight = cache.inflight;
      if (inflight) {
        await awaitWithAbort(inflight, signal);
      }
    }
    return cache;
  }

  invalidateFolder(folderPath: string): void {
    const direct = this.caches.get(folderPath);
    if (direct) {
      direct.dirty = true;
      return;
    }
    for (const cache of this.caches.values()) {
      if (pathsEqual(cache.folderPath, folderPath) || pathsEqual(cache.rootReal, folderPath)) {
        cache.dirty = true;
      }
    }
  }

  invalidateAll(): void {
    for (const cache of this.caches.values()) {
      cache.dirty = true;
    }
  }

  async search(
    folders: ProjectFolder[],
    query: string,
    options?: {
      limit?: number;
      showHidden?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<WorkspaceFileIndexResponse> {
    const limit = Math.max(1, Math.min(100, options?.limit ?? 40));
    const showHidden = options?.showHidden ?? true;
    const needle = query.trim().toLowerCase();

    const caches = await Promise.all(
      folders.map(async (folder) => ({
        folder,
        cache: await this.ensureFolderIndex(folder.path, options?.signal)
      }))
    );

    const scored: Array<{ score: number; item: WorkspaceIndexedFile }> = [];
    let totalIndexed = 0;
    let truncated = false;

    for (const { folder, cache } of caches) {
      totalIndexed += cache.entries.length;
      if (cache.truncated) truncated = true;
      for (const entry of cache.entries) {
        if (!showHidden && entry.isHidden) continue;
        const score = scoreIndexedFileMatch(entry, needle);
        if (score <= 0) continue;
        scored.push({
          score,
          item: {
            folderId: folder.folderId,
            folderName: folder.name,
            relPath: entry.relPath,
            name: entry.name,
            ext: entry.ext
          }
        });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.item.relPath.localeCompare(b.item.relPath);
    });

    return {
      query: query.trim(),
      entries: scored.slice(0, limit).map((s) => s.item),
      totalIndexed,
      truncated
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const cache of this.caches.values()) {
      this.closeCache(cache);
    }
    this.caches.clear();
  }
}
