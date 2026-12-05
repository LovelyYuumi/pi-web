import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface PiInvocation {
  file: string;
  args: string[];
  resolvedBinaryPath: string;
}

const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);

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
  const tool = platform === "win32" ? "where" : "which";
  try {
    const res = spawnSync(tool, [cmd], { encoding: "utf8", shell: false, timeout: 3000, windowsHide: true });
    if (res.status !== 0) return null;
    const lines = (res.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return null;
    if (platform === "win32") {
      const exe = lines.find((l) => /\.exe$/i.test(l));
      if (exe) return exe;
      // npm installs an extensionless POSIX shim first on PATH; prefer the .cmd shim,
      // which resolvePiInvocation knows how to launch.
      const shim = lines.find((l) => /\.(cmd|bat)$/i.test(l));
      if (shim) return shim;
    }
    return lines[0]!;
  } catch {
    return null;
  }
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
  const exists = deps.exists ?? existsSync;
  const findOnPath = deps.findOnPath ?? ((c: string) => resolveCommandOnPath(c, "win32"));
  const parseShim = deps.parseShim ?? ((p: string) => parseNpmCmdShim(p));
  const execPath = deps.execPath ?? process.execPath;

  const ext = path.extname(piBin).toLowerCase();
  if (JS_EXTENSIONS.has(ext)) {
    return { file: execPath, args: [piBin, ...args], resolvedBinaryPath: path.resolve(piBin) };
  }

  let target = piBin;
  const hasSeparator = piBin.includes("/") || piBin.includes("\\");
  if (!hasSeparator && !path.isAbsolute(piBin)) {
    target = findOnPath(piBin) ?? piBin;
  }

  const targetExt = path.extname(target).toLowerCase();
  if (targetExt === ".cmd" || targetExt === ".bat") {
    const entry = parseShim(target);
    if (entry && exists(entry)) {
      return { file: execPath, args: [entry, ...args], resolvedBinaryPath: target };
    }
    const comspec = deps.comspec ?? process.env.COMSPEC ?? "cmd.exe";
    return { file: comspec, args: ["/d", "/s", "/c", target, ...args], resolvedBinaryPath: target };
  }
  return { file: target, args, resolvedBinaryPath: target };
}

/** Convenience for building a `where`-style diagnostic hint. */
export function pathLookupCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "where pi" : "which pi";
}
