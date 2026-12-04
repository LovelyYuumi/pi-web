import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import { TurnAggregator } from "../server/turn-aggregator.js";
import { redactExportSecrets } from "../shared/export-redact.js";
import type { Turn } from "../shared/types.js";
import { assertNoSymlinkEscape } from "./path-guard.js";

export { redactExportSecrets };

const MAX_EXPORT_BYTES = 2 * 1024 * 1024;

/**
 * Generates an ASCII-safe timestamped `.md` filename for handoff or raw exports.
 */
export function buildExportFilename(
  projectName: string,
  mode: "handoff" | "raw",
  now = new Date()
): string {
  const slug =
    projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "session";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const prefix = mode === "raw" ? "transcript" : "handoff";
  return `${prefix}-${slug}-${stamp}.md`;
}

/**
 * Builds a clean, redacted raw Markdown transcript from structured `Turn` entries without using LLM tokens.
 */
export function buildRawSessionMarkdown(options: {
  projectName: string;
  cwd: string;
  sessionId?: string;
  sessionName?: string;
  turns: ReadonlyArray<Turn>;
}): string {
  const title = options.sessionName || options.projectName || "Pi Studio Session";
  const lines: string[] = [
    `# Session Transcript: ${title}`,
    "",
    `- Project: \`${options.projectName}\``,
    `- Workspace: \`${options.cwd}\``,
    ...(options.sessionId ? [`- Session ID: \`${options.sessionId}\``] : []),
    `- Exported At: ${new Date().toISOString()}`,
    ""
  ];

  let turnNo = 0;
  for (const turn of options.turns) {
    if (turn.userMessage.kind === "custom" && !turn.assistantText.trim()) continue;
    turnNo++;
    const ts = turn.userMessage.timestamp ? new Date(turn.userMessage.timestamp).toISOString() : "";
    lines.push(`---`, "", `## Turn ${turnNo}${ts ? ` (${ts})` : ""}`, "");

    if (turn.userMessage.text.trim()) {
      lines.push("### User", "", turn.userMessage.text.trim(), "");
    }

    if (turn.toolCalls.length > 0) {
      lines.push("### Tool Calls", "");
      for (const tc of turn.toolCalls) {
        const target = tc.filePath || tc.argsPreview || "";
        const status = tc.isError ? "error" : tc.status;
        lines.push(`- \`${tc.toolName}\`${target ? ` (${target})` : ""} — ${status}`);
      }
      lines.push("");
    }

    if (turn.assistantText.trim()) {
      lines.push("### Assistant", "", turn.assistantText.trim(), "");
    } else if (turn.errorMessage) {
      lines.push("### Error", "", turn.errorMessage, "");
    }
  }

  return redactExportSecrets(lines.join("\n"));
}

/**
 * Saves an exported Markdown file strictly inside `cwd` (default `.pi-studio/exports/<file>.md`),
 * rejecting path traversal, `.git/`, non-`.md` targets, and symlink escapes.
 */
