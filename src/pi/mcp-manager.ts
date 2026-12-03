import crypto from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolvePiInvocation } from "../platform/pi-spawn.js";
import { spawnPtyProcess, type PtyProcessHandle } from "../platform/pty.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  ConfigScope,
  McpOAuthFlowState,
  McpServerEntryInfo,
  McpServersPayload,
  McpServerTestResult
} from "../shared/types.js";
import { runPiCli, withPiCliLock } from "./cli-bridge.js";
import { redactConfigForBrowser, redactPreviewText, rehydrateRedactedSecrets } from "./config-redaction.js";
import { inspectProjectTrust, resolveAgentDir } from "./discovery.js";
import { assertNoSymlinkEscape } from "./path-guard.js";
import { validatePiConfigDocument } from "./schema-validator.js";
import { withFileLock } from "./settings-lock.js";
import { readJsonObjectForWrite } from "./settings-store.js";

const VALID_MCP_NAME_RE = /^[A-Za-z0-9_-]+$/;
const MANAGED_WEB_NAMES = new Set(["pi-studio-web", "pi-studio-browser"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function getMcpFilePath(scope: ConfigScope, agentDir: string, projectCwd?: string): string {
  if (scope === "project") {
    if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
    const root = resolve(projectCwd);
    const full = join(root, ".pi", "mcp.json");
    assertNoSymlinkEscape(full, root);
    return full;
  }
  const full = join(agentDir, "mcp.json");
  assertNoSymlinkEscape(full, agentDir);
  return full;
}

function readMcpJsonSafe(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    return readJsonObjectForWrite(filePath, "mcp.json");
  } catch {
    return {};
  }
}

export function mcpCanonicalName(name: string): string {
  return name.replaceAll("-", "_");
}

function stripAnsi(input: string): string {
  return input.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r/g, "");
}

function detectTransport(entry: Record<string, unknown>): McpServerEntryInfo["transport"] {
  if (typeof entry.command === "string") return "stdio";
  if (typeof entry.url === "string" || entry.type === "http" || entry.type === "streamable-http") return "http";
  return "project_override";
}

export function listMcpServersOverview(agentDirOverride?: string, projectCwd?: string): McpServersPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const globalDoc = (() => {
    try {
      return readMcpJsonSafe(getMcpFilePath("global", agentDir));
    } catch {
      return {};
    }
  })();
  const projectDoc = projectCwd
    ? (() => {
        try {
          return readMcpJsonSafe(getMcpFilePath("project", agentDir, projectCwd));
        } catch {
          return {};
        }
      })()
    : {};

  const redactedGlobal = redactConfigForBrowser("mcp", globalDoc);
  const redactedProject = redactConfigForBrowser("mcp", projectDoc);
  const gServers = isPlainObject(redactedGlobal.mcpServers) ? redactedGlobal.mcpServers : {};
  const pServers = isPlainObject(redactedProject.mcpServers) ? redactedProject.mcpServers : {};

  const servers: McpServerEntryInfo[] = [];
  for (const [name, raw] of Object.entries(gServers)) {
    if (!isPlainObject(raw)) continue;
    servers.push({
      name,
      canonicalName: mcpCanonicalName(name),
      scope: "global",
      transport: detectTransport(raw),
      enabled: raw.enabled !== false,
      exposure: typeof raw.exposure === "string" ? (raw.exposure as McpServerEntryInfo["exposure"]) : "codemode",
      managedPreset: MANAGED_WEB_NAMES.has(name),
      config: raw
    });
  }
  for (const [name, raw] of Object.entries(pServers)) {
    if (!isPlainObject(raw)) continue;
    servers.push({
      name,
      canonicalName: mcpCanonicalName(name),
      scope: "project",
      transport: detectTransport(raw),
      enabled: raw.enabled !== false,
      exposure: typeof raw.exposure === "string" ? (raw.exposure as McpServerEntryInfo["exposure"]) : "codemode",
      managedPreset: MANAGED_WEB_NAMES.has(name),
      config: raw
    });
  }

  const globalAuto = typeof globalDoc.autoEnableCodemode === "boolean" ? globalDoc.autoEnableCodemode : true;
  const projectAuto = typeof projectDoc.autoEnableCodemode === "boolean" ? projectDoc.autoEnableCodemode : undefined;
  const trustStatus = projectCwd ? inspectProjectTrust(projectCwd, agentDir) : undefined;

  return {
    agentDir,
    projectCwd,
    globalAutoEnableCodemode: globalAuto,
    projectAutoEnableCodemode: projectAuto,
    trustStatus,
    servers
  };
}

