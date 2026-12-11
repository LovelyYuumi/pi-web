import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { AvailableEditorInfo, ExternalEditorId } from "../shared/types.js";
import { parseNpmCmdShim } from "./pi-spawn.js";

interface EditorDescriptor {
  id: ExternalEditorId;
  label: string;
  bins: readonly string[];
  darwinApps?: readonly string[];
}

/**
 * Strictly hardcoded editor allowlist. Never accepts arbitrary executables from project configs.
 */
const EDITOR_ALLOWLIST: readonly EditorDescriptor[] = [
  {
    id: "cursor",
    label: "Cursor",
    bins: ["cursor"],
    darwinApps: ["/Applications/Cursor.app/Contents/Resources/app/bin/cursor"]
  },
  {
    id: "vscode",
    label: "VS Code",
    bins: ["code", "code-insiders"],
    darwinApps: [
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code"
    ]
  },
  {
    id: "zed",
    label: "Zed",
    bins: ["zed"],
    darwinApps: ["/Applications/Zed.app/Contents/MacOS/cli"]
  },
  {
    id: "antigravity",
    label: "Antigravity",
    // Do not probe bare `agy` on PATH (which may be the non-GUI Antigravity agent CLI);
    // only detect the explicit IDE app launcher when present.
    bins: [],
    darwinApps: ["/Applications/Antigravity.app/Contents/Resources/app/bin/agy"]
  },
  {
    id: "idea",
    label: "IntelliJ IDEA",
    bins: ["idea", "idea64"],
    darwinApps: [
      "/Applications/IntelliJ IDEA.app/Contents/MacOS/idea",
      "/Applications/IntelliJ IDEA Ultimate.app/Contents/MacOS/idea",
      "/Applications/IntelliJ IDEA CE.app/Contents/MacOS/idea"
    ]
  }
];

export function isExternalEditorId(value: unknown): value is ExternalEditorId {
  return value === "antigravity" || value === "cursor" || value === "vscode" || value === "zed" || value === "idea";
}

function findExecutableOnPath(bin: string, platform: NodeJS.Platform): string | null {
  const cmd = platform === "win32" ? "where" : "which";
  try {
    const stdout = execFileSync(cmd, [bin], {
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"]
    });
    const candidates = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (candidates.length === 0) return null;
    if (platform === "win32") {
      const exe = candidates.find((p) => p.toLowerCase().endsWith(".exe"));
      const cmdShim = candidates.find((p) => /\.(cmd|bat)$/i.test(p));
      return exe ?? cmdShim ?? candidates[0]!;
    }
    return candidates[0]!;
  } catch {
    return null;
  }
}

