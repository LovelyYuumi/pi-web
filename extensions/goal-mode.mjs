import { createHash } from "node:crypto";
import { bindWorkflowSkills } from "./multi-skill.mjs";

export const GOAL_COMMAND = "/goal";
export const GOAL_STATUS_KEY = "pi-studio-goal";
export const GOAL_STATE_CUSTOM_TYPE = "pi-studio-goal-state";
export const GOAL_CONTINUE_CUSTOM_TYPE = "pi-studio-goal-continue";
export const GOAL_NOTICE_CUSTOM_TYPE = "pi-studio-goal-notice";
export const GOAL_DEFAULT_MAX_ROUNDS = 20;
export const GOAL_MAX_ROUNDS_LIMIT = 100;

function clampMaxRounds(value) {
  if (!Number.isFinite(value)) return GOAL_DEFAULT_MAX_ROUNDS;
  return Math.max(1, Math.min(GOAL_MAX_ROUNDS_LIMIT, Math.trunc(value)));
}

/**
 * Parses raw `/goal` arguments (`stop`, `status`, or `[--max-rounds N] <objective>`).
 */
export function parseGoalArgs(rawArgs) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  if (/^(?:stop|cancel)$/i.test(trimmed)) {
    return { action: "stop", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }
  if (/^status$/i.test(trimmed)) {
    return { action: "status", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }

  let maxRounds = GOAL_DEFAULT_MAX_ROUNDS;
  const flagRe = /(?:^|\s)(?:--max-rounds|--max|-n)(?:=|\s+)(\d+)(?=\s|$)/gi;
  const rest = trimmed.replace(flagRe, (_full, digits) => {
    maxRounds = clampMaxRounds(Number(digits));
    return " ";
  });
  return {
    action: "start",
    objective: rest.replace(/\s+/g, " ").trim(),
    maxRounds
  };
}

/**
 * Builds the system directive injected while Autonomous Goal Mode is active.
 */
export function buildGoalSystemDirective(state) {
  return [
    "[Pi Studio · Autonomous Goal Mode (/goal)]",
    `Active Objective: ${state.goal}`,
    `Round limit: ${state.maxRounds}`,
    "",
    "Mandatory execution rules until the objective is verified complete:",
    "1. Work autonomously end-to-end toward the objective above. Do NOT stop early with only a plan, partial edits, or unverified claims.",
    "2. After making edits or completing milestones, run real verification commands/tests to prove every requirement passes.",
    "3. Call `goal_complete({ summary, verification })` ONLY when every aspect of the objective is genuinely implemented and verified.",
    "4. If genuinely blocked by missing credentials, permissions, external dependencies, or an ambiguous design choice you cannot safely decide alone, call `ask_question` (if interactive clarification helps) or `goal_blocked({ reason, neededFromUser })`.",
    "5. Any additional user message sent while Goal Mode is active is a steering refinement or additional constraint — incorporate it into the active objective instead of abandoning Goal Mode."
  ].join("\n");
}

function buildContinuationMessage(state) {
  return [
    `[Goal Mode Auto-Continuation · Round ${state.round}/${state.maxRounds}]`,
    "Continue executing the next remaining steps and verify with real commands/tests.",
    "Call `goal_complete` once all requirements are verified done, or `goal_blocked` if you cannot proceed without user action."
  ].join("\n");
}

const GOAL_COMPLETE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    summary: {
      type: "string",
      description: "Concise summary of everything completed and changed to achieve the goal."
    },
    verification: {
      type: "string",
      description: "Exact verification commands run and their observed outputs proving completion."
    }
  },
  required: ["summary", "verification"]
};

const GOAL_BLOCKED_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    reason: {
      type: "string",
      description: "Clear description of the blocker preventing completion."
    },
    neededFromUser: {
      type: "string",
      description: "Optional concrete action or decision needed from the user to unblock."
    }
  },
  required: ["reason"]
};

function createIdleGoalState() {
  return {
    active: false,
    goal: "",
    round: 0,
    maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
    startedAt: 0,
    updatedAt: 0,
    status: "stopped"
  };
}

