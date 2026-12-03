/**
 * Shared Pi 1.8.0 prompt template argument tokenizer & expander (`docs/prompt-templates.md`).
 * Used by both server prompts-store validation/tests and the ConfigWorkspace live preview.
 */
export function tokenizePromptArgs(argsLine: string): string[] {
  const tokens: string[] = [];
  let cur = "";
  let inToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < argsLine.length; i++) {
    const ch = argsLine[i]!;
    if (quote) {
      if (ch === "\\" && argsLine[i + 1] === quote) {
        cur += quote;
        i++;
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (!inToken && /\s/.test(ch)) continue;
    if (!inToken && (ch === '"' || ch === "'")) {
      inToken = true;
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      tokens.push(cur);
      cur = "";
      inToken = false;
    } else {
      inToken = true;
      cur += ch;
    }
  }
  if (inToken) tokens.push(cur);
  return tokens;
}

export function expandPromptTemplate(body: string, argsLine: string): string {
  const args = tokenizePromptArgs(argsLine);
  const all = args.join(" ");
  return body.replace(
    /\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
    (_match, defTarget?: string, defVal?: string, sliceStart?: string, sliceLen?: string, simple?: string) => {
      if (defTarget) {
        const val = defTarget === "@" || defTarget === "ARGUMENTS" ? all : args[parseInt(defTarget, 10) - 1];
        return val ? val : (defVal ?? "");
      }
      if (sliceStart) {
        const start = Math.max(0, parseInt(sliceStart, 10) - 1);
        if (sliceLen) {
          return args.slice(start, start + Math.max(0, parseInt(sliceLen, 10))).join(" ");
        }
        return args.slice(start).join(" ");
      }
      if (simple === "ARGUMENTS" || simple === "@") return all;
      const idx = parseInt(simple || "0", 10);
      return idx > 0 ? args[idx - 1] ?? "" : _match;
    }
  );
}
