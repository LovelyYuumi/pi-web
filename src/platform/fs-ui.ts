import { execFile, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { resolveCommandOnPath } from "./pi-spawn.js";

const execFileAsync = promisify(execFile);

export type FileManagerKind = "finder" | "explorer" | "file-manager";

export interface FileManagerInfo {
  kind: FileManagerKind;
  labelZh: string;
  labelEn: string;
}

export function getFileManagerInfo(platform: NodeJS.Platform = process.platform): FileManagerInfo {
  if (platform === "darwin") return { kind: "finder", labelZh: "访达", labelEn: "Finder" };
  if (platform === "win32") return { kind: "explorer", labelZh: "资源管理器", labelEn: "File Explorer" };
  return { kind: "file-manager", labelZh: "文件管理器", labelEn: "File Manager" };
}

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function runDetached(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: "ignore", detached: true, windowsHide: false, shell: false });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

// Pass paths as data. With zero child items the Shell opens the parent of the
// absolute PIDL and selects the item, including names with spaces or commas.
const WINDOWS_SELECT_ITEM = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PiFileSelection {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  public static extern int SHParseDisplayName(string name, IntPtr binding, out IntPtr item, uint attributes, IntPtr result);
  [DllImport("shell32.dll", ExactSpelling = true)]
  public static extern int SHOpenFolderAndSelectItems(IntPtr item, uint count, IntPtr children, uint flags);
}
'@
$item = [IntPtr]::Zero
try {
  $hr = [PiFileSelection]::SHParseDisplayName($env:PIW_REVEAL_ITEM, [IntPtr]::Zero, [ref]$item, 0, [IntPtr]::Zero)
  [Runtime.InteropServices.Marshal]::ThrowExceptionForHR($hr)
  $hr = [PiFileSelection]::SHOpenFolderAndSelectItems($item, 0, [IntPtr]::Zero, 0)
  [Runtime.InteropServices.Marshal]::ThrowExceptionForHR($hr)
} finally {
  if ($item -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::FreeCoTaskMem($item) }
}
`;

/** Select an item, or open a normal directory for callers browsing a project. */
export async function revealInFileManager(
  target: string,
  platform: NodeJS.Platform = process.platform,
  intent: "browse" | "select" = "browse"
): Promise<"selection-requested" | "folder-opened"> {
  const openDirectory = intent === "browse" && isDirectory(target);
  if (platform === "darwin") {
    const args = openDirectory ? ["-b", "com.apple.finder", target] : ["-R", target];
    await execFileAsync("/usr/bin/open", args, { timeout: 5000 });
    return openDirectory ? "folder-opened" : "selection-requested";
  }
  if (platform === "win32") {
    if (openDirectory) {
      await runDetached("explorer.exe", [target]);
    } else {
      await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", WINDOWS_SELECT_ITEM], {
        env: { ...process.env, PIW_REVEAL_ITEM: target }, timeout: 15_000, windowsHide: true
      });
    }
    return openDirectory ? "folder-opened" : "selection-requested";
  }
  if (resolveCommandOnPath("gdbus", platform)) {
    try {
      await execFileAsync(
        "gdbus",
        [
          "call", "--session",
          "--dest", "org.freedesktop.FileManager1",
          "--object-path", "/org/freedesktop/FileManager1",
          "--method", "org.freedesktop.FileManager1.ShowItems",
          `['${pathToFileURL(target).href.replaceAll("'", "%27")}']`, ""
        ],
        { timeout: 5000 }
      );
      return "selection-requested";
    } catch {
      // Some desktops only implement opening the containing folder.
    }
  }
  await execFileAsync("xdg-open", [openDirectory ? target : dirname(target)], { timeout: 5000 });
  return "folder-opened";
}

export function canUseNativeDirectoryPicker(
  platform: NodeJS.Platform = process.platform,
  findOnPath: (cmd: string) => string | null = (c) => resolveCommandOnPath(c, platform)
): boolean {
  if (process.env.PI_WEB_DISABLE_NATIVE_PICKER === "1") return false;
  if (platform === "darwin" || platform === "win32") return true;
  return Boolean(findOnPath("zenity") || findOnPath("kdialog"));
}

export interface NativePickOutcome {
  supported: boolean;
  cancelled?: boolean;
  path?: string;
  paths?: string[];
}

