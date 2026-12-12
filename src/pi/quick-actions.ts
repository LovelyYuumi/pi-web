import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type {
  ProjectAgentsInitResponse,
  ProjectAgentsWriteResponse,
  SessionRecapResponse,
  SideQuestionMessage,
  SideQuestionResponse,
  Turn
} from "../shared/types.js";
import { redactMemorySecrets } from "./memory-store.js";
import { PiRpcProcess } from "./rpc-process.js";

const STATELESS_TIMEOUT_MS = 75_000;
const MAX_TRANSCRIPT_CHARS = 24_000;
const MAX_SIDE_HISTORY_TURNS = 10;
const MAX_SCAN_ENTRIES = 120;
const MAX_MANIFEST_SNIPPET_CHARS = 4_000;

const SKIP_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "target",
  "vendor",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  ".turbo",
  ".parcel-cache",
  "coverage",
  ".idea",
  ".vscode"
]);

const MANIFEST_FILES = [
  "package.json",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "Makefile",
  "justfile",
  "tsconfig.json",
  "README.md",
  "AGENTS.md",
  "CLAUDE.md"
] as const;

export type StatelessCompleteFn = (opts: {
  cwd: string;
  systemPrompt: string;
  userPrompt: string;
  modelSpec?: string;
  signal?: AbortSignal;
}) => Promise<{ text: string; modelLabel?: string }>;

function parseModelSpec(spec?: string): { provider: string; modelId: string } | undefined {
  const trimmed = (spec || "").trim();
  if (!trimmed) return undefined;
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined;
  return {
    provider: trimmed.slice(0, slash).trim(),
    modelId: trimmed.slice(slash + 1).trim()
  };
}

function extractLastAssistantText(messages: Array<Record<string, unknown>>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant") continue;
    if (typeof msg.content === "string" && msg.content.trim()) return msg.content.trim();
    if (Array.isArray(msg.content)) {
      const text = msg.content
        .filter(
          (p): p is { type: string; text: string } =>
            Boolean(
              p &&
                typeof p === "object" &&
                (p as { type?: string }).type === "text" &&
                typeof (p as { text?: unknown }).text === "string"
            )
        )
        .map((p) => p.text)
        .join("\n")
        .trim();
      if (text) return text;
    }
  }
  return "";
}

