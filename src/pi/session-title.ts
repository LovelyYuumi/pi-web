import { PiRpcProcess } from "./rpc-process.js";

export const SESSION_TITLE_MAX_CHARS = 36;
const USER_EXCERPT_MAX_CHARS = 420;
const ASSISTANT_EXCERPT_MAX_CHARS = 240;
const DEFAULT_TITLE_TIMEOUT_MS = 15_000;

function clipChars(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) return trimmed;
  return chars.slice(0, maxChars).join("").trimEnd() + "…";
}

function escapeTagText(text: string): string {
  return text.replace(/<\/?(?:first_turn|user|assistant)>/gi, "");
}

/**
 * Builds a tightly bounded, prompt-injection-safe prompt for one-shot session title generation
 * modeled on Codex's ephemeral thread title generator (<= 900 chars, single-line concise title).
 */
export function buildSessionTitlePrompt(userMessage: string, assistantReply?: string): string {
  const userExcerpt = escapeTagText(clipChars(userMessage, USER_EXCERPT_MAX_CHARS));
  const replyExcerpt = assistantReply ? escapeTagText(clipChars(assistantReply, ASSISTANT_EXCERPT_MAX_CHARS)) : "";

  const lines = [
    `Generate a concise, single-line conversation title (at most ${SESSION_TITLE_MAX_CHARS} characters; for Chinese, prefer 4-14 characters; for English, under 6 words).`,
    "Write in the same language as the user's message.",
    "Summarize the core topic or task directly without filler prefixes.",
    "Output ONLY the plain title text — no quotes, no markdown, no prefixes like 'Title:' or '标题:', and no trailing punctuation.",
    "Do not answer the user's request.",
    "",
    "<first_turn>",
    `<user>${userExcerpt}</user>`
  ];
  if (replyExcerpt) {
    lines.push(`<assistant>${replyExcerpt}</assistant>`);
  }
  lines.push("</first_turn>");
  return lines.join("\n");
}

/**
 * Normalizes raw model output into a clean single-line session title bounded by Unicode codepoints.
 */
export function normalizeGeneratedSessionTitle(raw: string): string | undefined {
  if (!raw || typeof raw !== "string") return undefined;
  // Strip any inline thinking tags or markdown code fences first.
  const withoutThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const withoutFences = withoutThinking
    .replace(/^```[a-z0-9_-]*\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const firstLine = withoutFences
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return undefined;

  let cleaned = firstLine
    .replace(/^(?:\*\*|__)(.+?)(?:\*\*|__)$/, "$1")
    .replace(/^(?:[#>\-•]+\s*|\*\s+)+/, "")
    .replace(/^(?:\*\*|__)(.+?)(?:\*\*|__)$/, "$1")
    .replace(/^(?:title|session title|thread title|summary|标题|会话标题|对话标题|主题)\s*[:：\-—]\s*/i, "")
    .trim();

  // Unwrap surrounding quotes/brackets and trailing punctuation together (e.g. `「标题」。` or `"Title!"`).
  for (let i = 0; i < 3; i++) {
    const next = cleaned
      .replace(/[.?!。？！：:；;，,]+$/, "")
      .replace(/^["'`“”‘’《》「」『』【】]+/, "")
      .replace(/["'`“”‘’《》「」『』【】]+$/, "")
      .replace(/[.?!。？！：:；;，,]+$/, "")
      .trim();
    if (next === cleaned) break;
    cleaned = next;
  }

  cleaned = cleaned.replace(/\s+/g, " ").trim();

  if (!cleaned) return undefined;
  const chars = Array.from(cleaned);
  if (chars.length <= 1) return undefined;
  if (chars.length > SESSION_TITLE_MAX_CHARS) {
    cleaned = chars.slice(0, SESSION_TITLE_MAX_CHARS).join("").trim();
  }
  return cleaned || undefined;
}

