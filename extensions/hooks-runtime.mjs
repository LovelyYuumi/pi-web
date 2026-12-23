/**
 * Deterministic Lifecycle Hooks discovery, matching, trust gating, and execution runtime.
 * Shared by `extensions/hooks-bridge.mjs` (inside Pi RPC) and `src/server/hooks-engine.ts` (Daemon).
 *
 * Config precedence:
 * 1. Global: `<agentDir>/pi-studio/hooks.json` (always trusted)
 * 2. Project native: `<cwd>/.pi/hooks.json` (gated by Project Trust)
 * 3. Claude Code read-only compat: `<cwd>/.claude/settings.json` & `.claude/settings.local.json`
 *    (gated by Project Trust; read-only discovery, never written by Pi Studio)
 */

import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";

export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PreGoalComplete",
  "TaskCompleted",
  "WorktreeCreate",
  "Stop"
];

export const HOOK_EVENT_SET = new Set(HOOK_EVENTS);
export const HOOK_STATUS_KEY = "pi-studio-hook-event";
export const PRE_GOAL_COMPLETE_BUS_EVENT = "pi-studio:pre-goal-complete";
export const TASK_COMPLETED_BUS_EVENT = "pi-studio:task-completed";

export const DEFAULT_HOOK_TIMEOUT_MS = 15_000;
export const MIN_HOOK_TIMEOUT_MS = 1_000;
export const MAX_HOOK_TIMEOUT_MS = 120_000;
const MAX_STDOUT_BYTES = 32 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const MAX_HOOKS_PER_SOURCE = 64;

const SECRET_VALUE_RE =
  /(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,})/g;

export const BUILTIN_HOOK_TEMPLATES = [
  {
    templateId: "post-edit-format",
    event: "PostToolUse",
    title: "编辑后自动格式化",
    description: "写入或修改 JS/TS/JSON/CSS 文件后，优先使用项目内的 Biome 或 Prettier 自动格式化。",
    rule: {
      id: "tpl-post-edit-format",
      name: "Auto Format (Biome / Prettier)",
      matcher: "edit|write",
      pathGlob: "**/*.{ts,tsx,js,jsx,mjs,cjs,json,css}",
      type: "command",
      command:
        'if [ -n "$PI_FILE_PATH" ]; then if [ -x ./node_modules/.bin/biome ]; then ./node_modules/.bin/biome check --write "$PI_FILE_PATH" >/dev/null 2>&1 || true; elif [ -x ./node_modules/.bin/prettier ]; then ./node_modules/.bin/prettier --write "$PI_FILE_PATH" >/dev/null 2>&1 || true; fi; fi',
      timeoutMs: 15_000,
      onError: "fail-open",
      enabled: true
    }
  },
  {
    templateId: "pre-goal-verify",
    event: "PreGoalComplete",
    title: "目标交付前强跑类型检查与测试",
    description: "在 /goal 标记完成前确定性运行 npm run typecheck && npm test，失败时阻断完成并回灌错误给模型修复。",
    rule: {
      id: "tpl-pre-goal-verify",
      name: "Typecheck & Test Gate",
      type: "command",
      command: "npm run typecheck && npm test || exit 2",
      timeoutMs: 120_000,
      onError: "fail-closed",
      enabled: true
    }
  },
  {
    templateId: "pre-tool-no-secrets",
    event: "PreToolUse",
    title: "拦截误写调试断点与明文密钥",
    description: "在 write/edit 执行前检查写入内容，阻断意外提交 debugger 或典型明文 Token（sk-/ghp_/AKIA）。",
    rule: {
      id: "tpl-pre-tool-no-secrets",
      name: "Block Secrets & Debugger",
      matcher: "write|edit",
      type: "command",
      command:
        'node -e "let s=\'\';process.stdin.on(\'data\',d=>s+=d);process.stdin.on(\'end\',()=>{const p=JSON.parse(s||\'{}\');const body=JSON.stringify(p.toolInput||{});if(/(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/.test(body)){console.error(\'Blocked: detected potential hardcoded secret in file edit.\');process.exit(2);}if(/\\bdebugger\\s*;/.test(body)){console.error(\'Blocked: remove debugger statement before writing.\');process.exit(2);}})"',
      timeoutMs: 5_000,
      onError: "fail-open",
      enabled: true
    }
  },
  {
    templateId: "worktree-setup-env",
    event: "WorktreeCreate",
    title: "Worktree 创建时同步 .env.local",
    description: "创建隔离 Git Worktree 后自动从主仓库复制 .env.local（如存在且目标缺失），便于直接启动开发服务。",
    rule: {
      id: "tpl-worktree-setup-env",
      name: "Sync .env.local to Worktree",
      type: "command",
      command:
        'if [ -n "$PI_SOURCE_REPO_PATH" ] && [ -n "$PI_WORKTREE_PATH" ] && [ -f "$PI_SOURCE_REPO_PATH/.env.local" ] && [ ! -f "$PI_WORKTREE_PATH/.env.local" ]; then cp "$PI_SOURCE_REPO_PATH/.env.local" "$PI_WORKTREE_PATH/.env.local"; fi',
      timeoutMs: 10_000,
      onError: "fail-open",
      enabled: true
    }
  }
];

