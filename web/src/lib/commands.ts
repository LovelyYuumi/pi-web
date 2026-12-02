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

export interface SlashTriggerMatch {
  /** Index of the `/` character in `text` */
  start: number;
  /** Caret end offset in `text` */
  end: number;
  /** Characters typed after `/` up to `cursorPos` */
  query: string;
}

const SLASH_QUERY_CHAR_RE = /[A-Za-z0-9:_-]/;
const ASCII_PATH_OR_URL_CHAR_RE = /[A-Za-z0-9._~:/\\-]/;

/**
 * Finds an active `/query` slash-command trigger ending at `cursorPos`.
 * Works anywhere in the textarea (start of text, after whitespace/newline, or after CJK text like `"额/"`)
 * while avoiding false triggers inside URLs (`https://...`) or ASCII paths (`src/app.ts`, `./run.sh`).
 */
export function findSlashTrigger(text: string, cursorPos: number): SlashTriggerMatch | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  let i = safeCursor;
  while (i > 0 && SLASH_QUERY_CHAR_RE.test(text[i - 1]!)) {
    i--;
  }
  const slashIdx = i - 1;
  if (slashIdx < 0 || text[slashIdx] !== "/") {
    return null;
  }

  if (slashIdx > 0) {
    const prevChar = text[slashIdx - 1]!;
    if (ASCII_PATH_OR_URL_CHAR_RE.test(prevChar)) {
      return null;
    }
  }

  return {
    start: slashIdx,
    end: safeCursor,
    query: text.slice(i, safeCursor)
  };
}

/**
 * Replaces the matched `/query` token cleanly with `/${commandName}` + space while keeping surrounding text.
 */
export function applySlashCommand(
  text: string,
  match: SlashTriggerMatch,
  commandName: string
): { text: string; cursorPos: number } {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const needsSpace = !after || !/^\s/.test(after);
  const inserted = `/${commandName}${needsSpace ? " " : ""}`;
  return {
    text: `${before}${inserted}${after}`,
    cursorPos: before.length + inserted.length
  };
}

export function detectTuiOnlyCommand(
  inputText: string,
  availableCommandNames?: Iterable<string>
): string | null {
  const trimmed = inputText.trim();
  if (!trimmed.startsWith("/")) return null;
  const name = trimmed.slice(1).split(/\s+/)[0]?.toLowerCase() || "";
  if (!name || !TUI_ONLY_COMMANDS.has(name)) return null;
  if (availableCommandNames) {
    for (const cmd of availableCommandNames) {
      if (cmd.toLowerCase() === name) return null;
    }
  }
  return name;
}
