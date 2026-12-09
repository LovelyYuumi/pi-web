import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { displaySessionEnv } from "./qoder/session-env.mjs";
import { browserTools, enabledWebTools } from "./qoder/web-tools.mjs";

const require = createRequire(import.meta.url);
export function protectedOrigins() {
  const ports = new Set();
  const candidates = process.env.PI_WEB_STATE_DIR
    ? [process.env.PI_WEB_STATE_DIR]
    : [join(homedir(), ".pi", "studio"), join(homedir(), ".pi-web")];
  for (const state of candidates) {
    try {
      const { port } = JSON.parse(readFileSync(join(state, "daemon.json"), "utf8"));
      if (Number.isInteger(port)) ports.add(port);
    } catch { /* An independent CLI connection can exist without a daemon. */ }
  }
  return new Set([...ports].flatMap(port => ["127.0.0.1", "localhost", "[::1]"].map(host => `http://${host}:${port}`)));
}

function publicTool(tool) {
  const properties = { ...tool.inputSchema.properties };
  delete properties.filename;
  delete properties.isolatedContext;
  return { ...tool, inputSchema: { ...tool.inputSchema, properties } };
}
export function checkBrowserArguments(params, origins) {
  const args = params.arguments ?? {};
  if (Object.hasOwn(args, "filename") || Object.hasOwn(args, "isolatedContext")) {
    throw new Error("Use the connected profile and return captures to the conversation.");
  }
  if (params.name === "browser_navigate" || (params.name === "browser_tabs" && args.url !== undefined)) {
    const url = new URL(args.url);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || origins.has(url.origin)) {
      throw new Error("Choose a website outside the Pi Studio settings and browser administration pages.");
    }
  }
}

// The browser can change the shared tab group after connection.
export function checkSelectedTabs(result, origins) {
  if (result.isError) throw new Error("Could not confirm the shared tabs.");
  const listing = result.content.filter(block => block.type === "text").map(block => block.text).join("\n");
  const rows = listing.split("\n").filter(line => /^- \d+:/.test(line));
  if (!rows.length && listing.includes("No open tabs.")) return;
  if (!rows.length) throw new Error("Could not identify the shared tabs. Reconnect the browser extension.");
  for (const row of rows) {
    const link = row.match(/\]\(([^\s]*)\)(?: \[[^\n]*\])*$/);
    if (!link) throw new Error("Could not identify a shared tab.");
    const url = new URL(link[1]);
    if (["about:blank", "chrome://newtab/", "edge://newtab/"].includes(url.href)) continue;
    if (!["http:", "https:"].includes(url.protocol) || origins.has(url.origin)) {
      throw new Error("Remove Pi Studio and browser administration tabs from the shared group.");
    }
  }
}

export async function serveBrowser(profile, channel = "chrome") {
  if (channel !== "chrome" && channel !== "msedge") throw new Error("Unsupported browser.");
  const allowed = new Set(Object.keys(browserTools));
  const origins = protectedOrigins();
  const enabled = () => process.env.PI_STUDIO_DISABLE_COMPUTER_CONTROL !== "1" &&
    process.env.PI_STUDIO_FORCE_READ_ONLY !== "1" && process.env.PI_STUDIO_IS_SUBAGENT !== "1" && enabledWebTools(profile).some(([name, def]) =>
    name === "pi-studio-browser" && def.args.includes("--extension") && def.args.includes(channel));
  const client = new Client({ name: "pi-studio-chrome", version: "1" });
  const server = new Server({ name: "pi-studio-browser", version: "1" }, { capabilities: { tools: {} } });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(HOME|USER|PATH|TMPDIR|TMP|TEMP|LOCALAPPDATA|APPDATA|SYSTEMROOT|USERPROFILE|PROGRAMFILES|LANG|LC_.*)$/i.test(key)));
  const cli = join(dirname(require.resolve("@playwright/mcp/package.json")), "cli.js");
  const upstream = new StdioClientTransport({ command: process.execPath, env: { ...env, ...displaySessionEnv() },
    args: [cli, "--browser", channel, "--extension", "--session-name", "Pi Studio", "--no-webmcp", ...(origins.size ? ["--blocked-origins", [...origins].join(";")] : [])], stderr: "ignore" });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: enabled() ? (await client.listTools()).tools.filter(tool => allowed.has(tool.name)).map(publicTool) : []
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    if (!enabled() || !allowed.has(params.name)) throw new Error("Browser control is disabled or this tool is unavailable.");
    checkBrowserArguments(params, origins);
    const inspect = async () => {
      const result = await client.callTool({ name: "browser_tabs", arguments: { action: "list" } }, undefined, { signal });
      checkSelectedTabs(result, origins);
      return result;
    };
    const selection = await inspect();
    if (params.name === "browser_tabs" && params.arguments?.action === "list") return selection;
    const result = await client.callTool(params, undefined, { signal });
    if (!result.isError && params.name !== "browser_close" && params.arguments?.action !== "close") await inspect();
    return result;
  });
  let timer;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    await Promise.allSettled([client.close(), server.close()]);
  }
  process.stdin.once("end", close);
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  try {
    await client.connect(upstream);
    await server.connect(new StdioServerTransport());
    timer = setInterval(() => { if (!enabled()) void close(); }, 500);
    timer.unref();
  } catch (error) {
    await close();
    throw error;
  }
}
