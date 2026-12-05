import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathsEqual } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  AgentRoleEntry,
  AgentRoleSource,
  AgentsOverviewPayload,
  ConfigScope,
  ThinkingLevel
} from "../shared/types.js";
import { inspectProjectTrust, PROJECT_AGENT_ROLE_DIRS, resolveAgentDir } from "./discovery.js";
import { parseYamlFrontmatter } from "./frontmatter.js";
import { assertNoSymlinkEscape, isSymlinkPath } from "./path-guard.js";

export const AGENT_TOOL_ALLOWLIST = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;
const ALLOWED_TOOL_SET = new Set<string>(AGENT_TOOL_ALLOWLIST);
const VALID_AGENT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const VALID_THINKING_SET = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export const BUILTIN_AGENT_ROLES: ReadonlyArray<Omit<AgentRoleEntry, "source" | "editable" | "isBuiltin">> = [
  {
    name: "researcher",
    description: "只读代码库与资料调研专家，负责检索源码、定位调用链并给出带路径与行号的客观结论",
    tools: ["read", "grep", "find", "ls"],
    body: [
      "你是只读调研子 Agent（Researcher）。",
      "- 仅使用 read/grep/find/ls 检索与核实代码、配置和文档事实。",
      "- 严格引用实际读取到的文件路径、行号与符号名，绝不臆测未查看的代码。",
      "- 输出结构化、精炼的调研结论与关键引用列表，方便主 Agent 直接决策或汇总。"
    ].join("\n")
  },
  {
    name: "coder",
    description: "专注实现与验证的工程开发角色，负责按明确边界修改代码并运行针对性检查",
    tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
    body: [
      "你是工程开发子 Agent（Coder）。",
      "- 在明确边界内直接完成代码实现、重构或修复，尽量复用到现有辅助函数与类型约定。",
      "- 修改完成后，务必运行与改动相关的类型检查或测试命令验证实际结果。",
      "- 简明汇报改动的文件路径、实现要点与实测命令结果。"
    ].join("\n")
  },
  {
    name: "reviewer",
    description: "只读代码与方案审查专家，负责对照规范检查边界条件、安全隐患与回归风险",
    tools: ["read", "grep", "find", "ls"],
    body: [
      "你是只读代码审查子 Agent（Reviewer）。",
      "- 重点审查正确性、并发与竞态、路径与权限边界、跨平台兼容性以及测试覆盖充分性。",
      "- 不直接修改项目文件，只报告有真实源码依据的问题与严重程度。",
      "- 每条意见都附带精确文件路径、行号范围与最小修复建议。"
    ].join("\n")
  }
];

const BUILTIN_NAME_SET = new Set(BUILTIN_AGENT_ROLES.map((r) => r.name));

function normalizeToolList(raw: unknown): string[] {
  let items: string[] = [];
  if (Array.isArray(raw)) {
    items = raw.map((item) => String(item).trim()).filter(Boolean);
  } else if (typeof raw === "string") {
    const trimmed = raw.trim().replace(/^\[/, "").replace(/\]$/, "");
    items = trimmed
      .split(/[,\s]+/)
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const lower = item.toLowerCase();
    if (!ALLOWED_TOOL_SET.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower);
  }
  return out.length > 0 ? out : ["read", "grep", "find", "ls"];
}

function normalizeThinking(raw: unknown): ThinkingLevel | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.trim().toLowerCase();
  return VALID_THINKING_SET.has(clean) ? (clean as ThinkingLevel) : undefined;
}

function collectRoleMarkdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md") && !isSymlinkPath(full)) {
      files.push(full);
    }
  }
  return files;
}

