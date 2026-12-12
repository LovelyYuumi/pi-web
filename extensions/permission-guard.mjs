import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PERMISSION_STATUS_KEY = "pi-studio-permission";
export const PERMISSION_STATE_CUSTOM_TYPE = "pi-studio-permission-state";
const PERMISSION_RULE_CUSTOM_TYPE = "pi-studio-permission-rule";
const PERMISSION_RULE_VERSION = 2;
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

// Keep the legacy interpretation as a conservative check across Pi versions and file-tool aliases.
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

// Current Pi built-in write/edit resolveToCwd normalizes internal Unicode spaces,
// strips exactly one leading @ without trimming, and recognizes Windows shell drive paths.
function normalizePiWritePath(rawPath) {
  let cleaned = rawPath.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (cleaned.startsWith("@")) cleaned = cleaned.slice(1);
  if (process.platform === "win32" && !cleaned.includes("\\")) {
    const drive = cleaned.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (drive) cleaned = `${drive[1].toUpperCase()}:\\${(drive[2] ?? "").replaceAll("/", "\\")}`;
  }
  if (cleaned === "~" || cleaned.startsWith("~/") ||
      (process.platform === "win32" && cleaned.startsWith("~\\"))) {
    return expandHomePath(cleaned);
  }
  return cleaned.startsWith("file://") ? fileURLToPath(cleaned) : cleaned;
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
  const absCandidate = resolve(cwd || process.cwd(), candidateRawPath);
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

function isOrdinaryWriteTarget(target) {
  try {
    const stat = lstatSync(target, { throwIfNoEntry: false });
    return !stat || stat.isFile();
  } catch {
    return false;
  }
}

function classifyShellCommand(rawCommand, cwd, canonicalRoots) {
  const command = typeof rawCommand === "string" ? rawCommand : "";
  const normalized = command.trim().replace(/\s+/g, " ");
  if (!normalized) {
    return { risky: false };
  }
  // Normalize only for risk detection/display; the approval hashes the raw arguments.
  if (
    /\b(?:rm|unlink|rmdir)\b[^;&|\n]*(?:-[^\s]*[rRf]|--recursive|--force)|(?:^|[;&|\s])(?:Remove-Item|ri|del|erase)\b[^;&|\n]*-(?:Recurse|Force)\b/i.test(
      normalized
    ) ||
    /\brm\s+(?:~|\/|\.\.)/i.test(normalized)
  ) {
    return { risky: true, reason: `包含强制或递归删除命令：${normalized}`, ruleKey: "shell:delete" };
  }

  if (
    /\bgit\s+(?:push|reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+--|restore\b|branch\s+-D|rebase\b|tag\s+-d|filter-branch|update-ref)\b/i.test(
      normalized
    )
  ) {
    return { risky: true, reason: `包含高影响 Git 变更或推送命令：${normalized}`, ruleKey: "shell:git" };
  }

  if (
    /\b(?:sudo|doas|su|chmod|chown|chgrp|mkfs(?:\.\w+)?|fdisk|parted|dd\s+if=|killall|pkill|shutdown|reboot|halt|poweroff|launchctl|systemctl)\b/i.test(
      normalized
    )
  ) {
    return { risky: true, reason: `包含系统权限、磁盘或进程控制命令：${normalized}`, ruleKey: "shell:system" };
  }

  if (/\b(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh|fish|pwsh|python[23]?|node)\b/i.test(normalized)) {
    return { risky: true, reason: `检测到远程脚本管道执行：${normalized}`, ruleKey: "shell:remote-script" };
  }

  if (/\bnpm\s+(?:publish|unpublish)\b|\bdocker\s+(?:rm|rmi|system\s+prune|volume\s+rm)\b/i.test(normalized)) {
    return { risky: true, reason: `包含包发布或容器清理命令：${normalized}`, ruleKey: "shell:publish-or-cleanup" };
  }

  if (/(?:^|[^0-9])>{1,2}\s*(?:~\/|\/|\.\.\/)/.test(normalized)) {
    return { risky: true, reason: `检测到向工作区外或绝对路径重定向写入：${normalized}`, ruleKey: "shell:absolute-redirect" };
  }

  if (/(?:^|\s)(?:~\/\.ssh|~\/\.aws|~\/\.gnupg|~\/\.pi\/agent\/auth\.json|\/etc\/|\/usr\/|\/var\/|\/System\/)/i.test(normalized)) {
    return { risky: true, reason: `访问或修改系统/凭据目录：${normalized}`, ruleKey: "shell:sensitive-path" };
  }

  // Also check every relative redirect target against all authorized roots (incl. symlink escape)
  const redirectRe = /(?:^|[^0-9])>{1,2}\s*([^\s;|&]+)/g;
  let redirectMatch;
  while ((redirectMatch = redirectRe.exec(normalized))) {
    const rawTarget = redirectMatch[1];
    if (!rawTarget) continue;
    const check = checkPathInsideRoots(expandHomePath(rawTarget), cwd, canonicalRoots);
    if (!check.inside || isSensitiveFileTarget(check.resolvedTarget)) {
      return {
        risky: true,
        reason: `重定向输出超出授权目录或命中敏感路径：${normalized}`,
        ruleKey: `shell:redirect:${check.resolvedTarget}`
      };
    }
  }

  return { risky: false };
}

/**
 * Classifies whether a Pi `tool_call` is high-risk under `ask-risky` mode,
 * returning the risk scope (separate from the exact arguments used for remembered approvals).
 */
export function classifyRiskyToolCall(toolName, input, authorizedRoots, cwd) {
  const name = typeof toolName === "string" ? toolName.trim() : "";
  if (!name) {
    return { risky: true, reason: "未知工具调用" };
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
      ruleKey: "subagent:dispatch"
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
        reason: `工具 ${name} 缺少明确目标路径`
      };
    }

    const normInput = normalizeToolPathInput(rawTarget);
    const invalid = { risky: true, reason: `无法安全解析目标路径（已默认拦截确认）：${rawTarget.trim()}` };
    if (!normInput.ok || rawTarget.includes("\0")) return invalid;
    const candidates = new Set([resolve(effectiveCwd, normInput.cleaned)]);
    if (name === "write" || name === "edit") {
      try {
        candidates.add(resolve(effectiveCwd, normalizePiWritePath(rawTarget)));
      } catch {
        return invalid;
      }
    }

    for (const candidate of candidates) {
      const check = checkPathInsideRoots(candidate, effectiveCwd, canonicalRoots);
      if (isSensitiveFileTarget(check.resolvedTarget)) {
        return {
          risky: true,
          reason: `写入或修改敏感文件 / Git 配置：${check.resolvedTarget}`,
          ...(candidates.size === 1 ? { ruleKey: `file:sensitive:${check.resolvedTarget}` } : {})
        };
      }
      if (!check.inside) {
        const throughLink = check.escapedBySymlink ||
          normalizePathForCompare(candidate) !== normalizePathForCompare(check.resolvedTarget);
        return {
          risky: true,
          reason: throughLink
            ? `符号链接逃逸到授权目录外：${candidate} -> ${check.resolvedTarget}`
            : `向授权项目目录外写入文件：${check.resolvedTarget}`,
          ...(candidates.size === 1 ? { ruleKey: `file:outside:${check.resolvedTarget}` } : {}),
          ...(name === "write" && candidates.size === 1 && !throughLink && isOrdinaryWriteTarget(candidate)
            ? { directory: dirname(check.resolvedTarget) }
            : {})
        };
      }
    }
    return { risky: false };
  }

  if (SHELL_TOOLS.has(name)) {
    const rawCmd = args.command ?? args.cmd ?? args.script ?? "";
    return classifyShellCommand(rawCmd, effectiveCwd, canonicalRoots);
  }

  return {
    risky: true,
    reason: `高权限或外部扩展工具调用：${name}`,
    ruleKey: "tool:external"
  };
}

