import {
  AGENT_COMMAND,
  EXPORT_COMMAND,
  GOAL_COMMAND,
  GRILL_ME_COMMAND,
  IMAGE_COMMAND,
  PLAN_COMMAND,
  REVIEW_COMMAND,
  TEAM_COMMAND,
  agentCommand,
  exportCommand,
  findSkillInvocation,
  goalCommand,
  grillMeCommand,
  imageCommand,
  planCommand,
  reviewCommand,
  teamCommand
} from "../../../src/shared/prompt-invocations";

/**
 * Built-in Pi interactive TUI commands documented in docs/slash-commands.md and docs/rpc-commands.md:
 * These are NOT included in RPC `get_commands` and do not execute via RPC `prompt`.
 */
export const TUI_ONLY_COMMANDS = new Set([
  "settings",
  "hotkeys",
  "resume",
  "login",
  "logout",
  "trust",
  "mcp",
  "reload",
  "share",
  "bug",
  "quit",
  "scoped-models",
  "llama",
  "changelog",
  "copy",
  "export",
  "import",
  "new",
  "model",
  "thinking",
  "name",
  "session",
  "compact",
  "clone"
]);

export interface SlashTriggerMatch {
  /** Index of the `/` character in `text` */
  start: number;
  /** Caret end offset in `text` */
  end: number;
  /** Characters typed after `/` up to `cursorPos` */
  query: string;
}

const SLASH_QUERY_CHAR_RE = /[A-Za-z0-9.:_-]/;
const ASCII_PATH_OR_URL_CHAR_RE = /[A-Za-z0-9._~:/\\-]/;

/**
 * Finds an active `/query` slash-command trigger ending at `cursorPos`.
 * Works anywhere in the editor (start of text, after whitespace/newline, or after CJK text like `"额/"`)
 * while avoiding false triggers inside URLs (`https://...`) or ASCII paths (`src/app.ts`, `./run.sh`).
 */
export function findSlashTrigger(text: string, cursorPos: number): SlashTriggerMatch | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  let i = safeCursor;
  while (i > 0 && SLASH_QUERY_CHAR_RE.test(text[i - 1]!)) {
    i--;
  }
  const slashIdx = i - 1;
  if (slashIdx < 0 || text[slashIdx] !== "/") {
    return null;
  }

  if (slashIdx > 0) {
    const prevChar = text[slashIdx - 1]!;
    if (ASCII_PATH_OR_URL_CHAR_RE.test(prevChar)) {
      return null;
    }
  }

  return {
    start: slashIdx,
    end: safeCursor,
    query: text.slice(i, safeCursor)
  };
}

/**
 * Replaces the matched `/query` token cleanly with `/${commandName}` + space while keeping surrounding text.
 */
export function applySlashCommand(
  text: string,
  match: SlashTriggerMatch,
  commandName: string
): { text: string; cursorPos: number } {
  const before = text.slice(0, match.start);
  const after = text.slice(match.end);
  const needsSpace = !after || !/^\s/.test(after);
  const inserted = `/${commandName}${needsSpace ? " " : ""}`;
  return {
    text: `${before}${inserted}${after}`,
    cursorPos: before.length + inserted.length
  };
}

export type ComposerTag =
  | { kind: "image" }
  | { kind: "grill-me" }
  | { kind: "goal" }
  | { kind: "plan" }
  | { kind: "review" }
  | { kind: "export" }
  | { kind: "agent" }
  | { kind: "team" }
  | { kind: "skill"; name: string };
export type ComposerPrompt = readonly (string | ComposerTag)[];
export interface PromptRange {
  start: number;
  end: number;
}

// Count an inline tag as one editing position, regardless of its label or command name.
export function editorPromptText(prompt: ComposerPrompt): string {
  return prompt.map((part) => typeof part === "string" ? part : " ").join("");
}

