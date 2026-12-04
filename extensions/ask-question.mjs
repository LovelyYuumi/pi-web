export const ASK_QUESTION_PROTOCOL_PREFIX = "__PI_STUDIO_ASK_QUESTION_V1__:";
export const MAX_ASK_QUESTION_RESPONSE_BYTES = 64 * 1024;

const MAX_QUESTIONS = 6;
const MAX_OPTIONS = 12;
const CUSTOM_DUPLICATE_RE = /^(?:other|other\s*\(.*\)|custom|其他|其他[（(].*[)）]|自定义输入)$/i;

function clipText(value, maxLen) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

/**
 * Normalize raw `ask_question` tool parameters (including camelCase/snake_case aliases
 * and string options) into a canonical payload safe for RPC transport and UI rendering.
 */
export function normalizeAskQuestionParams(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rawList = Array.isArray(raw.questions) ? raw.questions : [];
  if (rawList.length === 0) return null;

  const usedIds = new Set();
  const questions = [];

  for (let qi = 0; qi < rawList.length && questions.length < MAX_QUESTIONS; qi++) {
    const item = rawList[qi];
    if (!item || typeof item !== "object") continue;
    const questionText = clipText(item.question, 600);
    if (!questionText) continue;

    const multiSelect = Boolean(
      item.multiSelect ?? item.isMultiSelect ?? item.is_multi_select
    );
    const allowCustom = item.allowCustom !== false;
    const header = clipText(item.header, 48) || undefined;

    const rawOpts = Array.isArray(item.options) ? item.options : [];
    const seenLabels = new Set();
    const options = [];

    for (const rawOpt of rawOpts) {
      if (options.length >= MAX_OPTIONS) break;
      let label = "";
      let description;
      let recommended = false;
      if (typeof rawOpt === "string") {
        label = clipText(rawOpt, 140);
      } else if (rawOpt && typeof rawOpt === "object") {
        label = clipText(rawOpt.label ?? rawOpt.title ?? rawOpt.value, 140);
        description = clipText(rawOpt.description ?? rawOpt.detail, 280) || undefined;
        recommended = Boolean(rawOpt.recommended);
      }
      if (!label) continue;
      if (allowCustom && CUSTOM_DUPLICATE_RE.test(label)) continue;
      if (seenLabels.has(label)) continue;
      seenLabels.add(label);
      options.push({
        label,
        ...(description ? { description } : {}),
        ...(recommended ? { recommended: true } : {})
      });
    }

    if (options.length === 0 && !allowCustom) continue;

    let id = clipText(item.id, 64) || `q${questions.length + 1}`;
    while (usedIds.has(id)) {
      id = `${id}_${questions.length + 1}`;
    }
    usedIds.add(id);

    questions.push({
      id,
      ...(header ? { header } : {}),
      question: questionText,
      multiSelect,
      allowCustom,
      options
    });
  }

  if (questions.length === 0) return null;

  const title =
    clipText(raw.title, 120) ||
    questions[0]?.header ||
    "请确认选择";

  return { title, questions };
}

/** Decode the hidden protocol prefix carried in Pi's `input()` placeholder when running inside Pi Studio. */
export function parseAskQuestionProtocol(placeholder) {
  if (typeof placeholder !== "string" || !placeholder.startsWith(ASK_QUESTION_PROTOCOL_PREFIX)) {
    return null;
  }
  const jsonText = placeholder.slice(ASK_QUESTION_PROTOCOL_PREFIX.length);
  try {
    const parsed = JSON.parse(jsonText);
    return normalizeAskQuestionParams(parsed);
  } catch {
    return null;
  }
}

/** Validate and normalize structured browser/TUI answers against the original questions. */
export function normalizeAskQuestionAnswers(questions, rawAnswers) {
  if (!Array.isArray(questions) || !Array.isArray(rawAnswers)) return null;
  const byId = new Map();
  for (const ans of rawAnswers) {
    if (!ans || typeof ans !== "object") continue;
    const id = clipText(ans.id, 64);
    if (id && !byId.has(id)) byId.set(id, ans);
  }

  const normalized = [];
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const candidate = byId.get(q.id) ?? rawAnswers[i];
    if (!candidate || typeof candidate !== "object") return null;

    const validLabels = new Set(q.options.map((o) => o.label));
    const rawSelected = Array.isArray(candidate.selected) ? candidate.selected : [];
    const selected = [];
    for (const s of rawSelected) {
      if (typeof s !== "string") continue;
      if (!validLabels.has(s) || selected.includes(s)) continue;
      selected.push(s);
      if (!q.multiSelect) break;
    }

    const customText = q.allowCustom !== false ? clipText(candidate.customText, 2000) : "";
    if (!q.multiSelect && customText && selected.length > 0) {
      // Single-choice custom answer supersedes preset selection
      selected.length = 0;
    }
    if (selected.length === 0 && !customText) return null;

    normalized.push({
      id: q.id,
      question: q.question,
      selected,
      ...(customText ? { customText } : {})
    });
  }

  return normalized;
}

/** Parse and validate JSON payload submitted via `extension_ui_response.value`. */
export function parseAskQuestionResponseValue(questions, rawValue) {
  if (typeof rawValue !== "string") return null;
  if (Buffer.byteLength(rawValue, "utf8") > MAX_ASK_QUESTION_RESPONSE_BYTES) return null;
  try {
    const parsed = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== "object") return null;
    const answers = normalizeAskQuestionAnswers(questions, parsed.answers);
    if (!answers) return null;
    return { answers };
  } catch {
    return null;
  }
}

