import { displaySessionEnv } from "../../extensions/qoder/session-env.mjs";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { managedWebTools } from "../../extensions/qoder/web-tools.mjs";
import { computerControlsStatus, macPermissionStatus, prepareBrowser, prepareDesktop, setupComputerControls, setupLocalComputerControls } from "../../src/pi/computer-controls.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "piw-computer-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("enables both capabilities on first run without installing search or an isolated browser", () => {
  expect(setupComputerControls(dir)).toMatchObject({ browserEnabled: true, desktopEnabled: true });
  const entries = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8")).mcpServers;
  expect(Object.keys(entries)).toEqual(["pi-studio-browser"]);
  expect(entries["pi-studio-browser"].args).toContain("opencli");
  expect(existsSync(join(dir, "pi-studio", "web-tools"))).toBe(false);
  prepareBrowser(dir, false);
  expect(setupComputerControls(dir)).toMatchObject({ browserEnabled: false, desktopEnabled: true });
  prepareDesktop(dir, false);
  prepareBrowser(dir, true);
  expect(setupComputerControls(dir)).toMatchObject({ browserEnabled: true, desktopEnabled: false });
});

it("prefers an already connected bridge on upgrade while preserving explicit Playwright and disabled choices", async () => {
  const path = join(dir, "mcp.json");
  const legacy = managedWebTools(dir, "chrome")["pi-studio-browser"];
  writeFileSync(path, JSON.stringify({ mcpServers: { "pi-studio-browser": legacy } }));
  const status = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ extensionConnected: true }));
  try {
    expect((await setupLocalComputerControls(dir)).browserChannel).toBe("opencli");
    expect(status).toHaveBeenCalledTimes(1);
    prepareBrowser(dir, true, "chrome");
    expect((await setupLocalComputerControls(dir)).browserChannel).toBe("chrome");
    expect(status).toHaveBeenCalledTimes(1);
    writeFileSync(path, JSON.stringify({ mcpServers: { "pi-studio-browser": { ...legacy, enabled: false } } }));
    expect(await setupLocalComputerControls(dir)).toMatchObject({ browserChannel: "chrome", browserEnabled: false });
    expect(status).toHaveBeenCalledTimes(1);
  } finally { status.mockRestore(); }
});

it("keeps the selected existing Edge profile channel across setup and desktop changes", () => {
  setupComputerControls(dir);
  prepareBrowser(dir, true, "msedge");
  prepareDesktop(dir, false);
  expect(setupComputerControls(dir)).toMatchObject({ browserChannel: "msedge", browserEnabled: true, desktopEnabled: false });
  const args = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8")).mcpServers["pi-studio-browser"].args;
  expect(args).toContain("msedge");
  expect(args).toContain("--extension");
});

it("migrates an old disabled isolated entry without reviving it or changing other servers", () => {
  const entries = managedWebTools(dir, "isolated");
  const original = { ...entries["pi-studio-web"], enabled: false };
  writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { ...entries, "pi-studio-web": original,
    "pi-studio-browser": { ...entries["pi-studio-browser"], enabled: false } } }));
  setupComputerControls(dir);
  const updated = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8")).mcpServers;
  expect(updated["pi-studio-browser"].enabled).toBe(false);
  expect(updated["pi-studio-browser"].args).not.toContain("--isolated");
  expect(updated["pi-studio-web"]).toEqual(original);
});

it("preserves conflicting or corrupt settings while the other capability can still be managed", () => {
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, "invalid json");
  expect(setupComputerControls(dir)).toMatchObject({ browserConflict: true, desktopEnabled: true });
  expect(readFileSync(mcp, "utf8")).toBe("invalid json");
  prepareDesktop(dir, false);
  expect(computerControlsStatus(dir).desktopEnabled).toBe(false);
  writeFileSync(join(dir, "pi-studio", "computer-use.json"), "invalid json");
  writeFileSync(mcp, "{}");
  expect(setupComputerControls(dir)).toMatchObject({ browserEnabled: true, desktopConflict: true });
});

it("refuses isolated tab contexts and file output even if a model supplies hidden arguments", async () => {
  const { checkBrowserArguments } = await import("../../extensions/browser-mcp.mjs");
  const origins = new Set(["http://127.0.0.1:4721"]);
  for (const [name, args] of [
    ["browser_tabs", { action: "new", isolatedContext: "other" }],
    ["browser_snapshot", { filename: "snapshot.txt" }],
    ["browser_navigate", { url: "http://127.0.0.1:4721/settings" }],
    ["browser_tabs", { action: "new", url: "file:///private" }]
  ]) expect(() => checkBrowserArguments({ name, arguments: args }, origins)).toThrow();
  expect(() => checkBrowserArguments({ name: "browser_navigate", arguments: { url: "https://example.org" } }, origins)).not.toThrow();
});

it("checks the live tab group before forwarding page contents", async () => {
  const { checkSelectedTabs } = await import("../../extensions/browser-mcp.mjs");
  const check = (text: string) => checkSelectedTabs({ content: [{ type: "text", text }] }, new Set(["http://127.0.0.1:4721"]));
  expect(() => check("- 0: (current) [Work](https://example.org/apps)")).not.toThrow();
  expect(() => check("- 0: (current) [](about:blank)")).not.toThrow();
  expect(() => check("- 0: (current) [Work](http://127.0.0.1:4721/settings)")).toThrow();
  expect(() => check("- 1: [Extensions](chrome://extensions/)")).toThrow();
  expect(() => check("Unexpected response")).toThrow();
});

it("forwards graphical session and profile discovery variables without forwarding unrelated secrets", () => {
  const session = { DISPLAY: ":42", WAYLAND_DISPLAY: "wayland-1", XAUTHORITY: "/tmp/X authority",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/session", XDG_CONFIG_HOME: "/home/test/config",
    CHROME_CONFIG_HOME: "/home/test/browser", "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramW6432: "C:\\Program Files" };
  expect(displaySessionEnv({ ...session, API_TOKEN: "test-value", PLAYWRIGHT_MCP_EXTENSION_TOKEN: "test-value",
    XDG_UNRELATED_SECRET: "test-value", XDG_CURRENT_DESKTOP: "" })).toEqual(session);
});

it("requires explicit positive results for both macOS permissions in native text and JSON output", () => {
  expect(macPermissionStatus("✅ Accessibility: granted.\n✅ Screen Recording: granted.")).toBe("granted");
  expect(macPermissionStatus("✅ Accessibility: granted.\nScreen Recording: not granted.")).toBe("required");
  expect(macPermissionStatus('{"accessibility":true,"screen_recording":false}')).toBe("required");
  expect(macPermissionStatus('{"accessibility":true,"screen_recording":true}')).toBe("granted");
  expect(macPermissionStatus("Accessibility: granted.")).toBe("connected");
});
