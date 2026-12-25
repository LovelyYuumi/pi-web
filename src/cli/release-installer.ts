import { createWriteStream, realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { basename, dirname, join } from "node:path";
import { createHttpsProxyAgent, resolveOutboundProxyUrl } from "../pi/net-proxy.js";
import { npmCommand, runSetupProcess } from "../pi/setup-process.js";
import { pathsEqual } from "../platform/paths.js";
import type { StudioUpdatePhase } from "../shared/types.js";

const MAX_DOWNLOAD_REDIRECTS = 5;

export interface ReleaseInstallProgressPatch {
  phase: StudioUpdatePhase;
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

export type ReleaseInstallProgressCallback = (patch: ReleaseInstallProgressPatch) => void;

function isAllowedDownloadTarget(target: URL): boolean {
  if (target.protocol === "https:") return true;
  if (
    target.protocol === "http:" &&
    (target.hostname === "127.0.0.1" || target.hostname === "localhost" || target.hostname === "::1")
  ) {
    return true;
  }
  return false;
}

export async function downloadTarballWithProgress(
  url: string,
  destination: string,
  onChunk: (downloadedBytes: number, totalBytes?: number) => void,
  signal: AbortSignal,
  redirectsLeft = MAX_DOWNLOAD_REDIRECTS
): Promise<boolean> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (!isAllowedDownloadTarget(target)) return false;

  const isHttps = target.protocol === "https:";
  const proxy = isHttps ? await resolveOutboundProxyUrl(target) : undefined;
  const agent = isHttps && proxy ? createHttpsProxyAgent(new URL(proxy), target.hostname) : undefined;
  const client = isHttps ? https : http;

  return new Promise<boolean>((resolve) => {
    const req = client.get(
      target,
      { ...(agent ? { agent } : {}), signal, timeout: 120_000, headers: { "User-Agent": "pi-web" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            resolve(false);
            return;
          }
          const next = new URL(res.headers.location, target).toString();
          void downloadTarballWithProgress(next, destination, onChunk, signal, redirectsLeft - 1).then(resolve);
          return;
        }
        if (status !== 200) {
          res.resume();
          resolve(false);
          return;
        }
        const rawLength = Number(res.headers["content-length"]);
        const totalBytes = Number.isFinite(rawLength) && rawLength > 0 ? rawLength : undefined;
        let downloadedBytes = 0;
        let lastEmitAt = 0;
        let lastEmitBytes = 0;
        const out = createWriteStream(destination, { mode: 0o600 });
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };
        res.on("data", (chunk: Buffer) => {
          downloadedBytes += chunk.length;
          const now = Date.now();
          if (now - lastEmitAt >= 80 || downloadedBytes - lastEmitBytes >= 32 * 1024) {
            lastEmitAt = now;
            lastEmitBytes = downloadedBytes;
            onChunk(downloadedBytes, totalBytes);
          }
        });
        res.on("error", () => {
          out.destroy();
          finish(false);
        });
        out.on("error", () => {
          res.destroy();
          finish(false);
        });
        out.on("finish", () => {
          onChunk(downloadedBytes, totalBytes);
          finish(true);
        });
        res.pipe(out);
      }
    );
    req.once("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.once("error", () => resolve(false));
  });
}

export function startPhaseTicker(
  phase: StudioUpdatePhase,
  startPercent: number,
  maxPercent: number,
  stepIntervalMs: number,
  onProgress?: ReleaseInstallProgressCallback
): () => void {
  if (!onProgress) return () => {};
  let current = startPercent;
  onProgress({ phase, percent: current });
  const timer = setInterval(() => {
    const remaining = maxPercent - current;
    if (remaining <= 0) return;
    const step = Math.max(1, Math.ceil(remaining * 0.22));
    current = Math.min(maxPercent, current + step);
    onProgress({ phase, percent: current });
  }, stepIntervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Resolves the `--global [--prefix ...]` arguments for the npm prefix that owns `rootDir`
 * so multi-Node setups (nvm / fnm / Volta / Homebrew) always upgrade the active installation.
 */
export async function resolveOwningGlobalNpmArgs(rootDir: string): Promise<{
  matchesRoot: boolean;
  cwd: string;
  globalArgs: string[];
}> {
  const cwd = dirname(rootDir);
  const modulesParent = dirname(cwd);
  const prefix =
    process.platform === "win32"
      ? modulesParent
      : basename(modulesParent) === "lib"
        ? dirname(modulesParent)
        : undefined;
  const candidateArgs = prefix ? ["--global", "--prefix", prefix] : ["--global"];
  const probe = npmCommand(["root", ...candidateArgs]);
  let npmRoot = "";
  const foundRoot = await runSetupProcess(probe.file, probe.args, cwd, AbortSignal.timeout(10_000), {
    onStdout: (chunk) => {
      npmRoot = (npmRoot + chunk.toString("utf8")).slice(0, 4096);
    }
  });
  if (!foundRoot || !npmRoot.trim()) {
    return { matchesRoot: false, cwd, globalArgs: ["--global"] };
  }
  try {
    const matches = pathsEqual(realpathSync(join(npmRoot.trim(), "pi-web")), realpathSync(rootDir));
    return {
      matchesRoot: matches,
      cwd,
      globalArgs: matches ? candidateArgs : ["--global"]
    };
  } catch {
    return { matchesRoot: false, cwd, globalArgs: ["--global"] };
  }
}
