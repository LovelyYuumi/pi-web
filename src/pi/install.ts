import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { archiveDigest, archiveSize, downloadParts } from "./archive-download.js";
import { pipeline } from "node:stream/promises";
import {
  accessSync,
  constants as fsConstants,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import https from "node:https";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { clearPiSpawnCache, MANAGED_PI_SHIM_MARKER, resolveCommandOnPath } from "../platform/pi-spawn.js";
import { renameAtomicWithRetry, withStartupLock } from "../server/state-files.js";
import { PiBinaryNotFoundError, resolvePiBinary, type PiBinaryInfo } from "./discovery.js";
import { createHttpsProxyAgent, resolveOutboundProxyUrl, resolveProxyEnvForChild } from "./net-proxy.js";
import { npmCommand, runSetupProcess } from "./setup-process.js";

// Official Pi GitHub Release assets (v1.10.0, SHA256SUMS). Pin the archive as well as the version.
// Sync with `npm run sync:pi-baseline -- <version>` and verify every digest against official SHA256SUMS.
export const MANAGED_PI_VERSION = "1.10.0";
const VERSION = MANAGED_PI_VERSION;
export const MANAGED_PI_SHA256: Record<string, string> = {
  "darwin-arm64": "f62b267c3f5a47b5cf2c560f883b599f530be1729e5a33b4df4769e9b32b1f8f",
  "darwin-x64": "ef00212bb6347f81c9c0ab1fde4d07ba958ffb26078e07e6c6202ab1907fe4e6",
  "linux-arm64": "8a481b3a167f8442813e2263b1f6025a99480ac39b1d02f841b4627a8b2aaaba",
  "linux-x64": "9d3ab63c88f9974b74526b206592f50b2ef6e5858a5016d174a0234b28a6bd82",
  "windows-arm64": "28cd1c08118f53f643067af6f10b035cfa23138613da4356f67543400ed6f527",
  "windows-x64": "ebfb395df6253aebf410f1efb27c8bc763d126b525f6a6b0adef6b952e5761cb"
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
  redirectsLeft = MAX_REDIRECTS,
  signal?: AbortSignal
): Promise<void> {
  const target = new URL(url);
  if (target.protocol !== "https:") throw new Error(`拒绝非 HTTPS 下载地址：${target.protocol}`);
  const proxy = await resolveOutboundProxyUrl(target);
  const agent = proxy ? createHttpsProxyAgent(new URL(proxy), target.hostname) : undefined;
  await new Promise<void>((resolve, reject) => {
    const req = https.get(target, { agent, signal, timeout: timeoutMs, headers: { "User-Agent": "pi-web" } }, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error("下载重定向次数过多"));
          return;
        }
        const next = new URL(res.headers.location, target).toString();
        downloadHttpsToFile(next, destination, timeoutMs, redirectsLeft - 1, signal).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`下载失败：HTTP ${status}`));
        return;
      }
      void pipeline(res,createWriteStream(destination,{mode:0o600}),{signal}).then(resolve,reject);
    });
    req.once("timeout", () => req.destroy(new Error("下载超时")));
    req.once("error", reject);
  });
}

/**
 * Downloads (if not already present) and verifies the standalone official Pi CLI binary
 * into `<stateDir>/tools/pi/<VERSION>-<platform>/`. Bypasses npm registries completely.
 */
