import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type { ConfigScope, SkillEntryInfo, SkillsOverviewPayload } from "../shared/types.js";
import { inspectProjectTrust, resolveAgentDir } from "./discovery.js";
import { listPackagesOverview } from "./package-manager.js";
import { assertNoSymlinkEscape, isSymlinkPath } from "./path-guard.js";

const VALID_SKILL_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function splitFrontmatter(raw: string): { frontmatter: Record<string, string>; body: string; hasFrontmatter: boolean } {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  const altEnd = normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  const closeIdx = endIdx !== -1 ? endIdx : altEnd;
  if (closeIdx === -1) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false };
  }
  const yamlBlock = normalized.slice(4, closeIdx);
  const body = normalized.slice(endIdx !== -1 ? endIdx + 5 : closeIdx + 4);
  const frontmatter: Record<string, string> = {};
  for (const line of yamlBlock.split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (key) frontmatter[key] = val;
  }
  return { frontmatter, body, hasFrontmatter: true };
}

function buildSkillMarkdown(opts: {
  name: string;
  description: string;
  disableModelInvocation?: boolean;
  body: string;
}): string {
  const lines = [
    "---",
    `name: ${opts.name.trim()}`,
    `description: ${JSON.stringify(opts.description.trim())}`
  ];
  if (opts.disableModelInvocation) lines.push("disable-model-invocation: true");
  lines.push("---", "");
  return lines.join("\n") + opts.body.replace(/^\n+/, "");
}

export function validateSkillFrontmatter(name: string, description: string, dirName?: string): string[] {
  const errors: string[] = [];
  const cleanName = name.trim();
  const cleanDesc = description.trim();
  if (!cleanName) errors.push("缺少 Skill 名称 (name)");
  else if (cleanName.length > 64 || !VALID_SKILL_NAME_RE.test(cleanName) || cleanName.includes("--")) {
    errors.push("name 仅允许小写字母、数字和单个连字符，不能以连字符开头/结尾，最长 64 字符");
  }
  if (dirName && cleanName && dirName !== cleanName) {
    errors.push(`建议目录名 (${dirName}) 与 frontmatter name (${cleanName}) 保持一致以确保跨 Agent 兼容`);
  }
  if (!cleanDesc) errors.push("缺少 description（模型依赖描述判断何时自动加载该 Skill）");
  else if (cleanDesc.length > 1024) errors.push("description 不能超过 1024 字符");
  return errors;
}

function collectSkillFiles(rootDir: string): string[] {
  if (!existsSync(rootDir)) return [];
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name === "node_modules" || item.name === ".git" || item.isSymbolicLink()) continue;
      const full = join(dir, item.name);
      if (item.isDirectory()) {
        const skillMd = join(full, "SKILL.md");
        if (existsSync(skillMd) && !isSymlinkPath(skillMd)) found.push(skillMd);
        else walk(full, depth + 1);
      } else if (depth === 0 && item.isFile() && item.name.endsWith(".md")) {
        found.push(full);
      }
    }
  };
  walk(rootDir, 0);
  return found;
}