function isPathInsideDirSimple(rootDir, targetPath) {
  const r = resolve(rootDir);
  const t = resolve(targetPath);
  const rootNorm = process.platform === "win32" ? r.toLowerCase() : r;
  const targetNorm = process.platform === "win32" ? t.toLowerCase() : t;
  if (rootNorm === targetNorm) return true;
  const rel = relative(rootNorm, targetNorm);
  return Boolean(rel && !rel.startsWith("..") && !isAbsolute(rel));
}

function readConfinedJsonObject(filePath, rootDir) {
  try {
    if (!existsSync(filePath)) return null;
    const st = lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    if (rootDir) {
      const realRoot = realpathSync(rootDir);
      const realFile = realpathSync(filePath);
      if (!isPathInsideDirSimple(realRoot, realFile)) return null;
    }
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clampHookTimeoutMs(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_HOOK_TIMEOUT_MS;
  // Claude Code uses seconds (`timeout: 30`) while Pi Studio uses `timeoutMs: 30000`.
  const ms = num <= 120 ? Math.round(num * 1000) : Math.round(num);
  return Math.max(MIN_HOOK_TIMEOUT_MS, Math.min(MAX_HOOK_TIMEOUT_MS, ms));
}

/**
 * Normalizes a hook configuration file (either native `.pi/hooks.json` or Claude Code
 * `.claude/settings.json` `hooks` map) into a flat list of `ResolvedHookRule`.
 */
export function normalizeHooksDocument(doc, source, filePath) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return [];
  const hooksRoot =
    doc.hooks && typeof doc.hooks === "object" && !Array.isArray(doc.hooks)
      ? doc.hooks
      : doc;
  const rules = [];

  for (const event of HOOK_EVENTS) {
    const rawList = hooksRoot[event];
    if (!Array.isArray(rawList)) continue;
    let idx = 0;

    for (const entry of rawList) {
      if (rules.length >= MAX_HOOKS_PER_SOURCE) break;
      if (!entry || typeof entry !== "object") continue;

      // Claude Code nested shape: { matcher?: string, hooks: [{ type, command, timeout }] }
      if (Array.isArray(entry.hooks)) {
        const groupMatcher = typeof entry.matcher === "string" ? entry.matcher.trim() : undefined;
        const groupPathGlob = typeof entry.pathGlob === "string" ? entry.pathGlob.trim() : undefined;
        for (const sub of entry.hooks) {
          if (rules.length >= MAX_HOOKS_PER_SOURCE) break;
          if (!sub || typeof sub !== "object") continue;
          const normalized = normalizeSingleRule(
            {
              ...sub,
              matcher: typeof sub.matcher === "string" ? sub.matcher : groupMatcher,
              pathGlob: typeof sub.pathGlob === "string" ? sub.pathGlob : groupPathGlob,
              timeoutMs: sub.timeoutMs ?? sub.timeout
            },
            event,
            source,
            filePath,
            ++idx
          );
          if (normalized) rules.push(normalized);
        }
        continue;
      }

      const normalized = normalizeSingleRule(entry, event, source, filePath, ++idx);
      if (normalized) rules.push(normalized);
    }
  }

  return rules;
}

function normalizeSingleRule(raw, event, source, filePath, index) {
  const type = raw.type === "classifier" ? "classifier" : "command";
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  const instructions = typeof raw.instructions === "string" ? raw.instructions.trim() : "";
  if (type === "command" && !command) return null;
  if (type === "classifier" && !instructions) return null;

  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 64)
      : `${source}-${event.toLowerCase()}-${index}`;
  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 80)
      : type === "command"
        ? command.slice(0, 48)
        : instructions.slice(0, 48);
  const matcher = typeof raw.matcher === "string" && raw.matcher.trim() ? raw.matcher.trim().slice(0, 160) : undefined;
  const pathGlob = typeof raw.pathGlob === "string" && raw.pathGlob.trim() ? raw.pathGlob.trim().slice(0, 200) : undefined;
  const onError = raw.onError === "fail-closed" ? "fail-closed" : "fail-open";
  const enabled = raw.enabled !== false;
  const timeoutMs = clampHookTimeoutMs(raw.timeoutMs ?? raw.timeout);

  return {
    id,
    name,
    event,
    source,
    filePath,
    type,
    ...(type === "command" ? { command } : { instructions }),
    ...(matcher ? { matcher } : {}),
    ...(pathGlob ? { pathGlob } : {}),
    timeoutMs,
    onError,
    enabled
  };
}

