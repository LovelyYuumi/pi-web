import { marked, Tokenizer } from "marked";

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const opening = /[（【「『《〈“‘]/;
const closing = /[：，。！？；、）】」』》〉”’…]/;

class ChatTokenizer extends Tokenizer {
  override emStrong(src: string, maskedSrc: string, prevChar = "") {
    if (src[0] !== "*" || src.startsWith("****")) return super.emStrong(src, maskedSrc, prevChar);
    const stars = src.startsWith("***") ? "***" : src.startsWith("**") ? "**" : "*";
    // Marked retains the full inline mask as src advances. Look for delimiters
    // there so escapes, link destinations and code spans cannot close a label.
    const offset = maskedSrc.length - src.length;
    const start = offset + stars.length;
    const first = maskedSrc.charAt(start);
    const before = (opening.test(first) || first === "[") && cjk.test(prevChar) ? "" : prevChar;
    const end = maskedSrc.indexOf(stars, start);
    if (end > start) {
      const punctuation = maskedSrc.charAt(end - 1);
      const next = maskedSrc.charAt(end + stars.length);
      if ((closing.test(punctuation) && /[\p{L}\p{N}]/u.test(next)) ||
          (cjk.test(next) && /[:)\]]/.test(punctuation))) {
        // Use a virtual end-of-input boundary. Keep the original characters
        // and offsets intact for copy, streaming and nested formatting.
        const label = src.slice(0, end + stars.length - offset);
        const token = super.emStrong(label, maskedSrc.slice(offset, end + stars.length), before);
        if (token?.raw === label) return token;
      }
    }
    return super.emStrong(src, maskedSrc, before);
  }

  override url(src: string) {
    const link = super.url(src);
    if (!link || link.href.startsWith("mailto:")) return link;
    // Only GFM bare URLs need sentence boundaries. Explicit destinations
    // and angle-bracket autolinks may legitimately contain these characters.
    let depth = 0;
    for (let i = 0; i < link.raw.length; i++) {
      const char = link.raw.charAt(i);
      if (char === "（") depth++;
      if (char === "）" && depth > 0) {
        depth--;
        continue;
      }
      if (!depth && /[，。！？；、）」』》〉”’】]/.test(char)) {
        return super.url(src.slice(0, i)) || link;
      }
    }
    return link;
  }
}

// Tokenizers hold a reference to the active lexer. Never share one across parses.
export function lexMarkdown(text: string) {
  return marked.lexer(text, { gfm: true, breaks: true, tokenizer: new ChatTokenizer() });
}

export function lexInlineLabel(text: string) {
  return marked.Lexer.lexInline(text, { gfm: true, tokenizer: new ChatTokenizer() });
}
