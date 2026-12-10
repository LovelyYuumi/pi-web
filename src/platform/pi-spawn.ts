import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface PiInvocation {
  file: string;
  args: string[];
  resolvedBinaryPath: string;
}

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);

interface CachedPathEntry {
  value: string | null;
  expiresAt: number;
}

interface CachedInvocationBase {
  file: string;
  prefixArgs: readonly string[];
  resolvedBinaryPath: string;
  expiresAt: number;
}

const PATH_HIT_TTL_MS = 60_000;
const PATH_MISS_TTL_MS = 5_000;
const pathLookupCache = new Map<string, CachedPathEntry>();
const invocationCache = new Map<string, CachedInvocationBase>();

/** Clear cached PATH and shim resolutions (used by tests and after installing managed binaries). */
export function clearPiSpawnCache(): void {
  pathLookupCache.clear();
  invocationCache.clear();
}

/** Marker embedded in Windows shims created by Pi Studio's managed Pi linker. */
export const MANAGED_PI_SHIM_MARKER = "pi-studio-managed-pi";

/**
 * Parse a Pi Studio managed Windows `.cmd` shim and return the target `.exe` binary it launches.
 * Lets Pi Studio spawn the managed `pi.exe` directly with `shell: false` instead of `cmd.exe`.
 */
export function parseManagedExeCmdShim(cmdFilePath: string, content?: string): string | null {
  let text = content;
  if (text === undefined) {
    try {
      text = readFileSync(cmdFilePath, "utf8");
    } catch {
      return null;
    }
  }
  if (!text.includes(MANAGED_PI_SHIM_MARKER)) return null;
  const match = /^"([^"\r\n]+?\.exe)"\s+%\*\s*$/im.exec(text);
  return match ? match[1]! : null;
}

/**
 * Parse an npm-generated `.cmd` shim and return the JavaScript entry it launches.
 * Handles the usual `"%dp0%\node_modules\pkg\bin\cli.js"` / `"%~dp0\..."` forms.
 * Returns null for batch files that do not simply run a JS entry through node.
 */
export function parseNpmCmdShim(cmdFilePath: string, content?: string): string | null {
  let text = content;
  if (text === undefined) {
    try {
      text = readFileSync(cmdFilePath, "utf8");
    } catch {
      return null;
    }
  }
  const flavor = /^[A-Za-z]:|\\/.test(cmdFilePath) ? path.win32 : path;
  const dir = flavor.dirname(cmdFilePath);
  const pattern = /"(?:%~dp0%?|%dp0%)[\\/]+([^"\r\n]+?\.(?:c|m)?js)"/gi;
  let match: RegExpExecArray | null;
  let found: string | null = null;
  while ((match = pattern.exec(text)) !== null) {
    found = match[1]!;
  }
  if (!found) return null;
  return flavor.resolve(dir, ...found.split(/[\\/]+/));
}

/** Locate `cmd` on PATH using `where` (Windows, preferring real executables) or `which`. */
export function resolveCommandOnPath(cmd: string, platform: NodeJS.Platform = process.platform): string | null {
  const cacheKey = `${platform}\0${cmd}\0${process.env.PATH ?? ""}`;
  const now = Date.now();
  const cached = pathLookupCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    if (cached.value === null || existsSync(cached.value)) {
      return cached.value;
    }
    pathLookupCache.delete(cacheKey);
  }

  const tool = platform === "win32" ? "where" : "which";
  let resolved: string | null = null;
  try {
    const res = spawnSync(tool, [cmd], { encoding: "utf8", shell: false, timeout: 3000, windowsHide: true });
    if (res.status === 0) {
      const lines = (res.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length > 0) {
        if (platform === "win32") {
          const exe = lines.find((l) => /\.exe$/i.test(l));
          if (exe) {
            resolved = exe;
          } else {
            // npm installs an extensionless POSIX shim first on PATH; prefer the .cmd shim,
            // which resolvePiInvocation knows how to launch.
            const shim = lines.find((l) => /\.(cmd|bat)$/i.test(l));
            resolved = shim ?? lines[0]!;
          }
        } else {
          resolved = lines[0]!;
        }
      }
    }
  } catch {
    resolved = null;
  }

  pathLookupCache.set(cacheKey, {
    value: resolved,
    expiresAt: now + (resolved ? PATH_HIT_TTL_MS : PATH_MISS_TTL_MS)
  });
  return resolved;
}

