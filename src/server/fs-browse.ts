import { execFile } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { FsBrowseEntry, FsBrowseResponse, NativeDirectoryPickResult } from "../shared/types.js";

const execFileAsync = promisify(execFile);

export async function openInFinder(target: string): Promise<void> {
  const args = statSync(target).isDirectory()
    ? ["-b", "com.apple.finder", target]
    : ["-R", target];
  await execFileAsync("/usr/bin/open", args, { timeout: 5000 });
}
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
 * Invokes macOS native Finder folder chooser when available.
 * Returns `{ supported: false }` on non-macOS or when disabled in automated tests.
 */
export async function pickNativeDirectory(): Promise<NativeDirectoryPickResult> {
  if (process.env.PI_WEB_DISABLE_NATIVE_PICKER === "1" || process.platform !== "darwin") {
    return { supported: false };
  }

  try {
    const { stdout } = await execFileAsync(
      "osascript",
      ["-e", 'POSIX path of (choose folder with prompt "选择要添加到 Pi Studio 项目的本地目录")'],
      { timeout: 120_000, maxBuffer: 64 * 1024 }
    );
    const trimmed = stdout.trim().replace(/\/+$/, "");
    if (!trimmed) {
      return { supported: true, cancelled: true };
    }
    const canonical = realpathSync(trimmed);
    return {
      supported: true,
      cancelled: false,
      path: canonical,
      name: basename(canonical) || canonical
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const stderr = (err as { stderr?: string }).stderr || "";
    if (msg.includes("-128") || stderr.includes("-128") || /cancel/i.test(msg + stderr)) {
      return { supported: true, cancelled: true };
    }
    return { supported: false };
  }
}
