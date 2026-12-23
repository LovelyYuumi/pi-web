import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { isPathInsideDir } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import { computeUnifiedDiff } from "../server/turn-diff.js";
import type {
  MemoryLessonDraft,
  MemoryLessonPreviewPayload,
  MemoryLessonTarget
} from "../shared/types.js";
import {
  ensureMemoryDirs,
  listMemoryNotes,
  listRolloutSummaryInfos,
  readMemoryIndex,
  readMemorySummary,
  redactMemorySecrets,
  sanitizeSlug
} from "./memory-store.js";

const DRAFTS_FILENAME = "lesson-drafts.json";
const MAX_STORED_DRAFTS = 60;
const RULE_SIGNAL_RE =
  /(?:always|never|avoid|must|convention|pitfall|workaround|remember|command|build|test|lint|typecheck|fix|error|注意|避免|必须|规范|约定|踩坑|以后|构建|测试|命令|修复|不要|禁止|优先)/i;
const WORKFLOW_SKILL_SIGNAL_RE =
  /(?:workflow|checklist|step\s*1|procedure|runbook|skill|步骤|流程|清单|排查手册|发布流程|验收流程)/i;

interface StoredDraftFile {
  version: 1;
  drafts: MemoryLessonDraft[];
}

function draftsPath(memoryRoot: string): string {
  return join(memoryRoot, DRAFTS_FILENAME);
}

function makeFingerprint(target: MemoryLessonTarget, title: string, content: string): string {
  return createHash("sha256")
    .update(`${target}|${title.trim().toLowerCase()}|${content.trim().toLowerCase().slice(0, 400)}`)
    .digest("hex")
    .slice(0, 20);
}

function sanitizeSkillDirName(raw: string): string {
  const clean = sanitizeSlug(raw)
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return clean || "learned-workflow";
}

