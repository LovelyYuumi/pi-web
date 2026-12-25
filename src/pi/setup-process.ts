import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path, { posix as posixPath, win32 as win32Path } from "node:path";
import { parseNpmCmdShim, resolveCommandOnPath, resolvePiInvocation } from "../platform/pi-spawn.js";
import { killPidTree } from "../platform/process.js";
import { attachJsonlLineReader } from "./jsonl.js";

interface SetupProcessOptions {
  env?: NodeJS.ProcessEnv;
  onResultLine?: (line: string) => void;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
}

/**
 * Ensures child setup installers (`pi install`, `npm`) can always locate `node` and `npm`
 * across macOS, Windows, and Linux — even when the daemon was launched with a stripped PATH.
 * Appends fallback bin dirs without disturbing the user's existing PATH precedence.
 */
export function buildSetupEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: NodeJS.ProcessEnv,
  opts: { platform?: NodeJS.Platform; execPath?: string; homeDir?: string } = {}
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv, ...extraEnv };
  const platform = opts.platform ?? process.platform;
  const isWin = platform === "win32";
  const pathMod = isWin ? win32Path : posixPath;
  const sep = isWin ? ";" : ":";
  const execPath = opts.execPath ?? process.execPath;
  const homeDir = opts.homeDir ?? homedir();

  let pathKey = "PATH";
  const rawSegments: string[] = [];
  if (isWin) {
    const pathKeys = Object.keys(merged).filter((k) => k.toLowerCase() === "path");
    if (pathKeys.length > 0) {
      pathKey = pathKeys[0]!;
      for (const k of pathKeys) {
        if (typeof merged[k] === "string" && merged[k]) rawSegments.push(merged[k]!);
        if (k !== pathKey) delete merged[k];
      }
    }
  } else if (typeof merged.PATH === "string" && merged.PATH) {
    rawSegments.push(merged.PATH);
  }

  const current: string[] = [];
  const seen = new Set<string>();
  const addDir = (raw: string) => {
    const clean = raw.trim().replace(/^"(.*)"$/, "$1");
    if (!clean) return;
    const key = isWin ? clean.toLowerCase() : clean;
    if (seen.has(key)) return;
    seen.add(key);
    current.push(clean);
  };

  for (const seg of rawSegments) {
    for (const part of seg.split(sep)) addDir(part);
  }

  const fallbacks: string[] = [];
  if (execPath) {
    const execDir = pathMod.dirname(execPath);
    if (execDir && pathMod.isAbsolute(execDir)) fallbacks.push(execDir);
  }
  if (isWin) {
    const appData = Object.entries(merged).find(([k]) => k.toLowerCase() === "appdata")?.[1];
    const localAppData = Object.entries(merged).find(([k]) => k.toLowerCase() === "localappdata")?.[1];
    if (appData) fallbacks.push(win32Path.join(appData, "npm"));
    if (localAppData) {
      fallbacks.push(win32Path.join(localAppData, "Volta", "bin"));
      fallbacks.push(win32Path.join(localAppData, "pnpm"));
    }
    if (homeDir) fallbacks.push(win32Path.join(homeDir, "scoop", "shims"));
  } else if (platform === "darwin") {
    fallbacks.push("/opt/homebrew/bin", "/usr/local/bin");
  } else {
    fallbacks.push("/usr/local/bin");
  }

  for (const dir of fallbacks) addDir(dir);
  merged[pathKey] = current.join(sep);
  return merged;
}

