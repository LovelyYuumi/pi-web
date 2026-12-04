import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pickDirectoryNative, revealInFileManager } from "../platform/fs-ui.js";
import { listWindowsDriveRoots } from "../platform/paths.js";
import type { FsBrowseEntry, FsBrowseResponse, NativeDirectoryPickResult } from "../shared/types.js";

export { revealInFileManager };
/** @deprecated Kept as an alias; use `revealInFileManager`. */
export const openInFinder = revealInFileManager;
const MAX_DIR_ENTRIES = 300;

function expandHome(rawPath: string): string {
  const trimmed = rawPath.trim();
  const home = homedir();
  if (!trimmed || trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(home, trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Authenticated, read-only local directory browser for selecting project folders.
 * Lists subdirectories only (never files or file contents).
 */
export function browseLocalDirectories(rawPath?: string, showHidden = false): FsBrowseResponse {
  const homePath = realpathSync(homedir());
  const targetInput = rawPath && rawPath.trim() ? expandHome(rawPath) : homePath;
  const resolved = resolve(targetInput);

  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`目录不存在或不可访问：${resolved}`);
  }

  const currentPath = realpathSync(resolved);
  const parent = dirname(currentPath);
  const parentPath = parent !== currentPath ? parent : null;

  const quickCandidates = [
    { name: "主目录 (~)", path: homePath },
    { name: "Desktop", path: join(homePath, "Desktop") },
    { name: "Documents", path: join(homePath, "Documents") },
    { name: "Projects", path: join(homePath, "Projects") },
    { name: "Developer", path: join(homePath, "Developer") },
    { name: "Code", path: join(homePath, "Code") },
    { name: "Workspace", path: join(homePath, "Workspace") }
  ];
  const quickRoots: Array<{ name: string; path: string }> = [];
  const seenQuick = new Set<string>();
  for (const c of quickCandidates) {
    try {
      if (existsSync(c.path) && statSync(c.path).isDirectory()) {
        const real = realpathSync(c.path);
        if (!seenQuick.has(real)) {
          seenQuick.add(real);
          quickRoots.push({ name: c.name, path: real });
        }
      }
    } catch {
      // ignore inaccessible quick root
    }
  }

  if (process.platform === "win32") {
    for (const drive of listWindowsDriveRoots()) {
      if (!seenQuick.has(drive.path)) {
        seenQuick.add(drive.path);
        quickRoots.push(drive);
      }
    }
  }

  const directories: FsBrowseEntry[] = [];
  try {
    const entries = readdirSync(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!showHidden && entry.name.startsWith(".")) continue;
      const full = join(currentPath, entry.name);
      let isDir = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDir = statSync(full).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      let isGitRepo = false;
      try {
        isGitRepo = existsSync(join(full, ".git"));
      } catch {
        isGitRepo = false;
      }
      directories.push({
        name: entry.name,
        path: full,
        isGitRepo
      });
    }
  } catch {
    throw new Error(`无法读取目录内容（可能缺少权限）：${currentPath}`);
  }

  directories.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  if (directories.length > MAX_DIR_ENTRIES) {
    directories.length = MAX_DIR_ENTRIES;
  }

  return {
    currentPath,
    parentPath,
    homePath,
    quickRoots,
    directories
  };
}

/**
 * Invokes the host's native folder chooser (Finder / Windows folder dialog / zenity / kdialog).
 * Returns `{ supported: false }` when unavailable or disabled in automated tests.
 */
export async function pickNativeDirectory(): Promise<NativeDirectoryPickResult> {
  const outcome = await pickDirectoryNative();
  if (!outcome.supported) return { supported: false };
  const rawPaths = outcome.paths?.length ? outcome.paths : outcome.path ? [outcome.path] : [];
  if (outcome.cancelled || rawPaths.length === 0) return { supported: true, cancelled: true };
  const seen = new Set<string>();
  const folders: Array<{ path: string; name: string }> = [];
  for (const raw of rawPaths) {
    try {
      const canonical = realpathSync(raw);
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      folders.push({ path: canonical, name: basename(canonical) || canonical });
    } catch {
      // Skip invalid or vanished directory entry.
    }
  }
  if (folders.length === 0) return { supported: true, cancelled: true };
  return {
    supported: true,
    cancelled: false,
    path: folders[0]!.path,
    name: folders[0]!.name,
    paths: folders.map((f) => f.path),
    folders
  };
}
