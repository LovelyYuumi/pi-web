import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { displaySessionEnv } from "../../extensions/qoder/session-env.mjs";
import { configuredWebTool, managedWebTools } from "../../extensions/qoder/web-tools.mjs";
import { connectDesktopDriver, desktopDriver, desktopEnabled, desktopPreferencesPath } from "../../extensions/desktop-runtime.mjs";
import { writeAtomicSecure } from "../server/state-files.js";
import type { BrowserConnection, ComputerControlsStatus, DesktopApprovalMode } from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { readJsonObjectForWrite } from "./settings-store.js";
import { withFileLock } from "./settings-lock.js";

const require = createRequire(import.meta.url);
export function hasOpenCli(): boolean {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (major === 20 && (minor! < 18 || (minor === 18 && patch! < 1))) return false;
  try { require.resolve("@jackwener/opencli"); return true; } catch { return false; }
}
const browserName = "pi-studio-browser";

function browserConfig(dir: string) {
  const file = join(dir, "mcp.json");
  const path = lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(file) : file;
  const document = readJsonObjectForWrite(path, "mcp.json");
  const entries = document.mcpServers === undefined ? {} : document.mcpServers;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("Invalid mcpServers");
  const servers = entries as Record<string, unknown>;
  const current = configuredWebTool(dir, browserName, servers[browserName]);
  if ((Object.hasOwn(servers, browserName) && !current) || Object.keys(servers).some(key =>
    key !== browserName && key.replaceAll("-", "_") === "pi_studio_browser")) throw new Error("Browser MCP configuration conflict");
  return { path, document, servers, current };
}
export function prepareBrowser(dir: string, requested?: boolean, channel?: BrowserConnection, migrateImplicitChrome = false): void {
  const { path } = browserConfig(dir);
  withFileLock(path, () => {
    const { document, servers, current } = browserConfig(dir);
    const recorded = servers[browserName] as { args?: string[] } | undefined;
    if (migrateImplicitChrome && (!current?.enabled || current.mode !== "chrome" || recorded?.args?.includes("--playwright"))) return;
    const previous = current?.mode;
    const selected = channel ?? (previous && previous !== "isolated" ? previous : hasOpenCli() ? "opencli" : "chrome");
    if (selected === "opencli" && channel && !hasOpenCli()) throw new Error("OpenCLI is unavailable.");

    const definition = managedWebTools(dir, selected)[browserName];
    const launcher = definition.args[0];
    const moduleUrl = new URL(selected === "opencli" ? "../../extensions/opencli-browser.mjs" : "../../extensions/browser-mcp.mjs", import.meta.url).href;
    const body = `import(${JSON.stringify(moduleUrl)}).then(m => m.serveBrowser(${JSON.stringify(dir)}, process.argv[3])).catch(() => { process.exitCode = 1; });\n`;
    withFileLock(launcher, () => {
      if (!existsSync(launcher) || readFileSync(launcher, "utf8") !== body) writeAtomicSecure(launcher, body);
    });
    const enabled = requested ?? current?.enabled ?? true;
    if (current?.enabled === enabled && !current.legacy && current.mode === selected &&
        (!channel || selected === "opencli" || recorded?.args?.at(-1) === "--playwright")) return;
    if (selected !== "opencli" && (channel || recorded?.args?.at(-1) === "--playwright")) definition.args.push("--playwright");
    servers[browserName] = { ...definition, enabled };
    writeAtomicSecure(path, JSON.stringify({ ...document, mcpServers: servers }, null, 2) + "\n");
  });
}
export function prepareDesktop(dir: string, requested?: boolean, approval?: DesktopApprovalMode): void {
  const path = desktopPreferencesPath(dir);
  withFileLock(path, () => {
    const prefs = readJsonObjectForWrite(path, "computer-use.json");
    if (prefs.enabled !== undefined && typeof prefs.enabled !== "boolean") throw new Error("Invalid desktop preference.");
    const enabled = requested ?? prefs.enabled ?? true;
    const nextApproval = approval ?? (prefs.approval === "standard" ? "standard" : "ask");
    if (prefs.enabled === enabled && prefs.approval === nextApproval && typeof prefs.revision === "string") return;
    writeAtomicSecure(path, JSON.stringify({ ...prefs, enabled, approval: nextApproval, revision: randomUUID() }) + "\n");
  });
}
export function desktopDisplay(): ComputerControlsStatus["display"] {
  if (process.platform !== "linux") return "native";
  return process.env.WAYLAND_DISPLAY ? "wayland" : process.env.DISPLAY ? "x11" : "none";
}

