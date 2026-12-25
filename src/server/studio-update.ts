import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  downloadTarballWithProgress,
  resolveOwningGlobalNpmArgs,
  startPhaseTicker,
  type ReleaseInstallProgressCallback,
  type ReleaseInstallProgressPatch
} from "../cli/release-installer.js";
import {
  checkLatestRelease,
  compareSemver,
  DEFAULT_RELEASE_API,
  detectInstallMethod,
  getPackageRoot,
  readPackageVersion,
  STUDIO_RELEASES_URL
} from "../cli/update.js";
import { npmCommand, runSetupProcess } from "../pi/setup-process.js";
import type { StudioUpdateProgress, StudioUpdateStatus } from "../shared/types.js";

const CHECK_INTERVAL = 5 * 60_000;
const RETRY_INTERVAL = 60_000;
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

export type StudioUpdateProgressPatch = ReleaseInstallProgressPatch;
export type StudioUpdateProgressCallback = ReleaseInstallProgressCallback;

async function installGlobalRelease(url: string, onProgress?: StudioUpdateProgressCallback): Promise<boolean> {
  onProgress?.({ phase: "preparing", percent: 4 });
  const rootDir = getPackageRoot();
  const { matchesRoot, cwd, globalArgs } = await resolveOwningGlobalNpmArgs(rootDir);
  if (!matchesRoot) return false;

  let tempDir: string | undefined;
  let installTarget = url;
  try {
    tempDir = mkdtempSync(join(tmpdir(), "pi-studio-update-"));
    const tarballName = basename(new URL(url).pathname) || "pi-web-release.tgz";
    const tarballPath = join(tempDir, tarballName);
    onProgress?.({ phase: "downloading", percent: 8, downloadedBytes: 0 });
    const downloaded = await downloadTarballWithProgress(
      url,
      tarballPath,
      (downloadedBytes, totalBytes) => {
        const percent = totalBytes
          ? 8 + Math.round(Math.min(1, downloadedBytes / totalBytes) * 50)
          : Math.min(54, 8 + Math.round(downloadedBytes / (128 * 1024)));
        onProgress?.({ phase: "downloading", percent, downloadedBytes, totalBytes });
      },
      AbortSignal.timeout(150_000)
    );
    if (downloaded) {
      installTarget = tarballPath;
      onProgress?.({ phase: "downloading", percent: 58 });
    }
  } catch {
    // Fall back to letting npm fetch the release tarball directly.
  }

  let installed = false;
  const stopInstallTick = startPhaseTicker("installing", installTarget === url ? 20 : 60, 78, 1200, onProgress);
  try {
    const npm = npmCommand(["install", ...globalArgs, installTarget, "--no-audit", "--no-fund"]);
    installed = await runSetupProcess(npm.file, npm.args, cwd, AbortSignal.timeout(5 * 60_000));
  } finally {
    stopInstallTick();
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    }
  }
  if (!installed) return false;
  onProgress?.({ phase: "installing", percent: 80 });

  // Run the newly installed Pi Studio's `setup` so managed Pi CLI & terminal `pi` command
  // automatically upgrade alongside Pi Studio (best-effort; never fails the Studio update).
  const stopSetupTick = startPhaseTicker("setup", 82, 90, 1200, onProgress);
  try {
    const newCliEntry = join(rootDir, "dist", "cli.js");
    await runSetupProcess(process.execPath, [newCliEntry, "setup"], cwd, AbortSignal.timeout(210_000)).catch(
      () => false
    );
  } finally {
    stopSetupTick();
  }
  onProgress?.({ phase: "setup", percent: 92 });
  return true;
}

export interface StudioUpdateOptions {
  offline: boolean;
  canRestart: boolean;
  check?: typeof checkLatestRelease;
  install?: (url: string, onProgress?: StudioUpdateProgressCallback) => Promise<boolean>;
}

export class StudioUpdate {
  private readonly currentVersion = readPackageVersion();
  private readonly install: (url: string, onProgress?: StudioUpdateProgressCallback) => Promise<boolean>;
  private cached?: StudioUpdateStatus;
  private checkedAt = 0;
  private checking?: Promise<StudioUpdateStatus>;
  private appliedVersion?: string;
  private offeredVersion?: string;
  private progress?: StudioUpdateProgress;
  installing = false;

  constructor(private readonly options: StudioUpdateOptions) {
    this.install = options.install ?? installGlobalRelease;
  }

  installationOffer(): { version?: string; installedVersion?: string } {
    return { version: this.offeredVersion, installedVersion: this.getInstalledVersion() };
  }