function deriveTitle(rawLine: string, fallback: string): string {
  const cleaned = rawLine
    .replace(/^#+\s*/, "")
    .replace(/^[-*•]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 68 ? `${cleaned.slice(0, 65)}...` : cleaned;
}

export function readLessonDrafts(memoryRoot: string): MemoryLessonDraft[] {
  const filePath = draftsPath(memoryRoot);
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<StoredDraftFile>;
    if (!Array.isArray(parsed.drafts)) return [];
    return parsed.drafts
      .filter((d): d is MemoryLessonDraft => Boolean(d && typeof d.id === "string" && typeof d.proposedContent === "string"))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function writeLessonDrafts(memoryRoot: string, drafts: MemoryLessonDraft[]): void {
  ensureMemoryDirs(memoryRoot);
  const bounded = [...drafts]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_STORED_DRAFTS);
  writeAtomicSecure(
    draftsPath(memoryRoot),
    JSON.stringify({ version: 1, drafts: bounded } satisfies StoredDraftFile, null, 2) + "\n"
  );
}

function buildSkillMarkdown(skillName: string, title: string, body: string): string {
  const description = title.replace(/[\r\n"]+/g, " ").trim().slice(0, 140) || "Project workflow distilled from session memory";
  return [
    "---",
    `name: ${skillName}`,
    `description: "${description}"`,
    "---",
    "",
    `# ${title}`,
    "",
    body.trim(),
    ""
  ].join("\n");
}

function extractBulletLines(markdown: string): string[] {
  const out: string[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("```") || line.startsWith("---")) continue;
    const stripped = line.replace(/^[-*•]\s+/, "").trim();
    if (stripped.length < 16 || stripped.length > 360) continue;
    if (RULE_SIGNAL_RE.test(stripped)) {
      out.push(stripped);
    }
  }
  return out;
}

/**
 * Distills non-duplicative rule/skill candidate drafts from local notes, rollout summaries,
 * and consolidated memory tips. Never mutates repository files automatically — all drafts
 * start as `pending` until explicitly previewed and adopted by the user.
 */
export function extractLessonDrafts(
  memoryRoot: string,
  opts?: { projectId?: string; projectName?: string; cwd?: string }
): { drafts: MemoryLessonDraft[]; addedCount: number } {
  ensureMemoryDirs(memoryRoot);
  const existing = readLessonDrafts(memoryRoot);
  const knownFingerprints = new Set(existing.map((d) => d.fingerprint));
  const candidates: Array<{
    title: string;
    target: MemoryLessonTarget;
    skillName?: string;
    rationale: string;
    evidenceFiles: string[];
    proposedContent: string;
  }> = [];

  // 1. Explicit user memory notes containing actionable rules or multi-step workflows
  const notes = listMemoryNotes(memoryRoot);
  for (const note of notes.slice(0, 20)) {
    const fullPath = join(memoryRoot, note.relPath);
    if (!existsSync(fullPath)) continue;
    const rawText = redactMemorySecrets(readFileSync(fullPath, "utf8").trim());
    if (rawText.length < 18) continue;
    if (!RULE_SIGNAL_RE.test(rawText) && !WORKFLOW_SKILL_SIGNAL_RE.test(rawText)) continue;

    const firstLine = rawText.split(/\r?\n/).find((l) => l.trim()) || note.filename;
    const isSkill = WORKFLOW_SKILL_SIGNAL_RE.test(rawText) && rawText.split(/\r?\n/).length >= 3;
    const title = deriveTitle(firstLine, note.filename);
    const skillName = isSkill ? sanitizeSkillDirName(title) : undefined;
    const proposedContent = isSkill
      ? buildSkillMarkdown(skillName!, title, rawText)
      : `- ${rawText.replace(/\r?\n+/g, "\n  ")}`;

    candidates.push({
      title,
      target: isSkill ? "project-skill" : "agents-md",
      ...(skillName ? { skillName } : {}),
      rationale: "提炼自显式记忆笔记，建议沉淀为长期项目约束或可复用 Skill。",
      evidenceFiles: [note.relPath],
      proposedContent
    });
  }

  // 2. Consolidated memory_summary.md `## General Tips` / `## User preferences`
  const summary = readMemorySummary(memoryRoot);
  if (summary.markdown.trim()) {
    const sectionMatch = /##\s+(?:General Tips|User preferences)[^\n]*\n([\s\S]*?)(?=\n##\s+|$)/gi;
    const tips: string[] = [];
    for (const m of summary.markdown.matchAll(sectionMatch)) {
      tips.push(...extractBulletLines(m[1] || ""));
    }
    const uniqueTips = [...new Set(tips)].slice(0, 6);
    if (uniqueTips.length > 0) {
      const safeBody = redactMemorySecrets(uniqueTips.map((t) => `- ${t}`).join("\n"));
      candidates.push({
        title: "跨会话高频工程约定与避坑清单",
        target: "agents-md",
        rationale: `从 memory_summary.md 提炼出 ${uniqueTips.length} 条反复出现的项目规则，写入 AGENTS.md 可稳定约束后续所有会话。`,
        evidenceFiles: ["memory_summary.md"],
        proposedContent: safeBody
      });
    }
  }

  // 3. Rollout summaries with recurring troubleshooting / goal repair lessons
  const summaries = listRolloutSummaryInfos(memoryRoot, readMemoryIndex(memoryRoot))
    .filter((s) => s.status === "succeeded" && s.summaryFile)
    .slice(0, 20);
  const summaryLessons: Array<{ file: string; line: string }> = [];
  for (const s of summaries) {
    if (!s.summaryFile) continue;
    const full = join(memoryRoot, s.summaryFile);
    if (!existsSync(full)) continue;
    const text = redactMemorySecrets(readFileSync(full, "utf8"));
    for (const line of extractBulletLines(text).slice(0, 3)) {
      summaryLessons.push({ file: s.summaryFile, line });
    }
  }
  if (summaryLessons.length >= 2) {
    const files = [...new Set(summaryLessons.map((item) => item.file))].slice(0, 4);
    const lines = [...new Set(summaryLessons.map((item) => item.line))].slice(0, 5);
    candidates.push({
      title: deriveTitle(lines[0]!, "历史会话排查与验证经验"),
      target: "agents-md",
      rationale: `汇总自 ${files.length} 份历史会话提炼记录的构建、修复与验证经验。`,
      evidenceFiles: files,
      proposedContent: redactMemorySecrets(lines.map((l) => `- ${l}`).join("\n"))
    });
  }

  const now = Date.now();
  let addedCount = 0;
  const next = [...existing];
  for (const cand of candidates) {
    const fp = makeFingerprint(cand.target, cand.title, cand.proposedContent);
    if (knownFingerprints.has(fp)) continue;
    knownFingerprints.add(fp);
    next.unshift({
      id: `lesson-${createHash("sha256").update(`${fp}:${now}:${addedCount}`).digest("hex").slice(0, 10)}`,
      fingerprint: fp,
      title: cand.title,
      target: cand.target,
      ...(opts?.projectId ? { projectId: opts.projectId } : {}),
      ...(opts?.projectName ? { projectName: opts.projectName } : {}),
      ...(opts?.cwd ? { cwd: opts.cwd } : {}),
      ...(cand.skillName ? { skillName: cand.skillName } : {}),
      rationale: cand.rationale,
      evidenceFiles: cand.evidenceFiles,
      proposedContent: cand.proposedContent,
      status: "pending",
      createdAt: now,
      updatedAt: now
    });
    addedCount++;
  }

  if (addedCount > 0) {
    writeLessonDrafts(memoryRoot, next);
  }
  return { drafts: readLessonDrafts(memoryRoot), addedCount };
}

function resolveAdoptionTarget(
  projectCwd: string,
  target: MemoryLessonTarget,
  skillName?: string
): { absPath: string; relPath: string } {
  const root = resolve(projectCwd);
  if (!existsSync(root)) {
    throw new Error(`项目目录不存在：${root}`);
  }
  if (target === "agents-md") {
    const absPath = resolve(root, "AGENTS.md");
    if (existsSync(absPath) && lstatSync(absPath).isSymbolicLink()) {
      throw new Error("拒绝写入符号链接形式的 AGENTS.md");
    }
    return { absPath, relPath: "AGENTS.md" };
  }
  const cleanSkill = sanitizeSkillDirName(skillName || "learned-workflow");
  const absPath = resolve(root, ".pi", "skills", cleanSkill, "SKILL.md");
  if (!isPathInsideDir(root, absPath)) {
    throw new Error("Skill 目标路径越界");
  }
  for (const seg of [join(root, ".pi"), join(root, ".pi", "skills"), join(root, ".pi", "skills", cleanSkill), absPath]) {
    if (existsSync(seg) && lstatSync(seg).isSymbolicLink()) {
      throw new Error(`拒绝通过符号链接写入：${relative(root, seg)}`);
    }
  }
  return { absPath, relPath: `.pi/skills/${cleanSkill}/SKILL.md` };
}

function buildNextFileContent(
  existingContent: string | null,
  target: MemoryLessonTarget,
  proposedContent: string
): string {
  const cleanProposed = redactMemorySecrets(proposedContent).trim();
  if (target === "project-skill") {
    return cleanProposed + "\n";
  }
  if (!existingContent || !existingContent.trim()) {
    return `# Project Agent Guidelines\n\n## Learned Conventions\n\n${cleanProposed}\n`;
  }
  const normalizedExisting = existingContent.endsWith("\n") ? existingContent : `${existingContent}\n`;
  if (/^##\s+Learned Conventions\s*$/m.test(normalizedExisting)) {
    return `${normalizedExisting}\n${cleanProposed}\n`;
  }
  return `${normalizedExisting}\n## Learned Conventions\n\n${cleanProposed}\n`;
}

export function previewLessonDraftAdoption(
  memoryRoot: string,
  draftId: string,
  projectCwd: string,
  overrides?: { target?: MemoryLessonTarget; skillName?: string; content?: string }
): MemoryLessonPreviewPayload {
  const drafts = readLessonDrafts(memoryRoot);
  const draft = drafts.find((d) => d.id === draftId);
  if (!draft) {
    throw new Error(`找不到规则草案：${draftId}`);
  }
  const target = overrides?.target ?? draft.target;
  const skillName = overrides?.skillName ?? draft.skillName;
  const content = overrides?.content ?? draft.proposedContent;
  const { absPath, relPath } = resolveAdoptionTarget(projectCwd, target, skillName);
  const existed = existsSync(absPath);
  const before = existed ? readFileSync(absPath, "utf8") : "";
  const after = buildNextFileContent(existed ? before : null, target, content);
  const unifiedDiff = computeUnifiedDiff({
    displayPath: relPath,
    beforeText: existed ? before : null,
    afterText: after
  }).diff;
  return {
    draftId: draft.id,
    target,
    targetPath: absPath,
    relPath,
    isNewFile: !existed,
    proposedContent: after,
    unifiedDiff
  };
}

export function adoptLessonDraft(
  memoryRoot: string,
  draftId: string,
  projectCwd: string,
  overrides?: { target?: MemoryLessonTarget; skillName?: string; content?: string }
): { draft: MemoryLessonDraft; targetPath: string; relPath: string } {
  const preview = previewLessonDraftAdoption(memoryRoot, draftId, projectCwd, overrides);
  mkdirSync(dirname(preview.targetPath), { recursive: true, mode: 0o755 });
  writeAtomicSecure(preview.targetPath, preview.proposedContent);

  const drafts = readLessonDrafts(memoryRoot);
  const now = Date.now();
  let updated: MemoryLessonDraft | undefined;
  const next = drafts.map((d) => {
    if (d.id !== draftId) return d;
    updated = {
      ...d,
      target: preview.target,
      ...(overrides?.skillName ? { skillName: sanitizeSkillDirName(overrides.skillName) } : {}),
      status: "adopted",
      adoptedPath: preview.relPath,
      updatedAt: now
    };
    return updated;
  });
  writeLessonDrafts(memoryRoot, next);
  if (!updated) throw new Error(`找不到规则草案：${draftId}`);
  return { draft: updated, targetPath: preview.targetPath, relPath: preview.relPath };
}

export function dismissLessonDraft(memoryRoot: string, draftId: string): MemoryLessonDraft {
  const drafts = readLessonDrafts(memoryRoot);
  const now = Date.now();
  let updated: MemoryLessonDraft | undefined;
  const next = drafts.map((d) => {
    if (d.id !== draftId) return d;
    updated = { ...d, status: "dismissed", updatedAt: now };
    return updated;
  });
  if (!updated) throw new Error(`找不到规则草案：${draftId}`);
  writeLessonDrafts(memoryRoot, next);
  return updated;
}