export function slicePrompt(prompt: ComposerPrompt, start = 0, end = Infinity): ComposerPrompt {
  if (end <= start) return [];
  const slice: Array<ComposerPrompt[number]> = [];
  let offset = 0;
  for (const part of prompt) {
    const next = offset + (typeof part === "string" ? part.length : 1);
    if (end <= offset) break;
    if (start < next) {
      if (typeof part !== "string") slice.push(part);
      else if (part.length) slice.push(part.slice(Math.max(0, start - offset), end - offset));
    }
    offset = next;
  }
  return slice;
}

export function replacePrompt(prompt: ComposerPrompt, { start, end }: PromptRange, text: string): ComposerPrompt {
  return [...slicePrompt(prompt, 0, start), ...(text ? [text] : []), ...slicePrompt(prompt, end)];
}

export function insertPromptTag(prompt: ComposerPrompt, { start, end }: PromptRange, tag: ComposerTag, caret = end) {
  const keep = (parts: ComposerPrompt) =>
    parts.filter((part) => {
      if (typeof part === "string") return true;
      if (tag.kind === "skill") {
        // Allow multiple distinct skills simultaneously while deduplicating the same skill name.
        return part.kind !== "skill" || part.name !== tag.name;
      }
      return part.kind !== tag.kind;
    });
  const before = keep(slicePrompt(prompt, 0, start));
  const after = keep(slicePrompt(prompt, end));
  const caretPrefix = caret < start ? keep(slicePrompt(prompt, 0, caret)) :
    [...before, tag, ...keep(slicePrompt(prompt, end, Math.max(end, caret)))];
  return { prompt: [...before, tag, ...after], caret: editorPromptText(caretPrefix).length };
}

export function recognizePromptTags(prompt: ComposerPrompt, caret: number, skills: ReadonlySet<string>) {
  const addImage = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!imageCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(IMAGE_COMMAND);
    return insertPromptTag(next, { start, end: start + IMAGE_COMMAND.length }, { kind: "image" }, offset);
  };
  const addGrillMe = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!grillMeCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(GRILL_ME_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + GRILL_ME_COMMAND.length }, { kind: "grill-me" }, offset);
  };
  const addGoal = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!goalCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(GOAL_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + GOAL_COMMAND.length }, { kind: "goal" }, offset);
  };
  const addPlan = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!planCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(PLAN_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + PLAN_COMMAND.length }, { kind: "plan" }, offset);
  };
  const addReview = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!reviewCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(REVIEW_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + REVIEW_COMMAND.length }, { kind: "review" }, offset);
  };
  const addExport = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!exportCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(EXPORT_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + EXPORT_COMMAND.length }, { kind: "export" }, offset);
  };
  const addAgent = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!agentCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(AGENT_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + AGENT_COMMAND.length }, { kind: "agent" }, offset);
  };
  const addTeam = (next: ComposerPrompt, offset: number) => {
    const text = editorPromptText(next);
    if (!teamCommand(text)) return { prompt: next, caret: offset };
    const start = text.indexOf(TEAM_COMMAND);
    if (start < 0) return { prompt: next, caret: offset };
    return insertPromptTag(next, { start, end: start + TEAM_COMMAND.length }, { kind: "team" }, offset);
  };
  const image = addImage(prompt, caret);
  const grilled = addGrillMe(image.prompt, image.caret);
  const goaled = addGoal(grilled.prompt, grilled.caret);
  const planned = addPlan(goaled.prompt, goaled.caret);
  const reviewed = addReview(planned.prompt, planned.caret);
  const exported = addExport(reviewed.prompt, reviewed.caret);
  const agented = addAgent(exported.prompt, exported.caret);
  let current = addTeam(agented.prompt, agented.caret);
  let matchedAnySkill = false;
  for (let guard = 0; guard < 16; guard++) {
    const skill = findSkillInvocation(editorPromptText(current.prompt), (name, atEnd) => skills.has(name) &&
      (!atEnd || ![...skills].some((other) => other !== name && other.startsWith(name))));
    if (!skill) break;
    matchedAnySkill = true;
    current = insertPromptTag(current.prompt, skill, { kind: "skill", name: skill.name }, current.caret);
  }
  if (!matchedAnySkill) return current;
  if (agented.prompt !== prompt) return current;
  const reImage = addImage(current.prompt, current.caret);
  const reGrill = addGrillMe(reImage.prompt, reImage.caret);
  const reGoal = addGoal(reGrill.prompt, reGrill.caret);
  const rePlan = addPlan(reGoal.prompt, reGoal.caret);
  const reReview = addReview(rePlan.prompt, rePlan.caret);
  const reExport = addExport(reReview.prompt, reReview.caret);
  const reAgent = addAgent(reExport.prompt, reExport.caret);
  return addTeam(reAgent.prompt, reAgent.caret);
}