// Unlike JSON.stringify on an arbitrary tool input, this cannot silently omit
// properties or run a toJSON/getter. Preserve key order for opaque tools that may
// process object members in order, as well as array order for batch dispatch.
function encodeExactJson(value, depth = 0) {
  if (depth > 64) throw new Error("Tool input is too deeply nested");
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return Object.is(value, -0) ? "-0" : JSON.stringify(value);
  const array = Array.isArray(value);
  const proto = value && typeof value === "object" ? Object.getPrototypeOf(value) : undefined;
  if (proto !== (array ? Array.prototype : Object.prototype)) {
    throw new Error("Tool input is not plain JSON");
  }
  const keys = Reflect.ownKeys(value).filter((key) => !array || key !== "length");
  if (array && keys.length !== value.length) throw new Error("Tool input array is sparse");
  const members = keys.map((key, index) => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || (array && key !== String(index)) || !property?.enumerable || !("value" in property)) {
      throw new Error("Tool input has non-JSON properties");
    }
    const encoded = encodeExactJson(property.value, depth + 1);
    return array ? encoded : `${JSON.stringify(key)}:${encoded}`;
  });
  return array ? `[${members.join(",")}]` : `{${members.join(",")}}`;
}

function getApprovalScope(toolName, input, risk) {
  if (!risk.ruleKey || !input || typeof input !== "object" || Array.isArray(input)) return null;
  try {
    if (Object.keys(input).length === 0) return null;
    const encoded = encodeExactJson(input);
    const validTask = (task) => typeof task?.role === "string" && task.role.trim() &&
      typeof task?.task === "string" && task.task.trim();
    if ((toolName === "run_subagent" && !validTask(input)) ||
        (toolName === "run_subagents" && (!Array.isArray(input.tasks) || !input.tasks.length || !input.tasks.every(validTask)))) {
      return null;
    }
    // An ordinary built-in write is confined to one path; only it can be
    // approved by directory instead of arguments, and the UI names that scope.
    if (toolName === "write") {
      if (typeof input.path !== "string" || typeof input.content !== "string" || Object.keys(input).length !== 2) return null;
      if (risk.directory) {
        return {
          fingerprint: ["write-directory", normalizePathForCompare(risk.directory)],
          directory: risk.directory
        };
      }
    }
    return { fingerprint: ["exact-input", risk.ruleKey, encoded] };
  } catch {
    return null;
  }
}