/**
 * Work out how to launch the Pi binary without a shell.
 * Windows cannot execute npm `.cmd` shims or JS files directly with `shell: false`,
 * so those are routed through node (or, as a last resort, cmd.exe).
 */
export function resolvePiInvocation(
  piBin: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  deps: {
    findOnPath?: (cmd: string) => string | null;
    exists?: (p: string) => boolean;
    parseShim?: (cmdPath: string) => string | null;
    execPath?: string;
    comspec?: string;
  } = {}
): PiInvocation {
  if (platform !== "win32") {
    return { file: piBin, args, resolvedBinaryPath: piBin };
  }

  const useCache =
    !deps.findOnPath &&
    !deps.exists &&
    !deps.parseShim &&
    !deps.execPath &&
    !deps.comspec;
  const cacheKey = useCache
    ? `${platform}\0${piBin}\0${process.env.PATH ?? ""}\0${process.execPath}\0${process.env.COMSPEC ?? ""}`
    : "";

  if (useCache) {
    const cached = invocationCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        file: cached.file,
        args: cached.prefixArgs.length > 0 ? [...cached.prefixArgs, ...args] : args,
        resolvedBinaryPath: cached.resolvedBinaryPath
      };
    }
  }

  const exists = deps.exists ?? existsSync;
  const findOnPath = deps.findOnPath ?? ((c: string) => resolveCommandOnPath(c, "win32"));
  const parseShim = deps.parseShim ?? ((p: string) => parseNpmCmdShim(p));
  const execPath = deps.execPath ?? process.execPath;

  let file: string;
  let prefixArgs: string[] = [];
  let resolvedBinaryPath: string;

  const ext = path.extname(piBin).toLowerCase();
  if (JS_EXTENSIONS.has(ext)) {
    file = execPath;
    prefixArgs = [piBin];
    resolvedBinaryPath = path.resolve(piBin);
  } else {
    let target = piBin;
    const hasSeparator = piBin.includes("/") || piBin.includes("\\");
    if (!hasSeparator && !path.isAbsolute(piBin)) {
      target = findOnPath(piBin) ?? piBin;
    }

    const targetExt = path.extname(target).toLowerCase();
    if (targetExt === ".cmd" || targetExt === ".bat") {
      const managedExe = !deps.parseShim ? parseManagedExeCmdShim(target) : null;
      if (managedExe && exists(managedExe)) {
        file = managedExe;
        resolvedBinaryPath = managedExe;
      } else {
        const entry = parseShim(target);
        if (entry && exists(entry)) {
          file = execPath;
          prefixArgs = [entry];
          resolvedBinaryPath = target;
        } else {
          const comspec = deps.comspec ?? process.env.COMSPEC ?? "cmd.exe";
          file = comspec;
          prefixArgs = ["/d", "/s", "/c", target];
          resolvedBinaryPath = target;
        }
      }
    } else {
      file = target;
      resolvedBinaryPath = target;
    }
  }

  if (useCache) {
    invocationCache.set(cacheKey, {
      file,
      prefixArgs,
      resolvedBinaryPath,
      expiresAt: Date.now() + PATH_HIT_TTL_MS
    });
  }
  return {
    file,
    args: prefixArgs.length > 0 ? [...prefixArgs, ...args] : args,
    resolvedBinaryPath
  };
}

/** Convenience for building a `where`-style diagnostic hint. */
export function pathLookupCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "where pi" : "which pi";
}