const PICK_PROMPT = "选择要添加到 Pi Studio 项目的本地目录";
const PICK_PROMPT_MAC = "选择要添加到 Pi Studio 项目的本地目录（按住 ⌘ 可多选）";

/** Parses newline-delimited directory paths returned by native multi-select folder dialogs. */
export function parseNativePickedPaths(stdout: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    let p = rawLine.trim();
    if (!p) continue;
    if (p !== "/" && !/^[A-Za-z]:[\\/]$/.test(p)) {
      p = p.replace(/[\\/]+$/, "");
      if (!p) p = "/";
    }
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

const WINDOWS_PICKER_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class FgWin {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  public static List<IntPtr> WindowsOf(uint pid) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
}
"@
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '${PICK_PROMPT}'
$dialog.ShowNewFolderButton = $true
# The daemon is a background process, so Windows denies it foreground focus and the
# dialog lands behind the browser. Pin it top-most and retry foreground via thread
# input attach so the picker is visible without Alt+Tab.
$script:tries = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 250
$timer.Add_Tick({
  $script:tries++
  $wins = [FgWin]::WindowsOf([uint32]$PID)
  foreach ($hwnd in $wins) {
    [FgWin]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0043) | Out-Null
    $fgPid = 0
    $fgThread = [FgWin]::GetWindowThreadProcessId([FgWin]::GetForegroundWindow(), [ref]$fgPid)
    $cur = [FgWin]::GetCurrentThreadId()
    [FgWin]::AttachThreadInput($cur, $fgThread, $true) | Out-Null
    [FgWin]::BringWindowToTop($hwnd) | Out-Null
    [FgWin]::SetForegroundWindow($hwnd) | Out-Null
    [FgWin]::AttachThreadInput($cur, $fgThread, $false) | Out-Null
    if ([FgWin]::GetForegroundWindow() -eq $hwnd) { $timer.Stop(); break }
  }
  if ($script:tries -ge 20) { $timer.Stop() }
})
$timer.Start()
if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }
$timer.Stop()
`;

/** Show the host's native "choose folder" dialog; resolves with `supported: false` when unavailable. */
export async function pickDirectoryNative(platform: NodeJS.Platform = process.platform): Promise<NativePickOutcome> {
  if (!canUseNativeDirectoryPicker(platform)) return { supported: false };
  const options = { timeout: 120_000, maxBuffer: 256 * 1024, windowsHide: true, encoding: "utf8" as const };
  try {
    if (platform === "darwin") {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e", `set picked to choose folder with prompt "${PICK_PROMPT_MAC}" with multiple selections allowed`,
          "-e", 'set out to ""',
          "-e", "repeat with f in picked",
          "-e", "set out to out & POSIX path of f & linefeed",
          "-e", "end repeat",
          "-e", "return out"
        ],
        options
      );
      const paths = parseNativePickedPaths(stdout);
      return paths.length > 0
        ? { supported: true, cancelled: false, path: paths[0], paths }
        : { supported: true, cancelled: true };
    }
    if (platform === "win32") {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-Command", WINDOWS_PICKER_SCRIPT],
        { ...options, windowsHide: true }
      );
      const paths = parseNativePickedPaths(stdout);
      return paths.length > 0
        ? { supported: true, cancelled: false, path: paths[0], paths }
        : { supported: true, cancelled: true };
    }
    const zenity = resolveCommandOnPath("zenity", platform);
    const [file, args] = zenity
      ? [zenity, ["--file-selection", "--directory", "--multiple", "--separator=\n", `--title=${PICK_PROMPT}`]]
      : [resolveCommandOnPath("kdialog", platform)!, ["--getexistingdirectory", ".", "--title", PICK_PROMPT]];
    const { stdout } = await execFileAsync(file, args, options);
    const paths = parseNativePickedPaths(stdout);
    return paths.length > 0
      ? { supported: true, cancelled: false, path: paths[0], paths }
      : { supported: true, cancelled: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const stderr = (err as { stderr?: string }).stderr || "";
    const code = (err as { code?: number | string }).code;
    // osascript -128 / zenity & kdialog exit code 1 mean the user cancelled.
    if (msg.includes("-128") || stderr.includes("-128") || /cancel/i.test(msg + stderr) || (platform === "linux" && code === 1)) {
      return { supported: true, cancelled: true };
    }
    return { supported: false };
  }
}
