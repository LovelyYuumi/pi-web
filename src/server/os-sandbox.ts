import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, parse, posix, resolve } from "node:path";
import { resolveAgentDir } from "../pi/discovery.js";
import { isPathInsideDir } from "../platform/paths.js";
import { resolveCommandOnPath } from "../platform/pi-spawn.js";
import type {
  OsSandboxEngine,
  OsSandboxNetworkMode,
  OsSandboxOverviewPayload,
  OsSandboxSettings,
  SessionOsSandboxState,
  SessionPermissionMode
} from "../shared/types.js";
import { detectExecutionBackends } from "./execution-backend.js";
import { SandboxEgressProxy } from "./sandbox-egress-proxy.js";
import { writeAtomicSecure } from "./state-files.js";

export const OS_SANDBOX_BRIDGE_TITLE = "__PI_STUDIO_OS_SANDBOX_V1__";

export const DEFAULT_SANDBOX_ALLOWED_DOMAINS: readonly string[] = [
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
  "gitlab.com",
  "bitbucket.org",
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "static.crates.io",
  "index.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "repo.maven.apache.org",
  "rubygems.org",
  "packagist.org",
  "deno.land",
  "jsr.io"
];

export interface OsSandboxProbeResult {
  engine: OsSandboxEngine;
  engineLabel: string;
  supported: boolean;
  available: boolean;
  detail: string;
  installHint?: string;
  dockerAvailable: boolean;
  bwrapPath?: string;
}

const VALID_NETWORK_MODES = new Set<OsSandboxNetworkMode>(["allowlist", "loopback-only", "unrestricted"]);
const DOMAIN_ENTRY_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function sanitizeDomainList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (!clean || clean.length > 253 || !DOMAIN_ENTRY_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 200) break;
  }
  return out;
}

export function sanitizeExtraWritablePaths(raw: unknown, agentDirOverride?: string): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const home = resolve(homedir());
  const agentDir = resolve(resolveAgentDir(agentDirOverride));
  const forbiddenDirs = [
    join(home, ".ssh"),
    join(home, ".aws"),
    join(home, ".gnupg"),
    join(home, ".kube"),
    agentDir
  ].map((d) => resolve(d));

  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.includes("\0") || trimmed.includes("\n") || trimmed.includes("\r")) continue;
    const expanded = trimmed.startsWith("~/") ? join(home, trimmed.slice(2)) : trimmed;
    if (!isAbsolute(expanded)) continue;
    const normalized = resolve(expanded);
    if (normalized === "/" || parse(normalized).root === normalized || normalized === home || seen.has(normalized)) continue;
    if (forbiddenDirs.some((forb) => isPathInsideDir(forb, normalized) || isPathInsideDir(normalized, forb))) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= 32) break;
  }
  return out;
}

let cachedProbe: OsSandboxProbeResult | null = null;

export function resetOsSandboxProbeCache(): void {
  cachedProbe = null;
}

