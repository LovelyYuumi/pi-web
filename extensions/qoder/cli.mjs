import { spawn } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export const QODER_PROVIDER = "qoder-acp";
export const QODER_PACKAGE = "@qoder-ai/qodercli@1.1.102";
export const QODER_MARKER = "qoder-cli-login";

export function qoderInstallDir(agentDir) {
  return join(agentDir, "pi-studio", "qoder-cli");
}

export function qoderScript(installationDir) {
  return join(installationDir, "node_modules", "@qoder-ai", "qodercli", "bundle", "qodercli.js");
}

function runnable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function findQoder(agentDir) {
  const directories = [
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute),
    join(homedir(), ".local", "bin"),
    join(homedir(), ".qoder", "bin"),
  ];
  const names = process.platform === "win32" ? ["qoder.exe", "qodercli.exe"] : ["qoder", "qodercli"];
  for (const directory of new Set(directories)) {
    for (const name of names) {
      const path = join(directory, name);
      if (!runnable(path)) continue;
      let real;
      try {
        real = realpathSync(path).replaceAll("\\", "/");
      } catch {
        continue;
      }
      // The IDE can install an identically named launcher. It cannot run the CLI's ACP mode.
      if (/\.app\/|\/\.qoder\/entry\//i.test(real) || /\/\.qoder\/entry[\\/]/i.test(directory)) continue;
      return { file: path, args: [] };
    }
  }
  const script = qoderScript(qoderInstallDir(agentDir));
  try {
    if (statSync(script).isFile()) return { file: process.execPath, args: [script] };
  } catch {
    // Display the install action if there is no existing CLI.
  }
  return undefined;
}

export function launchQoderLogin(command, cwd, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, [...command.args, "login"], {
      cwd,
      // The official CLI opens the browser itself. Its output includes private device identifiers.
      stdio: "ignore",
      signal,
      windowsHide: true,
    });
    child.once("error", () => reject(new Error("Could not start Qoder CLI sign-in.")));
    child.once("close", (code) => code === 0
      ? resolve()
      : reject(new Error("Qoder CLI sign-in did not complete.")));
  });
}