export async function installManagedPiBinary(
  stateDir: string,
  options: { offline?: boolean; onInstall?: () => void; onProgress?: (done:number,total:number) => void } = {}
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
      const signal = AbortSignal.timeout(480_000);
      const cache = join(root,".parts-"+checksum);
      const curl = async (args:string[]) => {
        let output="";
        const ok=await runSetupProcess(windows ? "curl.exe" : "curl",[
          "--disable","--fail","--silent","--location","--max-redirs","5","--proto","=https","--proto-redir","=https",
          "--connect-timeout","15",...args,url
        ],staging,signal,{env,onStdout:chunk=>{output=(output+chunk.toString("latin1")).slice(-32768);}});
        return {ok,output};
      };
      const probe=await curl(["--head","--max-time","20"]);
      const bytes=probe.ok ? archiveSize(probe.output) : undefined;
      let verified=false;
      if (bytes) {
        verified=await downloadParts({
          cache,destination:download,expected:checksum,bytes,signal,progress:options.onProgress,
          fetchPart:async (start,end,file)=>{
            const {ok,output}=await curl(["--range",start+"-"+end,"--max-time","75",
              "--max-filesize",String(end-start+1),"--output",file,"--write-out","%{http_code}"]);
            return ok || output==="200" || output==="416" ? Number(output) : 0;
          }
        }).catch(()=>false);
      }
      if (!verified) {
        const full=await curl(["--max-time","180","--output",download]);
        const ready=full.ok || (!signal.aborted &&
          await downloadHttpsToFile(url,download,150_000,MAX_REDIRECTS,signal).then(()=>true,()=>false));
        if (!ready) throw new Error("Pi CLI 下载未完成。检查网络后运行 piw setup 重试，或用 --pi-bin 指定已安装的 Pi。");
        if (await archiveDigest(download)!==checksum) throw new Error("Pi CLI 发布包校验失败，请重新运行 piw setup。");
      }
      const deadline = AbortSignal.timeout(45_000);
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
      try { rmSync(cache,{recursive:true,force:true}); } catch { /* Reusable until the next install. */ }
      return resolvePiBinary(installed);
    } finally {
      try {
        rmSync(staging, { recursive: true, force: true });
      } catch {
        // Cleanup must never mask the original error; leftovers are swept on the next run.
      }
    }
  }, 550_000, 570_000);
}

export async function ensurePiBinary(
  stateDir: string,
  options: { piBin?: string; offline?: boolean; preferManaged?: boolean; onInstall?: () => void; onProgress?: (done:number,total:number) => void }
): Promise<PiBinaryInfo> {
  const hasExplicit = Boolean(options.piBin?.trim() || process.env.PI_WEB_PI_BIN?.trim());
  if (options.preferManaged && !hasExplicit) {
    return installManagedPiBinary(stateDir, options);
  }

  try {
    const resolved = resolvePiBinary(options.piBin);
    // If the PATH Pi binary is older than the baseline and a managed baseline
    // binary has already been installed by the user, prefer the managed binary automatically.
    if (!hasExplicit && resolved.warning) {
      const managedPath = getManagedPiBinaryPath(stateDir);
      if (existsSync(managedPath)) {
        try {
          const managedInfo = resolvePiBinary(managedPath);
          if (!managedInfo.warning) return managedInfo;
        } catch {
          // Fall back to resolved PATH binary if managed binary fails verification
        }
      } else if (!options.offline && canInstallManagedPi() && isManagedPiLinkOrShim(resolved.path, stateDir, process.platform)) {
        // The `pi` on PATH is an older Pi Studio managed symlink/shim; upgrade it to the new baseline.
        try {
          return await installManagedPiBinary(stateDir, options);
        } catch {
          // Fall back to the existing managed binary if download fails
        }
      }
    }
    return resolved;
  } catch (error) {
    if (!(error instanceof PiBinaryNotFoundError) || hasExplicit) throw error;
  }

  return installManagedPiBinary(stateDir, options);
}

export interface ExposeManagedPiResult {
  status: "linked" | "updated" | "unchanged" | "skipped_existing" | "skipped_not_managed" | "no_writable_dir" | "error";
  linkPath?: string;
  binDir?: string;
  existingPath?: string;
  onPath?: boolean;
  error?: string;
}

export interface ExposeManagedPiOptions {
  platform?: NodeJS.Platform;
  /** Override PATH entries (primarily for unit tests). */
  pathEntries?: string[];
  /** Override candidate target bin directory (primarily for unit tests). */
  binDirOverride?: string;
  /** Override existing `pi` binary resolution on PATH (primarily for unit tests). */
  existingPiPath?: string | null;
  /** Override `piw` binary resolution on PATH (primarily for unit tests). */
  piwPath?: string | null;
  /** Override `npm prefix -g` resolution (primarily for unit tests). */
  npmPrefix?: string | null;
}

