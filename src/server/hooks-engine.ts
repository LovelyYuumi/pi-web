import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  BUILTIN_HOOK_TEMPLATES,
  HOOK_EVENTS,
  HOOK_EVENT_SET,
  clampHookTimeoutMs,
  executeHooksForEvent,
  loadEffectiveHooks,
  type BuiltinHookTemplate,
  type HookEventName,
  type HookExecutionRecord,
  type HookRuleInput,
  type ResolvedHookRule
} from "../../extensions/hooks-runtime.mjs";
import { inspectProjectTrust, resolveAgentDir } from "../pi/discovery.js";
import { isPathInsideDir } from "../platform/paths.js";
import type { ConfigScope, HookConfigDocument, HooksOverviewPayload } from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";

export type { BuiltinHookTemplate, HookEventName, HookExecutionRecord, HookRuleInput, ResolvedHookRule };
export { BUILTIN_HOOK_TEMPLATES, HOOK_EVENTS };

const MAX_RULES_PER_EVENT = 32;

function isTrustedStatus(status: string): boolean {
  return status === "saved_approved" || status === "global_always";
}

function groupByEvent(rules: readonly ResolvedHookRule[]): HookConfigDocument["hooks"] {
  const grouped: HookConfigDocument["hooks"] = {};
  for (const rule of rules) {
    const list = grouped[rule.event] ?? (grouped[rule.event] = []);
    list.push({
      id: rule.id,
      name: rule.name,
      type: rule.type,
      ...(rule.command !== undefined ? { command: rule.command } : {}),
      ...(rule.instructions !== undefined ? { instructions: rule.instructions } : {}),
      ...(rule.matcher !== undefined ? { matcher: rule.matcher } : {}),
      ...(rule.pathGlob !== undefined ? { pathGlob: rule.pathGlob } : {}),
      timeoutMs: rule.timeoutMs,
      onError: rule.onError,
      enabled: rule.enabled
    });
  }
  return grouped;
}

/**
 * Reads global hooks, project `.pi/hooks.json`, read-only discovered Claude Code hooks,
 * Project Trust state, and built-in templates for Settings UI & diagnostics.
 */
export function readHooksOverview(options: {
  agentDirOverride?: string;
  cwd?: string;
}): HooksOverviewPayload {
  const agentDir = resolveAgentDir(options.agentDirOverride);
  const trust = options.cwd ? inspectProjectTrust(options.cwd, agentDir) : null;
  const projectTrusted = trust ? isTrustedStatus(trust.status) : false;

  const effective = loadEffectiveHooks({
    agentDir,
    cwd: options.cwd,
    projectTrusted
  });

  return {
    events: [...HOOK_EVENTS],
    globalPath: effective.globalPath,
    projectPath: effective.projectPath || undefined,
    projectTrusted,
    trustStatus: trust?.status,
    globalHooks: effective.globalHooks,
    projectHooks: effective.projectHooks,
    claudeHooks: effective.claudeHooks,
    pendingTrustCount: effective.pendingTrustHooks.length,
    templates: BUILTIN_HOOK_TEMPLATES.map((t) => ({
      templateId: t.templateId,
      event: t.event,
      title: t.title,
      description: t.description,
      rule: { ...t.rule }
    }))
  };
}

function validateHooksDocument(raw: unknown): HookConfigDocument {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Hooks 配置必须是 JSON 对象。");
  }
  const obj = raw as Record<string, unknown>;
  const rawHooks = obj.hooks && typeof obj.hooks === "object" && !Array.isArray(obj.hooks)
    ? (obj.hooks as Record<string, unknown>)
    : obj;

  const cleaned: HookConfigDocument["hooks"] = {};
  for (const [eventKey, list] of Object.entries(rawHooks)) {
    if (!HOOK_EVENT_SET.has(eventKey)) {
      throw new Error(`不支持的 Hook 事件：${eventKey}`);
    }
    if (!Array.isArray(list)) {
      throw new Error(`事件 ${eventKey} 的 Hook 列表必须是数组。`);
    }
    if (list.length > MAX_RULES_PER_EVENT) {
      throw new Error(`事件 ${eventKey} 最多配置 ${MAX_RULES_PER_EVENT} 条 Hook。`);
    }
    const validRules: HookRuleInput[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error(`事件 ${eventKey} 第 ${i + 1} 条规则格式无效。`);
      }
      const r = item as Record<string, unknown>;
      const type = r.type === "classifier" ? "classifier" : "command";
      const command = typeof r.command === "string" ? r.command.trim() : "";
      const instructions = typeof r.instructions === "string" ? r.instructions.trim() : "";
      if (type === "command" && !command) {
        throw new Error(`事件 ${eventKey} 第 ${i + 1} 条命令 Hook 缺少 command。`);
      }
      if (type === "classifier" && !instructions) {
        throw new Error(`事件 ${eventKey} 第 ${i + 1} 条分类器 Hook 缺少 instructions。`);
      }
      const id =
        typeof r.id === "string" && r.id.trim()
          ? r.id.trim().slice(0, 64)
          : `hook-${eventKey.toLowerCase()}-${i + 1}`;
      const name =
        typeof r.name === "string" && r.name.trim()
          ? r.name.trim().slice(0, 80)
          : type === "command"
            ? command.slice(0, 48)
            : instructions.slice(0, 48);
      const matcher = typeof r.matcher === "string" && r.matcher.trim() ? r.matcher.trim().slice(0, 160) : undefined;
      const pathGlob = typeof r.pathGlob === "string" && r.pathGlob.trim() ? r.pathGlob.trim().slice(0, 200) : undefined;
      const onError = r.onError === "fail-closed" ? "fail-closed" : "fail-open";
      const enabled = r.enabled !== false;
      const timeoutMs = clampHookTimeoutMs(r.timeoutMs);
      validRules.push({
        id,
        name,
        type,
        ...(type === "command" ? { command } : { instructions }),
        ...(matcher ? { matcher } : {}),
        ...(pathGlob ? { pathGlob } : {}),
        timeoutMs,
        onError,
        enabled
      });
    }
    if (validRules.length > 0) {
      cleaned[eventKey as HookEventName] = validRules;
    }
  }
  return { hooks: cleaned };
}

