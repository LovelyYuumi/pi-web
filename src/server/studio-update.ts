import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkLatestRelease, compareSemver, DEFAULT_RELEASE_API, detectInstallMethod, getPackageRoot, readPackageVersion, STUDIO_RELEASES_URL } from "../cli/update.js";
import { npmCommand, runSetupProcess } from "../pi/setup-process.js";
import { pathsEqual } from "../platform/paths.js";
import type { StudioUpdateStatus } from "../shared/types.js";

const CHECK_INTERVAL = 5 * 60_000;
const RETRY_INTERVAL = 60_000;
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

async function installGlobalRelease(url: string): Promise<boolean> {
  const rootDir = getPackageRoot();
  const cwd = dirname(rootDir);
  // Use the prefix that owns this daemon even when a different npm is first on PATH.
  const modulesParent = dirname(cwd);
  const prefix = process.platform === "win32"
    ? modulesParent
    : basename(modulesParent) === "lib" ? dirname(modulesParent) : undefined;
  const globalArgs = prefix ? ["--global", "--prefix", prefix] : ["--global"];
  const probe = npmCommand(["root", ...globalArgs]);
  let npmRoot = "";
  const foundRoot = await runSetupProcess(probe.file, probe.args, cwd, AbortSignal.timeout(10_000), {
    onStdout: (chunk) => { npmRoot = (npmRoot + chunk).slice(0, 4096); }
  });
  if (!foundRoot || !npmRoot.trim()) return false;
  try {
    if (!pathsEqual(realpathSync(join(npmRoot.trim(), "pi-web")), realpathSync(rootDir))) return false;
  } catch {
    return false;
  }
  const npm = npmCommand(["install", ...globalArgs, url, "--no-audit", "--no-fund"]);
  const installed = await runSetupProcess(npm.file, npm.args, cwd, AbortSignal.timeout(5 * 60_000));
  if (!installed) return false;

  // Run the newly installed Pi Studio's `setup` so managed Pi CLI & terminal `pi` command
  // automatically upgrade alongside Pi Studio (best-effort; never fails the Studio update).
  const newCliEntry = join(rootDir, "dist", "cli.js");
  await runSetupProcess(process.execPath, [newCliEntry, "setup"], cwd, AbortSignal.timeout(210_000)).catch(() => false);
  return true;
}

export interface StudioUpdateOptions {
  offline: boolean;
  canRestart: boolean;
  check?: typeof checkLatestRelease;
  install?: (url: string) => Promise<boolean>;
}

export class StudioUpdate {
  private readonly currentVersion = readPackageVersion();
  private readonly install: (url: string) => Promise<boolean>;
  private cached?: StudioUpdateStatus;
  private checkedAt = 0;
  private checking?: Promise<StudioUpdateStatus>;
  private appliedVersion?: string;
  private offeredVersion?: string;
  installing = false;

  constructor(private readonly options: StudioUpdateOptions) {
    this.install = options.install ?? installGlobalRelease;
  }

  installationOffer(): { version?: string; installedVersion?: string } {
    return { version: this.offeredVersion, installedVersion: this.getInstalledVersion() };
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
    if (offline) return initial;
    const installedVersion = this.getInstalledVersion();
    if (installedVersion) {
      return {
        ...initial, state: "available", latestVersion: installedVersion, installedVersion,
        releaseUrl: `${STUDIO_RELEASES_URL}/tag/v${installedVersion}`
      };
    }
    const interval = refresh || this.cached?.state === "unavailable" ? RETRY_INTERVAL : CHECK_INTERVAL;
    if (!this.checking && (!this.cached || Date.now() - this.checkedAt >= interval)) {
      this.checking = this.check(initial).finally(() => { this.checking = undefined; });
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
          ...initial, state, releaseUrl, latestVersion: result.latestVersion,
          canInstall: state === "available" && initial.canRestart &&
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
    const installed = await this.install(this.assetUrl(version)).catch(() => false);
    if (!installed || (!this.options.install && readPackageVersion() !== version)) return false;
    this.appliedVersion = version;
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
