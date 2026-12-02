import type { ComponentChildren } from "preact";

const KEYWORDS = new Set([
  "import", "from", "export", "default", "const", "let", "var", "function", "async", "await",
  "return", "if", "else", "for", "while", "switch", "case", "break", "continue", "try", "catch",
  "finally", "throw", "new", "class", "extends", "implements", "interface", "type", "enum", "as",
  "in", "of", "typeof", "keyof", "readonly", "public", "private", "protected", "static",
  "true", "false", "null", "undefined", "void", "def", "elif", "pass", "with", "yield", "lambda",
  "func", "package", "struct", "defer", "go", "chan", "select", "pub", "fn", "impl", "trait", "mod",
  "use", "match", "mut", "self", "Self", "None", "True", "False", "SELECT", "FROM", "WHERE", "JOIN"
]);

const TOKEN_RE =
  /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

/**
 * Zero-dependency, XSS-safe line tokenizer returning plain Preact VNodes.
 * Never injects raw HTML.
 */
export function renderSyntaxLine(line: string, language?: string): ComponentChildren {
  if (!line || language === "text") {
    return line || "\u00A0";
  }

  const nodes: ComponentChildren[] = [];
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  let keyIdx = 0;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    let cls = "";
    if (token.startsWith("//") || token.startsWith("/*") || (token.startsWith("#") && (language === "python" || language === "bash" || language === "yaml"))) {
      cls = "tok-comment";
    } else if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) {
      cls = "tok-string";
    } else if (/^\d/.test(token)) {
      cls = "tok-number";
    } else if (KEYWORDS.has(token)) {
      cls = "tok-keyword";
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(token)) {
      cls = "tok-type";
    }

    if (cls) {
      nodes.push(
        <span key={keyIdx++} class={cls}>
          {token}
        </span>
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : "\u00A0";
}
