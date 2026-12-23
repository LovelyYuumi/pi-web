/**
 * Pi Studio built-in Lifecycle Hooks extension bridge (`extensions/hooks-bridge.mjs`).
 *
 * Connects Pi's extension lifecycle (`session_start`, `input`, `before_agent_start`,
 * `tool_call`, `tool_result`, `agent_settled`) and `goal-mode.mjs` shared bus events
 * (`PreGoalComplete`, `TaskCompleted`) to deterministic user/project hooks while strictly
 * respecting Project Trust (`PI_STUDIO_PLAN_TRUST`).
 */

import {
  HOOK_STATUS_KEY,
  PRE_GOAL_COMPLETE_BUS_EVENT,
  TASK_COMPLETED_BUS_EVENT,
  executeHooksForEvent,
  loadEffectiveHooks
} from "./hooks-runtime.mjs";
import { getSharedExtensionBus } from "./permission-guard.mjs";

const TRUSTED_STATUSES = new Set(["approve", "saved_approved", "global_always"]);

function isProjectTrustedForHooks() {
  const trust = typeof process.env.PI_STUDIO_PLAN_TRUST === "string" ? process.env.PI_STUDIO_PLAN_TRUST.trim() : "";
  return TRUSTED_STATUSES.has(trust);
}

function extractFilePathFromInput(input) {
  if (!input || typeof input !== "object") return undefined;
  for (const key of ["path", "file_path", "filePath", "target", "filename"]) {
    if (typeof input[key] === "string" && input[key].trim()) {
      return input[key].trim();
    }
  }
  return undefined;
}