export function probeOsSandboxEngine(platform: NodeJS.Platform = process.platform): OsSandboxProbeResult {
  if (platform === process.platform && cachedProbe) return cachedProbe;

  const dockerAvailable = detectExecutionBackends("host").some((b) => b.id === "docker" && b.available);

  let result: OsSandboxProbeResult;
  if (platform === "darwin") {
    const seatbeltBin = "/usr/bin/sandbox-exec";
    let works = false;
    if (existsSync(seatbeltBin)) {
      try {
        const dry = spawnSync(seatbeltBin, ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
          stdio: "ignore",
          timeout: 2000
        });
        works = !dry.error && dry.status === 0;
      } catch {
        works = false;
      }
    }
    result = works
      ? {
          engine: "seatbelt",
          engineLabel: "macOS Seatbelt (sandbox-exec)",
          supported: true,
          available: true,
          detail: "使用 macOS 内核级 Seatbelt 强制隔离工作区外写入、敏感凭据读取与非白名单出网（零容器依赖）。",
          dockerAvailable
        }
      : {
          engine: "host",
          engineLabel: "Host + Shell AST",
          supported: false,
          available: false,
          detail: "当前 macOS 环境无法调用 /usr/bin/sandbox-exec，自动回退至 Shell AST 权限守卫。",
          dockerAvailable
        };
  } else if (platform === "linux") {
    const bwrapPath = resolveCommandOnPath("bwrap");
    let works = false;
    if (bwrapPath) {
      try {
        const dry = spawnSync(bwrapPath, ["--ro-bind", "/", "/", "--", "/bin/true"], {
          stdio: "ignore",
          timeout: 2000
        });
        works = !dry.error && dry.status === 0;
      } catch {
        works = false;
      }
    }
    result = works
      ? {
          engine: "bwrap",
          engineLabel: "Linux Bubblewrap (bwrap)",
          supported: true,
          available: true,
          detail: "使用 Linux 用户命名空间 Bubblewrap 隔离文件系统写入与敏感凭据目录，配合域名白名单代理控制出网。",
          dockerAvailable,
          bwrapPath: bwrapPath ?? "bwrap"
        }
      : {
          engine: "host",
          engineLabel: "Host + Shell AST",
          supported: false,
          available: false,
          detail: bwrapPath
            ? "检测到 bwrap 但当前环境禁用非特权用户命名空间，自动回退至 Shell AST 权限守卫。"
            : "未检测到 bubblewrap (bwrap)，自动回退至 Shell AST 权限守卫。",
          installHint: "sudo apt install bubblewrap  # 或 dnf install bubblewrap",
          dockerAvailable
        };
  } else {
    result = {
      engine: "host",
      engineLabel: "Host + Shell AST (Windows)",
      supported: false,
      available: false,
      detail: dockerAvailable
        ? "Windows 原生不支持 Seatbelt/bwrap，当前由 Shell AST 守卫与受管进程树保护（已检测到本机 Docker 可供后续容器沙箱扩展）。"
        : "Windows 原生不支持 Seatbelt/bwrap，当前由 Shell AST 守卫与受管进程树保护（在 WSL2 内运行可自动启用 Bubblewrap）。",
      dockerAvailable
    };
  }

  if (platform === process.platform) cachedProbe = result;
  return result;
}

export function getSandboxSettingsPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "sandbox.json");
}

export function defaultOsSandboxSettings(probe = probeOsSandboxEngine()): OsSandboxSettings {
  return {
    enabled: probe.available,
    networkMode: "allowlist",
    allowedDomains: [...DEFAULT_SANDBOX_ALLOWED_DOMAINS],
    extraWritablePaths: [],
    sandboxInFullMode: false
  };
}

export function readProjectSandboxDomains(projectCwd?: string): string[] {
  if (!projectCwd) return [];
  const filePath = join(projectCwd, ".pi", "sandbox.json");
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    return sanitizeDomainList(parsed.allowedDomains);
  } catch {
    return [];
  }
}

export function readOsSandboxSettings(agentDirOverride?: string): OsSandboxSettings {
  const probe = probeOsSandboxEngine();
  const defaults = defaultOsSandboxSettings(probe);
  const filePath = getSandboxSettingsPath(agentDirOverride);
  if (!existsSync(filePath)) return defaults;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const networkMode: OsSandboxNetworkMode =
      typeof parsed.networkMode === "string" && VALID_NETWORK_MODES.has(parsed.networkMode as OsSandboxNetworkMode)
        ? (parsed.networkMode as OsSandboxNetworkMode)
        : defaults.networkMode;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : defaults.enabled,
      networkMode,
      allowedDomains: Array.isArray(parsed.allowedDomains)
        ? sanitizeDomainList(parsed.allowedDomains)
        : defaults.allowedDomains,
      extraWritablePaths: sanitizeExtraWritablePaths(parsed.extraWritablePaths, agentDirOverride),
      sandboxInFullMode: typeof parsed.sandboxInFullMode === "boolean" ? parsed.sandboxInFullMode : false
    };
  } catch {
    return defaults;
  }
}

