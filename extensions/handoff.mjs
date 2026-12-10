import { sliceActiveBranch } from "./context-inspect.mjs";

export const HANDOFF_COMMAND = "pi-studio-handoff";
export const HANDOFF_STATUS_KEY = "pi-studio-handoff";

const MAX_SERIALIZED_CHARS = 48_000;
const PER_TOOL_RESULT_CHAR_CAP = 600;
const HANDOFF_TIMEOUT_MS = 75_000;

export function parseHandoffPayload(rawArgs) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") return null;
    const reqId = typeof parsed.reqId === "string" ? parsed.reqId.trim() : "";
    if (!reqId) return null;
    return {
      reqId,
      goal: typeof parsed.goal === "string" ? parsed.goal.trim() : "",
      language: parsed.language === "en" ? "en" : "zh-CN",
      sourceSessionTitle: typeof parsed.sourceSessionTitle === "string" ? parsed.sourceSessionTitle.trim() : ""
    };
  } catch {
    return null;
  }
}

function extractTextFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
      parts.push(item.text.trim());
    } else if (item.type === "image") {
      parts.push("[image]");
    }
  }
  return parts.join("\n");
}

function summarizeToolArgs(args) {
  if (!args || typeof args !== "object") return "";
  const keys = ["path", "filePath", "file", "command", "query", "url", "pattern"];
  const picked = [];
  for (const k of keys) {
    if (typeof args[k] === "string" && args[k].trim()) {
      const val = args[k].trim().replace(/\s+/g, " ");
      picked.push(`${k}=${val.length > 90 ? val.slice(0, 90) + "…" : val}`);
    }
  }
  return picked.join(", ");
}

/**
 * Serializes the active branch into a high-signal, bounded conversation transcript for handoff extraction.
 */
export function serializeBranchForHandoff(branch, maxChars = MAX_SERIALIZED_CHARS) {
  const { entries } = sliceActiveBranch(branch);
  const blocks = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "compaction" && typeof entry.summary === "string" && entry.summary.trim()) {
      blocks.push(`[Compaction Summary]\n${entry.summary.trim()}`);
      continue;
    }
    const msg = entry.type === "message" ? entry.message : entry;
    if (!msg || typeof msg !== "object") continue;
    if (msg.role === "user") {
      const text = extractTextFromContent(msg.content).trim();
      if (text) blocks.push(`[User]\n${text}`);
    } else if (msg.role === "assistant") {
      const lines = [];
      if (typeof msg.content === "string" && msg.content.trim()) {
        lines.push(msg.content.trim());
      } else if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (!part || typeof part !== "object") continue;
          if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            lines.push(part.text.trim());
          } else if (part.type === "toolCall" && typeof part.name === "string") {
            const argHint = summarizeToolArgs(part.arguments);
            lines.push(`(tool: ${part.name}${argHint ? ` ${argHint}` : ""})`);
          }
        }
      }
      if (lines.length > 0) blocks.push(`[Assistant]\n${lines.join("\n")}`);
    } else if (msg.role === "toolResult") {
      const text = extractTextFromContent(msg.content).trim();
      if (text) {
        const snippet = text.length > PER_TOOL_RESULT_CHAR_CAP
          ? `${text.slice(0, PER_TOOL_RESULT_CHAR_CAP)}… [truncated ${text.length - PER_TOOL_RESULT_CHAR_CAP} chars]`
          : text;
        blocks.push(`[ToolResult ${msg.toolName || "tool"}${msg.isError ? " ERROR" : ""}]\n${snippet}`);
      }
    }
  }

  if (blocks.length === 0) return "";
  const joined = blocks.join("\n\n");
  if (joined.length <= maxChars) return joined;

  // Keep opening context + most recent blocks when history is very long.
  const headBudget = Math.floor(maxChars * 0.25);
  const tailBudget = maxChars - headBudget - 64;
  const head = joined.slice(0, headBudget);
  const tail = joined.slice(-tailBudget);
  return `${head}\n\n[... middle conversation omitted for length ...]\n\n${tail}`;
}