export function saveExportMarkdownToWorkspace(
  cwd: string,
  markdown: string,
  customRelPath?: string,
  defaultFileName = "handoff.md"
): { relPath: string; absPath: string; sizeBytes: number } {
  const root = resolve(cwd);
  const safeDefaultName = basename(defaultFileName).endsWith(".md") ? basename(defaultFileName) : `${basename(defaultFileName)}.md`;
  const rawRel = (customRelPath || `.pi-studio/exports/${safeDefaultName}`).trim().replace(/\\/g, "/");
  if (!rawRel || isAbsolute(rawRel) || rawRel.startsWith("/") || rawRel.includes("..")) {
    throw new Error("导出路径必须为工作区内的相对路径，不能包含 .. 或绝对路径");
  }
  const segs = rawRel.split("/").filter(Boolean);
  if (segs.length === 0 || segs[0] === ".git" || segs.includes(".git")) {
    throw new Error("禁止将导出文件写入 .git 目录");
  }
  if (extname(rawRel).toLowerCase() !== ".md") {
    throw new Error("导出文件扩展名必须为 .md");
  }

  const absTarget = resolve(root, rawRel);
  const relNormalized = relative(root, absTarget).split(sep).join("/");
  if (!relNormalized || relNormalized.startsWith("..")) {
    throw new Error("导出路径超出当前工作区目录");
  }

  assertNoSymlinkEscape(absTarget, root);
  if (existsSync(absTarget) && statSync(absTarget).isDirectory()) {
    throw new Error("目标导出路径是一个目录");
  }

  const redacted = redactExportSecrets(markdown);
  const bytes = Buffer.byteLength(redacted, "utf8");
  if (bytes > MAX_EXPORT_BYTES) {
    throw new Error("导出内容超过 2 MiB 限制");
  }

  const parent = dirname(absTarget);
  if (!existsSync(parent)) {
    mkdirSync(parent, { recursive: true, mode: 0o755 });
  }
  const existingMode = existsSync(absTarget) ? (statSync(absTarget).mode & 0o777) : 0o644;
  // Re-verify after mkdirSync before atomic write.
  assertNoSymlinkEscape(absTarget, root);
  writeAtomicSecure(absTarget, redacted, { mode: existingMode });
  return {
    relPath: relNormalized,
    absPath: absTarget,
    sizeBytes: bytes
  };
}

/**
 * Reconstructs the active branch from a Pi session `.jsonl` file (read-only, without spawning Pi)
 * and renders a redacted raw Markdown transcript.
 */
export function readSessionFileRawMarkdown(options: {
  filePath: string;
  projectName: string;
  cwd: string;
  sessionId?: string;
  sessionName?: string;
}): { filename: string; markdown: string } {
  const lines = readFileSync(options.filePath, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
  const byId = new Map<string, Record<string, unknown>>();
  const ordered: Array<Record<string, unknown>> = [];
  let leafId: string | undefined;

  for (const line of lines) {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type === "session") continue;
    const id = typeof entry.id === "string" ? entry.id : undefined;
    if (id) {
      byId.set(id, entry);
      leafId = id;
    }
    ordered.push(entry);
  }

  let branch: Array<Record<string, unknown>>;
  if (leafId && byId.size > 0) {
    const chain: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    let curId: string | undefined = leafId;
    while (curId && !seen.has(curId)) {
      seen.add(curId);
      const node = byId.get(curId);
      if (!node) break;
      chain.push(node);
      curId = typeof node.parentId === "string" ? node.parentId : undefined;
    }
    chain.reverse();
    branch = chain;
  } else {
    branch = ordered;
  }

  const messages: Array<Record<string, unknown>> = [];
  for (const entry of branch) {
    if (entry.type === "message" && entry.message && typeof entry.message === "object") {
      messages.push(entry.message as Record<string, unknown>);
    } else if (entry.type === "compaction" && typeof entry.summary === "string") {
      messages.push({ role: "compactionSummary", summary: entry.summary, timestamp: entry.timestamp });
    } else if (entry.type === "branch_summary" && typeof entry.summary === "string") {
      messages.push({ role: "branchSummary", summary: entry.summary, timestamp: entry.timestamp });
    } else if (entry.type === "custom_message") {
      messages.push({
        role: "custom",
        customType: entry.customType,
        content: entry.content,
        display: entry.display,
        details: entry.details,
        timestamp: entry.timestamp
      });
    }
  }

  const aggregator = new TurnAggregator();
  aggregator.loadFromAgentMessages(messages);

  return {
    filename: buildExportFilename(options.projectName, "raw"),
    markdown: buildRawSessionMarkdown({
      projectName: options.projectName,
      cwd: options.cwd,
      sessionId: options.sessionId,
      sessionName: options.sessionName,
      turns: aggregator.getTurns()
    })
  };
}
