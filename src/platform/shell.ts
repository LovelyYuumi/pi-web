import { existsSync } from "node:fs";
import { resolveCommandOnPath } from "./pi-spawn.js";

export interface ShellResolveOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  findOnPath?: (cmd: string) => string | null;
}

/**
 * Pick the interactive shell for the workbench terminal.
 * Windows: preferred → pwsh → powershell → Git Bash → COMSPEC/cmd.
 * POSIX: preferred → $SHELL → zsh → bash → sh.
 */
export function resolveInteractiveShell(preferredShell?: string, opts: ShellResolveOptions = {}): string {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;
  const findOnPath = opts.findOnPath ?? ((c: string) => resolveCommandOnPath(c, platform));

  const preferred = preferredShell?.trim();
  if (preferred && exists(preferred)) return preferred;

  if (platform === "win32") {
    const pwsh = findOnPath("pwsh.exe");
    if (pwsh) return pwsh;
    const powershell = findOnPath("powershell.exe");
    if (powershell) return powershell;
    const gitBash = [
      "C:\\Program Files\\Git\\bin\\bash.exe",
      "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
      "C:\\Program Files (x86)\\Git\\bin\\bash.exe"
    ].find((p) => exists(p));
    if (gitBash) return gitBash;
    return env.COMSPEC || "cmd.exe";
  }

  const candidates = [env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].filter((x): x is string => Boolean(x));
  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }
  return "/bin/sh";
}

/**
 * Pick a POSIX-compatible `sh`/`bash` binary for executing `.sh` scripts (e.g. `.pi/worktree-setup.sh`).
 * On Windows, prefers Git Bash installations over `C:\Windows\System32\bash.exe` (WSL launcher).
 */
export function resolvePosixShell(opts: ShellResolveOptions = {}): string {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;
  const findOnPath = opts.findOnPath ?? ((c: string) => resolveCommandOnPath(c, platform));

  if (platform === "win32") {
    const programFiles = env.PROGRAMFILES?.trim();
    const programFilesX86 = env["PROGRAMFILES(X86)"]?.trim();
    const gitBashCandidates = [
      ...(programFiles ? [`${programFiles}\\Git\\bin\\bash.exe`, `${programFiles}\\Git\\usr\\bin\\bash.exe`] : []),
      "C:\\Program Files\\Git\\bin\\bash.exe",
      "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
      ...(programFilesX86
        ? [`${programFilesX86}\\Git\\bin\\bash.exe`, `${programFilesX86}\\Git\\usr\\bin\\bash.exe`]
        : []),
      "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
      "C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe"
    ];
    for (const candidate of gitBashCandidates) {
      if (exists(candidate)) return candidate;
    }
    const onPath = findOnPath("bash.exe");
    if (onPath && !/\\system32\\bash\.exe$/i.test(onPath)) {
      return onPath;
    }
    return onPath || "bash";
  }

  if (exists("/bin/bash")) return "/bin/bash";
  if (exists("/bin/sh")) return "/bin/sh";
  return "sh";
}