  getProgress(): StudioUpdateProgress | undefined {
    return this.progress ? { ...this.progress } : undefined;
  }

  async status(refresh = false): Promise<StudioUpdateStatus> {
    const { offline, canRestart } = this.options;
    const initial: StudioUpdateStatus = {
      currentVersion: this.currentVersion,
      state: offline ? "offline" : "unavailable",
      releaseUrl: STUDIO_RELEASES_URL,
      canInstall: false,
      canRestart
    };
    if (this.installing && this.progress) {
      return {
        ...(this.cached ?? initial),
        currentVersion: this.currentVersion,
        state: "available",
        latestVersion: this.progress.version,
        releaseUrl: `${STUDIO_RELEASES_URL}/tag/v${this.progress.version}`,
        canInstall: true,
        canRestart,
        progress: { ...this.progress }
      };
    }
    if (offline) return initial;
    const installedVersion = this.getInstalledVersion();
    if (installedVersion) {
      return {
        ...initial,
        state: "available",
        latestVersion: installedVersion,
        installedVersion,
        releaseUrl: `${STUDIO_RELEASES_URL}/tag/v${installedVersion}`,
        ...(this.progress?.active && Date.now() - this.progress.updatedAt < 45_000
          ? { progress: { ...this.progress } }
          : {})
      };
    }
    const interval = refresh || this.cached?.state === "unavailable" ? RETRY_INTERVAL : CHECK_INTERVAL;
    if (!this.checking && (!this.cached || Date.now() - this.checkedAt >= interval)) {
      this.checking = this.check(initial).finally(() => {
        this.checking = undefined;
      });
    }
    const status = this.checking ? await this.checking : this.cached ?? initial;
    return status;
  }

  private async check(initial: StudioUpdateStatus): Promise<StudioUpdateStatus> {
    let status = initial;
    try {
      const result = await (this.options.check ?? checkLatestRelease)(this.currentVersion, DEFAULT_RELEASE_API);
      this.offeredVersion = undefined;
      if (result.status !== "no_release" && RELEASE_VERSION.test(result.latestVersion)) {
        const releaseUrl = `${STUDIO_RELEASES_URL}/tag/v${result.latestVersion}`;
        const state = result.status === "update_available" ? "available" : "current";
        status = {
          ...initial,
          state,
          releaseUrl,
          latestVersion: result.latestVersion,
          canInstall:
            state === "available" &&
            initial.canRestart &&
            Boolean(this.options.install || detectInstallMethod() === "npm-global") &&
            result.release.tarballAssetUrl === this.assetUrl(result.latestVersion)
        };
        this.offeredVersion = status.canInstall ? status.latestVersion : undefined;
      }
    } catch {
      // Keep provider error text and connection details off the browser response.
    }
    this.cached = status;
    this.checkedAt = Date.now();
    return status;
  }

  async apply(version: string): Promise<boolean> {
    const startedAt = Date.now();
    this.progress = {
      active: true,
      phase: "preparing",
      percent: 4,
      version,
      startedAt,
      updatedAt: startedAt
    };
    const updateProgress: StudioUpdateProgressCallback = (patch) => {
      if (!this.progress || !this.progress.active) return;
      const clamped = Math.max(this.progress.percent, Math.min(99, Math.round(patch.percent)));
      this.progress = {
        ...this.progress,
        phase: patch.phase,
        percent: clamped,
        ...(patch.downloadedBytes !== undefined ? { downloadedBytes: patch.downloadedBytes } : {}),
        ...(patch.totalBytes !== undefined ? { totalBytes: patch.totalBytes } : {}),
        updatedAt: Date.now()
      };
    };
    const installed = await this.install(this.assetUrl(version), updateProgress).catch(() => false);
    if (!installed || (!this.options.install && readPackageVersion() !== version)) {
      this.progress = undefined;
      return false;
    }
    this.appliedVersion = version;
    this.progress = {
      ...this.progress,
      active: true,
      phase: "restarting",
      percent: Math.max(this.progress.percent, 94),
      updatedAt: Date.now()
    };
    return true;
  }

  private getInstalledVersion(): string | undefined {
    if (this.appliedVersion) return this.appliedVersion;
    if (detectInstallMethod() !== "npm-global") return undefined;
    const version = readPackageVersion();
    if (RELEASE_VERSION.test(version) && compareSemver(version, this.currentVersion) > 0) return version;
    return undefined;
  }

  private assetUrl(version: string): string {
    return `${STUDIO_RELEASES_URL}/download/v${version}/pi-web-${version}.tgz`;
  }
}