/**
 * Checks whether `.claude/settings.json` or `.claude/settings.local.json` defines any hooks.
 */
export function hasClaudeProjectHooks(cwd) {
  if (!cwd) return [];
  const found = [];
  for (const rel of [".claude/settings.json", ".claude/settings.local.json"]) {
    const full = join(cwd, rel);
    const doc = readConfinedJsonObject(full, cwd);
    if (doc && normalizeHooksDocument(doc, "claude", full).length > 0) {
      found.push(rel);
    }
  }
  return found;
}

/**
 * Loads global and project hooks, strictly gating project & Claude Code hooks behind `projectTrusted`.
 * Untrusted project hooks are NEVER placed in `activeHooks`; they are returned only in `pendingTrustHooks`.
 */
export function loadEffectiveHooks({ agentDir, cwd, projectTrusted = false }) {
  const globalPath = agentDir ? join(agentDir, "pi-studio", "hooks.json") : "";
  const globalDoc = globalPath ? readConfinedJsonObject(globalPath) : null;
  const globalHooks = globalDoc ? normalizeHooksDocument(globalDoc, "global", globalPath) : [];

  const projectHooks = [];
  const claudeHooks = [];
  if (cwd) {
    const projectPath = join(cwd, ".pi", "hooks.json");
    const projectDoc = readConfinedJsonObject(projectPath, cwd);
    if (projectDoc) {
      projectHooks.push(...normalizeHooksDocument(projectDoc, "project", projectPath));
    }

    const claudePath = join(cwd, ".claude", "settings.json");
    const claudeDoc = readConfinedJsonObject(claudePath, cwd);
    if (claudeDoc) {
      claudeHooks.push(...normalizeHooksDocument(claudeDoc, "claude", claudePath));
    }

    const claudeLocalPath = join(cwd, ".claude", "settings.local.json");
    const claudeLocalDoc = readConfinedJsonObject(claudeLocalPath, cwd);
    if (claudeLocalDoc) {
      claudeHooks.push(...normalizeHooksDocument(claudeLocalDoc, "claude-local", claudeLocalPath));
    }
  }

  const allProjectScoped = [...projectHooks, ...claudeHooks];
  const activeHooks = [
    ...globalHooks.filter((h) => h.enabled),
    ...(projectTrusted ? allProjectScoped.filter((h) => h.enabled) : [])
  ];
  const pendingTrustHooks = projectTrusted ? [] : allProjectScoped;

  return {
    globalPath,
    projectPath: cwd ? join(cwd, ".pi", "hooks.json") : "",
    globalHooks,
    projectHooks,
    claudeHooks,
    activeHooks,
    pendingTrustHooks,
    projectTrusted: Boolean(projectTrusted)
  };
}

