import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  openSync,
  readSync,
  realpath,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { lstat, readdir, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { canonicalRealpath, isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { GENERATED_IMAGE_DIRECTORY, isGeneratedImagePath } from "../shared/generated-images.js";
import { workspacePathKey } from "../shared/workspace-path.js";
import { renameAtomicWithRetry } from "./state-files.js";
import { computeContextInvariantDiffFingerprint, computeUnifiedDiff } from "./turn-diff.js";
import { parseUnifiedDiffHunks } from "./diff-hunks.js";
import { isBlockedSecretFile, redactFileTextForBrowser } from "./turn-file-store.js";
import type {
  DiffLayerKind,
  DiffLayerPayload,
  GitChangedFile,
  GitFileDiffResponse,
  GitFolderStatus,
  ProjectFolder,
  WorkspaceFilePreview,
  WorkspaceTreeEntry
} from "../shared/types.js";

const execFileAsync = promisify(execFile);
// Use the same path representation as the synchronous project confinement check.
const realpathAsync = promisify(realpath);

const TREE_PAGE_SIZE = 500;
const MAX_PREVIEW_BYTES = 512 * 1024;
export const MAX_EDIT_BYTES = MAX_PREVIEW_BYTES;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_DIFF_BYTES = 512 * 1024;

const IGNORED_TREE_NAMES = new Set([".git", "node_modules", ".DS_Store", ".next", ".turbo", ".vite"]);

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp"
};

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".json": "json",
  ".css": "css",
  ".scss": "css",
  ".html": "html",
  ".htm": "html",
  ".xml": "html",
  ".svg": "html",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".sh": "bash",
  ".zsh": "bash",
  ".bash": "bash",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".sql": "sql",
  ".md": "markdown",
  ".mdx": "markdown",
  ".toml": "yaml"
};

export class ForbiddenPathError extends Error {
  readonly status = 403;
}

export class FileConflictError extends Error {
  readonly status = 409;
}

export class FileNotFoundError extends Error {
  readonly status = 404;
}

function isInsideRoot(rootReal: string, candidate: string): boolean {
  return isPathInsideDir(rootReal, candidate);
}

/**
 * Strictly confine `relPath` within `folderRoot`, preventing `..` traversal
 * and symlink escapes outside `folderRoot`.
 */
export function resolveConfinedPath(folderRoot: string, relPath: string): {
  rootReal: string;
  targetReal: string;
  normalizedRel: string;
} {
  if (relPath.includes("\0")) {
    throw new ForbiddenPathError("非法路径：包含空字节");
  }
  if (relPath && isAbsolute(relPath)) {
    throw new ForbiddenPathError("不允许访问目录根之外的绝对路径");
  }

  const rootReal = realpathSync(folderRoot);
  const joined = relPath && relPath !== "." ? resolve(rootReal, relPath) : rootReal;
  if (!isInsideRoot(rootReal, joined)) {
    throw new ForbiddenPathError("拒绝访问：路径越界");
  }
  if (!existsSync(joined)) {
    throw new FileNotFoundError(`文件或目录不存在：${relPath || "."}`);
  }
  const targetReal = realpathSync(joined);
  if (!isInsideRoot(rootReal, targetReal)) {
    throw new ForbiddenPathError("拒绝访问：符号链接指向项目目录之外");
  }

  const normalizedRel = targetReal === rootReal ? "" : relative(rootReal, targetReal).split(sep).join("/");
  return { rootReal, targetReal, normalizedRel };
}

export interface RecordedEditTarget {
  path: string;
  unchangedSince: number;
}

/** Historical records have no inode identity. Check the file and the identity
 * of each directory on its path before disclosing a recorded preview. */
export function recordedEditTarget(folder: string, relPath: string): RecordedEditTarget | undefined {
  const { rootReal, normalizedRel, exists } = resolveConfinedGitRelPath(folder, relPath);
  if (relative(folder, rootReal) !== "") throw new ForbiddenPathError("项目目录已改变");
  if (!exists) return undefined;
  const rootNative = realpathSync.native(rootReal);
  const path = realpathSync.native(join(rootNative, normalizedRel));
  const lexicalPath = resolve(rootNative, relPath);
  if (workspacePathKey(lexicalPath) !== workspacePathKey(path)) return undefined;

  const file = lstatSync(lexicalPath);
  if (!file.isFile()) return undefined;
  let unchangedSince = file.ctimeMs;
  let directory = dirname(lexicalPath);
  for (;;) {
    const entry = lstatSync(directory);
    if (!entry.isDirectory()) return undefined;
    // Changes to a directory's children advance mtime and ctime together.
    // Keep ctime for metadata-only changes, such as a rename, or if birthtime is unavailable.
    const identityTime = entry.ctimeMs === entry.mtimeMs && entry.birthtimeMs > 0
      ? entry.birthtimeMs
      : entry.ctimeMs;
    unchangedSince = Math.max(unchangedSince, identityTime);
    if (workspacePathKey(directory) === workspacePathKey(rootNative)) break;
    directory = dirname(directory);
  }
  return { path, unchangedSince };
}