function extractAssistantText(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") {
      parts.push(rec.text);
    }
  }
  return parts.join("");
}

export interface AutoSessionTitleOptions {
  piBin: string;
  cwd: string;
  agentDir?: string;
  userMessage: string;
  assistantReply?: string;
  model?: { provider: string; modelId: string };
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Runs a featherweight ephemeral `--no-session --no-tools --no-mcp` Pi completion with thinking turned off
 * to generate a concise title after a new session's first turn finishes. Never throws; returns undefined on failure.
 */
export async function generateAutoSessionTitle(options: AutoSessionTitleOptions): Promise<string | undefined> {
  if (options.signal?.aborted) return undefined;
  const userMessage = options.userMessage.trim();
  if (!userMessage) return undefined;

  const prompt = buildSessionTitlePrompt(userMessage, options.assistantReply);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TITLE_TIMEOUT_MS;
  const rpc = new PiRpcProcess({
    piBin: options.piBin,
    cwd: options.cwd,
    agentDir: options.agentDir,
    extraArgs: ["--no-extensions", "--no-mcp", "--no-tools", "--no-session", "--no-skills", "--no-prompt-templates"],
    ephemeralUsageSource: "title"
  });

  const onAbort = () => {
    void rpc.shutdown(300).catch(() => {});
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  let streamedText = "";
  let finalText = "";

  try {
    await rpc.start();
    if (options.signal?.aborted) return undefined;

    if (options.model?.provider && options.model?.modelId) {
      await rpc
        .sendCommand(
          {
            type: "set_model",
            provider: options.model.provider,
            modelId: options.model.modelId
          },
          6000
        )
        .catch(() => { throw new Error("无法使用指定的标题模型。"); });
      const state = await rpc.sendCommand<{model?: { provider:string; id:string }}>({ type: "get_state" });
      if (state.model?.provider !== options.model.provider || state.model.id !== options.model.modelId) return undefined;
    }

    // Turn off thinking so title generation uses minimal tokens and finishes fast.
    await rpc.sendCommand({ type: "set_thinking_level", level: "off" }, 4000).catch(() => {});

    if (options.signal?.aborted) return undefined;

    const done = new Promise<void>((resolveDone) => {
      const timer = setTimeout(() => {
        cleanup();
        resolveDone();
      }, timeoutMs);

      const onEvent = (record: Record<string, unknown>) => {
        const type = typeof record.type === "string" ? record.type : "";
        if (type === "message_update" && record.assistantMessageEvent && typeof record.assistantMessageEvent === "object") {
          const ev = record.assistantMessageEvent as Record<string, unknown>;
          if (ev.type === "text_delta" && typeof ev.delta === "string") {
            streamedText += ev.delta;
          }
        } else if (type === "message_end" && record.message && typeof record.message === "object") {
          const msg = record.message as Record<string, unknown>;
          if (msg.role === "assistant") {
            const text = extractAssistantText(msg);
            if (text.trim()) finalText = text;
          }
        } else if (type === "agent_end" || type === "agent_settled") {
          cleanup();
          resolveDone();
        }
      };

      const onExit = () => {
        cleanup();
        resolveDone();
      };

      const onAbortWait = () => {
        cleanup();
        resolveDone();
      };

      const cleanup = () => {
        clearTimeout(timer);
        rpc.off("event", onEvent);
        rpc.off("exit", onExit);
        options.signal?.removeEventListener("abort", onAbortWait);
      };

      rpc.on("event", onEvent);
      rpc.once("exit", onExit);
      options.signal?.addEventListener("abort", onAbortWait, { once: true });
    });

    await rpc.sendCommand({ type: "prompt", message: prompt }, 8000);
    await done;

    if (options.signal?.aborted) return undefined;
    return normalizeGeneratedSessionTitle(finalText || streamedText);
  } catch {
    return undefined;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await rpc.shutdown(600).catch(() => {});
  }
}
