import { displaySessionEnv } from "./session-env.mjs";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

function isNodeExecutable(command) {
  if (typeof command !== "string" || !command.trim()) return false;
  if (isAbsolute(command)) return /^node(?:js)?(?:\.exe)?$/i.test(basename(command));
  if (win32.isAbsolute(command)) return /^node(?:js)?(?:\.exe)?$/i.test(win32.basename(command));
  return false;
}

export const WEB_VERSION = "0.48.0";
export const BROWSER_VERSION = "0.0.86";
export const SEARCH_ENTRY = "node_modules/pi-web-access/dist/mcp-cli.js";
export const BROWSER_LAUNCHER = "playwright-mcp.cjs";

export const browserTools = {
  browser_navigate: "direct",
  browser_snapshot: "direct",
  browser_click: "direct",
  browser_type: "deferred",
  browser_fill_form: "deferred",
  browser_press_key: "deferred",
  browser_select_option: "deferred",
  browser_hover: "deferred",
  browser_tabs: "deferred",
  browser_close: "deferred",
  browser_navigate_back: "deferred",
  browser_wait_for: "deferred",
  browser_take_screenshot: "deferred"
};

export function webToolsBundle(agentDir) {
  return join(agentDir, "pi-studio", "web-tools", `${WEB_VERSION}-${BROWSER_VERSION}`);
}

export function managedWebTools(agentDir, mode = "chrome", legacyLauncher = false) {
  const bundle = webToolsBundle(agentDir);
  const shared = mode !== "isolated";
  const opencli = mode === "opencli";
  return {
    "pi-studio-web": {
      command: process.execPath,
      args: [join(bundle, SEARCH_ENTRY)],
      env: { PI_CODING_AGENT_DIR: join(bundle, "search"), EXA_API_KEY: "", EXA_BASE_URL: "" },
      exposure: "hidden",
      toolExposure: { web_search: "direct", fetch_content: "direct" },
      description: "Search the public web and fetch readable content from URLs."
    },
    "pi-studio-browser": {
      command: process.execPath,
      args: opencli
        ? [join(agentDir, "pi-studio", "browser", "opencli-mcp.cjs"), "--browser", "opencli"]
        : [shared && !legacyLauncher ? join(agentDir, "pi-studio", "browser", BROWSER_LAUNCHER) : join(bundle, BROWSER_LAUNCHER),
          ...(shared ? ["--browser", mode, "--extension", "--session-name", "Pi Studio"]
            : ["--browser", "chromium", "--headless", "--isolated", "--sandbox"]), "--no-webmcp"],
      env: opencli ? {} : { PLAYWRIGHT_BROWSERS_PATH: join(bundle, "browsers") },
      exposure: "hidden",
      // ACP bridges project the tool list at the start of the turn.
      toolExposure: Object.fromEntries(Object.keys(browserTools).filter(name => !opencli || (name !== "browser_fill_form" && name !== "browser_wait_for")).map(name => [name, "direct"])),
      description: opencli ? "Browse with OpenCLI in a signed-in browser profile using a dedicated task tab." : shared
        ? `Navigate and interact with ${mode === "msedge" ? "Edge" : "Chrome"} tabs explicitly connected through Playwright Extension.`
        : "Navigate, inspect and interact with pages in an isolated Chromium browser."
    }
  };
}

export function managedWebToolState(name, entry, expected) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const { enabled, ...definition } = entry;
  if (enabled !== undefined && typeof enabled !== "boolean") return;
  if (typeof definition.command !== "string" || !definition.command.trim()) return;
  // Pi Studio writes Node's execPath into mcp.json; inside a standalone Bun-compiled `pi` binary,
  // `expected.command` points to `pi` itself, so accept an absolute Node binary path while still
  // rejecting arbitrary or user-customized commands.
  const sameCommand = definition.command === expected.command;
  const allowedStandaloneNode = !isNodeExecutable(expected.command) && isNodeExecutable(definition.command);
  if (!sameCommand && !allowedStandaloneNode) return;
  const normalized = sameCommand ? definition : { ...definition, command: expected.command };
  if (name === "pi-studio-browser" && Array.isArray(normalized.args) && normalized.args.at(-1) === "--playwright") {
    if (expected.args.includes("--extension") && isDeepStrictEqual({ ...normalized, args: normalized.args.slice(0, -1) }, expected)) return { enabled: enabled !== false, legacy: false };
  }
  if (isDeepStrictEqual(normalized, expected)) return { enabled: enabled !== false, legacy: false };
  if (name === "pi-studio-browser" && isDeepStrictEqual(normalized, { ...expected, toolExposure: browserTools })) {
    return { enabled: enabled !== false, legacy: true };
  }
}

export function configuredWebTool(agentDir, name, entry) {
  for (const [mode, legacyLauncher] of [["chrome", false], ["opencli", false], ["msedge", false], ["chrome", true], ["isolated", true]]) {
    const definition = managedWebTools(agentDir, mode, legacyLauncher)[name];
    const state = definition && managedWebToolState(name, entry, definition);
    if (state) return { ...state, mode, legacy: state.legacy || (name === "pi-studio-browser" && legacyLauncher), definition: { ...definition, command: entry.command } };
  }
}

export function enabledWebTools(agentDir) {
  try {
    const config = join(agentDir, "mcp.json");
    if (!statSync(config).isFile()) return [];
    const entries = JSON.parse(readFileSync(config, "utf8").replace(/^\uFEFF/, "")).mcpServers;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return [];
    const names = Object.keys(entries);
    return Object.keys(managedWebTools(agentDir)).flatMap((name) => {
      const alias = name.replaceAll("-", "_");
      if (names.some((key) => key !== name && key.replaceAll("-", "_") === alias)) return [];
      const current = configuredWebTool(agentDir, name, entries[name]);
      return current?.enabled && current.mode !== "isolated" && existsSync(current.definition.args[0]) ? [[name, current.definition]] : [];
    });
  } catch {
    return [];
  }
}

export function qoderWebMcpServers(agentDir) {
  const launcher = fileURLToPath(new URL("./filtered-web-mcp.mjs", import.meta.url));
  return enabledWebTools(agentDir).map(([name, definition]) => ({
    name,
    command: definition.command || process.execPath,
    args: name === "pi-studio-browser" && ["opencli", "chrome"].some(mode => definition.args[0] === managedWebTools(agentDir, mode)[name].args[0])
      ? definition.args : [launcher, agentDir, name],
    env: name === "pi-studio-browser"
      ? Object.entries(displaySessionEnv()).map(([name, value]) => ({ name, value }))
      : []
  }));
}