export default function (pi) {
  let state = createIdleGoalState();
  let consecutiveErrors = 0;
  const failures = [];
  let settledInCurrentRun = false;
  let pendingStart = null;
  let preserveNextAbort = false;

  const publishStatus = (ctx) => {
    ctx?.ui?.setStatus?.(
      GOAL_STATUS_KEY,
      state.active ? JSON.stringify(state) : undefined
    );
  };

  const persistState = () => {
    pi.appendEntry(GOAL_STATE_CUSTOM_TYPE, { ...state });
  };

  const deactivate = (status, extra = {}, ctx) => {
    state = {
      ...state,
      active: false,
      status,
      updatedAt: Date.now(),
      ...extra
    };
    persistState();
    publishStatus(ctx);
  };

  const restoreFromBranch = (ctx) => {
    const entries = ctx?.sessionManager?.getBranch?.() ?? [];
    let restored = createIdleGoalState();
    for (const entry of entries) {
      if (entry?.type === "custom" && entry.customType === GOAL_STATE_CUSTOM_TYPE && entry.data && typeof entry.data === "object") {
        restored = {
          ...createIdleGoalState(),
          ...entry.data
        };
      }
    }
    state = restored;
    failures.length = 0;
    consecutiveErrors = 0;
    settledInCurrentRun = false;
    pendingStart = null;
    preserveNextAbort = false;
    publishStatus(ctx);
  };

  pi.on("session_start", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_switch", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_tree", (_event, ctx) => restoreFromBranch(ctx));

  pi.registerCommand("goal", {
    description: "自主目标模式：持续推进并验证直到达标（支持 --max-rounds N / status / stop）",
    async handler(args, ctx) {
      if (typeof args === "string" && args.trim() === "_preserve") {
        if (state.active) preserveNextAbort = true;
        return;
      }

      const parsed = parseGoalArgs(args);

      if (parsed.action === "stop") {
        pendingStart = null;
        preserveNextAbort = false;
        if (!state.active) {
          ctx?.ui?.notify?.("当前没有正在运行的目标模式。", "info");
          return;
        }
        deactivate("stopped", { reason: "已由用户手动停止" }, ctx);
        ctx?.ui?.notify?.("已停止目标模式。", "info");
        return;
      }

      if (parsed.action === "status") {
        if (!state.goal) {
          ctx?.ui?.notify?.("当前会话尚未启动目标模式。用法：/goal [--max-rounds 20] <目标描述>", "info");
          return;
        }
        const label = state.active
          ? `进行中（第 ${state.round}/${state.maxRounds} 轮）：${state.goal}`
          : `已结束（${state.status}，第 ${state.round}/${state.maxRounds} 轮）：${state.goal}`;
        ctx?.ui?.notify?.(label, "info");
        return;
      }

      if (!parsed.objective) {
        ctx?.ui?.notify?.("请填写目标描述，例如：/goal 修复所有类型报错并跑通测试", "warning");
        return;
      }

      const userPrompt = `${GOAL_COMMAND}${parsed.maxRounds !== GOAL_DEFAULT_MAX_ROUNDS ? ` --max-rounds ${parsed.maxRounds}` : ""} ${parsed.objective}`;
      const isBusyNow = Boolean(ctx?.isIdle && !ctx.isIdle());

      if (isBusyNow) {
        // Queue activation until this queued /goal run starts so the prior turn's agent_end cannot interfere.
        pendingStart = { goal: parsed.objective, maxRounds: parsed.maxRounds };
        bindWorkflowSkills(pi, userPrompt);
        void pi.sendUserMessage(userPrompt, { deliverAs: "followUp" });
        return;
      }

      const now = Date.now();
      state = {
        active: true,
        goal: parsed.objective,
        round: 1,
        maxRounds: parsed.maxRounds,
        startedAt: now,
        updatedAt: now,
        status: "running"
      };
      pendingStart = null;
      consecutiveErrors = 0;
      settledInCurrentRun = false;
      preserveNextAbort = false;
      persistState();
      publishStatus(ctx);

      // Do NOT await sendUserMessage inside command.handler — rpc-mode awaits handler before replying.
      bindWorkflowSkills(pi, userPrompt);
      void pi.sendUserMessage(userPrompt);
    }
  });

  pi.registerTool({
    name: "goal_complete",
    label: "Goal Complete",
    description: "Declare that the active /goal objective has been fully implemented and verified.",
    promptSnippet: "Mark the active /goal objective as verified and complete",
    parameters: GOAL_COMPLETE_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const summary = typeof params?.summary === "string" ? params.summary.trim() : "";
      const verification = typeof params?.verification === "string" ? params.verification.trim() : "";
      if (!summary || !verification) {
        return {
          isError: true,
          content: [{ type: "text", text: "goal_complete requires both `summary` and `verification`." }]
        };
      }
      if (!state.active) {
        return {
          content: [{ type: "text", text: "Goal Mode is not currently active." }]
        };
      }
      settledInCurrentRun = true;
      deactivate("completed", { summary, verification }, ctx);
      ctx?.ui?.notify?.(`目标已完成（共 ${state.round} 轮）。`, "info");
      return {
        content: [{ type: "text", text: `Goal marked completed in round ${state.round}/${state.maxRounds}.` }]
      };
    }
  });

  pi.registerTool({
    name: "goal_blocked",
    label: "Goal Blocked",
    description: "Pause the active /goal objective when genuinely blocked on credentials, permissions, or user decision.",
    promptSnippet: "Pause the active /goal objective with a clear blocker reason",
    parameters: GOAL_BLOCKED_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const reason = typeof params?.reason === "string" ? params.reason.trim() : "";
      const needed = typeof params?.neededFromUser === "string" ? params.neededFromUser.trim() : "";
      if (!reason) {
        return {
          isError: true,
          content: [{ type: "text", text: "goal_blocked requires `reason`." }]
        };
      }
      if (!state.active) {
        return {
          content: [{ type: "text", text: "Goal Mode is not currently active." }]
        };
      }
      settledInCurrentRun = true;
      const fullReason = needed ? `${reason} (${needed})` : reason;
      deactivate("blocked", { reason: fullReason }, ctx);
      ctx?.ui?.notify?.(`目标模式已暂停：${fullReason}`, "warning");
      return {
        content: [{ type: "text", text: `Goal paused due to blocker: ${fullReason}` }]
      };
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    settledInCurrentRun = false;
    preserveNextAbort = false;
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    if (pendingStart && /^\s*\/goal(?=\s|$)/i.test(promptText)) {
      const now = Date.now();
      state = {
        active: true,
        goal: pendingStart.goal,
        round: 1,
        maxRounds: pendingStart.maxRounds,
        startedAt: now,
        updatedAt: now,
        status: "running"
      };
      pendingStart = null;
      consecutiveErrors = 0;
      persistState();
    }
    publishStatus(ctx);
    if (!state.active) return undefined;
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    const directive = buildGoalSystemDirective(state);
    return {
      systemPrompt: current ? `${current}\n\n${directive}` : directive
    };
  });

  pi.on("agent_end", (event, ctx) => {
    if (!state.active || settledInCurrentRun || event?.willRetry === true) return;

    const messages = Array.isArray(event?.messages) ? event.messages : [];
    const lastAssistant = [...messages].reverse().find((m) => m && m.role === "assistant");
    const stopReason = typeof lastAssistant?.stopReason === "string" ? lastAssistant.stopReason : "";

    if (stopReason === "aborted") {
      if (preserveNextAbort) {
        preserveNextAbort = false;
        failures.length = 0;
        return;
      }
      deactivate("stopped", { reason: "任务被中断，目标模式已停止" }, ctx);
      ctx?.ui?.notify?.("已中断并停止目标模式。", "info");
      return;
    }

    if (stopReason === "error") {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 2) {
        deactivate("error", { reason: "连续多轮执行失败，已自动停止" }, ctx);
        ctx?.ui?.notify?.("连续执行出错，已自动停止目标模式。", "error");
        return;
      }
    } else {
      consecutiveErrors = 0;
    }

    // Stop only identical, failed, tool-only attempts. Pure analysis and successful
    // reads/edits are not stalls, even when the working tree did not change.
    const results = messages.filter(m => m?.role === "toolResult");
    const calls = messages.flatMap(m => m?.role === "assistant" && Array.isArray(m.content)
      ? m.content.filter(block => block?.type === "toolCall").map(block => [block.name, block.arguments]) : []);
    const failure = results.length && results.every(m => m.isError === true) && !messages.some(m => m?.role === "user")
      ? createHash("sha256").update(JSON.stringify([calls, results.map(m => [m.toolName, m.content])])).digest("hex")
      : "";
    if (!failure || state.round === 1) failures.length = 0;
    if (failure) failures.push(failure);
    if (failures.length > 6) failures.shift();
    const repeated = failures.length >= 3 && failures.at(-2) === failure && failures.at(-3) === failure;
    const alternating = failures.length === 6 && failures.every((item, i) => item === failures[i % 2]);
    if (repeated || alternating) {
      const reason = alternating
        ? "连续六轮重复两种工具失败，目标已暂停。请检查失败详情或补充条件后重试。"
        : "连续三轮工具返回相同错误，目标已暂停。请检查失败详情或补充条件后重试。";
      deactivate("blocked", { reason }, ctx);
      ctx?.ui?.notify?.(reason, "warning");
      return;
    }

    if (state.round >= state.maxRounds) {
      deactivate("max_rounds", { reason: `已达到最大安全轮次上限（${state.maxRounds} 轮）` }, ctx);
      void pi.sendMessage(
        {
          customType: GOAL_NOTICE_CUSTOM_TYPE,
          content: `目标模式已达到安全轮次上限（${state.round}/${state.maxRounds} 轮）并暂停。如需继续，可发送 \`/goal\` 续跑下一阶段。`,
          display: true,
          details: { round: state.round, maxRounds: state.maxRounds, goal: state.goal, status: "max_rounds" }
        },
        { triggerTurn: false }
      );
      return;
    }

    state = {
      ...state,
      round: state.round + 1,
      updatedAt: Date.now()
    };
    persistState();
    publishStatus(ctx);

    void pi.sendMessage(
      {
        customType: GOAL_CONTINUE_CUSTOM_TYPE,
        content: buildContinuationMessage(state),
        display: true,
        details: {
          round: state.round,
          maxRounds: state.maxRounds,
          goal: state.goal
        }
      },
      { triggerTurn: true }
    );
  });
}
