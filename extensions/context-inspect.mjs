export const CONTEXT_INSPECT_COMMAND = "pi-studio-context-inspect";
export const CONTEXT_INSPECT_STATUS_KEY = "pi-studio-context-inspect";

const IMAGE_ESTIMATE_TOKENS = 1200;
const MCP_TOOL_PREFIX_RE = /^mcp__([^_](?:.*?[^_])?)__/;

/**
 * Fast CJK-aware token estimator.
 * ASCII averages ~4 chars/token; CJK/non-ASCII ideographs average ~1.5 tokens/char.
 */
export function estimateTextTokens(text) {
  if (typeof text !== "string" || !text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii * 0.25 + nonAscii * 1.5);
}

function estimateUnknownContent(content) {
  if (typeof content === "string") return estimateTextTokens(content);
  if (Array.isArray(content)) {
    let total = 0;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      if (part.type === "text" && typeof part.text === "string") {
        total += estimateTextTokens(part.text);
      } else if (part.type === "thinking" && typeof part.thinking === "string") {
        total += estimateTextTokens(part.thinking);
      } else if (part.type === "image") {
        total += IMAGE_ESTIMATE_TOKENS;
      } else {
        try {
          total += estimateTextTokens(JSON.stringify(part));
        } catch {
          // ignore unserializable
        }
      }
    }
    return total;
  }
  if (content && typeof content === "object") {
    try {
      return estimateTextTokens(JSON.stringify(content));
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * Splits Pi's rendered system prompt into high-level parts (base prompt, Project Context / AGENTS.md,
 * and available skills list) without ever exposing raw prompt contents.
 */
export function splitSystemPromptParts(systemPrompt) {
  if (typeof systemPrompt !== "string" || !systemPrompt.trim()) return [];
  const parts = [];
  let remaining = systemPrompt;

  const skillsMatch = /<available_skills>[\s\S]*?<\/available_skills>/i.exec(remaining);
  let skillsTokens = 0;
  let skillsCount = 0;
  if (skillsMatch) {
    skillsTokens = estimateTextTokens(skillsMatch[0]);
    skillsCount = (skillsMatch[0].match(/<skill\b/gi) || []).length || 1;
    remaining = remaining.slice(0, skillsMatch.index) + remaining.slice(skillsMatch.index + skillsMatch[0].length);
  }

  let projectTokens = 0;
  let projectFiles = 0;
  const projectHeadingIdx = remaining.search(/^#\s+Project Context\b/m);
  if (projectHeadingIdx >= 0) {
    const projectSection = remaining.slice(projectHeadingIdx);
    projectTokens = estimateTextTokens(projectSection);
    projectFiles = (projectSection.match(/^##\s+/gm) || []).length || 1;
    remaining = remaining.slice(0, projectHeadingIdx);
  }

  const baseTokens = estimateTextTokens(remaining);
  if (baseTokens > 0) {
    parts.push({ name: "base_prompt", kind: "system", tokens: baseTokens, count: 1 });
  }
  if (projectTokens > 0) {
    parts.push({ name: "project_context", kind: "system", tokens: projectTokens, count: projectFiles });
  }
  if (skillsTokens > 0) {
    parts.push({ name: "skills_catalog", kind: "system", tokens: skillsTokens, count: skillsCount });
  }
  return parts;
}

/**
 * Resolves the active branch entries starting from the latest compaction entry if present.
 */
export function sliceActiveBranch(branch) {
  if (!Array.isArray(branch) || branch.length === 0) {
    return { entries: [], compacted: false };
  }
  let compactionIdx = -1;
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i]?.type === "compaction") {
      compactionIdx = i;
      break;
    }
  }
  if (compactionIdx < 0) {
    return { entries: branch, compacted: false };
  }
  const compaction = branch[compactionIdx];
  const firstKeptId = compaction?.firstKeptEntryId;
  const firstKeptIdx =
    typeof firstKeptId === "string" && firstKeptId
      ? branch.findIndex((entry) => entry?.id === firstKeptId)
      : -1;
  const kept = [
    compaction,
    ...(firstKeptIdx >= 0 && firstKeptIdx < compactionIdx ? branch.slice(firstKeptIdx, compactionIdx) : []),
    ...branch.slice(compactionIdx + 1)
  ];
  return { entries: kept, compacted: true };
}

/**
 * Pure calculator producing a sanitized SessionContextBreakdown (numbers & safe names only).
 */
export function computeContextBreakdown({
  systemPrompt = "",
  tools = [],
  activeToolNames,
  branch = [],
  contextUsage,
  live = true,
  now = Date.now()
}) {
  const systemParts = splitSystemPromptParts(systemPrompt);
  const systemTokens = systemParts.reduce((sum, p) => sum + p.tokens, 0);

  const activeSet =
    Array.isArray(activeToolNames) && activeToolNames.length > 0 ? new Set(activeToolNames) : null;
  const activeTools = Array.isArray(tools)
    ? tools.filter((t) => t && typeof t.name === "string" && (!activeSet || activeSet.has(t.name)))
    : [];

  const mcpMap = new Map();
  let builtinToolTokens = 0;
  let builtinToolCount = 0;

  for (const tool of activeTools) {
    let schemaStr = "";
    try {
      schemaStr = JSON.stringify({
        name: tool.name,
        description: tool.description || "",
        parameters: tool.parameters || {}
      });
    } catch {
      schemaStr = `${tool.name} ${tool.description || ""}`;
    }
    const tokens = estimateTextTokens(schemaStr);
    const mcpMatch = MCP_TOOL_PREFIX_RE.exec(tool.name);
    if (mcpMatch && mcpMatch[1]) {
      const server = mcpMatch[1];
      const prev = mcpMap.get(server) || { tokens: 0, count: 0 };
      prev.tokens += tokens;
      prev.count += 1;
      mcpMap.set(server, prev);
    } else {
      builtinToolTokens += tokens;
      builtinToolCount += 1;
    }
  }

  const toolGroups = [];
  for (const [server, info] of mcpMap.entries()) {
    toolGroups.push({ name: server, kind: "mcp", tokens: info.tokens, count: info.count });
  }
  if (builtinToolCount > 0) {
    toolGroups.push({ name: "builtin_tools", kind: "builtin", tokens: builtinToolTokens, count: builtinToolCount });
  }
  toolGroups.sort((a, b) => b.tokens - a.tokens);
  const toolsTokens = toolGroups.reduce((sum, g) => sum + g.tokens, 0);

  const { entries, compacted } = sliceActiveBranch(branch);
  let conversationTokens = 0;
  let conversationCount = 0;
  let toolOutputTokens = 0;
  let toolOutputCount = 0;
  let thinkingTokens = 0;
  let thinkingCount = 0;
  const toolOutputByName = new Map();

  const recordToolOutput = (toolName, tokens) => {
    if (tokens <= 0) return;
    const key = typeof toolName === "string" && toolName.trim() ? toolName.trim() : "tool";
    const prev = toolOutputByName.get(key) || { tokens: 0, count: 0 };
    prev.tokens += tokens;
    prev.count += 1;
    toolOutputByName.set(key, prev);
  };

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "compaction") {
      const t = estimateTextTokens(entry.summary || "");
      if (t > 0) {
        conversationTokens += t;
        conversationCount += 1;
      }
      continue;
    }
    const msg = entry.type === "message" ? entry.message : entry;
    if (!msg || typeof msg !== "object") continue;
    const role = msg.role;

    if (role === "user" || role === "compactionSummary") {
      const t = role === "compactionSummary"
        ? estimateTextTokens(msg.summary || "")
        : estimateUnknownContent(msg.content);
      conversationTokens += t;
      conversationCount += 1;
    } else if (role === "assistant") {
      if (typeof msg.content === "string") {
        conversationTokens += estimateTextTokens(msg.content);
        conversationCount += 1;
      } else if (Array.isArray(msg.content)) {
        let hadText = false;
        let hadThinking = false;
        for (const part of msg.content) {
          if (!part || typeof part !== "object") continue;
          if (part.type === "text" && typeof part.text === "string") {
            conversationTokens += estimateTextTokens(part.text);
            hadText = true;
          } else if (part.type === "thinking" && typeof part.thinking === "string") {
            thinkingTokens += estimateTextTokens(part.thinking);
            hadThinking = true;
          } else if (part.type === "toolCall") {
            const argsTokens = estimateUnknownContent(part.arguments) + estimateTextTokens(part.name || "");
            toolOutputTokens += argsTokens;
            toolOutputCount += 1;
            recordToolOutput(part.name, argsTokens);
          }
        }
        if (hadText) conversationCount += 1;
        if (hadThinking) thinkingCount += 1;
      }
    } else if (role === "toolResult" || role === "bashExecution") {
      const t = role === "bashExecution"
        ? estimateTextTokens(msg.command || "") + estimateTextTokens(msg.output || "")
        : estimateUnknownContent(msg.content);
      toolOutputTokens += t;
      toolOutputCount += 1;
      recordToolOutput(role === "bashExecution" ? "bash" : msg.toolName, t);
    }
  }

  const topToolOutputs = Array.from(toolOutputByName.entries())
    .map(([name, info]) => ({ name, kind: "tool_output", tokens: info.tokens, count: info.count }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 6);

  const segments = [
    { id: "system", tokens: systemTokens, count: systemParts.length },
    { id: "tools", tokens: toolsTokens, count: activeTools.length },
    { id: "conversation", tokens: conversationTokens, count: conversationCount },
    { id: "tool_outputs", tokens: toolOutputTokens, count: toolOutputCount },
    { id: "thinking", tokens: thinkingTokens, count: thinkingCount }
  ];

  const estimatedTotalTokens = segments.reduce((sum, s) => sum + s.tokens, 0);
  const reportedTokens =
    contextUsage && typeof contextUsage.tokens === "number" && Number.isFinite(contextUsage.tokens)
      ? contextUsage.tokens
      : null;
  const contextWindow =
    contextUsage && typeof contextUsage.contextWindow === "number" && Number.isFinite(contextUsage.contextWindow)
      ? contextUsage.contextWindow
      : 0;
  const percent =
    contextUsage && typeof contextUsage.percent === "number" && Number.isFinite(contextUsage.percent)
      ? contextUsage.percent
      : contextWindow > 0 && (reportedTokens ?? estimatedTotalTokens) > 0
        ? Math.min(100, Math.round(((reportedTokens ?? estimatedTotalTokens) / contextWindow) * 100))
        : null;

  return {
    reportedTokens,
    contextWindow,
    percent,
    estimatedTotalTokens,
    segments,
    systemParts,
    toolGroups: toolGroups.slice(0, 8),
    topToolOutputs,
    activeToolCount: activeTools.length,
    mcpServerCount: mcpMap.size,
    compacted,
    live,
    updatedAt: now
  };
}

