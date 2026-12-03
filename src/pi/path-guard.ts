import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { isPathInsideDir } from "../platform/paths.js";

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
