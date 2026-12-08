import { marked, type Token, type Tokens } from "marked";

export interface MarkdownStream {
  text: string;
  tokens: Token[];
  reusedCount: number;
  stableCount: number;
  stableOffset: number;
}

// A definition can resolve a link in any earlier block, and CR/LF normalization
// can change raw token offsets.
const requiresFullLex = /\r|\]:/;

export function splitPendingMarkdownLink(tokens: Token[]) {
  const pendingLink = /(?<![!\\])\[([^\[\]\r\n]+)\]\([^\s()<>]*$/;
  const suffix = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i]!;
    // Marked can split the label into formatting tokens and the partial
    // destination into a bare autolink followed by literal punctuation.
    const bareLink = token.type === "link" && token.raw === (token as Tokens.Link).text;
    const literal = token.type === "text" && token.raw === (token as Tokens.Text).text;
    if (!bareLink && !literal && !["strong", "em", "del", "codespan"].includes(token.type)) break;
    suffix.push(token.raw);
  }

  const match = pendingLink.exec(suffix.reverse().join(""));
  if (!match) return undefined;

  let offset = match.index;
  for (let i = tokens.length - suffix.length; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (offset >= token.raw.length) {
      offset -= token.raw.length;
      continue;
    }
    if (token.type !== "text" || token.raw !== (token as Tokens.Text).text) return undefined;
    const prefix = token.raw.slice(0, offset);
    const visible = tokens.slice(0, i);
    if (prefix) visible.push({ ...token, raw: prefix, text: prefix });
    const label = marked.Lexer.lexInline(match[1]!).map(part =>
      "text" in part && typeof part.text === "string" ? part.text : part.raw
    ).join("");
    return { tokens: visible, label };
  }
  return undefined;
}

export function lexStreamingMarkdown(text: string, previous?: MarkdownStream): MarkdownStream {
  if (previous?.text === text) return previous;
  const extending = previous?.stableOffset && text.startsWith(previous.text) ? previous : undefined;
  const fullLex = requiresFullLex.test(extending ? text.slice(extending.text.length - 1) : text);
  const reused = fullLex ? undefined : extending;
  const reusedCount = reused?.stableCount ?? 0;
  const reusedOffset = reused?.stableOffset ?? 0;
  const suffix = text.slice(reusedOffset);
  const tail = marked.lexer(suffix, { gfm: true, breaks: true });

  let stableCount = reusedCount;
  let stableOffset = reusedOffset;
  if (!fullLex) {
    let offset = 0;
    for (let i = 0; i < tail.length - 1; i++) {
      const token = tail[i]!;
      // Inline HTML can leave Marked in an open link or raw block for the next
      // token. Code tokens never feed their contents back into the inline lexer.
      if (token.type !== "code" && token.raw.includes("<")) break;
      if (!suffix.startsWith(token.raw, offset)) break;
      offset += token.raw.length;
      // Keep the final block live. Only checkpoint after a paragraph that Marked
      // has already separated from a subsequent block with a real blank line.
      if (token.type === "space" && token.raw.startsWith("\n\n") && tail[i - 1]?.type === "paragraph") {
        stableCount = reusedCount + i + 1;
        stableOffset = reusedOffset + offset;
      }
    }
  }

  return {
    text,
    tokens: reused ? reused.tokens.slice(0, reusedCount).concat(tail) : tail,
    reusedCount,
    stableCount,
    stableOffset
  };
}
