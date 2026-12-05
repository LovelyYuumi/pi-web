import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync
} from "node:fs";
import https from "node:https";
import { join } from "node:path";
import { renameAtomicWithRetry, withStartupLock } from "../server/state-files.js";
import { PiBinaryNotFoundError, resolvePiBinary, type PiBinaryInfo } from "./discovery.js";
import { createHttpsProxyAgent, resolveOutboundProxyUrl, resolveProxyEnvForChild } from "./net-proxy.js";
import { runSetupProcess } from "./setup-process.js";

// Official Pi GitHub Release assets (v1.8.0, SHA256SUMS). Pin the archive as well as the version.
// When Pi ships a new stable release, follow AGENTS.md §2 and update VERSION and every digest together.
export const MANAGED_PI_VERSION = "1.8.0";
const VERSION = MANAGED_PI_VERSION;
export const MANAGED_PI_SHA256: Record<string, string> = {
  "darwin-arm64": "d5e34f47eea56ec0aad6ef1a3bebb7256dc33392cae5b642f51a35a8443604c4",
  "darwin-x64": "54f3bfabcac202c0787aa80e5948798e4d35afeed8e492dab8e11e1cad21eccb",
  "linux-arm64": "028f26cc2d025091b994193660d5dc08ad50a71b4ec14928661ae3c9ab6e2f9e",
  "linux-x64": "acb943e33e71fe6f4db786f869724d3f43fa20dccac5d6b6b7e0d7461831a2f0",
  "windows-arm64": "d7360bf2c005df7c263385b7de5673f3cdc0cf3ec82aa4f19715f3ab8631f44c",
  "windows-x64": "0281e77aa0f6f0c7d7dbdc06dd1506595641fc33668bade8ab5e319d686ed879"
};
const SHA256 = MANAGED_PI_SHA256;

const MAX_REDIRECTS = 5;

function currentPiPlatform(): { platform: string; binary: string; windows: boolean } {
  const windows = process.platform === "win32";
  return {
    platform: `${windows ? "windows" : process.platform}-${process.arch}`,
    binary: windows ? "pi.exe" : "pi",
    windows
  };
}

/** Path where Pi Studio stores the SHA-256 verified standalone Pi CLI release binary. */
export function getManagedPiBinaryPath(stateDir: string): string {
  const { platform, binary } = currentPiPlatform();
  return join(stateDir, "tools", "pi", `${VERSION}-${platform}`, binary);
}

/** Returns true if an official standalone Pi release binary checksum is available for this host platform. */
export function canInstallManagedPi(): boolean {
  const { platform } = currentPiPlatform();
  return Boolean(SHA256[platform]);
}

/** HTTPS-only download with proxy support, used when curl is unavailable or fails. */
export async function downloadHttpsToFile(
  url: string,
  destination: string,
  timeoutMs = 150_000,
  redirectsLeft = MAX_REDIRECTS
): Promise<void> {
  const target = new URL(url);
  if (target.protocol !== "https:") throw new Error(`拒绝非 HTTPS 下载地址：${target.protocol}`);
  const proxy = await resolveOutboundProxyUrl(target);
  const agent = proxy ? createHttpsProxyAgent(new URL(proxy), target.hostname) : undefined;
  await new Promise<void>((resolve, reject) => {
    const req = https.get(target, { agent, timeout: timeoutMs, headers: { "User-Agent": "pi-web" } }, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error("下载重定向次数过多"));
          return;
        }
        const next = new URL(res.headers.location, target).toString();
        downloadHttpsToFile(next, destination, timeoutMs, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`下载失败：HTTP ${status}`));
        return;
      }
      const out = createWriteStream(destination);
      res.pipe(out);
      out.once("finish", () => out.close((err) => (err ? reject(err) : resolve())));
      out.once("error", reject);
      res.once("error", reject);
    });
    req.once("timeout", () => req.destroy(new Error("下载超时")));
    req.once("error", reject);
  });
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Downloads (if not already present) and verifies the standalone official Pi CLI binary
 * into `<stateDir>/tools/pi/<VERSION>-<platform>/`. Bypasses npm registries completely.
 */
