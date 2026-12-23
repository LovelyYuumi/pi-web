import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { hasClaudeProjectHooks } from "../../extensions/hooks-runtime.mjs";
import { isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { pathLookupCommand, resolveCommandOnPath, resolvePiInvocation } from "../platform/pi-spawn.js";
import type { ProjectTrustNotice } from "../shared/types.js";

export interface PiBinaryInfo {
  path: string;
  version: string;
  major: number;
  minor: number;
  patch: number;
  compatible: boolean;
  warning?: string;
}

export class PiBinaryNotFoundError extends Error {}

const MIN_PI_VERSION = { major: 1, minor: 0, patch: 0 };
/** Reference Pi release Pi Studio is developed and tested against. Keep in sync with the managed installer. */
export const REFERENCE_PI_VERSION = "1.11.0";
const REFERENCE_PI_MINOR = 11;

export const PROJECT_AGENT_ROLE_DIRS = {
  project: ".pi/agents",
  "project-agents": ".agents/agents",
  "project-claude": ".claude/agents"
} as const;

export function isPiVersionBelowReference(rawVersion: string | undefined): boolean {
  if (!rawVersion) return false;
  const parsed = parseSemver(rawVersion);
  return Boolean(parsed && parsed.major === 1 && parsed.minor < REFERENCE_PI_MINOR);
}

function parseSemver(raw: string): { major: number; minor: number; patch: number; version: string } | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return { major, minor, patch, version: `${major}.${minor}.${patch}` };
}

function isAtLeastVersion(
  v: { major: number; minor: number; patch: number },
  min: { major: number; minor: number; patch: number }
): boolean {
  if (v.major !== min.major) return v.major > min.major;
  if (v.minor !== min.minor) return v.minor > min.minor;
  return v.patch >= min.patch;
}

function expandTilde(inputPath: string): string {
  if (inputPath === "~") return homedir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return join(homedir(), inputPath.slice(2));
  }
  return inputPath;
}

/**
 * Resolve and verify the Pi CLI binary.
 * Never hardcodes user home or Homebrew paths; relies on PATH or explicit --pi-bin / PI_WEB_PI_BIN.
 */
export function resolvePiBinary(explicitPath?: string): PiBinaryInfo {
  const candidate = explicitPath?.trim() || process.env.PI_WEB_PI_BIN?.trim() || "pi";

  if (explicitPath && !candidate.includes("/") && !candidate.includes("\\")) {
    // Allow binary name from PATH if user passed a command name, or check existence if path-like
  } else if ((candidate.includes("/") || candidate.includes("\\")) && !existsSync(candidate)) {
    throw new Error(
      `找不到指定的 Pi 可执行文件：${candidate}\n` +
        `请检查路径是否正确，或去掉 --pi-bin 以自动从 PATH 查找 pi。`
    );
  }

  const invocation = resolvePiInvocation(candidate, ["--version"]);
  const versionRes = spawnSync(invocation.file, invocation.args, {
    encoding: "utf8",
    shell: false,
    timeout: 8000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });

  if (versionRes.error) {
    const err = versionRes.error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      throw new PiBinaryNotFoundError(
        `未在 PATH 中找到 Pi CLI (${candidate})。\n` +
          `修复方法：\n` +
          `  1. 确认已安装 Pi CLI（例如运行 \`${pathLookupCommand()}\` 或安装 \`@earendil-works/pi-coding-agent\`）\n` +
          `  2. 将 pi 所在目录加入 PATH，或通过 \`piw --pi-bin /path/to/pi\` 显式指定`
      );
    }
    throw new Error(
      `无法启动 Pi CLI (${candidate})：${err.message}\n` +
        `请检查可执行权限或使用 \`--pi-bin\` 指定有效的 Pi 可执行文件。`
    );
  }

  if (versionRes.status !== 0) {
    const detail = (versionRes.stderr || versionRes.stdout || "").trim();
    throw new Error(
      `Pi CLI (${candidate}) 返回错误退出码 ${versionRes.status}${detail ? `：${detail}` : ""}。\n` +
        `请确认 \`${candidate} --version\` 可正常执行。`
    );
  }

  const parsed = parseSemver(`${versionRes.stdout ?? ""}\n${versionRes.stderr ?? ""}`);
  if (!parsed) {
    throw new Error(
      `无法识别 Pi CLI (${candidate}) 的版本号输出：${JSON.stringify((versionRes.stdout || "").trim())}。\n` +
        `Pi Studio 需要官方 Pi CLI 1.x（支持 --mode rpc）。`
    );
  }

  if (!isAtLeastVersion(parsed, MIN_PI_VERSION) || parsed.major >= 2) {
    throw new Error(
      `检测到 Pi 版本为 ${parsed.version}，当前 Pi Studio 兼容 Pi 1.x（参考版本 ${REFERENCE_PI_VERSION}）。\n` +
        `请升级或切换到兼容的 Pi 1.x 版本后重试。`
    );
  }

  let resolvedPath = candidate;
  if (!candidate.includes("/") && !candidate.includes("\\")) {
    resolvedPath = resolveCommandOnPath(candidate) ?? candidate;
  } else {
    resolvedPath = resolve(candidate);
  }

  const warning =
    parsed.major === 1 && parsed.minor < REFERENCE_PI_MINOR
      ? `检测到 Pi ${parsed.version}（参考版本为 ${REFERENCE_PI_VERSION}），部分新版模型和设置可能不可用，建议升级 Pi。`
      : undefined;

  return {
    path: resolvedPath,
    version: parsed.version,
    major: parsed.major,
    minor: parsed.minor,
    patch: parsed.patch,
    compatible: true,
    warning
  };
}