function globToRegExp(glob) {
  let out = "^";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i += 2;
        if (glob[i] === "/") {
          out += "(?:.*/)?";
          i++;
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
        i++;
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    if (ch === "{") {
      const close = glob.indexOf("}", i + 1);
      if (close > i + 1) {
        const alts = glob
          .slice(i + 1, close)
          .split(",")
          .map((part) => part.replace(/[.+^$()|[\]\\]/g, "\\$&"));
        out += `(?:${alts.join("|")})`;
        i = close + 1;
        continue;
      }
    }
    if (/[.+^$()|[\]\\]/.test(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
    i++;
  }
  out += "$";
  return new RegExp(out, process.platform === "win32" ? "i" : "");
}

export function matchesPathGlob(pathGlob, rawFilePath, cwd) {
  if (!pathGlob) return true;
  if (!rawFilePath || typeof rawFilePath !== "string") return false;
  let rel = rawFilePath.replace(/\\/g, "/");
  if (cwd && isAbsolute(rawFilePath)) {
    const computed = relative(cwd, rawFilePath).replace(/\\/g, "/");
    if (computed && !computed.startsWith("..")) rel = computed;
  }
  rel = rel.replace(/^\.\//, "");
  try {
    const re = globToRegExp(pathGlob.replace(/\\/g, "/"));
    return re.test(rel) || re.test(basename(rel));
  } catch {
    return false;
  }
}

export function matchesHookRule(rule, payload, cwd) {
  if (!rule || !rule.enabled) return false;
  if (rule.matcher && rule.matcher !== "*") {
    const target = typeof payload?.toolName === "string" ? payload.toolName : "";
    if (!target) {
      // Matcher is specified on a non-tool event -> match against event name or skip
      if (rule.matcher !== payload?.event) return false;
    } else {
      const parts = rule.matcher.split("|").map((s) => s.trim()).filter(Boolean);
      const exactMatch = parts.some((part) => part.toLowerCase() === target.toLowerCase());
      if (!exactMatch) {
        try {
          const re = new RegExp(`^(?:${rule.matcher})$`, "i");
          if (!re.test(target)) return false;
        } catch {
          return false;
        }
      }
    }
  }
  if (rule.pathGlob) {
    if (!matchesPathGlob(rule.pathGlob, payload?.filePath, cwd)) return false;
  }
  return true;
}

function sanitizeHookPayload(payload) {
  const redact = (val, depth = 0) => {
    if (depth > 5 || val === null || val === undefined) return val;
    if (typeof val === "string") {
      const cleaned = val.replace(SECRET_VALUE_RE, "[REDACTED]");
      return cleaned.length > 32_768 ? cleaned.slice(0, 32_768) : cleaned;
    }
    if (typeof val === "number" || typeof val === "boolean") return val;
    if (Array.isArray(val)) return val.slice(0, 32).map((item) => redact(item, depth + 1));
    if (typeof val === "object") {
      const out = {};
      for (const [k, v] of Object.entries(val).slice(0, 32)) {
        if (/(?:apiKey|api_key|authorization|cookie|credential|passwd|password|secret|token)/i.test(k)) {
          out[k] = "[REDACTED]";
        } else {
          out[k] = redact(v, depth + 1);
        }
      }
      return out;
    }
    return undefined;
  };
  return redact(payload, 0);
}

function killChildTree(child) {
  if (!child || !child.pid) return Promise.resolve();
  const waitClosed =
    child.exitCode === null && child.signalCode === null
      ? new Promise((resolveWait) => {
          const fallback = setTimeout(resolveWait, 2000);
          fallback.unref?.();
          child.once("close", () => {
            clearTimeout(fallback);
            resolveWait();
          });
        })
      : Promise.resolve();
  try {
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/F", "/T", "/PID", String(child.pid)], {
        stdio: "ignore",
        windowsHide: true
      });
      const waitKiller = new Promise((resolveKill) => {
        const fallback = setTimeout(resolveKill, 2000);
        fallback.unref?.();
        killer.once("error", () => {
          clearTimeout(fallback);
          resolveKill();
        });
        killer.once("close", () => {
          clearTimeout(fallback);
          resolveKill();
        });
      });
      return Promise.all([waitClosed, waitKiller]).then(() => {});
    }
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Ignore already exited
    }
  }
  return waitClosed;
}

