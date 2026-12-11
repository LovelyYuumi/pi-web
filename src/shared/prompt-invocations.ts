export const IMAGE_COMMAND = "/generate-image";
export const GRILL_ME_COMMAND = "/grill-me";
export const GRILL_ME_IMAGE_PREFIX = "[grill-me]";
export const GOAL_COMMAND = "/goal";
export const GOAL_DEFAULT_MAX_ROUNDS = 20;
export const GOAL_MAX_ROUNDS_LIMIT = 100;
export const EXPORT_COMMAND = "/export";
export const AGENT_COMMAND = "/agent";
export const TEAM_COMMAND = "/team";
export const PLAN_COMMAND = "/plan";
export const REVIEW_COMMAND = "/review";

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

export function planCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/plan(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function planCommandPrompt(text: string): string | undefined {
  const command = planCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export interface ParsedPlanInvocation {
  action: "start" | "stop" | "status" | "approve";
  topic: string;
  revision?: number;
  leafId?: string;
  sessionId?: string;
  noRun?: boolean;
  goal?: boolean;
}

/**
 * Parses `/plan <topic>`, `/plan stop|cancel|--cancel|exit`, `/plan status`, or
 * `/plan approve --rev N [--leaf ID] [--session ID] [--no-run] [--goal]`.
 */
export function parsePlanInvocation(text: string): ParsedPlanInvocation | undefined {
  const args = planCommandPrompt(text);
  if (args === undefined) return undefined;

  const trimmed = args.trim();
  if (/^(?:stop|cancel|--cancel|exit)$/i.test(trimmed)) {
    return { action: "stop", topic: "" };
  }
  if (/^status$/i.test(trimmed)) {
    return { action: "status", topic: "" };
  }

  const approveMatch = /^approve(?=\s|$)(.*)$/i.exec(trimmed);
  if (approveMatch) {
    const rest = approveMatch[1]?.trim() ?? "";
    const tokens = rest ? rest.split(/\s+/) : [];
    let revision: number | undefined;
    let leafId: string | undefined;
    let sessionId: string | undefined;
    let noRun = false;
    let goal = false;

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token === "--no-run") {
        noRun = true;
        continue;
      }
      if (token === "--goal") {
        goal = true;
        continue;
      }
      if ((token === "--rev" || token === "-r") && tokens[i + 1]) {
        const parsed = Number(tokens[++i]);
        if (Number.isInteger(parsed) && parsed > 0) revision = parsed;
        continue;
      }
      if (token.startsWith("--rev=")) {
        const parsed = Number(token.slice("--rev=".length));
        if (Number.isInteger(parsed) && parsed > 0) revision = parsed;
        continue;
      }
      if (token === "--leaf" && tokens[i + 1]) {
        leafId = tokens[++i];
        continue;
      }
      if (token.startsWith("--leaf=")) {
        leafId = token.slice("--leaf=".length) || undefined;
        continue;
      }
      if (token === "--session" && tokens[i + 1]) {
        sessionId = tokens[++i];
        continue;
      }
      if (token.startsWith("--session=")) {
        sessionId = token.slice("--session=".length) || undefined;
      }
    }

    return {
      action: "approve",
      topic: "",
      ...(revision !== undefined ? { revision } : {}),
      ...(leafId ? { leafId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(noRun ? { noRun: true } : {}),
      ...(goal ? { goal: true } : {})
    };
  }

  return {
    action: "start",
    topic: trimmed
  };
}

export function reviewCommand(text: string): { argumentsStart: number } | undefined {
  const match = /^\s*\/review(?=\s|$)[ \t]?/.exec(text);
  return match ? { argumentsStart: match[0].length } : undefined;
}

export function reviewCommandPrompt(text: string): string | undefined {
  const command = reviewCommand(text);
  return command ? text.slice(command.argumentsStart).trim() : undefined;
}

export function skillCommand(text: string): { name: string; argumentsStart: number } | undefined {
  const match = /^\/skill:([^\s<>]+)(?: |$)/.exec(text);
  return match ? { name: match[1]!, argumentsStart: match[0].length } : undefined;
}

/** Match one or more leading `/skill:<name>` tokens in order (deduplicated). */
export function leadingSkillCommands(text: string): { names: string[]; argumentsStart: number } | undefined {
  const names: string[] = [];
  const seen = new Set<string>();
  let pos = 0;
  while (pos < text.length) {
    const rest = text.slice(pos);
    const match = /^\/skill:([^\s<>]+)(?:\s+|$)/.exec(rest);
    if (!match) break;
    const name = match[1]!;
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
    pos += match[0].length;
  }
  return names.length > 0 ? { names, argumentsStart: pos } : undefined;
}

const KNOWN_SKILL_COMBINABLE_PREFIX_RE =
  /^\s*\/(?:plan|review|goal|grill-me|team|agent|export|generate-image)(?=\s|$)/i;
const LEADING_SKILL_TOKEN_RE = /^\/skill:([A-Za-z0-9_.-]+)(?=$|[\s,;!?，。；！？、）)\]】])/;

/**
 * Extracts `/skill:<name>` invocations for server-side prompt dispatch:
 * - When a prompt carries a leading combinable workflow command (`/plan`, `/review`, `/goal`,
 *   `/grill-me`, `/team`, `/agent`, `/export`, `/generate-image`), ONLY consecutive `/skill:<name>`
 *   tokens immediately before and/or after the workflow command are extracted so flags and task
 *   prose (e.g. `/review --base main document that /skill:draft is deprecated`) are never mutated.
 * - For ordinary non-slash prompts, inline `/skill:<name>` mentions outside code spans and paths
 *   remain supported and hoisted cleanly.
 * - For non-combinable leading slash commands (e.g. `/fast`), returns empty.
 */
