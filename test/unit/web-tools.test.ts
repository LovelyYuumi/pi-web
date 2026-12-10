import { displaySessionEnv } from "../../extensions/qoder/session-env.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { managedWebToolState, managedWebTools, qoderWebMcpServers, webToolsBundle } from "../../extensions/qoder/web-tools.mjs";
import { runSetupProcess } from "../../src/pi/setup-process.js";
import { WebToolsManager } from "../../src/pi/web-tools.js";

vi.mock("../../src/pi/setup-process.js", { spy: true });

let profile: string;
let config: string;
const refreshRuntimes = vi.fn(async () => ({ deferred: 2 }));

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "pi-studio-web-config-"));
  config = join(profile, "mcp.json");
  refreshRuntimes.mockClear();
  vi.mocked(runSetupProcess).mockImplementation(async (_file, _args, cwd, _signal, options) => {
    const probeConfig = join(cwd, "mcp.json");
    const mcpServers = existsSync(probeConfig) ? JSON.parse(readFileSync(probeConfig, "utf8")).mcpServers : {};
    const servers = Object.entries<{ toolExposure: Record<string, string> }>(mcpServers).map(([name, item]) => ({
      name, state: "connected", tools: Object.keys(item.toolExposure)
    }));
    options?.onStdout?.(Buffer.from(JSON.stringify({ servers, errors: [] })));
    return true;
  });
});

afterEach(() => {
  rmSync(profile, { recursive: true, force: true });
  vi.mocked(runSetupProcess).mockReset();
});

function makeManager(offline = false) {
  return new WebToolsManager({ piBin: "pi", agentDirOverride: profile, offline, refreshRuntimes });
}

function seedBundle() {
  const bundle = webToolsBundle(profile);
  for (const name of ["node_modules/pi-web-access/dist/mcp-cli.js", "playwright-mcp.cjs", "search/web-search.json"]) {
    const file = join(bundle, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
  }
  const browser = managedWebTools(profile)["pi-studio-browser"].args[0];
  mkdirSync(dirname(browser), { recursive: true });
  writeFileSync(browser, "");
  mkdirSync(join(bundle, "browsers"));
}

async function settle(manager: WebToolsManager) {
  await vi.waitFor(() => expect(manager.status().pending).toBeUndefined());
  return manager.status();
}

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const compatible = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 19);

it.skipIf(!compatible)("enables and disables only the managed servers while retaining existing MCP credentials locally", async () => {
  const existing = { url: "https://example.com/mcp", headers: { Authorization: "fixture-secret" } };
  writeFileSync(config, JSON.stringify({ keep: true, mcpServers: { existing } }));
  seedBundle();
  const manager = makeManager();

  expect(manager.start(true)).toBe(true);
  expect(manager.start(false)).toBe(false);
  const enabled = await settle(manager);
  expect(enabled).toMatchObject({ installed: true, enabledCount: 2, deferredSessions: 2 });
  expect(JSON.stringify(enabled)).not.toContain("fixture-secret");

  const document = JSON.parse(readFileSync(config, "utf8"));
  expect(document).toMatchObject({ keep: true, mcpServers: { existing } });
  expect(document.mcpServers["pi-studio-browser"]).toMatchObject({ enabled: true, exposure: "hidden" });
  expect(document.mcpServers["pi-studio-browser"].toolExposure).not.toHaveProperty("browser_run_code_unsafe");
  expect(document.mcpServers["pi-studio-browser"].toolExposure).not.toHaveProperty("browser_file_upload");

  expect(manager.start(false)).toBe(true);
  expect(await settle(manager)).toMatchObject({ installed: true, enabledCount: 0 });
  expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({
    keep: true,
    mcpServers: { existing, "pi-studio-web": { enabled: false }, "pi-studio-browser": { enabled: false } }
  });
  expect(refreshRuntimes).toHaveBeenCalledTimes(2);
});

it.skipIf(!compatible)("applies the ACP update to existing managed web tools with the same enable action", async () => {
  seedBundle();
  const servers = managedWebTools(profile);
  const browser = servers["pi-studio-browser"]!;
  for (const name of Object.keys(browser.toolExposure)) {
    if (!["browser_navigate", "browser_snapshot", "browser_click"].includes(name)) browser.toolExposure[name] = "deferred";
  }
  const other = { command: "/existing-custom-tool" };
  writeFileSync(config, JSON.stringify({ mcpServers: { ...servers, other } }));
  const prepareQoder = vi.fn();
  const manager = new WebToolsManager({ piBin: "pi", agentDirOverride: profile, refreshRuntimes, prepareQoder });

  expect(manager.status()).toMatchObject({ enabledCount: 2, updateAvailable: true });
  expect(manager.start(true)).toBe(true);
  expect(await settle(manager)).toMatchObject({ enabledCount: 2, updateAvailable: undefined });
  expect(prepareQoder).toHaveBeenCalledOnce();
  const migrated = JSON.parse(readFileSync(config, "utf8"));
  expect(migrated.mcpServers.other).toEqual(other);
  expect(migrated.mcpServers["pi-studio-browser"].toolExposure.browser_fill_form).toBe("direct");
});

