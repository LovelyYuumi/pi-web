const CJK_PUNCTUATION: Readonly<Record<string, string>> = {
  ",": "，", ".": "。", "?": "？", "!": "！", ";": "；", ":": "："
};

/** Only converts directly typed punctuation after Chinese prose, outside Markdown code and file references. */
export function convertChinesePunctuation(text: string, cursor: number, input: string): string {
  const replacement = CJK_PUNCTUATION[input];
  if (!replacement) return input;
  const before = text.slice(0, cursor);
  if (!/\p{Script=Han}$/u.test(before)) return input;
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (/^(?:\t| {4}|\s*\/)/.test(line) || /[@\/\\`]/.test(line)) return input;
  if ((before.match(/^ {0,3}(?:```|~~~)/gm)?.length ?? 0) % 2) return input;
  return replacement;
}
