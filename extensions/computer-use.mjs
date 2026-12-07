import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { userInfo, tmpdir } from "node:os";
import lockfile from "proper-lockfile";
import { join } from "node:path";
import { connectDesktopDriver, desktopDriver, desktopEnabled, desktopRevision } from "./desktop-runtime.mjs";
import { startLocalToolMcp } from "./image-mcp.mjs";

const parameters = {
  list_windows: ["app", "on_screen_only"],
  check_permissions: ["prompt"],
  get_window_state: ["pid", "window_id", "include_screenshot", "max_elements", "max_depth"],
  get_desktop_state: [],
  click: ["pid", "window_id", "element_token", "capture_id", "x", "y", "button", "count", "delivery_mode"],
  drag: ["pid", "window_id", "from_x", "from_y", "to_x", "to_y", "delivery_mode"],
  type_text: ["pid", "window_id", "text", "element_token", "delivery_mode"],
  press_key: ["pid", "window_id", "key", "modifiers", "delivery_mode"],
  scroll: ["pid", "window_id", "direction", "amount", "delivery_mode"]
};
const observes = new Set(["check_permissions", "list_windows", "get_window_state", "get_desktop_state"]);
export function desktopTools(manifest) {
  return manifest.tools.filter(t => Object.hasOwn(parameters, t.name)).map(tool => {
    const props = Object.fromEntries(Object.entries(tool.inputSchema.properties ?? {})
      .filter(([k]) => parameters[tool.name].includes(k)));
    const required = new Set(tool.inputSchema.required ?? []);
    if (parameters[tool.name].includes("window_id")) {
      required.add("pid");
      required.add("window_id");
    }
    return { name: "desktop_" + tool.name, description: tool.description,
      inputSchema: { type: "object", additionalProperties: false, properties: props, required: [...required] } };
  });
}