export default function hooksBridgeExtension(pi) {
  const agentDir = process.env.PI_STUDIO_AGENT_DIR || "";
  let cachedHooks = [];
  let pendingPromptContext = [];
  const toolInputById = new Map();

  const reloadHooks = (cwd) => {
    const effective = loadEffectiveHooks({
      agentDir,
      cwd: cwd || process.cwd(),
      projectTrusted: isProjectTrustedForHooks()
    });
    cachedHooks = effective.activeHooks;
    return effective;
  };

  const emitRecord = (ctx, record) => {
    try {
      ctx?.ui?.setStatus?.(HOOK_STATUS_KEY, JSON.stringify(record));
    } catch {
      // Status reporting is best-effort.
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    const cwd = ctx?.cwd || process.cwd();
    const effective = reloadHooks(cwd);
    if (effective.activeHooks.some((h) => h.event === "SessionStart")) {
      await executeHooksForEvent({
        event: "SessionStart",
        rules: effective.activeHooks,
        payload: {
          event: "SessionStart",
          cwd,
          sessionId: ctx?.sessionManager?.getSessionId?.() ?? ""
        },
        cwd,
        ctx,
        pi,
        onRecord: (rec) => emitRecord(ctx, rec)
      });
    }
  });

  pi.on("session_switch", (_event, ctx) => {
    toolInputById.clear();
    pendingPromptContext = [];
    reloadHooks(ctx?.cwd || process.cwd());
  });

  pi.on("input", async (event, ctx) => {
    const text = typeof event?.text === "string" ? event.text : "";
    // Never intercept built-in/studio slash commands.
    if (!text.trim() || /^\s*\//.test(text)) return undefined;
    const cwd = ctx?.cwd || process.cwd();
    reloadHooks(cwd);
    if (!cachedHooks.some((h) => h.event === "UserPromptSubmit")) return undefined;

    const result = await executeHooksForEvent({
      event: "UserPromptSubmit",
      rules: cachedHooks,
      payload: {
        event: "UserPromptSubmit",
        cwd,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? "",
        prompt: text.slice(0, 8192)
      },
      cwd,
      ctx,
      pi,
      onRecord: (rec) => emitRecord(ctx, rec)
    });

    if (result.blocked) {
      ctx?.ui?.notify?.(result.blockReason || "UserPromptSubmit Hook 阻断了本次提交。", "warning");
      return { action: "handled" };
    }
    if (result.additionalContext.length > 0) {
      pendingPromptContext = result.additionalContext;
    }
    return undefined;
  });

  pi.on("before_agent_start", (_event, ctx) => {
    reloadHooks(ctx?.cwd || process.cwd());
    if (pendingPromptContext.length === 0) return undefined;
    const injected = pendingPromptContext.join("\n\n");
    pendingPromptContext = [];
    // Inject via custom message rather than mutating systemPrompt so prompt caching stays warm.
    return {
      message: {
        customType: "pi-studio-hook-context",
        content: injected,
        display: false
      }
    };
  });

  pi.on("tool_call", async (event, ctx) => {
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    if (!toolName) return undefined;
    const filePath = extractFilePathFromInput(event?.input);
    if (event?.toolCallId) {
      toolInputById.set(String(event.toolCallId), { toolName, filePath, input: event.input });
      if (toolInputById.size > 256) {
        const oldest = toolInputById.keys().next().value;
        if (oldest !== undefined) toolInputById.delete(oldest);
      }
    }
    if (!cachedHooks.some((h) => h.event === "PreToolUse")) return undefined;

    const cwd = ctx?.cwd || process.cwd();
    const result = await executeHooksForEvent({
      event: "PreToolUse",
      rules: cachedHooks,
      payload: {
        event: "PreToolUse",
        cwd,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? "",
        toolName,
        toolCallId: event?.toolCallId ? String(event.toolCallId) : "",
        ...(event?.parentToolCallId ? { parentToolCallId: String(event.parentToolCallId) } : {}),
        ...(filePath ? { filePath } : {}),
        toolInput: event?.input ?? {}
      },
      cwd,
      ctx,
      pi,
      onRecord: (rec) => emitRecord(ctx, rec)
    });

    if (result.blocked) {
      return {
        block: true,
        reason: result.blockReason || `PreToolUse Hook 阻断了工具调用：${toolName}`
      };
    }
    return undefined;
  });

  pi.on("tool_result", async (event, ctx) => {
    const toolCallId = event?.toolCallId ? String(event.toolCallId) : "";
    const remembered = toolCallId ? toolInputById.get(toolCallId) : undefined;
    if (toolCallId) toolInputById.delete(toolCallId);

    if (!cachedHooks.some((h) => h.event === "PostToolUse")) return undefined;
    const toolName = typeof event?.toolName === "string" ? event.toolName : remembered?.toolName || "";
    const filePath = extractFilePathFromInput(event?.input) ?? remembered?.filePath;
    const cwd = ctx?.cwd || process.cwd();

    const result = await executeHooksForEvent({
      event: "PostToolUse",
      rules: cachedHooks,
      payload: {
        event: "PostToolUse",
        cwd,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? "",
        toolName,
        toolCallId,
        ...(event?.parentToolCallId ? { parentToolCallId: String(event.parentToolCallId) } : {}),
        ...(filePath ? { filePath } : {}),
        isError: Boolean(event?.isError),
        toolInput: event?.input ?? remembered?.input ?? {}
      },
      cwd,
      ctx,
      pi,
      onRecord: (rec) => emitRecord(ctx, rec)
    });

    const additions = [];
    if (result.blocked && result.blockReason) {
      additions.push(`[PostToolUse Hook 拦截] ${result.blockReason}`);
    }
    for (const ctxText of result.additionalContext) {
      additions.push(ctxText);
    }
    if (additions.length > 0) {
      const existingContent = Array.isArray(event?.content) ? event.content : [];
      return {
        content: [...existingContent, { type: "text", text: `\n${additions.join("\n")}` }],
        ...(result.blocked ? { isError: true } : {})
      };
    }
    return undefined;
  });

  pi.on("agent_settled", async (event, ctx) => {
    toolInputById.clear();
    if (!cachedHooks.some((h) => h.event === "Stop")) return undefined;
    const cwd = ctx?.cwd || process.cwd();
    const result = await executeHooksForEvent({
      event: "Stop",
      rules: cachedHooks,
      payload: {
        event: "Stop",
        cwd,
        sessionId: ctx?.sessionManager?.getSessionId?.() ?? "",
        aborted: Boolean(event?.aborted)
      },
      cwd,
      ctx,
      pi,
      onRecord: (rec) => emitRecord(ctx, rec)
    });
    if (result.blocked && result.blockReason) {
      ctx?.ui?.notify?.(result.blockReason, "warning");
    }
    return undefined;
  });

  const bus = getSharedExtensionBus(pi);
  bus?.on?.(PRE_GOAL_COMPLETE_BUS_EVENT, (req) => {
    if (!req || typeof req.respond !== "function") return;
    const cwd = req.ctx?.cwd || process.cwd();
    reloadHooks(cwd);
    if (!cachedHooks.some((h) => h.event === "PreGoalComplete")) {
      req.respond(Promise.resolve({ blocked: false }));
      return;
    }
    req.respond(
      executeHooksForEvent({
        event: "PreGoalComplete",
        rules: cachedHooks,
        payload: {
          event: "PreGoalComplete",
          cwd,
          sessionId: req.ctx?.sessionManager?.getSessionId?.() ?? "",
          goal: req.goal ?? "",
          summary: req.summary ?? "",
          verification: req.verification ?? ""
        },
        cwd,
        ctx: req.ctx,
        pi,
        onRecord: (rec) => emitRecord(req.ctx, rec)
      })
    );
  });

  bus?.on?.(TASK_COMPLETED_BUS_EVENT, (req) => {
    const cwd = req?.ctx?.cwd || process.cwd();
    reloadHooks(cwd);
    if (!cachedHooks.some((h) => h.event === "TaskCompleted")) return;
    void executeHooksForEvent({
      event: "TaskCompleted",
      rules: cachedHooks,
      payload: {
        event: "TaskCompleted",
        cwd,
        sessionId: req?.ctx?.sessionManager?.getSessionId?.() ?? "",
        goal: req?.goal ?? "",
        summary: req?.summary ?? ""
      },
      cwd,
      ctx: req?.ctx,
      pi,
      onRecord: (rec) => emitRecord(req?.ctx, rec)
    });
  });
}