export function upsertMcpServer(opts: {
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  name: string;
  config: Record<string, unknown>;
  piBin?: string;
  piVersion?: string;
  allowWarnings?: boolean;
}): { payload: McpServersPayload; trustRequired: boolean } {
  const cleanName = opts.name.trim();
  if (!VALID_MCP_NAME_RE.test(cleanName)) {
    throw new Error("MCP 服务名仅允许字母、数字、下划线和连字符");
  }
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const filePath = getMcpFilePath(opts.scope, agentDir, opts.projectCwd);
  if (!existsSync(dirname(filePath))) mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  assertNoSymlinkEscape(filePath, opts.scope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir);

  withFileLock(filePath, () => {
    const diskDoc = readJsonObjectForWrite(filePath, "mcp.json");
    const existingServers = isPlainObject(diskDoc.mcpServers) ? { ...diskDoc.mcpServers } : {};
    const alias = mcpCanonicalName(cleanName);
    const conflict = Object.keys(existingServers).find((k) => k !== cleanName && mcpCanonicalName(k) === alias);
    if (conflict) {
      throw new Error(`服务名 "${cleanName}" 与已有条目 "${conflict}" 仅相差 '-'/'_'，在 Pi 中属于同名冲突`);
    }

    const rehydratedDoc = rehydrateRedactedSecrets("mcp", { mcpServers: { [cleanName]: opts.config } }, diskDoc);
    const incomingEntry = (rehydratedDoc.mcpServers as Record<string, unknown>)[cleanName];
    const prevEntry = existingServers[cleanName];
    const mergedEntry: Record<string, unknown> = isPlainObject(prevEntry) ? { ...prevEntry } : {};
    if (isPlainObject(incomingEntry)) {
      for (const [k, v] of Object.entries(incomingEntry)) {
        if (v === null || v === undefined) delete mergedEntry[k];
        else mergedEntry[k] = v;
      }
    }

    const nextDoc: Record<string, unknown> = {
      $schema: "https://pi.dev/schemas/mcp.schema.json",
      ...diskDoc,
      mcpServers: {
        ...existingServers,
        [cleanName]: mergedEntry
      }
    };

    // Validate only the edited server in patch mode so untouched sibling servers or newer Pi fields never block structured form saves.
    const validation = validatePiConfigDocument({
      file: "mcp",
      doc: { $schema: nextDoc.$schema, mcpServers: { [cleanName]: mergedEntry } },
      mode: "patch",
      touchedTopKeys: ["$schema", "mcpServers"],
      scope: opts.scope,
      piBin: opts.piBin,
      piVersion: opts.piVersion
    });
    if (!validation.valid) {
      const first = validation.errors[0]!;
      throw new Error(`${first.path || cleanName}: ${first.message}`);
    }

    writeAtomicSecure(filePath, `${JSON.stringify(nextDoc, null, 2)}\n`);
  });
  const payload = listMcpServersOverview(agentDir, opts.projectCwd);
  const trustRequired =
    opts.scope === "project" &&
    Boolean(payload.trustStatus?.hasProtectedResources) &&
    payload.trustStatus?.status !== "saved_approved" &&
    payload.trustStatus?.status !== "global_always";

  return { payload, trustRequired };
}

