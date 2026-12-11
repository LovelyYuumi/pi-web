import { bindWorkflowSkills } from "./multi-skill.mjs";

export const EXPORT_COMMAND = "/export";
export const EXPORT_CUSTOM_TYPE = "pi-studio-export";

function looksLikeMarkdownPath(token) {
  if (!token || token.startsWith("-")) return false;
  return token.toLowerCase().endsWith(".md") || token.includes("/");
}

/**
 * Parses `/export [--raw] [--save [relPath.md]] [focus...]`.
 */
export function parseExportArgs(rawArgs) {
  const args = typeof rawArgs === "string" ? rawArgs.trim() : "";
  let raw = false;
  let save = false;
  let savePath;
  const focusTokens = [];

  const tokens = args ? args.split(/\s+/) : [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--raw") {
      raw = true;
      continue;
    }
    if (token === "--save") {
      save = true;
      const next = tokens[i + 1];
      if (next && looksLikeMarkdownPath(next)) {
        savePath = next;
        i++;
      }
      continue;
    }
    if (token.startsWith("--save=")) {
      save = true;
      const candidate = token.slice("--save=".length).trim();
      if (candidate) savePath = candidate;
      continue;
    }
    focusTokens.push(token);
  }

  return {
    raw,
    save,
    ...(savePath ? { savePath } : {}),
    focus: focusTokens.join(" ").trim()
  };
}

export function redactExportSecrets(text) {
  if (typeof text !== "string" || !text) return "";
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g, "[REDACTED_TOKEN]")
    .replace(/(["']?(?:api[_-]?key|x-api-key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|cookie|set-cookie|authorization|password|passwd|private[_-]?key)["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic)\s+)?([^\s"'`,;}\]\n]{6,})(["']?)/gi, "$1[REDACTED]$3");
}

function extractBranchEntryText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (item && typeof item === "object" && item.type === "text" && typeof item.text === "string") {
      parts.push(item.text);
    }
  }
  return parts.join("\n").trim();
}

function buildBranchRawTranscript(ctx) {
  const entries = ctx?.sessionManager?.getBranch?.() ?? [];
  const cwd = ctx?.cwd || "";
  const lines = [
    "# Session Raw Transcript",
    "",
    ...(cwd ? [`- Workspace: \`${cwd}\``] : []),
    `- Exported At: ${new Date().toISOString()}`,
    ""
  ];
  let idx = 0;
  for (const entry of entries) {
    const msg = entry?.type === "message" ? entry.message : entry;
    if (!msg || typeof msg !== "object") continue;
    const role = msg.role;
    if (role !== "user" && role !== "assistant") continue;
    const body = extractBranchEntryText(msg.content);
    if (!body) continue;
    if (role === "user") {
      idx++;
      lines.push("---", "", `## Turn ${idx}`, "", "### User", "", body, "");
    } else {
      lines.push("### Assistant", "", body, "");
    }
  }
  return redactExportSecrets(lines.join("\n"));
}

function buildExportFilenameLocal(mode) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${mode === "raw" ? "transcript" : "handoff"}-${stamp}.md`;
}

export const SESSION_EXPORT_SYSTEM_DIRECTIVE = [
  "[Pi Studio · Cross-Agent Session Handoff Export (/export)]",
  "The user invoked /export to summarize the current session into a self-contained, ready-to-paste Cross-Agent Handoff document (for Codex, Claude Code, Antigravity, Cursor, or a fresh Pi session).",
  "",
  "Mandatory rules:",
  "1. READ-ONLY with respect to the workspace: Do NOT edit/write/delete project files, run build/deploy/git-commit mutations, or change external state.",
  "2. Write in the primary language of the conversation (Chinese for Chinese conversations, English for English conversations).",
  "3. Start directly with a concise Handoff Preamble block telling the receiving agent that this is a verified session handoff, instructing it to inspect the listed files/paths first before making changes, and pointing it straight to the Next Steps section.",
  "4. Structure the rest of the Markdown clearly with these exact sections:",
  "   - ## Objective & Current Status",
  "   - ## Completed Work (exact file paths, key symbols, commits/tags)",
  "   - ## Key Findings, Decisions & Constraints",
  "   - ## Errors Encountered & Rejected Approaches",
  "   - ## Exact Next Steps & Verification Commands",
  "   - ## Workspace & Environment State",
  "5. STRICT SECRET HYGIENE: NEVER include API keys, OAuth tokens, cookies, passwords, private keys, or raw auth IDs. Replace sensitive values with [REDACTED] if needed.",
  "6. Output clean Markdown directly as your response — do NOT wrap the entire handoff document in an outer ```markdown fenced block."
].join("\n");

export default function (pi) {
  pi.registerCommand("export", {
    description: "总结并导出跨 Agent 交接文档（支持 --raw 原始记录 / --save [路径] / 侧重点说明）",
    async handler(args, ctx) {
      const parsed = parseExportArgs(args);
      if (parsed.raw) {
        const markdown = buildBranchRawTranscript(ctx);
        const filename = buildExportFilenameLocal("raw");
        void pi.sendMessage(
          {
            customType: EXPORT_CUSTOM_TYPE,
            content: markdown,
            display: true,
            details: {
              mode: "raw",
              filename,
              ...(parsed.save ? { save: true } : {}),
              ...(parsed.savePath ? { savePath: parsed.savePath } : {})
            }
          },
          { triggerTurn: false }
        );
        return;
      }

      const parts = [EXPORT_COMMAND];
      if (parsed.save) {
        parts.push(parsed.savePath ? `--save ${parsed.savePath}` : "--save");
      }
      if (parsed.focus) {
        parts.push(parsed.focus);
      }
      const userPrompt = parts.join(" ");
      bindWorkflowSkills(pi, userPrompt);
      // Do NOT await sendUserMessage inside command.handler — rpc-mode awaits handler before replying.
      void pi.sendUserMessage(
        userPrompt,
        ctx?.isIdle && !ctx.isIdle() ? { deliverAs: "followUp" } : undefined
      );
    }
  });

  pi.on("before_agent_start", (event) => {
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    const parsedFromPrompt = /^\s*\/export(?=\s|$)/i.test(promptText)
      ? parseExportArgs(promptText.replace(/^\s*\/export(?=\s|$)[ \t]?/i, ""))
      : undefined;
    if (!parsedFromPrompt || parsedFromPrompt.raw) return undefined;

    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    return {
      systemPrompt: current ? `${current}\n\n${SESSION_EXPORT_SYSTEM_DIRECTIVE}` : SESSION_EXPORT_SYSTEM_DIRECTIVE
    };
  });
}