function extractFirstBalancedJsonObject(raw: string): string | null {
  const start = raw.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

function containsLeakedToolMarkup(raw: string): boolean {
  return /<[|｜]\s*DSML\s*[|｜]|<function_calls>|<tool_call>|<invoke\s+name=/i.test(raw);
}

function stripOuterMarkdownFence(raw: string): string {
  const trimmed = (raw || "").trim();
  const fence = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(trimmed);
  return fence?.[1] ? fence[1].trim() : trimmed;
}

function stripPreambleBeforeHeading(markdown: string): string {
  const trimmed = markdown.trim();
  if (!trimmed || trimmed.startsWith("#")) return trimmed;
  const headingMatch = /(?:^|\n)(#\s+[^\n]+)/.exec(trimmed);
  if (!headingMatch || headingMatch.index === undefined) return trimmed;
  // Strip short conversational preambles (<= 300 chars) preceding the first H1 heading.
  if (headingMatch.index <= 300) {
    const start = trimmed[headingMatch.index] === "\n" ? headingMatch.index + 1 : headingMatch.index;
    return trimmed.slice(start).trim();
  }
  return trimmed;
}

/**
 * Runs an isolated, zero-session, zero-tool Pi RPC completion so quick actions
 * (/btw, /recap, /init) never pollute or block the main conversation session.
 */
export async function runStatelessPiPrompt(opts: {
  execution?: import("../server/execution-policy.js").ExecutionPolicy;
  piBin: string;
  agentDir?: string;
  cwd: string;
  systemPrompt: string;
  userPrompt: string;
  modelSpec?: string;
  includeContextFiles?: boolean;
  signal?: AbortSignal;
}): Promise<{ text: string; modelLabel?: string }> {
  const extraArgs = [
    "--no-extensions",
    "--no-mcp",
    "--no-tools",
    "--no-skills",
    "--no-prompt-templates",
    "--no-themes",
    "--no-session",
    "--thinking",
    "off",
    "--system-prompt",
    opts.systemPrompt
  ];
  if (!opts.includeContextFiles) {
    extraArgs.unshift("--no-context-files");
  }
  const rpc = new PiRpcProcess({
    piBin: opts.piBin,
    cwd: opts.cwd,
    agentDir: opts.agentDir,
    extraArgs
  });

  const onAbort = () => {
    void rpc.shutdown();
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await rpc.start();
    const preferred = parseModelSpec(opts.modelSpec);
    if (preferred) {
      await rpc
        .sendCommand(
          { type: "set_model", provider: preferred.provider, modelId: preferred.modelId },
          8_000
        )
        .catch(() => { throw new Error("无法使用指定的快捷任务模型。"); });
    }
    await opts.execution?.prepareAuxiliary(rpc, opts.systemPrompt + opts.userPrompt, opts.modelSpec);
    const state = await rpc.sendCommand<{ model?: { provider?: string; id?: string; name?: string } }>(
      { type: "get_state" },
      8_000
    );
    if (!state?.model?.provider || !state?.model?.id) {
      throw new Error("未检测到可用的 Pi 模型，请先配置或登录模型。");
    }
    if (preferred && (state.model.provider !== preferred.provider || state.model.id !== preferred.modelId)) {
      throw new Error("快捷任务模型与所选模型不匹配。");
    }
    const modelLabel = state.model.name || `${state.model.provider}/${state.model.id}`;

    const settled = new Promise<void>((resolveDone, rejectDone) => {
      const timer = setTimeout(() => {
        cleanup();
        rejectDone(new Error("模型响应超时，请稍后重试。"));
      }, STATELESS_TIMEOUT_MS);

      const onEvent = (record: Record<string, unknown>) => {
        if (record.type === "agent_end") {
          cleanup();
          resolveDone();
        }
      };
      const onExit = () => {
        cleanup();
        rejectDone(new Error("后台模型进程提前退出。"));
      };
      const cleanup = () => {
        clearTimeout(timer);
        rpc.off("event", onEvent);
        rpc.off("exit", onExit);
      };
      rpc.on("event", onEvent);
      rpc.on("exit", onExit);
    });

    await rpc.sendCommand({ type: "prompt", message: opts.userPrompt }, 15_000);
    await settled;
    const msgRes = await rpc.sendCommand<{ messages?: Array<Record<string, unknown>> }>(
      { type: "get_messages" },
      8_000
    );
    const text = extractLastAssistantText(Array.isArray(msgRes?.messages) ? msgRes.messages : []);
    if (!text) {
      throw new Error("模型未返回有效内容。");
    }
    return { text, modelLabel };
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    await rpc.shutdown();
  }
}

/**
 * Builds a compact, secret-redacted read-only transcript snapshot from active turns.
 */
export function buildSessionTranscriptContext(
  turns: Turn[],
  maxChars = MAX_TRANSCRIPT_CHARS
): string {
  const blocks: string[] = [];
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    const userText = (turn.userMessage?.text || "").trim();
    if (userText) {
      blocks.push(`[Turn ${i + 1} · User]\n${userText}`);
    }
    const toolLines: string[] = [];
    for (const tc of turn.toolCalls || []) {
      const args = tc.argsPreview ? ` ${tc.argsPreview.slice(0, 140)}` : "";
      const status = tc.isError ? " (error)" : "";
      toolLines.push(`- ${tc.toolName}${args}${status}`);
    }
    if (toolLines.length > 0) {
      blocks.push(`[Turn ${i + 1} · Tools]\n${toolLines.slice(0, 12).join("\n")}`);
    }
    const answerText = (turn.assistantText || "").trim();
    if (answerText) {
      const clipped = answerText.length > 2_000 ? `${answerText.slice(0, 2_000)}…` : answerText;
      blocks.push(`[Turn ${i + 1} · Assistant]\n${clipped}`);
    }
  }
  let joined = redactMemorySecrets(blocks.join("\n\n"));
  if (joined.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.25);
    const tailLen = maxChars - headLen - 48;
    joined = `${joined.slice(0, headLen)}\n\n[... earlier turns omitted ...]\n\n${joined.slice(-tailLen)}`;
  }
  return joined;
}