/**
 * Validates and atomically writes global (`<agentDir>/pi-studio/hooks.json`) or project
 * (`<cwd>/.pi/hooks.json`) hooks config. Never modifies `.claude/settings.json`.
 */
export function saveHooksConfig(options: {
  scope: ConfigScope;
  agentDirOverride?: string;
  cwd?: string;
  document: unknown;
}): HooksOverviewPayload {
  const agentDir = resolveAgentDir(options.agentDirOverride);
  const validated = validateHooksDocument(options.document);

  let targetPath: string;
  if (options.scope === "project") {
    if (!options.cwd) {
      throw new Error("保存项目级 Hooks 需要指定当前项目目录。");
    }
    const realRoot = realpathSync(resolve(options.cwd));
    const piDir = join(realRoot, ".pi");
    if (existsSync(piDir) && lstatSync(piDir).isSymbolicLink()) {
      throw new Error("拒绝向符号链接形式的 .pi 目录写入 hooks.json。");
    }
    targetPath = join(piDir, "hooks.json");
    if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
      throw new Error("拒绝覆盖符号链接形式的 .pi/hooks.json。");
    }
    if (!isPathInsideDir(realRoot, targetPath)) {
      throw new Error("目标 hooks.json 超出当前项目目录。");
    }
    mkdirSync(piDir, { recursive: true, mode: 0o700 });
  } else {
    const dir = join(agentDir, "pi-studio");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    targetPath = join(dir, "hooks.json");
  }

  writeAtomicSecure(targetPath, JSON.stringify(validated, null, 2) + "\n");
  return readHooksOverview({ agentDirOverride: agentDir, cwd: options.cwd });
}

/**
 * Runs `WorktreeCreate` lifecycle hooks on the Daemon side after an isolated Git worktree is created.
 * Project hooks execute ONLY when `sourceRepoPath` passes Project Trust.
 */
export async function runWorktreeCreateHooks(options: {
  agentDirOverride?: string;
  sourceRepoPath: string;
  worktreePath: string;
  branchName: string;
}): Promise<{ blocked: boolean; blockReason?: string; records: HookExecutionRecord[]; pendingTrustCount: number }> {
  const agentDir = resolveAgentDir(options.agentDirOverride);
  const trust = inspectProjectTrust(options.sourceRepoPath, agentDir);
  const projectTrusted = isTrustedStatus(trust.status);
  const effective = loadEffectiveHooks({
    agentDir,
    cwd: options.sourceRepoPath,
    projectTrusted
  });
  const rules = effective.activeHooks.filter((h) => h.event === "WorktreeCreate");
  if (rules.length === 0) {
    return {
      blocked: false,
      records: [],
      pendingTrustCount: effective.pendingTrustHooks.filter((h) => h.event === "WorktreeCreate").length
    };
  }
  const result = await executeHooksForEvent({
    event: "WorktreeCreate",
    rules,
    payload: {
      event: "WorktreeCreate",
      cwd: options.worktreePath,
      worktreePath: options.worktreePath,
      sourceRepoPath: options.sourceRepoPath,
      branchName: options.branchName
    },
    cwd: options.worktreePath
  });
  return {
    blocked: result.blocked,
    blockReason: result.blockReason,
    records: result.records,
    pendingTrustCount: effective.pendingTrustHooks.filter((h) => h.event === "WorktreeCreate").length
  };
}

export function serializeHooksForScope(rules: readonly ResolvedHookRule[]): HookConfigDocument {
  return { hooks: groupByEvent(rules) };
}
