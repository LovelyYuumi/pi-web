import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export interface LaunchDesktopAppOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  projectId?: string;
  exists?: (target: string) => boolean;
}

/**
 * Locate an installed Pi Studio desktop application on macOS or Windows.
 * Supports overriding via `PI_STUDIO_APP_PATH` for local builds and testing.
 */
export function findDesktopAppPath(options: LaunchDesktopAppOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  const exists = options.exists ?? existsSync;

  const override = env.PI_STUDIO_APP_PATH?.trim();
  if (override && exists(override)) return override;

  if (platform === "darwin") {
    const candidates = [
      "/Applications/Pi Studio.app",
      path.posix.join(home, "Applications", "Pi Studio.app")
    ];
    return candidates.find((candidate) => exists(candidate)) ?? null;
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const candidates = [
      path.win32.join(localAppData, "Pi Studio", "Pi Studio.exe"),
      path.win32.join(programFiles, "Pi Studio", "Pi Studio.exe")
    ];
    return candidates.find((candidate) => exists(candidate)) ?? null;
  }

  return null;
}

/**
 * Launch or focus the single-instance Pi Studio desktop app, optionally switching
 * to `projectId` inside the existing window.
 */
export function launchDesktopApp(options: LaunchDesktopAppOptions = {}): Promise<{ launched: boolean; appPath?: string }> {
  const platform = options.platform ?? process.platform;
  const appPath = findDesktopAppPath(options);
  if (!appPath) return Promise.resolve({ launched: false });

  let file: string;
  let args: string[];
  if (platform === "darwin") {
    file = "/usr/bin/open";
    args = ["-a", appPath];
    if (options.projectId) {
      args.push("--args", "--project", options.projectId);
    }
  } else if (platform === "win32") {
    file = appPath;
    args = options.projectId ? ["--project", options.projectId] : [];
  } else {
    return Promise.resolve({ launched: false });
  }

  return new Promise((resolveLaunch) => {
    let child;
    try {
      child = spawn(file, args, {
        stdio: "ignore",
        detached: true,
        shell: false,
        windowsHide: true
      });
    } catch {
      resolveLaunch({ launched: false, appPath });
      return;
    }

    let settled = false;
    child.once("error", () => {
      if (!settled) {
        settled = true;
        resolveLaunch({ launched: false, appPath });
      }
    });
    child.once("exit", (code) => {
      if (!settled) {
        settled = true;
        resolveLaunch({ launched: code === 0, appPath });
      }
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        child.unref();
        resolveLaunch({ launched: true, appPath });
      }
    }, 800).unref();
  });
}
