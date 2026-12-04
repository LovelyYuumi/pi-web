export const IMAGE_COMMAND = "/generate-image";
export const GRILL_ME_COMMAND = "/grill-me";
export const GRILL_ME_IMAGE_PREFIX = "[grill-me]";

export function imageCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/generate-image(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function imageCommandPrompt(text: string): string | undefined {
  const command = imageCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export function grillMeCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*(?:\/grill-me|\[grill-me\])(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function grillMeCommandPrompt(text: string): string | undefined {
  const command = grillMeCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export function normalizeGrillMeDisplayPrompt(text: string): string {
  const match = /^\s*\[grill-me\](?=\s|$)[ \t]?/.exec(text);
  if (!match) return text;
  const rest = text.slice(match[0].length).trim();
  return rest ? `${GRILL_ME_COMMAND} ${rest}` : GRILL_ME_COMMAND;
}

export function skillCommand(text: string): { name: string; argumentsStart: number } | undefined {
  const match = /^\/skill:([^\s<>]+)(?: |$)/.exec(text);
  return match ? { name: match[1]!, argumentsStart: match[0].length } : undefined;
}

/** Match one advertised Skill outside code spans and paths. Other leading slash commands keep their own arguments. */
export function findSkillInvocation(text: string, accepts: (name: string, atEnd: boolean) => boolean) {
  if (/^\s*\/(?!skill:)\S/.test(text)) return;
  let codeDelimiter = "";
  for (const match of text.matchAll(/`+|^ {0,3}~{3,}|\/skill:([A-Za-z0-9_.-]+)(?=$|[\s,;!?，。；！？、）)\]】])/gm)) {
    const [token, name] = match;
    const start = match.index;
    const end = start + token.length;
    if (!name) {
      if (!codeDelimiter) codeDelimiter = token.trimStart();
      else if (codeDelimiter === token.trimStart()) codeDelimiter = "";
    } else if (!codeDelimiter && !/[A-Za-z0-9._~:/\\-]/.test(text[start - 1] ?? "") && accepts(name, end === text.length)) {
      return { name, start, end };
    }
  }
}

export function removePromptToken(text: string, token: { start: number; end: number }) {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const remainder = !before || /\s$/.test(before) ? after.replace(/^[ \t]/, "") : after;
  return { body: before + remainder, caret: before.length };
}

/** Pi persists an expanded skill wrapper and appends the original arguments after a blank line. */
export function compactSkillPrompt(text: string): string {
  if (!text.startsWith("<skill name=")) return text;
  const match = /^<skill name="([^"\s<>]+)" location="[^"\r\n]+">\r?\nReferences are relative to [^\r\n]+\.\r?\n\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n([\s\S]+))?$/.exec(text);
  if (!match) return text;
  const args = match[2]?.trim();
  return `/skill:${match[1]}${args ? ` ${args}` : ""}`;
}