export function listSkillsOverview(agentDirOverride?: string, projectCwd?: string): SkillsOverviewPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const sources: Array<{ source: SkillEntryInfo["source"]; dir: string; editable: boolean; trustGated: boolean }> = [
    { source: "global-pi", dir: join(agentDir, "skills"), editable: true, trustGated: false },
    { source: "global-agents", dir: join(homedir(), ".agents", "skills"), editable: false, trustGated: false }
  ];

  if (projectCwd) {
    const cwd = resolve(projectCwd);
    sources.push({ source: "project-pi", dir: join(cwd, ".pi", "skills"), editable: true, trustGated: true });
    let cur = cwd;
    const home = homedir();
    while (true) {
      const candidate = join(cur, ".agents", "skills");
      if (!pathsEqual(candidate, join(home, ".agents", "skills")) && existsSync(candidate)) {
        sources.push({ source: "project-agents", dir: candidate, editable: false, trustGated: true });
      }
      if (existsSync(join(cur, ".git")) || pathsEqual(cur, home)) break;
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  const pkgOverview = listPackagesOverview(agentDir, projectCwd);
  for (const pkg of pkgOverview.packages) {
    if (!pkg.installPath) continue;
    const pkgSkills = join(pkg.installPath, "skills");
    if (existsSync(pkgSkills)) {
      sources.push({
        source: "package",
        dir: pkgSkills,
        editable: false,
        trustGated: pkg.scope === "project"
      });
    }
  }

  const rawSkills: SkillEntryInfo[] = [];
  const seenWinner = new Map<string, string>();
  for (const src of sources) {
    for (const filePath of collectSkillFiles(src.dir)) {
      let raw = "";
      try {
        raw = readFileSync(filePath, "utf8");
      } catch {
        continue;
      }
      const { frontmatter, body } = splitFrontmatter(raw);
      const isDirForm = basename(filePath).toUpperCase() === "SKILL.MD";
      const dirName = isDirForm ? basename(dirname(filePath)) : basename(filePath, ".md");
      const name = frontmatter.name || dirName;
      const description = frontmatter.description || "";
      const disableModelInvocation = frontmatter["disable-model-invocation"] === "true";
      const errors = validateSkillFrontmatter(name, description, isDirForm ? dirName : undefined);
      const prevOwner = seenWinner.get(name);
      if (!prevOwner) seenWinner.set(name, filePath);

      rawSkills.push({
        id: `${src.source}:${dirName}`,
        name,
        description,
        disableModelInvocation,
        source: src.source,
        path: filePath,
        dirName,
        editable: src.editable,
        trustGated: src.trustGated,
        shadowedBy: prevOwner && prevOwner !== filePath ? prevOwner : undefined,
        validationWarnings: errors,
        body
      });
    }
  }

  const trustStatus = projectCwd ? inspectProjectTrust(projectCwd, agentDir) : undefined;
  return { agentDir, projectCwd, skills: rawSkills, trustStatus };
}

function skillTargetPath(scope: ConfigScope, dirName: string, agentDir: string, projectCwd?: string): string {
  const clean = dirName.trim();
  if (!VALID_SKILL_NAME_RE.test(clean) || clean.includes("--")) {
    throw new Error("Skill 目录名仅允许小写字母、数字和单个连字符（最长 64 字符）");
  }
  const scopeRoot =
    scope === "project"
      ? (() => {
          if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
          return resolve(projectCwd);
        })()
      : agentDir;
  const base = scope === "project" ? join(scopeRoot, ".pi", "skills") : join(scopeRoot, "skills");
  const filePath = join(base, clean, "SKILL.md");
  assertNoSymlinkEscape(filePath, scopeRoot);
  return filePath;
}

export function upsertSkill(opts: {
  scope: ConfigScope;
  dirName: string;
  name: string;
  description: string;
  disableModelInvocation?: boolean;
  body: string;
  rawMarkdown?: string;
  agentDirOverride?: string;
  projectCwd?: string;
}): { skills: SkillsOverviewPayload; trustRequired: boolean } {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const filePath = skillTargetPath(opts.scope, opts.dirName, agentDir, opts.projectCwd);
  const content =
    typeof opts.rawMarkdown === "string" && opts.rawMarkdown.trim()
      ? opts.rawMarkdown
      : buildSkillMarkdown({
          name: opts.name,
          description: opts.description,
          disableModelInvocation: opts.disableModelInvocation,
          body: opts.body
        });
  const parsed = splitFrontmatter(content);
  const errors = validateSkillFrontmatter(parsed.frontmatter.name || opts.name, parsed.frontmatter.description || opts.description);
  const hard = errors.filter((e) => e.startsWith("缺少") || e.includes("超过") || e.includes("仅允许"));
  if (hard.length > 0) throw new Error(hard[0]!);

  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const skillsRoot = dirname(dir);
  if (!isPathInsideDir(realpathSync(skillsRoot), realpathSync(dir))) {
    throw new Error("拒绝写入符号链接逃逸目录");
  }
  if (lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("拒绝写入符号链接目标文件");
  }
  writeAtomicSecure(filePath, content.endsWith("\n") ? content : `${content}\n`);

  const overview = listSkillsOverview(agentDir, opts.projectCwd);
  const trustRequired =
    opts.scope === "project" &&
    Boolean(overview.trustStatus?.hasProtectedResources) &&
    overview.trustStatus?.status !== "saved_approved" &&
    overview.trustStatus?.status !== "global_always";

  return { skills: overview, trustRequired };
}

export function deleteSkill(opts: {
  scope: ConfigScope;
  dirName: string;
  agentDirOverride?: string;
  projectCwd?: string;
}): SkillsOverviewPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const filePath = skillTargetPath(opts.scope, opts.dirName, agentDir, opts.projectCwd);
  const dir = dirname(filePath);
  if (existsSync(dir) && statSync(dir).isDirectory()) {
    rmSync(dir, { recursive: true, force: true });
  }
  return listSkillsOverview(agentDir, opts.projectCwd);
}
