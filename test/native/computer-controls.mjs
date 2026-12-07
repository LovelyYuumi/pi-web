// Run after npm run build. --window-input exercises only a window created by this script.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { connectDesktopDriver, desktopDriver } from "../../extensions/desktop-runtime.mjs";
import { displaySessionEnv } from "../../extensions/qoder/session-env.mjs";
import { revealInFileManager } from "../../dist/platform/fs-ui.js";
import { prepareBrowser, setupComputerControls } from "../../dist/pi/computer-controls.js";

const profile = mkdtempSync(join(tmpdir(), "piw native 验证 "));
const signal = AbortSignal.timeout(90_000);

async function checkBrowser(channel) {
  prepareBrowser(profile, true, channel);
  const config = JSON.parse(readFileSync(join(profile, "mcp.json"), "utf8")).mcpServers["pi-studio-browser"];
  assert(config.args.includes(channel));
  if (channel !== "opencli") assert(config.args.includes("--extension"));
  const transport = new StdioClientTransport({ command: config.command, args: config.args, env: displaySessionEnv() });
  const client = new Client({ name: "piw-native-test", version: "1" });
  try {
    await client.connect(transport, { signal });
    const { tools } = await client.listTools({}, { signal });
    for (const name of ["browser_click", "browser_navigate", "browser_take_screenshot"]) {
      assert(tools.some(tool => tool.name === name), name);
    }
  } finally { await client.close(); }
}

async function waitForFile(file, child, ready) {
  for (let attempt = 0; attempt < 150; attempt++) {
    assert(child.exitCode === null && child.signalCode === null, "Fixture exited early");
    try {
      const value = readFileSync(file, "utf8");
      if (ready(value)) return value;
    } catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    await delay(100);
  }
  throw new Error("Fixture timed out waiting for " + basename(file));
}

async function checkWindow(client) {
  const fixture = name => fileURLToPath(new URL(name, import.meta.url));
  let command, args;
  if (process.platform === "darwin") {
    command = join(profile, "window-fixture");
    execFileSync("/usr/bin/swiftc", [fixture("./window.swift"), "-o", command]);
    args = [profile];
  } else if (process.platform === "win32") {
    command = "powershell.exe";
    args = ["-NoProfile", "-STA", "-File", fixture("./window.ps1"), profile];
  } else {
    command = "/usr/bin/python3";
    args = [fixture("./window.py"), profile];
  }
  const child = spawn(command, args, { stdio: "inherit" });
  const closed = new Promise((resolve, reject) => { child.once("close", resolve); child.once("error", reject); });
  try {
    const ready = await Promise.race([waitForFile(join(profile, "window.json"), child, s => JSON.parse(s).pid),
      closed.then(() => { throw new Error("Window fixture closed before startup"); })]);
    const target = JSON.parse(ready);
    assert.equal(target.pid, child.pid);
    assert(Number.isSafeInteger(target.window_id) && target.window_id > 0);
    async function call(name, args) {
      const result = await client.callTool({ name, arguments: { ...target, ...args } }, undefined, { signal });
      assert(!result.isError, name + ": " + result.content.find(block => block.type === "text")?.text);
      return result;
    }
    const state = await call("get_window_state", { include_screenshot: true });
    assert(state.content.some(block => block.type === "image" && block.data.length > 100), "Missing window screenshot");
    console.log("Verified window screenshot");
    await call("click", { x: 100, y: 85 });
    await call("type_text", { text: "piw-native-check" });
    await waitForFile(join(profile, "text"), child, s => s === "piw-native-check");
  } finally { child.kill(); await closed; }
}

try {
  const status = setupComputerControls(profile);
  assert(status.driverInstalled && status.desktopEnabled && status.browserEnabled);
  const { binary, revealTarget, manifest } = desktopDriver();
  assert(statSync(binary).isFile());
  assert.equal(basename(revealTarget), process.platform === "darwin" ? "CuaDriver.app"
    : process.platform === "win32" ? "cua-driver.exe" : "cua-driver");
  assert.equal(statSync(revealTarget).isDirectory(), process.platform === "darwin");
  const failures = [];
  async function verify(label, check) {
    try {
      await check();
      console.log("Passed:", label);
    } catch (error) {
      failures.push(error);
      console.error("Failed:", label, error.message);
    }
  }
  await verify("OpenCLI MCP handshake and tools", () => checkBrowser("opencli"));
  await verify("Chrome extension-mode MCP handshake and tools", () => checkBrowser("chrome"));
  await verify("Edge extension-mode MCP handshake and tools", () => checkBrowser("msedge"));
  await verify("native desktop driver", async () => {
    const packaged = JSON.parse(readFileSync(manifest, "utf8")).tools;
    const client = await connectDesktopDriver(process.execPath, signal);
    try {
      const { tools } = await client.listTools({}, { signal });
      for (const name of ["get_window_state", "click", "type_text", "check_permissions"]) {
        assert(packaged.some(tool => tool.name === name) && tools.some(tool => tool.name === name), name);
      }
      if (process.argv.includes("--window-input")) {
        await checkWindow(client);
        console.log("Verified native window screenshot, click and text input");
      }
    } finally { await client.close(); }
  });
  if (process.argv.includes("--reveal")) await verify("native file manager selection", async () => {
    assert.equal(await revealInFileManager(revealTarget, process.platform, "select"), "selection-requested");
    if (process.platform === "win32") {
      const script = fileURLToPath(new URL("./explorer-selection.ps1", import.meta.url));
      execFileSync("powershell.exe", ["-NoProfile", "-STA", "-File", script, revealTarget], { stdio: "inherit" });
    }
  });
  if (failures.length) throw new AggregateError(failures, "Native compatibility checks failed");
} finally { rmSync(profile, { recursive: true, force: true }); }
