import {
  PERMISSION_LOCK_EVENT,
  getSharedExtensionBus,
  supportsProviderToolGuard
} from "./permission-guard.mjs";
import { TODO_SEED_EVENT } from "./todo-steps.mjs";
import { bindWorkflowSkills } from "./multi-skill.mjs";

export const PLAN_GOAL_EVENT = "pi-studio:approved-plan-goal";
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
    let boardId;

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
      if (token === "--board" && tokens[i + 1]) {
        const cand = tokens[++i];
        if (/^[a-zA-Z0-9][a-zA-Z0-9-_]{0,63}$/.test(cand)) boardId = cand;
        continue;
      }
      if (token.startsWith("--board=")) {
        const cand = token.slice("--board=".length);
        if (/^[a-zA-Z0-9][a-zA-Z0-9-_]{0,63}$/.test(cand)) boardId = cand;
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
      ...(goal ? { goal: true } : {}),
      ...(boardId ? { boardId } : {})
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
    "2. Reuse relevant evidence in this conversation. Inspect only missing or stale facts with targeted read-only tools. Group independent lookups. Check project scripts before proposing commands.",
    "3. If a critical requirement or design trade-off is ambiguous, call `ask_question` with concrete recommended options before finalizing.",
    "4. When your design is ready, call `plan_ready({ title, summary, steps, files, verification, requirements, risks })` ONCE with exact file paths, concrete implementation steps, and real verification commands. Map each distinct user requirement to one or more numbered checks. Include constraints and regression cases. Use manual checks only for outcomes that cannot be tested directly.",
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
    ? [...new Set(raw.verification.filter(v => typeof v === "string" && v.trim()).map(v => v.trim()))]
    : [];
  const risks = Array.isArray(raw?.risks)
    ? raw.risks.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim())
    : [];
  const browserChecks = Array.isArray(raw?.browserChecks)
    ? raw.browserChecks
        .filter((b) => b && typeof b.label === "string" && b.label.trim())
        .slice(0, 8)
        .map((b) => ({
          label: b.label.trim(),
          ...(typeof b.url === "string" && b.url.trim() ? { url: b.url.trim() } : {}),
          ...(Array.isArray(b.routes)
            ? { routes: b.routes.filter((r) => typeof r === "string" && r.trim()).map((r) => r.trim()) }
            : {}),
          ...(typeof b.assertText === "string" && b.assertText.trim() ? { assertText: b.assertText.trim() } : {}),
          ...(typeof b.assertNoOverflow === "boolean" ? { assertNoOverflow: b.assertNoOverflow } : {})
        }))
    : [];
  return {
    title,
    summary,
    steps,
    files,
    verification,
    risks,
    ...(browserChecks.length ? { browserChecks } : {})
  };
}

// Check numbers refer to the exact list the user will approve. Never silently
// shift references when blank or duplicate checks were normalized away.
function requirementsFor(raw, plan) {
  if (!Array.isArray(raw.requirements) || !raw.requirements.length ||
      raw.verification.length !== plan.verification.length) return;
  const seen = new Set();
  const rows = [];
  for (const item of raw.requirements) {
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    const checks = item?.checks;
    if (!text || seen.has(text) || !Array.isArray(checks) || !checks.length ||
        new Set(checks).size !== checks.length ||
        checks.some(n => !Number.isSafeInteger(n) || n < 1 || n > plan.verification.length)) return;
    rows.push({text,checks:[...checks]});
    seen.add(text);
  }
  return rows;
}

export function requirementLines(plan) {
  return plan?.requirements?.length ? ["需求与验收项",
    ...plan.requirements.map((r,i) => (i+1) + ". " + r.text + " → " + r.checks.map(n => "#" + n).join(", "))] : [];
}

// Only direct invocations are eligible for matching. Never execute the plan text.
export function planCheckIndexes(verification) {
  const direct = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|build|lint|typecheck|check)|(?:npx |pnpm exec |bunx )?(?:vitest|jest|pytest)|python3? -m (?:pytest|unittest)|cargo (?:test|check|build)|go test|node --test)(?: [a-zA-Z0-9_@./:=+-]+)*$/;
  return verification.flatMap((v,i) => typeof v === "string" && v.length <= 512 && direct.test(v) &&
    !/(?:^| )(?:--(?:watch|help|version|dry-run|listTests|collect-only|co|no-run|list)|-list|-co|-h)(?: |$|=)/.test(v) &&
    !/^(?:(?:npx|pnpm exec|bunx) )?vitest list(?: |$)/.test(v) ? [i] : []);
}

