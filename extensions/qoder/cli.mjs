import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve, win32 as win32Path } from "node:path";

export const QODER_PROVIDER = "qoder-acp";
export const QODER_PACKAGE = "@qoder-ai/qodercli@1.1.102";
export const QODER_MARKER = "qoder-cli-login";

export function qoderInstallDir(agentDir) {
  return join(agentDir, "pi-studio", "qoder-cli");
}

export function qoderScript(installationDir) {
  return join(installationDir, "node_modules", "@qoder-ai", "qodercli", "bundle", "qodercli.js");
}

/**
 * Parse an npm-generated `.cmd` shim and return the JavaScript entry it launches.
 * Returns null if the batch file does not point to a simple Node JS entrypoint.
 */
export function parseQoderCmdShim(cmdPath, content) {
  let text = content;
  if (text === undefined) {
    try {
      text = readFileSync(cmdPath, "utf8");
    } catch {
      return null;
    }
  }
  const isWinPath = /^[A-Za-z]:|\\/.test(cmdPath);
  const flavor = isWinPath ? win32Path : { dirname, resolve };
  const pattern = /"(?:%~dp0%?|%dp0%)[\\/]+([^"\r\n]+?\.(?:c|m)?js)"/gi;
  let match;
  let found = null;
  while ((match = pattern.exec(text)) !== null) {
    found = match[1];
  }
  if (!found) return null;
  return flavor.resolve(flavor.dirname(cmdPath), ...found.split(/[\\/]+/));
}

function runnable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isIdeLauncher(candidatePath, directory) {
  try {
    const real = realpathSync(candidatePath).replaceAll("\\", "/");
    // The IDE can install an identically named launcher. It cannot run the CLI's ACP mode.
    return /\.app\/|\/\.qoder\/entry\//i.test(real) || /\/\.qoder\/entry[\\/]/i.test(directory);
  } catch {
    return true;
  }
}

export function findQoder(agentDir) {
  const pathEntries = (process.env.PATH ?? "")
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(isAbsolute);
  const directories = [
    ...pathEntries,
    join(homedir(), ".local", "bin"),
    join(homedir(), ".qoder", "bin"),
  ];
  const names = process.platform === "win32"
    ? ["qoder.exe", "qodercli.exe", "qoder.cmd", "qodercli.cmd"]
    : ["qoder", "qodercli"];
  for (const directory of new Set(directories)) {
    for (const name of names) {
      const path = join(directory, name);
      if (!runnable(path)) continue;
      if (isIdeLauncher(path, directory)) continue;
      if (process.platform === "win32" && /\.cmd$/i.test(name)) {
        const entry = parseQoderCmdShim(path);
        if (entry) {
          try {
            if (statSync(entry).isFile() && !isIdeLauncher(entry, dirname(entry))) {
              return { file: process.execPath, args: [entry] };
            }
          } catch {
            // Fall back to cmd.exe if shim target cannot be stat'd directly
          }
        }
        return { file: process.env.COMSPEC || "cmd.exe", args: ["/d", "/s", "/c", path] };
      }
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
