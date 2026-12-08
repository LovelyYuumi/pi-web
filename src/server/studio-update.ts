import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkLatestRelease, DEFAULT_RELEASE_API, detectInstallMethod, getPackageRoot, readPackageVersion, STUDIO_RELEASES_URL } from "../cli/update.js";
import { npmCommand, runSetupProcess } from "../pi/setup-process.js";
import { pathsEqual } from "../platform/paths.js";
import type { StudioUpdateStatus } from "../shared/types.js";

const CHECK_INTERVAL = 30 * 60_000;
const RETRY_INTERVAL = 60_000;

async function installGlobalRelease(url: string): Promise<boolean> {
  const rootDir = getPackageRoot();
  const cwd = dirname(rootDir);
  const probe = npmCommand(["root", "--global"]);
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
  const npm = npmCommand(["install", "--global", url, "--no-audit", "--no-fund"]);
  return runSetupProcess(npm.file, npm.args, cwd, AbortSignal.timeout(5 * 60_000));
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
  installedVersion?: string;
  installing = false;

  constructor(private readonly options: StudioUpdateOptions) {
    this.install = options.install ?? installGlobalRelease;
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
    const interval = refresh || this.cached?.state === "unavailable" ? RETRY_INTERVAL : CHECK_INTERVAL;
    if (!this.checking && (!this.cached || Date.now() - this.checkedAt >= interval)) {
      this.checking = this.check(initial).finally(() => { this.checking = undefined; });
    }
    const status = this.checking ? await this.checking : this.cached ?? initial;
    return { ...status, installedVersion: this.installedVersion };
  }

  private async check(initial: StudioUpdateStatus): Promise<StudioUpdateStatus> {
    let status = initial;
    try {
      const result = await (this.options.check ?? checkLatestRelease)(this.currentVersion, DEFAULT_RELEASE_API);
      if (result.status !== "no_release" && /^\d+\.\d+\.\d+$/.test(result.latestVersion)) {
        const releaseUrl = `${STUDIO_RELEASES_URL}/tag/v${result.latestVersion}`;
        const state = result.status === "update_available" ? "available" : "current";
        status = {
          ...initial, state, releaseUrl, latestVersion: result.latestVersion,
          canInstall: state === "available" && initial.canRestart &&
            Boolean(this.options.install || detectInstallMethod() === "npm-global") &&
            result.release.tarballAssetUrl === this.assetUrl(result.latestVersion)
        };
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
    this.installedVersion = version;
    return true;
  }

  private assetUrl(version: string): string {
    return `${STUDIO_RELEASES_URL}/download/v${version}/pi-web-${version}.tgz`;
  }
}
