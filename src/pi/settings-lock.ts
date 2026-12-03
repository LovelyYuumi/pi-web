import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Cooperative `.lock` directory lock matching Pi CLI / `proper-lockfile` semantics
 * so concurrent UI & CLI writes do not clobber `trust.json` or `settings.json`.
 */
export function withFileLock<T>(targetPath: string, fn: () => T, busyMessage?: string): T {
  const dir = dirname(targetPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockDir = `${targetPath}.lock`;
  const deadline = Date.now() + 2000;
  let acquired = false;

  while (true) {
    try {
      mkdirSync(lockDir);
      acquired = true;
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") break;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > 10_000) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // retry
      }
      if (Date.now() >= deadline) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }

  if (!acquired) {
    throw new Error(busyMessage || `${targetPath} 正被其他进程锁定，请稍后重试`);
  }
  try {
    return fn();
  } finally {
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