function normalizeDirForCompare(dirPath: string, platform: NodeJS.Platform): string {
  const resolved = resolve(dirPath).replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideToolsPiDir(candidatePath: string, stateDir: string, platform: NodeJS.Platform): boolean {
  const norm = normalizeDirForCompare(candidatePath, platform);
  const roots = new Set<string>([
    normalizeDirForCompare(join(stateDir, "tools", "pi"), platform),
    normalizeDirForCompare(join(os.homedir(), ".pi", "studio", "tools", "pi"), platform),
    normalizeDirForCompare(join(os.homedir(), ".pi-web", "tools", "pi"), platform)
  ]);
  for (const root of roots) {
    if (norm === root || norm.startsWith(`${root}/`)) return true;
  }
  return false;
}

/** Returns true when `binaryPath` resolves inside `<stateDir>/tools/pi/`. */
export function isManagedPiBinaryPath(
  binaryPath: string,
  stateDir: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!binaryPath.trim()) return false;
  return isInsideToolsPiDir(binaryPath, stateDir, platform);
}

export function isManagedPiLinkOrShim(
  linkPath: string,
  stateDir: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      const rawTarget = readlinkSync(linkPath);
      const resolvedTarget = resolve(dirname(linkPath), rawTarget);
      return isInsideToolsPiDir(resolvedTarget, stateDir, platform);
    }
    if (stat.isFile() && stat.size <= 4096) {
      const text = readFileSync(linkPath, "utf8");
      return text.includes(MANAGED_PI_SHIM_MARKER);
    }
  } catch {
    return false;
  }
  return false;
}

/** Returns true when `piPath` is either inside `<stateDir>/tools/pi/` or a Pi Studio managed PATH link/shim. */
export function isPiStudioManagedPath(
  piPath: string | undefined,
  stateDir: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!piPath?.trim()) return false;
  return isManagedPiBinaryPath(piPath, stateDir, platform) || isManagedPiLinkOrShim(piPath, stateDir, platform);
}

/**
 * Resolve Pi binary for daemon startup: respects an explicit `--pi-bin`, prefers a newer
 * installed managed baseline binary over an outdated PATH binary, and falls back to the
 * managed binary if `pi` is absent from PATH.
 */
export function resolveDaemonPiBinary(stateDir: string, explicitPiBin?: string): PiBinaryInfo {
  const hasExplicit = Boolean(explicitPiBin?.trim() || process.env.PI_WEB_PI_BIN?.trim());
  if (hasExplicit) return resolvePiBinary(explicitPiBin);
  const managedPath = getManagedPiBinaryPath(stateDir);
  try {
    const resolved = resolvePiBinary();
    if (resolved.warning && existsSync(managedPath)) {
      try {
        const managed = resolvePiBinary(managedPath);
        if (!managed.warning) return managed;
      } catch {
        // Fall back to resolved PATH binary
      }
    }
    return resolved;
  } catch (err) {
    if (err instanceof PiBinaryNotFoundError && existsSync(managedPath)) {
      return resolvePiBinary(managedPath);
    }
    throw err;
  }
}

