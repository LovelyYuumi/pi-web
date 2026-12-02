/**
 * Built-in Pi interactive TUI commands documented in docs/slash-commands.md and docs/rpc-commands.md:
 * These are NOT included in RPC `get_commands` and do not execute via RPC `prompt`.
 */
export const TUI_ONLY_COMMANDS = new Set([
  "settings",
  "hotkeys",
  "tree",
  "resume",
  "login",
  "logout",
  "trust",
  "mcp",
  "reload",
  "share",
  "bug",
  "quit",
  "scoped-models",
  "llama",
  "changelog",
  "copy",
  "export",
  "import",
  "new",
  "model",
  "thinking",
  "name",
  "session",
  "compact",
  "fork",
  "clone"
]);

export function detectTuiOnlyCommand(inputText: string): string | null {
  const trimmed = inputText.trim();
  if (!trimmed.startsWith("/")) return null;
  const name = trimmed.slice(1).split(/\s+/)[0]?.toLowerCase() || "";
  return TUI_ONLY_COMMANDS.has(name) ? name : null;
}
