import { GOAL_DEFAULT_MAX_ROUNDS, clampMaxRounds, parseGoalArgs } from "./goal-command.mjs";
import { checkFailure, interruptedWork, modelFailure, trackEdit } from "./goal-recovery.mjs";
import { auditFiles, failureReason, rejection } from "./goal-audit.mjs";
import { createHash, randomUUID } from "node:crypto";
import { PLAN_GOAL_EVENT, PLAN_STATE_CUSTOM_TYPE, planCheckIndexes, requirementLines } from "./plan-mode.mjs";
import { getSharedExtensionBus } from "./permission-guard.mjs";
import { PRE_GOAL_COMPLETE_BUS_EVENT, TASK_COMPLETED_BUS_EVENT } from "./hooks-runtime.mjs";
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
    ...(state.boardId
      ? [
          `Bound Task Board: ${state.boardId} (.pi/tasks/${state.boardId}.json) — inspect DAG nodes & upstream contractNotes with \`task_board({ action: "get", boardId: "${state.boardId}" })\`, claim active nodes with \`claim_node\`, and complete all required nodes via \`task_board({ action: "complete_node", ... })\` before calling \`goal_complete\`.`
        ]
      : []),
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
    ...(recovery.cause === "uncertain" ? ["上次工具调用缺少结果。先核对是否已经执行成功，未经确认不得重复写入或外部操作。"] : []),
    ...(recovery.edits ? ["上次已记录 " + recovery.edits + " 次直接编辑，先检查已有变更。"] : []),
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