export default function (pi) {
  const publishBreakdown = (ctx, reqId) => {
    try {
      const systemPrompt = typeof ctx?.getSystemPrompt === "function" ? ctx.getSystemPrompt() : "";
      const tools = typeof pi?.getAllTools === "function" ? pi.getAllTools() : [];
      const activeToolNames = typeof pi?.getActiveTools === "function" ? pi.getActiveTools() : undefined;
      const branch = typeof ctx?.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
      const contextUsage = typeof ctx?.getContextUsage === "function" ? ctx.getContextUsage() : undefined;
      const breakdown = computeContextBreakdown({
        systemPrompt,
        tools,
        activeToolNames,
        branch,
        contextUsage,
        live: true
      });
      ctx?.ui?.setStatus?.(
        CONTEXT_INSPECT_STATUS_KEY,
        JSON.stringify({ ...(reqId ? { reqId } : {}), breakdown })
      );
    } catch {
      // Never interfere with session lifecycle on inspection failure.
    }
  };

  pi.on("session_start", (_event, ctx) => publishBreakdown(ctx));
  pi.on("agent_end", (_event, ctx) => publishBreakdown(ctx));
  pi.on("session_compact", (_event, ctx) => publishBreakdown(ctx));
  pi.on("session_tree", (_event, ctx) => publishBreakdown(ctx));

  pi.registerCommand(CONTEXT_INSPECT_COMMAND, {
    description: "Internal Pi Studio context breakdown inspector",
    async handler(args, ctx) {
      let reqId = "";
      try {
        const parsed = args && args.trim() ? JSON.parse(args.trim()) : null;
        if (parsed && typeof parsed.reqId === "string") reqId = parsed.reqId.trim();
      } catch {
        // ignore invalid payload
      }
      publishBreakdown(ctx, reqId);
    }
  });
}
