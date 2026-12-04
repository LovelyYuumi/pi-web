/**
 * Lightweight YAML frontmatter parser for SKILL.md and prompts/*.md.
 * Handles literal (`|`, `|-`, `|+`) and folded (`>`, `>-`, `>+`) block scalars,
 * quoted scalars (double/single), and indented plain-scalar continuations.
 */

export interface ParsedFrontmatter {
  frontmatter: Record<string, string>;
  body: string;
  hasFrontmatter: boolean;
}

const TOP_KEY_RE = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/;
const BLOCK_HEADER_RE = /^([|>])([+-])?(\d+)?(?:\s+#.*)?$/;

function unescapeDoubleQuoted(raw: string): string {
  try {
    return String(JSON.parse(raw));
  } catch {
    return raw
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\")
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t");
  }
}

function formatBlockScalar(
  collected: string[],
  style: "|" | ">",
  chomp: "" | "+" | "-",
  explicitIndent?: number
): string {
  let baseIndent = explicitIndent;
  if (!baseIndent) {
    for (const line of collected) {
      if (line.trim().length > 0) {
        baseIndent = line.match(/^[ \t]*/)?.[0].length ?? 0;
        break;
      }
    }
  }
  const indent = baseIndent ?? 0;
  const dedented = collected.map((line) => {
    if (line.trim().length === 0) return "";
    let removed = 0;
    while (removed < indent && removed < line.length && (line[removed] === " " || line[removed] === "\t")) {
      removed++;
    }
    return line.slice(removed);
  });

  // Trim trailing blank lines unless chomp is "+"
  if (chomp !== "+") {
    while (dedented.length > 0 && dedented[dedented.length - 1] === "") {
      dedented.pop();
    }
  }

  if (style === "|") {
    const joined = dedented.join("\n");
    return chomp === "+" ? joined : joined.trim();
  }

  // Folded (`>`): join adjacent non-empty unindented lines with spaces; preserve paragraph breaks and extra-indented lines.
  const out: string[] = [];
  let paragraphBuf: string[] = [];
  const flushParagraph = () => {
    if (paragraphBuf.length > 0) {
      out.push(paragraphBuf.join(" "));
      paragraphBuf = [];
    }
  };

  for (const line of dedented) {
    if (line === "") {
      flushParagraph();
      out.push("");
    } else if (/^[ \t]/.test(line)) {
      flushParagraph();
      out.push(line);
    } else {
      paragraphBuf.push(line.trim());
    }
  }
  flushParagraph();

  const joined = out.join("\n").replace(/\n{3,}/g, "\n\n");
  return chomp === "+" ? joined : joined.trim();
}

export function parseYamlFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  const altEnd = normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  const closeIdx = endIdx !== -1 ? endIdx : altEnd;
  if (closeIdx === -1) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }

  const yamlBlock = normalized.slice(4, closeIdx);
  const body = normalized.slice(endIdx !== -1 ? endIdx + 5 : closeIdx + 4);
  const frontmatter: Record<string, string> = {};
  const lines = yamlBlock.split("\n");

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim() || /^\s*#/.test(line)) {
      i++;
      continue;
    }

    const keyMatch = TOP_KEY_RE.exec(line);
    if (!keyMatch) {
      i++;
      continue;
    }

    const key = keyMatch[1]!;
    const rawVal = keyMatch[2]!.trim();
    const blockMatch = BLOCK_HEADER_RE.exec(rawVal);

    if (blockMatch) {
      const style = blockMatch[1] as "|" | ">";
      const chomp = (blockMatch[2] ?? "") as "" | "+" | "-";
      const explicitIndent = blockMatch[3] ? Number.parseInt(blockMatch[3], 10) : undefined;
      const collected: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const nextLine = lines[j]!;
        if (nextLine.trim() === "" || /^[ \t]+/.test(nextLine)) {
          collected.push(nextLine);
          j++;
        } else {
          break;
        }
      }
      frontmatter[key] = formatBlockScalar(collected, style, chomp, explicitIndent);
      i = j;
      continue;
    }

    if (rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"')) {
      frontmatter[key] = unescapeDoubleQuoted(rawVal);
      i++;
      continue;
    }

    if (rawVal.length >= 2 && rawVal.startsWith("'") && rawVal.endsWith("'")) {
      frontmatter[key] = rawVal.slice(1, -1).replace(/''/g, "'");
      i++;
      continue;
    }

    // Plain scalar (with optional indented multiline continuations)
    const parts: string[] = rawVal ? [rawVal] : [];
    let j = i + 1;
    while (j < lines.length) {
      const nextLine = lines[j]!;
      if (/^[ \t]+\S/.test(nextLine)) {
        parts.push(nextLine.trim());
        j++;
      } else if (nextLine.trim() === "") {
        // Peek ahead: keep blank line only if continuation follows
        let k = j + 1;
        while (k < lines.length && lines[k]!.trim() === "") k++;
        if (k < lines.length && /^[ \t]+\S/.test(lines[k]!)) {
          j = k;
          continue;
        }
        break;
      } else {
        break;
      }
    }
    frontmatter[key] = parts.join(" ");
    i = j;
  }

  return { frontmatter, body, hasFrontmatter: true };
}