export function deleteMcpServer(opts: {
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  name: string;
}): McpServersPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const filePath = getMcpFilePath(opts.scope, agentDir, opts.projectCwd);
  if (!existsSync(filePath)) return listMcpServersOverview(agentDir, opts.projectCwd);
  withFileLock(filePath, () => {
    const diskDoc = readJsonObjectForWrite(filePath, "mcp.json");
    const servers = isPlainObject(diskDoc.mcpServers) ? { ...diskDoc.mcpServers } : {};
    delete servers[opts.name];
    if (Object.keys(servers).length > 0) diskDoc.mcpServers = servers;
    else delete diskDoc.mcpServers;
    writeAtomicSecure(filePath, `${JSON.stringify(diskDoc, null, 2)}\n`);
  });
  return listMcpServersOverview(agentDir, opts.projectCwd);
}

export function setMcpAutoEnableCodemode(opts: {
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  value: boolean | null;
}): McpServersPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const filePath = getMcpFilePath(opts.scope, agentDir, opts.projectCwd);
  if (!existsSync(dirname(filePath))) mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  withFileLock(filePath, () => {
    const diskDoc = readJsonObjectForWrite(filePath, "mcp.json");
    if (!diskDoc.$schema) diskDoc.$schema = "https://pi.dev/schemas/mcp.schema.json";
    if (opts.value === null) delete diskDoc.autoEnableCodemode;
    else diskDoc.autoEnableCodemode = opts.value;
    writeAtomicSecure(filePath, `${JSON.stringify(diskDoc, null, 2)}\n`);
  });
  return listMcpServersOverview(agentDir, opts.projectCwd);
}

/**
 * Isolated single-server connection probe: writes ONLY the selected server (temporarily
 * enabled, using real on-disk secrets and minimal auth copies) into a 0700 temp agentDir
 * so `pi mcp list --json` tests that server alone without starting other local MCPs.
 */