export function deriveSuggestedTitle(goal, sourceSessionTitle, language = "zh-CN") {
  const cleanGoal = (goal || "").replace(/\s+/g, " ").trim();
  if (cleanGoal) {
    const short = cleanGoal.length > 36 ? `${cleanGoal.slice(0, 36)}…` : cleanGoal;
    return language === "en" ? `Handoff: ${short}` : `交接：${short}`;
  }
  const cleanSource = (sourceSessionTitle || "").replace(/\s+/g, " ").trim();
  if (cleanSource) {
    const stripped = cleanSource.replace(/^(?:交接：|Handoff:\s*)/i, "");
    const short = stripped.length > 32 ? `${stripped.slice(0, 32)}…` : stripped;
    return language === "en" ? `Handoff: ${short}` : `交接：${short}`;
  }
  return language === "en" ? "Handoff session" : "交接会话";
}

/**
 * Builds a clean, editable fallback handoff brief directly from the active branch
 * when the model completion API is unavailable or fails.
 */
export function buildFallbackHandoffBrief(branch, goal, language = "zh-CN") {
  const { entries } = sliceActiveBranch(branch);
  const userMsgs = [];
  const touchedFiles = new Set();
  let lastAssistant = "";

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const msg = entry.type === "message" ? entry.message : entry;
    if (!msg || typeof msg !== "object") continue;
    if (msg.role === "user") {
      const t = extractTextFromContent(msg.content).trim();
      if (t) userMsgs.push(t);
    } else if (msg.role === "assistant") {
      if (typeof msg.content === "string" && msg.content.trim()) {
        lastAssistant = msg.content.trim();
      } else if (Array.isArray(msg.content)) {
        const texts = [];
        for (const part of msg.content) {
          if (!part || typeof part !== "object") continue;
          if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
            texts.push(part.text.trim());
          } else if (part.type === "toolCall" && part.arguments && typeof part.arguments === "object") {
            const p = part.arguments.path || part.arguments.filePath || part.arguments.file;
            if (typeof p === "string" && p.trim()) touchedFiles.add(p.trim());
          }
        }
        if (texts.length > 0) lastAssistant = texts.join("\n");
      }
    }
  }

  const isEn = language === "en";
  const recentRequests = userMsgs.slice(-3).map((m) => `- ${m.replace(/\s+/g, " ").slice(0, 180)}`);
  const filesList = Array.from(touchedFiles).slice(0, 12).map((f) => `- \`${f}\``);
  const summaryClip = lastAssistant ? lastAssistant.slice(0, 600) + (lastAssistant.length > 600 ? "…" : "") : "";
  const nextTask = (goal || "").trim() || (isEn ? "Continue the unfinished work from the previous session." : "继续推进上一会话中尚未完成的工作。");

  if (isEn) {
    return [
      "## Context",
      recentRequests.length > 0 ? recentRequests.join("\n") : "- Continuing work from the previous session.",
      ...(filesList.length > 0 ? ["", "## Relevant Files", ...filesList] : []),
      ...(summaryClip ? ["", "## Latest Progress", summaryClip] : []),
      "",
      "## Next Task",
      nextTask
    ].join("\n");
  }

  return [
    "## 背景与目标",
    recentRequests.length > 0 ? recentRequests.join("\n") : "- 承接上一会话的上下文继续推进。",
    ...(filesList.length > 0 ? ["", "## 涉及文件", ...filesList] : []),
    ...(summaryClip ? ["", "## 最新进展", summaryClip] : []),
    "",
    "## 下一步任务",
    nextTask
  ].join("\n");
}

function buildHandoffSystemPrompt(language) {
  if (language === "en") {
    return `You are a context transfer assistant. Given a conversation history and the user's goal for a new thread, generate a focused, self-contained prompt that lets a fresh coding agent continue seamlessly without seeing the old thread.

Include:
1. ## Context & Key Decisions — concise summary of agreed decisions, findings, constraints, and current state
2. ## Relevant Files — exact file paths discussed or modified (omit if none)
3. ## Next Task — clear, actionable instructions based on the user's goal (or continuing unfinished work if no goal was given)

Rules:
- Output ONLY the prompt itself with zero preamble (no "Here is your handoff prompt").
- Never fabricate file paths, test results, or completed steps that did not happen.
- Redact secrets, tokens, or private credentials if any appeared.
- Keep it concise, structured, and immediately actionable.`;
  }

  return `你是一名上下文交接助手。请根据给定的历史对话和用户的下一步目标，提炼一份自包含、精炼的中文交接提示词，让全新会话里的编码助手无需翻看旧对话就能无缝继续工作。

输出结构：
1. ## 背景与关键结论 — 已确定的方案、重要发现、约束条件与当前进展
2. ## 涉及文件 — 对话中讨论或修改过的精确文件路径（若无则省略）
3. ## 下一步任务 — 清晰可执行的下一步要求（结合用户给出的目标；若未指定则承接当前未完成事项）

要求：
- 只输出交接提示词正文，不要加任何客套开场白（例如“以下是为你生成的提示词”）。
- 严格忠实于历史事实，不编造未验证的文件路径、测试结论或已完成步骤。
- 脱敏任何可能出现的密钥、Token 或凭据。
- 语言简洁清晰，信息密度高，可直接发送执行。`;
}

