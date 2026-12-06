import { existsSync, realpathSync } from "node:fs";

/**
 * Resolves a path to its OS-native canonical real path.
 * On Windows, `realpathSync.native` calls `GetFinalPathNameByHandleW` so 8.3 short
 * path segments (such as `C:\Users\RUNNER~1\...`) expand to the same canonical long
 * path returned by `git rev-parse --show-toplevel`.
 */
export function canonicalRealpath(p: string): string {
  return typeof realpathSync.native === "function" ? realpathSync.native(p) : realpathSync(p);
}

/**
 * Normalise a path for equality / containment comparison.
 * Windows paths are compared case-insensitively and with `/` separators.
 */
export function normalizePathForCompare(p: string, platform: NodeJS.Platform = process.platform): string {
  let out = platform === "win32" ? p.replaceAll("\\", "/") : p;
  // Collapse duplicate separators but keep a leading UNC `//`.
  const unc = out.startsWith("//");
  out = out.replace(/\/{2,}/g, "/");
  if (unc) out = "/" + out;
  // Strip trailing slash except for a bare root (`/` or `c:/`).
  if (out.length > 1 && out.endsWith("/") && !/^[A-Za-z]:\/$/.test(out)) out = out.slice(0, -1);
  return platform === "win32" ? out.toLowerCase() : out;
}

export function pathsEqual(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizePathForCompare(a, platform) === normalizePathForCompare(b, platform);
}

/** True when `candidate` equals `root` or lives under it (respecting path boundaries). */
export function isPathInsideDir(root: string, candidate: string, platform: NodeJS.Platform = process.platform): boolean {
  const r = normalizePathForCompare(root, platform);
  const c = normalizePathForCompare(candidate, platform);
  if (c === r) return true;
  const prefix = r.endsWith("/") ? r : r + "/";
  return c.startsWith(prefix);
}

/** Mounted Windows drive roots (`C:\`, `D:\`, …) so users can switch drives in the folder browser. */
export function listWindowsDriveRoots(
  exists: (p: string) => boolean = existsSync
): Array<{ name: string; path: string }> {
  const letters = ["C", ..."ABDEFGHIJKLMNOPQRSTUVWXYZ".split("")];
  const out: Array<{ name: string; path: string }> = [];
  for (const letter of letters) {
    const root = `${letter}:\\`;
    try {
      if (exists(root)) out.push({ name: `${letter}:`, path: root });
    } catch {
      // Ignore unreadable or disconnected drives.
    }
  }
  return out;
}
