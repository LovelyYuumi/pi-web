import {
  PERMISSION_LOCK_EVENT,
  getSharedExtensionBus,
  supportsProviderToolGuard
} from "./permission-guard.mjs";
import { bindWorkflowSkills } from "./multi-skill.mjs";

export const PLAN_COMMAND = "/plan";
export const PLAN_STATUS_KEY = "pi-studio-plan";
export const PLAN_STATE_CUSTOM_TYPE = "pi-studio-plan-state";

function createIdlePlanState() {
  return {
    active: false,
    status: "stopped",
    topic: "",
    revision: 0,
    leafId: null,
    sessionId: null,
    plan: null,
    updatedAt: 0
  };
}

/**
 * Parses `/plan` arguments (`stop`/`cancel`/`--cancel`/`exit`, `status`, `approve --rev N ... [--goal]`, or `<topic>`).
 */
export function parsePlanArgs(rawArgs) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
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
    let revision;
    let leafId;
    let sessionId;
    let noRun = false;
    let goal = false;

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "--no-run") {
        noRun = true;
        continue;
      }
      if (token === "--goal") {
        goal = true;
        continue;
      }
      if ((token === "--rev" || token === "-r") && tokens[i + 1]) {
        const n = Number(tokens[++i]);
        if (Number.isInteger(n) && n > 0) revision = n;
        continue;
      }
      if (token.startsWith("--rev=")) {
        const n = Number(token.slice("--rev=".length));
        if (Number.isInteger(n) && n > 0) revision = n;
        continue;
      }
      if (token === "--leaf" && tokens[i + 1]) {
        leafId = tokens[++i] || undefined;
        continue;
      }
      if (token.startsWith("--leaf=")) {
        leafId = token.slice("--leaf=".length) || undefined;
        continue;
      }
      if (token === "--session" && tokens[i + 1]) {
        sessionId = tokens[++i] || undefined;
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

/**
 * System prompt directive injected while Read-Only Plan Mode is active.
 */
export function buildPlanSystemDirective(state) {
  return [
    "[Pi Studio · Read-Only Plan Mode (/plan)]",
    state.topic ? `Planning Objective: ${state.topic}` : "Planning Objective: Inspect codebase and propose an implementation plan.",
    "Use the revision returned by `plan_ready`; do not guess the version number.",
    "",
    "Mandatory read-only planning rules:",
    "1. You are in STRICT READ-ONLY planning mode. Do NOT modify files, write patches, or execute shell/write tools — they are hard-blocked.",
    "2. Explore the relevant code thoroughly using read-only tools (`read`, `grep`, `find`, `ls`) first.",
    "3. If a critical requirement or design trade-off is ambiguous, call `ask_question` with concrete recommended options before finalizing.",
    "4. When your design is ready, call `plan_ready({ title, summary, steps, files, verification, risks })` ONCE with exact file paths, concrete implementation steps, and real verification commands.",
    "5. After `plan_ready` succeeds, summarize concisely and STOP to wait for the user's explicit approval before making any edits."
  ].join("\n");
}

function normalizePlanPayload(raw) {
  const title = typeof raw?.title === "string" ? raw.title.trim() : "";
  const summary = typeof raw?.summary === "string" ? raw.summary.trim() : "";
  const steps = Array.isArray(raw?.steps)
    ? raw.steps
        .filter((s) => s && typeof s.title === "string" && s.title.trim())
        .map((s) => ({
          title: s.title.trim(),
          ...(typeof s.detail === "string" && s.detail.trim() ? { detail: s.detail.trim() } : {})
        }))
    : [];
  const files = Array.isArray(raw?.files)
    ? raw.files
        .filter((f) => f && typeof f.path === "string" && f.path.trim())
        .map((f) => ({
          path: f.path.trim(),
          action: ["create", "modify", "delete", "verify"].includes(f.action) ? f.action : "modify",
          ...(typeof f.reason === "string" && f.reason.trim() ? { reason: f.reason.trim() } : {})
        }))
    : [];
  const verification = Array.isArray(raw?.verification)
    ? raw.verification.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim())
    : [];
  const risks = Array.isArray(raw?.risks)
    ? raw.risks.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim())
    : [];
  return { title, summary, steps, files, verification, risks };
}

const PLAN_READY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", description: "Short plan title summarizing the implementation." },
    summary: { type: "string", description: "Architecture approach, scope, and key trade-offs." },
    steps: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          detail: { type: "string" }
        },
        required: ["title"]
      },
      description: "Ordered implementation steps."
    },
    files: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: { type: "string" },
          action: { type: "string", enum: ["create", "modify", "delete", "verify"] },
          reason: { type: "string" }
        },
        required: ["path", "action"]
      },
      description: "Affected files with concrete paths and intended actions."
    },
    verification: {
      type: "array",
      minItems: 1,
      items: { type: "string" },
      description: "Exact commands, tests, and checks to prove correctness after implementation."
    },
    risks: {
      type: "array",
      items: { type: "string" },
      description: "Known edge cases, invariants, or fallback considerations."
    }
  },
  required: ["title", "summary", "steps", "files", "verification"]
};