export function extractLeadingPromptSkills(
  text: string,
  accepts: (name: string, atEnd: boolean) => boolean
): { names: string[]; tokens: Array<{ name: string; start: number; end: number }> } {
  const seen = new Set<string>();
  const names: string[] = [];
  const tokens: Array<{ name: string; start: number; end: number }> = [];

  let pos = 0;
  const skipWs = () => {
    while (pos < text.length && /\s/.test(text[pos]!)) pos++;
  };
  const consumeSkills = () => {
    while (pos < text.length) {
      skipWs();
      const match = LEADING_SKILL_TOKEN_RE.exec(text.slice(pos));
      if (!match) break;
      const token = match[0]!;
      const name = match[1]!;
      const start = pos;
      const end = start + token.length;
      if (!accepts(name, end === text.length)) break;
      tokens.push({ name, start, end });
      if (!seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
      pos = end;
    }
  };

  consumeSkills();
  skipWs();
  const wfMatch = KNOWN_SKILL_COMBINABLE_PREFIX_RE.exec(text.slice(pos));
  if (wfMatch) {
    pos += wfMatch[0]!.length;
    consumeSkills();
    return { names, tokens };
  }
  if (/^\s*\/(?!skill:)\S/.test(text)) {
    return { names: [], tokens: [] };
  }
  return extractSkillInvocations(text, accepts);
}

/**
 * Match all advertised `/skill:<name>` tokens outside code spans and paths.
 * Returns BOTH deduplicated `names` (in order of first appearance) AND every matched span
 * in `tokens` (including duplicates) so callers removing tokens leave zero stray repeats behind.
 */
export function extractSkillInvocations(
  text: string,
  accepts: (name: string, atEnd: boolean) => boolean
): { names: string[]; tokens: Array<{ name: string; start: number; end: number }> } {
  if (/^\s*\/(?!skill:)\S/.test(text) && !KNOWN_SKILL_COMBINABLE_PREFIX_RE.test(text)) {
    return { names: [], tokens: [] };
  }
  let codeDelimiter = "";
  const seen = new Set<string>();
  const names: string[] = [];
  const tokens: Array<{ name: string; start: number; end: number }> = [];
  for (const match of text.matchAll(/`+|^ {0,3}~{3,}|\/skill:([A-Za-z0-9_.-]+)(?=$|[\s,;!?，。；！？、）)\]】])/gm)) {
    const [token, name] = match;
    const start = match.index;
    const end = start + token.length;
    if (!name) {
      if (!codeDelimiter) codeDelimiter = token.trimStart();
      else if (codeDelimiter === token.trimStart()) codeDelimiter = "";
    } else if (
      !codeDelimiter &&
      !/[A-Za-z0-9._~:/\\-]/.test(text[start - 1] ?? "") &&
      accepts(name, end === text.length)
    ) {
      tokens.push({ name, start, end });
      if (!seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
  }
  return { names, tokens };
}

/**
 * Match all advertised `/skill:<name>` tokens outside code spans and paths (deduplicated in order).
 * Allows combining skills with Pi Studio workflow commands (`/plan`, `/review`, `/goal`, `/grill-me`, `/team`, etc.).
 */
export function findAllSkillInvocations(
  text: string,
  accepts: (name: string, atEnd: boolean) => boolean
): Array<{ name: string; start: number; end: number }> {
  const { tokens } = extractSkillInvocations(text, accepts);
  const seen = new Set<string>();
  const unique: Array<{ name: string; start: number; end: number }> = [];
  for (const tok of tokens) {
    if (!seen.has(tok.name)) {
      seen.add(tok.name);
      unique.push(tok);
    }
  }
  return unique;
}

/** Match one advertised Skill outside code spans and paths. Other leading slash commands keep their own arguments. */
export function findSkillInvocation(text: string, accepts: (name: string, atEnd: boolean) => boolean) {
  return findAllSkillInvocations(text, accepts)[0];
}

export function removePromptToken(text: string, token: { start: number; end: number }) {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const remainder = !before || /\s$/.test(before) ? after.replace(/^[ \t]/, "") : after;
  return { body: before + remainder, caret: before.length };
}

export function removePromptTokens(
  text: string,
  tokens: ReadonlyArray<{ start: number; end: number }>
): string {
  if (tokens.length === 0) return text;
  const sorted = [...tokens].sort((a, b) => b.start - a.start);
  let cur = text;
  for (const tok of sorted) {
    cur = removePromptToken(cur, tok).body;
  }
  return cur;
}

/** Pi persists an expanded skill wrapper and appends the original arguments after a blank line. */
export function compactSkillPrompt(text: string): string {
  if (!text.startsWith("<skill name=")) return text;
  const blockRe =
    /^<skill name="([^"\s<>]+)" location="[^"\r\n]+">\r?\nReferences are relative to [^\r\n]+\.\r?\n\r?\n[\s\S]*?\r?\n<\/skill>(?:\r?\n\r?\n)?/;
  const names: string[] = [];
  let rest = text;
  while (rest.startsWith("<skill name=")) {
    const match = blockRe.exec(rest);
    if (!match) break;
    names.push(match[1]!);
    rest = rest.slice(match[0].length);
  }
  if (names.length === 0) return text;
  const args = rest.trim();
  const prefix = names.map((n) => `/skill:${n}`).join(" ");
  return args ? `${prefix} ${args}` : prefix;
}
