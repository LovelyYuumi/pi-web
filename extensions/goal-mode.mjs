import { GOAL_DEFAULT_MAX_ROUNDS, clampMaxRounds, parseGoalArgs } from "./goal-command.mjs";
import { auditFiles, failureReason, rejection } from "./goal-audit.mjs";
import { createHash, randomUUID } from "node:crypto";
import { PLAN_GOAL_EVENT, PLAN_STATE_CUSTOM_TYPE, planCheckIndexes, requirementLines } from "./plan-mode.mjs";
import { getSharedExtensionBus } from "./permission-guard.mjs";
import { bindWorkflowSkills } from "./multi-skill.mjs";

export const GOAL_REVIEW_TITLE = "Pi Studio · 交付验收";
export const GOAL_COMMAND = "/goal";
export const GOAL_RECOVERY_KEY = "pi-studio-goal-recovery";
export const GOAL_STATUS_KEY = "pi-studio-goal";
export const GOAL_STATE_CUSTOM_TYPE = "pi-studio-goal-state";
export const GOAL_CONTINUE_CUSTOM_TYPE = "pi-studio-goal-continue";
export const GOAL_NOTICE_CUSTOM_TYPE = "pi-studio-goal-notice";
export { GOAL_DEFAULT_MAX_ROUNDS, GOAL_MAX_ROUNDS_LIMIT, parseGoalArgs } from "./goal-command.mjs";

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
    "2. Run targeted checks after edits. Reuse current evidence. Never repeat an unchanged failure without new information. For an approved plan, run the listed direct checks individually as written when safe, after edits and other shell work. If unavailable or denied, use goal_blocked.",
    "Before completion, compare the requested outcomes with the final changes and check for regressions. Fix only unmet items. Studio will ask the user about manual verification items in one review.",
    "3. Call `goal_complete({ summary, verification })` ONLY when every aspect of the objective is genuinely implemented and verified.",
    "4. If genuinely blocked by missing credentials, permissions, external dependencies, or an ambiguous design choice you cannot safely decide alone, call `ask_question` (if interactive clarification helps) or `goal_blocked({ reason, neededFromUser })`.",
    "5. Any additional user message sent while Goal Mode is active is a steering refinement or additional constraint — incorporate it into the active objective instead of abandoning Goal Mode."
  ].join("\n");
}

export function goalRecoveryPrompt(recovery) {
  return [
    "继续目标 · " + (recovery.title ? recovery.title + " · " : "") + recovery.goal,
    "先核对当前分支、工作区和已有进度。只做剩余工作，不重复已完成的操作。遇到结果不明的写入、发布或其他外部操作，先确认，不要自动重试。遵守当前权限和预算。",
    ...requirementLines(recovery),
    ...(recovery.verification?.length ? ["重新验证已批准的清单，不沿用中断前的成功记录。",
      ...recovery.verification.map((item,i) => (i+1) + ". " + item)] : [])
  ].join("\n");
}