export default function (pi) {
  let state = createIdlePlanState();
  let pendingStart = null;
  let lastBranchApprovedKey = null;
  const bus = getSharedExtensionBus(pi);

  const publishStatus = (ctx) => {
    ctx?.ui?.setStatus?.(
      PLAN_STATUS_KEY,
      state.active ? JSON.stringify(state) : undefined
    );
  };

  const syncReadOnlyLock = (active, ctx) => {
    bus?.emit?.(PERMISSION_LOCK_EVENT, {
      owner: "plan",
      active: Boolean(active),
      ctx
    });
  };

  const persistState = () => {
    pi.appendEntry(PLAN_STATE_CUSTOM_TYPE, { ...state });
  };

  const restoreFromBranch = (ctx) => {
    const entries = ctx?.sessionManager?.getBranch?.() ?? [];
    let restored = createIdlePlanState();
    for (const entry of entries) {
      if (
        entry?.type === "custom" &&
        entry.customType === PLAN_STATE_CUSTOM_TYPE &&
        entry.data &&
        typeof entry.data === "object"
      ) {
        restored = {
          ...createIdlePlanState(),
          ...entry.data
        };
      }
    }
    state = restored;
    pendingStart = null;
    syncReadOnlyLock(state.active, ctx);
    publishStatus(ctx);
  };

  pi.on("session_start", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_switch", (_event, ctx) => {
    lastBranchApprovedKey = null;
    restoreFromBranch(ctx);
  });
  pi.on("session_tree", (_event, ctx) => {
    lastBranchApprovedKey = null;
    restoreFromBranch(ctx);
  });

  pi.registerCommand("plan", {
    description: "只读架构规划模式：调研代码、输出结构化方案并在审批后执行",
    async handler(args, ctx) {
      const parsed = parsePlanArgs(args);

      if (parsed.action === "stop") {
        pendingStart = null;
        if (!state.active) {
          ctx?.ui?.notify?.("当前未处于规划模式。", "info");
          return;
        }
        state = {
          ...state,
          active: false,
          status: "stopped",
          updatedAt: Date.now()
        };
        persistState();
        syncReadOnlyLock(false, ctx);
        publishStatus(ctx);
        ctx?.ui?.notify?.("已退出只读规划模式，已按当前权限恢复工具集。", "info");
        return;
      }

      if (parsed.action === "status") {
        if (!state.active) {
          ctx?.ui?.notify?.("当前未开启 /plan 规划模式。用法：/plan <任务描述>", "info");
          return;
        }
        ctx?.ui?.notify?.(
          `规划模式（${state.status} · v${state.revision}）：${state.plan?.title || state.topic || "调研中"}`,
          "info"
        );
        return;
      }

      if (parsed.action === "approve") {
        if (!state.active || state.status !== "awaiting_approval" || !state.plan) {
          ctx?.ui?.notify?.("方案版本已更新或已处理，请刷新查看最新状态。", "warning");
          return;
        }
        if (parsed.revision === undefined || parsed.revision !== state.revision) {
          ctx?.ui?.notify?.("方案版本已变更，拒绝过期审批，请确认最新方案卡片。", "warning");
          return;
        }
        if (state.leafId && parsed.leafId !== state.leafId) {
          ctx?.ui?.notify?.("当前分支状态已变化或缺少分支校验，请确认最新方案后再批准。", "warning");
          return;
        }
        if (state.sessionId && parsed.sessionId !== state.sessionId) {
          ctx?.ui?.notify?.("会话上下文不匹配或缺少会话校验，拒绝跨会话审批。", "warning");
          return;
        }
        const branchEntries = ctx?.sessionManager?.getBranch?.();
        if (
          state.leafId &&
          Array.isArray(branchEntries) &&
          branchEntries.length > 0 &&
          branchEntries.some((entry) => typeof entry?.id === "string") &&
          !branchEntries.some((entry) => entry?.id === state.leafId)
        ) {
          ctx?.ui?.notify?.("当前已切换离开原方案所在分支，请重新确认最新方案。", "warning");
          return;
        }

        const approvalKey = `${state.sessionId || ""}:${state.leafId || ""}:${state.revision}`;
        if (lastBranchApprovedKey === approvalKey) {
          ctx?.ui?.notify?.("该方案已批准执行，无需重复操作。", "info");
          return;
        }
        lastBranchApprovedKey = approvalKey;

        const approvedPlan = state.plan;
        state = {
          ...state,
          active: false,
          status: "approved",
          updatedAt: Date.now()
        };
        persistState();
        syncReadOnlyLock(false, ctx);
        publishStatus(ctx);

        if (parsed.goal) {
          const goalPrompt = `/goal 严格按已批准方案「${approvedPlan.title || state.topic || "已批准方案"}」执行并完成验证`;
          void pi.sendUserMessage(
            goalPrompt,
            ctx?.isIdle && !ctx.isIdle() ? { deliverAs: "followUp" } : undefined
          );
        } else if (!parsed.noRun) {
          const stepsSummary = approvedPlan.steps.map((s, idx) => `${idx + 1}. ${s.title}`).join("\n");
          const executionPrompt = [
            `[已批准方案 · v${state.revision}] ${approvedPlan.title}`,
            approvedPlan.summary ? `方案摘要：${approvedPlan.summary}` : "",
            stepsSummary ? `实施步骤：\n${stepsSummary}` : "",
            "请立即开始按上述已批准方案实施并运行对应验证命令。"
          ]
            .filter(Boolean)
            .join("\n\n");
          void pi.sendUserMessage(
            executionPrompt,
            ctx?.isIdle && !ctx.isIdle() ? { deliverAs: "followUp" } : undefined
          );
        }
        return;
      }

      const provider = ctx?.model?.provider;
      if (!supportsProviderToolGuard(provider)) {
        ctx?.ui?.notify?.(
          `当前模型供应商「${provider}」使用独立工具通道，不支持 Pi 只读规划守卫；请切换原生 Pi 模型后再启用 /plan。`,
          "error"
        );
        return;
      }

      const topic = parsed.topic;
      const userPrompt = topic ? `${PLAN_COMMAND} ${topic}` : `${PLAN_COMMAND} 请先只读调研代码并与我确认方案。`;
      const isBusyNow = Boolean(ctx?.isIdle && !ctx.isIdle());
      if (isBusyNow) {
        pendingStart = { topic };
        bindWorkflowSkills(pi, userPrompt);
        void pi.sendUserMessage(userPrompt, { deliverAs: "followUp" });
        return;
      }

      state = {
        ...state,
        active: true,
        status: "planning",
        topic,
        plan: null,
        leafId: ctx?.sessionManager?.getLeafId?.() ?? null,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? null,
        updatedAt: Date.now()
      };
      pendingStart = null;
      persistState();
      syncReadOnlyLock(true, ctx);
      publishStatus(ctx);
      bindWorkflowSkills(pi, userPrompt);
      void pi.sendUserMessage(userPrompt);
    }
  });

  pi.registerTool({
    name: "plan_ready",
    label: "Plan Ready",
    description: "Submit a structured implementation plan for user review and approval while in /plan read-only mode.",
    promptSnippet: "Submit final structured implementation plan for user approval",
    parameters: PLAN_READY_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!state.active) {
        return {
          isError: true,
          content: [{ type: "text", text: "Plan Mode is not currently active. Start /plan before calling plan_ready." }]
        };
      }
      const normalized = normalizePlanPayload(params);
      if (!normalized.title || !normalized.summary || normalized.steps.length === 0) {
        return {
          isError: true,
          content: [{ type: "text", text: "plan_ready requires `title`, `summary`, and at least one step." }]
        };
      }

      const nextRevision = (Number.isInteger(state.revision) ? state.revision : 0) + 1;
      const leafId = ctx?.sessionManager?.getLeafId?.() ?? state.leafId ?? null;
      const sessionId = ctx?.sessionManager?.getSessionId?.() ?? state.sessionId ?? null;

      state = {
        ...state,
        active: true,
        status: "awaiting_approval",
        revision: nextRevision,
        leafId,
        sessionId,
        plan: normalized,
        updatedAt: Date.now()
      };
      persistState();
      syncReadOnlyLock(true, ctx);
      publishStatus(ctx);

      return {
        content: [
          {
            type: "text",
            text: `Plan v${nextRevision} ("${normalized.title}") recorded and presented to the user for approval. Summarize briefly and wait for user approval before editing any files.`
          }
        ]
      };
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    if (pendingStart && /^\s*\/plan(?=\s|$)/i.test(promptText)) {
      state = {
        ...state,
        active: true,
        status: "planning",
        topic: pendingStart.topic,
        plan: null,
        leafId: ctx?.sessionManager?.getLeafId?.() ?? null,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? null,
        updatedAt: Date.now()
      };
      pendingStart = null;
      persistState();
    }

    if (!state.active) {
      syncReadOnlyLock(false, ctx);
      publishStatus(ctx);
      return undefined;
    }

    // Any follow-up user turn while awaiting approval starts a revision cycle and invalidates stale approval card clicks.
    if (state.status === "awaiting_approval" && !/^\s*\/plan\s+approve(?=\s|$)/i.test(promptText)) {
      state = {
        ...state,
        status: "planning",
        updatedAt: Date.now()
      };
      persistState();
      ctx?.ui?.notify?.("已将追问转为只读规划修订要求；如需直接执行请点击「批准并执行」或发送 /plan stop。", "info");
    }

    syncReadOnlyLock(true, ctx);
    publishStatus(ctx);
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    const directive = buildPlanSystemDirective(state);
    return {
      systemPrompt: current ? `${current}\n\n${directive}` : directive
    };
  });
}