/** Format user choices (or cancellation) into concise text for the LLM tool result. */
export function formatAskQuestionResult(payload, answers, cancelled = false) {
  if (cancelled) {
    return "User dismissed ask_question without answering. Ask in plain text or adjust your plan without assuming unconfirmed preferences.";
  }
  const lines = ["User responses to ask_question:"];
  for (const ans of answers) {
    const parts = [...ans.selected];
    if (ans.customText) parts.push(`Other: ${JSON.stringify(ans.customText)}`);
    lines.push(`- [${ans.id}] ${ans.question} -> ${parts.join(", ") || "(none)"}`);
  }
  return lines.join("\n");
}

const ASK_QUESTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: {
      type: "string",
      description: "Optional concise heading for the question dialog."
    },
    questions: {
      type: "array",
      minItems: 1,
      maxItems: 6,
      description: "1 to 6 questions to ask the user.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          id: { type: "string", description: "Optional question identifier." },
          header: { type: "string", description: "Optional short badge/category label." },
          question: { type: "string", description: "Clear, specific question prompt." },
          multiSelect: {
            type: "boolean",
            description: "Set true to allow selecting multiple options; false/omitted for single selection."
          },
          allowCustom: {
            type: "boolean",
            description: "Allow a custom free-text 'Other' answer in addition to listed choices (defaults to true)."
          },
          options: {
            type: "array",
            minItems: 1,
            maxItems: 12,
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                label: { type: "string", description: "Concise option label shown to the user." },
                description: { type: "string", description: "Optional trade-off or clarifying note." },
                recommended: { type: "boolean", description: "Mark true on the recommended default option." }
              },
              required: ["label"]
            }
          }
        },
        required: ["question", "options"]
      }
    }
  },
  required: ["questions"]
};

export default function (pi) {
  pi.registerTool({
    name: "ask_question",
    label: "Ask User Question",
    description:
      "Ask the user structured single-select or multi-select clarification questions with an optional custom answer before proceeding. " +
      "Use when requirements are ambiguous or multiple distinct approaches/options need user confirmation.",
    promptSnippet: "Ask the user single-select or multi-select clarification questions via an interactive dialog",
    promptGuidelines: [
      "Use ask_question when a task has meaningful ambiguity, architectural trade-offs, or user preferences where structured choices speed up alignment.",
      "Do not ask trivial yes/no questions with ask_question if brief inline text suffices, and do not add a duplicate 'Other' option because the UI already provides one when allowCustom is enabled."
    ],
    parameters: ASK_QUESTION_SCHEMA,
    async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
      const normalized = normalizeAskQuestionParams(rawParams);
      if (!normalized) {
        return {
          isError: true,
          content: [{ type: "text", text: "ask_question requires 1 to 6 valid questions with at least one option each." }]
        };
      }
      if (!ctx?.hasUI || !ctx.ui) {
        return {
          isError: true,
          content: [{ type: "text", text: "Interactive UI is unavailable in this session. Ask the user in plain text instead." }]
        };
      }

      if (process.env.PI_STUDIO_ASK_QUESTION === "1") {
        const encoded = `${ASK_QUESTION_PROTOCOL_PREFIX}${JSON.stringify(normalized)}`;
        const rawResponse = await ctx.ui.input(normalized.title, encoded, { signal });
        if (rawResponse === undefined) {
          return {
            content: [{ type: "text", text: formatAskQuestionResult(normalized, [], true) }],
            details: { askQuestion: { ...normalized, answers: [], cancelled: true } }
          };
        }
        const parsed = parseAskQuestionResponseValue(normalized.questions, rawResponse);
        if (!parsed) {
          return {
            isError: true,
            content: [{ type: "text", text: "Received invalid answer payload from interactive UI." }],
            details: { askQuestion: { ...normalized, answers: [], cancelled: true } }
          };
        }
        return {
          content: [{ type: "text", text: formatAskQuestionResult(normalized, parsed.answers, false) }],
          details: { askQuestion: { ...normalized, answers: parsed.answers, cancelled: false } }
        };
      }

      // Interactive TUI fallback when running outside Pi Studio's rich web UI.
      const answers = [];
      for (const q of normalized.questions) {
        const optionLabels = q.options.map((o) =>
          o.recommended ? `${o.label} (推荐)` : o.label
        );
        const OTHER_TUI = "其他（自定义输入）";
        if (q.allowCustom !== false) optionLabels.push(OTHER_TUI);

        const picked = await ctx.ui.select(q.question, optionLabels, { signal });
        if (picked === undefined) {
          return {
            content: [{ type: "text", text: formatAskQuestionResult(normalized, [], true) }],
            details: { askQuestion: { ...normalized, answers: [], cancelled: true } }
          };
        }
        if (picked === OTHER_TUI) {
          const custom = await ctx.ui.input(q.question, "请输入自定义回答", { signal });
          if (custom === undefined || !custom.trim()) {
            return {
              content: [{ type: "text", text: formatAskQuestionResult(normalized, [], true) }],
              details: { askQuestion: { ...normalized, answers: [], cancelled: true } }
            };
          }
          answers.push({ id: q.id, question: q.question, selected: [], customText: custom.trim() });
        } else {
          const idx = optionLabels.indexOf(picked);
          const label = idx >= 0 && q.options[idx] ? q.options[idx].label : picked;
          answers.push({ id: q.id, question: q.question, selected: [label] });
        }
      }

      return {
        content: [{ type: "text", text: formatAskQuestionResult(normalized, answers, false) }],
        details: { askQuestion: { ...normalized, answers, cancelled: false } }
      };
    }
  });
}