export async function installManagedPiBinary(
  stateDir: string,
  options: { offline?: boolean; onInstall?: () => void } = {}
): Promise<PiBinaryInfo> {
  const { platform, binary, windows } = currentPiPlatform();
  const checksum = SHA256[platform];
  const root = join(stateDir, "tools", "pi");
  const release = join(root, `${VERSION}-${platform}`);
  const installed = join(release, binary);
  if (existsSync(installed)) return resolvePiBinary(installed);
  if (options.offline) throw new Error("离线模式下无法下载 Pi CLI。请先联网运行 piw setup，或使用 --pi-bin。");
  if (!checksum) throw new Error("当前系统没有可自动安装的 Pi CLI 发布包，请使用 --pi-bin 指定已安装的 Pi。");

  mkdirSync(root, { recursive: true, mode: 0o700 });
  return withStartupLock(root, async () => {
    if (existsSync(installed)) return resolvePiBinary(installed);
    for (const entry of readdirSync(root)) {
      if (!entry.startsWith(".install-")) continue;
      try {
        rmSync(join(root, entry), { recursive: true, force: true });
      } catch {
        // Still locked by AV; harmless, the next run retries.
      }
    }
    options.onInstall?.();
    const staging = mkdtempSync(join(root, ".install-"));
    try {
      const archive = `pi-${platform}.${windows ? "zip" : "tar.gz"}`;
      const download = join(staging, archive);
      const unpacked = join(staging, "release");
      mkdirSync(unpacked);
      const url = `https://github.com/earendil-works/pi/releases/download/v${VERSION}/${archive}`;
      const env = await resolveProxyEnvForChild(url);
      const deadline = AbortSignal.timeout(180_000);
      const downloaded = await runSetupProcess(windows ? "curl.exe" : "curl", [
        "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https",
        "--connect-timeout", "15", "--max-time", "150", "--output", download, url
      ], staging, deadline, { env });
      let archiveReady = downloaded;
      if (!archiveReady) {
        // curl may be missing (older Windows) or blocked; fall back to Node's HTTPS client.
        archiveReady = await downloadHttpsToFile(url, download).then(() => true, () => false);
      }
      if (!archiveReady) throw new Error("下载 Pi CLI 失败。请检查网络，或使用 --pi-bin 指定已安装的 Pi。");
      if (await sha256(download) !== checksum) throw new Error("Pi CLI 发布包校验失败，请重新运行 piw setup。");
      let extracted = await runSetupProcess(windows ? "tar.exe" : "tar", ["-xf", download, "-C", unpacked], staging, deadline);
      if (!extracted && windows) {
        extracted = await runSetupProcess("powershell.exe", [
          "-NoProfile", "-NonInteractive", "-Command",
          `Expand-Archive -LiteralPath '${download.replaceAll("'", "''")}' -DestinationPath '${unpacked.replaceAll("'", "''")}' -Force`
        ], staging, deadline);
      }
      if (!extracted) {
        throw new Error("无法解压 Pi CLI 发布包。请确认系统提供 tar（Windows 可用 tar.exe 或 PowerShell）后重试。");
      }
      const hasExecutable = (directory: string) => statSync(join(directory, binary), { throwIfNoEntry: false })?.isFile();
      const source = hasExecutable(unpacked) ? unpacked
        : readdirSync(unpacked, { withFileTypes: true }).filter((entry) => entry.isDirectory())
          .map((entry) => join(unpacked, entry.name)).find(hasExecutable);
      if (!source) throw new Error("Pi CLI 发布包缺少可执行文件。");
      resolvePiBinary(join(source, binary));
      // Windows AV/indexer can hold the freshly extracted binary for a while after
      // resolvePiBinary executed it; retry the move instead of failing outright.
      renameAtomicWithRetry(source, release, { maxAttempts: 12, baseDelayMs: 100 });
      return resolvePiBinary(installed);
    } finally {
      try {
        rmSync(staging, { recursive: true, force: true });
      } catch {
        // Cleanup must never mask the original error; leftovers are swept on the next run.
      }
    }
  }, 200_000, 210_000);
}

export async function ensurePiBinary(
  stateDir: string,
  options: { piBin?: string; offline?: boolean; preferManaged?: boolean; onInstall?: () => void }
): Promise<PiBinaryInfo> {
  const hasExplicit = Boolean(options.piBin?.trim() || process.env.PI_WEB_PI_BIN?.trim());
  if (options.preferManaged && !hasExplicit) {
    return installManagedPiBinary(stateDir, options);
  }

  try {
    const resolved = resolvePiBinary(options.piBin);
    // If the PATH Pi binary is older than the baseline (e.g., 1.7.0) and a managed 1.8.0
    // binary has already been installed by the user, prefer the managed 1.8.0 binary automatically.
    if (!hasExplicit && resolved.warning) {
      const managedPath = getManagedPiBinaryPath(stateDir);
      if (existsSync(managedPath)) {
        try {
          const managedInfo = resolvePiBinary(managedPath);
          if (!managedInfo.warning) return managedInfo;
        } catch {
          // Fall back to resolved PATH binary if managed binary fails verification
        }
      }
    }
    return resolved;
  } catch (error) {
    if (!(error instanceof PiBinaryNotFoundError) || hasExplicit) throw error;
  }

  return installManagedPiBinary(stateDir, options);
}