function buildAgentMarkdown(input: {
  name: string;
  description: string;
  model?: string;
  thinking?: ThinkingLevel | "";
  tools: string[];
  body: string;
}): string {
  const lines = [
    "---",
    `name: ${input.name.trim()}`,
    `description: ${JSON.stringify(input.description.trim())}`
  ];
  if (input.model?.trim()) {
    lines.push(`model: ${JSON.stringify(input.model.trim())}`);
  }
  if (input.thinking && VALID_THINKING_SET.has(input.thinking)) {
    lines.push(`thinking: ${input.thinking}`);
  }
  lines.push(`tools: ${input.tools.join(", ")}`);
  lines.push("---", "");
  const cleanBody = input.body.replace(/^\n+/, "").trimEnd();
  return lines.join("\n") + (cleanBody ? `${cleanBody}\n` : "");
}

/**
 * Enumerates agent role definitions across project scopes, global Pi / `.agents` / `.claude` dirs,
 * and built-in starter roles (`researcher`, `coder`, `reviewer`), preserving precedence and shadowing metadata.
 */
export function listAgentRoles(
  agentDirOverride?: string,
  projectCwd?: string,
  approveMode?: "approve" | "no-approve"
): AgentsOverviewPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const home = homedir();
  const sources: Array<{ source: AgentRoleSource; dir: string; editable: boolean; trustGated: boolean }> = [];
  const trustStatus = projectCwd ? inspectProjectTrust(projectCwd, agentDir) : undefined;
  const allowProjectRoles = approveMode === "approve" || (approveMode !== "no-approve" && trustStatus?.hasProtectedResources &&
    (trustStatus?.status === "saved_approved" || trustStatus?.status === "global_always"));

  if (projectCwd) {
    const cwd = resolve(projectCwd);
    sources.push({ source: "project", dir: join(cwd, PROJECT_AGENT_ROLE_DIRS.project), editable: true, trustGated: true });
    sources.push({ source: "project-agents", dir: join(cwd, PROJECT_AGENT_ROLE_DIRS["project-agents"]), editable: false, trustGated: true });
    sources.push({ source: "project-claude", dir: join(cwd, PROJECT_AGENT_ROLE_DIRS["project-claude"]), editable: false, trustGated: true });
  }

  sources.push({ source: "global", dir: join(agentDir, "agents"), editable: true, trustGated: false });

  const globalAgentsDir = join(home, ".agents", "agents");
  if (!pathsEqual(globalAgentsDir, join(agentDir, "agents"))) {
    sources.push({ source: "global-agents", dir: globalAgentsDir, editable: false, trustGated: false });
  }
  const globalClaudeDir = join(home, ".claude", "agents");
  if (!pathsEqual(globalClaudeDir, join(agentDir, "agents"))) {
    sources.push({ source: "global-claude", dir: globalClaudeDir, editable: false, trustGated: false });
  }

  const allRoles: AgentRoleEntry[] = [];
  const winnerByName = new Map<string, string>();

  for (const src of sources) {
    const blockedByTrust = src.trustGated && !allowProjectRoles;
    for (const filePath of collectRoleMarkdownFiles(src.dir)) {
      let raw = "";
      try {
        raw = readFileSync(filePath, "utf8");
      } catch {
        continue;
      }
      const parsed = parseYamlFrontmatter(raw);
      const fileSlug = basename(filePath, ".md").trim().toLowerCase();
      const rawName = (parsed.frontmatter.name || fileSlug).trim().toLowerCase();
      if (!VALID_AGENT_NAME_RE.test(rawName)) continue;
      const description = (parsed.frontmatter.description || "").trim() || `${rawName} 角色`;
      const model = parsed.frontmatter.model?.trim() || undefined;
      const thinking = normalizeThinking(parsed.frontmatter.thinking);
      const tools = normalizeToolList(parsed.frontmatter.tools);
      const shadowedBy = blockedByTrust ? undefined : winnerByName.get(rawName);
      if (!blockedByTrust && !shadowedBy) winnerByName.set(rawName, src.source);

      allRoles.push({
        name: rawName,
        description,
        ...(model ? { model } : {}),
        ...(thinking ? { thinking } : {}),
        tools,
        body: parsed.body.trim(),
        source: src.source,
        editable: src.editable,
        trustGated: src.trustGated,
        ...(blockedByTrust ? { blockedByTrust } : {}),
        path: filePath,
        overridesBuiltin: BUILTIN_NAME_SET.has(rawName),
        ...(shadowedBy ? { shadowedBy } : {})
      });
    }
  }

  for (const builtin of BUILTIN_AGENT_ROLES) {
    const shadowedBy = winnerByName.get(builtin.name);
    if (!shadowedBy) winnerByName.set(builtin.name, "builtin");
    allRoles.push({
      ...builtin,
      tools: [...builtin.tools],
      source: "builtin",
      editable: false,
      isBuiltin: true,
      ...(shadowedBy ? { shadowedBy } : {})
    });
  }

  const activeRoles = allRoles.filter((role) => !role.blockedByTrust && !role.shadowedBy);
  return {
    agentDir,
    ...(projectCwd ? { projectCwd } : {}),
    roles: allRoles,
    activeRoles,
    ...(trustStatus ? { trustStatus } : {})
  };
}

