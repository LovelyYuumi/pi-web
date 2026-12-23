/**
 * Pi Studio built-in read-only Codebase Intelligence tools (`repo_map`, `codebase_search`, `tool_search`).
 * Communicates with Daemon-level `RepoMapIndexManager` over Pi's native RPC `ctx.ui.input` bridge
 * (`__PI_STUDIO_CODEBASE_INTEL_V1__`) so Prompt Cache fixed system prefixes remain untouched.
 */

export const CODEBASE_INTEL_BRIDGE_TITLE = "__PI_STUDIO_CODEBASE_INTEL_V1__";
export const REPO_MAP_TOOL_NAME = "repo_map";
export const CODEBASE_SEARCH_TOOL_NAME = "codebase_search";
export const DISCOVER_TOOLS_TOOL_NAME = "discover_tools";

const REPO_MAP_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    path: {
      type: "string",
      description: "Optional workspace-relative subdirectory or file path to zoom into."
    },
    focus: {
      type: "string",
      description: "Optional file path or keyword to prioritize along with its 1-hop import neighborhood."
    },
    maxTokens: {
      type: "integer",
      minimum: 200,
      maximum: 8000,
      description: "Token budget cap for the returned skeleton (default 1500)."
    }
  }
};

const REPO_MAP_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    tree: { type: "string" },
    fileCount: { type: "number" },
    includedFiles: { type: "number" },
    symbolCount: { type: "number" },
    estimatedTokens: { type: "number" },
    maxTokens: { type: "number" },
    truncated: { type: "boolean" },
    error: { type: "string" }
  },
  required: ["ok"]
};

const CODEBASE_SEARCH_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description: "Symbol name, camelCase/snake_case identifier, or conceptual keyword query."
    },
    path: {
      type: "string",
      description: "Optional workspace-relative directory prefix to scope the search."
    },
    kind: {
      type: "string",
      enum: ["all", "symbol", "file"],
      description: "Filter search hits by kind (default 'all')."
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 30,
      description: "Maximum number of ranked hits to return (default 12)."
    }
  },
  required: ["query"]
};

const CODEBASE_SEARCH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    query: { type: "string" },
    totalIndexedFiles: { type: "number" },
    hits: { type: "array" },
    error: { type: "string" }
  },
  required: ["ok"]
};

const TOOL_SEARCH_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: {
      type: "string",
      description: "Keywords describing the MCP server, deferred codemode tool, or Skill you want to find."
    },
    scope: {
      type: "string",
      enum: ["all", "mcp", "skill"],
      description: "Search across 'all' (default), only 'mcp' servers, or only 'skill' entries."
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 30,
      description: "Maximum number of matches to return (default 10)."
    }
  },
  required: ["query"]
};

const TOOL_SEARCH_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    query: { type: "string" },
    scope: { type: "string" },
    matches: { type: "array" },
    totalMcpServers: { type: "number" },
    totalSkills: { type: "number" }
  },
  required: ["ok"]
};