export function saveOsSandboxSettings(
  patch: Partial<OsSandboxSettings>,
  agentDirOverride?: string
): OsSandboxSettings {
  const current = readOsSandboxSettings(agentDirOverride);
  const next: OsSandboxSettings = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    networkMode:
      typeof patch.networkMode === "string" && VALID_NETWORK_MODES.has(patch.networkMode)
        ? patch.networkMode
        : current.networkMode,
    allowedDomains: Array.isArray(patch.allowedDomains)
      ? sanitizeDomainList(patch.allowedDomains)
      : current.allowedDomains,
    extraWritablePaths: Array.isArray(patch.extraWritablePaths)
      ? sanitizeExtraWritablePaths(patch.extraWritablePaths, agentDirOverride)
      : current.extraWritablePaths,
    sandboxInFullMode:
      typeof patch.sandboxInFullMode === "boolean" ? patch.sandboxInFullMode : current.sandboxInFullMode
  };
  const filePath = getSandboxSettingsPath(agentDirOverride);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeAtomicSecure(filePath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function canonicalizeIfExists(p: string): string {
  try {
    return realpathSync.native ? realpathSync.native(p) : realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function escapeSeatbeltString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function canonicalizePosixPath(p: string): string {
  if (process.platform === "win32") {
    return posix.resolve(p.replace(/\\/g, "/"));
  }
  return canonicalizeIfExists(p);
}

function defaultDeniedCredentialPaths(homeDir: string, agentDir: string): { dirs: string[]; files: string[] } {
  const joiner = process.platform === "win32" ? posix.join : join;
  const h = process.platform === "win32" ? homeDir.replace(/\\/g, "/") : homeDir;
  const a = process.platform === "win32" ? agentDir.replace(/\\/g, "/") : agentDir;
  const dirs = [
    joiner(h, ".ssh"),
    joiner(h, ".aws"),
    joiner(h, ".gnupg"),
    joiner(h, ".kube")
  ];
  const files = [
    joiner(a, "auth.json"),
    joiner(a, "mcp-auth.json"),
    joiner(h, ".netrc")
  ];
  return { dirs, files };
}

export interface SeatbeltProfileOptions {
  writableDirs: readonly string[];
  networkMode: OsSandboxNetworkMode;
  homeDir?: string;
  agentDir?: string;
  extraDeniedReadPaths?: readonly string[];
}

/**
 * Generates a macOS Seatbelt (SBPL) profile enforcing:
 * 1. Writes restricted strictly to authorized workspaces, temp dirs, `/dev`, and explicit writable paths.
 * 2. Sensitive credential directories (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, Pi auth files) denied on read.
 * 3. Outbound network restricted to localhost/loopback + unix sockets unless `networkMode === "unrestricted"`.
 */
export function buildSeatbeltProfile(options: SeatbeltProfileOptions): string {
  const home = options.homeDir ?? homedir();
  const agentDir = options.agentDir ?? resolveAgentDir();
  const resolvePosix = (p: string) => (process.platform === "win32" ? posix.resolve(p.replace(/\\/g, "/")) : resolve(p));
  const writableSet = new Set<string>(["/dev", "/private/tmp", "/tmp"]);
  if (process.platform !== "win32") {
    const sysTmp = canonicalizeIfExists(tmpdir());
    writableSet.add(sysTmp);
    if (sysTmp !== tmpdir()) writableSet.add(resolve(tmpdir()));
  }

  for (const dir of options.writableDirs) {
    if (!dir) continue;
    writableSet.add(resolvePosix(dir));
    writableSet.add(canonicalizePosixPath(dir));
  }

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)"
  ];

  const writeRules = Array.from(writableSet)
    .filter((p) => p && !p.includes("\0") && !p.includes("\n"))
    .map((p) => `(subpath "${escapeSeatbeltString(p)}")`);
  if (writeRules.length > 0) {
    lines.push(`(allow file-write* ${writeRules.join(" ")})`);
  }

  const denied = defaultDeniedCredentialPaths(home, agentDir);
  for (const d of denied.dirs) {
    const resolved = resolvePosix(d);
    const canon = canonicalizePosixPath(d);
    lines.push(`(deny file-read* (subpath "${escapeSeatbeltString(resolved)}"))`);
    if (canon !== resolved) {
      lines.push(`(deny file-read* (subpath "${escapeSeatbeltString(canon)}"))`);
    }
  }
  for (const f of [...denied.files, ...(options.extraDeniedReadPaths ?? [])]) {
    if (!f || f.includes("\0") || f.includes("\n")) continue;
    const resolved = resolvePosix(f);
    const canon = canonicalizePosixPath(f);
    lines.push(`(deny file-read* (literal "${escapeSeatbeltString(resolved)}"))`);
    if (canon !== resolved) {
      lines.push(`(deny file-read* (literal "${escapeSeatbeltString(canon)}"))`);
    }
  }

  if (options.networkMode !== "unrestricted") {
    lines.push("(deny network-outbound)");
    lines.push('(allow network-outbound (remote ip "localhost:*") (remote unix-socket))');
  }

  return `${lines.join("\n")}\n`;
}

export interface BwrapArgsOptions {
  writableDirs: readonly string[];
  cwd: string;
  networkMode: OsSandboxNetworkMode;
  command: string;
  homeDir?: string;
  agentDir?: string;
}

/**
 * Generates Linux `bubblewrap` (`bwrap`) CLI arguments enforcing read-only host mounts,
 * writable workspace/temp binds, masked credential directories, and optional `--unshare-net`.
 */
export function buildBwrapArgs(options: BwrapArgsOptions): string[] {
  const home = options.homeDir ?? homedir();
  const agentDir = options.agentDir ?? resolveAgentDir();
  const args: string[] = [
    "--die-with-parent",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc"
  ];

  const writableSet = new Set<string>();
  const sysTmp = canonicalizeIfExists(tmpdir());
  // Only bind the active tmpdir (never all of `/tmp` when TMPDIR points at an isolated subdir,
  // so sibling directories under `/tmp` such as CI temp HOME directories stay strictly read-only).
  if (existsSync(sysTmp)) {
    writableSet.add(sysTmp);
  } else if (existsSync("/tmp")) {
    writableSet.add("/tmp");
  }
  for (const dir of options.writableDirs) {
    if (!dir) continue;
    const canon = canonicalizePosixPath(dir);
    if (existsSync(canon)) writableSet.add(canon);
  }
  for (const w of writableSet) {
    args.push("--bind", w, w);
  }

  const denied = defaultDeniedCredentialPaths(home, agentDir);
  for (const d of denied.dirs) {
    const canon = canonicalizePosixPath(d);
    if (existsSync(canon)) {
      args.push("--tmpfs", canon);
    }
  }
  for (const f of denied.files) {
    const canon = canonicalizePosixPath(f);
    if (existsSync(canon)) {
      args.push("--ro-bind", "/dev/null", canon);
    }
  }

  if (options.networkMode === "loopback-only") {
    args.push("--unshare-net");
  }

  args.push("--chdir", canonicalizePosixPath(options.cwd));
  args.push("--", "/bin/sh", "-c", options.command);
  return args;
}

export interface PreparedSandboxedCommand {
  sandboxed: boolean;
  engine: OsSandboxEngine;
  networkMode: OsSandboxNetworkMode;
  spawnFile: string;
  spawnArgs: string[];
  envPatch: Record<string, string>;
  profileId?: string;
}

export interface OsSandboxBridgeRequest {
  op: "prepare" | "finish" | "allow_domain";
  command?: string;
  cwd?: string;
  profileId?: string;
  bypassOnce?: boolean;
  domain?: string;
}

export interface OsSandboxBridgeResponse {
  ok: boolean;
  sandboxed?: boolean;
  engine?: OsSandboxEngine;
  networkMode?: OsSandboxNetworkMode;
  spawnFile?: string;
  spawnArgs?: string[];
  envPatch?: Record<string, string>;
  profileId?: string;
  blockedDomains?: string[];
  error?: string;
}

interface ActiveProfileRecord {
  profilePath?: string;
  proxyToken?: string;
}

/**
 * Daemon-level OS Sandbox manager:
 * - Hosts a single loopback `SandboxEgressProxy` for domain-allowlist enforcement.
 * - Tracks per-session sandbox toggles and dynamically added session domains.
 * - Wraps both Pi `bash` tool executions (via `os-sandbox.mjs` bridge) and `BgProcessManager` commands.
 */
export class OsSandboxManager {
  private readonly agentDirOverride?: string;
  private readonly proxy = new SandboxEgressProxy();
  private readonly sessionOverrides = new Map<string, "on" | "off">();
  private readonly sessionAllowedDomains = new Map<string, Set<string>>();
  private readonly activeProfiles = new Map<string, ActiveProfileRecord>();
  private readonly profileDir: string;

  constructor(options?: { agentDirOverride?: string }) {
    this.agentDirOverride = options?.agentDirOverride;
    this.profileDir = join(tmpdir(), `pi-studio-sb-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  }

  getOverview(projectCwd?: string, projectTrusted?: boolean): OsSandboxOverviewPayload {
    const probe = probeOsSandboxEngine();
    const settings = readOsSandboxSettings(this.agentDirOverride);
    const projectAllowedDomains = readProjectSandboxDomains(projectCwd);
    return {
      settings,
      engine: probe.engine,
      engineLabel: probe.engineLabel,
      supported: probe.supported,
      available: probe.available,
      detail: probe.detail,
      ...(probe.installHint ? { installHint: probe.installHint } : {}),
      dockerAvailable: probe.dockerAvailable,
      ...(this.proxy.getPort() ? { proxyPort: this.proxy.getPort() } : {}),
      defaultAllowedDomains: [...DEFAULT_SANDBOX_ALLOWED_DOMAINS],
      ...(projectAllowedDomains.length > 0 ? { projectAllowedDomains } : {}),
      ...(projectTrusted !== undefined ? { projectTrusted } : {})
    };
  }

  setSessionOverride(sessionKey: string, override: "on" | "off" | "default"): void {
    if (override === "default") {
      this.sessionOverrides.delete(sessionKey);
    } else {
      this.sessionOverrides.set(sessionKey, override);
    }
  }

  addSessionAllowedDomain(sessionKey: string, rawDomain: string): string | null {
    const [clean] = sanitizeDomainList([rawDomain]);
    if (!clean) return null;
    let set = this.sessionAllowedDomains.get(sessionKey);
    if (!set) {
      set = new Set();
      this.sessionAllowedDomains.set(sessionKey, set);
    }
    if (set.size < 64) set.add(clean);
    return clean;
  }

  getSessionAllowedDomains(sessionKey: string): string[] {
    return Array.from(this.sessionAllowedDomains.get(sessionKey) ?? []);
  }

  isEffectiveForSession(sessionKey: string, permissionMode?: SessionPermissionMode): boolean {
    const probe = probeOsSandboxEngine();
    if (!probe.available) return false;
    const override = this.sessionOverrides.get(sessionKey);
    if (override === "on") return true;
    if (override === "off") return false;
    const settings = readOsSandboxSettings(this.agentDirOverride);
    if (!settings.enabled) return false;
    if (permissionMode === "standard" && !settings.sandboxInFullMode) return false;
    return true;
  }

  getSessionState(sessionKey: string, permissionMode?: SessionPermissionMode): SessionOsSandboxState {
    const probe = probeOsSandboxEngine();
    const settings = readOsSandboxSettings(this.agentDirOverride);
    const override = this.sessionOverrides.get(sessionKey);
    return {
      active: this.isEffectiveForSession(sessionKey, permissionMode),
      supported: probe.available,
      engine: probe.engine,
      engineLabel: probe.engineLabel,
      networkMode: settings.networkMode,
      ...(override ? { sessionOverride: override } : {}),
      sessionAllowedDomains: this.getSessionAllowedDomains(sessionKey)
    };
  }

  private effectiveAllowedDomains(
    sessionKey: string,
    settings: OsSandboxSettings,
    projectCwd?: string,
    projectTrusted?: boolean
  ): string[] {
    const merged = new Set<string>(settings.allowedDomains);
    if (projectTrusted && projectCwd) {
      for (const d of readProjectSandboxDomains(projectCwd)) merged.add(d);
    }
    for (const d of this.sessionAllowedDomains.get(sessionKey) ?? []) merged.add(d);
    return Array.from(merged);
  }

  async prepareCommand(params: {
    sessionKey: string;
    command: string;
    cwd: string;
    authorizedRoots: readonly string[];
    permissionMode?: SessionPermissionMode;
    projectTrusted?: boolean;
    bypassOnce?: boolean;
  }): Promise<PreparedSandboxedCommand> {
    const probe = probeOsSandboxEngine();
    const settings = readOsSandboxSettings(this.agentDirOverride);
    const shouldSandbox =
      !params.bypassOnce && this.isEffectiveForSession(params.sessionKey, params.permissionMode);

    if (!shouldSandbox || !probe.available) {
      return {
        sandboxed: false,
        engine: "host",
        networkMode: settings.networkMode,
        spawnFile: process.platform === "win32" ? process.env.COMSPEC || "cmd.exe" : "/bin/sh",
        spawnArgs: process.platform === "win32" ? ["/d", "/s", "/c", params.command] : ["-c", params.command],
        envPatch: {}
      };
    }

    const writableDirs = [
      ...params.authorizedRoots,
      params.cwd,
      ...settings.extraWritablePaths
    ];

    const profileId = crypto.randomUUID();
    const envPatch: Record<string, string> = {};
    let proxyToken: string | undefined;

    if (settings.networkMode !== "unrestricted") {
      const port = await this.proxy.ensureStarted();
      proxyToken = `s_${crypto.randomBytes(8).toString("hex")}`;
      this.proxy.registerToken(proxyToken, {
        networkMode: settings.networkMode,
        allowedDomains: this.effectiveAllowedDomains(
          params.sessionKey,
          settings,
          params.cwd,
          params.projectTrusted
        )
      });
      const proxyUrl = `http://${proxyToken}@127.0.0.1:${port}`;
      envPatch.HTTP_PROXY = proxyUrl;
      envPatch.HTTPS_PROXY = proxyUrl;
      envPatch.ALL_PROXY = proxyUrl;
      envPatch.http_proxy = proxyUrl;
      envPatch.https_proxy = proxyUrl;
      envPatch.all_proxy = proxyUrl;
      envPatch.NO_PROXY = "localhost,127.0.0.1,::1";
      envPatch.no_proxy = "localhost,127.0.0.1,::1";
    }

    if (probe.engine === "seatbelt") {
      mkdirSync(this.profileDir, { recursive: true, mode: 0o700 });
      const profilePath = join(this.profileDir, `${profileId}.sb`);
      const profileText = buildSeatbeltProfile({
        writableDirs,
        networkMode: settings.networkMode,
        agentDir: resolveAgentDir(this.agentDirOverride)
      });
      writeFileSync(profilePath, profileText, { encoding: "utf8", mode: 0o600 });
      this.activeProfiles.set(profileId, { profilePath, proxyToken });
      return {
        sandboxed: true,
        engine: "seatbelt",
        networkMode: settings.networkMode,
        spawnFile: "/usr/bin/sandbox-exec",
        spawnArgs: ["-f", profilePath, "/bin/sh", "-c", params.command],
        envPatch,
        profileId
      };
    }

    // Linux Bubblewrap (`bwrap`)
    const bwrapArgs = buildBwrapArgs({
      writableDirs,
      cwd: params.cwd,
      networkMode: settings.networkMode,
      command: params.command,
      agentDir: resolveAgentDir(this.agentDirOverride)
    });
    this.activeProfiles.set(profileId, { proxyToken });
    return {
      sandboxed: true,
      engine: "bwrap",
      networkMode: settings.networkMode,
      spawnFile: probe.bwrapPath || "bwrap",
      spawnArgs: bwrapArgs,
      envPatch,
      profileId
    };
  }

  finishCommand(profileId: string | undefined): { blockedDomains: string[] } {
    if (!profileId) return { blockedDomains: [] };
    const rec = this.activeProfiles.get(profileId);
    this.activeProfiles.delete(profileId);
    if (!rec) return { blockedDomains: [] };
    if (rec.profilePath) {
      try { unlinkSync(rec.profilePath); } catch {}
    }
    const blockedDomains = rec.proxyToken ? this.proxy.drainBlockedDomains(rec.proxyToken) : [];
    return { blockedDomains };
  }

  async handleBridgeRequest(
    req: OsSandboxBridgeRequest,
    context: {
      sessionKey: string;
      cwd: string;
      authorizedRoots: readonly string[];
      permissionMode?: SessionPermissionMode;
      projectTrusted?: boolean;
    }
  ): Promise<OsSandboxBridgeResponse> {
    try {
      if (req.op === "prepare") {
        const command = typeof req.command === "string" ? req.command : "";
        if (!command.trim()) return { ok: false, error: "命令不能为空。" };
        // Only honor client-supplied cwd when strictly confined inside authorizedRoots.
        let effectiveCwd = context.cwd;
        if (typeof req.cwd === "string" && req.cwd.trim()) {
          const candCanon = canonicalizeIfExists(req.cwd.trim());
          const allowed = context.authorizedRoots.some((root) =>
            isPathInsideDir(canonicalizeIfExists(root), candCanon)
          );
          if (allowed) effectiveCwd = candCanon;
        }
        const prepared = await this.prepareCommand({
          sessionKey: context.sessionKey,
          command,
          cwd: effectiveCwd,
          authorizedRoots: context.authorizedRoots,
          permissionMode: context.permissionMode,
          projectTrusted: context.projectTrusted,
          bypassOnce: Boolean(req.bypassOnce)
        });
        return { ok: true, ...prepared };
      }

      if (req.op === "finish") {
        const { blockedDomains } = this.finishCommand(req.profileId);
        return { ok: true, blockedDomains };
      }

      if (req.op === "allow_domain") {
        const added = this.addSessionAllowedDomain(context.sessionKey, String(req.domain ?? ""));
        if (!added) return { ok: false, error: "无效的域名格式。" };
        return { ok: true };
      }

      return { ok: false, error: `不支持的沙箱桥接操作：${String(req.op)}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  cleanupSession(sessionKey: string): void {
    this.sessionOverrides.delete(sessionKey);
    this.sessionAllowedDomains.delete(sessionKey);
  }

  async shutdownAll(): Promise<void> {
    for (const id of Array.from(this.activeProfiles.keys())) {
      this.finishCommand(id);
    }
    this.sessionOverrides.clear();
    this.sessionAllowedDomains.clear();
    try {
      if (existsSync(this.profileDir)) {
        rmSync(this.profileDir, { recursive: true, force: true });
      }
    } catch {}
    await this.proxy.close().catch(() => {});
  }
}