function readStudioDefaultMode(agentDir) {
  try {
    const settings = JSON.parse(readFileSync(join(agentDir, "pi-studio", "permissions.json"), "utf8"));
    return normalizePermissionMode(typeof settings?.defaultMode === "string" ? settings.defaultMode.trim() : null) ?? "ask-risky";
  } catch {
    return "ask-risky";
  }
}

// Pi restores the tools declared in the last model request. During /plan
// that is a temporary read-only list. Carry only previously active native
// tools across a reload, never extension names, grants or credentials.
const PLAN_NATIVE_TOOLS = ["bash","powershell","edit","write"];
function toolSelectionKey(agentDir, ctx) {
  const session = ctx?.sessionManager?.getSessionId?.();
  if (!agentDir || !session || !ctx?.cwd) return;
  const trust = process.env.PI_STUDIO_PLAN_TRUST;
  if (!trust) return;
  const settings = [trust];
  const files = [join(agentDir,"settings.json")];
  if (["approve","saved_approved","global_always"].includes(trust)) files.push(join(ctx.cwd,".pi","settings.json"));
  for (const file of files) {
    try {
      settings.push(JSON.parse(readFileSync(file,"utf8")).defaultTools ?? null);
    } catch (error) {
      if (error?.code !== "ENOENT") return;
      settings.push(null);
    }
  }
  return createHash("sha256").update(JSON.stringify([session,agentDir,ctx.cwd,settings])).digest("hex");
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
  let ruleScopeRevision = 0;
  let standardBaselineTools = null;
  let lastReadOnlyTools = null;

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

  const readActiveTools = () => {
    const active = pi.getActiveTools?.();
    return Array.isArray(active) ? [...active] : null;
  };

  const applyToolPolicy = (ctx) => {
    // Capture Pi's actual loadout before the first filter, even when the session starts read-only.
    standardBaselineTools ??= readActiveTools();
    const effectiveReadOnly = isEffectiveReadOnly();
    const allToolNames = getAllToolNames();
    if (typeof pi.setActiveTools === "function" && allToolNames.length > 0) {
      const nextTools = computeEffectiveActiveTools(allToolNames, {
        effectiveReadOnly,
        baseActiveTools: standardBaselineTools
      });
      // Reapplying an identical ordered list rebuilds the prompt on every turn.
      const current = readActiveTools();
      if (!current || current.length !== nextTools.length || current.some((name,i) => name !== nextTools[i])) {
        pi.setActiveTools(nextTools);
      }
      lastReadOnlyTools = effectiveReadOnly ? readActiveTools() : null;
    }
    publishStatus(ctx);
  };

  const appendRuleEntry = (ctx, data) => {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    if (sessionId) pi.appendEntry(PERMISSION_RULE_CUSTOM_TYPE, { sessionId, version: PERMISSION_RULE_VERSION, ...data });
  };

  const reconstructFromBranch = (ctx, { clearLocks = false, restoreDraft = false } = {}) => {
    ruleScopeRevision++;
    if (clearLocks) {
      const current = readActiveTools();
      // On an in-process session change Pi may still have our read-only loadout.
      // Do not use that filtered list as the next session's unrestricted baseline.
      if (!lastReadOnlyTools || current?.length !== lastReadOnlyTools.length ||
          !current.every((name, index) => name === lastReadOnlyTools[index])) {
        standardBaselineTools = current;
      }
      readOnlyLocks.clear();
    }
    sessionRules.clear();
    let restoredMode;
    if (!forcedReadOnly) {
      const manager = ctx?.sessionManager;
      const entries = manager?.getBranch?.() ?? [];
      const sessionId = manager?.getSessionId?.();
      if (sessionId) {
        const branchIds = new Set(entries.map((entry) => entry.id));
        for (const entry of manager.getEntries?.() ?? entries) {
          if (entry?.type !== "custom" || entry.customType !== PERMISSION_RULE_CUSTOM_TYPE) continue;
          const data = entry.data;
          if (data?.sessionId !== sessionId) continue;
          // Honor legacy clears too. Revocation applies across the session so a
          // later tree jump cannot restore a rule cleared on another branch.
          if (data.action === "clear") sessionRules.clear();
          else if (data.version === PERMISSION_RULE_VERSION && data.action === "allow" &&
              entry.id && branchIds.has(entry.id) && typeof data.digest === "string" && /^[a-f0-9]{64}$/.test(data.digest)) {
            sessionRules.add(data.digest);
          }
        }
      }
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
      pi.appendEntry(PERMISSION_STATE_CUSTOM_TYPE, { baseMode: draftMode, updatedAt: Date.now() });
      restoredMode = draftMode;
    }
    explicitMode = restoredMode !== undefined;
    baseMode = restoredMode ?? inheritedMode;
    applyToolPolicy(ctx);
  };

  const bus = getSharedExtensionBus(pi);
  bus?.on?.(READ_PERMISSION_MODE_EVENT, (reply) => {
    if (typeof reply === "function") reply(isEffectiveReadOnly() ? "read-only" : baseMode);
  });
  bus?.on?.(PERMISSION_LOCK_EVENT, (payload) => {
    const owner = typeof payload?.owner === "string" ? payload.owner.trim() : "";
    if (!owner) return;
    if (payload.active) {
      if (owner === "plan" && !readOnlyLocks.has(owner) && !forcedReadOnly && standardBaselineTools) {
        const key = toolSelectionKey(studioAgentDir,payload.ctx);
        const prior = payload.toolSelection;
        if (key && prior?.key === key && Array.isArray(prior.names)) {
          const available = new Set(getAllToolNames());
          for (const name of PLAN_NATIVE_TOOLS) {
            if (prior.names.includes(name) && available.has(name) && !standardBaselineTools.includes(name)) {
              standardBaselineTools.push(name);
            }
          }
        }
        if (key && !prior) payload.capture?.({key,names:standardBaselineTools.filter(t=>PLAN_NATIVE_TOOLS.includes(t))});
      }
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
            baseMode = inheritedMode = readStudioDefaultMode(studioAgentDir);
            applyToolPolicy(ctx);
          }
          return;
        }

        if (arg === "clear-rules") {
          const count = sessionRules.size;
          appendRuleEntry(ctx, { action: "clear" });
          ruleScopeRevision++;
          sessionRules.clear();
          publishStatus(ctx);
          ctx?.ui?.notify?.(`已清空本会话放行规则（当前分支 ${count} 条）`, "info");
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

        pi.appendEntry(PERMISSION_STATE_CUSTOM_TYPE, {
          baseMode: mapped,
          updatedAt: Date.now()
        });
        baseMode = mapped;
        explicitMode = true;
        applyToolPolicy(ctx);
        if (!silent) {
          const modeLabel = baseMode === "read-only" ? "只读" : baseMode === "ask-risky" ? "敏感确认" : "完全放行";
          ctx?.ui?.notify?.(`会话权限模式已切换为：${modeLabel}`, "info");
        }
      }
    });
  }

  pi.on("session_start", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: true, restoreDraft: true }));
  pi.on("session_switch", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: true }));
  pi.on("session_tree", (_event, ctx) => reconstructFromBranch(ctx));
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
    // Store a versioned fingerprint, not tool arguments or paths (which may contain secrets).
    const approval = getApprovalScope(toolName, event?.input, risk);
    const digest = approval && createHash("sha256")
      .update(JSON.stringify([
        PERMISSION_RULE_VERSION,
        toolName,
        normalizePathForCompare(cwd),
        normalizePathForCompare(safeRealpath(cwd)),
        [...new Set(authorizedRoots.map((root) => normalizePathForCompare(safeRealpath(root))))].sort(),
        approval.fingerprint
      ]))
      .digest("hex");
    if (digest && sessionRules.has(digest)) {
      return undefined;
    }
    const requestedSessionId = ctx?.sessionManager?.getSessionId?.();
    const requestedRuleScopeRevision = ruleScopeRevision;

    if (!ctx?.hasUI || typeof ctx?.ui?.select !== "function") {
      return {
        block: true,
        reason: `高危确认模式（缺少交互确认界面，已默认拒绝）：${risk.reason}`
      };
    }

    let choice;
    try {
      const scopeDescription = approval?.directory
        ? `（本会话授权范围：仅 ${approval.directory} 直接下的普通文件写入，不含子目录或敏感文件）`
        : "";
      choice = await ctx.ui.select(
        `高危操作确认：${risk.reason}${scopeDescription}`,
        digest ? [RISKY_SELECT_ONCE, RISKY_SELECT_SESSION, RISKY_SELECT_DENY] : [RISKY_SELECT_ONCE, RISKY_SELECT_DENY],
        { timeout: 60_000 }
      );
    } catch {
      return {
        block: true,
        reason: `高危操作确认失败或已取消（默认拒绝）：${risk.reason}`
      };
    }

    if (isEffectiveReadOnly() || requestedRuleScopeRevision !== ruleScopeRevision ||
        requestedSessionId !== ctx?.sessionManager?.getSessionId?.()) {
      return { block: true, reason: "确认期间会话或权限已变化，请重试。" };
    }
    if (choice === RISKY_SELECT_ONCE) {
      return undefined;
    }
    if (choice === RISKY_SELECT_SESSION && digest) {
      // A write failure shouldn't turn the user's explicit approval into a
      // denial; keep the rule in memory and tell them it won't survive reload.
      try {
        appendRuleEntry(ctx, { action: "allow", digest });
      } catch {
        ctx?.ui?.notify?.("无法保存授权规则；本次进程结束后需要重新确认。", "warning");
      }
      sessionRules.add(digest);
      publishStatus(ctx);
      return undefined;
    }

    return {
      block: true,
      reason: `用户拒绝或确认超时（60s），已阻止高危操作：${risk.reason}`
    };
  });
}
