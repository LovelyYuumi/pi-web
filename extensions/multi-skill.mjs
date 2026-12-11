import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { getSharedExtensionBus } from "./permission-guard.mjs";

export const STAGE_SKILLS_COMMAND = "pi-studio-stage-skills";
export const WORKFLOW_SKILLS_ENTRY = "pi-studio:workflow-skills";
const BIND_WORKFLOW_SKILLS_EVENT = "pi-studio:bind-workflow-skills";

const MAX_SKILL_BYTES = 128 * 1024;
const MAX_STAGED_SKILLS = 16;
const MAX_BOUND_QUEUE = 16;
const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;
const LEADING_SKILL_RE = /^\/skill:([A-Za-z0-9_.-]+)(?=$|\s)/;

export function stripSkillFrontmatter(raw) {
  return String(raw || "").replace(FRONTMATTER_RE, "").trim();
}

/**
 * Extracts ONLY consecutive leading `/skill:<name>` tokens at the start of user input.
 * Never scans prose or expanded `<skill>...</skill>` bodies, preventing documentation
 * mentions of `/skill:other` from accidentally activating unselected skills.
 */
export function extractLeadingSkillInvocations(inputText) {
  if (typeof inputText !== "string") return { names: [], rest: "" };
  let pos = 0;
  const names = [];
  const seen = new Set();
  while (pos < inputText.length) {
    while (pos < inputText.length && /\s/.test(inputText[pos])) pos++;
    const match = LEADING_SKILL_RE.exec(inputText.slice(pos));
    if (!match) break;
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
    pos += match[0].length;
  }
  return { names, rest: inputText.slice(pos).trim() };
}

export function formatExpandedSkillBlock(name, filePath, rawContent) {
  const body = stripSkillFrontmatter(rawContent);
  if (!body) return "";
  return `<skill name="${name}" location="${filePath}">\nReferences are relative to ${dirname(filePath)}.\n\n${body}\n</skill>`;
}

/**
 * Called synchronously by Pi Studio workflow commands (`/plan`, `/review`, `/goal`, `/grill-me`,
 * `/agent`, `/team`, `/export`) right before `pi.sendUserMessage(userPrompt)` so staged skills
 * bind strictly to that accepted workflow prompt and never leak from rejected or queued commands.
 */
export function bindWorkflowSkills(pi, prompt) {
  if (typeof prompt !== "string" || !prompt) return;
  getSharedExtensionBus(pi)?.emit(BIND_WORKFLOW_SKILLS_EVENT, { prompt });
}

function sanitizeSkillNames(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean || !/^[A-Za-z0-9_.-]+$/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_STAGED_SKILLS) break;
  }
  return out;
}

function resolveSkillPathMap(pi) {
  const commands = typeof pi?.getCommands === "function" ? pi.getCommands() : [];
  const map = new Map();
  for (const cmd of commands) {
    if (cmd?.source !== "skill" || typeof cmd?.name !== "string" || !cmd.name.startsWith("skill:")) continue;
    const skillName = cmd.name.slice("skill:".length);
    const filePath =
      typeof cmd?.sourceInfo?.path === "string"
        ? cmd.sourceInfo.path
        : typeof cmd?.path === "string"
          ? cmd.path
          : "";
    if (skillName && filePath && !map.has(skillName)) {
      map.set(skillName, filePath);
    }
  }
  return map;
}

function expandSkillNamesToBlocks(names, skillPathByName) {
  const blocks = [];
  for (const name of names) {
    const filePath = skillPathByName.get(name);
    if (!filePath) continue;
    try {
      const raw = readFileSync(filePath, "utf8");
      if (Buffer.byteLength(raw, "utf8") > MAX_SKILL_BYTES) continue;
      const block = formatExpandedSkillBlock(name, filePath, raw);
      if (block) blocks.push(block);
    } catch {
      // Ignore unreadable skill file and let Pi continue gracefully.
    }
  }
  return blocks;
}

