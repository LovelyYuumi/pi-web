import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { DaemonInfo } from "../shared/types.js";

export function resolveStateDir(): string {
  const custom = process.env.PI_WEB_STATE_DIR?.trim();
  const dir = custom ? resolve(custom) : join(homedir(), ".pi", "studio");
  if (!custom && !existsSync(dir)) {
    const legacyDir = join(homedir(), ".pi-web");
    if (existsSync(legacyDir)) {
      try {
        const piParent = join(homedir(), ".pi");
        if (!existsSync(piParent)) {
          mkdirSync(piParent, { recursive: true, mode: 0o700 });
        }
        renameSync(legacyDir, dir);
      } catch {
        // Fall through to creating the new state directory cleanly if rename fails
      }
    }
  }
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== "win32") {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Best-effort on filesystems that ignore POSIX modes
    }
  }
  return dir;
}

export function getDaemonInfoPath(stateDir = resolveStateDir()): string {
  return join(stateDir, "daemon.json");
}

export function getControlTokenPath(stateDir = resolveStateDir()): string {
  return join(stateDir, "control.token");
}

export function getDaemonLockPath(stateDir = resolveStateDir()): string {
  return join(stateDir, "daemon.lock");
}

export function getDaemonLogPath(stateDir = resolveStateDir()): string {
  return join(stateDir, "daemon.log");
}

export function getProjectsStorePath(stateDir = resolveStateDir()): string {
  return join(stateDir, "projects.json");
}

export function getBrowserSessionsPath(stateDir = resolveStateDir()): string {
  return join(stateDir, "browser-sessions.json");
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Rename with a short bounded retry on EPERM/EBUSY/EACCES, which Windows raises while
 * antivirus or the search indexer briefly holds the freshly written file.
 */
export function renameAtomicWithRetry(
  tmpPath: string,
  filePath: string,
  opts: { maxAttempts?: number; baseDelayMs?: number; renameFn?: typeof renameSync; sleep?: (ms: number) => void } = {}
): void {
  const maxAttempts = opts.maxAttempts ?? 6;
  const baseDelayMs = opts.baseDelayMs ?? 10;
  const rename = opts.renameFn ?? renameSync;
  const sleep = opts.sleep ?? sleepSync;
  for (let attempt = 1; ; attempt++) {
    try {
      rename(tmpPath, filePath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= maxAttempts) throw error;
      sleep(baseDelayMs * attempt);
    }
  }
}

export function writeAtomicSecure(filePath: string, content: string | Uint8Array, options?: { mode?: number }): void {
  const mode = options?.mode ?? 0o600;
  const suffix = Math.random().toString(36).slice(2, 8);
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${suffix}`;
  const fd = openSync(tmpPath, "wx", mode);
  try {
    writeFileSync(fd, content, "utf8");
  } finally {
    closeSync(fd);
  }
  if (process.platform !== "win32") {
    try {
      chmodSync(tmpPath, mode);
    } catch {
      // ignore
    }
  }
  renameAtomicWithRetry(tmpPath, filePath);
}

export function writeDaemonInfo(info: DaemonInfo, stateDir = resolveStateDir()): void {
  writeAtomicSecure(getDaemonInfoPath(stateDir), JSON.stringify(info, null, 2) + "\n");
}

export function readDaemonInfo(stateDir = resolveStateDir()): DaemonInfo | null {
  const path = getDaemonInfoPath(stateDir);
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as DaemonInfo;
    if (!parsed || typeof parsed.port !== "number" || typeof parsed.instanceId !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function removeDaemonFiles(instanceId?: string, stateDir = resolveStateDir()): void {
  const info = readDaemonInfo(stateDir);
  if (instanceId && info && info.instanceId !== instanceId) {
    // Another daemon owns the state files now; do not delete them.
    return;
  }
  try {
    rmSync(getDaemonInfoPath(stateDir), { force: true });
  } catch {
    // ignore
  }
  try {
    rmSync(getControlTokenPath(stateDir), { force: true });
  } catch {
    // ignore
  }
}

export function writeControlToken(token: string, stateDir = resolveStateDir()): void {
  writeAtomicSecure(getControlTokenPath(stateDir), `${token}\n`);
}

export function readControlToken(stateDir = resolveStateDir()): string | null {
  const path = getControlTokenPath(stateDir);
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * Acquire an exclusive startup lock using atomic O_EXCL file creation.
 * If an abandoned lock older than staleMs exists, removes only the lock file
 * (never kills any PID) and retries.
 */
export async function withStartupLock<T>(
  stateDir: string,
  fn: () => Promise<T>,
  timeoutMs = 10_000,
  staleMs = 15_000
): Promise<T> {
  const lockPath = getDaemonLockPath(stateDir);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), "utf8");
      } finally {
        closeSync(fd);
      }
      try {
        return await fn();
      } finally {
        try {
          unlinkSync(lockPath);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;

      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error("等待另一个 Pi Studio 进程释放启动锁超时，请稍后重试。");
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }
}