function buildGoalEditSteerMessage(previousGoal, state) {
  const goalChanged = previousGoal !== state.goal;
  return [
    `[Goal Mode Updated Mid-Run · Round ${state.round}/${state.maxRounds}]`,
    ...(goalChanged
      ? [
          `Updated Objective: ${state.goal}`,
          `Previous Objective: ${previousGoal}`,
          "Immediately pivot to align all remaining work and verification with the updated objective above. Reuse already-valid work and do not continue outdated parts."
        ]
      : [
          `Active Objective: ${state.goal}`,
          `Updated Round Limit: ${state.maxRounds}`,
          "Continue executing toward the active objective under the updated round budget."
        ])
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

async function studioReview(ctx,state,request,signal) {
  if (process.env.PI_STUDIO_GOAL_REVIEW !== "1") return;
  try {
    const raw = await ctx.ui.input("__PI_STUDIO_GOAL_REVIEW_V1__",JSON.stringify({
      ...request,revision:state.planRevision,startedAt:state.startedAt
    }),{signal,timeout:5000});
    return JSON.parse(raw);
  } catch { return; }
}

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
  let pendingFailure;
  let recoveredTail = false;
  const failures = [];
  let settledInCurrentRun = false;
  let pendingStart = null;
  let checks = new Map();
  let browserChecks = [];
  let browserVerifyTargets = new Map();
  let lastBrowserVerifyFailure;
  const pendingTools = new Set();
  const classifyTool = event => {
    const shell = event.toolName === "bash" || event.toolName === "powershell";
    const command = event.input?.command ?? event.input?.script;
    return {
      check: shell && typeof command === "string" ? checks.get(command.trim()) : undefined,
      isBrowserVerify: event.toolName === "browser_verify",
      affectsEvidence: shell || invalidatingTools.has(event.toolName)
    };
  };
  let missingReport;
  let failedCheck;
  let repairNeeded = false;
  let repairPending = false;
  let repairTools = 0;
  let repairs = 0;
  let repairLimit = 2;
  let reviewCalls = [];
  let partial = false;
  let reviewInFlight = false;
  let evidenceRevision = 0;
  const invalidate = () => {
    for (const check of checks.values()) {
      if (check.passed) check.issue = "stale after changes";
      check.passed = false;
    }
    for (const bc of browserChecks) {
      if (bc.passed) bc.issue = "stale after changes";
      bc.passed = false;
    }
  };
  const outstanding = () => [...checks.values()].filter(c => !c.passed).map(c => c.number);
  const outstandingBrowserChecks = () => browserChecks.filter(c => !c.passed);
  const loadChecks = plan => {
    checks = new Map();
    browserChecks = Array.isArray(plan?.browserChecks)
      ? plan.browserChecks
          .filter(b => b && typeof b.label === "string" && b.label.trim())
          .map((b, i) => ({
            number: i + 1,
            label: b.label.trim(),
            routes: Array.isArray(b.routes) ? b.routes : [],
            passed: false,
            issue: undefined
          }))
      : [];
    browserVerifyTargets = new Map();
    lastBrowserVerifyFailure = undefined;
    pendingTools.clear();
    evidenceRevision++;
    reviewInFlight = false;
    missingReport = undefined;
    recoveredTail = false;
    failedCheck = pendingFailure = undefined;
    repairNeeded = repairPending = false;
    repairTools = repairs = 0;
    repairLimit = 2;
    reviewCalls = [];
    partial = false;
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
      cause: state.cause ?? (state.status === "max_rounds" ? "limit" : state.status === "interrupted" ? "interrupted" : "blocked"),
      edits:reviewCalls.length, progress:state.progress,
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
      state.active ? JSON.stringify({...state, ...(repairs ? {repairs,repairLimit} : {}), ...(checks.size ? {
        checkProgress: {total:checks.size, passed:checks.size-outstanding().length}
      } : {})}) : undefined
    );
  };

  const persistState = () => {
    pi.appendEntry(GOAL_STATE_CUSTOM_TYPE, { ...state,
      ...(approvedPlan && (reviewCalls.length || partial) ? {reviewCalls:[...reviewCalls],partial} : {})
    });
  };

  const activate = (goal, maxRounds, ctx, approved, round = 1, boardId = undefined) => {
    const now = Date.now();
    state = {
      active:true, goal, maxRounds, round, startedAt:now, updatedAt:now, status:"running",
      sessionId:ctx?.sessionManager?.getSessionId?.(),
      ...(boardId ? { boardId } : {}),
      ...(approved ? {planRevision:approved.revision, planLeaf:approved.leafId} : {})
    };
    recovery = undefined;
    approvedPlan = approved?.plan;
    loadChecks(approvedPlan);
    if (approved?.reviewCalls) {
      reviewCalls = approved.reviewCalls;
      partial = approved.partial;
    }
    pendingStart = null;
    failures.length = 0;
    settledInCurrentRun = false;
    preserveNextAbort = false;
    persistState();
    publishStatus(ctx);
  };

  getSharedExtensionBus(pi)?.on(PLAN_GOAL_EVENT, provide => {
    if (state.active || pendingStart) return;
    provide((approved, ctx, boardId) => {
      // Keep model-authored plan text in the user turn, outside the system directive.
      activate("执行用户已批准的第 " + approved.revision + " 版方案并逐项验证", GOAL_DEFAULT_MAX_ROUNDS, ctx, approved, 1, boardId);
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
    if (!state.active) return;
    if (!approvedPlan) {
      if (event.toolCallId && classifyTool(event).affectsEvidence) pendingTools.add(event.toolCallId);
      return;
    }
    if (reviewInFlight) {
      return {block:true,reason:"Wait for the current acceptance review to finish first."};
    }
    const {check,affectsEvidence} = classifyTool(event);
    if (!affectsEvidence) return;
    // Count a corrective cycle only after a failed check or rejected review.
    // Several related edits may share a cycle, but not an unlimited stream of writes.
    const retry = check && ["failed","negative report","truncated"].includes(check.issue);
    if ((repairNeeded && (!check || retry)) || (repairs && !check)) {
      if (repairPending) return {block:true,reason:"Wait for the current repair authorization."};
      const active = state;
      repairPending = true;
      const gate = await studioReview(ctx,state,{action:"repair"});
      repairPending = false;
      if (state !== active || !state.active) return {block:true,reason:"The goal changed."};
      repairLimit = gate?.limit === 1 ? 1 : 2;
      const unavailable = process.env.PI_STUDIO_GOAL_REVIEW === "1" && !gate?.limit;
      let reason;
      if (unavailable || gate?.stop === "authorization") reason = "无法确认修复授权，目标已暂停。";
      else if (gate?.stop) reason = "修复费用已达预算或无法核算，目标已暂停。";
      else if ((repairNeeded && repairs >= repairLimit) || (!repairNeeded && repairTools >= 6)) {
        reason = "已达到自动修复上限，请核对当前改动后继续。";
      }
      if (reason) {
        settledInCurrentRun = true;
        deactivate("blocked",{reason,cause:unavailable || gate?.stop === "authorization" ? "authorization"
          : gate?.stop ? "budget" : "repair"},ctx);
        return {block:true,reason:reason+" Stop and report the unresolved issue."};
      }
      if (repairNeeded) {
        repairs++;
        repairTools = 0;
        repairNeeded = false;
      }
      repairTools++;
    }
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
    pendingTools.delete(event.toolCallId);
    if (!state.active) return;
    const { check, isBrowserVerify, affectsEvidence } = classifyTool(event);

    if (isBrowserVerify) {
      const bv = event.details?.browserVerify;
      const targetKey = `${bv?.origin || ""}|${(bv?.label || "").trim().toLowerCase()}`;
      if (bv && bv.passed === true && event.isError !== true) {
        browserVerifyTargets.set(targetKey, true);
        lastBrowserVerifyFailure = undefined;
        const ranRoutes = new Set(Array.isArray(bv.results) ? bv.results.map(r => r?.route).filter(Boolean) : []);
        for (const bc of browserChecks) {
          if (bc.passed) continue;
          const labelMatch = bv.label && bv.label.trim().toLowerCase() === bc.label.toLowerCase();
          const routesMatch = !bc.routes.length || bc.routes.every(r => ranRoutes.has(r));
          if (labelMatch || routesMatch) {
            bc.passed = true;
            bc.issue = undefined;
          }
        }
        if (!outstanding().length && !outstandingBrowserChecks().length) repairNeeded = false;
      } else {
        browserVerifyTargets.set(targetKey, false);
        const issues = Array.isArray(bv?.issues) && bv.issues.length
          ? bv.issues
          : [typeof event.content?.[0]?.text === "string" ? event.content[0].text.slice(0, 240) : "browser_verify failed"];
        lastBrowserVerifyFailure = {
          origin: bv?.origin || "",
          label: bv?.label || "",
          issues
        };
        for (const bc of browserChecks) {
          if (!bc.passed) bc.issue = issues[0] || "browser_verify failed";
        }
        repairNeeded = true;
      }
      publishStatus(ctx);
      return;
    }

    if (!approvedPlan) return;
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
      if (issue) {
        repairNeeded = true;
        failedCheck = {number:check.number,cause:checkFailure(event)};
      } else {
        if (failedCheck?.number === check.number) failedCheck = undefined;
        if (!outstanding().length) repairNeeded = false;
      }
    } else if (affectsEvidence) {
      if (!trackEdit(reviewCalls,event)) partial = true;
      evidenceRevision++;
      invalidate();
    } else return;
    publishStatus(ctx);
  });

  const deactivate = (status, extra = {}, ctx) => {
    const progress = checks.size ? {total:checks.size,passed:checks.size-outstanding().length,
      failed:failedCheck?.number} : undefined;
    state = {
      ...state,
      progress,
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
    let tail = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry?.type === "custom" && entry.customType === GOAL_STATE_CUSTOM_TYPE && entry.data && typeof entry.data === "object") {
        restored = {
          ...createIdleGoalState(),
          ...entry.data
        };
        tail = i + 1;
        break;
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
    if (approvedPlan) {
      reviewCalls = Array.isArray(state.reviewCalls) ? state.reviewCalls.slice(0,128).filter(id => typeof id === "string") : [];
      partial = !!state.partial;
    }
    if (restored.active) {
      recoveredTail = !!approvedPlan;
      const work = interruptedWork(entries,tail,reviewCalls,
        name => invalidatingTools.has(name) || name === "bash" || name === "powershell");
      partial ||= work.partial;
      if (work.uncertain) state.cause = "uncertain";
    }
    offerRecovery();
    failures.length = 0;
    settledInCurrentRun = false;
    pendingStart = null;
    preserveNextAbort = false;
    publishStatus(ctx);
  };

  pi.on("session_start", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_switch", (_event, ctx) => restoreFromBranch(ctx));
  pi.on("session_tree", (_event, ctx) => restoreFromBranch(ctx));

  pi.registerCommand("goal", {
    description: "自主目标模式：持续推进并验证直到达标（支持 --max-rounds N / edit / status / resume / dismiss / stop）",
    async handler(args, ctx) {
      if (typeof args === "string" && args.trim() === "_preserve") {
        if (state.active) preserveNextAbort = true;
        return;
      }

      const applyGoalEdit = ({ objective, maxRounds, boardId, steer = true }) => {
        const canEditActive = state.active && !settledInCurrentRun;
        const canEditPaused = !state.active && Boolean(recovery);
        if (!canEditActive && !canEditPaused) {
          ctx?.ui?.notify?.("当前没有进行中或暂停的目标可编辑。", "warning");
          return;
        }
        const cleanGoal = typeof objective === "string" ? objective.trim().slice(0, 4000) : "";
        const hasRounds = typeof maxRounds === "number" && Number.isFinite(maxRounds);
        const cleanBoardId = typeof boardId === "string" ? boardId.trim() : "";
        if (!cleanGoal && !hasRounds && !cleanBoardId) {
          ctx?.ui?.notify?.("请填写新的目标描述或新的最大轮次（--max-rounds N）。", "warning");
          return;
        }
        const prevGoal = state.goal;
        const nextGoal = cleanGoal || state.goal;
        const nextBoardId = cleanBoardId || state.boardId;
        let nextMaxRounds = hasRounds ? clampMaxRounds(maxRounds) : state.maxRounds;
        if (nextMaxRounds < state.round) {
          nextMaxRounds = state.round;
        }
        const goalChanged = nextGoal !== prevGoal;
        const roundsChanged = nextMaxRounds !== state.maxRounds;
        const boardChanged = nextBoardId !== state.boardId;
        if (!goalChanged && !roundsChanged && !boardChanged) {
          ctx?.ui?.notify?.("目标内容与轮次上限均未发生变化。", "info");
          return;
        }

        state = {
          ...state,
          goal: nextGoal,
          maxRounds: nextMaxRounds,
          ...(nextBoardId ? { boardId: nextBoardId } : {}),
          updatedAt: Date.now()
        };

        if (canEditActive) {
          failures.length = 0;
          missingReport = undefined;
          failedCheck = undefined;
          lastBrowserVerifyFailure = undefined;
          persistState();
          publishStatus(ctx);
          const isRunningNow = Boolean(ctx?.isIdle && !ctx.isIdle());
          if (steer && isRunningNow) {
            void pi.sendUserMessage(buildGoalEditSteerMessage(prevGoal, state), { deliverAs: "steer" });
          }
          ctx?.ui?.notify?.(
            goalChanged && roundsChanged
              ? `已更新目标与轮次上限（${state.round}/${state.maxRounds} 轮）。`
              : goalChanged
                ? "已中途更新当前目标，Agent 将按新目标推进。"
                : `已更新目标轮次上限至 ${state.maxRounds} 轮。`,
            "info"
          );
          return;
        }

        // Paused / recoverable goal: update checkpoint in place without auto-starting a turn.
        offerRecovery();
        persistState();
        publishStatus(ctx);
        ctx?.ui?.notify?.("已更新暂停目标，点击「继续目标」即可按新目标续跑。", "info");
      };

      if (typeof args === "string" && args.trimStart().startsWith("_edit ")) {
        const rawJson = args.trimStart().slice("_edit ".length).trim();
        try {
          const payload = JSON.parse(rawJson);
          applyGoalEdit({
            objective: typeof payload?.goal === "string" ? payload.goal : undefined,
            maxRounds: typeof payload?.maxRounds === "number" ? payload.maxRounds : undefined,
            steer: payload?.steer !== false
          });
        } catch {
          ctx?.ui?.notify?.("编辑目标参数无效。", "warning");
        }
        return;
      }

      const parsed = parseGoalArgs(args);

      if (parsed.action === "edit") {
        applyGoalEdit({
          objective: parsed.objective || undefined,
          maxRounds: parsed.hasMaxRounds ? parsed.maxRounds : undefined,
          boardId: parsed.hasBoardId ? parsed.boardId : undefined,
          steer: true
        });
        return;
      }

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
          revision:state.planRevision, leafId:state.planLeaf, plan:approvedPlan, reviewCalls, partial
        }, round, state.boardId);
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

      const userPrompt = `${GOAL_COMMAND}${parsed.boardId ? ` --board ${parsed.boardId}` : ""}${parsed.maxRounds !== GOAL_DEFAULT_MAX_ROUNDS ? ` --max-rounds ${parsed.maxRounds}` : ""} ${parsed.objective}`;
      const isBusyNow = Boolean(ctx?.isIdle && !ctx.isIdle());

      if (isBusyNow) {
        // Queue activation until this queued /goal run starts so the prior turn's agent_end cannot interfere.
        pendingStart = {
          goal: parsed.objective,
          maxRounds: parsed.maxRounds,
          ...(parsed.boardId ? { boardId: parsed.boardId } : {})
        };
        bindWorkflowSkills(pi, userPrompt);
        void pi.sendUserMessage(userPrompt, { deliverAs: "followUp" });
        return;
      }

      activate(parsed.objective, parsed.maxRounds, ctx, undefined, 1, parsed.boardId);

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
      if (pendingTools.size || repairPending) return {isError:true,content:[{type:"text",text:"Wait for pending tools before verification."}]};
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
        let report;
        if (approvedPlan && (reviewCalls.length || partial)) {
          report = await studioReview(ctx,state,{
            action:"review",calls:reviewCalls,partial,
            paths:(approvedPlan.files ?? []).filter(file=>file.action!=="verify").slice(0,48).map(file=>file.path)
          },_signal);
          if (stale()) return changed;
          if (!report || !Array.isArray(report.blockers) || !Array.isArray(report.manual)) {
            report = {reviewed:0,outside:0,partial:true,blockers:[],manual:["本地复核不可用，请核对文件改动"]};
          }
        }
        const missing = rejection(approvedPlan,checks,files.conflicts,report?.blockers);
        const pendingBrowser = outstandingBrowserChecks();
        let boardIssueText = "";
        let boardReasonText = "";
        if (state.boardId) {
          const boardGate = await studioReview(ctx, state, { action: "check_board", boardId: state.boardId }, _signal);
          if (stale()) return changed;
          if (!boardGate || boardGate.ok !== true) {
            if (Array.isArray(boardGate?.remainingNodes) && boardGate.remainingNodes.length > 0) {
              const listText = boardGate.remainingNodes
                .map((n) => `${n.id} ("${n.title}" [${n.status}${n.ready ? ", ready" : ""}])`)
                .join(", ");
              boardIssueText = `Bound task board "${state.boardId}" (.pi/tasks/${state.boardId}.json) still has ${boardGate.remainingNodes.length} unfinished required node(s): ${listText}. Complete every required node via \`task_board({ action: "complete_node", boardId: "${state.boardId}", nodeId: "...", contractNotes: "..." })\` before calling \`goal_complete\`.`;
              boardReasonText = `任务板「${state.boardId}」仍有未完成必选节点：${boardGate.remainingNodes.map((n) => n.id).join("、")}`;
            } else {
              const errMsg = typeof boardGate?.error === "string" && boardGate.error ? boardGate.error : `无法核验任务板 ${state.boardId}`;
              boardIssueText = `Bound task board "${state.boardId}" verification failed: ${errMsg}`;
              boardReasonText = `任务板核验未通过 · ${errMsg}`;
            }
          }
        }
        if (missing || lastBrowserVerifyFailure || pendingBrowser.length > 0 || boardIssueText) {
          const browserIssues = [];
          if (lastBrowserVerifyFailure) {
            browserIssues.push(`Browser verification failed: ${lastBrowserVerifyFailure.issues.slice(0, 4).join("; ")}`);
          }
          if (pendingBrowser.length > 0) {
            browserIssues.push(
              `Pending declared browser checks: ${pendingBrowser.map(b => `B${b.number} (${b.label}: ${b.issue || "not verified after latest edit"})`).join(", ")}`
            );
          }
          const combinedKey = JSON.stringify([missing?.key ?? "", browserIssues, boardIssueText]);
          const combinedReason = [
            missing?.reason,
            boardReasonText,
            lastBrowserVerifyFailure ? `浏览器验收未通过 · ${lastBrowserVerifyFailure.issues[0] || "存在页面报错或溢出"}` : "",
            pendingBrowser.length ? `待复验浏览器项 B${pendingBrowser.map(b => b.number).join("、B")}` : ""
          ].filter(Boolean).join(" · ");
          if (combinedKey === missingReport) {
            const reason = "验收未通过，已暂停。" + combinedReason;
            settledInCurrentRun = true;
            deactivate("blocked",{reason,cause:failedCheck?.cause ?? "review"},ctx);
            ctx?.ui?.notify?.(reason,"warning");
            return {isError:true,content:[{type:"text",text:reason}]};
          }
          missingReport = combinedKey;
          repairNeeded = true;
          publishStatus(ctx);
          const combinedText = [
            missing ? missing.text : "Completion not recorded.",
            ...(boardIssueText ? [boardIssueText] : []),
            ...browserIssues,
            ...(browserIssues.length > 0
              ? ["Fix the reported UI/runtime/layout defects and rerun `browser_verify` until passed=true before calling `goal_complete`."]
              : [])
          ].join("\n");
          return {isError:true,content:[{type:"text",text:combinedText}]};
        }
        const manual = (approvedPlan?.verification ?? []).flatMap((text,i) =>
          checks.has(text) ? [] : ["#" + (i+1) + " · " + text]);
        manual.push(...files.manual,...(report?.manual ?? []));
        if (manual.length) {
          let confirmed = false;
          try {
            const payload = report?.focusPath ? {items:manual,focusPath:report.focusPath} : manual;
            confirmed = await ctx.ui.confirm(GOAL_REVIEW_TITLE, JSON.stringify(payload), {signal:_signal});
          } catch { /* An unavailable UI cannot grant approval. */ }
          if (stale()) return changed;
          const after = await auditFiles(approvedPlan,ctx.cwd);
          if (stale()) return changed;
          if (confirmed !== true || after.stamp !== files.stamp) {
            const reason = confirmed === true ? "核对期间文件已变化，请重新验证。" : "手动验收尚未确认，请核对后继续。";
            settledInCurrentRun = true;
            deactivate("blocked",{reason,cause:failedCheck?.cause ?? "review"},ctx);
            return {isError:true,content:[{type:"text",text:reason}]};
          }
        }
        // Deterministic PreGoalComplete lifecycle hooks run right before acceptance finalizes.
        let preGoalGatePromise;
        getSharedExtensionBus(pi)?.emit(PRE_GOAL_COMPLETE_BUS_EVENT, {
          ctx,
          goal: state.goal,
          summary,
          verification,
          respond: (promise) => { preGoalGatePromise = promise; }
        });
        if (preGoalGatePromise) {
          const gateRes = await preGoalGatePromise;
          if (stale()) return changed;
          if (gateRes?.blocked) {
            repairNeeded = true;
            publishStatus(ctx);
            return {
              isError: true,
              content: [{
                type: "text",
                text: `Completion not recorded. PreGoalComplete Hook blocked completion:\n${gateRes.blockReason || "Hook rejected goal_complete."}`
              }]
            };
          }
        }
        const targetVerdicts = [...browserVerifyTargets.values()];
        const browserAcceptance =
          browserChecks.length > 0 || targetVerdicts.length > 0
            ? {
                total: browserChecks.length > 0 ? browserChecks.length : targetVerdicts.length,
                passed: browserChecks.length > 0
                  ? browserChecks.filter(b => b.passed).length
                  : targetVerdicts.filter(Boolean).length,
                failed: browserChecks.length > 0
                  ? browserChecks.filter(b => !b.passed).length
                  : targetVerdicts.filter(v => !v).length
              }
            : undefined;
        settledInCurrentRun = true;
        deactivate("completed", { summary, verification, ...(approvedPlan || browserAcceptance ? {
          acceptance:{
            commands:checks.size,
            manual:manual.length,
            requirements:approvedPlan?.requirements?.length ?? 0,
            reviewed:report?.reviewed ?? 0,
            outside:report?.outside ?? 0,
            partial:!!report?.partial,
            repairs,
            ...(browserAcceptance ? { browserChecks: browserAcceptance } : {})
          }
        } : {}) }, ctx);
        getSharedExtensionBus(pi)?.emit(TASK_COMPLETED_BUS_EVENT, {
          ctx,
          goal: state.goal,
          summary,
          verification
        });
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
      deactivate("blocked", { reason: fullReason, cause:failedCheck?.cause ?? "blocked" }, ctx);
      if (process.env.PI_STUDIO_GOAL_REVIEW !== "1") ctx?.ui?.notify?.(`目标模式已暂停：${fullReason}`, "warning");
      return {
        content: [{ type: "text", text: `Goal paused due to blocker: ${fullReason}` }]
      };
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    settledInCurrentRun = false;
    preserveNextAbort = false;
    // Close the interrupted branch tail before unrelated chat adds more edits.
    if (recoveredTail && !state.active && recovery) {
      persistState();
      recoveredTail = false;
    }
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    if (pendingStart && /^\s*\/goal(?=\s|$)/i.test(promptText)) {
      activate(pendingStart.goal, pendingStart.maxRounds, ctx, undefined, 1, pendingStart.boardId);
    }
    publishStatus(ctx);
    if (!state.active) return undefined;
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    const directive = buildGoalSystemDirective(state);
    return {
      systemPrompt: current ? `${current}\n\n${directive}` : directive
    };
  });

  // Pi's extension agent_end can precede automatic retries and compaction.
  // Only surface the last failure after Pi has exhausted its own policy.
  pi.on("agent_settled", (event, ctx) => {
    const cause = pendingFailure;
    pendingFailure = undefined;
    if (!cause || !state.active || settledInCurrentRun) return;
    if (cause === "uncertain") partial = true;
    const stopped = event?.aborted && cause !== "uncertain";
    deactivate(stopped ? "interrupted" : "error", {cause:stopped ? "interrupted" : cause}, ctx);
  });

  pi.on("agent_end", (event, ctx) => {
    pendingFailure = undefined;
    if (!state.active || settledInCurrentRun || event?.willRetry === true) return;
    const uncertain = pendingTools.size > 0;
    pendingTools.clear();

    const messages = Array.isArray(event?.messages) ? event.messages : [];
    const lastAssistant = [...messages].reverse().find((m) => m && m.role === "assistant");
    const stopReason = typeof lastAssistant?.stopReason === "string" ? lastAssistant.stopReason : "";

    if (stopReason === "aborted") {
      if (preserveNextAbort) {
        preserveNextAbort = false;
        failures.length = 0;
        return;
      }
      if (uncertain) partial = true;
      deactivate("interrupted", { reason: "任务被中断，目标模式已暂停",cause:uncertain ? "uncertain" : "interrupted" }, ctx);
      ctx?.ui?.notify?.("任务被中断，目标模式已暂停", "info");
      return;
    }

    if (stopReason === "error" || uncertain) {
      // Pi owns transport retries. Do not start a second goal-level retry loop
      // after a terminal provider failure or a tool whose outcome is unknown.
      pendingFailure = uncertain ? "uncertain" : modelFailure(lastAssistant.errorMessage) ?? "provider";
      return;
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
      deactivate("blocked", { reason,cause:failedCheck?.cause ?? "repeated" }, ctx);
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
