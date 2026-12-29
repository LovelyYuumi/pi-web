import { getSharedExtensionBus } from "./permission-guard.mjs";

export const TODO_STATUS_KEY = "pi-studio-todo";
export const TODO_STATE_CUSTOM_TYPE = "pi-studio-todo-steps";
export const TODO_SEED_EVENT = "pi-studio:todo-seed";
export const TODO_MAX_STEPS = 12;

export const TODO_STEP_STATUSES = ["pending", "in_progress", "done", "blocked", "skipped"];
const VALID_STATUS_SET = new Set(TODO_STEP_STATUSES);

const UPDATE_STEPS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: {
      type: "string",
      description: "Optional concise checklist title (2-8 words) summarizing the active multi-step task."
    },
    steps: {
      type: "array",
      maxItems: TODO_MAX_STEPS,
      description:
        "Full ordered checklist (3-12 distinct steps; pass an empty array to clear). Each call replaces the previous list.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: {
            type: "string",
            minLength: 1,
            description: "Short imperative step title (2-10 words) in the user's language."
          },
          status: {
            type: "string",
            enum: TODO_STEP_STATUSES,
            description: "Current state of the step."
          }
        },
        required: ["title", "status"]
      }
    }
  },
  required: ["steps"]
};

export function createEmptyTodoState() {
  return {
    title: "",
    steps: [],
    revision: 0,
    source: "tool",
    updatedAt: 0
  };
}

export function normalizeTodoSteps(rawSteps) {
  if (!Array.isArray(rawSteps)) return [];
  const out = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== "object") continue;
    const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim().slice(0, 140) : "";
    if (!title) continue;
    const rawStatus = typeof item.status === "string" ? item.status.trim() : "pending";
    const status = VALID_STATUS_SET.has(rawStatus) ? rawStatus : "pending";
    out.push({ title, status });
    if (out.length >= TODO_MAX_STEPS) break;
  }
  return out;
}

export function summarizeTodoState(state) {
  const steps = Array.isArray(state?.steps) ? state.steps : [];
  let done = 0;
  let inProgress = 0;
  let blocked = 0;
  let skipped = 0;
  let activeTitle = "";
  for (const step of steps) {
    if (step.status === "done") done++;
    else if (step.status === "in_progress") {
      inProgress++;
      if (!activeTitle) activeTitle = step.title;
    } else if (step.status === "blocked") {
      blocked++;
      if (!activeTitle) activeTitle = step.title;
    } else if (step.status === "skipped") {
      skipped++;
    }
  }
  const total = steps.length;
  const completed = done + skipped;
  const allFinished = total > 0 && completed === total;
  return { total, done, completed, inProgress, blocked, skipped, allFinished, activeTitle };
}

function formatReceipt(state) {
  const summary = summarizeTodoState(state);
  if (summary.total === 0) {
    return "Checklist cleared.";
  }
  const lines = [];
  if (summary.allFinished) {
    lines.push(`Checklist completed (${summary.done}/${summary.total} done).`);
  } else if (summary.activeTitle) {
    lines.push(`Checklist updated (${summary.done}/${summary.total} done, active: ${summary.activeTitle}).`);
  } else {
    lines.push(`Checklist updated (${summary.done}/${summary.total} done).`);
  }
  for (let i = 0; i < state.steps.length; i++) {
    const step = state.steps[i];
    const mark =
      step.status === "done"
        ? "[x]"
        : step.status === "in_progress"
          ? "[>]"
          : step.status === "blocked"
            ? "[!]"
            : step.status === "skipped"
              ? "[-]"
              : "[ ]";
    lines.push(`${i + 1}. ${mark} ${step.title}`);
  }
  return lines.join("\n");
}

export default function (pi) {
  let state = createEmptyTodoState();
  const bus = getSharedExtensionBus(pi);

  const publishStatus = (ctx) => {
    ctx?.ui?.setStatus?.(
      TODO_STATUS_KEY,
      state.steps.length > 0 ? JSON.stringify(state) : undefined
    );
  };

  const commitState = (nextSteps, options, ctx) => {
    const cleanTitle =
      typeof options?.title === "string"
        ? options.title.replace(/\s+/g, " ").trim().slice(0, 120)
        : nextSteps.length > 0
          ? state.title
          : "";
    state = {
      title: cleanTitle,
      steps: nextSteps,
      revision: state.revision + 1,
      source: options?.source === "plan" ? "plan" : "tool",
      updatedAt: Date.now()
    };
    pi.appendEntry(TODO_STATE_CUSTOM_TYPE, { ...state });
    publishStatus(ctx);
    return state;
  };

  const restoreFromBranch = (ctx) => {
    const entries = ctx?.sessionManager?.getBranch?.() ?? [];
    let restored = createEmptyTodoState();
    for (const entry of entries) {
      if (
        entry?.type === "custom" &&
        entry.customType === TODO_STATE_CUSTOM_TYPE &&
        entry.data &&
        typeof entry.data === "object"
      ) {
        const steps = normalizeTodoSteps(entry.data.steps);
        restored = {
          title: typeof entry.data.title === "string" ? entry.data.title : "",
          steps,
          revision: typeof entry.data.revision === "number" ? entry.data.revision : restored.revision + 1,
          source: entry.data.source === "plan" ? "plan" : "tool",
          updatedAt: typeof entry.data.updatedAt === "number" ? entry.data.updatedAt : 0
        };
      }
    }
    state = restored;
    publishStatus(ctx);
  };

  pi.on("session_start", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_switch", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_tree", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_fork", (_event, ctx) => restoreFromBranch(ctx));

  bus?.on?.(TODO_SEED_EVENT, (payload) => {
    if (!payload || typeof payload !== "object") return;
    const steps = normalizeTodoSteps(payload.steps);
    if (!steps.length) return;
    commitState(steps, { title: payload.title, source: "plan" }, payload.ctx);
  });

  pi.registerTool({
    name: "update_steps",
    label: "Update Steps",
    description:
      "Show and update a live task checklist above the user's composer for multi-step work (3-12 distinct ordered steps). " +
      "Skip for simple 1-2 step replies or pure Q&A. " +
      "Always send the full ordered list: mark active step(s) as `in_progress`, completed steps as `done`, remaining steps as `pending`, " +
      "or use `blocked`/`skipped` when appropriate. Update as you move to each next step, and call once more when all steps are done.",
    parameters: UPDATE_STEPS_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const rawSteps = params?.steps;
      if (!Array.isArray(rawSteps)) {
        return {
          isError: true,
          content: [{ type: "text", text: "update_steps requires a `steps` array." }]
        };
      }
      const normalized = normalizeTodoSteps(rawSteps);
      const next = commitState(normalized, { title: params?.title, source: "tool" }, ctx);
      const summary = summarizeTodoState(next);
      return {
        content: [{ type: "text", text: formatReceipt(next) }],
        details: {
          title: next.title,
          revision: next.revision,
          steps: next.steps,
          ...summary
        }
      };
    }
  });
}
