import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix as posixPath, resolve, win32 as win32Path } from "node:path";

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

export function isQoderIdePath(rawPath, directory = "") {
  const normalized = `${rawPath}`.replaceAll("\\", "/");
  const normalizedDir = `${directory}`.replaceAll("\\", "/");
  // The desktop IDE installs a similarly named launcher that cannot run the CLI's ACP mode.
  return (
    /\.app\//i.test(normalized) ||
    /\/\.qoder\/entry(\/|$)/i.test(normalized) ||
    /\/\.qoder\/entry(\/|$)/i.test(normalizedDir) ||
    /\/programs\/qoder(\/|$)/i.test(normalized) ||
    /\/program files(?: \(x86\))?\/qoder(\/|$)/i.test(normalized)
  );
}

function isIdeLauncher(candidatePath, directory) {
  try {
    const real = realpathSync(candidatePath);
    return isQoderIdePath(real, directory);
  } catch {
    return true;
  }
}

function readEnvCaseInsensitive(env, key) {
  if (!env) return "";
  if (typeof env[key] === "string") return env[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === "string") return v;
  }
  return "";
}

/**
 * Returns deduplicated absolute directories to probe for `qoder` / `qodercli`
 * across macOS, Windows, and Linux — including non-login daemon / stripped-PATH setups.
 */
export function candidateQoderDirs({
  platform = process.platform,
  env = process.env,
  homeDir = homedir(),
  execPath = process.execPath
} = {}) {
  const isWin = platform === "win32";
  const pathMod = isWin ? win32Path : posixPath;
  const pathSep = isWin ? ";" : ":";
  const rawPath = readEnvCaseInsensitive(env, "PATH");
  const pathEntries = rawPath
    .split(pathSep)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => Boolean(entry) && pathMod.isAbsolute(entry));

  const execDir = execPath ? pathMod.dirname(execPath) : "";
  const extra = [];
  if (execDir && pathMod.isAbsolute(execDir)) extra.push(execDir);

  if (isWin) {
    const appData = readEnvCaseInsensitive(env, "APPDATA");
    const localAppData = readEnvCaseInsensitive(env, "LOCALAPPDATA");
    if (appData) extra.push(win32Path.join(appData, "npm"));
    if (localAppData) {
      extra.push(win32Path.join(localAppData, "pnpm"));
      extra.push(win32Path.join(localAppData, "Volta", "bin"));
    }
    if (homeDir) {
      extra.push(
        win32Path.join(homeDir, "scoop", "shims"),
        win32Path.join(homeDir, ".bun", "bin"),
        win32Path.join(homeDir, ".local", "bin"),
        win32Path.join(homeDir, ".qoder", "bin")
      );
    }
  } else {
    if (homeDir) {
      extra.push(
        posixPath.join(homeDir, ".local", "bin"),
        posixPath.join(homeDir, ".qoder", "bin"),
        posixPath.join(homeDir, ".npm-global", "bin"),
        posixPath.join(homeDir, ".volta", "bin"),
        posixPath.join(homeDir, ".bun", "bin"),
        posixPath.join(homeDir, ".pnpm-global", "bin")
      );
    }
    if (platform === "darwin") {
      extra.push("/opt/homebrew/bin", "/usr/local/bin");
    } else {
      extra.push("/usr/local/bin");
    }
  }

  const seen = new Set();
  const out = [];
  for (const dir of [...pathEntries, ...extra]) {
    if (!dir) continue;
    const key = isWin ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out;
}

export function findQoder(agentDir) {
  const directories = candidateQoderDirs();
  const names = process.platform === "win32"
    ? ["qoder.exe", "qodercli.exe", "qoder.cmd", "qodercli.cmd"]
    : ["qoder", "qodercli"];
  for (const directory of directories) {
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
