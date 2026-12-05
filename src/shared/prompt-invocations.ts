export const IMAGE_COMMAND = "/generate-image";
export const GRILL_ME_COMMAND = "/grill-me";
export const GRILL_ME_IMAGE_PREFIX = "[grill-me]";
export const GOAL_COMMAND = "/goal";
export const GOAL_DEFAULT_MAX_ROUNDS = 20;
export const GOAL_MAX_ROUNDS_LIMIT = 100;
export const EXPORT_COMMAND = "/export";
export const AGENT_COMMAND = "/agent";
export const TEAM_COMMAND = "/team";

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

export function goalCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/goal(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function goalCommandPrompt(text: string): string | undefined {
  const command = goalCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export interface ParsedGoalInvocation {
  action: "start" | "stop" | "status";
  objective: string;
  maxRounds: number;
}

function clampMaxRounds(value: number): number {
  if (!Number.isFinite(value)) return GOAL_DEFAULT_MAX_ROUNDS;
  return Math.max(1, Math.min(GOAL_MAX_ROUNDS_LIMIT, Math.trunc(value)));
}

/**
 * Parses `/goal [--max-rounds N] <objective>` or `/goal stop` / `/goal status`.
 * Returns undefined if the input does not invoke `/goal`.
 */
export function parseGoalInvocation(text: string): ParsedGoalInvocation | undefined {
  const args = goalCommandPrompt(text);
  if (args === undefined) return undefined;

  const trimmed = args.trim();
  if (/^(?:stop|cancel)$/i.test(trimmed)) {
    return { action: "stop", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }
  if (/^status$/i.test(trimmed)) {
    return { action: "status", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }

  let maxRounds = GOAL_DEFAULT_MAX_ROUNDS;
  let rest = trimmed;
  const flagRe = /(?:^|\s)(?:--max-rounds|--max|-n)(?:=|\s+)(\d+)(?=\s|$)/gi;
  rest = rest.replace(flagRe, (_full, digits: string) => {
    maxRounds = clampMaxRounds(Number(digits));
    return " ";
  });
  const objective = rest.replace(/\s+/g, " ").trim();
  return {
    action: "start",
    objective,
    maxRounds
  };
}

export function exportCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/export(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function exportCommandPrompt(text: string): string | undefined {
  const command = exportCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export interface ParsedExportInvocation {
  raw: boolean;
  save: boolean;
  savePath?: string;
  focus: string;
}

function looksLikeMarkdownPath(token: string): boolean {
  if (!token || token.startsWith("-")) return false;
  return token.toLowerCase().endsWith(".md") || token.includes("/");
}

/**
 * Parses `/export [--raw] [--save [relPath.md]] [focus...]`.
 * Returns undefined if the input does not invoke `/export`.
 */
export function parseExportInvocation(text: string): ParsedExportInvocation | undefined {
  const args = exportCommandPrompt(text);
  if (args === undefined) return undefined;

  let raw = false;
  let save = false;
  let savePath: string | undefined;
  const focusTokens: string[] = [];

  const tokens = args.trim() ? args.trim().split(/\s+/) : [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "--raw") {
      raw = true;
      continue;
    }
    if (token === "--save") {
      save = true;
      const next = tokens[i + 1];
      if (next && looksLikeMarkdownPath(next)) {
        savePath = next;
        i++;
      }
      continue;
    }
    if (token.startsWith("--save=")) {
      save = true;
      const candidate = token.slice("--save=".length).trim();
      if (candidate) savePath = candidate;
      continue;
    }
    focusTokens.push(token);
  }

  return {
    raw,
    save,
    ...(savePath ? { savePath } : {}),
    focus: focusTokens.join(" ").trim()
  };
}

export function agentCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/agent(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function agentCommandPrompt(text: string): string | undefined {
  const command = agentCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export function parseAgentInvocation(text: string): { role: string; task: string } | undefined {
  const args = agentCommandPrompt(text);
  if (args === undefined) return undefined;
  const trimmed = args.trim();
  if (!trimmed) return { role: "", task: "" };
  const spaceIdx = trimmed.search(/\s/);
  if (spaceIdx === -1) return { role: trimmed, task: "" };
  return {
    role: trimmed.slice(0, spaceIdx).trim(),
    task: trimmed.slice(spaceIdx + 1).trim()
  };
}

export function teamCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/team(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function teamCommandPrompt(text: string): string | undefined {
  const command = teamCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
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