export function runSetupProcess(
  file: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  { env, onResultLine, onStdout, onStderr }: SetupProcessOptions = {}
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    // Windows cannot run .cmd shims or JS entry files directly without a shell; POSIX is a no-op.
    const invocation = resolvePiInvocation(file, args);
    const subprocess = spawn(invocation.file, invocation.args, {
      cwd,
      env: buildSetupEnv(process.env, env),
      stdio: ["ignore", onStdout ? "pipe" : "ignore", onStderr ? "pipe" : "ignore", onResultLine ? "pipe" : "ignore"],
      signal,
      // Stop the installer and its subprocesses together on cancellation.
      detached: process.platform !== "win32",
      windowsHide: true
    });
    if (onStdout) subprocess.stdout?.on("data", onStdout);
    if (onStderr) subprocess.stderr?.on("data", onStderr);
    const resultPipe = subprocess.stdio[3] as NodeJS.ReadableStream | null;
    const detach = resultPipe && onResultLine ? attachJsonlLineReader(resultPipe, onResultLine) : undefined;
    const stopGroup = () => {
      if (!subprocess.pid) return;
      // POSIX: signal the detached process group. Windows: taskkill the whole tree.
      killPidTree(subprocess.pid, { killGroup: true });
    };
    signal.addEventListener("abort", stopGroup, { once: true });
    subprocess.on("error", () => {});
    subprocess.once("close", (code) => {
      detach?.();
      signal.removeEventListener("abort", stopGroup);
      resolve(code === 0 && !signal.aborted);
    });
  });
}

export function npmCommand(
  args: string[],
  deps: {
    platform?: NodeJS.Platform;
    execPath?: string;
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    exists?: (p: string) => boolean;
    findOnPath?: (cmd: string) => string | null;
    parseShim?: (cmdPath: string) => string | null;
    comspec?: string;
  } = {}
): { file: string; args: string[] } {
  const platform = deps.platform ?? process.platform;
  const execPath = deps.execPath ?? process.execPath;
  const exists = deps.exists ?? existsSync;

  if (platform !== "win32") {
    const siblingNpm = posixPath.join(posixPath.dirname(execPath), "npm");
    return { file: exists(siblingNpm) ? siblingNpm : "npm", args };
  }

  // Standard Windows Node installer places npm-cli.js beside node.exe.
  const npmEntry = win32Path.join(win32Path.dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (exists(npmEntry)) {
    return { file: execPath, args: [npmEntry, ...args] };
  }

  // Volta, Scoop, fnm, nvm-windows, and custom prefixes expose npm via PATH or standard fallback dirs.
  const findOnPath = deps.findOnPath ?? ((c: string) => resolveCommandOnPath(c, "win32"));
  const parseShim = deps.parseShim ?? ((p: string) => parseNpmCmdShim(p));
  const comspec = deps.comspec ?? process.env.COMSPEC ?? "cmd.exe";

  const tryCandidate = (candidate: string): { file: string; args: string[] } | null => {
    const ext = path.win32.extname(candidate).toLowerCase();
    if (ext === ".exe") return { file: candidate, args };
    if (ext === ".cmd" || ext === ".bat") {
      const entry = parseShim(candidate);
      if (entry && exists(entry)) return { file: execPath, args: [entry, ...args] };
      return { file: comspec, args: ["/d", "/s", "/c", candidate, ...args] };
    }
    return null;
  };

  const onPath = findOnPath("npm");
  if (onPath) {
    const resolved = tryCandidate(onPath);
    if (resolved) return resolved;
  }

  // Probe standard Windows package-manager dirs in case daemon PATH was stripped.
  const augEnv = buildSetupEnv(deps.env ?? process.env, undefined, {
    platform: "win32",
    execPath,
    homeDir: deps.homeDir
  });
  const pathVal = Object.entries(augEnv).find(([k]) => k.toLowerCase() === "path")?.[1] ?? "";
  for (const dir of pathVal.split(";").filter(Boolean)) {
    for (const name of ["npm.exe", "npm.cmd"]) {
      const candidate = win32Path.join(dir, name);
      if (!exists(candidate)) continue;
      const resolved = tryCandidate(candidate);
      if (resolved) return resolved;
    }
  }

  // Use bare `npm` so Windows PATHEXT resolves both npm.exe (Volta) and npm.cmd.
  return { file: comspec, args: ["/d", "/s", "/c", "npm", ...args] };
}