function resolveConfinedGitRelPath(folderRoot: string, relPath: string): {
  rootReal: string;
  normalizedRel: string;
  exists: boolean;
} {
  if (!relPath || relPath.includes("\0") || isAbsolute(relPath)) {
    throw new ForbiddenPathError("无效的 Git 相对路径");
  }
  const rootReal = realpathSync(folderRoot);
  const joined = resolve(rootReal, relPath);
  if (!isInsideRoot(rootReal, joined) || joined === rootReal) {
    throw new ForbiddenPathError("拒绝访问：路径越界");
  }
  if (existsSync(joined)) {
    const targetReal = realpathSync(joined);
    if (!isInsideRoot(rootReal, targetReal)) {
      throw new ForbiddenPathError("拒绝访问：符号链接指向项目目录之外");
    }
    return {
      rootReal,
      normalizedRel: relative(rootReal, targetReal).split(sep).join("/"),
      exists: true
    };
  }

  // Deleted file: walk up to nearest existing parent and ensure it doesn't escape rootReal
  let cursor = dirname(joined);
  while (cursor !== rootReal && !existsSync(cursor)) {
    const next = dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  if (existsSync(cursor)) {
    const ancestorReal = realpathSync(cursor);
    if (!isInsideRoot(rootReal, ancestorReal)) {
      throw new ForbiddenPathError("拒绝访问：父目录符号链接越界");
    }
  }
  return {
    rootReal,
    normalizedRel: relative(rootReal, joined).split(sep).join("/"),
    exists: false
  };
}

function isTreePathVisible(root: string, path: string, showHidden: boolean): boolean {
  if (isBlockedSecretFile(path)) return false;
  return relative(root, path).split(sep).every((part, index) =>
    !IGNORED_TREE_NAMES.has(part) && (showHidden || !part.startsWith(".") || (index === 0 && part === GENERATED_IMAGE_DIRECTORY)));
}

async function treeChildren(folderId: string, root: string, directory: string, showHidden: boolean, signal?: AbortSignal): Promise<WorkspaceTreeEntry[]> {
  const dir = await realpathAsync(directory);
  if (!isInsideRoot(root, dir)) throw new ForbiddenPathError("拒绝访问：路径越界");
  if (!isTreePathVisible(root, dir, showHidden)) return [];
  const children = await readdir(dir, { withFileTypes: true });
  const entries: WorkspaceTreeEntry[] = [];
  for (const child of children) {
    signal?.throwIfAborted();
    if (IGNORED_TREE_NAMES.has(child.name)) continue;
    if (!showHidden && child.name.startsWith(".") && !(dir === root && child.name === GENERATED_IMAGE_DIRECTORY && child.isDirectory())) continue;
    let path = join(dir, child.name);
    if (isBlockedSecretFile(path)) continue;
    let isDir = child.isDirectory();
    if (child.isSymbolicLink()) {
      try {
        path = await realpathAsync(path);
        if (!isInsideRoot(root, path) || !isTreePathVisible(root, path, showHidden)) continue;
        const info = await stat(path);
        isDir = info.isDirectory();
        if (!isDir && !info.isFile()) continue;
      } catch { continue; }
    } else if (!isDir && !child.isFile()) continue;
    entries.push({ name: child.name, relPath: relative(root, path).split(sep).join("/"), folderId,
      kind: isDir ? "dir" : "file", ext: !isDir ? extname(child.name).toLowerCase() || undefined : undefined });
  }
  return entries;
}

// Reuse ICU state across comparisons in large directories. Names still come from a fresh, confined scan.
const treeNameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

export async function listFolderTreePage(
  folderId: string,
  folderRoot: string,
  relPath: string,
  showHidden: boolean,
  offset: number,
  previousRevision: string | null,
  options?: { enforcePinnedRoot?: boolean }
) {
  const { rootReal, targetReal } = resolveConfinedPath(folderRoot, relPath);
  if (options?.enforcePinnedRoot && !pathsEqual(rootReal, folderRoot)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  const directory = await stat(targetReal, { bigint: true });
  if (!directory.isDirectory()) throw new Error("目标路径不是目录");
  const revision = [directory.dev, directory.ino, directory.mtimeNs, directory.ctimeNs].join(":");
  const entries = await treeChildren(folderId, rootReal, targetReal, showHidden);
  entries.sort((a, b) => a.kind !== b.kind ? (a.kind === "dir" ? -1 : 1) :
    treeNameCollator.compare(a.name, b.name) || a.name.localeCompare(b.name));
  const start = previousRevision && revision !== previousRevision ? 0 : offset;
  const page = entries.slice(start, start + TREE_PAGE_SIZE);
  // Read sizes for the displayed page only. Names and kinds normally come directly from readdir.
  await Promise.all(page.map(async entry => {
    if (entry.kind !== "file") return;
    try {
      const info = await lstat(join(rootReal, entry.relPath));
      if (info.isFile()) entry.size = info.size;
    } catch { /* Entry was moved while its directory was being listed. */ }
  }));
  return { entries: page, total: entries.length, revision, offset: start };
}

export async function searchFolderFiles(
  folderId: string,
  folderRoot: string,
  query: string,
  showHidden: boolean,
  signal: AbortSignal,
  options?: { enforcePinnedRoot?: boolean }
) {
  const needle = query.trim().toLowerCase();
  const entries: WorkspaceTreeEntry[] = [];
  const root = await realpathAsync(folderRoot);
  if (options?.enforcePinnedRoot && !pathsEqual(root, folderRoot)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  if (!needle) return { entries, truncated: false };
  const directories = [root];
  const visited = new Set(directories);
  for (let index = 0; index < directories.length; index++) {
    signal.throwIfAborted();
    const children = await treeChildren(folderId, root, directories[index]!, showHidden, signal).catch(() => { signal.throwIfAborted(); return []; });
    for (const child of children) {
      if (child.kind === "dir") {
        const dir = join(root, child.relPath);
        if (!visited.has(dir)) { visited.add(dir); directories.push(dir); }
      } else if (child.relPath.toLowerCase().includes(needle) || child.name.toLowerCase().includes(needle)) {
        if (entries.length === 100) return { entries, truncated: true };
        entries.push(child);
      }
    }
  }
  return { entries, truncated: false };
}

export function isRedactedConfigFile(absPath: string): boolean {
  const name = basename(absPath).toLowerCase();
  return name === "models.json" || name === "mcp.json" || name === ".env" || name.startsWith(".env.") || name.endsWith(".env");
}

export function isBlockedExternalSecretFile(absPath: string): boolean {
  if (isBlockedSecretFile(absPath)) return true;
  const normalized = absPath.replaceAll("\\", "/").toLowerCase();
  const segs = normalized.split("/").filter(Boolean);
  if (segs.includes(".ssh") || segs.includes(".gnupg")) return true;
  const name = basename(absPath).toLowerCase();
  if (segs.includes(".aws") && (name === "credentials" || name === "config")) return true;
  if (segs.includes(".kube") && name === "config") return true;
  if (
    name.startsWith("id_rsa") ||
    name.startsWith("id_ed25519") ||
    name.endsWith(".pem") ||
    name.endsWith(".key")
  ) {
    return true;
  }
  return false;
}

export function assertPreviewAssetAllowed(rootReal: string, relPath: string, targetReal: string): void {
  if ([resolve(rootReal, relPath), targetReal].some((path) => isBlockedExternalSecretFile(path) || isRedactedConfigFile(path))) {
    throw new ForbiddenPathError("拒绝访问：HTML 预览无法读取受保护的配置或凭据文件");
  }
}

export function resolveExternalFilePath(rawPath: string): { absPath: string; targetReal: string } {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new ForbiddenPathError("非法路径");
  }
  let expanded = trimmed;
  if (expanded === "~") expanded = homedir();
  else if (expanded.startsWith("~/") || (process.platform === "win32" && expanded.startsWith("~\\"))) {
    expanded = join(homedir(), expanded.slice(2));
  }
  if (!isAbsolute(expanded)) {
    throw new ForbiddenPathError("外部文件预览仅支持绝对路径或 ~/ 开头路径");
  }
  const absPath = resolve(expanded);
  if (isBlockedExternalSecretFile(absPath)) {
    throw new ForbiddenPathError("拒绝访问：禁止读取认证凭据或私钥文件");
  }
  if (!existsSync(absPath)) {
    throw new FileNotFoundError(`文件不存在：${absPath}`);
  }
  const targetReal = realpathSync(absPath);
  if (isBlockedExternalSecretFile(targetReal)) {
    throw new ForbiddenPathError("拒绝访问：禁止读取认证凭据或私钥文件");
  }
  return { absPath, targetReal };
}

function buildFilePreviewFromTarget(opts: {
  targetReal: string;
  folderId: string;
  folderName: string;
  relPath: string;
  absPath?: string;
  external?: boolean;
  readOnlyReason?: string;
  allowLargeImage?: boolean;
}): WorkspaceFilePreview {
  const st = statSync(opts.targetReal);
  if (!st.isFile()) {
    throw new Error("只能预览文件，无法以文件内容打开目录");
  }

  const name = basename(opts.targetReal);
  const ext = extname(name).toLowerCase();
  const mime = IMAGE_MIME[ext];

  if (mime) {
    const limit = opts.allowLargeImage ? 16 * 1024 * 1024 : MAX_IMAGE_BYTES;
    if (st.size > limit) {
      return {
        kind: "binary",
        folderId: opts.folderId,
        folderName: opts.folderName,
        relPath: opts.relPath,
        ...(opts.absPath ? { absPath: opts.absPath } : {}),
        ...(opts.external ? { external: true } : {}),
        name,
        size: st.size,
        mtimeMs: st.mtimeMs,
        truncated: true
      };
    }
    const buf = readHeadBytes(opts.targetReal, limit);
    return {
      kind: "image",
      folderId: opts.folderId,
      folderName: opts.folderName,
      relPath: opts.relPath,
      ...(opts.absPath ? { absPath: opts.absPath } : {}),
      ...(opts.external ? { external: true } : {}),
      name,
      size: st.size,
      mtimeMs: st.mtimeMs,
      truncated: false,
      mimeType: mime,
      dataUrl: `data:${mime};base64,${buf.toString("base64")}`
    };
  }

  const bytesToRead = Math.min(st.size, MAX_PREVIEW_BYTES);
  const buf = readHeadBytes(opts.targetReal, bytesToRead);
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) {
      return {
        kind: "binary",
        folderId: opts.folderId,
        folderName: opts.folderName,
        relPath: opts.relPath,
        ...(opts.absPath ? { absPath: opts.absPath } : {}),
        ...(opts.external ? { external: true } : {}),
        name,
        size: st.size,
        mtimeMs: st.mtimeMs,
        truncated: false
      };
    }
  }

  const rawContent = buf.toString("utf8");
  const redacted = isRedactedConfigFile(opts.targetReal);
  const content = redacted ? (redactFileTextForBrowser(opts.targetReal, rawContent) ?? rawContent) : rawContent;
  const lineCount = content.length === 0 ? 0 : content.split("\n").length;
  const language = EXT_TO_LANG[ext] || "text";
  const kind: WorkspaceFilePreview["kind"] =
    ext === ".md" || ext === ".mdx"
      ? "markdown"
      : ext === ".html" || ext === ".htm"
        ? "html"
        : "text";
  const readOnlyReason = redacted
    ? "包含敏感凭据的配置文件在工作台中已脱敏且保持只读。"
    : opts.readOnlyReason;

  return {
    kind,
    folderId: opts.folderId,
    folderName: opts.folderName,
    relPath: opts.relPath,
    ...(opts.absPath ? { absPath: opts.absPath } : {}),
    ...(opts.external ? { external: true } : {}),
    name,
    size: st.size,
    mtimeMs: st.mtimeMs,
    truncated: st.size > MAX_PREVIEW_BYTES,
    ...(readOnlyReason ? { readOnlyReason } : {}),
    content,
    language,
    lineCount
  };
}

