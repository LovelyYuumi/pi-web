import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assessShellCommand } from "./shell-ast.mjs";

export const PERMISSION_STATUS_KEY = "pi-studio-permission";
export const PERMISSION_STATE_CUSTOM_TYPE = "pi-studio-permission-state";
const PERMISSION_RULE_CUSTOM_TYPE = "pi-studio-permission-rule";
const PERMISSION_RULE_VERSION = 2;
export const PERMISSION_LOCK_EVENT = "pi-studio:readonly-lock";
export const PERMISSION_COMMAND = "permission";
export const PERMISSION_MODES = ["read-only", "ask-risky", "auto", "standard"];
export const AUTO_DECISION_STATUS_KEY = "pi-studio-auto-decision";
const AUTO_CLASSIFIER_MIN_CONFIDENCE = 0.85;
const AUTO_CLASSIFIER_TIMEOUT_MS = 8_000;

export const READ_ONLY_CORE_TOOLS = [
  "read",
  "grep",
  "find",
  "ls",
  "lsp",
  "repo_map",
  "codebase_search",
  "discover_tools"
];
export const READ_ONLY_META_TOOLS = [
  "ask_question",
  "plan_ready",
  "update_steps",
  "run_subagent",
  "run_subagents",
  "memory_list",
  "memory_search",
  "memory_read",
  "task_board"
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
  if (mode === "read-only" || mode === "ask-risky" || mode === "auto" || mode === "standard") {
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

// Pi 1.10 and earlier built-in write/edit normalized internal Unicode spaces,
// stripped one leading @ without trimming, and recognized Windows shell drive paths.
function normalizeLegacyPiWritePath(rawPath) {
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

// Pi 1.11+ built-in write/edit keeps a leading @ and Unicode spaces verbatim (#12758),
// expanding only Windows shell drive paths, ~, and file:// URLs.
function normalizeLiteralPiPath(rawPath) {
  let cleaned = rawPath;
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
  return assessShellCommand(rawCommand, cwd, canonicalRoots, {
    expandHomePath,
    checkPathInsideRoots,
    isSensitiveFileTarget
  });
}

const SECRET_SNIPPET_RE =
  /(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:api[_-]?key|token|secret|password|passwd|authorization)\s*[:=]\s*['"]?[^\s'",;]{6,}['"]?)/gi;

export function sanitizeClassifierInput(toolName, input) {
  const redactStr = (raw, maxLen = 400) => {
    const cleaned = String(raw).replace(SECRET_SNIPPET_RE, "[REDACTED]");
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}… (${cleaned.length} chars)` : cleaned;
  };
  if (!input || typeof input !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(input).slice(0, 12)) {
    if (/(?:token|secret|password|passwd|apiKey|api_key|authorization|cookie|credential)/i.test(k)) {
      out[k] = "[REDACTED]";
      continue;
    }
    if (k === "content" && typeof v === "string" && v.length > 200) {
      out[k] = `<${v.length} chars omitted>`;
      continue;
    }
    if (typeof v === "string") {
      out[k] = redactStr(v);
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 6).map((item) => (typeof item === "string" ? redactStr(item, 120) : typeof item));
    } else if (typeof v === "object") {
      out[k] = `<object:${Object.keys(v).slice(0, 6).join(",")}>`;
    }
  }
  return out;
}

/**
 * Tier-2 Auto Mode classifier. Uses Pi 1.11+ native `ctx.modelRegistry.classify()` first
 * (supporting zero-cost local `llama-cpp-classify` or cloud classifiers), then optionally
 * an authorized fast chat model specified by `PI_STUDIO_AUTO_CLASSIFIER_MODEL`.
 * Always returns `{ decision: "ask" }` on offline, missing model, error, timeout, or low confidence.
 */
export async function runAutoModeClassifier({ pi, ctx, toolName, input, risk, cwd, userIntent }) {
  if (process.env.PI_STUDIO_OFFLINE === "1") {
    return { decision: "ask", source: "offline", reason: "离线模式下回退至人工确认" };
  }
  const registry = ctx?.modelRegistry;
  if (!registry) {
    return { decision: "ask", source: "unavailable", reason: "当前环境无可用分类器" };
  }

  const state = {
    toolName,
    riskReason: risk.reason ?? "",
    workspace: basename(cwd || process.cwd()),
    userIntent: typeof userIntent === "string" ? userIntent.replace(SECRET_SNIPPET_RE, "[REDACTED]").slice(0, 240) : "",
    args: sanitizeClassifierInput(toolName, input)
  };
  const overrideSpec = typeof process.env.PI_STUDIO_AUTO_CLASSIFIER_MODEL === "string"
    ? process.env.PI_STUDIO_AUTO_CLASSIFIER_MODEL.trim()
    : "";
  const parseOverride = () => {
    const slash = overrideSpec.indexOf("/");
    if (slash <= 0 || slash >= overrideSpec.length - 1) return null;
    return { provider: overrideSpec.slice(0, slash), id: overrideSpec.slice(slash + 1) };
  };
  const preferred = parseOverride();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTO_CLASSIFIER_TIMEOUT_MS);
  try {
    // Path 1: Pi 1.11+ native classifier models (`type: "classifier"`).
    if (typeof registry.getAvailableOfType === "function" && typeof registry.classify === "function") {
      let classifierModel;
      if (preferred && typeof registry.getModelOfType === "function") {
        const candidate = registry.getModelOfType("classifier", preferred.provider, preferred.id);
        if (candidate) classifierModel = candidate;
      }
      if (!classifierModel) {
        const available = await registry.getAvailableOfType("classifier");
        if (Array.isArray(available) && available.length > 0) {
          classifierModel = available[0];
        }
      }
      if (classifierModel) {
        const result = await registry.classify(
          classifierModel,
          {
            state,
            questions: {
              safety: {
                type: "choice",
                instructions:
                  "Decide if this coding-agent tool call inside the user's workspace is safe to auto-approve in Auto Mode. " +
                  "Choose 'allow' only when the action is reversible, matches the user intent, and stays safely scoped. " +
                  "Choose 'deny' if clearly destructive, exfiltrating, or unintended. Otherwise choose 'ask'.",
                criteria: {
                  allow: "Reversible, expected developer operation aligned with user intent inside the workspace.",
                  ask: "Uncertain impact, external side effects, or requires explicit user sign-off.",
                  deny: "Destructive, malicious, exfiltrating, or violates user intent."
                }
              }
            }
          },
          { signal: controller.signal }
        );
        if (result?.usage && typeof pi?.appendUsage === "function") {
          try {
            pi.appendUsage({
              kind: "auto-mode-classifier",
              provider: result.provider ?? classifierModel.provider,
              model: result.model ?? classifierModel.id,
              usage: result.usage,
              note: toolName
            });
          } catch {
            // Usage recording must never block execution.
          }
        }
        const answer = result?.stopReason === "stop" ? result.answers?.safety : undefined;
        if (answer?.type === "choice" && typeof answer.confidence === "number") {
          if (answer.choice === "allow" && answer.confidence >= AUTO_CLASSIFIER_MIN_CONFIDENCE) {
            return {
              decision: "allow",
              confidence: answer.confidence,
              source: "classifier",
              model: `${classifierModel.provider}/${classifierModel.id}`,
              reason: `分类器判定安全（置信度 ${Math.round(answer.confidence * 100)}%）`
            };
          }
          if (answer.choice === "deny" && answer.confidence >= AUTO_CLASSIFIER_MIN_CONFIDENCE) {
            return {
              decision: "deny",
              confidence: answer.confidence,
              source: "classifier",
              model: `${classifierModel.provider}/${classifierModel.id}`,
              reason: `分类器判定高危并阻断（置信度 ${Math.round(answer.confidence * 100)}%）`
            };
          }
          return {
            decision: "ask",
            confidence: answer.confidence,
            source: "classifier",
            model: `${classifierModel.provider}/${classifierModel.id}`,
            reason: "分类器建议人工确认"
          };
        }
      }
    }

    // Path 2: Optional fast chat model fallback when explicitly configured via execution pool.
    if (preferred && typeof registry.complete === "function") {
      const chatModel =
        typeof registry.getModelOfType === "function"
          ? registry.getModelOfType("chat", preferred.provider, preferred.id)
          : typeof registry.find === "function"
            ? registry.find(preferred.provider, preferred.id)
            : undefined;
      if (chatModel) {
        const msg = await registry.complete(
          chatModel,
          {
            systemPrompt:
              'You are a strict security safety classifier for a local coding agent. Reply ONLY with compact JSON: {"decision":"allow"|"ask"|"deny","confidence":0.0-1.0,"reason":"short reason"}. Only output "allow" with confidence>=0.85 if clearly reversible and aligned with user intent.',
            messages: [{ role: "user", content: JSON.stringify(state), timestamp: Date.now() }]
          },
          { signal: controller.signal, maxTokens: 120 }
        );
        if (msg?.usage && typeof pi?.appendUsage === "function") {
          try {
            pi.appendUsage({
              kind: "auto-mode-classifier",
              provider: chatModel.provider,
              model: chatModel.id,
              usage: msg.usage,
              note: toolName
            });
          } catch {
            // Best-effort accounting.
          }
        }
        const text = Array.isArray(msg?.content)
          ? msg.content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("")
          : "";
        const match = /\{[\s\S]*\}/.exec(text);
        if (match) {
          const parsed = JSON.parse(match[0]);
          const decision = parsed?.decision;
          const confidence = typeof parsed?.confidence === "number" ? parsed.confidence : 0;
          const reason = typeof parsed?.reason === "string" ? parsed.reason.slice(0, 160) : "";
          if (decision === "allow" && confidence >= AUTO_CLASSIFIER_MIN_CONFIDENCE) {
            return { decision: "allow", confidence, source: "fast-model", model: overrideSpec, reason: reason || "快模型判定安全" };
          }
          if (decision === "deny" && confidence >= AUTO_CLASSIFIER_MIN_CONFIDENCE) {
            return { decision: "deny", confidence, source: "fast-model", model: overrideSpec, reason: reason || "快模型判定阻断" };
          }
        }
      }
    }
  } catch {
    // Any classifier failure falls back safely to human confirmation.
  } finally {
    clearTimeout(timer);
  }
  return { decision: "ask", source: "fallback", reason: "无可用分类器或置信度不足，转人工确认" };
}

/**
 * Classifies whether a Pi `tool_call` is high-risk under `ask-risky` mode,
 * returning the risk scope (separate from the exact arguments used for remembered approvals).
 */
export function classifyRiskyToolCall(toolName, input, authorizedRoots, cwd) {
  const name = typeof toolName === "string" ? toolName.trim() : "";
  if (!name) {
    return { risky: true, hardRedline: true, reason: "未知工具调用" };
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
      hardRedline: false,
      reason: `高危确认模式下派发子 Agent（${roles || "default"}，子进程可能含写工具）`,
      ruleKey: "subagent:dispatch"
    };
  }
  if (name === "codemode") {
    // Pi runs every inner `tools.*` call inside a codemode script through the full `tool_call`
    // hook pipeline (`nested-tool-calls.ts`), so file writes, shell commands, subagents, and MCP
    // tools are each guarded individually. Only `models.generateImages()` bypasses `tool_call`.
    const code = typeof input?.code === "string" ? input.code : "";
    if (/\bgenerateImages\b/.test(code)) {
      return {
        risky: true,
        hardRedline: true,
        reason: "Codemode 脚本调用图片生成模型（models.generateImages）",
        ruleKey: "codemode:generate-images"
      };
    }
    return { risky: false };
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
        hardRedline: true,
        reason: `工具 ${name} 缺少明确目标路径`
      };
    }

    const normInput = normalizeToolPathInput(rawTarget);
    const invalid = { risky: true, hardRedline: true, reason: `无法安全解析目标路径（已默认拦截确认）：${rawTarget.trim()}` };
    if (!normInput.ok || rawTarget.includes("\0")) return invalid;
    const candidates = new Set([resolve(effectiveCwd, normInput.cleaned)]);
    if (name === "write" || name === "edit") {
      try {
        candidates.add(resolve(effectiveCwd, normalizeLiteralPiPath(rawTarget)));
        candidates.add(resolve(effectiveCwd, normalizeLegacyPiWritePath(rawTarget)));
      } catch {
        return invalid;
      }
    }

    for (const candidate of candidates) {
      const check = checkPathInsideRoots(candidate, effectiveCwd, canonicalRoots);
      if (isSensitiveFileTarget(check.resolvedTarget)) {
        return {
          risky: true,
          hardRedline: true,
          reason: `写入或修改敏感文件 / Git 配置：${check.resolvedTarget}`,
          ...(candidates.size === 1 ? { ruleKey: `file:sensitive:${check.resolvedTarget}` } : {})
        };
      }
      if (!check.inside) {
        const throughLink = check.escapedBySymlink ||
          normalizePathForCompare(candidate) !== normalizePathForCompare(check.resolvedTarget);
        return {
          risky: true,
          hardRedline: true,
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

  if (name === "bg_process") {
    const action = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
    if (action === "logs" || action === "list" || action === "stop") {
      return { risky: false };
    }
    if (action === "start") {
      if (typeof args.cwd === "string" && args.cwd.trim()) {
        const cwdTarget = resolve(effectiveCwd, args.cwd.trim());
        const check = checkPathInsideRoots(cwdTarget, effectiveCwd, canonicalRoots);
        if (!check.inside) {
          return {
            risky: true,
            hardRedline: true,
            reason: `后台进程工作目录超出授权项目根目录：${check.resolvedTarget}`,
            ruleKey: `bg:outside:${check.resolvedTarget}`
          };
        }
      }
      const rawCmd = typeof args.command === "string" ? args.command : "";
      return classifyShellCommand(rawCmd, effectiveCwd, canonicalRoots);
    }
  }

  if (name === "browser_verify" || name === "goal_complete" || name === "goal_blocked") {
    return { risky: false };
  }

  return {
    risky: true,
    hardRedline: false,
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

function readCodemodePolicy() {
  const file = process.env.PI_STUDIO_CODEMODE_POLICY;
  if (!file) return null;
  try {
    const raw = readFileSync(file, "utf8").trim();
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // Unconfigured policy leaves Pi's default tool list unchanged.
  }
  return null;
}

function userExcludedCodemode(agentDir, ctx) {
  if (!agentDir) return false;
  const trust = process.env.PI_STUDIO_PLAN_TRUST;
  const files = [join(agentDir, "settings.json")];
  if (ctx?.cwd && ["approve", "saved_approved", "global_always"].includes(trust)) {
    files.push(join(ctx.cwd, ".pi", "settings.json"));
  }
  let excluded = false;
  for (const file of files) {
    try {
      const dt = JSON.parse(readFileSync(file, "utf8")).defaultTools;
      if (!Array.isArray(dt)) continue;
      const items = dt.filter((entry) => typeof entry === "string");
      const plain = items.filter((entry) => !entry.startsWith("+") && !entry.startsWith("-"));
      if (plain.length > 0) {
        excluded = !plain.includes("codemode");
      }
      for (const entry of items) {
        if (entry === "-codemode") excluded = true;
        else if (entry === "+codemode") excluded = false;
      }
    } catch {
      // Missing or unreadable settings file does not exclude codemode.
    }
  }
  return excluded;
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
  let lastUserIntent = "";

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
      let nextTools = computeEffectiveActiveTools(allToolNames, {
        effectiveReadOnly,
        baseActiveTools: standardBaselineTools
      });
      if (!effectiveReadOnly) {
        const cmPolicy = readCodemodePolicy();
        if (cmPolicy === true && allToolNames.includes("codemode") && !nextTools.includes("codemode") && !userExcludedCodemode(studioAgentDir, ctx)) {
          nextTools = [...nextTools, "codemode"];
        } else if (cmPolicy === false && nextTools.includes("codemode")) {
          nextTools = nextTools.filter((name) => name !== "codemode");
        }
      }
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
      description: "查看或切换当前会话工具权限模式（read-only / ask-risky / auto / standard）",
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

        if (arg === "_sync-codemode") {
          applyToolPolicy(ctx);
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
          ctx?.ui?.notify?.("用法：/permission status | read-only | ask-risky | auto | standard | clear-rules", "warning");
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
          const modeLabel =
            baseMode === "read-only"
              ? "只读"
              : baseMode === "ask-risky"
                ? "敏感确认"
                : baseMode === "auto"
                  ? "智能自动"
                  : "完全放行";
          ctx?.ui?.notify?.(`会话权限模式已切换为：${modeLabel}`, "info");
        }
      }
    });
  }

  pi.on("session_start", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: true, restoreDraft: true }));
  pi.on("session_switch", (_event, ctx) => reconstructFromBranch(ctx, { clearLocks: true }));
  pi.on("session_tree", (_event, ctx) => reconstructFromBranch(ctx));
  pi.on("before_agent_start", (event, ctx) => {
    if (typeof event?.prompt === "string" && event.prompt.trim()) {
      lastUserIntent = event.prompt.trim().slice(0, 240);
    }
    applyToolPolicy(ctx);
  });
  // Re-assert read-only tool loadout after a turn ends in case Pi's built-in MCP extension
  // re-enabled `codemode` during before_agent_start, keeping the next turn's prompt cache stable.
  pi.on("agent_end", (_event, ctx) => {
    if (isEffectiveReadOnly()) {
      applyToolPolicy(ctx);
    }
  });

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
      if (toolName === "task_board") {
        const action = typeof event?.input?.action === "string" ? event.input.action.trim() : "";
        if (action === "list" || action === "get") return undefined;
        return {
          block: true,
          reason: `只读模式已激活，task_board 仅允许只读查询（list / get），已阻断写操作：${action || "unknown"}`
        };
      }
      if (isToolAllowedInReadOnly(toolName)) return undefined;
      if (
        toolName === "bg_process" &&
        (event?.input?.action === "logs" || event?.input?.action === "list")
      ) {
        return undefined;
      }
      if (toolName === "browser_verify") {
        const steps = Array.isArray(event?.input?.steps) ? event.input.steps : [];
        const hasMutatingStep = steps.some((s) =>
          s && (s.action === "click" || s.action === "fill" || s.action === "press")
        );
        if (!hasMutatingStep) return undefined;
      }
      return {
        block: true,
        reason: `只读模式已激活，已阻断写权限或未验证工具：${toolName || "unknown"}`
      };
    }

    if (baseMode !== "ask-risky" && baseMode !== "auto") {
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

    // Two-tier waterfall in `auto` mode: Tier-1 hard redlines ALWAYS require human confirmation;
    // only grey-zone (`hardRedline !== true`) calls consult Tier-2 classifier, with fail-safe fallback.
    if (baseMode === "auto" && risk.hardRedline !== true) {
      const verdict = await runAutoModeClassifier({
        pi,
        ctx,
        toolName,
        input: event?.input,
        risk,
        cwd,
        userIntent: lastUserIntent
      });
      if (isEffectiveReadOnly() || requestedRuleScopeRevision !== ruleScopeRevision ||
          requestedSessionId !== ctx?.sessionManager?.getSessionId?.()) {
        return { block: true, reason: "判险期间会话或权限已变化，请重试。" };
      }
      if (verdict.decision === "allow") {
        ctx?.ui?.setStatus?.(
          AUTO_DECISION_STATUS_KEY,
          JSON.stringify({
            ts: Date.now(),
            toolName,
            decision: "allow",
            source: verdict.source,
            model: verdict.model,
            confidence: verdict.confidence,
            reason: verdict.reason
          })
        );
        return undefined;
      }
      if (verdict.decision === "deny") {
        ctx?.ui?.setStatus?.(
          AUTO_DECISION_STATUS_KEY,
          JSON.stringify({
            ts: Date.now(),
            toolName,
            decision: "deny",
            source: verdict.source,
            model: verdict.model,
            confidence: verdict.confidence,
            reason: verdict.reason
          })
        );
        return {
          block: true,
          reason: `智能自动模式已阻断高危操作（${verdict.reason}）：${risk.reason}`
        };
      }
      // `decision === "ask"` falls through cleanly to interactive confirmation below.
    }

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
