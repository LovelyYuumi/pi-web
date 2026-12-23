export const READ_ONLY_CORE_TOOLS = [
  "read",
  "grep",
  "find",
  "ls",
  "lsp",
  "repo_map",
  "codebase_search",
  "discover_tools"
] as const;

export const READ_ONLY_EXTENSION_TOOLS = [
  "ask_question",
  "plan_ready",
  "run_subagent",
  "run_subagents"
] as const;

const READ_ONLY_CORE_SET = new Set<string>(READ_ONLY_CORE_TOOLS);
export const UNSUPPORTED_ACP_PROVIDERS = new Set(["qoder-acp", "antigravity-acp", "gemini-acp"]);

// Independent of Pi guard support: only adapters with recognized host dialogs opt in.
const ACP_SESSION_APPROVAL_PROVIDERS = new Set(["qoder-acp", "antigravity-acp", "gemini-acp"]);

export function supportsAcpSessionApproval(provider: string | undefined): boolean {
  return ACP_SESSION_APPROVAL_PROVIDERS.has(provider?.trim().toLowerCase() ?? "");
}

/**
 * Returns true only for built-in read-only inspection tools safe inside read-only subagents.
 * Unknown tools fail closed (`false`).
 */
export function isReadOnlyCoreTool(name: string): boolean {
  return READ_ONLY_CORE_SET.has(name.trim());
}

/**
 * Verifies a resolved role tool list contains at least one tool and EVERY tool is strictly read-only.
 * Used to block overridden `researcher` roles or custom roles with write/bash/MCP/unknown tools
 * when dispatching subagents from read-only or `/plan` sessions.
 */
export function isToolListStrictlyReadOnly(tools: readonly string[]): boolean {
  if (!Array.isArray(tools) || tools.length === 0) return false;
  return tools.every((tool) => typeof tool === "string" && isReadOnlyCoreTool(tool));
}

/**
 * Returns whether the given model provider routes tool execution through Pi's native `tool_call`
 * hook so `permission-guard.mjs` and `plan-mode.mjs` can enforce tool-level read-only constraints.
 * External ACP providers execute tools inside their own ACP daemon/transport and return `false`.
 */
export function supportsPiToolGuard(provider: string | undefined, api?: string): boolean {
  // Pi resolves virtual models to a physical provider only when it sends the request.
  if (api === "pi-virtual") return false;
  if (!provider || typeof provider !== "string") return true;
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return true;
  if (UNSUPPORTED_ACP_PROVIDERS.has(normalized) || normalized.endsWith("-acp")) {
    return false;
  }
  return true;
}