function isWritableDir(dirPath: string): boolean {
  try {
    if (!statSync(dirPath).isDirectory()) return false;
    accessSync(dirPath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readNpmGlobalPrefix(): string | null {
  try {
    const npmCmd = npmCommand(["prefix", "-g"]);
    const res = spawnSync(npmCmd.file, npmCmd.args, {
      encoding: "utf8",
      shell: false,
      timeout: 3000,
      windowsHide: true
    });
    if (res.status === 0) {
      const out = (res.stdout || "").trim();
      if (out) return out;
    }
  } catch {
    // Ignore when npm is unavailable
  }
  return null;
}

function toPosixShellPath(winPath: string): string {
  const normalized = winPath.replace(/\\/g, "/");
  const driveMatch = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  if (driveMatch) {
    return `/${driveMatch[1]!.toLowerCase()}/${driveMatch[2]!}`;
  }
  return normalized;
}

function writeAtomicTextFile(destPath: string, content: string, mode?: number): void {
  const tmpPath = join(dirname(destPath), `.pi-studio-shim-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", ...(mode !== undefined ? { mode } : {}) });
    renameAtomicWithRetry(tmpPath, destPath, { maxAttempts: 6, baseDelayMs: 40 });
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

/**
 * Expose Pi Studio's managed Pi CLI binary as the `pi` command in the user's terminal
 * (e.g. alongside `piw` in the global npm bin directory).
 *
 * Safety invariants:
 * - Only operates when `managedPiPath` is inside Pi Studio's managed `tools/pi/` directory.
 * - Never overwrites or shadows a user-installed `pi` binary (Homebrew, global npm, custom).
 * - Updates existing Pi Studio managed symlinks/shims in place across Pi version upgrades.
 * - Never throws; failures are returned cleanly so setup/startup never breaks.
 */
export function exposeManagedPiOnPath(
  managedPiPath: string,
  stateDir: string,
  options: ExposeManagedPiOptions = {}
): ExposeManagedPiResult {
  const platform = options.platform ?? process.platform;
  const resolvedManaged = resolve(managedPiPath);

  if (!isManagedPiBinaryPath(resolvedManaged, stateDir, platform)) {
    return { status: "skipped_not_managed" };
  }
  if (!existsSync(resolvedManaged)) {
    return { status: "error", error: "托管 Pi 可执行文件不存在" };
  }

  const pathDelimiter = platform === "win32" ? ";" : ":";
  const pathEntries =
    options.pathEntries ??
    (process.env.PATH ?? "")
      .split(pathDelimiter)
      .map((entry) => entry.trim())
      .filter(Boolean);
  const pathSet = new Set(pathEntries.map((d) => normalizeDirForCompare(d, platform)));
  const isDirOnPath = (dir: string) => pathSet.has(normalizeDirForCompare(dir, platform));

  // 1. Check whether `pi` already exists on PATH.
  let existingPi =
    options.existingPiPath !== undefined
      ? options.existingPiPath
      : options.binDirOverride
        ? null
        : resolveCommandOnPath("pi", platform);
  if (existingPi && !existsSync(existingPi) && !isManagedPiLinkOrShim(existingPi, stateDir, platform)) {
    existingPi = null;
  }

  let targetBinDir: string | null = null;
  if (existingPi) {
    if (!isManagedPiLinkOrShim(existingPi, stateDir, platform)) {
      return {
        status: "skipped_existing",
        existingPath: existingPi,
        onPath: true
      };
    }
    const existingDir = dirname(existingPi);
    if (isWritableDir(existingDir)) {
      targetBinDir = existingDir;
    }
  }

  // 2. Choose target writable bin directory (preferring the directory where `piw` lives).
  if (!targetBinDir) {
    const candidates: string[] = [];
    if (options.binDirOverride) {
      candidates.push(options.binDirOverride);
    } else {
      const piwBin =
        options.piwPath !== undefined
          ? options.piwPath
          : resolveCommandOnPath("piw", platform) ?? resolveCommandOnPath("pi-web", platform);
      if (piwBin) candidates.push(dirname(piwBin));

      const npmPrefix = options.npmPrefix !== undefined ? options.npmPrefix : readNpmGlobalPrefix();
      if (npmPrefix) {
        candidates.push(platform === "win32" ? npmPrefix : join(npmPrefix, "bin"));
      }

      if (platform !== "win32") {
        const localBin = join(os.homedir(), ".local", "bin");
        if (isDirOnPath(localBin)) {
          candidates.push(localBin);
        }
      }
    }

    const seen = new Set<string>();
    const uniqueCandidates = candidates.filter((dir) => {
      const key = normalizeDirForCompare(dir, platform);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // Prefer a writable candidate that is already on PATH; fall back to any writable candidate.
    targetBinDir =
      uniqueCandidates.find((dir) => isDirOnPath(dir) && isWritableDir(dir)) ??
      uniqueCandidates.find((dir) => isWritableDir(dir)) ??
      null;
  }

  if (!targetBinDir) {
    return { status: "no_writable_dir" };
  }

  const onPath = isDirOnPath(targetBinDir);

  try {
    if (platform !== "win32") {
      const linkPath = join(targetBinDir, "pi");
      let existedManaged = false;
      try {
        lstatSync(linkPath);
        if (!isManagedPiLinkOrShim(linkPath, stateDir, platform)) {
          return {
            status: "skipped_existing",
            existingPath: linkPath,
            binDir: targetBinDir,
            onPath
          };
        }
        existedManaged = true;
        const currentTarget = resolve(dirname(linkPath), readlinkSync(linkPath));
        if (normalizeDirForCompare(currentTarget, platform) === normalizeDirForCompare(resolvedManaged, platform)) {
          return { status: "unchanged", linkPath, binDir: targetBinDir, onPath };
        }
      } catch {
        // Does not exist yet
      }

      const tmpLink = join(targetBinDir, `.pi-studio-link-${process.pid}-${randomBytes(4).toString("hex")}`);
      try {
        symlinkSync(resolvedManaged, tmpLink);
        renameSync(tmpLink, linkPath);
      } catch (err) {
        try {
          unlinkSync(tmpLink);
        } catch {
          // ignore
        }
        throw err;
      }

      clearPiSpawnCache();
      return {
        status: existedManaged ? "updated" : "linked",
        linkPath,
        binDir: targetBinDir,
        onPath
      };
    }

    // Windows: create standard npm-compatible .cmd / .ps1 / POSIX shims (no admin privileges required).
    const cmdPath = join(targetBinDir, "pi.cmd");
    const ps1Path = join(targetBinDir, "pi.ps1");
    const shPath = join(targetBinDir, "pi");
    const exePath = join(targetBinDir, "pi.exe");

    // Never overwrite any non-managed existing `pi` file in targetBinDir.
    if (existsSync(exePath)) {
      return { status: "skipped_existing", existingPath: exePath, binDir: targetBinDir, onPath };
    }
    let existedManaged = false;
    for (const candidate of [cmdPath, ps1Path, shPath]) {
      try {
        lstatSync(candidate);
        if (!isManagedPiLinkOrShim(candidate, stateDir, platform)) {
          return { status: "skipped_existing", existingPath: candidate, binDir: targetBinDir, onPath };
        }
        existedManaged = true;
      } catch {
        // Does not exist yet
      }
    }

    const cmdContent = `@ECHO off\r\nREM ${MANAGED_PI_SHIM_MARKER}\r\n"${resolvedManaged}" %*\r\n`;
    const ps1Target = resolvedManaged.replace(/'/g, "''");
    const ps1Content = `#!/usr/bin/env pwsh\r\n# ${MANAGED_PI_SHIM_MARKER}\r\n& '${ps1Target}' @args\r\nexit $LASTEXITCODE\r\n`;
    const posixTarget = toPosixShellPath(resolvedManaged).replace(/'/g, "'\\''");
    const shContent = `#!/bin/sh\n# ${MANAGED_PI_SHIM_MARKER}\nexec '${posixTarget}' "$@"\n`;

    let alreadySame = existedManaged;
    if (alreadySame) {
      try {
        alreadySame =
          readFileSync(cmdPath, "utf8") === cmdContent &&
          readFileSync(ps1Path, "utf8") === ps1Content &&
          readFileSync(shPath, "utf8") === shContent;
      } catch {
        alreadySame = false;
      }
    }
    if (alreadySame) {
      return { status: "unchanged", linkPath: cmdPath, binDir: targetBinDir, onPath };
    }

    writeAtomicTextFile(cmdPath, cmdContent);
    writeAtomicTextFile(ps1Path, ps1Content);
    writeAtomicTextFile(shPath, shContent, 0o755);

    clearPiSpawnCache();
    return {
      status: existedManaged ? "updated" : "linked",
      linkPath: cmdPath,
      binDir: targetBinDir,
      onPath
    };
  } catch (err) {
    return {
      status: "error",
      binDir: targetBinDir,
      onPath,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