it.skipIf(!compatible)("switches the managed browser to a consent-based Chrome connection without a Chromium download", async () => {
  seedBundle();
  rmSync(join(webToolsBundle(profile), "browsers"), { recursive: true, force: true });
  writeFileSync(config, JSON.stringify({ mcpServers: managedWebTools(profile, "isolated") }));
  const manager = makeManager();
  expect(manager.status().browserMode).toBe("isolated");
  expect(manager.start(true, "chrome")).toBe(true);
  expect(await settle(manager)).toMatchObject({ enabledCount: 2, browserMode: "chrome" });
  expect(existsSync(join(webToolsBundle(profile), "browsers"))).toBe(false);
  const entry = JSON.parse(readFileSync(config, "utf8")).mcpServers["pi-studio-browser"];
  expect(entry.args).toContain("--extension");
  expect(entry.args).not.toContain("--isolated");
  expect(entry.env).not.toHaveProperty("PLAYWRIGHT_MCP_EXTENSION_TOKEN");
  expect(qoderWebMcpServers(profile)).toHaveLength(2);
});

it("passes only enabled Pi Studio servers to Qoder, ignoring custom and conflicting commands", () => {
  seedBundle();
  const servers = managedWebTools(profile);
  writeFileSync(config, JSON.stringify({ mcpServers: {
    "pi-studio-web": { ...servers["pi-studio-web"], enabled: false },
    "pi-studio-browser": servers["pi-studio-browser"],
    custom: { command: "/custom-tool", env: { TOKEN: "fixture-local-value" } }
  } }));
  expect(qoderWebMcpServers(profile)).toEqual([{
    name: "pi-studio-browser", command: process.execPath,
    args: servers["pi-studio-browser"].args, env: Object.entries(displaySessionEnv()).map(([name, value]) => ({ name, value }))
  }]);

  writeFileSync(config, JSON.stringify({ mcpServers: {
    "pi-studio-web": { ...servers["pi-studio-web"], command: "/custom-tool" },
    "pi-studio-browser": servers["pi-studio-browser"],
    "pi_studio_browser": { command: "/custom-tool" }
  } }));
  expect(qoderWebMcpServers(profile)).toEqual([]);
});

it("accepts Node execPath entries when evaluated inside a standalone Bun pi binary, while rejecting forged commands", () => {
  const expected = {
    ...managedWebTools(profile)["pi-studio-web"],
    command: "/Users/example/.pi-web/tools/pi/1.8.0-darwin-arm64/pi"
  };
  expect(managedWebToolState("pi-studio-web", { ...expected, command: "/usr/local/bin/node" }, expected))
    .toEqual({ enabled: true, legacy: false });
  expect(managedWebToolState("pi-studio-web", { ...expected, command: "C:\\Program Files\\nodejs\\node.exe" }, expected))
    .toEqual({ enabled: true, legacy: false });
  expect(managedWebToolState("pi-studio-web", { ...expected, command: "/custom-tool" }, expected)).toBeUndefined();
  expect(managedWebToolState("pi-studio-web", { ...expected, command: "node" }, expected)).toBeUndefined();
});

it.each([
  '{ malformed',
  JSON.stringify({ mcpServers: { "pi-studio-web": { command: "custom" } } }),
  JSON.stringify({ mcpServers: { "pi_studio_browser": { command: "custom" } } })
])("preserves a conflicting or invalid MCP configuration", async (source) => {
  writeFileSync(config, source);
  const manager = makeManager();
  expect(manager.status().error).toBe("config_conflict");
  manager.start(true);
  expect(await settle(manager)).toMatchObject({ error: "config_conflict" });
  expect(readFileSync(config, "utf8")).toBe(source);
  expect(runSetupProcess).not.toHaveBeenCalled();
});

it.skipIf(!compatible)("leaves the profile unchanged if Pi cannot connect to the tools", async () => {
  seedBundle();
  vi.mocked(runSetupProcess).mockImplementation(async (_file, _args, _cwd, _signal, options) => {
    options?.onStdout?.(Buffer.from('{"servers":[],"errors":[]}'));
    return true;
  });
  const manager = makeManager();
  manager.start(true);
  expect(await settle(manager)).toMatchObject({ enabledCount: 0, error: "check_failed" });
  expect(existsSync(config)).toBe(false);
});

it("does not start downloads while offline", async () => {
  const manager = makeManager(true);
  manager.start(true);
  expect(await settle(manager)).toMatchObject({ installed: false, enabledCount: 0, error: "offline" });
  expect(runSetupProcess).not.toHaveBeenCalled();
  expect(existsSync(config)).toBe(false);
});

it.skipIf(!compatible)("auto-enables built-in web search by default when unconfigured and respects explicit disable", async () => {
  seedBundle();
  const manager = makeManager();

  // First boot with no pi-studio-web entry -> auto-enables search-only cleanly.
  expect(manager.ensureDefaultSearchEnabled()).toBe(true);
  expect(await settle(manager)).toMatchObject({ installed: true, searchEnabled: true, enabledCount: 1 });
  expect(JSON.parse(readFileSync(config, "utf8")).mcpServers["pi-studio-web"]).toMatchObject({ enabled: true });

  // Second boot when already configured -> no-op.
  expect(manager.ensureDefaultSearchEnabled()).toBe(false);

  // User explicitly disables web search -> future boots must NOT re-enable it.
  expect(manager.start(false, undefined, true)).toBe(true);
  expect(await settle(manager)).toMatchObject({ searchEnabled: false, enabledCount: 0 });
  expect(manager.ensureDefaultSearchEnabled()).toBe(false);
});

it("skips default web search auto-enable while offline or when mcp.json has conflicts", () => {
  const offlineManager = makeManager(true);
  expect(offlineManager.ensureDefaultSearchEnabled()).toBe(false);

  writeFileSync(config, "{ malformed");
  const conflictManager = makeManager();
  expect(conflictManager.ensureDefaultSearchEnabled()).toBe(false);
  expect(runSetupProcess).not.toHaveBeenCalled();
});
