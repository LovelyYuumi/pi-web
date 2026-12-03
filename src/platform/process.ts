import { spawn, type ChildProcess } from "node:child_process";

/**
 * Kill a process and its descendants.
 * - Windows: `taskkill /PID <pid> /T /F` so stdio MCP servers and shells never orphan.
 * - POSIX: signal the process group when `killGroup` is set, otherwise the single pid.
 */
export function killPidTree(
  pid: number | undefined,
  opts: { signal?: NodeJS.Signals; killGroup?: boolean; platform?: NodeJS.Platform } = {}
): void {
  if (!pid || pid <= 0) return;
  const platform = opts.platform ?? process.platform;
  if (platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        shell: false
      });
      killer.on("error", () => {});
      killer.unref();
    } catch {
      // The process may already have exited.
    }
    return;
  }
  const signal = opts.signal ?? "SIGTERM";
  if (opts.killGroup) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Fall through to the single process.
    }
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already exited.
  }
}

/**
 * Graceful-then-forceful child termination.
 * POSIX: SIGTERM, then SIGKILL after `graceMs`. Windows: tree kill immediately
 * (there is no graceful console signal for a detached child).
 */
export function terminateChild(
  child: ChildProcess,
  opts: { graceMs?: number; killGroup?: boolean; platform?: NodeJS.Platform } = {}
): void {
  const platform = opts.platform ?? process.platform;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (platform === "win32") {
    killPidTree(child.pid, { platform });
    return;
  }
  killPidTree(child.pid, { signal: "SIGTERM", killGroup: opts.killGroup, platform });
  const graceMs = opts.graceMs ?? 450;
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      killPidTree(child.pid, { signal: "SIGKILL", killGroup: opts.killGroup, platform });
    }
  }, graceMs);
  timer.unref();
}

/** Register process shutdown signals appropriate for the host OS. */
export function registerShutdownSignals(
  handler: () => void,
  platform: NodeJS.Platform = process.platform
): void {
  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
  if (platform === "win32") {
    process.on("SIGBREAK", handler);
  } else {
    process.on("SIGHUP", handler);
  }
}
