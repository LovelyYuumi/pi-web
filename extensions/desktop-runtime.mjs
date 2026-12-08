import { constants, accessSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
export function desktopPreferencesPath(agentDir) {
  return join(agentDir, "pi-studio", "computer-use.json");
}
export function desktopAccess(agentDir) {
  try {
    const settings = JSON.parse(readFileSync(desktopPreferencesPath(agentDir), "utf8"));
    if (settings.enabled !== true) return undefined;
    return {
      revision: typeof settings.revision === "string" ? settings.revision : "legacy",
      approval: settings.approval === "standard" ? "standard" : "ask"
    };
  } catch { return undefined; }
}
export function desktopRevision(agentDir) {
  return desktopAccess(agentDir)?.revision;
}
export function desktopEnabled(agentDir) {
  return Boolean(desktopRevision(agentDir));
}
export function desktopDriver() {
  const target = process.platform === "darwin" ? "darwin-universal" : `${process.platform}-${process.arch}`;
  const root = dirname(require.resolve(`@amaster.ai/pi-computer-use-cua-driver-${target}/package.json`));
  const binary = join(root, "bin", process.platform === "darwin" ? "CuaDriver.app/Contents/MacOS/cua-driver"
    : process.platform === "win32" ? "cua-driver.exe" : "cua-driver");
  accessSync(binary, process.platform === "win32" ? constants.F_OK : constants.X_OK);
  const revealTarget = process.platform === "darwin" ? join(root, "bin", "CuaDriver.app") : binary;
  return { binary, revealTarget, manifest: join(root, "bin", "tools.json") };
}

export async function connectDesktopDriver(nodeBin, signal) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const client = new Client({ name: "Pi Studio", version: "1" });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(HOME|USER|USERNAME|PATH|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|SYSTEMROOT|USERPROFILE|PROGRAMFILES.*|DISPLAY|XAUTHORITY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|AT_SPI_BUS_ADDRESS|XDG_.*|LANG|LC_.*)$/i.test(key)));
  env.CUA_DRIVER_RS_TELEMETRY_ENABLED = "0";
  env.DO_NOT_TRACK = "1";
  if (process.platform === "linux" && env.WAYLAND_DISPLAY) env.CUA_DRIVER_RS_ENABLE_WAYLAND = "1";
  const { binary } = desktopDriver();
  const mac = process.platform === "darwin";
  const transport = new StdioClientTransport({
    command: mac ? nodeBin : binary,
    args: mac ? [fileURLToPath(new URL("./mac-desktop-proxy.mjs", import.meta.url))] : ["mcp"],
    env, stderr: "ignore"
  });
  try {
    await client.connect(transport, { signal, timeout: 20_000 });
    return client;
  } catch (error) { await client.close(); throw error; }
}
