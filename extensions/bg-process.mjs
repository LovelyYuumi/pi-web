/**
 * Pi Studio built-in `bg_process` managed background process tool.
 * Communicates with the Daemon `BgProcessManager` over Pi RPC `ctx.ui.input` (`__PI_STUDIO_BG_PROCESS_V1__`).
 * All `start` commands are guarded by `permission-guard.mjs` (Shell AST / Auto Mode / ask-risky / read-only)
 * and `hooks-bridge.mjs` before execution; processes are automatically cleaned up on session exit.
 */

export const BG_PROCESS_TOOL_NAME = "bg_process";
export const BG_PROCESS_BRIDGE_TITLE = "__PI_STUDIO_BG_PROCESS_V1__";

const BG_PROCESS_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["start", "logs", "stop", "list"],
      description:
        "Background process action: `start` (launch dev server/watcher & wait for ready signal), `logs` (read ring-buffered tail logs), `stop` (terminate process tree), `list` (list session processes)."
    },
    command: {
      type: "string",
      description: "Shell command to launch (required for action='start')."
    },
    cwd: {
      type: "string",
      description: "Optional workspace-relative working directory (confined to authorized roots)."
    },
    label: {
      type: "string",
      description: "Optional human-readable label (e.g. 'vite dev', 'api server')."
    },
    readyPort: {
      type: "integer",
      minimum: 1,
      maximum: 65535,
      description: "Optional loopback TCP port to wait for before returning."
    },
    readyUrl: {
      type: "string",
      description: "Optional loopback URL (e.g. http://127.0.0.1:3000/health) to poll for HTTP <500 readiness."
    },
    readyPattern: {
      type: "string",
      description: "Optional stdout/stderr regex or substring pattern indicating readiness."
    },
    timeoutSec: {
      type: "integer",
      minimum: 1,
      maximum: 60,
      description: "Readiness wait timeout in seconds (default 15, max 60)."
    },
    processId: {
      type: "string",
      description: "Target background processId (required for action='logs' or 'stop')."
    },
    tailLines: {
      type: "integer",
      minimum: 1,
      maximum: 400,
      description: "Number of tail log lines to return for action='logs' (default 80)."
    },
    filter: {
      type: "string",
      description: "Optional case-insensitive substring filter for action='logs'."
    }
  },
  required: ["action"]
};

const BG_PROCESS_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    action: { type: "string" },
    ready: { type: "boolean" },
    process: { type: "object" },
    processes: { type: "array" },
    logs: { type: "object" },
    error: { type: "string" }
  },
  required: ["ok", "action"]
};

async function callBgBridge(ctx, request, { signal, timeout = 65_000 } = {}) {
  if (process.env.PI_STUDIO_BG_PROCESS !== "1" || typeof ctx?.ui?.input !== "function") {
    return null;
  }
  try {
    const raw = await ctx.ui.input(BG_PROCESS_BRIDGE_TITLE, JSON.stringify(request), { signal, timeout });
    if (typeof raw !== "string" || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export default function bgProcessExtension(pi) {
  pi.registerTool({
    name: BG_PROCESS_TOOL_NAME,
    label: "Background Process",
    description:
      "Start, inspect tail logs of, list, and stop managed background processes (dev servers, API backends, watchers) scoped to this session. Processes are automatically terminated when the session closes.",
    promptSnippet: "Manage session background dev servers and read ring-buffered logs (start/logs/stop/list)",
    parameters: BG_PROCESS_PARAMETERS,
    outputSchema: BG_PROCESS_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const action = params?.action;
      if (!["start", "logs", "stop", "list"].includes(action)) {
        return {
          isError: true,
          structuredContent: { ok: false, action: String(action || ""), error: "Invalid bg_process action." },
          content: [{ type: "text", text: "Invalid bg_process action. Use start, logs, stop, or list." }]
        };
      }
      if (action === "start" && (!params?.command || typeof params.command !== "string")) {
        return {
          isError: true,
          structuredContent: { ok: false, action, error: "`start` requires a non-empty `command`." },
          content: [{ type: "text", text: "`bg_process(action='start')` requires a non-empty `command`." }]
        };
      }
      if ((action === "logs" || action === "stop") && (!params?.processId || typeof params.processId !== "string")) {
        return {
          isError: true,
          structuredContent: { ok: false, action, error: `\`${action}\` requires \`processId\`.` },
          content: [{ type: "text", text: `\`bg_process(action='${action}')\` requires \`processId\`.` }]
        };
      }

      const timeoutMs =
        action === "start"
          ? Math.min(70_000, (Math.max(1, Number(params?.timeoutSec) || 15) + 8) * 1000)
          : 12_000;
      const res = await callBgBridge(ctx, params, { signal, timeout: timeoutMs });
      if (!res) {
        const msg = "Managed background process bridge is unavailable in this session.";
        return {
          isError: true,
          structuredContent: { ok: false, action, error: msg },
          content: [{ type: "text", text: msg }]
        };
      }

      const structured = {
        ok: Boolean(res.ok),
        action: res.action || action,
        ...(res.ready !== undefined ? { ready: Boolean(res.ready) } : {}),
        ...(res.process ? { process: res.process } : {}),
        ...(res.processes ? { processes: res.processes } : {}),
        ...(res.logs ? { logs: res.logs } : {}),
        ...(res.error ? { error: res.error } : {})
      };

      return {
        ...(res.ok ? {} : { isError: true }),
        structuredContent: structured,
        content: [{ type: "text", text: typeof res.text === "string" ? res.text : JSON.stringify(structured) }]
      };
    }
  });
}
