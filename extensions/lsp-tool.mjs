/**
 * Pi Studio built-in `lsp` semantic code-intelligence tool + Post-Edit incremental error feedback.
 * Communicates with the Daemon-level `LspManager` over Pi's native RPC `ctx.ui.input` bridge
 * (`__PI_STUDIO_LSP_V1__`) — zero extra sockets, zero tokens in env, shared per workspaceRoot.
 */

export const LSP_TOOL_NAME = "lsp";
export const LSP_BRIDGE_TITLE = "__PI_STUDIO_LSP_V1__";

const LSP_TOOL_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["definition", "references", "symbols", "hover", "diagnostics"],
      description:
        "Semantic action: `definition` (jump to definition), `references` (find all usages), `symbols` (file outline or workspace symbol search), `hover` (type signature & docs), `diagnostics` (current file diagnostics)."
    },
    path: {
      type: "string",
      description:
        "Workspace-relative or absolute path inside authorized roots. Required for definition/references/hover/diagnostics; optional for symbols (omit to search workspace symbols by query)."
    },
    line: {
      type: "integer",
      minimum: 1,
      description: "1-indexed line number (required for definition, references, hover)."
    },
    column: {
      type: "integer",
      minimum: 1,
      description: "1-indexed column offset (defaults to 1)."
    },
    query: {
      type: "string",
      description: "Optional symbol filter or workspace symbol search query (for action='symbols')."
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Optional max number of references or symbols to return (default 50)."
    }
  },
  required: ["action"]
};

const LSP_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    available: { type: "boolean" },
    languageId: { type: "string" },
    serverLabel: { type: "string" },
    locations: { type: "array" },
    symbols: { type: "array" },
    hover: {},
    diagnostics: { type: "array" },
    error: { type: "string" }
  },
  required: ["ok", "available"]
};

