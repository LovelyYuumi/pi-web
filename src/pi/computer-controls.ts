import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { displaySessionEnv } from "../../extensions/qoder/session-env.mjs";
import { configuredWebTool, managedWebTools } from "../../extensions/qoder/web-tools.mjs";
import { connectDesktopDriver, desktopDriver, desktopEnabled, desktopPreferencesPath } from "../../extensions/desktop-runtime.mjs";
import { writeAtomicSecure } from "../server/state-files.js";
import type { ComputerControlsStatus } from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { readJsonObjectForWrite } from "./settings-store.js";
import { withFileLock } from "./settings-lock.js";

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
export function prepareBrowser(dir: string, requested?: boolean, channel?: "chrome" | "msedge"): void {
  const { path } = browserConfig(dir);
  withFileLock(path, () => {
    const { document, servers, current } = browserConfig(dir);
    const selected = channel ?? (current?.mode === "msedge" ? "msedge" : "chrome");
    const definition = managedWebTools(dir, selected)[browserName];
    const launcher = definition.args[0];
    const moduleUrl = new URL("../../extensions/browser-mcp.mjs", import.meta.url).href;
    const body = `import(${JSON.stringify(moduleUrl)}).then(m => m.serveBrowser(${JSON.stringify(dir)}, process.argv[3])).catch(() => { process.exitCode = 1; });\n`;
    withFileLock(launcher, () => {
      if (!existsSync(launcher) || readFileSync(launcher, "utf8") !== body) writeAtomicSecure(launcher, body);
    });
    const enabled = requested ?? current?.enabled ?? true;
    if (current?.enabled === enabled && !current.legacy && current.mode === selected) return;
    servers[browserName] = { ...definition, enabled };
    writeAtomicSecure(path, JSON.stringify({ ...document, mcpServers: servers }, null, 2) + "\n");
  });
}
export function prepareDesktop(dir: string, requested?: boolean): void {
  const path = desktopPreferencesPath(dir);
  withFileLock(path, () => {
    const prefs = readJsonObjectForWrite(path, "computer-use.json");
    if (prefs.enabled !== undefined && typeof prefs.enabled !== "boolean") throw new Error("Invalid desktop preference.");
    const enabled = requested ?? prefs.enabled ?? true;
    if (prefs.enabled === enabled && typeof prefs.revision === "string") return;
    writeAtomicSecure(path, JSON.stringify({ ...prefs, enabled, revision: randomUUID() }) + "\n");
  });
}
export function desktopDisplay(): ComputerControlsStatus["display"] {
  if (process.platform !== "linux") return "native";
  return process.env.WAYLAND_DISPLAY ? "wayland" : process.env.DISPLAY ? "x11" : "none";
}

export function computerControlsStatus(override?: string): ComputerControlsStatus {
  const dir = resolveAgentDir(override);
  let browserChannel: "chrome" | "msedge" = "chrome";
  let browserEnabled = false;
  let browserConflict = false;
  try {
    const { current } = browserConfig(dir);
    browserEnabled = current?.enabled === true;
    if (current?.mode === "msedge") browserChannel = "msedge";
  } catch { browserConflict = true; }
  let desktopConflict = false;
  try {
    const value = readJsonObjectForWrite(desktopPreferencesPath(dir), "computer-use.json").enabled;
    desktopConflict = value !== undefined && typeof value !== "boolean";
  } catch { desktopConflict = true; }
  let driverInstalled = false;
  try { desktopDriver(); driverInstalled = true; } catch { /* Optional native package may be omitted. */ }
  return { browserEnabled, browserChannel, browserConflict, desktopConflict, desktopEnabled: desktopEnabled(dir), driverInstalled,
    platform: process.platform, display: desktopDisplay() };
}
export function setupComputerControls(override?: string): ComputerControlsStatus {
  const dir = resolveAgentDir(override);
  try { prepareBrowser(dir); } catch { /* A user-owned entry stays intact and is reported by status. */ }
  try { prepareDesktop(dir); } catch { /* Invalid profiles remain available for manual repair. */ }
  return computerControlsStatus(dir);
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