export function computerControlsStatus(override?: string): ComputerControlsStatus {
  const dir = resolveAgentDir(override);
  const opencliAvailable = hasOpenCli();
  let browserChannel: BrowserConnection = opencliAvailable ? "opencli" : "chrome";
  let browserEnabled = false;
  let browserConflict = false;
  try {
    const { current } = browserConfig(dir);
    browserEnabled = current?.enabled === true;
    if (current && current.mode !== "isolated") browserChannel = current.mode;
  } catch { browserConflict = true; }
  let desktopConflict = false;
  let desktopApproval: DesktopApprovalMode = "ask";
  try {
    const prefs = readJsonObjectForWrite(desktopPreferencesPath(dir), "computer-use.json");
    desktopConflict = prefs.enabled !== undefined && typeof prefs.enabled !== "boolean";
    if (prefs.approval === "standard") desktopApproval = "standard";
  } catch { desktopConflict = true; }
  let driverInstalled = false;
  try { desktopDriver(); driverInstalled = true; } catch { /* Optional native package may be omitted. */ }
  return { browserEnabled, browserChannel, opencliAvailable, browserConflict, desktopConflict, desktopApproval, desktopEnabled: desktopEnabled(dir), driverInstalled,
    platform: process.platform, display: desktopDisplay() };
}
export function setupComputerControls(override?: string): ComputerControlsStatus {
  const dir = resolveAgentDir(override);
  try { prepareBrowser(dir); } catch { /* A user-owned entry stays intact and is reported by status. */ }
  try { prepareDesktop(dir); } catch { /* Invalid profiles remain available for manual repair. */ }
  return computerControlsStatus(dir);
}

/** Only migrate the old implicit Chrome choice when the user already has a connected OpenCLI bridge. */
export async function setupLocalComputerControls(override?: string): Promise<ComputerControlsStatus> {
  const dir = resolveAgentDir(override);
  try {
    const { current, servers } = browserConfig(dir);
    const entry = servers[browserName] as { args?: string[] } | undefined;
    if (hasOpenCli() && current?.enabled && current.mode === "chrome" && !entry?.args?.includes("--playwright")) {
      const result = await fetch("http://127.0.0.1:19825/status", { signal: AbortSignal.timeout(350), redirect: "error" });
      const status = result.ok && await result.json();
      if (status?.extensionConnected === true && !status.profileRequired && !status.profileDisconnected) {
        prepareBrowser(dir, undefined, "opencli", true);
      }
    }
  } catch { /* Offline or unconfigured bridges keep the existing choice. */ }
  return setupComputerControls(override);
}

/** CuaDriver versions return either JSON fields or one status line per macOS permission. */
export function macPermissionStatus(text: string): "granted" | "required" | "connected" {
  if (/"(?:accessibility|screen_recording)"\s*:\s*false/i.test(text) ||
      /(?:accessibility|screen recording):\s*(?:not granted|denied|missing|required)/i.test(text)) return "required";
  const accessibility = /"accessibility"\s*:\s*true|\baccessibility:\s*granted\b/i.test(text);
  const screen = /"screen_recording"\s*:\s*true|\bscreen recording:\s*granted\b/i.test(text);
  return accessibility && screen ? "granted" : "connected";
}

export async function probeDesktopPermissions(signal: AbortSignal): Promise<"granted" | "required" | "connected"> {
  const client = await connectDesktopDriver(process.execPath, signal);
  try {
    const result = await client.callTool({ name: "check_permissions", arguments: { prompt: false } }, undefined, { signal });
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.filter(block => block.type === "text").map(block => block.text).join(" ");
    if (result.isError) {
      if (/permissions_pending|permission.denied|not.granted/i.test(text)) return "required";
      throw new Error("Desktop permission check failed.");
    }
    return process.platform === "darwin" ? macPermissionStatus(text) : "connected";
  } finally { await client.close(); }
}

/** Runs only on an explicit user action. Tab text stays in the probe process. */
export async function probeBrowserConnection(dir: string, signal: AbortSignal): Promise<"tab" | "blank"> {
  const { current } = browserConfig(dir);
  if (!current?.enabled || current.legacy || current.mode === "isolated") throw new Error("Browser control unavailable.");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "Pi Studio connection check", version: "1" });
  try {
    const transport = new StdioClientTransport({ command: process.execPath, args: current.definition.args,
      env: { ...displaySessionEnv(), ...(process.env.PI_WEB_STATE_DIR ? { PI_WEB_STATE_DIR: process.env.PI_WEB_STATE_DIR } : {}) },
      stderr: "ignore" });
    await client.connect(transport, { signal, timeout: 12000 });
    const result = await client.callTool({ name: "browser_tabs", arguments: { action: "list" } }, undefined, { signal, timeout: 75000 });
    if (result.isError) throw new Error("Browser connection unavailable.");
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.filter(block => block.type === "text").map(block => block.text).join("\n");
    return /^- \d+:.*\]\(https?:\/\//m.test(text) ? "tab" : "blank";
  } finally { await client.close(); }
}