// ============================================================================
// 1. /btw — Zero-pollution read-only side question
// ============================================================================

export async function askSideQuestion(opts: {
  question: string;
  history?: SideQuestionMessage[];
  turns: Turn[];
  projectName: string;
  cwd: string;
  language: "zh-CN" | "en";
  modelSpec?: string;
  complete: StatelessCompleteFn;
  signal?: AbortSignal;
}): Promise<SideQuestionResponse> {
  const question = opts.question.trim();
  if (!question) {
    throw new Error(opts.language === "en" ? "Please enter a question." : "请输入要提问的内容。");
  }

  const transcript = buildSessionTranscriptContext(opts.turns, 18_000);
  const safeHistory = (opts.history || [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_SIDE_HISTORY_TURNS)
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${redactMemorySecrets(m.content.trim())}`)
    .join("\n\n");

  const systemPrompt =
    opts.language === "en"
      ? `You are answering a quick read-only side question (/btw) alongside an active coding session.
- Ground your answer in the provided conversation snapshot and project context.
- Be direct, concise, and helpful; use short code blocks or bullets when appropriate.
- You have NO tools available. NEVER call tools or emit tool-call / DSML / XML tags.
- If a detail is not present in the snapshot, say so plainly in one sentence.`
      : `你正在回答用户在编码会话过程中发起的一次只读旁白快问（/btw）。
- 请紧密结合下方提供的当前会话上下文快照与项目背景，直接、简洁、准确地作答。
- 当前没有任何工具可用，严禁尝试调用工具或输出任何 DSML / function_calls / XML 工具调用标签；如快照里没有某个细节，直接如实说明。
- 回答尽量凝练清晰，必要时用简短要点或代码片段。`;

  const userParts = [
    `Project: ${opts.projectName} (${opts.cwd})`,
    "",
    "## Current Main Conversation Snapshot (read-only)",
    transcript || "(empty session)"
  ];
  if (safeHistory) {
    userParts.push("", "## Previous Side-Question Thread", safeHistory);
  }
  userParts.push("", "## User's Side Question", redactMemorySecrets(question));

  const res = await opts.complete({
    cwd: opts.cwd,
    systemPrompt,
    userPrompt: userParts.join("\n"),
    modelSpec: opts.modelSpec,
    signal: opts.signal
  });
  let answer = res.text.trim();
  if (containsLeakedToolMarkup(answer)) {
    answer = answer
      .replace(/<[|｜]\s*DSML\s*[|｜][\s\S]*$/gi, "")
      .replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, "")
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
      .trim();
    if (!answer) {
      answer =
        opts.language === "en"
          ? "Side questions are read-only and cannot run tools. Ask about anything already in the conversation, or switch to the main chat to run commands."
          : "旁白快问处于只读模式，无法执行命令或读写文件；请就当前对话内容提问，或回到主对话中执行操作。";
    }
  }
  return {
    answer,
    ...(res.modelLabel ? { modelLabel: res.modelLabel } : {})
  };
}

// ============================================================================
// 2. /recap — Read-only progress summary card (no mutation, no compaction)
// ============================================================================

export function parseRecapJson(raw: string): Omit<SessionRecapResponse, "turnCount" | "modelLabel" | "usedFallback"> {
  const trimmed = (raw || "").trim();
  const candidates: string[] = [];
  if (trimmed) candidates.push(trimmed);
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const balanced = extractFirstBalancedJsonObject(trimmed);
  if (balanced) candidates.push(balanced);

  let parsed: unknown = null;
  for (const candidate of candidates) {
    try {
      parsed = JSON.parse(candidate);
      break;
    } catch {
      // try next candidate
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid recap JSON");
  }
  const obj = parsed as Record<string, unknown>;
  const asList = (val: unknown): string[] =>
    Array.isArray(val)
      ? val
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((s) => s.trim())
          .slice(0, 5)
      : [];

  return {
    goal: typeof obj.goal === "string" ? obj.goal.trim() : "",
    completed: asList(obj.completed),
    openItems: asList(obj.openItems ?? obj.open_items),
    nextStep: typeof (obj.nextStep ?? obj.next_step) === "string" ? String(obj.nextStep ?? obj.next_step).trim() : ""
  };
}

export function buildFallbackRecap(turns: Turn[], language: "zh-CN" | "en"): SessionRecapResponse {
  const firstUser = turns.find((t) => t.userMessage?.text?.trim())?.userMessage?.text?.trim() || "";
  const lastTurn = turns[turns.length - 1];
  const lastUser = lastTurn?.userMessage?.text?.trim() || "";
  const touchedFiles = new Set<string>();
  for (const t of turns) {
    for (const fc of t.fileChanges || []) {
      const p = fc.relPath || fc.path;
      if (p) touchedFiles.add(p);
    }
    for (const tc of t.toolCalls || []) {
      const m = /(?:^|[\s="':(])([\w./-]+\.(?:ts|tsx|js|mjs|jsx|css|json|md|py|go|rs))\b/.exec(tc.argsPreview || "");
      if (m?.[1]) touchedFiles.add(m[1]);
    }
  }
  const completed: string[] = [];
  if (turns.length > 0) {
    completed.push(
      language === "en"
        ? `Completed ${turns.length} conversation turn(s).`
        : `已完成 ${turns.length} 轮对话推进。`
    );
  }
  if (touchedFiles.size > 0) {
    const sample = [...touchedFiles].slice(0, 5).join(", ");
    completed.push(
      language === "en" ? `Touched files: ${sample}` : `涉及文件：${sample}`
    );
  }
  const openItems: string[] = [];
  if (lastTurn && lastTurn.status === "running") {
    openItems.push(language === "en" ? "Current turn is still running." : "当前回合仍在执行中。");
  } else if (lastTurn && lastTurn.errorMessage) {
    openItems.push(
      language === "en"
        ? `Last turn reported an error: ${lastTurn.errorMessage.slice(0, 120)}`
        : `上一轮出现报错：${lastTurn.errorMessage.slice(0, 120)}`
    );
  }
  return {
    goal: firstUser.replace(/\s+/g, " ").slice(0, 140) || (language === "en" ? "Ongoing session" : "当前进行中的任务"),
    completed,
    openItems,
    nextStep:
      lastUser && lastUser !== firstUser
        ? lastUser.replace(/\s+/g, " ").slice(0, 140)
        : language === "en"
          ? "Verify recent changes and continue with the next subtask."
          : "核对当前改动并继续推进下一步任务。",
    turnCount: turns.length,
    usedFallback: true
  };
}

export async function generateSessionRecap(opts: {
  turns: Turn[];
  projectName: string;
  cwd: string;
  language: "zh-CN" | "en";
  modelSpec?: string;
  complete?: StatelessCompleteFn;
  signal?: AbortSignal;
}): Promise<SessionRecapResponse> {
  if (opts.turns.length === 0) {
    throw new Error(opts.language === "en" ? "No conversation turns to recap yet." : "当前会话暂无可回顾的对话内容。");
  }
  if (!opts.complete) {
    return buildFallbackRecap(opts.turns, opts.language);
  }

  const transcript = buildSessionTranscriptContext(opts.turns, 22_000);
  const systemPrompt =
    opts.language === "en"
      ? `Summarize the current coding session into a concise, scannable progress recap card.
Return ONLY one valid JSON object with exact keys:
- "goal": string (one concise sentence describing the main objective)
- "completed": string[] (1 to 4 short bullet items of concrete completed work)
- "openItems": string[] (0 to 4 short bullet items of pending tasks, decisions, or blockers)
- "nextStep": string (one concrete, actionable next prompt the user can send to continue)
Ground every item strictly in the transcript. Keep each item brief and clear.`
      : `请将当前编码会话提炼为一张清晰、一眼能看懂的进展速览卡片。
请仅返回一个合法 JSON 对象，字段固定为：
- "goal": string（一句话概括当前核心目标）
- "completed": string[]（1～4 条已完成的实质进展，每条简短清晰）
- "openItems": string[]（0～4 条尚未完成、待确认或阻塞项）
- "nextStep": string（一条具体可执行的「下一步」建议，适合直接填入输入框继续推进）
严格基于对话事实，不要编造未发生的操作。`;

  try {
    const res = await opts.complete({
      cwd: opts.cwd,
      systemPrompt,
      userPrompt: `Project: ${opts.projectName}\n\n${transcript}`,
      modelSpec: opts.modelSpec,
      signal: opts.signal
    });
    const parsed = parseRecapJson(res.text);
    const fallback = buildFallbackRecap(opts.turns, opts.language);
    return {
      goal: parsed.goal || fallback.goal,
      completed: parsed.completed.length > 0 ? parsed.completed : fallback.completed,
      openItems: parsed.openItems,
      nextStep: parsed.nextStep || fallback.nextStep,
      turnCount: opts.turns.length,
      ...(res.modelLabel ? { modelLabel: res.modelLabel } : {})
    };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return buildFallbackRecap(opts.turns, opts.language);
  }
}

// ============================================================================
// 3. /init — Scan project & draft AGENTS.md with safe preview-before-write
// ============================================================================

export interface ProjectScanSummary {
  projectName: string;
  targetPath: string;
  exists: boolean;
  existingContent: string;
  treeLines: string[];
  detectedFiles: string[];
  manifestSnippets: Array<{ file: string; content: string }>;
  workflowFiles: string[];
}

export function scanProjectForAgentsMd(projectRoot: string): ProjectScanSummary {
  const absRoot = resolve(projectRoot);
  const projectName = basename(absRoot) || "project";
  const targetPath = join(absRoot, "AGENTS.md");
  const exists = existsSync(targetPath);
  let existingContent = "";
  if (exists) {
    try {
      const st = lstatSync(targetPath);
      if (st.isFile() || st.isSymbolicLink()) {
        existingContent = readFileSync(targetPath, "utf8");
      }
    } catch {
      existingContent = "";
    }
  }

  const treeLines: string[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    if (depth > 2 || treeLines.length >= MAX_SCAN_ENTRIES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (treeLines.length >= MAX_SCAN_ENTRIES) break;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory() && SKIP_SCAN_DIRS.has(ent.name)) continue;
      const suffix = ent.isDirectory() ? "/" : "";
      treeLines.push(`${prefix}${ent.name}${suffix}`);
      if (ent.isDirectory() && depth < 2) {
        walk(join(dir, ent.name), `${prefix}  `, depth + 1);
      }
    }
  };
  walk(absRoot, "", 0);

  const detectedFiles: string[] = [];
  const manifestSnippets: Array<{ file: string; content: string }> = [];
  for (const filename of MANIFEST_FILES) {
    const full = join(absRoot, filename);
    if (!existsSync(full)) continue;
    try {
      const st = lstatSync(full);
      if (!st.isFile()) continue;
      detectedFiles.push(filename);
      const raw = readFileSync(full, "utf8");
      const safe = redactMemorySecrets(raw);
      const clipped =
        safe.length > MAX_MANIFEST_SNIPPET_CHARS
          ? `${safe.slice(0, MAX_MANIFEST_SNIPPET_CHARS)}\n...(truncated)`
          : safe;
      manifestSnippets.push({ file: filename, content: clipped });
    } catch {
      // skip unreadable file
    }
  }

  const workflowFiles: string[] = [];
  const wfDir = join(absRoot, ".github", "workflows");
  if (existsSync(wfDir)) {
    try {
      for (const ent of readdirSync(wfDir, { withFileTypes: true })) {
        if (ent.isFile() && /\.(?:ya?ml)$/i.test(ent.name)) {
          workflowFiles.push(`.github/workflows/${ent.name}`);
        }
      }
    } catch {
      // ignore
    }
  }

  return {
    projectName,
    targetPath,
    exists,
    existingContent,
    treeLines,
    detectedFiles,
    manifestSnippets,
    workflowFiles
  };
}

export function buildFallbackAgentsMd(scan: ProjectScanSummary, language: "zh-CN" | "en"): string {
  const pkgSnippet = scan.manifestSnippets.find((m) => m.file === "package.json");
  const scriptLines: string[] = [];
  if (pkgSnippet) {
    try {
      const pkg = JSON.parse(pkgSnippet.content) as { scripts?: Record<string, string> };
      if (pkg.scripts && typeof pkg.scripts === "object") {
        for (const [k, v] of Object.entries(pkg.scripts).slice(0, 10)) {
          scriptLines.push(`- \`npm run ${k}\` — \`${v}\``);
        }
      }
    } catch {
      // ignore invalid JSON
    }
  }

  const topDirs = scan.treeLines.filter((l) => !l.startsWith("  ") && l.endsWith("/")).slice(0, 12);
  if (language === "en") {
    return [
      `# AGENTS.md — ${scan.projectName}`,
      "",
      "## Project Structure",
      topDirs.length > 0 ? topDirs.map((d) => `- \`${d}\``).join("\n") : "- Inspect repository root before editing.",
      "",
      "## Common Commands",
      scriptLines.length > 0
        ? scriptLines.join("\n")
        : "- Check project manifest (`package.json`, `Cargo.toml`, `go.mod`, or `Makefile`) for build and test commands.",
      "",
      "## Working Guidelines",
      "- Read relevant files in full before making broad changes.",
      "- Follow existing naming, formatting, and architecture conventions.",
      "- Run typecheck, build, and relevant tests before finishing a change.",
      "- Never commit secrets, tokens, or local credential files."
    ].join("\n");
  }

  return [
    `# AGENTS.md — ${scan.projectName}`,
    "",
    "## 目录结构",
    topDirs.length > 0 ? topDirs.map((d) => `- \`${d}\``).join("\n") : "- 修改前先确认仓库根目录结构。",
    "",
    "## 常用命令",
    scriptLines.length > 0
      ? scriptLines.join("\n")
      : "- 根据仓库配置文件（`package.json` / `Cargo.toml` / `go.mod` / `Makefile`）执行构建与测试命令。",
    "",
    "## 协作约定",
    "- 大范围修改前先完整阅读相关文件，遵循现有命名与模块划分。",
    "- 修改后运行类型检查、构建与相关测试，并如实报告已执行的验证结果。",
    "- 禁止将密钥、令牌、凭据或本机临时产物写入代码或提交。"
  ].join("\n");
}

