import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PERMISSION_STATUS_KEY = "pi-studio-permission";
export const PERMISSION_STATE_CUSTOM_TYPE = "pi-studio-permission-state";
export const PERMISSION_LOCK_EVENT = "pi-studio:readonly-lock";
export const PERMISSION_COMMAND = "permission";
export const PERMISSION_MODES = ["read-only", "ask-risky", "standard"];

export const READ_ONLY_CORE_TOOLS = ["read", "grep", "find", "ls"];
export const READ_ONLY_META_TOOLS = [
  "ask_question",
  "plan_ready",
  "run_subagent",
  "run_subagents",
  "memory_list",
  "memory_search",
  "memory_read"
];

const READ_ONLY_ALLOWED_SET = new Set([...READ_ONLY_CORE_TOOLS, ...READ_ONLY_META_TOOLS]);
const EXPLICIT_ACP_PROVIDERS = new Set(["qoder-acp", "antigravity-acp", "gemini-acp"]);
const FILE_MUTATION_TOOLS = new Set(["write", "edit", "multi_edit", "patch", "apply_patch", "delete", "delete_file"]);
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "exec", "run_command"]);
const SENSITIVE_BASENAMES = new Set([
  "auth.json",
  "mcp-auth.json",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  ".npmrc",
  ".pypirc",
  ".netrc"
]);

const RISKY_SELECT_ONCE = "仅本次允许";
const RISKY_SELECT_SESSION = "本会话记住此类操作（精确范围）";
const RISKY_SELECT_DENY = "拒绝执行";

const fallbackBuses = new WeakMap();
const READ_PERMISSION_MODE_EVENT = "pi-studio:read-permission-mode";

export function readExtensionPermissionMode(pi) {
  if (process.env.PI_STUDIO_FORCE_READ_ONLY === "1") return "read-only";
  let mode;
  getSharedExtensionBus(pi)?.emit(READ_PERMISSION_MODE_EVENT, (current) => { mode = current; });
  return mode;
}

/**
 * Resolves the event bus shared between extensions attached to the same `pi` instance,
 * falling back to an isolated per-`pi` bus in lightweight test harnesses.
 */
export function getSharedExtensionBus(pi) {
  if (pi?.events && typeof pi.events.on === "function" && typeof pi.events.emit === "function") {
    return pi.events;
  }
  if (!pi || (typeof pi !== "object" && typeof pi !== "function")) {
    return undefined;
  }
  let bus = fallbackBuses.get(pi);
  if (!bus) {
    const listeners = new Map();
    bus = {
      on(eventName, fn) {
        const set = listeners.get(eventName) ?? new Set();
        set.add(fn);
        listeners.set(eventName, set);
        return () => set.delete(fn);
      },
      emit(eventName, payload) {
        const set = listeners.get(eventName);
        if (!set) return;
        for (const fn of [...set]) {
          fn(payload);
        }
      }
    };
    fallbackBuses.set(pi, bus);
  }
  return bus;
}

/**
 * Returns false for external ACP providers whose tool execution bypasses Pi's `tool_call` hook.
 */
export function supportsProviderToolGuard(provider) {
  if (!provider || typeof provider !== "string") return true;
  const normalized = provider.trim().toLowerCase();
  if (!normalized) return true;
  if (EXPLICIT_ACP_PROVIDERS.has(normalized) || normalized.endsWith("-acp")) {
    return false;
  }
  return true;
}

/**
 * Fail-closed read-only tool allowlist. Rejects write, edit, bash, powershell, generate_image,
 * codemode, MCP tools, and any unknown tool names.
 */
export function isToolAllowedInReadOnly(toolName) {
  if (typeof toolName !== "string") return false;
  return READ_ONLY_ALLOWED_SET.has(toolName.trim());
}

/**
 * Computes active tools for current policy without blindly restoring stale privileged snapshots.
 */
