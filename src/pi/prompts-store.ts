import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isPathInsideDir } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type { ConfigScope, PromptTemplateEntry, PromptsOverviewPayload } from "../shared/types.js";
import { inspectProjectTrust, resolveAgentDir } from "./discovery.js";
import { listPackagesOverview } from "./package-manager.js";
import { assertNoSymlinkEscape } from "./path-guard.js";

const VALID_PROMPT_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.md$/;

function parsePromptMarkdown(raw: string): { description: string; argumentHint?: string; body: string } {
  const norm = raw.replace(/\r\n/g, "\n");
  if (!norm.startsWith("---\n")) {
    const firstLine = norm.split("\n").find((l) => l.trim().length > 0)?.trim() || "";
    return { description: firstLine.slice(0, 120), body: norm };
  }
  const closeIdx = norm.indexOf("\n---\n", 4);
  if (closeIdx === -1) return { description: "", body: norm };
  const fm = norm.slice(4, closeIdx);
  const body = norm.slice(closeIdx + 5);
  let description = "";
  let argumentHint: string | undefined;
  for (const line of fm.split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (k === "description") description = v;
    else if (k === "argument-hint") argumentHint = v;
  }
  return { description, argumentHint, body };
}

import { expandPromptTemplate, tokenizePromptArgs } from "../shared/prompt-template.js";
export { expandPromptTemplate, tokenizePromptArgs };

export function listPromptsOverview(agentDirOverride?: string, projectCwd?: string): PromptsOverviewPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const sources: Array<{ source: PromptTemplateEntry["source"]; dir: string; editable: boolean; trustGated: boolean }> = [
    { source: "global", dir: join(agentDir, "prompts"), editable: true, trustGated: false }
  ];
  if (projectCwd) {
    sources.push({
      source: "project",
      dir: join(resolve(projectCwd), ".pi", "prompts"),
      editable: true,
      trustGated: true
    });
  }
  for (const pkg of listPackagesOverview(agentDir, projectCwd).packages) {
    if (!pkg.installPath) continue;
    const d = join(pkg.installPath, "prompts");
    if (existsSync(d)) {
      sources.push({ source: "package", dir: d, editable: false, trustGated: pkg.scope === "project" });
    }
  }

  const prompts: PromptTemplateEntry[] = [];
  for (const src of sources) {
    if (!existsSync(src.dir)) continue;
    let items;
    try {
      items = readdirSync(src.dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    for (const item of items) {
      if (item.isSymbolicLink() || !item.isFile() || !item.name.endsWith(".md")) continue;
      const fullPath = join(src.dir, item.name);
      try {
        if (src.source === "global") assertNoSymlinkEscape(fullPath, agentDir);
        if (src.source === "project" && projectCwd) assertNoSymlinkEscape(fullPath, resolve(projectCwd));
      } catch {
        continue;
      }
      let raw = "";
      try {
        raw = readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }
      const { description, argumentHint, body } = parsePromptMarkdown(raw);
      const commandName = basename(item.name, ".md");
      prompts.push({
        id: `${src.source}:${item.name}`,
        fileName: item.name,
        commandName,
        description,
        argumentHint,
        source: src.source,
        path: fullPath,
        editable: src.editable,
        trustGated: src.trustGated,
        body
      });
    }
  }

  const trustStatus = projectCwd ? inspectProjectTrust(projectCwd, agentDir) : undefined;
  return { agentDir, projectCwd, prompts, trustStatus };
}

function promptTargetPath(scope: ConfigScope, fileName: string, agentDir: string, projectCwd?: string): string {
  const normalized = fileName.trim().endsWith(".md") ? fileName.trim() : `${fileName.trim()}.md`;
  if (!VALID_PROMPT_FILE_RE.test(normalized)) {
    throw new Error("模板文件名仅允许字母、数字、._- 且以 .md 结尾");
  }
  const scopeRoot =
    scope === "project"
      ? (() => {
          if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
          return resolve(projectCwd);
        })()
      : agentDir;
  const base = scope === "project" ? join(scopeRoot, ".pi", "prompts") : join(scopeRoot, "prompts");
  const full = join(base, normalized);
  assertNoSymlinkEscape(full, scopeRoot);
  return full;
}

export function upsertPromptTemplate(opts: {
  scope: ConfigScope;
  fileName: string;
  description: string;
  argumentHint?: string;
  body: string;
  agentDirOverride?: string;
  projectCwd?: string;
}): { prompts: PromptsOverviewPayload; trustRequired: boolean } {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const fullPath = promptTargetPath(opts.scope, opts.fileName, agentDir, opts.projectCwd);
  const dir = dirname(fullPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const scopeRoot = opts.scope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir;
  if (!isPathInsideDir(realpathSync(scopeRoot), realpathSync(dir))) {
    throw new Error("拒绝写入符号链接逃逸目录");
  }
  if (lstatSync(fullPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("拒绝写入符号链接目标文件");
  }

  const lines = ["---", `description: ${JSON.stringify(opts.description.trim())}`];
  if (opts.argumentHint?.trim()) lines.push(`argument-hint: ${JSON.stringify(opts.argumentHint.trim())}`);
  lines.push("---", "");
  const content = lines.join("\n") + opts.body.replace(/^\n+/, "");
  writeAtomicSecure(fullPath, content.endsWith("\n") ? content : `${content}\n`);

  const overview = listPromptsOverview(agentDir, opts.projectCwd);
  const trustRequired =
    opts.scope === "project" &&
    Boolean(overview.trustStatus?.hasProtectedResources) &&
    overview.trustStatus?.status !== "saved_approved" &&
    overview.trustStatus?.status !== "global_always";

  return { prompts: overview, trustRequired };
}

export function deletePromptTemplate(opts: {
  scope: ConfigScope;
  fileName: string;
  agentDirOverride?: string;
  projectCwd?: string;
}): PromptsOverviewPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const fullPath = promptTargetPath(opts.scope, opts.fileName, agentDir, opts.projectCwd);
  if (existsSync(fullPath)) rmSync(fullPath, { force: true });
  return listPromptsOverview(agentDir, opts.projectCwd);
}
