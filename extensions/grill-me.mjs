import { bindWorkflowSkills } from "./multi-skill.mjs";

export const GRILL_ME_COMMAND = "/grill-me";
export const GRILL_ME_IMAGE_PREFIX = "[grill-me]";

const GRILL_ME_RE = /^\s*(?:\/grill-me|\[grill-me\])(?=\s|$)[ \t]?/;

export const GRILL_ME_SYSTEM_DIRECTIVE = [
  "[Pi Studio · Grill-Me Structured Interview Mode]",
  "The user invoked /grill-me for an in-depth interactive design & requirements interview.",
  "Interview the user relentlessly about every meaningful aspect of their task until you reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions one by one.",
  "",
  "Mandatory rules for this interview:",
  "1. Ask ONE focused question at a time. Never dump a multi-question questionnaire at once.",
  "2. For every question, provide your recommended answer (`recommended: true` in ask_question).",
  "3. If a question can be answered by exploring the codebase, tools, or config files, explore first instead of asking the user.",
  "4. Prefer the `ask_question` tool (usually 1 question per call with 2-5 crisp options) so the user can choose interactively via the dialog. Only ask in plain text if `ask_question` is unavailable.",
  "5. Do NOT edit project files or execute mutating actions during the interview until all branches are clarified and the user explicitly confirms the agreed design/plan.",
  "6. If the user invoked /grill-me without specifying a topic, inspect brief context or ask one opening question about what they want to build or decide.",
  "7. Once all key branches are resolved, present a concise structured summary of the agreed decisions and ask for confirmation to execute."
].join("\n");

/**
 * Extracts the topic/arguments from a `/grill-me ...` or `[grill-me] ...` prompt.
 * Returns `undefined` if the text is not a grill-me invocation.
 */
export function extractGrillMePrompt(text) {
  if (typeof text !== "string") return undefined;
  const match = GRILL_ME_RE.exec(text);
  if (!match) return undefined;
  return text.slice(match[0].length).trim();
}

export default function (pi) {
  let pendingCommandTriggers = 0;

  pi.registerCommand("grill-me", {
    description: "深度需求访谈：逐分支提问与代码调研以厘清方案（配合 ask_question）",
    async handler(args, ctx) {
      const topic = typeof args === "string" ? args.trim() : "";
      const userPrompt = topic ? `${GRILL_ME_COMMAND} ${topic}` : GRILL_ME_COMMAND;
      pendingCommandTriggers++;
      bindWorkflowSkills(pi, userPrompt);
      // Do NOT await sendUserMessage inside command.handler — rpc-mode awaits handler before replying.
      void pi.sendUserMessage(
        userPrompt,
        ctx?.isIdle && !ctx.isIdle() ? { deliverAs: "followUp" } : undefined
      );
    }
  });

  pi.on("before_agent_start", (event) => {
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    const fromCommand = pendingCommandTriggers > 0;
    const fromPrefix = extractGrillMePrompt(promptText) !== undefined;
    if (!fromCommand && !fromPrefix) return undefined;
    if (fromCommand) pendingCommandTriggers = Math.max(0, pendingCommandTriggers - 1);
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    return {
      systemPrompt: current ? `${current}\n\n${GRILL_ME_SYSTEM_DIRECTIVE}` : GRILL_ME_SYSTEM_DIRECTIVE
    };
  });
}
