import { existsSync, lstatSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathsEqual } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  DefaultProjectTrust,
  RestoreInheritancePreview,
  TrustAuditResource,
  TrustEntryRecord,
  TrustStoreAudit,
  TrustStoreState
} from "../shared/types.js";
import { hasClaudeProjectHooks } from "../../extensions/hooks-runtime.mjs";
import { redactPreviewText } from "./config-redaction.js";
import { PROJECT_AGENT_ROLE_DIRS, resolveAgentDir } from "./discovery.js";
import { withFileLock } from "./settings-lock.js";
import { readJsonObjectForWrite } from "./settings-store.js";

const TRUST_PROTECTED_ENTRIES = [
  "settings.json",
  "hooks.json",
  "mcp.json",
  "extensions",
  "skills",
  "prompts",
  "themes",
  "SYSTEM.md",
  "APPEND_SYSTEM.md"
] as const;

const AGENT_ROLE_DIRS: readonly string[] = Object.values(PROJECT_AGENT_ROLE_DIRS);
const PREVIEW_LIMIT_BYTES = 4096;

function normalizeTrustPath(cwd: string): string {
  const resolved = resolve(cwd);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function readTrustMap(trustPath: string): Record<string, boolean> {
  if (!existsSync(trustPath)) return {};
  const raw = readFileSync(trustPath, "utf8").replace(/^\uFEFF/, "");
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("trust.json 格式无效，必须为 JSON 对象");
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (v === true || v === false) out[k] = v;
  }
  return out;
}

function findMatchingKeys(data: Record<string, boolean>, target: string): string[] {
  return Object.keys(data).filter((k) => pathsEqual(k, target));
}

function withTrustLock<T>(trustPath: string, fn: () => T): T {
  return withFileLock(trustPath, fn, "trust.json 正被其他 Pi 进程锁定，请稍后重试");
}

export function readDefaultProjectTrust(agentDirOverride?: string): DefaultProjectTrust {
  const settingsPath = join(resolveAgentDir(agentDirOverride), "settings.json");
  try {
    const obj = readJsonObjectForWrite(settingsPath, "settings.json");
    const v = obj.defaultProjectTrust;
    if (v === "ask" || v === "always" || v === "never") return v;
  } catch {
    // ignore invalid file during status check
  }
  return "ask";
}