export default function (pi) {
  const publishResult = (ctx, payload) => {
    ctx?.ui?.setStatus?.(HANDOFF_STATUS_KEY, JSON.stringify(payload));
  };

  pi.registerCommand(HANDOFF_COMMAND, {
    description: "Internal Pi Studio handoff brief generator",
    async handler(args, ctx) {
      const payload = parseHandoffPayload(args);
      if (!payload) return;

      const branch = typeof ctx?.sessionManager?.getBranch === "function" ? ctx.sessionManager.getBranch() : [];
      const conversationText = serializeBranchForHandoff(branch);
      if (!conversationText) {
        publishResult(ctx, {
          reqId: payload.reqId,
          error: payload.language === "en" ? "No conversation history to hand off." : "当前会话暂无可交接的对话内容。"
        });
        return;
      }

      const model = ctx?.model;
      const modelLabel = model ? `${model.provider}/${model.id}` : undefined;
      const suggestedTitle = deriveSuggestedTitle(payload.goal, payload.sourceSessionTitle, payload.language);
      const completeFn =
        typeof ctx?.modelRegistry?.complete === "function"
          ? ctx.modelRegistry.complete.bind(ctx.modelRegistry)
          : null;

      if (!model || !completeFn) {
        publishResult(ctx, {
          reqId: payload.reqId,
          prompt: buildFallbackHandoffBrief(branch, payload.goal, payload.language),
          suggestedTitle,
          modelLabel,
          usedFallback: true
        });
        return;
      }

      try {
        const goalSection = payload.goal
          ? payload.language === "en"
            ? `## User's Goal for New Thread\n\n${payload.goal}`
            : `## 用户对新会话的下一步目标\n\n${payload.goal}`
          : payload.language === "en"
            ? "## User's Goal for New Thread\n\nContinue the unfinished work cleanly in a fresh context window."
            : "## 用户对新会话的下一步目标\n\n在全新上下文窗口中无缝继续推进当前未完成的工作。";

        const userMessage = {
          role: "user",
          content: [
            {
              type: "text",
              text: `## Conversation History\n\n${conversationText}\n\n${goalSection}`
            }
          ],
          timestamp: Date.now()
        };

        const response = await completeFn(
          model,
          {
            systemPrompt: buildHandoffSystemPrompt(payload.language),
            messages: [userMessage]
          },
          {
            signal: AbortSignal.timeout(HANDOFF_TIMEOUT_MS),
            cacheRetention: "none"
          }
        );

        const generated = Array.isArray(response?.content)
          ? response.content
              .filter((c) => c && c.type === "text" && typeof c.text === "string")
              .map((c) => c.text)
              .join("\n")
              .trim()
          : "";

        if (!generated || response?.stopReason === "aborted") {
          publishResult(ctx, {
            reqId: payload.reqId,
            prompt: buildFallbackHandoffBrief(branch, payload.goal, payload.language),
            suggestedTitle,
            modelLabel,
            usedFallback: true
          });
          return;
        }

        publishResult(ctx, {
          reqId: payload.reqId,
          prompt: generated,
          suggestedTitle,
          modelLabel,
          usedFallback: false
        });
      } catch {
        publishResult(ctx, {
          reqId: payload.reqId,
          prompt: buildFallbackHandoffBrief(branch, payload.goal, payload.language),
          suggestedTitle,
          modelLabel,
          usedFallback: true
        });
      }
    }
  });
}
