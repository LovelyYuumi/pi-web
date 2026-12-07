import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { checkBrowserArguments, protectedOrigins } from "./browser-mcp.mjs";
import { displaySessionEnv } from "./qoder/session-env.mjs";
import { enabledWebTools } from "./qoder/web-tools.mjs";

const execute = promisify(execFile);
const require = createRequire(import.meta.url);
const textResult = text => ({ content: [{ type: "text", text }] });
const reference = { type: "string", pattern: "^[0-9]+$", description: "Element number from the latest browser_snapshot." };
const string = { type: "string" };

const commands = [
  ["browser_navigate", "Open an HTTP or HTTPS URL in this task's tab.", { url: string }],
  ["browser_snapshot", "Read page content and numbered interactive elements.", {}],
  ["browser_click", "Click a numbered element.", { ref: reference }],
  ["browser_type", "Fill an input with text.", { ref: reference, text: string }],
  ["browser_press_key", "Press a key such as Enter or Tab.", { key: string }],
  ["browser_select_option", "Select an option by value.", { ref: reference, value: string }],
  ["browser_hover", "Hover over an element.", { ref: reference }],
  ["browser_navigate_back", "Return to the previous page in this task.", {}],
  ["browser_take_screenshot", "Capture the current visible page.", {}],
  ["browser_tabs", "Show this task's tab.", { action: { type: "string", enum: ["list"] } }],
  ["browser_close", "Close this task's tab.", {}]
];

export const openCliTools = commands.map(([name, description, properties]) => ({
  name, description, inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
}));

function validate(name, args) {
  const schema = openCliTools.find(tool => tool.name === name)?.inputSchema;
  if (!schema || !args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)) ||
      schema.required.some(key => typeof args[key] !== "string" || args[key].length > 65_536)) {
    throw new Error("Invalid browser command or arguments.");
  }
  if (schema.properties.ref && !/^\d{1,8}$/.test(args.ref)) throw new Error("Use a numeric element reference from the latest snapshot.");
  if (name === "browser_tabs" && args.action !== "list") throw new Error("Only the current task tab is available.");
}

export async function serveBrowser(profile, mode) {
  if (mode !== "opencli") throw new Error("OpenCLI is not selected.");
  const session = "piw-" + randomUUID();
  const cli = require.resolve("@jackwener/opencli");
  const environment = { ...displaySessionEnv(), OPENCLI_CLOSE_OWNED_TAB: "1" };
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(HOME|USER|PATH|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|SYSTEMROOT|USERPROFILE|PROGRAMFILES|LANG|LC_.*)$/i.test(key)) environment[key] = value;
  }
  const enabled = () => process.env.PI_STUDIO_DISABLE_COMPUTER_CONTROL !== "1" &&
    process.env.PI_STUDIO_FORCE_READ_ONLY !== "1" && process.env.PI_STUDIO_IS_SUBAGENT !== "1" &&
    enabledWebTools(profile).some(([name, def]) => name === "pi-studio-browser" && def.args.includes("opencli"));
  const server = new Server({ name: "pi-studio-opencli", version: "1" }, { capabilities: { tools: {} } });
  let target, leased = false, stopping = false;
  const stop = new AbortController();
  let pending = Promise.resolve();
  const origins = protectedOrigins();

  async function invoke(args, signal, timeout = 35000) {
    try {
      const { stdout } = await execute(process.execPath, [cli, ...args], {
        cwd: tmpdir(), env: environment, windowsHide: true, signal, timeout, maxBuffer: 16 * 1024 * 1024
      });
      const result = JSON.parse(stdout.trim());
      if (result.ok) return result.data;
    } catch {
      if (signal?.aborted) throw new Error("Browser command cancelled.");
    }
    throw new Error("OpenCLI could not complete the command. Check Browser Bridge in your signed-in browser profile.");
  }
  const run = (args, signal, timeout) => invoke(["browser", "--session", session, "--window", "foreground", ...args], signal, timeout);
  async function checkDaemon(signal) {
    const status = await invoke(["daemon", "status"], signal);
    if (status.running && status.stale) throw new Error("Update your existing OpenCLI daemon before connecting Pi Studio.");
  }
  function checkUrl(url) {
    if (url !== "about:blank") checkBrowserArguments({ name: "browser_navigate", arguments: { url } }, origins);
  }
  async function release() {
    if (!leased) return;
    await run(["close"], undefined, 8000);
    leased = false;
    target = undefined;
  }
  async function call({ name, arguments: args = {} }, signal) {
    if (!enabled() || stopping) throw new Error("Browser control is disabled.");
    validate(name, args);
    if (name === "browser_close") { await release(); return textResult("Closed."); }
    if (name === "browser_navigate") checkBrowserArguments({ name, arguments: args }, origins);
    if (!target) {
      await checkDaemon(signal);
      if (name === "browser_tabs") {
        const report = await invoke(["doctor"], signal);
        if (!report.connectivity?.ok || !report.extensionConnected) throw new Error("Enable OpenCLI Browser Bridge in your signed-in profile.");
        return textResult("No open tabs.");
      }
      if (name !== "browser_navigate") throw new Error("Open a website with browser_navigate first.");
    }
    if (name === "browser_navigate") {
      leased = true;
      const opened = await run(["open", ...(target ? ["--tab", target] : []), "--", args.url], signal);
      if (!opened?.page || typeof opened.page !== "string") throw new Error("OpenCLI could not identify the task tab.");
      target = opened.page;
      checkUrl(opened.url);
      return textResult(opened.url);
    }
    const at = ["--tab", target];
    const url = await run(["get", "url", ...at], signal);
    checkUrl(url);
    if (name === "browser_tabs") return textResult(`- 0: (current) [Task tab](${url})`);
    let result;
    switch (name) {
      case "browser_snapshot":
        result = await run(["state", ...at], signal);
        checkUrl(result.url);
        return textResult(typeof result.snapshot === "string" ? result.snapshot : JSON.stringify(result.snapshot));
      case "browser_click": await run(["click", ...at, "--", args.ref], signal); break;
      case "browser_type": await run(["fill", ...at, "--", args.ref, args.text], signal); break;
      case "browser_press_key": await run(["keys", ...at, "--", args.key], signal); break;
      case "browser_select_option": await run(["select", ...at, "--", args.ref, args.value], signal); break;
      case "browser_hover": await run(["hover", ...at, "--", args.ref], signal); break;
      case "browser_navigate_back": await run(["back", ...at], signal); break;
      case "browser_take_screenshot": result = await run(["screenshot", ...at], signal); break;
    }
    checkUrl(await run(["get", "url", ...at], signal));
    if (name === "browser_take_screenshot") return { content: [{ type: "image", mimeType: "image/png", data: result }] };
    return textResult("Done.");
  }
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: enabled() ? openCliTools : [] }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }, { signal }) => {
    const operation = pending.then(() => call(params, AbortSignal.any([signal, stop.signal])));
    pending = operation.catch(() => {});
    return operation;
  });
  let timer;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    stop.abort();
    await pending;
    try { await release(); } catch { /* The bridge also expires abandoned task leases. */ }
    await server.close();
  }
  process.stdin.once("end", shutdown);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  await server.connect(new StdioServerTransport());
  timer = setInterval(() => { if (!enabled()) void shutdown(); }, 500);
  timer.unref();
}
