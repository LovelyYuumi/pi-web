// CI-only. Use a fresh browser profile and the pinned official extension.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { setupComputerControls } from "../../dist/pi/computer-controls.js";

const extension = process.argv[2];
assert(extension, "Supply the extracted Browser Bridge directory");
const temp = mkdtempSync(join(tmpdir(), "piw-chrome-test-"));
let cookieShared = false;
const site = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url === "/account") res.setHeader("Set-Cookie", "piw_fixture=1; HttpOnly; SameSite=Lax; Path=/");
  if (req.url === "/form") cookieShared = (req.headers.cookie ?? "").split("; ").includes("piw_fixture=1");
  res.end('<title>Fixture account</title><h1>Account</h1><label>Message <input></label><button onclick="document.querySelector(\'h1\').textContent=document.querySelector(\'input\').value">Save</button>');
});
site.listen(0, "127.0.0.1");
await once(site, "listening");
const origin = `http://127.0.0.1:${site.address().port}`;
let context, client;
try {
  context = await chromium.launchPersistentContext(join(temp, "chrome"), {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const account = await context.newPage();
  await account.goto(origin + "/account");
  const agentDir = join(temp, "pi");
  assert.equal(setupComputerControls(agentDir).browserChannel, "opencli");
  const def = JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf8")).mcpServers["pi-studio-browser"];
  client = new Client({ name: "piw-browser-test", version: "1" });
  await client.connect(new StdioClientTransport({ command: def.command, args: def.args }));
  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert(!result.isError, result.content[0]?.text);
    return result.content[0];
  }
  await call("browser_navigate", { url: origin + "/form" });
  assert(cookieShared, "Task tab should share the existing profile's test sign-in");
  const snapshot = (await call("browser_snapshot")).text;
  function ref(pattern) {
    const row = snapshot.split("\n").find(line => pattern.test(line) && /\[\d+\]/.test(line));
    assert(row, snapshot);
    return row.match(/\[(\d+)\]/)[1];
  }
  await call("browser_type", { ref: ref(/input|textbox/i), text: "Saved fixture" });
  await call("browser_click", { ref: ref(/button/i) });
  assert((await call("browser_snapshot")).text.includes("Saved fixture"));
  const shot = await call("browser_take_screenshot");
  assert.equal(shot.mimeType, "image/png");
  assert.equal(Buffer.from(shot.data, "base64").subarray(1, 4).toString(), "PNG");
  await call("browser_close");
  assert.equal(account.url(), origin + "/account");
  assert.equal(await account.title(), "Fixture account");
  console.log("Verified OpenCLI task tab, shared sign-in, snapshot, fill, click, screenshot, and original tab preservation.");
} finally {
  await client?.close();
  await context?.close();
  site.closeAllConnections();
  site.close();
  rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