function buildContinuationMessage(state, outstanding) {
  return [
    `[Goal Mode Auto-Continuation · Round ${state.round}/${state.maxRounds}]`,
    ...(outstanding.length ? ["Pending approved check numbers: " + outstanding.join(", ") + "."] : []),
    "Continue with the remaining work. Reuse valid results and verify changes.",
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

const invalidatingTools = new Set([
  "exec","shell","run_command","edit","write","apply_patch","multi_edit","patch",
  "delete","delete_file","run_subagent","run_subagents"
]);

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
  let checks = new Map();
  const pendingTools = new Set();
  const classifyTool = event => {
    const shell = event.toolName === "bash" || event.toolName === "powershell";
    const command = event.input?.command ?? event.input?.script;
    return {
      check: shell && typeof command === "string" ? checks.get(command.trim()) : undefined,
      affectsEvidence: shell || invalidatingTools.has(event.toolName)
    };
  };
  let missingReport;
  let reviewInFlight = false;
  let evidenceRevision = 0;
  const invalidate = () => {
    for (const check of checks.values()) {
      if (check.passed) check.issue = "stale after changes";
      check.passed = false;
    }
  };
  const outstanding = () => [...checks.values()].filter(c => !c.passed).map(c => c.number);
  const loadChecks = plan => {
    checks = new Map();
    pendingTools.clear();
    evidenceRevision++;
    reviewInFlight = false;
    missingReport = undefined;
    const items = plan?.verification;
    if (!Array.isArray(items)) return;
    for (const i of planCheckIndexes(items)) checks.set(items[i], {number:i+1,passed:false});
  };
  let preserveNextAbort = false;
  let recovery;
  let approvedPlan;
  let publishedCheckpoint;

  const offerRecovery = () => {
    recovery = undefined;
    if (!["interrupted","blocked","error","max_rounds"].includes(state.status) ||
        typeof state.goal !== "string" || !state.goal.trim() ||
        !Number.isInteger(state.round) || state.round < 1 || state.round > state.maxRounds ||
        clampMaxRounds(state.maxRounds) !== state.maxRounds ||
        (state.planRevision && !Array.isArray(approvedPlan?.verification))) return;
    recovery = {
      checkpoint: randomUUID(), goal: state.goal, round: state.round, maxRounds: state.maxRounds,
      reason: typeof state.reason === "string" ? state.reason.slice(0, 300) : "",
      ...(approvedPlan ? { title: approvedPlan.title, verification: approvedPlan.verification, requirements: approvedPlan.requirements } : {})
    };
  };

  const publishStatus = (ctx) => {
    if (publishedCheckpoint !== recovery?.checkpoint) {
      publishedCheckpoint = recovery?.checkpoint;
      ctx?.ui?.setStatus?.(GOAL_RECOVERY_KEY, recovery ? JSON.stringify(recovery) : undefined);
    }
    ctx?.ui?.setStatus?.(
      GOAL_STATUS_KEY,
      state.active ? JSON.stringify({...state, ...(checks.size ? {
        checkProgress: {total:checks.size, passed:checks.size-outstanding().length}
      } : {})}) : undefined
    );
  };

  const persistState = () => {
    pi.appendEntry(GOAL_STATE_CUSTOM_TYPE, { ...state });
  };

  const activate = (goal, maxRounds, ctx, approved, round = 1) => {
    const now = Date.now();
    state = {
      active:true, goal, maxRounds, round, startedAt:now, updatedAt:now, status:"running",
      sessionId:ctx?.sessionManager?.getSessionId?.(),
      ...(approved ? {planRevision:approved.revision, planLeaf:approved.leafId} : {})
    };
    recovery = undefined;
    approvedPlan = approved?.plan;
    loadChecks(approvedPlan);
    pendingStart = null;
    consecutiveErrors = 0;
    failures.length = 0;
    settledInCurrentRun = false;
    preserveNextAbort = false;
    persistState();
    publishStatus(ctx);
  };

  getSharedExtensionBus(pi)?.on(PLAN_GOAL_EVENT, provide => {
    if (state.active || pendingStart) return;
    provide((approved, ctx) => {
      // Keep model-authored plan text in the user turn, outside the system directive.
      activate("执行用户已批准的第 " + approved.revision + " 版方案并逐项验证", GOAL_DEFAULT_MAX_ROUNDS, ctx, approved);
    });
  });

  // Invalidate an earlier success as soon as a check starts, including
  // attempts later cancelled before the runner returns any evidence.
  pi.on("tool_call", async (event,ctx) => {
    // Pi can issue another tool call after goal_complete or goal_blocked
    // before the current agent run actually ends.
    if (settledInCurrentRun) {
      return {block:true,reason:"Goal already settled. Stop calling tools and summarize the outcome. Wait for a new user request."};
    }
    if (!state.active || !approvedPlan) return;
    if (reviewInFlight) {
      return {block:true,reason:"Wait for the current acceptance review to finish first."};
    }
    const {check,affectsEvidence} = classifyTool(event);
    if (!affectsEvidence) return;
    if (event.toolCallId) pendingTools.add(event.toolCallId);
    if (!check) {
      evidenceRevision++;
      invalidate();
      publishStatus(ctx);
      return;
    }
    check.passed = false;
    check.issue = "not finished";
    publishStatus(ctx);
    check.call = event.toolCallId;
    check.revision = evidenceRevision;
    check.before = (await auditFiles(approvedPlan,ctx.cwd)).stamp;
  });

  pi.on("tool_result", async (event, ctx) => {
    if (!state.active || !approvedPlan) return;
    const {check,affectsEvidence} = classifyTool(event);
    pendingTools.delete(event.toolCallId);
    if (check) {
      const group = checks;
      const revision = evidenceRevision;
      let issue = failureReason(event);
      const stamp = issue ? undefined : (await auditFiles(approvedPlan,ctx.cwd)).stamp;
      if (group !== checks || revision !== evidenceRevision || !state.active) return;
      if (!issue && check.before !== undefined && (check.before !== stamp ||
          check.call !== event.toolCallId || check.revision !== revision)) issue = "changed during check";
      if (reviewInFlight) evidenceRevision++;
      check.before = undefined;
      check.issue = issue;
      check.stamp = stamp;
      check.passed = !issue;
    } else if (affectsEvidence) {
      evidenceRevision++;
      invalidate();
    } else return;
    publishStatus(ctx);
  });

  const deactivate = (status, extra = {}, ctx) => {
    state = {
      ...state,
      active: false,
      status,
      updatedAt: Date.now(),
      ...extra
    };
    offerRecovery();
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
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    if (restored.sessionId && restored.sessionId !== sessionId) restored = createIdleGoalState();
    state = restored.active
      ? { ...restored, active:false, status:"interrupted", reason:"上次执行已中断，请确认工作区后继续。" }
      : restored;
    // Recovered checks require fresh evidence. Never borrow results from another branch.
    const approved = state.planRevision && entries.findLast(entry =>
      entry?.type === "custom" && entry.customType === PLAN_STATE_CUSTOM_TYPE &&
      entry.data?.status === "approved")?.data;
    approvedPlan = approved && approved.revision === state.planRevision &&
      approved.leafId === state.planLeaf && (!approved.sessionId || approved.sessionId === sessionId) &&
      Array.isArray(approved.plan?.verification) && approved.plan.verification.every(item => typeof item === "string")
      ? approved.plan : undefined;
    loadChecks(approvedPlan);
    offerRecovery();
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
    description: "自主目标模式：持续推进并验证直到达标（支持 --max-rounds N / status / resume / dismiss / stop）",
    async handler(args, ctx) {
      if (typeof args === "string" && args.trim() === "_preserve") {
        if (state.active) preserveNextAbort = true;
        return;
      }

      const parsed = parseGoalArgs(args);

      if (parsed.action === "resume" || parsed.action === "dismiss") {
        if (!recovery || (parsed.checkpoint !== undefined && parsed.checkpoint !== recovery.checkpoint) ||
            (ctx?.isIdle && !ctx.isIdle()) || pendingStart) {
          ctx?.ui?.notify?.("暂停目标已变化或会话正忙，请刷新后重试。", "warning");
          return;
        }
        if (parsed.action === "dismiss") {
          deactivate("stopped", {}, ctx);
          return;
        }
        const prompt = goalRecoveryPrompt(recovery);
        const round = state.round >= state.maxRounds ? 1 : state.round + 1;
        activate(state.goal, state.maxRounds, ctx, approvedPlan && {
          revision:state.planRevision, leafId:state.planLeaf, plan:approvedPlan
        }, round);
        void pi.sendUserMessage(prompt);
        return;
      }

      if (parsed.action === "stop") {
        pendingStart = null;
        preserveNextAbort = false;
        if (!state.active && !recovery) {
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

      activate(parsed.objective, parsed.maxRounds, ctx);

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
      if (pendingTools.size) return {isError:true,content:[{type:"text",text:"Wait for pending tools before verification."}]};
      if (reviewInFlight) return {isError:true,content:[{type:"text",text:"Review is already in progress."}]};
      const active = state;
      const revision = evidenceRevision;
      const stale = () => active !== state || !state.active || revision !== evidenceRevision || _signal?.aborted;
      const changed = {isError:true,content:[{type:"text",text:"Review expired. Recheck the current goal and workspace."}]};
      if (stale()) return changed;
      reviewInFlight = true;
      try {
        const files = await auditFiles(approvedPlan,ctx.cwd);
        if (stale()) return changed;
        for (const item of checks.values()) {
          if (item.passed && item.stamp !== files.stamp) {
            item.passed = false;
            item.issue = "stale after changes";
          }
        }
        const missing = rejection(approvedPlan,checks,files.conflicts);
        if (missing) {
          if (missing.key === missingReport) {
            const reason = "验收未通过，已暂停。" + missing.reason;
            settledInCurrentRun = true;
            deactivate("blocked", {reason},ctx);
            ctx?.ui?.notify?.(reason,"warning");
            return {isError:true,content:[{type:"text",text:reason}]};
          }
          missingReport = missing.key;
          publishStatus(ctx);
          return {isError:true,content:[{type:"text",text:missing.text}]};
        }
        const manual = (approvedPlan?.verification ?? []).flatMap((text,i) =>
          checks.has(text) ? [] : ["#" + (i+1) + " · " + text]);
        manual.push(...files.manual);
        if (manual.length) {
          let confirmed = false;
          try {
            confirmed = await ctx.ui.confirm(GOAL_REVIEW_TITLE, JSON.stringify(manual), {signal:_signal});
          } catch { /* An unavailable UI cannot grant approval. */ }
          if (stale()) return changed;
          const after = await auditFiles(approvedPlan,ctx.cwd);
          if (stale()) return changed;
          if (confirmed !== true || after.stamp !== files.stamp) {
            const reason = confirmed === true ? "核对期间文件已变化，请重新验证。" : "手动验收尚未确认，请核对后继续。";
            settledInCurrentRun = true;
            deactivate("blocked",{reason},ctx);
            return {isError:true,content:[{type:"text",text:reason}]};
          }
        }
        settledInCurrentRun = true;
        deactivate("completed", { summary, verification, ...(approvedPlan ? {
          acceptance:{commands:checks.size,manual:manual.length,requirements:approvedPlan.requirements?.length ?? 0}
        } : {}) }, ctx);
      } finally {
        if (state === active || !state.active) reviewInFlight = false;
      }
      ctx?.ui?.notify?.(`目标已完成（共 ${state.round} 轮）。`, "info");
      return {
        ...(state.acceptance ? {details:{goalAcceptance:state.acceptance}} : {}),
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
      activate(pendingStart.goal, pendingStart.maxRounds, ctx);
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
    pendingTools.clear();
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
      deactivate("interrupted", { reason: "任务被中断，目标模式已暂停" }, ctx);
      ctx?.ui?.notify?.("任务被中断，目标模式已暂停", "info");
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
          content: `目标模式已达到安全轮次上限（${state.round}/${state.maxRounds} 轮）并暂停。如需继续，可发送 \`/goal resume\` 续跑下一阶段。`,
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
        content: buildContinuationMessage(state, outstanding()),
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