function matchDecision(
  data: Record<string, boolean>,
  target: string,
  opts?: { excludeSelf?: boolean }
): { path: string; decision: boolean } | null {
  let cur = normalizeTrustPath(target);
  if (opts?.excludeSelf) {
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
  while (true) {
    for (const key of findMatchingKeys(data, cur)) {
      const v = data[key];
      if (v === true || v === false) return { path: key, decision: v };
    }
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

export function listTrustStore(agentDirOverride?: string): TrustStoreState {
  const agentDir = resolveAgentDir(agentDirOverride);
  const trustPath = join(agentDir, "trust.json");
  const data = withTrustLock(trustPath, () => readTrustMap(trustPath));
  const entries: TrustEntryRecord[] = Object.keys(data)
    .sort()
    .map((p) => ({ path: p, decision: data[p]! }));
  return {
    entries,
    defaultProjectTrust: readDefaultProjectTrust(agentDir)
  };
}

const READ_BEFORE_REDACT_BYTES = 32_768;

function safePreviewText(filePath: string): { preview: string; truncated: boolean } {
  try {
    const lstat = lstatSync(filePath, { throwIfNoEntry: false });
    if (!lstat || lstat.isSymbolicLink()) {
      return { preview: "[符号链接：出于安全限制已跳过内容读取]", truncated: false };
    }
    const st = statSync(filePath);
    if (!st.isFile()) return { preview: "", truncated: false };
    const size = Math.min(st.size, READ_BEFORE_REDACT_BYTES);
    const fd = openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(size);
      const read = readSync(fd, buf, 0, size, 0);
      // Always redact BEFORE truncating so secrets spanning the 4 KiB boundary cannot leak partial tokens.
      const redacted = redactPreviewText(buf.subarray(0, read).toString("utf8"));
      return {
        preview: redacted.length > PREVIEW_LIMIT_BYTES ? redacted.slice(0, PREVIEW_LIMIT_BYTES) : redacted,
        truncated: st.size > PREVIEW_LIMIT_BYTES || redacted.length > PREVIEW_LIMIT_BYTES
      };
    } finally {
      closeSync(fd);
    }
  } catch {
    return { preview: "", truncated: false };
  }
}

function collectFilesInDir(
  dir: string,
  relBase: string,
  limit = 16
): { files: Array<{ relPath: string; fullPath: string }>; truncated: boolean } {
  const out: Array<{ relPath: string; fullPath: string }> = [];
  let truncated = false;
  const walk = (cur: string, relPrefix: string) => {
    let items;
    try {
      items = readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of items) {
      if (out.length >= limit) {
        truncated = true;
        return;
      }
      const full = join(cur, entry.name);
      const rel = `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        out.push({ relPath: rel, fullPath: full });
      }
    }
  };
  walk(dir, relBase);
  return { files: out, truncated };
}

function detectRisks(relPath: string, preview: string): string[] {
  const risks: string[] = [];
  if (relPath === ".pi/hooks.json" || relPath === ".claude/settings.json" || relPath === ".claude/settings.local.json") {
    risks.push("executable_hooks");
    if (/"command"\s*:/.test(preview)) risks.push("local_command");
  }
  if (relPath.startsWith(".pi/extensions/") || relPath === ".pi/extensions") risks.push("executable_extension");
  if (relPath === ".pi/mcp.json") {
    risks.push("project_mcp");
    if (/"command"\s*:/.test(preview) || /"![^"]+"/.test(preview)) risks.push("local_command");
  }
  if (relPath === ".pi/settings.json") {
    if (/"shellPath"\s*:|"shellCommandPrefix"\s*:/.test(preview)) risks.push("shell_prefix");
    if (/"packages"\s*:|"extensions"\s*:/.test(preview)) risks.push("executable_extension");
  }
  if (relPath.includes(".agents/skills") || relPath.startsWith(".pi/skills")) risks.push("skill_instructions");
  if (AGENT_ROLE_DIRS.some((dir) => relPath === dir || relPath.startsWith(`${dir}/`))) risks.push("agent_instructions");
  return risks;
}

export function auditProjectTrust(cwd: string, agentDirOverride?: string): TrustStoreAudit {
  const agentDir = resolveAgentDir(agentDirOverride);
  const canonicalCwd = normalizeTrustPath(cwd);
  const trustPath = join(agentDir, "trust.json");
  const data = withTrustLock(trustPath, () => readTrustMap(trustPath));
  const defaultProjectTrust = readDefaultProjectTrust(agentDir);

  const ownKeys = findMatchingKeys(data, canonicalCwd);
  const ownDecision: boolean | null = ownKeys.length > 0 ? data[ownKeys[0]!]! : null;
  const inheritedMatch = matchDecision(data, canonicalCwd, { excludeSelf: true });
  const effectiveMatch = matchDecision(data, canonicalCwd);

  const effectiveDecision: "trusted" | "denied" | "untrusted" =
    effectiveMatch?.decision === true
      ? "trusted"
      : effectiveMatch?.decision === false
        ? "denied"
        : defaultProjectTrust === "always"
          ? "trusted"
          : defaultProjectTrust === "never"
            ? "denied"
            : "untrusted";

  const restoreInheritancePreview: RestoreInheritancePreview = inheritedMatch
    ? {
        kind: inheritedMatch.decision ? "inherit_trusted" : "inherit_denied",
        ancestorPath: inheritedMatch.path,
        defaultProjectTrust
      }
    : { kind: "fallback_default", defaultProjectTrust };

  let truncatedResources = false;
  const resources: TrustAuditResource[] = [];
  const claudeHookFiles = hasClaudeProjectHooks(canonicalCwd);
  for (const relPath of [...TRUST_PROTECTED_ENTRIES.map((name) => `.pi/${name}`), ...AGENT_ROLE_DIRS, ...claudeHookFiles]) {
    const full = join(canonicalCwd, relPath);
    const lstat = lstatSync(full, { throwIfNoEntry: false });
    if (!lstat) continue;
    if (lstat.isDirectory()) {
      const { files, truncated } = collectFilesInDir(full, relPath);
      if (truncated) truncatedResources = true;
      if (files.length === 0) {
        resources.push({
          relPath,
          kind: "dir",
          risks: detectRisks(relPath, "")
        });
      }
      for (const f of files) {
        const { preview, truncated } = safePreviewText(f.fullPath);
        resources.push({
          relPath: f.relPath,
          kind: "file",
          preview,
          truncated,
          risks: detectRisks(f.relPath, preview)
        });
      }
    } else if (lstat.isSymbolicLink()) {
      resources.push({
        relPath,
        kind: "file",
        preview: "[符号链接：出于安全策略跳过读取目标内容]",
        risks: ["symlink_target"]
      });
    } else if (lstat.isFile()) {
      const { preview, truncated } = safePreviewText(full);
      resources.push({ relPath, kind: "file", preview, truncated, risks: detectRisks(relPath, preview) });
    }
  }

  let userAgentsSkills = join(homedir(), ".agents", "skills");
  try {
    userAgentsSkills = realpathSync(userAgentsSkills);
  } catch {
    // ignore
  }
  let cur = canonicalCwd;
  while (true) {
    const candidate = join(cur, ".agents", "skills");
    let canonicalCandidate = candidate;
    try {
      canonicalCandidate = realpathSync(candidate);
    } catch {
      // ignore
    }
    if (!pathsEqual(canonicalCandidate, userAgentsSkills) && existsSync(candidate)) {
      const prefix = pathsEqual(cur, canonicalCwd) ? ".agents/skills" : candidate;
      const { files, truncated } = collectFilesInDir(candidate, prefix, 12);
      if (truncated) truncatedResources = true;
      if (files.length === 0) {
        resources.push({ relPath: prefix, kind: "dir", risks: ["skill_instructions"] });
      }
      for (const f of files) {
        const { preview, truncated } = safePreviewText(f.fullPath);
        resources.push({ relPath: f.relPath, kind: "file", preview, truncated, risks: detectRisks(f.relPath, preview) });
      }
      break;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return {
    projectPath: canonicalCwd,
    ownDecision,
    inheritedDecision: inheritedMatch?.decision ?? null,
    inheritedFrom: inheritedMatch?.path,
    effectiveDecision,
    defaultProjectTrust,
    restoreInheritancePreview,
    resources,
    ...(truncatedResources ? { truncatedResources: true } : {})
  };
}

/** Write `true`, `false`, or `null` (restore inheritance by deleting the key) into `<agent-dir>/trust.json`. */
export function updateProjectTrust(
  targetDir: string,
  decision: boolean | null,
  agentDirOverride?: string
): { store: TrustStoreState; audit: TrustStoreAudit } {
  const agentDir = resolveAgentDir(agentDirOverride);
  const canonical = normalizeTrustPath(targetDir);
  if (!targetDir.trim() || !isAbsolute(canonical)) {
    throw new Error("无效的项目信任目录路径");
  }
  const trustPath = join(agentDir, "trust.json");
  withTrustLock(trustPath, () => {
    const data = readTrustMap(trustPath);
    for (const key of findMatchingKeys(data, canonical)) {
      delete data[key];
    }
    if (decision === true || decision === false) {
      data[canonical] = decision;
    }
    const sorted: Record<string, boolean> = {};
    for (const k of Object.keys(data).sort()) {
      sorted[k] = data[k]!;
    }
    writeAtomicSecure(trustPath, `${JSON.stringify(sorted, null, 2)}\n`);
  });
  return {
    store: listTrustStore(agentDir),
    audit: auditProjectTrust(canonical, agentDir)
  };
}

export function setDefaultProjectTrust(
  value: DefaultProjectTrust,
  agentDirOverride?: string
): TrustStoreState {
  if (value !== "ask" && value !== "always" && value !== "never") {
    throw new Error("defaultProjectTrust 仅支持 ask、always 或 never");
  }
  const agentDir = resolveAgentDir(agentDirOverride);
  if (!existsSync(agentDir)) mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  const settingsPath = join(agentDir, "settings.json");
  const doc = readJsonObjectForWrite(settingsPath, "settings.json");
  if (value === "ask") delete doc.defaultProjectTrust;
  else doc.defaultProjectTrust = value;
  writeAtomicSecure(settingsPath, `${JSON.stringify(doc, null, 2)}\n`);
  return listTrustStore(agentDir);
}