export default function (pi) {
  /** Pending staging slot armed ONLY for the immediately following workflow command handler. */
  let pendingStage = null;
  /** Prompt-bound workflow skills queued until their exact generated prompt starts. */
  const boundQueue = [];

  const pushBound = (entry) => {
    boundQueue.push(entry);
    if (boundQueue.length > MAX_BOUND_QUEUE) {
      boundQueue.splice(0, boundQueue.length - MAX_BOUND_QUEUE);
    }
  };

  const bus = getSharedExtensionBus(pi);
  bus?.on?.(BIND_WORKFLOW_SKILLS_EVENT, (payload) => {
    const prompt = typeof payload?.prompt === "string" ? payload.prompt : "";
    if (!prompt || !pendingStage || pendingStage.skills.length === 0) return;
    const claimed = pendingStage;
    pendingStage = null;
    pushBound({ id: claimed.id, prompt, skills: claimed.skills });
  });

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand(STAGE_SKILLS_COMMAND, {
      description: "Internal Pi Studio multi-skill staging command",
      handler(args) {
        if (typeof args !== "string" || !args.trim()) {
          pendingStage = null;
          return;
        }
        try {
          const parsed = JSON.parse(args);
          if (Array.isArray(parsed)) {
            const skills = sanitizeSkillNames(parsed);
            pendingStage = skills.length > 0 ? { id: "", skills } : null;
            return;
          }
          if (!parsed || typeof parsed !== "object") {
            pendingStage = null;
            return;
          }
          const action = typeof parsed.action === "string" ? parsed.action : "";
          const id = typeof parsed.id === "string" ? parsed.id : "";
          if (action === "stage") {
            const skills = sanitizeSkillNames(parsed.skills);
            pendingStage = skills.length > 0 ? { id, skills } : null;
          } else if (action === "bind") {
            const skills = sanitizeSkillNames(parsed.skills);
            const prompt = typeof parsed.prompt === "string" ? parsed.prompt : "";
            if (skills.length > 0 && prompt) {
              pushBound({ id, prompt, skills });
            }
          } else if (action === "cancel") {
            if (!id || pendingStage?.id === id) {
              pendingStage = null;
            }
            if (parsed.cancelBound === true && id) {
              for (let i = boundQueue.length - 1; i >= 0; i--) {
                if (boundQueue[i].id === id) boundQueue.splice(i, 1);
              }
            }
          } else {
            pendingStage = null;
          }
        } catch {
          pendingStage = null;
        }
      }
    });
  }

  // Runs before Pi's single-skill expander on prompt(), steer(), AND followUp()!
  pi.on("input", (event) => {
    const text = typeof event?.text === "string" ? event.text : "";
    if (!text.includes("/skill:")) return { action: "continue" };
    const { names, rest } = extractLeadingSkillInvocations(text);
    // Let Pi 1.9's built-in expander handle single leading /skill: natively.
    if (names.length < 2) return { action: "continue" };

    const skillPathByName = resolveSkillPathMap(pi);
    const knownNames = names.filter((n) => skillPathByName.has(n));
    if (knownNames.length < 2) return { action: "continue" };

    const blocks = expandSkillNamesToBlocks(knownNames, skillPathByName);
    if (blocks.length < 2) return { action: "continue" };

    const unknownPrefix = names
      .filter((n) => !skillPathByName.has(n))
      .map((n) => `/skill:${n}`)
      .join(" ");
    const trailing = [unknownPrefix, rest].filter(Boolean).join(" ").trim();
    const expanded = trailing ? `${blocks.join("\n\n")}\n\n${trailing}` : blocks.join("\n\n");
    return {
      action: "transform",
      text: expanded,
      ...(event?.images ? { images: event.images } : {})
    };
  });

  // Consumes ONLY skills explicitly bound to this exact generated workflow prompt.
  // Never consumes unbound/rejected command staging and never scans prompt or skill bodies.
  pi.on("before_agent_start", (event) => {
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    if (!promptText || boundQueue.length === 0) return;

    const matchIndex = boundQueue.findIndex((entry) => entry.prompt === promptText);
    if (matchIndex < 0) return;
    const [matched] = boundQueue.splice(matchIndex, 1);
    const names = matched?.skills ?? [];
    if (names.length === 0) return;

    const skillPathByName = resolveSkillPathMap(pi);
    const blocks = expandSkillNamesToBlocks(names, skillPathByName);
    if (blocks.length === 0) return;

    // Persist the invoked workflow skill names alongside the branch so reload restores their badges.
    pi.appendEntry?.(WORKFLOW_SKILLS_ENTRY, { version: 1, skills: names });

    const header =
      "[Pi Studio · Additional Invoked Skills]\nThe user explicitly selected the following skills for this workflow turn. Follow their instructions alongside the workflow command:";
    const addition = `${header}\n\n${blocks.join("\n\n")}`;
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    return {
      systemPrompt: current ? `${current}\n\n${addition}` : addition
    };
  });
}