export function planExecutionPrompt(state, goal, boardId) {
  const {plan,revision} = state;
  const goalPrefix = goal ? `/goal ${boardId ? `--board ${boardId} ` : ""}` : "";
  const lines = [
    goalPrefix + "[已批准方案 · v" + revision + "] " + plan.title,
    plan.summary,
    ...(boardId
      ? [
          `关联任务板：.pi/tasks/${boardId}.json（各实施步骤已映射为节点 T1..T${plan.steps.length}，请按序调用 task_board 的 claim_node 与 complete_node 写回 contractNotes）`
        ]
      : []),
    "实施步骤",
    ...plan.steps.map((step,i) => (i+1) + ". " + step.title + (step.detail ? " · " + step.detail : "")),
    ...plan.files.map(f => f.action + " " + f.path + (f.reason ? " · " + f.reason : "")),
    ...requirementLines(plan),
    "验证清单",
    ...plan.verification.map((item,i) => (i+1) + ". " + item),
    ...(Array.isArray(plan.browserChecks) && plan.browserChecks.length
      ? [
          "浏览器验收项 (browser_verify)",
          ...plan.browserChecks.map(
            (b, i) =>
              `B${i + 1}. ${b.label}${b.url ? ` (${b.url})` : ""}${b.routes?.length ? ` [${b.routes.join(", ")}]` : ""}`
          )
        ]
      : []),
    ...plan.risks.map(r => "风险 · " + r),
    "沿用仍有效的调研结果。按方案实施，修改后验证；推进每一步时同步调用 `update_steps` 更新实时步骤清单。逐项说明结果与未验证的原因，遵守当前权限和预算。"
  ];
  return lines.join("\n");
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
    requirements: {
      type: "array", minItems: 1,
      description: "Distinct requested outcomes and constraints, each linked to 1-based verification numbers.",
      items: {
        type:"object", additionalProperties:false, required:["text","checks"],
        properties:{
          text:{type:"string",minLength:1},
          checks:{type:"array",minItems:1,items:{type:"integer",minimum:1}}
        }
      }
    },
    verification: {
      type: "array",
      minItems: 1,
      items: { type: "string" },
      description: "One exact check per item. Use the smallest relevant project commands and observable acceptance criteria. Include a regression case for a bug. Do not chain commands."
    },
    browserChecks: {
      type: "array",
      description: "Optional declarative UI verification checks to execute via `browser_verify` after implementation (loopback dev server routes, text assertions, zero console/pageerror/overflow checks).",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          label: { type: "string", minLength: 1 },
          url: { type: "string" },
          routes: { type: "array", items: { type: "string" } },
          assertText: { type: "string" },
          assertNoOverflow: { type: "boolean" }
        },
        required: ["label"]
      }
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
      state.active ? JSON.stringify({...state,toolSelection:undefined}) : undefined
    );
  };

  const syncReadOnlyLock = (active, ctx) => {
    bus?.emit?.(PERMISSION_LOCK_EVENT, {
      owner: "plan",
      active: Boolean(active),
      toolSelection: state.toolSelection,
      capture: selection => { state = {...state,toolSelection:selection}; },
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
        if (parsed.goal && parsed.noRun) {
          ctx?.ui?.notify?.("不能同时选择仅批准和转入目标模式。", "warning");
          return;
        }
        if (!parsed.noRun && ctx?.isIdle && !ctx.isIdle()) {
          ctx?.ui?.notify?.("请等待当前任务结束后再批准执行。", "warning");
          return;
        }
        let startGoal;
        if (parsed.goal) {
          bus?.emit(PLAN_GOAL_EVENT, start => { startGoal = start; });
          if (!startGoal) {
            ctx?.ui?.notify?.("目标模式未就绪，方案仍待批准。", "warning");
            return;
          }
        }
        const executionPrompt = parsed.noRun ? undefined : planExecutionPrompt(state, parsed.goal, parsed.boardId);
        lastBranchApprovedKey = approvalKey;
        state = {
          ...state,
          active: false,
          status: "approved",
          updatedAt: Date.now()
        };
        persistState();
        syncReadOnlyLock(false, ctx);
        publishStatus(ctx);

        if (executionPrompt) {
          if (Array.isArray(state.plan?.steps) && state.plan.steps.length > 0) {
            bus?.emit?.(TODO_SEED_EVENT, {
              title: state.plan.title || state.topic || "",
              steps: state.plan.steps.map((step, idx) => ({
                title: step.title,
                status: idx === 0 ? "in_progress" : "pending"
              })),
              ctx
            });
          }
          // sendUserMessage does not dispatch slash commands in Pi RPC mode.
          startGoal?.(state, ctx, parsed.boardId);
          bindWorkflowSkills(pi, executionPrompt);
          void pi.sendUserMessage(executionPrompt);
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
        toolSelection: state.active ? state.toolSelection : undefined,
        plan: null,
        leafId: ctx?.sessionManager?.getLeafId?.() ?? null,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? null,
        updatedAt: Date.now()
      };
      pendingStart = null;
      syncReadOnlyLock(true, ctx);
      persistState();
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
      if (state.status === "awaiting_approval" && state.plan) {
        return {content:[{type:"text",text:"Plan v" + state.revision +
          " is already awaiting approval. Wait for user feedback before submitting a revision."}]};
      }
      const normalized = normalizePlanPayload(params);
      if (!normalized.title || !normalized.summary || !normalized.steps.length || !normalized.verification.length) {
        return {
          isError: true,
          content: [{ type: "text", text: "plan_ready requires `title`, `summary`, at least one step and a non-empty verification checklist." }]
        };
      }

      if (params.requirements !== undefined) {
        normalized.requirements = requirementsFor(params, normalized);
        if (!normalized.requirements) {
          return {isError:true, content:[{type:"text",text:"Plan not recorded. Use unique non-empty requirements and verification entries. Each requirement needs distinct valid 1-based check numbers."}]};
        }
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
        checkIndexes: planCheckIndexes(normalized.verification),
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
        toolSelection: state.active ? state.toolSelection : undefined,
        plan: null,
        leafId: ctx?.sessionManager?.getLeafId?.() ?? null,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? null,
        updatedAt: Date.now()
      };
      pendingStart = null;
      syncReadOnlyLock(true, ctx);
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