export function resolveEditorBinary(
  id: ExternalEditorId,
  platform: NodeJS.Platform = process.platform
): string | null {
  const desc = EDITOR_ALLOWLIST.find((item) => item.id === id);
  if (!desc) return null;

  for (const bin of desc.bins) {
    const found = findExecutableOnPath(bin, platform);
    if (found && existsSync(found)) return found;
  }
  if (platform === "darwin" && desc.darwinApps) {
    for (const candidate of desc.darwinApps) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Probes installed external editors from the hardcoded allowlist without exposing host paths to the browser.
 */
export function detectAvailableEditors(platform: NodeJS.Platform = process.platform): AvailableEditorInfo[] {
  const detected: AvailableEditorInfo[] = [];
  for (const desc of EDITOR_ALLOWLIST) {
    if (resolveEditorBinary(desc.id, platform)) {
      detected.push({ id: desc.id, label: desc.label });
    }
  }
  return detected;
}

/**
 * Builds deterministic CLI args (`--goto` / `file:line:col`) for each allowlisted editor.
 */
export function buildEditorArgs(
  id: ExternalEditorId,
  absPath: string,
  line?: number,
  column?: number
): string[] {
  const safeLine = typeof line === "number" && Number.isInteger(line) && line > 0 ? line : undefined;
  const safeCol = typeof column === "number" && Number.isInteger(column) && column > 0 ? column : 1;
  const target = safeLine ? `${absPath}:${safeLine}:${safeCol}` : absPath;

  if (id === "zed") {
    return [target];
  }
  if (id === "idea") {
    return safeLine ? ["--line", String(safeLine), absPath] : [absPath];
  }
  return safeLine ? ["--goto", target] : [absPath];
}

const CMD_METACHAR_RE = /[&|^%<>!()\r\n"]/;

export interface EditorLaunchInvocation {
  file: string;
  args: string[];
  env?: Record<string, string>;
}

function resolveWindowsElectronCli(cmdPath: string, exists: (p: string) => boolean, readText: (p: string) => string): EditorLaunchInvocation | null {
  let content = "";
  try {
    content = readText(cmdPath);
  } catch {
    return null;
  }
  // Standard VS Code / Cursor / Antigravity Windows CLI `.cmd` launches `%~dp0\..\Code.exe` (or Cursor/Antigravity) with `cli.js`.
  const exeMatch = /"(?:%~dp0%?|%dp0%)[\\/]+((?:\.\.[\\/]+)?[^"\r\n\\/:*?"<>|]+\.exe)"/i.exec(content);
  const cliMatch = /"(?:%~dp0%?|%dp0%)[\\/]+([^"\r\n]+?\bresources[\\/]+app[\\/]+out[\\/]+cli\.js)"/i.exec(content);
  if (exeMatch && cliMatch) {
    const binDir = path.win32.dirname(cmdPath);
    const exePath = path.win32.resolve(binDir, ...exeMatch[1]!.split(/[\\/]+/));
    const cliPath = path.win32.resolve(binDir, ...cliMatch[1]!.split(/[\\/]+/));
    if (exists(exePath) && exists(cliPath)) {
      return {
        file: exePath,
        args: [cliPath],
        env: { ELECTRON_RUN_AS_NODE: "1" }
      };
    }
  }
  const npmEntry = parseNpmCmdShim(cmdPath, content);
  if (npmEntry && exists(npmEntry)) {
    return {
      file: process.execPath,
      args: [npmEntry]
    };
  }
  return null;
}

/**
 * Resolves a safe `shell: false` invocation for allowlisted editors, avoiding `cmd.exe` shell
 * metacharacter interpretation on Windows `.cmd`/`.bat` shims.
 */
export function resolveEditorInvocation(
  _id: ExternalEditorId,
  bin: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  deps: {
    exists?: (p: string) => boolean;
    readText?: (p: string) => string;
    comspec?: string;
  } = {}
): EditorLaunchInvocation {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const exists = deps.exists ?? existsSync;
    const readText = deps.readText ?? ((p: string) => readFileSync(p, "utf8"));
    const direct = resolveWindowsElectronCli(bin, exists, readText);
    if (direct) {
      return {
        file: direct.file,
        args: [...direct.args, ...args],
        ...(direct.env ? { env: direct.env } : {})
      };
    }
    for (const part of [bin, ...args]) {
      if (CMD_METACHAR_RE.test(part)) {
        throw new Error("拒绝向 Windows 命令解释器传递包含元字符的文件路径");
      }
    }
    return {
      file: deps.comspec ?? process.env.COMSPEC ?? "cmd.exe",
      args: ["/d", "/s", "/c", bin, ...args]
    };
  }
  return { file: bin, args };
}

/**
 * Opens an already-validated regular file inside a hardcoded allowlisted editor using `shell: false`.
 */
export async function openFileInEditor(
  id: ExternalEditorId,
  absPath: string,
  line?: number,
  column?: number,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (!isExternalEditorId(id)) {
    throw new Error(`不支持的外部编辑器标识：${String(id)}`);
  }
  const st = lstatSync(absPath);
  if (st.isSymbolicLink() || !statSync(absPath).isFile()) {
    throw new Error("仅支持在外部编辑器中打开普通文件");
  }
  const bin = resolveEditorBinary(id, platform);
  if (!bin) {
    throw new Error(`未检测到已安装的 ${id} 命令行入口`);
  }
  const args = buildEditorArgs(id, absPath, line, column);
  const invocation = resolveEditorInvocation(id, bin, args, platform);
  await launchDetachedEditor(invocation);
}

/**
 * Opens an already-validated authorized project directory inside an allowlisted editor (e.g. IntelliJ IDEA).
 */
export async function openDirectoryInEditor(
  id: ExternalEditorId,
  absDirPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (!isExternalEditorId(id)) {
    throw new Error(`不支持的外部编辑器标识：${String(id)}`);
  }
  const st = lstatSync(absDirPath);
  if (st.isSymbolicLink() || !statSync(absDirPath).isDirectory()) {
    throw new Error("仅支持在外部编辑器中打开普通目录");
  }
  const bin = resolveEditorBinary(id, platform);
  if (!bin) {
    throw new Error(`未检测到已安装的 ${id} 命令行入口`);
  }
  const invocation = resolveEditorInvocation(id, bin, [absDirPath], platform);
  await launchDetachedEditor(invocation);
}

async function launchDetachedEditor(invocation: EditorLaunchInvocation): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      // Hide console shims, not the editor GUI the user explicitly asked to open.
      windowsHide: invocation.file === process.execPath || invocation.env?.ELECTRON_RUN_AS_NODE === "1" ||
        /^cmd(?:\.exe)?$/i.test(invocation.file.split(/[\\/]/).at(-1) ?? ""),
      ...(invocation.env ? { env: { ...process.env, ...invocation.env } } : {})
    });

    let settled = false;
    child.once("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    setImmediate(() => {
      if (!settled) {
        settled = true;
        child.unref();
        resolve();
      }
    });
  });
}
