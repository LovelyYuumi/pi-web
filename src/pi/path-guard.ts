import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import { isPathInsideDir } from "../platform/paths.js";

const BLOCKED_GLOBAL_SYMLINK_DIRS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".docker"]);

function isBlockedSensitiveTarget(relFromHome: string, targetName: string): boolean {
  const segs = relFromHome.split(/[\\/]+/).filter(Boolean);
  for (const seg of segs) {
    if (BLOCKED_GLOBAL_SYMLINK_DIRS.has(seg.toLowerCase())) return true;
  }
  const lower = targetName.toLowerCase();
  if (
    lower === "auth.json" ||
    lower === "mcp-auth.json" ||
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower.startsWith("id_rsa") ||
    lower.startsWith("id_ed25519") ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key")
  ) {
    return true;
  }
  return false;
}

function canonicalizePathPrefix(absPath: string): string {
  const tail: string[] = [];
  let cur = resolve(absPath);
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur;
  return tail.length > 0 ? resolve(base, ...tail) : base;
}

export function isSymlinkPath(filePath: string): boolean {
  try {
    return lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  } catch {
    return false;
  }
}

/**
 * Ensure `targetPath` lies strictly inside `allowedRoot` and traverses NO symlinks
 * anywhere inside `allowedRoot` (blocking `.pi/settings.json -> ~/.pi/agent/auth.json`,
 * linked `.pi/skills`, or linked `themes/` escaping scope).
 */
export function assertNoSymlinkEscape(targetPath: string, allowedRoot: string): void {
  const absRoot = resolve(allowedRoot);
  const absTarget = resolve(targetPath);
  const canonicalRoot = canonicalizePathPrefix(absRoot);
  const rel = relative(absRoot, absTarget);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || (!isPathInsideDir(absRoot, absTarget))) {
    throw new Error("目标路径超出允许的作用域目录");
  }

  // Walk each segment below allowedRoot and reject symlinks at any level.
  if (rel) {
    let cur = absRoot;
    for (const seg of rel.split(/[\\/]+/).filter(Boolean)) {
      cur = resolve(cur, seg);
      if (isSymlinkPath(cur)) {
        throw new Error("拒绝通过符号链接读取或写入受限配置路径");
      }
    }
  }

  // Verify the deepest existing ancestor inside allowedRoot also resolves canonically inside canonicalRoot.
  let probe = absTarget;
  while (!existsSync(probe)) {
    if (probe === absRoot) break;
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (existsSync(probe) && isPathInsideDir(absRoot, probe)) {
    const canonicalProbe = realpathSync(probe);
    if (!isPathInsideDir(canonicalRoot, canonicalProbe)) {
      throw new Error("拒绝访问或写入作用域目录之外的符号链接路径");
    }
  }
}

/**
 * Validates global context files (e.g. `~/.pi/agent/AGENTS.md`) with controlled symlink
 * support so dotfiles / cross-agent `.md` symlinks inside `$HOME` can be viewed and edited
 * safely without exposing sensitive credential directories or arbitrary host paths.
 */
export function resolveAllowedGlobalContextSymlink(
  targetPath: string,
  agentDir: string,
  homeDir = homedir()
): { realPath: string; isSymlink: boolean } {
  const absRoot = resolve(agentDir);
  const absTarget = resolve(targetPath);
  const rel = relative(absRoot, absTarget);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || !isPathInsideDir(absRoot, absTarget)) {
    throw new Error("目标路径超出允许的作用域目录");
  }

  // Intermediate directories strictly between `agentDir` and leaf filename must never be symlinks.
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  let cur = absRoot;
  for (let i = 0; i < segments.length - 1; i++) {
    cur = resolve(cur, segments[i]!);
    if (isSymlinkPath(cur)) {
      throw new Error("拒绝通过符号链接读取或写入受限配置路径");
    }
  }

  if (!isSymlinkPath(absTarget)) {
    assertNoSymlinkEscape(absTarget, absRoot);
    return { realPath: absTarget, isSymlink: false };
  }

  let realPath: string;
  try {
    realPath = realpathSync(absTarget);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      throw new Error("符号链接目标不存在，请检查软链指向路径");
    }
    throw new Error("无法解析符号链接真实路径");
  }

  let st;
  try {
    st = statSync(realPath);
  } catch {
    throw new Error("符号链接目标不存在，请检查软链指向路径");
  }
  if (!st.isFile()) {
    throw new Error("符号链接目标不是普通文件");
  }

  const canonicalHome = canonicalizePathPrefix(homeDir);
  if (!isPathInsideDir(canonicalHome, realPath)) {
    throw new Error("拒绝访问用户主目录之外的符号链接目标");
  }

  if (extname(realPath).toLowerCase() !== ".md") {
    throw new Error("全局上下文软链仅允许指向 .md 文件");
  }

  const relFromHome = relative(canonicalHome, realPath);
  if (isBlockedSensitiveTarget(relFromHome, basename(realPath))) {
    throw new Error("拒绝通过符号链接读取或写入受保护的敏感文件路径");
  }

  return { realPath, isSymlink: true };
}