export async function testSingleMcpServer(opts: {
  piBin: string;
  name: string;
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  offline?: boolean;
}): Promise<McpServerTestResult> {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  if (opts.scope === "project") {
    if (!opts.projectCwd) throw new Error("项目作用域需要指定当前项目");
    const trust = inspectProjectTrust(opts.projectCwd, agentDir);
    if (trust.status !== "saved_approved" && trust.status !== "global_always") {
      throw new Error("当前项目尚未通过信任审计，无法执行项目级 MCP 测试连接；请先在「项目信任」批准后再测试。");
    }
  }
  const targetDoc = readMcpJsonSafe(getMcpFilePath(opts.scope, agentDir, opts.projectCwd));
  const targetServers = isPlainObject(targetDoc.mcpServers) ? targetDoc.mcpServers : {};
  const rawEntry = targetServers[opts.name];
  if (!isPlainObject(rawEntry)) {
    throw new Error(`找不到 MCP 服务 ${opts.name}`);
  }
  let entry: Record<string, unknown> = rawEntry;
  // If project entry is a partial override, merge base fields from global mcp.json so the probe can connect.
  if (opts.scope === "project" && entry.command === undefined && entry.url === undefined && entry.type === undefined) {
    const globalDoc = readMcpJsonSafe(getMcpFilePath("global", agentDir));
    const gServers = isPlainObject(globalDoc.mcpServers) ? globalDoc.mcpServers : {};
    const base =
      gServers[opts.name] ??
      Object.entries(gServers).find(([k]) => mcpCanonicalName(k) === mcpCanonicalName(opts.name))?.[1];
    if (!isPlainObject(base)) {
      throw new Error(`局部覆写条目 ${opts.name} 在全局 mcp.json 中缺少基础定义`);
    }
    entry = { ...base, ...entry };
  }
  if (opts.scope === "project" && entry.auth !== undefined && rawEntry.command === undefined && rawEntry.url === undefined) {
    // Allow inherited auth.provider ONLY when base definition came from global; never when project entry defines its own endpoint.
  } else if (opts.scope === "project") {
    const { auth: _dropAuth, ...rest } = entry;
    entry = rest;
  }

  const startedAt = Date.now();
  const sandbox = mkdtempSync(join(tmpdir(), "pi-mcp-probe-"));
  const probeAgentDir = join(sandbox, "agent");
  const probeCwd = opts.projectCwd ? resolve(opts.projectCwd) : join(sandbox, "cwd");
  mkdirSync(probeAgentDir, { recursive: true, mode: 0o700 });
  if (!opts.projectCwd) mkdirSync(probeCwd, { recursive: true, mode: 0o700 });

  try {
    const probeEntry: Record<string, unknown> = { ...entry, enabled: true };
    writeAtomicSecure(
      join(probeAgentDir, "mcp.json"),
      JSON.stringify({ mcpServers: { [opts.name]: probeEntry } }, null, 2)
    );
    const mcpAuth = join(agentDir, "mcp-auth.json");
    if (existsSync(mcpAuth)) copyFileSync(mcpAuth, join(probeAgentDir, "mcp-auth.json"));
    // Never expose provider auth.json to project-defined MCP endpoints.
    if (opts.scope === "global" && isPlainObject(probeEntry.auth)) {
      const authJson = join(agentDir, "auth.json");
      if (existsSync(authJson)) copyFileSync(authJson, join(probeAgentDir, "auth.json"));
    }

    const res = await runPiCli(opts.piBin, ["mcp", "list", "--json"], {
      cwd: probeCwd,
      agentDirOverride: probeAgentDir,
      offline: opts.offline,
      requiresNetwork: Boolean(probeEntry.url),
      proxyProbeUrl: typeof probeEntry.url === "string" ? probeEntry.url : undefined,
      timeoutMs: 35_000
    });

    const durationMs = Date.now() - startedAt;
    const rawOut = res.stdout.trim();
    const parsed = rawOut.startsWith("{")
      ? (JSON.parse(rawOut) as {
          servers?: Array<{ name?: string; state?: string; error?: string; tools?: Array<string | { name?: string; description?: string }> }>;
          errors?: Array<{ server?: string; message?: string; error?: string }>;
        })
      : {};
    const srv = parsed.servers?.find((s) => s.name === opts.name) ?? parsed.servers?.[0];
    const errs = [
      ...(typeof srv?.error === "string" && srv.error.trim() ? [srv.error.trim()] : []),
      ...(parsed.errors ?? []).map((e) => e.message || e.error || JSON.stringify(e)).filter(Boolean)
    ];
    if (res.exitCode !== 0 && errs.length === 0 && res.stderr.trim()) {
      errs.push(res.stderr.trim().slice(-400));
    }
    const tools = Array.isArray(srv?.tools)
      ? srv.tools.map((t) =>
          typeof t === "string"
            ? { name: t }
            : { name: String(t.name || ""), description: typeof t.description === "string" ? t.description : undefined }
        )
      : [];
    return {
      name: opts.name,
      ok: (srv?.state === "connected" || res.exitCode === 0) && errs.length === 0,
      state: srv?.state || (res.exitCode === 0 ? "connected" : "failed"),
      tools,
      errors: errs.map(redactPreviewText),
      durationMs
    };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

export function readMcpLogTail(agentDirOverride?: string, maxBytes = 65_536): { exists: boolean; content: string } {
  const agentDir = resolveAgentDir(agentDirOverride);
  const logPath = join(agentDir, "mcp.log");
  assertNoSymlinkEscape(logPath, agentDir);
  if (!existsSync(logPath)) return { exists: false, content: "" };
  const raw = readFileSync(logPath, "utf8");
  const slice = raw.length > maxBytes ? raw.slice(-maxBytes) : raw;
  return {
    exists: true,
    content: redactPreviewText(slice)
  };
}

interface ActiveMcpFlow {
  state: McpOAuthFlowState;
  pty: PtyProcessHandle;
  timer: NodeJS.Timeout;
  rawText: string;
}

/** Manages interactive `pi mcp login <server>` PTY flows and `pi mcp logout <server>`. */
export class McpAuthFlowManager {
  private flows = new Map<string, ActiveMcpFlow>();

  constructor(private readonly options: { piBin: string; agentDirOverride?: string }) {}

  startLogin(serverName: string, scope: ConfigScope, projectCwd?: string): McpOAuthFlowState {
    if (!VALID_MCP_NAME_RE.test(serverName.trim())) throw new Error("无效的 MCP 服务名");
    this.cancelAll();
    const agentDir = resolveAgentDir(this.options.agentDirOverride);
    const args = ["--agent-dir", agentDir, "mcp", "login", serverName.trim()];
    if (scope === "project") {
      if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
      args.push("-l");
    }
    const invocation = resolvePiInvocation(this.options.piBin, args);
    const pty = spawnPtyProcess({
      file: invocation.file,
      args: invocation.args,
      cwd: scope === "project" && projectCwd ? projectCwd : agentDir,
      cols: 500,
      rows: 30,
      env: { ...process.env, TERM: "xterm-256color" }
    });

    const flowId = crypto.randomUUID();
    const state: McpOAuthFlowState = {
      flowId,
      serverName: serverName.trim(),
      status: "running",
      logLines: []
    };
    const timer = setTimeout(() => {
      if (state.status === "running" || state.status === "waiting_input") {
        state.status = "failed";
        state.error = "MCP OAuth 登录超时（5 分钟）";
        pty.kill();
      }
    }, 5 * 60_000);
    timer.unref();

    const flow: ActiveMcpFlow = { state, pty, timer, rawText: "" };
    this.flows.set(flowId, flow);

    pty.onData((chunk) => {
      flow.rawText += stripAnsi(chunk.toString("utf8"));
      const lines = flow.rawText.split("\n").map((l) => l.trim()).filter(Boolean);
      state.logLines = lines.map(redactPreviewText).slice(-12);
      const urlMatch = /https:\/\/[^\s"'<>]+/.exec(flow.rawText);
      if (urlMatch) state.authUrl = urlMatch[0];
      const last = lines[lines.length - 1] || "";
      if (/:\s*$|paste|enter|redirect|code/i.test(last) && state.status === "running") {
        state.status = "waiting_input";
        state.promptMessage = last;
      }
    });
    pty.onError((err) => {
      clearTimeout(timer);
      state.status = "failed";
      state.error = err.message;
    });
    pty.onExit((code) => {
      clearTimeout(timer);
      if (state.status === "cancelled") return;
      state.status = code === 0 ? "completed" : "failed";
      if (code !== 0 && !state.error) state.error = state.logLines.at(-1) || `MCP 登录退出 (${code})`;
      setTimeout(() => {
        this.flows.delete(flowId);
      }, 5 * 60_000).unref();
    });
    return { ...state, logLines: [...state.logLines] };
  }

  getFlow(flowId: string): McpOAuthFlowState | null {
    const f = this.flows.get(flowId);
    return f ? { ...f.state, logLines: [...f.state.logLines] } : null;
  }

  submitInput(flowId: string, value: string): McpOAuthFlowState {
    const f = this.flows.get(flowId);
    if (!f) throw new Error("找不到进行中的 MCP 登录流程");
    if (f.state.status !== "running" && f.state.status !== "waiting_input") {
      throw new Error("当前 MCP OAuth 登录流程已结束");
    }
    const clean = value.replace(/[\r\n]/g, "");
    f.state.status = "running";
    f.pty.write(`${clean}\r`);
    return { ...f.state, logLines: [...f.state.logLines] };
  }

  cancelFlow(flowId: string): void {
    const f = this.flows.get(flowId);
    if (!f) return;
    clearTimeout(f.timer);
    if (f.state.status === "running" || f.state.status === "waiting_input") {
      f.state.status = "cancelled";
      f.pty.kill();
    }
  }

  cancelAll(): void {
    for (const id of this.flows.keys()) this.cancelFlow(id);
  }

  async logout(serverName: string, scope: ConfigScope, projectCwd?: string): Promise<void> {
    if (!VALID_MCP_NAME_RE.test(serverName.trim())) throw new Error("无效的 MCP 服务名");
    const args = ["mcp", "logout", serverName.trim()];
    if (scope === "project") {
      if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
      args.push("-l");
    }
    await withPiCliLock(this.options.agentDirOverride, async () => {
      const res = await runPiCli(this.options.piBin, args, {
        cwd: scope === "project" ? projectCwd : undefined,
        agentDirOverride: this.options.agentDirOverride,
        timeoutMs: 15_000
      });
      if (res.exitCode !== 0) {
        throw new Error((res.stderr || res.stdout || "pi mcp logout 失败").trim());
      }
    });
  }
}