async function callLspBridge(ctx, request, { signal, timeout = 12_000 } = {}) {
  if (process.env.PI_STUDIO_LSP !== "1" || typeof ctx?.ui?.input !== "function") {
    return null;
  }
  try {
    const raw = await ctx.ui.input(LSP_BRIDGE_TITLE, JSON.stringify(request), { signal, timeout });
    if (typeof raw !== "string" || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function extractRawFilePath(input) {
  if (!input || typeof input !== "object") return "";
  for (const key of ["path", "file_path", "filePath", "target", "filename"]) {
    if (typeof input[key] === "string" && input[key].trim()) {
      return input[key].trim();
    }
  }
  return "";
}

export function formatPostEditDiagnosticsNote(filePath, newErrors) {
  if (!Array.isArray(newErrors) || newErrors.length === 0) return "";
  const lines = [
    `[LSP Diagnostics · ${newErrors.length} newly introduced error(s) in ${filePath}]`,
    ...newErrors.map((err) => {
      const loc = `${err.path || filePath}:${err.line ?? 1}:${err.column ?? 1}`;
      const code = err.code ? ` [${err.code}]` : "";
      return `- ${loc}${code} ${err.message || "Error"}`;
    })
  ];
  return lines.join("\n");
}

export default function lspToolExtension(pi) {
  const preEditBaselines = new Map();

  pi.registerTool({
    name: LSP_TOOL_NAME,
    label: "LSP Code Intelligence",
    description:
      "Query workspace Language Server Protocol (LSP) semantics: definition, references, symbols, hover type signatures, and diagnostics. Read-only and safe in /plan or read-only mode. Silently degrades if no language server is installed for the target language.",
    promptSnippet: "Semantic code navigation (definition, references, symbols, hover, diagnostics) via LSP",
    parameters: LSP_TOOL_PARAMETERS,
    outputSchema: LSP_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const res = await callLspBridge(
        ctx,
        {
          op: "tool",
          action: params?.action,
          ...(typeof params?.path === "string" ? { path: params.path } : {}),
          ...(typeof params?.line === "number" ? { line: params.line } : {}),
          ...(typeof params?.column === "number" ? { column: params.column } : {}),
          ...(typeof params?.query === "string" ? { query: params.query } : {}),
          ...(typeof params?.limit === "number" ? { limit: params.limit } : {})
        },
        { signal, timeout: 14_000 }
      );

      if (!res) {
        const unavailable = {
          ok: true,
          available: false,
          error: "LSP bridge is unavailable in this session; fall back to read/grep/find."
        };
        return {
          structuredContent: unavailable,
          content: [{ type: "text", text: unavailable.error }]
        };
      }

      if (!res.ok) {
        const errText = res.error || "LSP query failed.";
        return {
          isError: true,
          structuredContent: { ok: false, available: Boolean(res.available), error: errText },
          content: [{ type: "text", text: errText }]
        };
      }

      const structured = {
        ok: true,
        available: Boolean(res.available),
        ...(res.languageId ? { languageId: res.languageId } : {}),
        ...(res.serverLabel ? { serverLabel: res.serverLabel } : {}),
        ...(res.locations !== undefined ? { locations: res.locations } : {}),
        ...(res.symbols !== undefined ? { symbols: res.symbols } : {}),
        ...(res.hover !== undefined ? { hover: res.hover } : {}),
        ...(res.diagnostics !== undefined ? { diagnostics: res.diagnostics } : {})
      };
      return {
        structuredContent: structured,
        content: [{ type: "text", text: typeof res.text === "string" ? res.text : JSON.stringify(structured) }]
      };
    }
  });

  // Capture pre-edit baseline errors right before `edit` / `write` mutates disk.
  pi.on("tool_call", async (event, ctx) => {
    if (process.env.PI_STUDIO_LSP !== "1") return undefined;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    if (toolName !== "edit" && toolName !== "write") return undefined;
    const toolCallId = event?.toolCallId ? String(event.toolCallId) : "";
    const filePath = extractRawFilePath(event?.input);
    if (!toolCallId || !filePath) return undefined;

    const pre = await callLspBridge(
      ctx,
      { op: "pre_edit", path: filePath },
      { timeout: 2_500 }
    );
    if (preEditBaselines.size > 128) {
      const oldest = preEditBaselines.keys().next().value;
      if (oldest !== undefined) preEditBaselines.delete(oldest);
    }
    preEditBaselines.set(toolCallId, {
      filePath,
      // New files created via `write` have an empty baseline so newly written syntax/type errors still surface.
      baselineCounts: pre?.available && pre.baselineCounts ? pre.baselineCounts : {},
      skippedBecauseUnavailable: Boolean(pre && pre.skipped && !pre.available && toolName === "edit")
    });
    return undefined;
  });

  // After a successful `edit` / `write`, append ONLY newly introduced LSP Errors (never warnings/noise).
  pi.on("tool_result", async (event, ctx) => {
    const toolCallId = event?.toolCallId ? String(event.toolCallId) : "";
    const remembered = toolCallId ? preEditBaselines.get(toolCallId) : undefined;
    if (toolCallId) preEditBaselines.delete(toolCallId);

    if (process.env.PI_STUDIO_LSP !== "1" || event?.isError) return undefined;
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    if (toolName !== "edit" && toolName !== "write") return undefined;
    if (remembered?.skippedBecauseUnavailable) return undefined;

    const filePath = remembered?.filePath || extractRawFilePath(event?.input);
    if (!filePath) return undefined;

    const post = await callLspBridge(
      ctx,
      {
        op: "post_edit",
        path: filePath,
        baselineCounts: remembered?.baselineCounts ?? {}
      },
      { timeout: 3_500 }
    );
    if (!post?.ok || !post.available || !Array.isArray(post.newErrors) || post.newErrors.length === 0) {
      return undefined;
    }

    const note = formatPostEditDiagnosticsNote(filePath, post.newErrors);
    if (!note) return undefined;
    const existing = Array.isArray(event?.content) ? event.content : [];
    return {
      content: [...existing, { type: "text", text: `\n${note}` }]
    };
  });

  pi.on("session_switch", () => {
    preEditBaselines.clear();
  });
}