function runCommandHook(rule, payload, cwd) {
  const startedAt = Date.now();
  return new Promise((resolveRun) => {
    const shell = process.platform === "win32" ? process.env.COMSPEC || "cmd.exe" : "/bin/sh";
    const env = {
      ...process.env,
      PI_HOOK_EVENT: String(payload?.event || rule.event),
      PI_PROJECT_DIR: cwd || process.cwd(),
      ...(payload?.toolName ? { PI_TOOL_NAME: String(payload.toolName) } : {}),
      ...(payload?.filePath ? { PI_FILE_PATH: String(payload.filePath) } : {}),
      ...(payload?.worktreePath ? { PI_WORKTREE_PATH: String(payload.worktreePath) } : {}),
      ...(payload?.sourceRepoPath ? { PI_SOURCE_REPO_PATH: String(payload.sourceRepoPath) } : {}),
      ...(payload?.branchName ? { PI_BRANCH_NAME: String(payload.branchName) } : {})
    };

    let child;
    try {
      // Use `shell` option instead of manual `cmd.exe /c` args so Node sets
      // `windowsVerbatimArguments: true` and preserves inner quotes on Windows.
      child = spawn(rule.command, {
        cwd: cwd || process.cwd(),
        env,
        shell,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true
      });
    } catch (err) {
      resolveRun({
        exitCode: null,
        timedOut: false,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({
        exitCode,
        timedOut,
        stdout,
        stderr,
        durationMs: Math.max(0, Date.now() - startedAt)
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      void killChildTree(child).finally(() => finish(null));
    }, rule.timeoutMs || DEFAULT_HOOK_TIMEOUT_MS);

    child.stdout?.on("data", (chunk) => {
      if (stdoutBytes >= MAX_STDOUT_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const slice = buf.subarray(0, MAX_STDOUT_BYTES - stdoutBytes);
      stdoutBytes += slice.byteLength;
      stdout += slice.toString("utf8");
    });

    child.stderr?.on("data", (chunk) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const slice = buf.subarray(0, MAX_STDERR_BYTES - stderrBytes);
      stderrBytes += slice.byteLength;
      stderr += slice.toString("utf8");
    });

    child.on("error", (err) => {
      if (!stderr) stderr = err instanceof Error ? err.message : String(err);
      finish(null);
    });

    child.on("close", (code) => {
      if (!timedOut) finish(typeof code === "number" ? code : null);
    });

    try {
      child.stdin?.end(JSON.stringify(sanitizeHookPayload(payload ?? {})));
    } catch {
      // Ignore EPIPE when hook does not read stdin
    }
  });
}

async function runClassifierHook(rule, payload, ctx, pi) {
  const startedAt = Date.now();
  if (process.env.PI_STUDIO_OFFLINE === "1" || !ctx?.modelRegistry?.classify || !ctx?.modelRegistry?.getAvailableOfType) {
    return {
      outcome: rule.onError === "fail-closed" ? "block" : "warn",
      message: "分类器不可用或处于离线模式",
      durationMs: Math.max(0, Date.now() - startedAt)
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(rule.timeoutMs || 8_000, 15_000));
  try {
    const models = await ctx.modelRegistry.getAvailableOfType("classifier");
    if (!Array.isArray(models) || models.length === 0) {
      return {
        outcome: rule.onError === "fail-closed" ? "block" : "warn",
        message: "未配置可用的 Pi classifier 模型",
        durationMs: Math.max(0, Date.now() - startedAt)
      };
    }
    const model = models[0];
    const res = await ctx.modelRegistry.classify(
      model,
      {
        state: sanitizeHookPayload(payload ?? {}),
        questions: {
          gate: {
            type: "choice",
            instructions: rule.instructions,
            criteria: {
              allow: "Satisfies the policy and is safe to proceed.",
              block: "Violates the policy and must be blocked."
            }
          }
        }
      },
      { signal: controller.signal }
    );
    if (res?.usage && typeof pi?.appendUsage === "function") {
      try {
        pi.appendUsage({
          kind: "lifecycle-hook-classifier",
          provider: res.provider ?? model.provider,
          model: res.model ?? model.id,
          usage: res.usage,
          note: rule.name
        });
      } catch {
        // Best-effort usage accounting
      }
    }
    const answer = res?.stopReason === "stop" ? res.answers?.gate : undefined;
    if (answer?.type === "choice" && answer.choice === "block" && answer.confidence >= 0.85) {
      return {
        outcome: "block",
        message: `${rule.name}: 分类器拦截（置信度 ${Math.round(answer.confidence * 100)}%）`,
        durationMs: Math.max(0, Date.now() - startedAt)
      };
    }
    return {
      outcome: "allow",
      durationMs: Math.max(0, Date.now() - startedAt)
    };
  } catch (err) {
    return {
      outcome: rule.onError === "fail-closed" ? "block" : "warn",
      message: err instanceof Error ? err.message : "分类器 Hook 执行异常",
      durationMs: Math.max(0, Date.now() - startedAt)
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Executes all matching hooks for an event sequentially, enforcing exit code semantics:
 * - exit 0: allow (optional JSON stdout `{ additionalContext?, decision?: "allow"|"block", reason? }`)
 * - exit 2: hard block (stderr returned as structured feedback)
 * - other non-zero / timeout: honors `rule.onError` (`fail-open` default vs `fail-closed`)
 */
export async function executeHooksForEvent({ event, rules, payload, cwd, ctx, pi, onRecord }) {
  const matching = (rules ?? []).filter((r) => r.event === event && matchesHookRule(r, payload, cwd));
  const records = [];
  const additionalContext = [];
  let blocked = false;
  let blockReason;

  for (const rule of matching) {
    let record;
    if (rule.type === "classifier") {
      const cls = await runClassifierHook(rule, payload, ctx, pi);
      record = {
        id: rule.id,
        event,
        hookName: rule.name,
        source: rule.source,
        outcome: cls.outcome,
        durationMs: cls.durationMs,
        ...(payload?.toolName ? { toolName: String(payload.toolName) } : {}),
        ...(cls.message ? { message: cls.message.slice(0, 500) } : {}),
        ts: Date.now()
      };
      records.push(record);
      onRecord?.(record);
      if (cls.outcome === "block") {
        blocked = true;
        blockReason = cls.message || `Hook ${rule.name} 阻断了当前操作。`;
        break;
      }
      continue;
    }

    const res = await runCommandHook(rule, payload, cwd);
    const trimmedOut = res.stdout.trim();
    const trimmedErr = res.stderr.trim();

    if (res.exitCode === 0) {
      let jsonOut = null;
      if (trimmedOut.startsWith("{") && trimmedOut.endsWith("}")) {
        try {
          const parsed = JSON.parse(trimmedOut);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            jsonOut = parsed;
          }
        } catch {
          // Plain text stdout
        }
      }
      if (jsonOut?.decision === "block") {
        const msg = (typeof jsonOut.reason === "string" && jsonOut.reason.trim()) || trimmedErr || `Hook ${rule.name} 阻断了当前操作。`;
        record = {
          id: rule.id,
          event,
          hookName: rule.name,
          source: rule.source,
          outcome: "block",
          exitCode: 0,
          durationMs: res.durationMs,
          ...(payload?.toolName ? { toolName: String(payload.toolName) } : {}),
          message: msg.slice(0, 500),
          ts: Date.now()
        };
        records.push(record);
        onRecord?.(record);
        blocked = true;
        blockReason = msg;
        break;
      }
      const extraCtx =
        typeof jsonOut?.additionalContext === "string" && jsonOut.additionalContext.trim()
          ? jsonOut.additionalContext.trim().slice(0, 4000)
          : undefined;
      if (extraCtx) additionalContext.push(`[Hook · ${rule.name}] ${extraCtx}`);
      record = {
        id: rule.id,
        event,
        hookName: rule.name,
        source: rule.source,
        outcome: "allow",
        exitCode: 0,
        durationMs: res.durationMs,
        ...(payload?.toolName ? { toolName: String(payload.toolName) } : {}),
        ...(extraCtx ? { additionalContext: extraCtx.slice(0, 300) } : {}),
        ts: Date.now()
      };
      records.push(record);
      onRecord?.(record);
      continue;
    }

    if (res.exitCode === 2) {
      const feedback = trimmedErr || trimmedOut || `Hook ${rule.name} 返回退出码 2 并阻断了操作。`;
      record = {
        id: rule.id,
        event,
        hookName: rule.name,
        source: rule.source,
        outcome: "block",
        exitCode: 2,
        durationMs: res.durationMs,
        ...(payload?.toolName ? { toolName: String(payload.toolName) } : {}),
        message: feedback.slice(0, 500),
        ts: Date.now()
      };
      records.push(record);
      onRecord?.(record);
      blocked = true;
      blockReason = `[Hook · ${rule.name}] ${feedback}`;
      break;
    }

    // Other non-zero exit code or timeout
    const errMsg = res.timedOut
      ? `Hook ${rule.name} 执行超时（>${rule.timeoutMs}ms）`
      : trimmedErr || trimmedOut || `Hook ${rule.name} 异常退出（exit ${res.exitCode ?? "signal"}）`;
    const isFailClosed = rule.onError === "fail-closed";
    record = {
      id: rule.id,
      event,
      hookName: rule.name,
      source: rule.source,
      outcome: isFailClosed ? "block" : "warn",
      ...(res.exitCode !== null ? { exitCode: res.exitCode } : {}),
      durationMs: res.durationMs,
      ...(payload?.toolName ? { toolName: String(payload.toolName) } : {}),
      message: errMsg.slice(0, 500),
      ts: Date.now()
    };
    records.push(record);
    onRecord?.(record);
    if (isFailClosed) {
      blocked = true;
      blockReason = `[Hook · ${rule.name}] ${errMsg}`;
      break;
    }
  }

  return { blocked, blockReason, additionalContext, records };
}
