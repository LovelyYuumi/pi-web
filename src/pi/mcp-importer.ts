import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  ConfigScope,
  McpImportApplyItem,
  McpImportCandidate,
  McpImportScanPayload,
  McpImportSourceKind,
  McpServersPayload
} from "../shared/types.js";
import { REDACTED_SENTINEL, isSecretReference, redactConfigForBrowser } from "./config-redaction.js";
import { resolveAgentDir } from "./discovery.js";
import { getMcpFilePath, listMcpServersOverview, mcpCanonicalName } from "./mcp-manager.js";
import { readJsonObjectForWrite } from "./settings-store.js";

const SECRET_KEY_RE = /(?:token|key|secret|pass|pwd|auth|credential|cookie|bearer)/i;
const SAFE_NAME_RE = /^[A-Za-z0-9_-]+$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Suggest a clean uppercase env var name for a redacted literal secret on import. */
function envVarSuggestion(serverName: string, fieldKey: string): string {
  const s = serverName.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const k = fieldKey.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return k.includes(s) ? k : `${s}_${k}`;
}

/**
 * Split unambiguous `"npx -y @foo/bar"` command strings when args is absent (Pi 1.8.0
 * cross-spawn hardening requires `command` to be a single executable with args in `args`).
 */
export function splitEmbeddedCommand(rawCommand: string): {
  command: string;
  args: string[];
  splitApplied: boolean;
  needsManualReview: boolean;
} {
  const trimmed = rawCommand.trim();
  if (!/\s/.test(trimmed)) {
    return { command: trimmed, args: [], splitApplied: false, needsManualReview: false };
  }
  if (existsSync(trimmed)) {
    return { command: trimmed, args: [], splitApplied: false, needsManualReview: false };
  }
  // Reject shell pipelines/subshells/quotes that cannot be split unambiguously.
  if (/[|&;$`<>()\\]/.test(trimmed) || /["']/.test(trimmed)) {
    return { command: trimmed, args: [], splitApplied: false, needsManualReview: true };
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { command: trimmed, args: [], splitApplied: false, needsManualReview: false };
  return { command: parts[0]!, args: parts.slice(1), splitApplied: true, needsManualReview: false };
}

/** Minimal zero-dependency parser for Codex `~/.codex/config.toml` `[mcp_servers.*]` sections. */
export function parseCodexMcpToml(tomlText: string): Record<string, Record<string, unknown>> {
  const servers: Record<string, Record<string, unknown>> = {};
  let currentServer: string | null = null;
  let currentSubKey: "env" | "http_headers" | "headers" | null = null;

  const stripComment = (line: string): string => {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
      else if (ch === "#" && !inSingle && !inDouble) return line.slice(0, i);
    }
    return line;
  };

  const parseValue = (raw: string): unknown => {
    const v = raw.trim();
    if (v === "true") return true;
    if (v === "false") return false;
    if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      return v.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\\\", "\\");
    }
    if (v.startsWith("[") && v.endsWith("]")) {
      const inner = v.slice(1, -1).trim();
      if (!inner) return [];
      const items: string[] = [];
      let cur = "";
      let q: string | null = null;
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i]!;
        if ((ch === '"' || ch === "'") && inner[i - 1] !== "\\") {
          q = q === ch ? null : q ?? ch;
          cur += ch;
        } else if (ch === "," && !q) {
          const val = parseValue(cur);
          if (typeof val === "string") items.push(val);
          cur = "";
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) {
        const val = parseValue(cur);
        if (typeof val === "string") items.push(val);
      }
      return items;
    }
    if (v.startsWith("{") && v.endsWith("}")) {
      const inner = v.slice(1, -1).trim();
      const obj: Record<string, unknown> = {};
      if (!inner) return obj;
      let cur = "";
      let q: string | null = null;
      const entries: string[] = [];
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i]!;
        if ((ch === '"' || ch === "'") && inner[i - 1] !== "\\") {
          q = q === ch ? null : q ?? ch;
          cur += ch;
        } else if (ch === "," && !q) {
          if (cur.trim()) entries.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      if (cur.trim()) entries.push(cur.trim());
      for (const pair of entries) {
        const eq = pair.indexOf("=");
        if (eq > 0) {
          obj[cleanSeg(pair.slice(0, eq))] = parseValue(pair.slice(eq + 1));
        }
      }
      return obj;
    }
    return v;
  };

  const cleanSeg = (seg: string) => seg.trim().replace(/^["']|["']$/g, "");
  const countBracketDelta = (s: string): number => {
    let delta = 0;
    let q: string | null = null;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if ((ch === '"' || ch === "'") && s[i - 1] !== "\\") q = q === ch ? null : q ?? ch;
      else if (!q && (ch === "[" || ch === "{")) delta++;
      else if (!q && (ch === "]" || ch === "}")) delta--;
    }
    return delta;
  };

  const rawLines = tomlText.split(/\r?\n/);
  for (let i = 0; i < rawLines.length; i++) {
    const line = stripComment(rawLines[i]!).trim();
    if (!line) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(line);
    if (secMatch) {
      const header = secMatch[1]!.trim();
      if (!header.startsWith("mcp_servers.")) {
        currentServer = null;
        currentSubKey = null;
        continue;
      }
      const rest = header.slice("mcp_servers.".length);
      const parts = rest.split(".");
      const name = cleanSeg(parts[0]!);
      if (!name) continue;
      if (!servers[name]) servers[name] = {};
      currentServer = name;
      const sub = parts[1] ? cleanSeg(parts[1]) : null;
      currentSubKey = sub === "env" || sub === "http_headers" || sub === "headers" ? sub : null;
      continue;
    }

    if (!currentServer) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = cleanSeg(line.slice(0, eqIdx));
    let valSrc = line.slice(eqIdx + 1).trim();
    let balance = countBracketDelta(valSrc);
    while (balance > 0 && i + 1 < rawLines.length) {
      i++;
      const nextPart = stripComment(rawLines[i]!).trim();
      if (!nextPart) continue;
      valSrc += " " + nextPart;
      balance += countBracketDelta(nextPart);
    }
    const val = parseValue(valSrc);
    if (currentSubKey) {
      const bucket = isPlainObject(servers[currentServer]![currentSubKey])
        ? (servers[currentServer]![currentSubKey] as Record<string, unknown>)
        : {};
      bucket[key] = val;
      servers[currentServer]![currentSubKey] = bucket;
    } else {
      servers[currentServer]![key] = val;
    }
  }
  return servers;
}

interface SourceLocation {
  source: McpImportSourceKind;
  label: string;
  path: string;
  format: "json-mcpServers" | "json-vscode" | "json-claude" | "json-opencode" | "toml-codex";
}

function candidateLocations(projectCwd?: string, home = homedir(), platform = process.platform): SourceLocation[] {
  const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
  const claudeDesktop =
    platform === "darwin"
      ? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : platform === "win32"
        ? join(appData, "Claude", "claude_desktop_config.json")
        : join(home, ".config", "Claude", "claude_desktop_config.json");
  const vscodeUser =
    platform === "darwin"
      ? join(home, "Library", "Application Support", "Code", "User", "mcp.json")
      : platform === "win32"
        ? join(appData, "Code", "User", "mcp.json")
        : join(home, ".config", "Code", "User", "mcp.json");

  const list: SourceLocation[] = [
    { source: "claude-desktop", label: "Claude Desktop", path: claudeDesktop, format: "json-mcpServers" },
    { source: "claude-code", label: "Claude Code (~/.claude.json)", path: join(home, ".claude.json"), format: "json-claude" },
    { source: "cursor", label: "Cursor (~/.cursor/mcp.json)", path: join(home, ".cursor", "mcp.json"), format: "json-mcpServers" },
    { source: "vscode", label: "VS Code (User mcp.json)", path: vscodeUser, format: "json-vscode" },
    { source: "codex", label: "Codex (~/.codex/config.toml)", path: join(home, ".codex", "config.toml"), format: "toml-codex" },
    { source: "opencode", label: "OpenCode (~/.config/opencode/opencode.json)", path: join(home, ".config", "opencode", "opencode.json"), format: "json-opencode" }
  ];

  if (projectCwd) {
    const cwd = resolve(projectCwd);
    list.push(
      { source: "claude-code", label: "Claude Code (.mcp.json)", path: join(cwd, ".mcp.json"), format: "json-mcpServers" },
      { source: "cursor", label: "Cursor (.cursor/mcp.json)", path: join(cwd, ".cursor", "mcp.json"), format: "json-mcpServers" },
      { source: "vscode", label: "VS Code (.vscode/mcp.json)", path: join(cwd, ".vscode", "mcp.json"), format: "json-vscode" },
      { source: "opencode", label: "OpenCode (opencode.json)", path: join(cwd, "opencode.json"), format: "json-opencode" }
    );
  }
  return list;
}

function candidateEntryId(source: McpImportSourceKind, sourcePath: string, entryIndex: number, rawName: string): string {
  return `${source}:${sourcePath}:${entryIndex}:${encodeURIComponent(rawName)}`;
}

function normalizeExternalEntry(
  source: McpImportSourceKind,
  sourcePath: string,
  entryIndex: number,
  rawName: string,
  raw: Record<string, unknown>,
  existingCanonicalNames: Map<string, string>
): McpImportCandidate {
  const entryId = candidateEntryId(source, sourcePath, entryIndex, rawName);
  const sanitizedName = rawName.replace(/[^A-Za-z0-9_-]/g, "-") || "mcp_server";
  const warnings: string[] = [];
  if (sanitizedName !== rawName) warnings.push(`名称 "${rawName}" 已规范化为 "${sanitizedName}"`);

  const collision = existingCanonicalNames.get(mcpCanonicalName(sanitizedName));
  const typeVal = typeof raw.type === "string" ? raw.type.toLowerCase() : "";
  const url = typeof raw.url === "string" ? raw.url.trim() : typeof raw.serverUrl === "string" ? raw.serverUrl.trim() : "";

  if (typeVal === "sse" || (!raw.command && /\/sse(?:$|\?)/i.test(url))) {
    return {
      id: entryId,
      source,
      sourcePath,
      name: sanitizedName,
      transport: "sse",
      unsupportedSse: true,
      needsManualReview: true,
      collisionWith: collision,
      detectedSecrets: [],
      warnings: [...warnings, "Pi 不支持旧版 SSE 传输，请改配 Streamable HTTP（常见路径为 /mcp）后手动添加。"],
      config: { enabled: false }
    };
  }

  const detectedSecrets: Array<{ location: "env" | "headers"; key: string; suggestedEnvVar: string }> = [];
  const config: Record<string, unknown> = { enabled: false, exposure: "codemode" };

  // OpenCode uses command: string[] and environment: {}
  if (Array.isArray(raw.command) && raw.command.length > 0 && typeof raw.command[0] === "string") {
    config.type = "stdio";
    config.command = raw.command[0];
    const rest = raw.command.slice(1).filter((x): x is string => typeof x === "string");
    if (rest.length > 0) config.args = rest;
    if (typeof raw.cwd === "string" && raw.cwd.trim()) config.cwd = raw.cwd.trim();
  } else if (typeof raw.command === "string" && raw.command.trim()) {
    config.type = "stdio";
    const providedArgs = Array.isArray(raw.args) ? raw.args.filter((x): x is string => typeof x === "string") : [];
    if (providedArgs.length > 0) {
      config.command = raw.command.trim();
      config.args = providedArgs;
      if (/\s/.test(config.command as string) && !existsSync(config.command as string)) {
        warnings.push("command 含空格，请确认其为单一可执行文件路径");
      }
    } else {
      const split = splitEmbeddedCommand(raw.command);
      config.command = split.command;
      if (split.args.length > 0) config.args = split.args;
      if (split.splitApplied) warnings.push(`按 Pi 1.8.0 规范已将 "${raw.command}" 拆分为 command + args`);
      if (split.needsManualReview) warnings.push("command 含复杂引号或 Shell 语法，导入后请手动拆分为 command + args");
    }
    if (typeof raw.cwd === "string" && raw.cwd.trim()) config.cwd = raw.cwd.trim();
  } else if (url) {
    config.type = "streamable-http";
    config.url = url;
  } else {
    return {
      id: `${source}:${sourcePath}:${sanitizedName}`,
      source,
      sourcePath,
      name: sanitizedName,
      transport: "stdio",
      unsupportedSse: false,
      needsManualReview: true,
      collisionWith: collision,
      detectedSecrets: [],
      warnings: [...warnings, "缺少 command 或 url 字段，无法自动识别传输类型"],
      config
    };
  }

  const rawEnv = isPlainObject(raw.env) ? raw.env : isPlainObject(raw.environment) ? raw.environment : undefined;
  if (rawEnv) {
    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawEnv)) {
      if (v === undefined || v === null) continue;
      const str = String(v);
      cleanEnv[k] = str;
      if (SECRET_KEY_RE.test(k) && str && !isSecretReference(str)) {
        detectedSecrets.push({ location: "env", key: k, suggestedEnvVar: envVarSuggestion(sanitizedName, k) });
      }
    }
    if (Object.keys(cleanEnv).length > 0) config.env = cleanEnv;
  }

  const rawHeaders = isPlainObject(raw.headers)
    ? raw.headers
    : isPlainObject(raw.http_headers)
      ? raw.http_headers
      : undefined;
  if (rawHeaders) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v === undefined || v === null) continue;
      const str = String(v);
      cleanHeaders[k] = str;
      if (str && !isSecretReference(str)) {
        detectedSecrets.push({ location: "headers", key: k, suggestedEnvVar: envVarSuggestion(sanitizedName, k) });
      }
    }
    if (Object.keys(cleanHeaders).length > 0) config.headers = cleanHeaders;
  }

  const redacted = redactConfigForBrowser("mcp", { mcpServers: { [sanitizedName]: config } });
  const safeConfig = (redacted.mcpServers as Record<string, Record<string, unknown>>)[sanitizedName]!;
  return {
    id: entryId,
    source,
    sourcePath,
    name: sanitizedName,
    transport: config.type === "streamable-http" ? "http" : "stdio",
    unsupportedSse: false,
    needsManualReview: warnings.some((w) => w.includes("手动")),
    collisionWith: collision,
    detectedSecrets,
    warnings,
    config: safeConfig
  };
}

export function scanExternalMcpConfigs(opts: {
  agentDirOverride?: string;
  projectCwd?: string;
  homeDirOverride?: string;
  platformOverride?: NodeJS.Platform;
}): McpImportScanPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const existing = listMcpServersOverview(agentDir, opts.projectCwd);
  const canonicalMap = new Map<string, string>();
  for (const s of existing.servers) canonicalMap.set(s.canonicalName, s.name);

  const locations = candidateLocations(opts.projectCwd, opts.homeDirOverride, opts.platformOverride);
  const sources: McpImportScanPayload["sources"] = [];
  const candidates: McpImportCandidate[] = [];

  for (const loc of locations) {
    if (!existsSync(loc.path)) {
      sources.push({ source: loc.source, label: loc.label, path: loc.path, found: false, count: 0 });
      continue;
    }
    let map: Record<string, unknown> = {};
    try {
      const rawText = readFileSync(loc.path, "utf8");
      if (loc.format === "toml-codex") {
        map = parseCodexMcpToml(rawText);
      } else {
        const parsed = JSON.parse(rawText.replace(/^\uFEFF/, "")) as Record<string, unknown>;
        if (loc.format === "json-vscode" && isPlainObject(parsed.servers)) {
          map = parsed.servers;
        } else if (loc.format === "json-opencode" && isPlainObject(parsed.mcp)) {
          map = parsed.mcp;
        } else if (loc.format === "json-claude") {
          const merged: Record<string, unknown> = isPlainObject(parsed.mcpServers) ? { ...parsed.mcpServers } : {};
          if (opts.projectCwd && isPlainObject(parsed.projects)) {
            const projObj = (parsed.projects as Record<string, unknown>)[resolve(opts.projectCwd)];
            if (isPlainObject(projObj) && isPlainObject(projObj.mcpServers)) {
              Object.assign(merged, projObj.mcpServers);
            }
          }
          map = merged;
        } else if (isPlainObject(parsed.mcpServers)) {
          map = parsed.mcpServers;
        }
      }
    } catch {
      sources.push({ source: loc.source, label: loc.label, path: loc.path, found: true, count: 0 });
      continue;
    }

    let count = 0;
    let entryIndex = 0;
    for (const [name, entry] of Object.entries(map)) {
      const idx = entryIndex++;
      if (!isPlainObject(entry)) continue;
      candidates.push(normalizeExternalEntry(loc.source, loc.path, idx, name, entry, canonicalMap));
      count++;
    }
    sources.push({ source: loc.source, label: loc.label, path: loc.path, found: true, count });
  }

  return { sources, candidates };
}

/**
 * Re-read the original local source file to recover raw secrets if user kept literal values,
 * or rewrite literal secrets into `${ENV_VAR}` placeholders, while ALWAYS enforcing `enabled: false`.
 */
export function applyMcpImport(opts: {
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  homeDirOverride?: string;
  platformOverride?: NodeJS.Platform;
  items: McpImportApplyItem[];
}): { imported: string[]; skipped: string[]; payload: McpServersPayload; trustRequired: boolean } {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const targetPath = getMcpFilePath(opts.scope, agentDir, opts.projectCwd);
  if (!existsSync(dirname(targetPath))) mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const diskDoc = readJsonObjectForWrite(targetPath, "mcp.json");
  if (!diskDoc.$schema) diskDoc.$schema = "https://pi.dev/schemas/mcp.schema.json";
  const servers = isPlainObject(diskDoc.mcpServers) ? { ...diskDoc.mcpServers } : {};

  // Re-scan real values from disk so imported secrets never had to traverse the browser unmasked.
  const scan = scanExternalMcpConfigs({
    agentDirOverride: agentDir,
    projectCwd: opts.projectCwd,
    homeDirOverride: opts.homeDirOverride,
    platformOverride: opts.platformOverride
  });
  const realMap = new Map<string, Record<string, unknown>>();
  for (const loc of candidateLocations(opts.projectCwd, opts.homeDirOverride, opts.platformOverride)) {
    if (!existsSync(loc.path)) continue;
    try {
      const rawText = readFileSync(loc.path, "utf8");
      const map =
        loc.format === "toml-codex"
          ? parseCodexMcpToml(rawText)
          : (() => {
              const p = JSON.parse(rawText.replace(/^\uFEFF/, "")) as Record<string, unknown>;
              if (loc.format === "json-vscode" && isPlainObject(p.servers)) return p.servers;
              if (loc.format === "json-opencode" && isPlainObject(p.mcp)) return p.mcp;
              if (loc.format === "json-claude") {
                const merged: Record<string, unknown> = isPlainObject(p.mcpServers) ? { ...p.mcpServers } : {};
                if (opts.projectCwd && isPlainObject(p.projects)) {
                  const projObj = (p.projects as Record<string, unknown>)[resolve(opts.projectCwd)];
                  if (isPlainObject(projObj) && isPlainObject(projObj.mcpServers)) Object.assign(merged, projObj.mcpServers);
                }
                return merged;
              }
              return isPlainObject(p.mcpServers) ? p.mcpServers : {};
            })();
      let entryIndex = 0;
      for (const [k, v] of Object.entries(map)) {
        const idx = entryIndex++;
        if (isPlainObject(v)) realMap.set(candidateEntryId(loc.source, loc.path, idx, k), v);
      }
    } catch {
      // ignore
    }
  }

  const imported: string[] = [];
  const skipped: string[] = [];

  for (const item of opts.items) {
    const candidate = scan.candidates.find((c) => c.id === item.id);
    if (!candidate || candidate.unsupportedSse) {
      skipped.push(item.targetName || candidate?.name || item.id);
      continue;
    }

    let finalName = (item.targetName || candidate.name).trim();
    if (!SAFE_NAME_RE.test(finalName)) finalName = candidate.name;
    const alias = mcpCanonicalName(finalName);
    const conflictKey = Object.keys(servers).find((k) => mcpCanonicalName(k) === alias);

    if (conflictKey) {
      if (item.conflictPolicy === "skip") {
        skipped.push(finalName);
        continue;
      }
      if (item.conflictPolicy === "rename") {
        let n = 2;
        while (Object.keys(servers).some((k) => mcpCanonicalName(k) === mcpCanonicalName(`${finalName}-${n}`))) n++;
        finalName = `${finalName}-${n}`;
      } else if (item.conflictPolicy === "overwrite" && conflictKey !== finalName) {
        delete servers[conflictKey];
      }
    }

    const entry = structuredClone(candidate.config);
    const rawOrigin = realMap.get(candidate.id);
    // Recover literal secrets from rawOrigin or convert them into `${ENV_VAR}` references.
    if (isPlainObject(entry.env)) {
      const originEnv = isPlainObject(rawOrigin?.env) ? rawOrigin.env : isPlainObject(rawOrigin?.environment) ? rawOrigin.environment : {};
      for (const [k, v] of Object.entries(entry.env)) {
        if (v === REDACTED_SENTINEL) {
          const suggested = candidate.detectedSecrets.find((s) => s.location === "env" && s.key === k)?.suggestedEnvVar || k;
          entry.env[k] = item.convertSecretsToEnvRef ? `\${${suggested}}` : String(originEnv[k] ?? "");
        }
      }
    }
    if (isPlainObject(entry.headers)) {
      const originHdrs = isPlainObject(rawOrigin?.headers) ? rawOrigin.headers : isPlainObject(rawOrigin?.http_headers) ? rawOrigin.http_headers : {};
      for (const [k, v] of Object.entries(entry.headers)) {
        if (v === REDACTED_SENTINEL) {
          const suggested = candidate.detectedSecrets.find((s) => s.location === "headers" && s.key === k)?.suggestedEnvVar || k;
          const rawVal = String(originHdrs[k] ?? "");
          entry.headers[k] = item.convertSecretsToEnvRef
            ? /^bearer\s+/i.test(rawVal)
              ? `Bearer \${${suggested}}`
              : `\${${suggested}}`
            : rawVal;
        }
      }
    }

    // Critical safety invariant: newly imported MCP entries ALWAYS start disabled until user tests & enables them.
    entry.enabled = false;
    servers[finalName] = entry;
    imported.push(finalName);
  }

  diskDoc.mcpServers = servers;
  writeAtomicSecure(targetPath, `${JSON.stringify(diskDoc, null, 2)}\n`);
  const payload = listMcpServersOverview(agentDir, opts.projectCwd);
  const trustRequired =
    opts.scope === "project" &&
    Boolean(payload.trustStatus?.hasProtectedResources) &&
    payload.trustStatus?.status !== "saved_approved" &&
    payload.trustStatus?.status !== "global_always";

  return { imported, skipped, payload, trustRequired };
}