export async function generateProjectAgentsDraft(opts: {
  projectRoot: string;
  guidance?: string;
  language: "zh-CN" | "en";
  modelSpec?: string;
  complete?: StatelessCompleteFn;
  signal?: AbortSignal;
}): Promise<ProjectAgentsInitResponse> {
  const scan = scanProjectForAgentsMd(opts.projectRoot);
  if (!opts.complete) {
    return {
      projectName: scan.projectName,
      targetPath: scan.targetPath,
      exists: scan.exists,
      existingContent: scan.existingContent,
      draft: buildFallbackAgentsMd(scan, opts.language),
      detectedFiles: scan.detectedFiles,
      usedFallback: true
    };
  }

  const systemPrompt =
    opts.language === "en"
      ? `Generate a crisp, practical, high-signal AGENTS.md file for this repository so coding agents work accurately and safely.
Requirements:
- You have NO tools and CANNOT run Bash or inspect files beyond what is supplied below. NEVER emit tool calls, <invoke>, <function_calls>, or DSML tags.
- Base every path, script, tech stack, and rule strictly on the scanned repository facts below. Do not invent commands or directories.
- Keep it concise and structured (Project Overview, Directory Layout, Build/Test/Lint Commands, Engineering Conventions & Pitfalls).
- If an existing AGENTS.md is provided, preserve its valuable domain rules while improving clarity and incorporating any user guidance.
- Output ONLY the final Markdown content for AGENTS.md with no wrapping code fences or extra commentary.`
      : `请根据下方已经扫描好的仓库信息，直接为该项目起草一份精炼、高信号、可直接落地的 AGENTS.md 协作指南。
要求：
- 当前模式没有任何工具可用，你无法执行 Bash 或读取额外文件；严禁输出任何工具调用、DSML、function_calls 或 XML 调用标签！
- 所有目录路径、技术栈、构建/测试/检查命令必须严格基于下方已提供的扫描结果，严禁编造不存在的脚本或路径。
- 结构清晰简练（建议包含：项目概览、目录结构、常用命令、工程约定与注意事项），避免空话套话。
- 如果仓库已有 AGENTS.md，保留原有有价值的业务约束与红线，并结合用户补充要求进行整理更新。
- 仅输出最终的 AGENTS.md Markdown 正文，不要在最外层包裹代码块或附加额外说明。`;

  const userParts = [
    `Project: ${scan.projectName}`,
    "",
    "## Repository Directory Tree (depth <= 2)",
    scan.treeLines.join("\n") || "(empty)",
    ""
  ];
  if (scan.workflowFiles.length > 0) {
    userParts.push("## CI Workflows", scan.workflowFiles.join("\n"), "");
  }
  for (const snippet of scan.manifestSnippets) {
    userParts.push(`## File: ${snippet.file}`, snippet.content, "");
  }
  if (opts.guidance?.trim()) {
    userParts.push("## Additional User Guidance", redactMemorySecrets(opts.guidance.trim()), "");
  }

  try {
    const res = await opts.complete({
      cwd: resolve(opts.projectRoot),
      systemPrompt,
      userPrompt: userParts.join("\n"),
      modelSpec: opts.modelSpec,
      signal: opts.signal
    });
    const draft = stripPreambleBeforeHeading(stripOuterMarkdownFence(res.text));
    if (!draft || containsLeakedToolMarkup(draft)) {
      throw new Error("Invalid AGENTS.md draft");
    }
    return {
      projectName: scan.projectName,
      targetPath: scan.targetPath,
      exists: scan.exists,
      existingContent: scan.existingContent,
      draft,
      detectedFiles: scan.detectedFiles,
      ...(res.modelLabel ? { modelLabel: res.modelLabel } : {})
    };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    return {
      projectName: scan.projectName,
      targetPath: scan.targetPath,
      exists: scan.exists,
      existingContent: scan.existingContent,
      draft: buildFallbackAgentsMd(scan, opts.language),
      detectedFiles: scan.detectedFiles,
      usedFallback: true
    };
  }
}

/**
 * Safely writes <projectRoot>/AGENTS.md atomically, rejecting symlinks that escape projectRoot.
 */
export function writeProjectAgentsMd(projectRoot: string, content: string): ProjectAgentsWriteResponse {
  const absRoot = realpathSync(resolve(projectRoot));
  const targetPath = join(absRoot, "AGENTS.md");
  if (existsSync(targetPath)) {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      const resolvedTarget = realpathSync(targetPath);
      if (resolvedTarget !== absRoot && !resolvedTarget.startsWith(`${absRoot}/`) && !resolvedTarget.startsWith(`${absRoot}\\`)) {
        throw new Error("Refusing to write AGENTS.md symlink outside project root");
      }
    } else if (!st.isFile()) {
      throw new Error("AGENTS.md exists and is not a regular file");
    }
  }
  const normalized = content.endsWith("\n") ? content : `${content}\n`;
  const tmp = join(dirname(targetPath), `.AGENTS.md.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, normalized, "utf8");
  renameSync(tmp, targetPath);
  return {
    targetPath,
    bytes: Buffer.byteLength(normalized, "utf8")
  };
}