function writeTextAtomicallyToTarget(
  targetReal: string,
  content: string,
  options?: { expectedMtimeMs?: number; expectedSize?: number; force?: boolean; allowSymlinkLeaf?: boolean }
): void {
  const initialLstat = lstatSync(targetReal, { bigint: true });
  const st = statSync(targetReal);
  if (!initialLstat.isFile() || (!options?.allowSymlinkLeaf && initialLstat.isSymbolicLink()) || !st.isFile()) {
    throw new Error("只能编辑普通文件，无法将目录作为文件保存");
  }

  const ext = extname(targetReal).toLowerCase();
  if (IMAGE_MIME[ext]) {
    throw new Error("暂不支持在工作台中编辑二进制或图片文件");
  }
  const sample = readHeadBytes(targetReal, Math.min(st.size, 8192));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) {
      throw new Error("暂不支持在工作台中编辑二进制或图片文件");
    }
  }
  if (st.size > MAX_EDIT_BYTES) {
    throw new Error("原文件超过 512 KB 编辑上限，请使用终端编辑器修改");
  }
  const outBuf = Buffer.from(content, "utf8");
  if (outBuf.byteLength > MAX_EDIT_BYTES) {
    throw new Error("文件内容超过 512 KB 编辑上限");
  }
  if (!options?.force) {
    const mtimeChanged =
      typeof options?.expectedMtimeMs === "number" &&
      Number.isFinite(options.expectedMtimeMs) &&
      Math.abs(st.mtimeMs - options.expectedMtimeMs) > 1;
    const sizeChanged =
      typeof options?.expectedSize === "number" &&
      Number.isFinite(options.expectedSize) &&
      st.size !== options.expectedSize;
    if (mtimeChanged || sizeChanged) {
      throw new FileConflictError("文件已在磁盘上被其他操作修改，请先刷新后再保存或选择覆盖保存。");
    }
  }

  const mode = process.platform === "win32" ? 0o644 : Number(initialLstat.mode & 0o777n);
  const tmpPath = join(dirname(targetReal), `.pi-wb-edit-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmpPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, mode);
    let offset = 0;
    while (offset < outBuf.byteLength) {
      offset += writeSync(fd, outBuf, offset, outBuf.byteLength - offset);
    }
    closeSync(fd);
    fd = undefined;
    if (process.platform !== "win32") {
      try {
        chmodSync(tmpPath, mode);
      } catch {
        // Ignore on filesystems without POSIX chmod
      }
    }
    const preRenameLstat = lstatSync(targetReal, { bigint: true });
    if ((!options?.allowSymlinkLeaf && preRenameLstat.isSymbolicLink()) || !preRenameLstat.isFile()) {
      throw new ForbiddenPathError("拒绝通过符号链接写入文件");
    }
    if (!options?.force && (preRenameLstat.dev !== initialLstat.dev || preRenameLstat.ino !== initialLstat.ino)) {
      throw new FileConflictError("文件已在磁盘上被其他操作修改，请先刷新后再保存或选择覆盖保存。");
    }
    renameAtomicWithRetry(tmpPath, targetReal);
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

export function hasSymlinkSegment(rootReal: string, relPath: string): boolean {
  const rootCanon = canonicalRealpath(rootReal);
  const joined = resolve(rootCanon, relPath);
  const rel = relative(rootCanon, joined);
  if (rel) {
    let cur = rootCanon;
    for (const seg of rel.split(/[\\/]+/).filter(Boolean)) {
      cur = resolve(cur, seg);
      if (lstatSync(cur).isSymbolicLink()) return true;
    }
  }
  return !pathsEqual(joined, canonicalRealpath(joined));
}

export function readFolderFilePreview(
  folderId: string,
  folderName: string,
  folderRoot: string,
  relPath: string,
  options?: { enforcePinnedRoot?: boolean }
): WorkspaceFilePreview {
  if (!relPath) {
    throw new Error("请提供要预览的相对文件路径");
  }
  const { rootReal, targetReal, normalizedRel } = resolveConfinedPath(folderRoot, relPath);
  if (options?.enforcePinnedRoot && !pathsEqual(rootReal, folderRoot)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  if (isBlockedSecretFile(targetReal)) {
    throw new ForbiddenPathError("拒绝访问：禁止读取认证凭据文件 auth.json / mcp-auth.json");
  }
  const readOnlyReason = hasSymlinkSegment(rootReal, relPath)
    ? "不支持在工作台中直接编辑符号链接文件。"
    : undefined;
  return buildFilePreviewFromTarget({
    targetReal,
    folderId,
    folderName,
    relPath: normalizedRel,
    readOnlyReason,
    allowLargeImage: isGeneratedImagePath(normalizedRel)
  });
}

export function hasExternalSymlinkSegment(absPath: string): boolean {
  const macSystemRoots = process.platform === "darwin" ? new Set(["/tmp", "/var", "/etc"]) : null;
  let cur = absPath;
  while (true) {
    try {
      if (lstatSync(cur).isSymbolicLink()) {
        if (!macSystemRoots?.has(cur)) return true;
      }
    } catch {
      return true;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * Reads a bounded line slice (1-based inclusive, max 200 lines) of an authorized regular text file
 * for on-demand Diff context expansion. Rejects secrets, symlinks, and binaries.
 */
export function readFolderFileSlice(
  folderRoot: string,
  relPath: string,
  startLine: number,
  endLine: number,
  options?: { enforcePinnedRoot?: boolean }
): { relPath: string; startLine: number; endLine: number; totalLines: number; lines: string[] } {
  const safeStart = Math.max(1, Math.trunc(startLine));
  const safeEnd = Math.max(safeStart, Math.min(safeStart + 199, Math.trunc(endLine)));
  const preview = readFolderFilePreview("__slice__", "slice", folderRoot, relPath, options);
  if (preview.kind === "binary" || preview.kind === "image" || typeof preview.content !== "string") {
    throw new Error("目标文件不支持按文本行切片预览");
  }
  const allLines = preview.content.replace(/\r\n/g, "\n").split("\n");
  if (allLines.at(-1) === "") allLines.pop();
  const clampedStart = Math.min(safeStart, Math.max(1, allLines.length));
  const clampedEnd = Math.min(safeEnd, allLines.length);
  const sliced = clampedEnd >= clampedStart ? allLines.slice(clampedStart - 1, clampedEnd) : [];
  return {
    relPath: preview.relPath,
    startLine: clampedStart,
    endLine: clampedEnd,
    totalLines: allLines.length,
    lines: sliced
  };
}

export function readExternalFilePreview(rawPath: string): WorkspaceFilePreview {
  const { absPath, targetReal } = resolveExternalFilePath(rawPath);
  return buildFilePreviewFromTarget({
    targetReal,
    folderId: "__external__",
    folderName: dirname(absPath),
    relPath: absPath,
    absPath,
    external: true
  });
}

export function statExternalFileMeta(rawPath: string): { absPath: string; targetReal: string; mtimeMs: number; size: number } {
  const { absPath, targetReal } = resolveExternalFilePath(rawPath);
  const st = statSync(targetReal);
  if (!st.isFile()) {
    throw new Error("目标路径不是文件");
  }
  return { absPath, targetReal, mtimeMs: st.mtimeMs, size: st.size };
}

export function statFolderFileMeta(
  folderRoot: string,
  relPath: string,
  options?: { enforcePinnedRoot?: boolean }
): { rootReal: string; mtimeMs: number; size: number } {
  if (!relPath) {
    throw new Error("请提供要检查的文件路径");
  }
  const { rootReal, targetReal } = resolveConfinedPath(folderRoot, relPath);
  if (options?.enforcePinnedRoot && !pathsEqual(rootReal, folderRoot)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  if (isBlockedSecretFile(targetReal)) {
    throw new ForbiddenPathError("拒绝访问：禁止读取认证凭据文件 auth.json / mcp-auth.json");
  }
  const st = statSync(targetReal);
  if (!st.isFile()) {
    throw new Error("目标路径不是文件");
  }
  return { rootReal, mtimeMs: st.mtimeMs, size: st.size };
}

export function statFolderFileMtime(folderRoot: string, relPath: string): number {
  return statFolderFileMeta(folderRoot, relPath).mtimeMs;
}

export function writeFolderFile(
  folderId: string,
  folderName: string,
  folderRoot: string,
  relPath: string,
  content: string,
  options?: { expectedMtimeMs?: number; expectedSize?: number; force?: boolean; enforcePinnedRoot?: boolean }
): WorkspaceFilePreview {
  if (!relPath) {
    throw new Error("请提供要保存的相对文件路径");
  }
  const { rootReal, targetReal, normalizedRel } = resolveConfinedPath(folderRoot, relPath);
  if (options?.enforcePinnedRoot && !pathsEqual(rootReal, folderRoot)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  if (hasSymlinkSegment(rootReal, relPath)) {
    throw new ForbiddenPathError("拒绝通过符号链接写入文件");
  }
  if (isBlockedSecretFile(targetReal)) {
    throw new ForbiddenPathError("拒绝修改认证凭据文件 auth.json / mcp-auth.json");
  }
  if (isRedactedConfigFile(targetReal)) {
    throw new ForbiddenPathError("包含敏感凭据的 Pi 配置文件请在「配置中心」中编辑。");
  }
  writeTextAtomicallyToTarget(targetReal, content, options);

  return readFolderFilePreview(folderId, folderName, folderRoot, normalizedRel, {
    enforcePinnedRoot: options?.enforcePinnedRoot
  });
}

export function writeExternalFile(
  rawPath: string,
  content: string,
  options?: { expectedMtimeMs?: number; expectedSize?: number; force?: boolean }
): WorkspaceFilePreview {
  const { absPath, targetReal } = resolveExternalFilePath(rawPath);
  if (isBlockedExternalSecretFile(absPath) || isBlockedExternalSecretFile(targetReal)) {
    throw new ForbiddenPathError("拒绝修改认证凭据或私钥文件");
  }
  if (isRedactedConfigFile(targetReal)) {
    throw new ForbiddenPathError("包含敏感凭据的配置文件已脱敏并保持只读；Pi 配置请在「配置中心」中编辑。");
  }
  writeTextAtomicallyToTarget(targetReal, content, { ...options, allowSymlinkLeaf: true });
  return readExternalFilePreview(absPath);
}

function readHeadBytes(filePath: string, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    let offset = 0;
    while (offset < maxBytes) {
      const n = readSync(fd, buf, offset, maxBytes - offset, offset);
      if (n === 0) break;
      offset += n;
    }
    return offset === maxBytes ? buf : buf.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

export async function computeGitIndexFingerprint(repoRoot: string, headHash: string | null): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const hash = createHash("sha256");
    hash.update(headHash ?? "UNBORN");
    hash.update("\0");
    const child = spawn("git", ["--no-optional-locks", "ls-files", "--stage", "-z"], {
      windowsHide: true,
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      rejectPromise(new Error("读取 Git 暂存区指纹超时"));
    }, 6000);
    child.stdout.on("data", (chunk: Buffer) => {
      hash.update(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        rejectPromise(new Error(stderr.trim() || `git ls-files 退出码 ${code ?? "unknown"}`));
        return;
      }
      resolvePromise(hash.digest("hex").slice(0, 24));
    });
  });
}

export async function getProjectGitStatus(folders: ProjectFolder[]): Promise<GitFolderStatus[]> {
  const results: GitFolderStatus[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, folders.length) }, async () => {
    while (next < folders.length) {
      const index = next++;
      results[index] = await inspectFolderGitStatus(folders[index]!);
    }
  }));
  return results;
}

const UNMERGED_STATUS_CODES = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"]);

function parsePorcelainBranchHeader(header: string): {
  upstream?: string;
  ahead?: number;
  behind?: number;
} {
  const body = header.slice(3).trim();
  const trackIdx = body.indexOf("...");
  if (trackIdx === -1) return {};
  const rest = body.slice(trackIdx + 3);
  const bracketIdx = rest.indexOf(" [");
  const upstream = (bracketIdx === -1 ? rest : rest.slice(0, bracketIdx)).trim();
  let ahead: number | undefined;
  let behind: number | undefined;
  if (bracketIdx !== -1) {
    const bracket = rest.slice(bracketIdx + 2, rest.endsWith("]") ? -1 : undefined);
    const aheadMatch = /\bahead\s+(\d+)\b/.exec(bracket);
    const behindMatch = /\bbehind\s+(\d+)\b/.exec(bracket);
    if (aheadMatch) ahead = Number(aheadMatch[1]);
    if (behindMatch) behind = Number(behindMatch[1]);
  }
  return {
    ...(upstream ? { upstream } : {}),
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {})
  };
}

function detectGitInProgressOp(gitDirAbs: string): "merge" | "rebase" | "cherry-pick" | undefined {
  if (!gitDirAbs) return undefined;
  if (existsSync(resolve(gitDirAbs, "rebase-merge")) || existsSync(resolve(gitDirAbs, "rebase-apply"))) {
    return "rebase";
  }
  if (existsSync(resolve(gitDirAbs, "MERGE_HEAD"))) {
    return "merge";
  }
  if (existsSync(resolve(gitDirAbs, "CHERRY_PICK_HEAD"))) {
    return "cherry-pick";
  }
  return undefined;
}

async function inspectFolderGitStatus(folder: ProjectFolder): Promise<GitFolderStatus> {
  let toplevelRaw = "";
  let folderReal = "";
  let toplevelReal = "";
  let gitDirAbs = "";
  try {
    const inside = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-dir"], {
      windowsHide: true,
      cwd: folder.path,
      timeout: 4000
    });
    const lines = inside.stdout.trim().split(/\r?\n/);
    if (lines[0]?.trim() !== "true" || !lines[1]) {
      return {
        folderId: folder.folderId,
        folderName: folder.name,
        folderPath: folder.path,
        isGitRepo: false,
        branch: "",
        changes: []
      };
    }
    toplevelRaw = lines[1].trim();
    folderReal = canonicalRealpath(folder.path);
    toplevelReal = canonicalRealpath(toplevelRaw);
    if (lines[2]?.trim()) {
      gitDirAbs = resolve(folder.path, lines[2].trim());
    }
  } catch {
    return {
      folderId: folder.folderId,
      folderName: folder.name,
      folderPath: folder.path,
      isGitRepo: false,
      branch: "",
      changes: []
    };
  }

  const repoRootAuthorized = pathsEqual(folderReal, toplevelReal);
  const toplevelName = basename(toplevelReal);

  let branch = "HEAD";
  let detached = false;
  try {
    const sym = await execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      windowsHide: true,
      cwd: folder.path,
      timeout: 4000
    });
    branch = sym.stdout.trim() || "HEAD";
  } catch {
    try {
      const br = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        windowsHide: true,
        cwd: folder.path,
        timeout: 4000
      });
      const short = br.stdout.trim();
      branch = short || "HEAD";
      if (short === "HEAD") {
        const rev = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
          windowsHide: true,
          cwd: folder.path,
          timeout: 4000
        }).catch(() => null);
        branch = rev?.stdout.trim() ? `HEAD (${rev.stdout.trim()})` : "HEAD";
        detached = Boolean(rev?.stdout.trim());
      }
    } catch {
      // Empty repo before first commit
    }
  }

  let headHash: string | null = null;
  try {
    const headRes = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
      windowsHide: true,
      cwd: folder.path,
      timeout: 4000
    });
    headHash = headRes.stdout.trim() || null;
  } catch {
    headHash = null;
  }

  const statusArgs = repoRootAuthorized
    ? ["--no-optional-locks", "status", "--porcelain=v1", "--branch", "-z", "-uall"]
    : ["--no-optional-locks", "status", "--porcelain=v1", "--branch", "-z", "-uall", "--", "."];

  const [statusRes, indexFingerprint] = await Promise.all([
    execFileAsync("git", statusArgs, {
      windowsHide: true,
      cwd: folder.path,
      timeout: 6000,
      maxBuffer: 2 * 1024 * 1024
    }),
    repoRootAuthorized
      ? computeGitIndexFingerprint(folderReal, headHash).catch(() => undefined)
      : Promise.resolve(undefined)
  ]);

  const changes: GitChangedFile[] = [];
  const conflictFiles: string[] = [];
  let branchMeta: { upstream?: string; ahead?: number; behind?: number } = {};
  const tokens = statusRes.stdout.split("\0").filter(Boolean);
  let stagedCount = 0;
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]!;
    if (i === 0 && entry.startsWith("## ")) {
      branchMeta = parsePorcelainBranchHeader(entry);
      continue;
    }
    if (entry.length < 4) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const filePath = entry.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // Next NUL-delimited field is the original path when using -z
      i++;
    }
    const xy = `${x}${y}`;
    if (UNMERGED_STATUS_CODES.has(xy)) {
      conflictFiles.push(filePath);
    }
    const status = xy.trim() || "?";
    const untracked = x === "?" && y === "?";
    const staged = x !== " " && x !== "?";
    const unstaged = (y !== " " && y !== "?") || untracked;
    if (staged) stagedCount += 1;

    let mtimeMs: number | undefined;
    let size: number | undefined;
    if (repoRootAuthorized && !filePath.startsWith(".git")) {
      try {
        const full = resolve(folderReal, filePath);
        if (isPathInsideDir(folderReal, full)) {
          const st = lstatSync(full);
          if (st.isFile() || st.isSymbolicLink()) {
            mtimeMs = st.mtimeMs;
            size = st.size;
          }
        }
      } catch {
        // Deleted or unreadable entry
      }
    }

    changes.push({
      path: filePath,
      status: status === "??" ? "U" : status,
      staged,
      unstaged,
      untracked,
      ...(mtimeMs !== undefined ? { mtimeMs } : {}),
      ...(size !== undefined ? { size } : {}),
      folderId: folder.folderId,
      folderName: folder.name
    });
  }

  const inProgressOp = detectGitInProgressOp(gitDirAbs);

  return {
    folderId: folder.folderId,
    folderName: folder.name,
    folderPath: folder.path,
    isGitRepo: true,
    repoRootAuthorized,
    toplevelName,
    branch,
    detached,
    hasHead: headHash !== null,
    stagedCount,
    ...(branchMeta.upstream ? { upstream: branchMeta.upstream } : {}),
    ...(branchMeta.ahead !== undefined ? { ahead: branchMeta.ahead } : {}),
    ...(branchMeta.behind !== undefined ? { behind: branchMeta.behind } : {}),
    ...(inProgressOp ? { inProgressOp } : {}),
    ...(conflictFiles.length > 0 ? { conflictFiles } : {}),
    ...(indexFingerprint ? { indexFingerprint } : {}),
    changes
  };
}

function assertSingleFilePatch(patch: string, expectedRel: string): void {
  if (!patch) return;
  const headers = patch.split(/\r?\n/).filter((line) => line.startsWith("diff --git "));
  if (headers.length !== 1 || headers[0] !== `diff --git a/${expectedRel} b/${expectedRel}`) {
    throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
  }
}

function redactStrictlyForGitDiff(absPath: string, text: string | null): string | null {
  if (text === null) return null;
  if (Buffer.byteLength(text, "utf8") > MAX_DIFF_BYTES) {
    throw new ForbiddenPathError("拒绝访问：受保护的配置文件超过单文件大小上限，禁止查看差异");
  }
  const name = basename(absPath).toLowerCase();
  if (name === "models.json" || name === "mcp.json") {
    try {
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new ForbiddenPathError("拒绝访问：受保护的配置文件无法安全脱敏，禁止查看差异");
      }
    } catch (err) {
      if (err instanceof ForbiddenPathError) throw err;
      throw new ForbiddenPathError("拒绝访问：受保护的配置文件无法安全脱敏，禁止查看差异");
    }
  }
  const redacted = redactFileTextForBrowser(absPath, text);
  if (redacted === null) {
    throw new ForbiddenPathError("拒绝访问：受保护的配置文件无法安全脱敏，禁止查看差异");
  }
  return redacted;
}

function readConfinedFileTextForDiff(fullPath: string): { text: string | null; isBinary: boolean } {
  const noFollow = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
  let fd: number | undefined;
  try {
    fd = openSync(fullPath, fsConstants.O_RDONLY | noFollow);
    const linfo = lstatSync(fullPath);
    if (linfo.isSymbolicLink() || !linfo.isFile()) {
      throw new ForbiddenPathError("拒绝访问：受保护的配置文件符号链接或类型不可预览差异");
    }
    if (linfo.size > MAX_DIFF_BYTES) {
      throw new ForbiddenPathError("拒绝访问：受保护的配置文件超过单文件大小上限，禁止查看差异");
    }
    const buf = Buffer.alloc(linfo.size);
    let offset = 0;
    while (offset < buf.length) {
      const read = readSync(fd, buf, offset, buf.length - offset, offset);
      if (read === 0) break;
      offset += read;
    }
    const slice = buf.subarray(0, offset);
    for (let i = 0; i < Math.min(slice.length, 8192); i++) {
      if (slice[i] === 0) return { text: null, isBinary: true };
    }
    return { text: slice.toString("utf8"), isBinary: false };
  } catch (err) {
    if (err instanceof ForbiddenPathError) throw err;
    if (err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
      return { text: null, isBinary: false };
    }
    throw new ForbiddenPathError("拒绝访问：无法安全读取受保护配置文件");
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

async function readGitBlobText(rootReal: string, spec: string): Promise<{ text: string | null; isBinary: boolean }> {
  try {
    const res = await execFileAsync("git", ["show", spec], {
      windowsHide: true,
      cwd: rootReal,
      timeout: 6000,
      maxBuffer: MAX_DIFF_BYTES + 1024
    });
    const stdout = res.stdout;
    const sampleLen = Math.min(stdout.length, 8192);
    for (let i = 0; i < sampleLen; i++) {
      if (stdout.charCodeAt(i) === 0) return { text: null, isBinary: true };
    }
    return { text: stdout, isBinary: false };
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new ForbiddenPathError("拒绝访问：受保护的配置文件超过单文件大小上限，禁止查看差异");
    }
    return { text: null, isBinary: false };
  }
}

export async function getFolderGitDiff(
  folderId: string,
  folderRoot: string,
  relPath: string,
  options?: { enforcePinnedRoot?: boolean; fullContext?: boolean }
): Promise<GitFileDiffResponse> {
  const fullContext = options?.fullContext === true;
  const maxBytes = fullContext ? 1024 * 1024 : MAX_DIFF_BYTES;
  const { rootReal, normalizedRel, exists } = resolveConfinedGitRelPath(folderRoot, relPath);
  if (options?.enforcePinnedRoot && !pathsEqual(rootReal, folderRoot)) {
    throw new ForbiddenPathError("项目目录已改变");
  }
  if ([relPath, normalizedRel].some(isBlockedSecretFile)) {
    throw new ForbiddenPathError("拒绝访问：禁止查看认证凭据文件 auth.json / mcp-auth.json 差异");
  }
  if (!normalizedRel || normalizedRel === ".") {
    throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
  }
  if (exists && lstatSync(join(rootReal, normalizedRel)).isDirectory()) {
    throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
  }

  const git = (args: string[]) => execFileAsync("git", ["-c", "core.quotePath=false", "--literal-pathspecs", ...args, "--", normalizedRel], {
    cwd: rootReal, timeout: 6000, maxBuffer: 2 * 1024 * 1024, windowsHide: true
  });

  // Prevent deleted-directory or directory pathspecs from expanding into secret files (auth.json / mcp-auth.json).
  try {
    const [stagedNames, unstagedNames] = await Promise.all([
      git(["diff", "--cached", "--name-only", "-z"]),
      git(["diff", "--name-only", "-z"])
    ]);
    const touched = new Set([
      ...stagedNames.stdout.split("\0").filter(Boolean),
      ...unstagedNames.stdout.split("\0").filter(Boolean)
    ]);
    for (const file of touched) {
      if (isBlockedSecretFile(file)) {
        throw new ForbiddenPathError("拒绝访问：禁止查看认证凭据文件 auth.json / mcp-auth.json 差异");
      }
      if (file !== normalizedRel) {
        throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
      }
    }
  } catch (error) {
    if (error instanceof ForbiddenPathError) throw error;
    throw new Error("无法读取 Git 差异，请确认目录属于 Git 工作区。");
  }
  let truncated = false;
  let stagedTruncated = false;
  let unstagedTruncated = false;
  const diff = async (cached: boolean) => {
    try {
      const result = await git([
        "diff",
        "--no-ext-diff",
        "--no-color",
        ...(fullContext ? ["-U999999"] : []),
        ...(cached ? ["--cached"] : [])
      ]);
      assertSingleFilePatch(result.stdout, normalizedRel);
      return result.stdout;
    } catch (error) {
      if (error instanceof ForbiddenPathError) throw error;
      if (error instanceof Error && "code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
          && "stdout" in error && typeof error.stdout === "string") {
        assertSingleFilePatch(error.stdout, normalizedRel);
        truncated = true;
        if (cached) stagedTruncated = true;
        else unstagedTruncated = true;
        return error.stdout;
      }
      throw new Error("无法读取 Git 差异，请确认目录属于 Git 工作区。");
    }
  };
  const [staged, unstaged] = await Promise.all([diff(true), diff(false)]);
  let stagedText = staged.trimEnd();
  let unstagedText = unstaged.trimEnd();
  let combined = [stagedText, unstagedText].filter(Boolean).join("\n\n");
  let isUntracked = false;
  let isBinary = /^Binary files .* differ$/m.test(combined);
  const full = join(rootReal, normalizedRel);
  const mustRedact = isRedactedConfigFile(full);
  const hashDiff = (text: string) => computeContextInvariantDiffFingerprint(text);
  const layers: DiffLayerPayload[] = [];

  if (mustRedact && combined && !isBinary) {
    const [headBlob, indexBlob] = await Promise.all([
      readGitBlobText(rootReal, `HEAD:${normalizedRel}`),
      readGitBlobText(rootReal, `:${normalizedRel}`)
    ]);
    const worktreeBlob = exists ? readConfinedFileTextForDiff(full) : { text: null, isBinary: false };
    if (headBlob.isBinary || indexBlob.isBinary || worktreeBlob.isBinary) {
      isBinary = true;
      stagedText = "";
      unstagedText = "";
      combined = "";
    } else {
      const redactedHead = redactStrictlyForGitDiff(full, headBlob.text);
      const redactedIndex = redactStrictlyForGitDiff(full, indexBlob.text);
      const redactedWorktree = redactStrictlyForGitDiff(full, worktreeBlob.text);
      stagedText = "";
      unstagedText = "";
      const parts: string[] = [];
      if (staged.trim()) {
        const res = computeUnifiedDiff({
          displayPath: normalizedRel,
          beforeText: redactedHead,
          afterText: redactedIndex,
          ...(fullContext ? { contextLines: 999_999 } : {})
        });
        if (res.tooLarge) throw new ForbiddenPathError("拒绝访问：受保护的配置文件超过单文件大小上限，禁止查看差异");
        if (res.diff) {
          stagedText = res.diff.trimEnd();
          parts.push(res.diff);
        }
        truncated ||= res.truncated;
        stagedTruncated ||= res.truncated;
      }
      if (unstaged.trim()) {
        const res = computeUnifiedDiff({
          displayPath: normalizedRel,
          beforeText: redactedIndex,
          afterText: redactedWorktree,
          ...(fullContext ? { contextLines: 999_999 } : {})
        });
        if (res.tooLarge) throw new ForbiddenPathError("拒绝访问：受保护的配置文件超过单文件大小上限，禁止查看差异");
        if (res.diff) {
          unstagedText = res.diff.trimEnd();
          parts.push(res.diff);
        }
        truncated ||= res.truncated;
        unstagedTruncated ||= res.truncated;
      }
      combined = parts.join("\n\n");
    }
  }

  const appendCappedLayer = (
    layer: DiffLayerKind,
    text: string,
    alreadyTruncated: boolean,
    rawForHunks?: string
  ) => {
    const capped = Buffer.byteLength(text, "utf8") > maxBytes
      ? Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8")
      : text;
    const isTruncated = alreadyTruncated || capped.length < text.length;
    const parsedHunks = rawForHunks && !fullContext && !isTruncated ? parseUnifiedDiffHunks(rawForHunks) : null;
    layers.push({
      layer,
      diff: capped,
      fingerprint: hashDiff(capped),
      ...(parsedHunks && parsedHunks.hunks.length > 0
        ? {
            diffVersion: parsedHunks.diffVersion,
            hunkIds: parsedHunks.hunks.map((h) => h.hunkId)
          }
        : {}),
      ...(isTruncated ? { truncated: true } : {})
    });
  };

  if (!isBinary) {
    if (stagedText) appendCappedLayer("git-staged", stagedText, stagedTruncated, !mustRedact ? staged : undefined);
    if (unstagedText) appendCappedLayer("git-unstaged", unstagedText, unstagedTruncated, !mustRedact ? unstaged : undefined);
  }

  if (!combined && exists && !isBinary) {
    const others = await git(["ls-files", "--others", "--exclude-standard", "-z"]);
    const info = lstatSync(full);
    if (others.stdout === normalizedRel + "\0" && info.isFile() && !info.isSymbolicLink()) {
      isUntracked = true;
      if (mustRedact) {
        const worktreeBlob = readConfinedFileTextForDiff(full);
        if (worktreeBlob.isBinary) {
          isBinary = true;
        } else {
          const redactedText = redactStrictlyForGitDiff(full, worktreeBlob.text);
          const res = computeUnifiedDiff({ displayPath: normalizedRel, beforeText: null, afterText: redactedText });
          if (res.tooLarge) throw new ForbiddenPathError("拒绝访问：受保护的配置文件超过单文件大小上限，禁止查看差异");
          combined = res.diff;
          truncated = res.truncated;
        }
      } else {
        const size = info.size;
        const sample = readHeadBytes(full, Math.min(size, MAX_DIFF_BYTES));
        truncated = size > sample.length;
        for (let i = 0; i < Math.min(sample.length, 8192); i++) {
          if (sample[i] === 0) {
            isBinary = true;
            break;
          }
        }
        if (!isBinary) {
          const lines = sample.toString("utf8").split("\n");
          if (lines.at(-1) === "") lines.pop();
          const header = [
            `--- /dev/null`,
            `+++ b/${normalizedRel}`,
            `@@ -0,0 +1,${lines.length} @@`
          ];
          combined = [...header, ...lines.map((l) => `+${l}`)].join("\n");
        }
      }
      if (!isBinary && combined) {
        appendCappedLayer("git-untracked", combined, truncated);
      }
    }
  }

  if (Buffer.byteLength(combined, "utf8") > maxBytes) {
    combined = Buffer.from(combined, "utf8").subarray(0, maxBytes).toString("utf8");
    truncated = true;
  }

  return {
    folderId,
    relPath: normalizedRel,
    diff: combined,
    fingerprint: hashDiff(combined),
    layers,
    truncated,
    isUntracked,
    isBinary
  };
}