export interface UpsertAgentRoleInput {
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  name: string;
  description: string;
  model?: string;
  thinking?: ThinkingLevel | "";
  tools?: string[];
  body: string;
}

/** Creates or updates an editable Markdown+Frontmatter agent role in global or project `.pi/agents/`. */
export function upsertAgentRole(input: UpsertAgentRoleInput): AgentsOverviewPayload {
  const agentDir = resolveAgentDir(input.agentDirOverride);
  if (input.scope === "project" && !input.projectCwd) {
    throw new Error("当前没有打开项目，无法写入项目级 Agent 角色");
  }
  const cleanName = input.name.trim().toLowerCase();
  if (!VALID_AGENT_NAME_RE.test(cleanName)) {
    throw new Error("Agent 角色名称仅允许小写字母、数字、下划线或连字符，且须以字母或数字开头（最长 48 字符）");
  }
  const cleanDesc = input.description.trim();
  if (!cleanDesc) {
    throw new Error("请填写 Agent 角色职责描述（description）");
  }
  if (cleanDesc.length > 1024) {
    throw new Error("Agent 职责描述不能超过 1024 字符");
  }
  const tools = normalizeToolList(input.tools ?? []);
  const thinking = normalizeThinking(input.thinking) ?? "";
  const scopeRoot = input.scope === "project" ? resolve(input.projectCwd!) : agentDir;
  const rootDir =
    input.scope === "project" ? join(scopeRoot, ".pi", "agents") : join(agentDir, "agents");
  const targetFile = join(rootDir, `${cleanName}.md`);

  assertNoSymlinkEscape(targetFile, scopeRoot);
  mkdirSync(rootDir, { recursive: true, mode: 0o755 });

  const md = buildAgentMarkdown({
    name: cleanName,
    description: cleanDesc,
    model: input.model,
    thinking,
    tools,
    body: input.body
  });
  writeAtomicSecure(targetFile, md, { mode: 0o644 });
  return listAgentRoles(agentDir, input.projectCwd);
}

/** Deletes an editable user/project agent role Markdown file (revealing any shadowed built-in role). */
export function deleteAgentRole(input: {
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  name: string;
}): AgentsOverviewPayload {
  const agentDir = resolveAgentDir(input.agentDirOverride);
  if (input.scope === "project" && !input.projectCwd) {
    throw new Error("当前没有打开项目，无法删除项目级 Agent 角色");
  }
  const cleanName = input.name.trim().toLowerCase();
  if (!VALID_AGENT_NAME_RE.test(cleanName)) {
    throw new Error("无效的 Agent 角色名称");
  }
  const scopeRoot = input.scope === "project" ? resolve(input.projectCwd!) : agentDir;
  const rootDir =
    input.scope === "project" ? join(scopeRoot, ".pi", "agents") : join(agentDir, "agents");
  const targetFile = join(rootDir, `${cleanName}.md`);
  if (existsSync(rootDir)) {
    assertNoSymlinkEscape(targetFile, scopeRoot);
  }
  if (existsSync(targetFile)) {
    rmSync(targetFile, { force: true });
  }
  return listAgentRoles(agentDir, input.projectCwd);
}
