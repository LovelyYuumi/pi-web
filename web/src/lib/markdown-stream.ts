import { marked, type Token } from "marked";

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