export default function computerUse(pi) {
  const dir = process.env.PI_STUDIO_AGENT_DIR;
  if (!dir || !desktopEnabled(dir) || process.env.PI_STUDIO_FORCE_READ_ONLY === "1") return;
  let layout;
  let tools;
  try {
    layout = desktopDriver();
    tools = desktopTools(JSON.parse(readFileSync(layout.manifest, "utf8")));
  } catch { return; }
  let connection;
  let revision = desktopRevision(dir);
  let permission;
  let windowKey;
  let observed;
  let foregroundAllowed = false;
  let busy = false;
  let timer;
  let lifetime = new AbortController();
  const reset = () => {
    clearInterval(timer);
    timer = undefined;
    lifetime.abort();
    lifetime = new AbortController();
    permission = windowKey = observed = undefined;
    foregroundAllowed = false;
    const closing = connection;
    connection = undefined;
    return closing?.then(client => client.close(), () => {});
  };
  pi.on("session_shutdown", reset);
  const run = async (tool, args, ctx, signal) => {
    const name = tool.name.slice("desktop_".length);
    if (!ctx.hasUI || !desktopEnabled(dir) || !pi.getActiveTools().includes(tool.name)) throw new Error("Desktop control is disabled for this session.");
    if (Object.keys(args).some(key => !Object.hasOwn(tool.inputSchema.properties, key)) ||
        tool.inputSchema.required.some(key => args[key] === undefined)) throw new Error("Invalid desktop tool arguments.");
    const currentRevision = desktopRevision(dir);
    if (busy) throw new Error("Another desktop action is running.");
    if (currentRevision !== revision) {
      await reset();
      revision = currentRevision;
    }
    busy = true;
    let lock;
    try {
      signal = AbortSignal.any(signal ? [signal, lifetime.signal] : [lifetime.signal]);
      if (!timer) {
        timer = setInterval(() => { if (desktopRevision(dir) !== revision) void reset(); }, 350);
        timer.unref();
      }
      const confirm = async message => {
        if (!await ctx.ui.confirm("Computer Use", message, { signal, timeout: 120_000 })) throw new Error("Desktop access declined.");
        signal.throwIfAborted();
        if (!desktopEnabled(dir)) throw new Error("Desktop control is disabled.");
      };
      if (!permission) {
        await confirm("允许当前会话查看应用窗口列表并连接本机桌面驱动？");
        permission = true;
      }
      connection ??= connectDesktopDriver(process.env.PI_STUDIO_NODE_BIN, signal).catch(error => { connection = undefined; throw error; });
      const client = await connection;
      if (name === "get_desktop_state") await confirm("允许将当前整屏截图交给本会话的模型？截图可能保存在 Pi 会话历史中。");
      if (name === "check_permissions" && args.prompt) await confirm("打开系统授权提示，以便你亲自选择要授予的权限？");
      if (Object.hasOwn(tool.inputSchema.properties, "window_id")) {
        if (!Number.isSafeInteger(args.pid) || !Number.isSafeInteger(args.window_id)) throw new Error("A specific process and window are required.");
        const target = args.pid + "/" + args.window_id;
        if (windowKey !== target) {
          if (name !== "get_window_state") throw new Error("Inspect the target window first.");
          const listing = await client.callTool({ name: "list_windows", arguments: { pid: args.pid } }, undefined, { signal });
          if (listing.isError) return listing;
          const titles = listing.content.filter(c => c.type === "text").map(c => c.text).join("\n").slice(0, 850);
          await confirm(`允许当前会话查看并操作窗口 ${target}？目标进程的窗口如下。窗口内容及截图可能发送给模型并保存在会话中。\n${titles}`);
          foregroundAllowed = false;
          windowKey = target;
          observed = undefined;
        }
        if (!observes.has(name) && observed !== target) throw new Error("Read the current window state before sending input.");
      }
      const visual = ctx.model?.input?.includes("image") !== false;
      if (!visual && (name === "get_desktop_state" || args.include_screenshot)) throw new Error("Select an image-capable model to inspect screenshots.");
      if (name === "get_window_state" && !visual) args = { ...args, include_screenshot: false };
      if (!observes.has(name)) {
        if (args.delivery_mode === "foreground" && !foregroundAllowed) {
          await confirm("此操作需要切到前台并使用真实键鼠。允许当前会话在已选择的窗口中执行？");
          foregroundAllowed = true;
        }
        // A single keyboard and pointer serve all Pi Studio instances of the same OS user.
        const scope = createHash("sha256").update(userInfo().username).digest("hex").slice(0, 16);
        const path = join(tmpdir(), "pi-studio-input-" + scope);
        try { lock = await lockfile.lock(path, { realpath: false, retries: 0, stale: 35000 }); }
        catch { throw new Error("Desktop input is busy. Inspect the window and retry."); }
        observed = undefined;
      }
      signal.throwIfAborted();
      if (desktopRevision(dir) !== revision || !pi.getActiveTools().includes(tool.name)) throw new Error("Desktop control is disabled.");
      const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 30_000 });
      if (name === "get_window_state" && !result.isError) observed = windowKey;
      return { content: result.content.filter(c => c.type === "text" || c.type === "image"), isError: result.isError };
    } finally {
      if (lock) await lock();
      busy = false;
    }
  };
  for (const tool of tools) {
    pi.registerTool({ name: tool.name, label: tool.name, description: tool.description, parameters: tool.inputSchema,
      execute: async (_id, args, signal, _update, ctx) => {
        const result = await run(tool, args, ctx, signal);
        if (result.isError) throw new Error(result.content.find(c => c.type === "text")?.text ?? "Desktop operation failed.");
        return { content: result.content, details: {} };
      } });
  }
  pi.events.on("pi-studio:qoder-desktop-server", ({ ctx, signal, resolve }) => {
    const active = tools.filter(t => pi.getActiveTools().includes(t.name));
    if (!active.length || !desktopEnabled(dir)) return;
    resolve(startLocalToolMcp("pi_studio_desktop", active,
      (name, args, callSignal) => run(active.find(t => t.name === name), args, ctx, callSignal), signal));
  });
}