export function computeEffectiveActiveTools(allToolNames, { effectiveReadOnly, baseActiveTools } = {}) {
  const available = Array.isArray(allToolNames)
    ? allToolNames.filter((name) => typeof name === "string" && name.length > 0)
    : [];

  if (effectiveReadOnly) {
    const seen = new Set();
    const out = [];
    for (const name of available) {
      if (isToolAllowedInReadOnly(name) && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  if (Array.isArray(baseActiveTools)) {
    const availableSet = new Set(available);
    const seen = new Set();
    const out = [];
    for (const name of baseActiveTools) {
      if (typeof name === "string" && availableSet.has(name) && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  return [...new Set(available)];
}

function normalizePermissionMode(mode) {
  if (mode === "read-only" || mode === "ask-risky" || mode === "standard") {
    return mode;
  }
  return null;
}

function normalizePathForCompare(p) {
  const resolved = resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideOrSameRoot(rootPath, candidatePath) {
  const rootNorm = normalizePathForCompare(rootPath);
  const candNorm = normalizePathForCompare(candidatePath);
  if (rootNorm === candNorm) return true;
  const rel = relative(rootNorm, candNorm);
  return Boolean(rel && !rel.startsWith("..") && !isAbsolute(rel));
}

function safeRealpath(targetPath) {
  try {
    return realpathSync.native ? realpathSync.native(targetPath) : realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

function resolveCurrentAuthorizedRoots(cwd) {
  const fallbackRoot = typeof cwd === "string" && cwd.trim() ? cwd.trim() : process.cwd();
  const snapDir = process.env.PI_STUDIO_TURN_SNAPSHOT_DIR;
  if (snapDir) {
    try {
      const parsed = JSON.parse(readFileSync(join(snapDir, "authorized-roots.json"), "utf8"));
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray(parsed.roots)
          ? parsed.roots
          : null;
      if (list) {
        const clean = list.filter((item) => typeof item === "string" && item.trim().length > 0);
        if (clean.length > 0) return clean;
      }
    } catch {
      // Fallback to env/cwd
    }
  }
  const rawEnv = process.env.PI_STUDIO_AUTHORIZED_ROOTS;
  if (rawEnv) {
    try {
      const parsed = JSON.parse(rawEnv);
      if (Array.isArray(parsed)) {
        const clean = parsed.filter((item) => typeof item === "string" && item.trim().length > 0);
        if (clean.length > 0) return clean;
      }
    } catch {
      // Ignore malformed env payload
    }
  }
  return [fallbackRoot];
}

function expandHomePath(rawPath) {
  const home = homedir();
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return join(home, rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Mirrors Pi's `write`/`edit` path normalization (strip leading `@`, Unicode whitespace,
 * and decode `file://` URLs). Returns `{ ok: false }` for malformed `file://` URLs so callers fail closed.
 */
function normalizeToolPathInput(rawPath) {
  let cleaned = String(rawPath ?? "").replace(/^[\s\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+|[\s\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+$/g, "");
  if (cleaned.startsWith("@")) {
    cleaned = cleaned.slice(1).trim();
  }
  if (/^file:\/\//i.test(cleaned)) {
    try {
      cleaned = fileURLToPath(cleaned);
    } catch {
      return { ok: false, cleaned };
    }
  }
  if (!cleaned) return { ok: false, cleaned: "" };
  return { ok: true, cleaned: expandHomePath(cleaned) };
}

function isSensitiveFileTarget(resolvedPath) {
  const posix = resolvedPath.replace(/\\/g, "/").toLowerCase();
  const base = basename(posix);
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base === ".env" || (base.startsWith(".env.") && base !== ".env.example" && base !== ".env.sample" && base !== ".env.template")) {
    return true;
  }
  if (posix.includes("/.git/hooks/") || posix.endsWith("/.git/config") || posix.endsWith("/.git/hooks")) {
    return true;
  }
  if (
    posix.includes("/.ssh/") ||
    posix.includes("/.aws/") ||
    posix.includes("/.gnupg/") ||
    posix.endsWith("/.pi/agent/auth.json") ||
    posix.endsWith("/.pi/agent/mcp-auth.json")
  ) {
    return true;
  }
  return false;
}

function checkPathInsideRoots(candidateRawPath, cwd, canonicalRoots) {
  const expanded = expandHomePath(candidateRawPath);
  const absCandidate = resolve(cwd || process.cwd(), expanded);
  const segments = [];
  let cursor = absCandidate;

  while (true) {
    try {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        let linkResolved;
        try {
          linkResolved = realpathSync.native ? realpathSync.native(cursor) : realpathSync(cursor);
        } catch {
          try {
            const rawLink = readlinkSync(cursor);
            linkResolved = isAbsolute(rawLink) ? resolve(rawLink) : resolve(dirname(cursor), rawLink);
          } catch {
            return { inside: false, escapedBySymlink: true, resolvedTarget: absCandidate };
          }
        }
        const rebuilt = segments.length > 0 ? resolve(linkResolved, ...segments.reverse()) : linkResolved;
        const ok = canonicalRoots.some((root) => isInsideOrSameRoot(root, rebuilt) && isInsideOrSameRoot(root, linkResolved));
        return { inside: ok, escapedBySymlink: !ok, resolvedTarget: rebuilt };
      }
      const baseReal = safeRealpath(cursor);
      const rebuilt = segments.length > 0 ? resolve(baseReal, ...segments.reverse()) : baseReal;
      const ok = canonicalRoots.some((root) => isInsideOrSameRoot(root, rebuilt));
      return { inside: ok, escapedBySymlink: false, resolvedTarget: rebuilt };
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) break;
      segments.push(basename(cursor));
      cursor = parent;
    }
  }

  return {
    inside: canonicalRoots.some((root) => isInsideOrSameRoot(root, absCandidate)),
    escapedBySymlink: false,
    resolvedTarget: absCandidate
  };
}

function classifyShellCommand(rawCommand, cwd, canonicalRoots) {
  const command = typeof rawCommand === "string" ? rawCommand : "";
  const normalized = command.trim().replace(/\s+/g, " ");
  if (!normalized) {
    return { risky: false };
  }
  const ruleKey = `bash:${normalized}`;

  if (
    /\b(?:rm|unlink|rmdir)\b[^;&|\n]*(?:-[^\s]*[rRf]|--recursive|--force)|(?:^|[;&|\s])(?:Remove-Item|ri|del|erase)\b[^;&|\n]*-(?:Recurse|Force)\b/i.test(
      normalized
    ) ||
    /\brm\s+(?:~|\/|\.\.)/i.test(normalized)
  ) {
    return { risky: true, reason: `包含强制或递归删除命令：${normalized}`, ruleKey };
  }

  if (
    /\bgit\s+(?:push|reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+--|restore\b|branch\s+-D|rebase\b|tag\s+-d|filter-branch|update-ref)\b/i.test(
      normalized
    )
  ) {
    return { risky: true, reason: `包含高影响 Git 变更或推送命令：${normalized}`, ruleKey };
  }

  if (
    /\b(?:sudo|doas|su|chmod|chown|chgrp|mkfs(?:\.\w+)?|fdisk|parted|dd\s+if=|killall|pkill|shutdown|reboot|halt|poweroff|launchctl|systemctl)\b/i.test(
      normalized
    )
  ) {
    return { risky: true, reason: `包含系统权限、磁盘或进程控制命令：${normalized}`, ruleKey };
  }

  if (/\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh|fish|pwsh|python[23]?|node)\b/i.test(normalized)) {
    return { risky: true, reason: `检测到远程脚本管道执行：${normalized}`, ruleKey };
  }

  if (/\bnpm\s+(?:publish|unpublish)\b|\bdocker\s+(?:rm|rmi|system\s+prune|volume\s+rm)\b/i.test(normalized)) {
    return { risky: true, reason: `包含包发布或容器清理命令：${normalized}`, ruleKey };
  }

  if (/(?:^|[^0-9])>{1,2}\s*(?:~\/|\/|\.\.\/)/.test(normalized)) {
    return { risky: true, reason: `检测到向工作区外或绝对路径重定向写入：${normalized}`, ruleKey };
  }

  if (/(?:^|\s)(?:~\/\.ssh|~\/\.aws|~\/\.gnupg|~\/\.pi\/agent\/auth\.json|\/etc\/|\/usr\/|\/var\/|\/System\/)/i.test(normalized)) {
    return { risky: true, reason: `访问或修改系统/凭据目录：${normalized}`, ruleKey };
  }

  // Also check every relative redirect target against all authorized roots (incl. symlink escape)
  const redirectRe = /(?:^|[^0-9])>{1,2}\s*([^\s;|&]+)/g;
  let redirectMatch;
  while ((redirectMatch = redirectRe.exec(normalized))) {
    const rawTarget = redirectMatch[1];
    if (!rawTarget) continue;
    const check = checkPathInsideRoots(rawTarget, cwd, canonicalRoots);
    if (!check.inside || isSensitiveFileTarget(check.resolvedTarget)) {
      return { risky: true, reason: `重定向输出超出授权目录或命中敏感路径：${normalized}`, ruleKey };
    }
  }

  return { risky: false };
}

/**
 * Classifies whether a Pi `tool_call` is high-risk under `ask-risky` mode,
 * returning an exact scoped `ruleKey` so session-level remembers stay narrowly bounded.
 */
export function classifyRiskyToolCall(toolName, input, authorizedRoots, cwd) {
  const name = typeof toolName === "string" ? toolName.trim() : "";
  if (!name) {
    return { risky: true, reason: "未知工具调用", ruleKey: "tool:unknown" };
  }
  // Subagent dispatch can spawn write-capable child processes (e.g. coder) that bypass parent ask-risky prompts
  if (name === "run_subagent" || name === "run_subagents") {
    const args = input && typeof input === "object" ? input : {};
    const roles =
      name === "run_subagents" && Array.isArray(args.tasks)
        ? args.tasks
            .map((t) => (t && typeof t.role === "string" ? t.role.trim() : "unknown"))
            .filter(Boolean)
            .sort()
            .join(",")
        : typeof args.role === "string" && args.role.trim()
          ? args.role.trim()
          : "default";
    return {
      risky: true,
      reason: `高危确认模式下派发子 Agent（${roles || "default"}，子进程可能含写工具）`,
      ruleKey: `subagent:${name}:${roles || "default"}`
    };
  }
  if (isToolAllowedInReadOnly(name)) {
    return { risky: false };
  }

  const effectiveCwd = typeof cwd === "string" && cwd.trim() ? cwd.trim() : process.cwd();
  const rootsRaw =
    Array.isArray(authorizedRoots) && authorizedRoots.length > 0 ? authorizedRoots : [effectiveCwd];
  const canonicalRoots = rootsRaw.map((root) => safeRealpath(root));
  const args = input && typeof input === "object" ? input : {};

  if (FILE_MUTATION_TOOLS.has(name)) {
    const rawTarget = args.path ?? args.file_path ?? args.filePath ?? args.target ?? args.filename;
    if (typeof rawTarget !== "string" || !rawTarget.trim()) {
      return {
        risky: true,
        reason: `工具 ${name} 缺少明确目标路径`,
        ruleKey: `file:${name}:unknown`
      };
    }

    const normInput = normalizeToolPathInput(rawTarget);
    if (!normInput.ok) {
      return {
        risky: true,
        reason: `无法安全解析目标路径（已默认拦截确认）：${rawTarget.trim()}`,
        ruleKey: `file:${name}:invalid:${rawTarget.trim().slice(0, 120)}`
      };
    }

    const check = checkPathInsideRoots(normInput.cleaned, effectiveCwd, canonicalRoots);
    if (isSensitiveFileTarget(check.resolvedTarget)) {
      return {
        risky: true,
        reason: `写入或修改敏感文件 / Git 配置：${check.resolvedTarget}`,
        ruleKey: `file:${name}:sensitive:${check.resolvedTarget}`
      };
    }
    if (!check.inside) {
      return {
        risky: true,
        reason: check.escapedBySymlink
          ? `符号链接逃逸到授权目录外：${normInput.cleaned} -> ${check.resolvedTarget}`
          : `向授权项目目录外写入文件：${check.resolvedTarget}`,
        ruleKey: `file:${name}:dir:${dirname(check.resolvedTarget)}`
      };
    }
    return { risky: false };
  }

  if (SHELL_TOOLS.has(name)) {
    const rawCmd = args.command ?? args.cmd ?? args.script ?? "";
    return classifyShellCommand(rawCmd, effectiveCwd, canonicalRoots);
  }

  const rawHint = args.path ?? args.file_path ?? args.filePath ?? args.url ?? args.server ?? args.name;
  const targetHint = typeof rawHint === "string" && rawHint.trim() ? `:${rawHint.trim().slice(0, 120)}` : "";
  return {
    risky: true,
    reason: `高权限或外部扩展工具调用：${name}`,
    ruleKey: `tool:${name}${targetHint}`
  };
}

function readStudioDefaultMode(agentDir) {
  try {
    const settings = JSON.parse(readFileSync(join(agentDir, "pi-studio", "permissions.json"), "utf8"));
    return normalizePermissionMode(typeof settings?.defaultMode === "string" ? settings.defaultMode.trim() : null) ?? "ask-risky";
  } catch {
    return "ask-risky";
  }
}

export default function (pi) {
  const forcedReadOnly = process.env.PI_STUDIO_FORCE_READ_ONLY === "1";
  const studioAgentDir = process.env.PI_STUDIO_AGENT_DIR;
  const draftMode = studioAgentDir && !forcedReadOnly
    ? normalizePermissionMode(process.env.PI_STUDIO_DRAFT_PERMISSION_MODE)
    : null;
  let inheritedMode = forcedReadOnly
    ? "read-only"
    : normalizePermissionMode(process.env.PI_STUDIO_INITIAL_PERMISSION_MODE) ?? (studioAgentDir ? "ask-risky" : "standard");
  const rawMaxSubagents = process.env.PI_STUDIO_MAX_SUBAGENTS;
  const maxSubagents =
    typeof rawMaxSubagents === "string" && /^\d+$/.test(rawMaxSubagents.trim())
      ? Number(rawMaxSubagents.trim())
      : null;
  let spawnedSubagentsCount = 0;
  let baseMode = inheritedMode;
  let explicitMode = false;
  const readOnlyLocks = new Set();
  const sessionRules = new Set();
  let standardBaselineTools = null;

  const isEffectiveReadOnly = () => forcedReadOnly || baseMode === "read-only" || readOnlyLocks.size > 0;

  const publishStatus = (ctx) => {
    const payload = {
      baseMode,
      explicitMode,
      effectiveReadOnly: isEffectiveReadOnly(),
      locks: Array.from(readOnlyLocks).sort(),
      forced: forcedReadOnly,
      sessionRuleCount: sessionRules.size
    };
    ctx?.ui?.setStatus?.(PERMISSION_STATUS_KEY, JSON.stringify(payload));
  };

  const getAllToolNames = () => {
    if (typeof pi.getAllTools === "function") {
      const meta = pi.getAllTools();
      if (Array.isArray(meta)) {
        return meta
          .filter((item) => item && typeof item.name === "string" && item.exposure !== "hidden")
          .map((item) => item.name);
      }
    }
    if (typeof pi.getActiveTools === "function") {
      const active = pi.getActiveTools();
      return Array.isArray(active) ? active : [];
    }
    return [];
  };

  const captureBaselineIfStandard = () => {
    if (standardBaselineTools !== null || isEffectiveReadOnly()) return;
    if (typeof pi.getActiveTools === "function") {
      const active = pi.getActiveTools();
      if (Array.isArray(active)) {
        standardBaselineTools = [...active];
      }
    }
  };

  const applyToolPolicy = (ctx, { skipCapture = false } = {}) => {
    const effectiveReadOnly = isEffectiveReadOnly();
    const allToolNames = getAllToolNames();
    if (!effectiveReadOnly && !skipCapture && standardBaselineTools === null && typeof pi.getActiveTools === "function") {
      const current = pi.getActiveTools();
      if (Array.isArray(current)) {
        standardBaselineTools = [...current];
      }
    }
    if (typeof pi.setActiveTools === "function" && allToolNames.length > 0) {
      const nextTools = computeEffectiveActiveTools(allToolNames, {
        effectiveReadOnly,
        baseActiveTools: standardBaselineTools
      });
      pi.setActiveTools(nextTools);
    }
    publishStatus(ctx);
  };

  const reconstructFromBranch = (ctx, { clearLocks = false, clearRules = false, restoreDraft = false } = {}) => {
    const hadLocks = readOnlyLocks.size > 0;
    if (clearLocks) {
      readOnlyLocks.clear();
      standardBaselineTools = null;
    }
    if (clearRules) {
      sessionRules.clear();
    }
    let restoredMode;
    if (!forcedReadOnly) {
      const entries = ctx?.sessionManager?.getBranch?.() ?? [];
      for (const entry of entries) {
        if (
          entry?.type === "custom" &&
          entry.customType === PERMISSION_STATE_CUSTOM_TYPE &&
          entry.data &&
          typeof entry.data === "object"
        ) {
          const parsedMode = normalizePermissionMode(entry.data.baseMode);
          if (parsedMode) {
            restoredMode = parsedMode;
          }
        }
      }
    }
    if (!restoredMode && restoreDraft && draftMode) {
      // An empty draft has no JSONL yet. Recreate its explicit entry so it persists on the first turn.
      restoredMode = draftMode;
      pi.appendEntry?.(PERMISSION_STATE_CUSTOM_TYPE, { baseMode: draftMode, updatedAt: Date.now() });
    }
    explicitMode = restoredMode !== undefined;
    baseMode = restoredMode ?? inheritedMode;
    applyToolPolicy(ctx, { skipCapture: clearLocks && hadLocks });
  };

  const bus = getSharedExtensionBus(pi);
  bus?.on?.(READ_PERMISSION_MODE_EVENT, (reply) => {
    if (typeof reply === "function") reply(isEffectiveReadOnly() ? "read-only" : baseMode);
  });
  bus?.on?.(PERMISSION_LOCK_EVENT, (payload) => {
    const owner = typeof payload?.owner === "string" ? payload.owner.trim() : "";
    if (!owner) return;
    if (payload.active) {
      captureBaselineIfStandard();
      readOnlyLocks.add(owner);
    } else {
      readOnlyLocks.delete(owner);
    }
    applyToolPolicy(payload.ctx);
  });

  if (typeof pi.registerCommand === "function") {
    pi.registerCommand(PERMISSION_COMMAND, {
      description: "查看或切换当前会话工具权限模式（read-only / ask-risky / standard）",
      handler: async (args, ctx) => {
        const arg = typeof args === "string" ? args.trim().toLowerCase() : "";
        if (!arg || arg === "status") {
          publishStatus(ctx);
          const locksLabel = readOnlyLocks.size > 0 ? `（锁定：${Array.from(readOnlyLocks).join(", ")}）` : "";
          ctx?.ui?.notify?.(
            `当前权限模式：${baseMode}${locksLabel} · 本会话记住规则：${sessionRules.size}`,
            "info"
          );
          return;
        }

        if (arg === "_sync-default" && studioAgentDir) {
          // Recheck provenance inside Pi so a racing explicit command always wins.
          if (!forcedReadOnly && !explicitMode) {
            captureBaselineIfStandard();
            baseMode = inheritedMode = readStudioDefaultMode(studioAgentDir);
            applyToolPolicy(ctx);
          }
          return;
        }

        if (arg === "clear-rules") {
          const count = sessionRules.size;
          sessionRules.clear();
          publishStatus(ctx);
          ctx?.ui?.notify?.(`已清空 ${count} 条本会话临时放行规则`, "info");
          return;
        }

        const tokens = arg.split(/\s+/).filter(Boolean);
        const silent = tokens.includes("--silent");
        const modeToken = tokens.find((t) => t !== "--silent") ?? "";
        const mapped = modeToken === "readonly" ? "read-only" : modeToken === "ask" ? "ask-risky" : normalizePermissionMode(modeToken);
        if (!mapped) {
          ctx?.ui?.notify?.("用法：/permission status | read-only | ask-risky | standard | clear-rules", "warning");
          return;
        }

        if (forcedReadOnly && mapped !== "read-only") {
          ctx?.ui?.notify?.("当前子进程处于强制只读锁（PI_STUDIO_FORCE_READ_ONLY），无法解除只读模式。", "error");
          return;
        }

        const provider = ctx?.model?.provider;
        if (mapped !== "standard" && !supportsProviderToolGuard(provider)) {
          ctx?.ui?.notify?.(
            `当前模型供应商「${provider}」不支持 Pi 工具拦截守卫，无法启用 ${mapped} 模式。`,
            "error"
          );
          return;
        }

        if (mapped === "read-only") {
          captureBaselineIfStandard();
        }
        baseMode = mapped;
        explicitMode = true;
        pi.appendEntry?.(PERMISSION_STATE_CUSTOM_TYPE, {
          baseMode,
          updatedAt: Date.now()
        });
        applyToolPolicy(ctx);
        if (!silent) {
          const modeLabel = baseMode === "read-only" ? "只读" : baseMode === "ask-risky" ? "敏感确认" : "完全放行";
          ctx?.ui?.notify?.(`会话权限模式已切换为：${modeLabel}`, "info");
        }
      }
    });
  }

  pi.on("session_start", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: true, clearRules: true, restoreDraft: true }));
  pi.on("session_switch", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: true, clearRules: true }));
  pi.on("session_tree", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: false, clearRules: true }));
  pi.on("before_agent_start", (_event, ctx) => applyToolPolicy(ctx));

  pi.on("tool_call", async (event, ctx) => {
    const toolName = typeof event?.toolName === "string" ? event.toolName : "";
    if (maxSubagents !== null && (toolName === "run_subagent" || toolName === "run_subagents")) {
      const requested =
        toolName === "run_subagents" && Array.isArray(event?.input?.tasks)
          ? Math.max(1, event.input.tasks.length)
          : 1;
      if (maxSubagents === 0 || spawnedSubagentsCount + requested > maxSubagents) {
        return {
          block: true,
          reason: `无人值守子 Agent 数量上限（${maxSubagents}）已达到，已阻断 ${toolName}。`
        };
      }
      spawnedSubagentsCount += requested;
    }

    if (isEffectiveReadOnly()) {
      if (isToolAllowedInReadOnly(toolName)) return undefined;
      return {
        block: true,
        reason: `只读模式已激活，已阻断写权限或未验证工具：${toolName || "unknown"}`
      };
    }

    if (baseMode !== "ask-risky") {
      return undefined;
    }

    const cwd = (ctx && typeof ctx.cwd === "string" && ctx.cwd) || process.cwd();
    const authorizedRoots = resolveCurrentAuthorizedRoots(cwd);
    const risk = classifyRiskyToolCall(toolName, event?.input, authorizedRoots, cwd);
    if (!risk.risky) {
      return undefined;
    }
    if (risk.ruleKey && sessionRules.has(risk.ruleKey)) {
      return undefined;
    }

    if (!ctx?.hasUI || typeof ctx?.ui?.select !== "function") {
      return {
        block: true,
        reason: `高危确认模式（缺少交互确认界面，已默认拒绝）：${risk.reason}`
      };
    }

    let choice;
    try {
      choice = await ctx.ui.select(
        `高危操作确认：${risk.reason}`,
        [RISKY_SELECT_ONCE, RISKY_SELECT_SESSION, RISKY_SELECT_DENY],
        { timeout: 60_000 }
      );
    } catch {
      return {
        block: true,
        reason: `高危操作确认失败或已取消（默认拒绝）：${risk.reason}`
      };
    }

    if (choice === RISKY_SELECT_ONCE) {
      return undefined;
    }
    if (choice === RISKY_SELECT_SESSION) {
      if (risk.ruleKey) {
        sessionRules.add(risk.ruleKey);
        publishStatus(ctx);
      }
      return undefined;
    }

    return {
      block: true,
      reason: `用户拒绝或确认超时（60s），已阻止高危操作：${risk.reason}`
    };
  });
}