async function callCodebaseBridge(ctx, request, { signal, timeout = 15_000 } = {}) {
  if (process.env.PI_STUDIO_CODEBASE_INTEL !== "1" || typeof ctx?.ui?.input !== "function") {
    return null;
  }
  try {
    const raw = await ctx.ui.input(CODEBASE_INTEL_BRIDGE_TITLE, JSON.stringify(request), {
      signal,
      timeout
    });
    if (typeof raw !== "string" || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function formatSearchHitsText(res) {
  if (!res?.ok) return res?.error || "codebase_search unavailable";
  const hits = Array.isArray(res.hits) ? res.hits : [];
  if (hits.length === 0) {
    return `No matches for "${res.query}" across ${res.totalIndexedFiles ?? 0} indexed files.`;
  }
  const lines = [`Found ${hits.length} ranked hit(s) for "${res.query}" (${res.totalIndexedFiles ?? 0} files indexed):`];
  for (const h of hits) {
    const symPart = h.symbol ? ` [${h.kind || "symbol"} ${h.symbol}]` : "";
    lines.push(`\n${h.path}:${h.line}${symPart} (score ${h.score})`);
    if (h.snippet) lines.push(h.snippet);
  }
  return lines.join("\n");
}

function formatToolSearchText(res) {
  if (!res?.ok) return "tool_search unavailable";
  const matches = Array.isArray(res.matches) ? res.matches : [];
  if (matches.length === 0) {
    return `No matching MCP servers or skills for "${res.query}" (${res.totalMcpServers ?? 0} MCP, ${res.totalSkills ?? 0} skills).`;
  }
  const lines = [
    `Matched ${matches.length} tool/skill entry(s) for "${res.query}" (${res.totalMcpServers ?? 0} MCP, ${res.totalSkills ?? 0} skills):`
  ];
  for (const m of matches) {
    lines.push(`- [${m.kind.toUpperCase()}] ${m.name} (${m.source}): ${m.description}`);
    if (m.invocationHint) lines.push(`  Hint: ${m.invocationHint}`);
  }
  return lines.join("\n");
}

export default function codebaseIntelExtension(pi) {
  if (process.env.PI_STUDIO_CODEBASE_INTEL !== "1") return;

  pi.registerTool({
    name: REPO_MAP_TOOL_NAME,
    label: "Repository Map",
    description:
      "Return a compact, token-budgeted structural map of the workspace (key files ranked by import graph & Git hotspots, exported symbols, and imports). Call this first when exploring an unfamiliar or large repository, or pass `path`/`focus` to zoom into a module. Strictly read-only.",
    promptSnippet: "Inspect a token-budgeted architectural Repo Map (symbols + dependency graph) of the workspace",
    parameters: REPO_MAP_PARAMETERS,
    outputSchema: REPO_MAP_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const res = await callCodebaseBridge(
        ctx,
        {
          op: "repo_map",
          ...(typeof params?.path === "string" ? { path: params.path } : {}),
          ...(typeof params?.focus === "string" ? { focus: params.focus } : {}),
          ...(typeof params?.maxTokens === "number" ? { maxTokens: params.maxTokens } : {})
        },
        { signal }
      );
      if (!res) {
        const fallback = { ok: false, error: "Repo Map bridge unavailable in current runtime." };
        return { content: [{ type: "text", text: fallback.error }], details: fallback, structuredContent: fallback };
      }
      const text = res.ok ? res.tree || "(empty repository map)" : res.error || "Failed to generate Repo Map.";
      return {
        content: [{ type: "text", text }],
        details: res,
        structuredContent: res,
        ...(res.ok ? {} : { isError: true })
      };
    }
  });

  pi.registerTool({
    name: CODEBASE_SEARCH_TOOL_NAME,
    label: "Codebase Search",
    description:
      "Hybrid local codebase search combining BM25 ranking (with camelCase/snake_case tokenization), exported symbol weighting, path weighting, and import graph importance. Returns ranked file:line hits with snippets. Strictly read-only and offline.",
    promptSnippet: "Local hybrid BM25 + symbol + graph search across the repository",
    parameters: CODEBASE_SEARCH_PARAMETERS,
    outputSchema: CODEBASE_SEARCH_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const res = await callCodebaseBridge(
        ctx,
        {
          op: "codebase_search",
          query: typeof params?.query === "string" ? params.query : "",
          ...(typeof params?.path === "string" ? { path: params.path } : {}),
          ...(typeof params?.kind === "string" ? { kind: params.kind } : {}),
          ...(typeof params?.limit === "number" ? { limit: params.limit } : {})
        },
        { signal }
      );
      if (!res) {
        const fallback = { ok: false, query: String(params?.query ?? ""), hits: [], error: "Codebase search bridge unavailable." };
        return { content: [{ type: "text", text: fallback.error }], details: fallback, structuredContent: fallback };
      }
      return {
        content: [{ type: "text", text: formatSearchHitsText(res) }],
        details: res,
        structuredContent: res,
        ...(res.ok ? {} : { isError: true })
      };
    }
  });

  pi.registerTool({
    name: DISCOVER_TOOLS_TOOL_NAME,
    label: "Discover MCP & Skills",
    description:
      "On-demand read-only catalog search across configured MCP servers (including deferred exposure='codemode' servers) and local/global Skills. Complements Pi's built-in tool_search without mutating active tools. Strictly read-only.",
    promptSnippet: "Discover configured MCP servers (including codemode) and local/global Skills by keyword",
    parameters: TOOL_SEARCH_PARAMETERS,
    outputSchema: TOOL_SEARCH_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const res = await callCodebaseBridge(
        ctx,
        {
          op: "tool_search",
          query: typeof params?.query === "string" ? params.query : "",
          ...(typeof params?.scope === "string" ? { scope: params.scope } : {}),
          ...(typeof params?.limit === "number" ? { limit: params.limit } : {})
        },
        { signal }
      );
      if (!res) {
        const fallback = {
          ok: false,
          query: String(params?.query ?? ""),
          scope: "all",
          matches: [],
          totalMcpServers: 0,
          totalSkills: 0
        };
        return { content: [{ type: "text", text: "Tool search bridge unavailable." }], details: fallback, structuredContent: fallback };
      }
      return {
        content: [{ type: "text", text: formatToolSearchText(res) }],
        details: res,
        structuredContent: res
      };
    }
  });

  // Notify RepoMapIndex immediately when files are modified by write/edit tools for sub-second freshness.
  pi.on("tool_result", async (event, ctx) => {
    const toolName = String(event?.toolName ?? "");
    if (toolName !== "edit" && toolName !== "write") return;
    if (event?.isError) return;
    const input = event?.input;
    const rawPath =
      typeof input?.path === "string"
        ? input.path
        : typeof input?.file_path === "string"
          ? input.file_path
          : "";
    if (!rawPath) return;
    await callCodebaseBridge(ctx, { op: "mark_dirty", path: rawPath }, { timeout: 3_000 }).catch(() => {});
  });
}