export function resolveAgentDir(explicitAgentDir?: string): string {
  const raw = explicitAgentDir || process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  return resolve(expandTilde(raw));
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Compute default encoded session directory matching Pi 1.8.0 core/session-manager.js:
 * `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`
 */
export function getDefaultSessionDirPath(cwd: string, agentDir: string): string {
  const resolvedCwd = resolve(cwd);
  const safePath = `--${resolvedCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(agentDir, "sessions", safePath);
}

/**
 * Resolve Pi's session directory for a project following Pi 1.8.0 precedence:
 * explicit override -> PI_CODING_AGENT_SESSION_DIR -> project .pi/settings.json -> global settings.json -> default.
 * Read-only: never reads auth files or modifies settings.
 */
export function resolvePiSessionDir(
  cwd: string,
  options?: { sessionDirOverride?: string; agentDir?: string }
): { sessionDir: string; isCustomSharedDir: boolean } {
  const agentDir = resolveAgentDir(options?.agentDir);
  const defaultDir = getDefaultSessionDirPath(cwd, agentDir);

  if (options?.sessionDirOverride) {
    const dir = resolve(expandTilde(options.sessionDirOverride));
    return { sessionDir: dir, isCustomSharedDir: dir !== defaultDir };
  }

  const envSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
  if (envSessionDir && envSessionDir.trim()) {
    const dir = resolve(expandTilde(envSessionDir.trim()));
    return { sessionDir: dir, isCustomSharedDir: dir !== defaultDir };
  }

  const projectSettings = readJsonFileSafe(join(resolve(cwd), ".pi", "settings.json"));
  if (projectSettings && typeof projectSettings.sessionDir === "string" && projectSettings.sessionDir.trim()) {
    const raw = projectSettings.sessionDir.trim();
    const dir = raw.startsWith("~") ? resolve(expandTilde(raw)) : resolve(cwd, raw);
    return { sessionDir: dir, isCustomSharedDir: dir !== defaultDir };
  }

  const globalSettings = readJsonFileSafe(join(agentDir, "settings.json"));
  if (globalSettings && typeof globalSettings.sessionDir === "string" && globalSettings.sessionDir.trim()) {
    const raw = globalSettings.sessionDir.trim();
    const dir = resolve(expandTilde(raw));
    return { sessionDir: dir, isCustomSharedDir: dir !== defaultDir };
  }

  return { sessionDir: defaultDir, isCustomSharedDir: false };
}

/**
 * Read-only inspection of Pi 1.8.0 protected project resources & trust decision.
 * Respects Pi's trust mechanism and NEVER auto-approves or writes trust.json.
 */
export function inspectProjectTrust(cwd: string, explicitAgentDir?: string): ProjectTrustNotice {
  const resolvedCwd = resolve(cwd);
  const agentDir = resolveAgentDir(explicitAgentDir);
  const resources: string[] = [];

  const checkRel = (rel: string) => {
    if (existsSync(join(resolvedCwd, rel))) {
      resources.push(rel);
    }
  };

  checkRel(".pi/settings.json");
  checkRel(".pi/hooks.json");
  checkRel(".pi/mcp.json");
  checkRel(".pi/extensions");
  checkRel(".pi/skills");
  checkRel(".pi/prompts");
  checkRel(".pi/themes");
  checkRel(".pi/SYSTEM.md");
  checkRel(".pi/APPEND_SYSTEM.md");
  for (const roleDir of Object.values(PROJECT_AGENT_ROLE_DIRS)) checkRel(roleDir);
  for (const claudeRel of hasClaudeProjectHooks(resolvedCwd)) resources.push(claudeRel);

  // Also check .agents/skills in cwd or ancestors (matching Pi docs/security.md & core/trust-manager.js:
  // global ~/.agents/skills is always treated as a trusted user resource and ignored here).
  let userAgentsSkillsDir = resolve(join(homedir(), ".agents", "skills"));
  try {
    userAgentsSkillsDir = realpathSync(userAgentsSkillsDir);
  } catch {
    // ignore if ~/.agents/skills doesn't exist
  }

  let dir = resolvedCwd;
  try {
    dir = realpathSync(resolvedCwd);
  } catch {
    // ignore
  }
  while (true) {
    const agentsSkills = join(dir, ".agents", "skills");
    let canonicalAgentsSkills = agentsSkills;
    try {
      canonicalAgentsSkills = realpathSync(agentsSkills);
    } catch {
      // ignore
    }
    if (!pathsEqual(canonicalAgentsSkills, userAgentsSkillsDir) && existsSync(agentsSkills)) {
      resources.push(dir === resolvedCwd ? ".agents/skills" : agentsSkills);
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (resources.length === 0) {
    return { hasProtectedResources: false, resources: [], status: "saved_approved" };
  }

  const globalSettings = readJsonFileSafe(join(agentDir, "settings.json"));
  const defaultTrust = typeof globalSettings?.defaultProjectTrust === "string" ? globalSettings.defaultProjectTrust : "ask";

  let canonicalCwd = resolvedCwd;
  try {
    canonicalCwd = realpathSync(resolvedCwd);
  } catch {
    // ignore
  }

  // Check ~/.pi/agent/trust.json (canonical directory paths, closest ancestor wins)
  const trustFile = readJsonFileSafe(join(agentDir, "trust.json"));
  let matchedDecision: boolean | undefined;
  if (trustFile) {
    const entries: Array<[string, boolean]> = [];
    const scanMap = (obj: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === "boolean") {
          entries.push([resolve(k), v]);
        } else if (v && typeof v === "object" && typeof (v as Record<string, unknown>).trusted === "boolean") {
          entries.push([resolve(k), Boolean((v as Record<string, unknown>).trusted)]);
        }
      }
    };
    if (trustFile.decisions && typeof trustFile.decisions === "object") {
      scanMap(trustFile.decisions as Record<string, unknown>);
    } else if (trustFile.projects && typeof trustFile.projects === "object") {
      scanMap(trustFile.projects as Record<string, unknown>);
    } else {
      scanMap(trustFile);
    }

    let bestLen = -1;
    for (const [p, trusted] of entries) {
      if (isPathInsideDir(p, canonicalCwd)) {
        if (p.length > bestLen) {
          bestLen = p.length;
          matchedDecision = trusted;
        }
      }
    }
  }

  if (matchedDecision === true) {
    return { hasProtectedResources: true, resources, status: "saved_approved" };
  }
  if (matchedDecision === false) {
    return {
      hasProtectedResources: true,
      resources,
      status: "saved_denied",
      message: "项目本地受保护资源（如 .pi/extensions、.pi/mcp.json 等）已被拒绝信任，Pi 在本次会话中不会加载它们。"
    };
  }
  if (defaultTrust === "always") {
    return { hasProtectedResources: true, resources, status: "global_always" };
  }

  return {
    hasProtectedResources: true,
    resources,
    status: "untrusted_skipped",
    message:
      `检测到项目受保护资源（${resources.join("、")}），但尚未保存项目信任决定。` +
      `RPC 模式下 Pi 不会自动加载这些本地资源；如需信任，请在终端运行 pi 并执行 /trust，或启动时传入 --approve。`
  };
}
