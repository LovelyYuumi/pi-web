import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { enabledWebTools, webToolsBundle } from "./web-tools.mjs";

const [agentDir, name] = process.argv.slice(2);
const selected = enabledWebTools(agentDir).find(([serverName]) => serverName === name)?.[1];
if (!selected) process.exit(1);

// Reuse the MCP SDK that the pinned pi-web-access package already installs.
const resolveSdk = createRequire(join(webToolsBundle(agentDir), "node_modules", "pi-web-access", "package.json"));
const loadSdk = (path) => import(pathToFileURL(resolveSdk.resolve(`@modelcontextprotocol/sdk/${path}.js`)).href);
const [
  { Client }, { StdioClientTransport }, { Server }, { StdioServerTransport },
  { CallToolRequestSchema, ListToolsRequestSchema, McpError, ErrorCode }
] = await Promise.all([
  loadSdk("client/index"), loadSdk("client/stdio"), loadSdk("server/index"), loadSdk("server/stdio"), loadSdk("types")
]);

const allowed = new Set(Object.keys(selected.toolExposure));
const client = new Client({ name: "pi-studio-web-tools", version: "1" });
const server = new Server({ name, version: "1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: (await client.listTools()).tools.filter((tool) => allowed.has(tool.name))
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args } }, { signal }) => {
  if (!allowed.has(name)) throw new McpError(ErrorCode.InvalidParams, "Tool is unavailable in this session.");
  return client.callTool({ name, arguments: args }, undefined, { signal });
});

async function close() {
  if (closing) return;
  closing = true;
  await Promise.allSettled([server.close(), client.close()]);
}
let closing = false;
process.stdin.once("end", () => void close());
process.once("SIGTERM", () => void close());
process.once("SIGINT", () => void close());
client.onclose = () => void close();

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:https?_proxy|all_proxy|no_proxy|node_extra_ca_certs|ssl_cert_(?:file|dir))$/i.test(key)
));
try {
  await client.connect(new StdioClientTransport({
    command: selected.command, args: selected.args, env: { ...env, ...selected.env }, stderr: "ignore"
  }), { timeout: 15_000 });
  await server.connect(new StdioServerTransport());
} catch {
  process.exitCode = 1;
  await close();
}