export function promptCommand(tag: ComposerTag): string {
  if (tag.kind === "image") return IMAGE_COMMAND;
  if (tag.kind === "grill-me") return GRILL_ME_COMMAND;
  if (tag.kind === "goal") return GOAL_COMMAND;
  if (tag.kind === "plan") return PLAN_COMMAND;
  if (tag.kind === "review") return REVIEW_COMMAND;
  if (tag.kind === "export") return EXPORT_COMMAND;
  if (tag.kind === "agent") return AGENT_COMMAND;
  if (tag.kind === "team") return TEAM_COMMAND;
  return `/skill:${tag.name}`;
}

export function describePrompt(prompt: ComposerPrompt) {
  let image = false;
  let grillMe = false;
  let goal = false;
  let plan = false;
  let review = false;
  let exportMode = false;
  let agent = false;
  let team = false;
  const skills: string[] = [];
  let body = "";
  let followsTag = false;
  for (const part of prompt) {
    if (typeof part === "string") {
      body += followsTag && /\s$/.test(body) ? part.replace(/^[ \t]/, "") : part;
      followsTag = false;
    } else {
      if (part.kind === "image") image = true;
      else if (part.kind === "grill-me") grillMe = true;
      else if (part.kind === "goal") goal = true;
      else if (part.kind === "plan") plan = true;
      else if (part.kind === "review") review = true;
      else if (part.kind === "export") exportMode = true;
      else if (part.kind === "agent") agent = true;
      else if (part.kind === "team") team = true;
      else if (!skills.includes(part.name)) skills.push(part.name);
      followsTag = true;
    }
  }
  const skill = skills[0];
  return { image, grillMe, goal, plan, review, exportMode, agent, team, skill, skills, body };
}

export function promptMessage(prompt: ComposerPrompt): string {
  const { image, grillMe, goal, plan, review, exportMode, agent, team, skills, body } = describePrompt(prompt);
  if (!image && !grillMe && !goal && !plan && !review && !exportMode && !agent && !team && skills.length === 0) return body;
  return [
    image ? IMAGE_COMMAND : "",
    grillMe ? GRILL_ME_COMMAND : "",
    goal ? GOAL_COMMAND : "",
    plan ? PLAN_COMMAND : "",
    review ? REVIEW_COMMAND : "",
    exportMode ? EXPORT_COMMAND : "",
    agent ? AGENT_COMMAND : "",
    team ? TEAM_COMMAND : "",
    ...skills.map((name) => `/skill:${name}`),
    body.trim()
  ]
    .filter(Boolean)
    .join(" ");
}

export function detectTuiOnlyCommand(
  inputText: string,
  availableCommandNames?: Iterable<string>
): string | null {
  const trimmed = inputText.trim();
  if (!trimmed.startsWith("/")) return null;
  const name = trimmed.slice(1).split(/\s+/)[0]?.toLowerCase() || "";
  if (!name || !TUI_ONLY_COMMANDS.has(name)) return null;
  if (availableCommandNames) {
    for (const cmd of availableCommandNames) {
      if (cmd.toLowerCase() === name) return null;
    }
  }
  return name;
}
