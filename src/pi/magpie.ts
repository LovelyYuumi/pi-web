import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync
} from "node:fs";
import { request as httpRequest } from "node:http";
import https from "node:https";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type {
  CustomProviderModelInput,
  MagpieActionKind,
  MagpieInstallState,
  MagpieModelPreview,
  MagpieQoderLoginState,
  MagpieQoderSite,
  MagpieStatusInfo,
  ProviderQuotaWindow
} from "../shared/types.js";
import { renameAtomicWithRetry } from "../server/state-files.js";
import { resolveAgentDir } from "./discovery.js";
import { createHttpsProxyAgent, resolveOutboundProxyUrl } from "./net-proxy.js";
import {
  addProviderModelsToEnabledScope,
  deleteCustomProvider,
  pruneProviderFromModelSettings,
  readCustomProvidersSafe,
  readPiModelSettings,
  upsertCustomProvider
} from "./settings-store.js";

export const DEFAULT_MAGPIE_GATEWAY_URL = "http://127.0.0.1:3425";
export const MAGPIE_PROVIDER_ID = "magpie";
export const MAGPIE_PI_API_KEY = "magpie-pi";
const MAGPIE_LATEST_FEED_URL = "https://usemagpie.ai/api/latest";
const MAX_REDIRECTS = 5;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const PI_MAGPIE_EXT_RE = /(^|[:/\\])pi-magpie(@[^/\\]*)?(#.*)?$/;
const MAX_HTTP_BYTES = 2 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 3_500;
const QUOTA_TIMEOUT_MS = 5_000;
const PLUGIN_LIST_TIMEOUT_MS = 2_500;
const PLUGIN_INSTALL_TIMEOUT_MS = 180_000;
const PLUGIN_LOGIN_TIMEOUT_MS = 10 * 60_000;
const ANSI_ESCAPE_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const AUTH_URL_RE = /https?:\/\/[^\s"'<>)\]]+/i;

interface ActiveQoderLogin {
  state: MagpieQoderLoginState;
  child?: ChildProcess;
  cancelled: boolean;
  onCancel?: () => void;
}

interface ActiveQoderPluginInstall {
  promise: Promise<void>;
  child?: ChildProcess;
  message: string;
  listeners: Set<(message: string) => void>;
}

interface ActiveMagpieInstall {
  state: MagpieInstallState;
  controller: AbortController;
  child?: ChildProcess;
}

let qoderLoginRuntime: ActiveQoderLogin | null = null;
let qoderPluginInstallRuntime: ActiveQoderPluginInstall | null = null;
let magpieInstallRuntime: ActiveMagpieInstall | null = null;
let qoderPluginCache: { installed: boolean; checkedAt: number } | null = null;

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function invalidateQoderPluginCache(): void {
  qoderPluginCache = null;
}

export function getMagpieQoderLoginState(): MagpieQoderLoginState | undefined {
  return qoderLoginRuntime ? { ...qoderLoginRuntime.state } : undefined;
}

export function getMagpieInstallState(): MagpieInstallState | undefined {
  return magpieInstallRuntime ? { ...magpieInstallRuntime.state } : undefined;
}

export function resolveMagpieReleaseAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const mappedArch = arch === "arm64" ? "arm64" : arch === "x64" ? "amd64" : null;
  if (!mappedArch) return null;
  if (platform === "darwin") return `magpie-darwin-${mappedArch}.zip`;
  if (platform === "win32") return `magpie-windows-${mappedArch}.exe`;
  if (platform === "linux") return `magpie-cli-linux-${mappedArch}`;
  return null;
}

export function canInstallMagpieOnHost(): boolean {
  return resolveMagpieReleaseAssetName() !== null;
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("end", () => resolve(hash.digest("hex").toLowerCase()));
    stream.once("error", reject);
  });
}

async function httpsGetJson(
  urlStr: string,
  signal: AbortSignal,
  timeoutMs = 20_000,
  redirectsLeft = MAX_REDIRECTS
): Promise<unknown> {
  const target = new URL(urlStr);
  if (target.protocol !== "https:") throw new Error(`拒绝非 HTTPS 地址：${target.protocol}`);
  const proxy = await resolveOutboundProxyUrl(target);
  const agent = proxy ? createHttpsProxyAgent(new URL(proxy), target.hostname) : undefined;
  return new Promise<unknown>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("已取消下载"));
      return;
    }
    const req = https.get(
      target,
      { agent, timeout: timeoutMs, headers: { Accept: "application/json", "User-Agent": "pi-web" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error("重定向次数过多"));
            return;
          }
          const next = new URL(res.headers.location, target).toString();
          httpsGetJson(next, signal, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`获取 Magpie 版本信息失败：HTTP ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_HTTP_BYTES) {
            req.destroy(new Error("版本清单体积超出上限"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(new Error("无法解析 Magpie 版本清单"));
          }
        });
        res.once("error", reject);
      }
    );
    const onAbort = () => req.destroy(new Error("已取消下载"));
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("timeout", () => req.destroy(new Error("获取 Magpie 版本信息超时")));
    req.on("error", reject);
    req.on("close", () => signal.removeEventListener("abort", onAbort));
  });
}

async function httpsDownloadWithProgress(
  urlStr: string,
  destination: string,
  expectedSize: number | undefined,
  signal: AbortSignal,
  onProgress: (percent: number | undefined) => void,
  redirectsLeft = MAX_REDIRECTS
): Promise<void> {
  const target = new URL(urlStr);
  if (target.protocol !== "https:") throw new Error(`拒绝非 HTTPS 下载地址：${target.protocol}`);
  const proxy = await resolveOutboundProxyUrl(target);
  const agent = proxy ? createHttpsProxyAgent(new URL(proxy), target.hostname) : undefined;
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("已取消下载"));
      return;
    }
    const req = https.get(
      target,
      { agent, timeout: 60_000, headers: { "User-Agent": "pi-web" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error("下载重定向次数过多"));
            return;
          }
          const next = new URL(res.headers.location, target).toString();
          httpsDownloadWithProgress(next, destination, expectedSize, signal, onProgress, redirectsLeft - 1).then(
            resolve,
            reject
          );
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`下载 Magpie 失败：HTTP ${status}`));
          return;
        }
        const headerLen = Number(res.headers["content-length"]);
        const total = Number.isFinite(headerLen) && headerLen > 0 ? headerLen : expectedSize;
        let received = 0;
        let lastReported = -1;
        const out = createWriteStream(destination);
        res.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (total && total > 0) {
            const pct = Math.max(0, Math.min(99, Math.round((received / total) * 100)));
            if (pct !== lastReported) {
              lastReported = pct;
              onProgress(pct);
            }
          }
        });
        res.pipe(out);
        out.once("finish", () => {
          onProgress(100);
          out.close((err) => (err ? reject(err) : resolve()));
        });
        out.once("error", reject);
        res.once("error", reject);
      }
    );
    const onAbort = () => req.destroy(new Error("已取消下载"));
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("timeout", () => req.destroy(new Error("下载 Magpie 超时，请检查网络或代理后重试。")));
    req.on("error", reject);
    req.on("close", () => signal.removeEventListener("abort", onAbort));
  });
}

function readQoderPluginFromConfigFile(): boolean | null {
  const configPath =
    process.platform === "win32"
      ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "magpie", "plugins.json")
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "magpie", "plugins.json");
  if (!existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    const rec = asRecord(parsed);
    const plugins = Array.isArray(rec?.plugins) ? rec.plugins : Array.isArray(parsed) ? parsed : null;
    if (!plugins) return null;
    return plugins.some((entry) => {
      const item = asRecord(entry);
      if (!item || item.off === true) return false;
      const spec = typeof item.spec === "string" ? item.spec.toLowerCase() : "";
      const name = typeof item.name === "string" ? item.name.toLowerCase() : "";
      return spec.includes("opencode-qoder-auth") || name === "qoder";
    });
  } catch {
    return null;
  }
}

async function detectQoderPluginInstalled(cliPath?: string): Promise<boolean> {
  if (!cliPath) return false;
  const now = Date.now();
  if (qoderPluginCache && now - qoderPluginCache.checkedAt < 3_000) {
    return qoderPluginCache.installed;
  }
  const fromConfig = readQoderPluginFromConfigFile();
  if (fromConfig !== null) {
    qoderPluginCache = { installed: fromConfig, checkedAt: Date.now() };
    return fromConfig;
  }
  const installed = await new Promise<boolean>((resolve) => {
    let stdout = "";
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const magpieEnv = resolveMagpieSpawnEnv();
    const child = spawn(cliPath, ["plugin", "list", "--json"], {
      stdio: ["ignore", "pipe", "ignore"],
      env: magpieEnv.env,
      shell: false,
      windowsHide: true
    });
    const timer = setTimeout(() => {
      child.kill();
      done(false);
    }, PLUGIN_LIST_TIMEOUT_MS);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 256_000) stdout += chunk.toString("utf8");
    });
    child.once("error", () => done(false));
    child.once("close", (code) => {
      if (code !== 0) {
        done(false);
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as unknown;
        const rec = asRecord(parsed);
        const plugins = Array.isArray(rec?.plugins) ? rec.plugins : Array.isArray(parsed) ? parsed : [];
        const hasQoder = plugins.some((entry) => {
          const item = asRecord(entry);
          if (!item || item.off === true) return false;
          const spec = typeof item.spec === "string" ? item.spec.toLowerCase() : "";
          const name = typeof item.name === "string" ? item.name.toLowerCase() : "";
          return spec.includes("opencode-qoder-auth") || name === "qoder";
        });
        done(hasQoder);
      } catch {
        done(false);
      }
    });
  });
  qoderPluginCache = { installed, checkedAt: Date.now() };
  return installed;
}

interface MagpieRawModel {
  id?: unknown;
  owned_by?: unknown;
  display_name?: unknown;
  magpie_label?: unknown;
  reasoning?: unknown;
  reasoning_levels?: unknown;
  context_window?: unknown;
  context_length?: unknown;
  max_output_tokens?: unknown;
  native_endpoints?: unknown;
  modalities?: unknown;
}

interface MagpieInfoResponse {
  name?: unknown;
  version?: unknown;
  serves?: unknown;
  pid?: unknown;
}

export interface MagpieInstallInfo {
  installed: boolean;
  cliPath?: string;
  appPath?: string;
  canLaunchApp: boolean;
  canInstallPlugin: boolean;
}

export interface MagpieNormalizedQuota {
  balanceText?: string;
  plan?: string;
  windows: ProviderQuotaWindow[];
  qoderQuotaMissing?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes a local loopback Magpie gateway root URL
 * (e.g. `http://127.0.0.1:3425/v1` -> `http://127.0.0.1:3425`).
 * Rejects non-loopback or non-HTTP URLs to prevent SSRF.
 */
export function normalizeMagpieGatewayUrl(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_MAGPIE_GATEWAY_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("请输入合法的本机 Magpie 网关地址（例如 http://127.0.0.1:3425）");
  }
  if (parsed.protocol !== "http:") {
    throw new Error("Magpie 本地网关仅支持本机 http:// 地址");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error("为保障本机安全，Magpie 网关地址仅允许 127.0.0.1、localhost 或 ::1");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Magpie 网关地址不能包含凭据或查询参数");
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
  if (cleanPath && cleanPath !== "/") {
    throw new Error("请填写 Magpie 网关根地址（例如 http://127.0.0.1:3425）");
  }
  return `${parsed.protocol}//${parsed.host}`;
}

/**
 * Detects whether Magpie CLI or desktop app is installed on this machine.
 */
export function detectMagpieInstall(): MagpieInstallInfo {
  const home = homedir();
  const appCandidates: string[] = [];
  const cliCandidates: string[] = [];

  if (process.platform === "darwin") {
    appCandidates.push(
      "/Applications/Magpie.app",
      "/Applications/magpie.app",
      join(home, "Applications", "Magpie.app"),
      join(home, "Applications", "magpie.app")
    );
    cliCandidates.push(
      "/Applications/Magpie.app/Contents/MacOS/magpie",
      "/Applications/magpie.app/Contents/MacOS/magpie",
      join(home, "Applications", "Magpie.app", "Contents", "MacOS", "magpie"),
      join(home, "Applications", "magpie.app", "Contents", "MacOS", "magpie"),
      join(home, ".local", "bin", "magpie"),
      "/opt/homebrew/bin/magpie",
      "/usr/local/bin/magpie"
    );
  } else if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    const winExe = join(localAppData, "magpie", "magpie.exe");
    appCandidates.push(winExe);
    cliCandidates.push(winExe);
  } else {
    cliCandidates.push(join(home, ".local", "bin", "magpie"), "/usr/local/bin/magpie", "/usr/bin/magpie");
  }

  const pathVar = process.env.PATH || "";
  const binNames = process.platform === "win32" ? ["magpie.exe", "magpie.cmd", "magpie"] : ["magpie"];
  for (const dir of pathVar.split(delimiter)) {
    const cleanDir = dir.trim();
    if (!cleanDir) continue;
    for (const name of binNames) {
      cliCandidates.push(join(cleanDir, name));
    }
  }

  const appPath = appCandidates.find((p) => existsSync(p));
  const cliPath = cliCandidates.find((p) => existsSync(p) && isExecutableFile(p));
  const installed = Boolean(cliPath || appPath);
  return {
    installed,
    cliPath,
    appPath,
    canLaunchApp: Boolean(appPath || cliPath),
    canInstallPlugin: Boolean(cliPath)
  };
}

/**
 * Checks whether `<agentDir>/settings.json` lists the `pi-magpie` extension in `packages`.
 */
export function hasPiMagpieExtension(agentDirOverride?: string): boolean {
  const settingsPath = join(resolveAgentDir(agentDirOverride), "settings.json");
  if (!existsSync(settingsPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    const pkgs = parsed.packages;
    if (!Array.isArray(pkgs)) return false;
    return pkgs.some((entry) => {
      if (typeof entry === "string") return PI_MAGPIE_EXT_RE.test(entry.trim());
      const rec = asRecord(entry);
      const source = typeof rec?.source === "string" ? rec.source.trim() : "";
      return Boolean(source && PI_MAGPIE_EXT_RE.test(source));
    });
  } catch {
    return false;
  }
}

function loopbackGetJson(
  urlStr: string,
  timeoutMs = PROBE_TIMEOUT_MS,
  headers?: Record<string, string>
): Promise<{ status: number; data: unknown }> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return Promise.reject(new Error("仅允许访问本机环回地址"));
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: "application/json",
          ...(headers ?? {})
        }
      },
      (res) => {
        res.on("error", reject);
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_HTTP_BYTES) {
            req.destroy(new Error("Magpie 响应体积超出上限"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data: unknown = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = null;
          }
          resolve({ status: res.statusCode ?? 0, data });
        });
      }
    );
    req.on("error", (err) => reject(err.name === "AbortError" ? new Error("连接本机 Magpie 超时") : err));
    req.end();
  });
}

function isQoderModel(id: string, owner?: string): boolean {
  const lowOwner = (owner ?? "").toLowerCase();
  if (lowOwner === "qoder" || lowOwner === "qoder-cn") return true;
  const lowId = id.toLowerCase();
  return lowId.startsWith("qoder/") || lowId.startsWith("qoder-cn/");
}

function resolveModelProtocol(
  rawEndpoints: unknown,
  gatewayUrl: string
): { api: string; baseUrl?: string; compat?: Record<string, unknown> } {
  const endpoints = Array.isArray(rawEndpoints)
    ? rawEndpoints.filter((x): x is string => typeof x === "string")
    : [];
  if (endpoints.includes("/v1/responses")) {
    return { api: "openai-responses", compat: { supportsStrictMode: true } };
  }
  if (endpoints.includes("/v1/messages")) {
    // Anthropic SDK appends `/v1/messages` itself, so the baseUrl must be the gateway root.
    return { api: "anthropic-messages", baseUrl: gatewayUrl };
  }
  return { api: "openai-completions" };
}

function resolveModelInputs(rawModalities: unknown): Array<"text" | "image"> | undefined {
  const mod = asRecord(rawModalities);
  const input = Array.isArray(mod?.input) ? mod.input : undefined;
  if (!input) return undefined;
  const result: Array<"text" | "image"> = ["text"];
  if (input.some((m) => typeof m === "string" && m.toLowerCase() === "image")) {
    result.push("image");
  }
  return result;
}

/**
 * Converts Magpie `/v1/models` payload entries into Pi `models.json` model definitions
 * plus compact UI preview items.
 */
export function buildMagpieProviderModels(
  payload: unknown,
  gatewayUrl: string
): { models: CustomProviderModelInput[]; preview: MagpieModelPreview[]; qoderModelCount: number } {
  const rec = asRecord(payload);
  const rawList = Array.isArray(rec?.data) ? (rec.data as MagpieRawModel[]) : [];
  const models: CustomProviderModelInput[] = [];
  const preview: MagpieModelPreview[] = [];
  const seen = new Set<string>();
  let qoderModelCount = 0;

  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const owner = typeof item.owned_by === "string" && item.owned_by.trim() ? item.owned_by.trim() : undefined;
    const displayName =
      typeof item.display_name === "string" && item.display_name.trim() ? item.display_name.trim() : undefined;
    const label =
      (typeof item.magpie_label === "string" && item.magpie_label.trim()) ||
      displayName ||
      id;
    const levels = Array.isArray(item.reasoning_levels) ? item.reasoning_levels : [];
    const reasoning = item.reasoning === true || levels.length > 0;
    const contextWindow = positiveInt(item.context_window) ?? positiveInt(item.context_length);
    const maxTokens = positiveInt(item.max_output_tokens);
    const proto = resolveModelProtocol(item.native_endpoints, gatewayUrl);
    const input = resolveModelInputs(item.modalities);

    if (isQoderModel(id, owner)) qoderModelCount += 1;

    const modelEntry: CustomProviderModelInput = {
      id,
      name: label,
      reasoning,
      ...(proto.api !== "openai-completions" ? { api: proto.api } : {}),
      ...(proto.baseUrl ? { baseUrl: proto.baseUrl } : {}),
      ...(proto.compat ? { compat: proto.compat } : {}),
      ...(input ? { input } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {})
    };
    models.push(modelEntry);
    preview.push({
      id,
      name: label,
      ...(displayName ? { displayName } : {}),
      owner,
      api: proto.api,
      reasoning,
      contextWindow
    });
  }

  return { models, preview, qoderModelCount };
}

function getConfiguredMagpie(agentDirOverride?: string): {
  configured: boolean;
  baseUrl?: string;
  modelCount: number;
  modelIds: string[];
} {
  const custom = readCustomProvidersSafe(agentDirOverride).find((p) => p.providerId === MAGPIE_PROVIDER_ID);
  if (!custom) return { configured: false, modelCount: 0, modelIds: [] };
  return {
    configured: true,
    baseUrl: custom.baseUrl || undefined,
    modelCount: custom.models.length,
    modelIds: custom.models.map((m) => m.id)
  };
}

/**
 * Resolves the active local Magpie gateway root URL from explicit override,
 * existing `providers.magpie.baseUrl`, or the default `http://127.0.0.1:3425`.
 */
export function resolveConfiguredMagpieUrl(agentDirOverride?: string, explicitUrl?: string): string {
  if (explicitUrl && explicitUrl.trim()) {
    return normalizeMagpieGatewayUrl(explicitUrl);
  }
  const existing = getConfiguredMagpie(agentDirOverride);
  if (existing.baseUrl) {
    try {
      return normalizeMagpieGatewayUrl(existing.baseUrl);
    } catch {
      // Fall back to default loopback gateway if models.json holds a non-loopback custom URL.
    }
  }
  return DEFAULT_MAGPIE_GATEWAY_URL;
}

/**
 * Inspects local Magpie installation, gateway health, live `/v1/models`, and Pi wiring status.
 */
export async function inspectMagpieStatus(
  agentDirOverride?: string,
  gatewayUrlInput?: string
): Promise<MagpieStatusInfo> {
  const gatewayUrl = resolveConfiguredMagpieUrl(agentDirOverride, gatewayUrlInput);
  const install = detectMagpieInstall();
  const configured = getConfiguredMagpie(agentDirOverride);
  const viaPiMagpieExtension = hasPiMagpieExtension(agentDirOverride);
  const hasEnabledModelsScope = readPiModelSettings(agentDirOverride).enabledModels.length > 0;

  const base: MagpieStatusInfo = {
    gatewayUrl,
    installed: install.installed,
    canInstallApp: canInstallMagpieOnHost(),
    canLaunchApp: install.canLaunchApp,
    canInstallPlugin: install.canInstallPlugin,
    running: false,
    configured: configured.configured || viaPiMagpieExtension,
    configuredBaseUrl: configured.baseUrl,
    configuredModelCount: configured.modelCount,
    configuredModelIds: configured.modelIds,
    hasEnabledModelsScope,
    viaPiMagpieExtension,
    qoderPluginInstalled: false,
    qoderLogin: getMagpieQoderLoginState(),
    installState: getMagpieInstallState(),
    modelCount: 0,
    qoderModelCount: 0,
    hasQoderModels: false,
    models: [],
    modelsPreview: []
  };

  try {
    const infoRes = await loopbackGetJson(`${gatewayUrl}/`);
    const info = asRecord(infoRes.data) as MagpieInfoResponse | undefined;
    if (infoRes.status !== 200 || info?.name !== "magpie") {
      return {
        ...base,
        error: infoRes.status > 0 ? "该端口上的服务不是 Magpie 网关" : undefined
      };
    }

    const version = typeof info.version === "string" ? info.version : undefined;
    const serves = typeof info.serves === "string" ? info.serves : undefined;
    const modelsRes = await loopbackGetJson(`${gatewayUrl}/v1/models`, PROBE_TIMEOUT_MS, {
      Authorization: `Bearer ${MAGPIE_PI_API_KEY}`
    });
    if (modelsRes.status !== 200) {
      return {
        ...base,
        installed: true,
        running: true,
        version,
        serves,
        error: `读取 Magpie 模型列表失败（HTTP ${modelsRes.status}）`
      };
    }

    const parsed = buildMagpieProviderModels(modelsRes.data, gatewayUrl);
    const orderedModels = [
      ...parsed.preview.filter((m) => isQoderModel(m.id, m.owner)),
      ...parsed.preview.filter((m) => !isQoderModel(m.id, m.owner))
    ];
    const hasQoderModels = parsed.qoderModelCount > 0;
    const qoderPluginInstalled = hasQoderModels || (await detectQoderPluginInstalled(install.cliPath));

    return {
      ...base,
      installed: true,
      running: true,
      version,
      serves,
      qoderPluginInstalled,
      qoderLogin: getMagpieQoderLoginState(),
      installState: getMagpieInstallState(),
      modelCount: parsed.models.length,
      qoderModelCount: parsed.qoderModelCount,
      hasQoderModels,
      models: orderedModels,
      modelsPreview: orderedModels.slice(0, 8)
    };
  } catch {
    return base;
  }
}

/**
 * Fetches live models from local Magpie and atomically syncs selected (or all) models
 * into `providers.magpie` in `<agentDir>/models.json`.
 */
export async function syncMagpieToPi(
  agentDirOverride?: string,
  gatewayUrlInput?: string,
  selectedModelIds?: string[],
  addToEnabledModels = true
): Promise<{
  status: MagpieStatusInfo;
  syncedModels: number;
  addedToEnabledModels: number;
  skippedBecauseExtension: boolean;
}> {
  const gatewayUrl = resolveConfiguredMagpieUrl(agentDirOverride, gatewayUrlInput);
  if (hasPiMagpieExtension(agentDirOverride)) {
    const status = await inspectMagpieStatus(agentDirOverride, gatewayUrl);
    return { status, syncedModels: status.modelCount, addedToEnabledModels: 0, skippedBecauseExtension: true };
  }

  const infoRes = await loopbackGetJson(`${gatewayUrl}/`).catch(() => null);
  const info = asRecord(infoRes?.data) as MagpieInfoResponse | undefined;
  if (!infoRes || infoRes.status !== 200 || info?.name !== "magpie") {
    throw new Error("未检测到运行中的本机 Magpie 网关，请先启动 Magpie。");
  }

  const modelsRes = await loopbackGetJson(`${gatewayUrl}/v1/models`, PROBE_TIMEOUT_MS, {
    Authorization: `Bearer ${MAGPIE_PI_API_KEY}`
  });
  if (modelsRes.status !== 200) {
    throw new Error(`无法读取 Magpie 模型列表（HTTP ${modelsRes.status}）`);
  }

  const { models: allModels } = buildMagpieProviderModels(modelsRes.data, gatewayUrl);
  if (allModels.length === 0) {
    throw new Error("Magpie 网关当前没有可用模型，请先在 Magpie 中添加订阅或 Qoder 插件并登录。");
  }

  let models = allModels;
  if (Array.isArray(selectedModelIds)) {
    const wanted = new Set(selectedModelIds.map((id) => id.trim()).filter(Boolean));
    models = allModels.filter((m) => wanted.has(m.id));
    if (models.length === 0) {
      throw new Error("请至少选择一个要同步到 Pi 的模型。");
    }
  }

  const chosenIds = models.map((m) => m.id);
  upsertCustomProvider(
    MAGPIE_PROVIDER_ID,
    {
      name: "Magpie",
      baseUrl: `${gatewayUrl}/v1`,
      api: "openai-completions",
      apiKey: MAGPIE_PI_API_KEY,
      compat: { sendSessionAffinityHeaders: true },
      models
    },
    agentDirOverride
  );
  pruneProviderFromModelSettings(MAGPIE_PROVIDER_ID, new Set(chosenIds), agentDirOverride);
  const addedToEnabledModels = addToEnabledModels
    ? addProviderModelsToEnabledScope(MAGPIE_PROVIDER_ID, chosenIds, agentDirOverride)
    : 0;

  const status = await inspectMagpieStatus(agentDirOverride, gatewayUrl);
  return { status, syncedModels: models.length, addedToEnabledModels, skippedBecauseExtension: false };
}

/**
 * Removes `providers.magpie` from `<agentDir>/models.json` and prunes stale `magpie/*` model settings.
 */
export function disconnectMagpieFromPi(agentDirOverride?: string): void {
  deleteCustomProvider(MAGPIE_PROVIDER_ID, agentDirOverride);
  pruneProviderFromModelSettings(MAGPIE_PROVIDER_ID, undefined, agentDirOverride);
}

function parseQoderPluginInstallStage(chunk: string): string | null {
  const lower = chunk.toLowerCase();
  if (lower.includes("downloading bun")) {
    return "正在下载插件运行环境（Bun）…";
  }
  if (lower.includes("added") && lower.includes("qoder")) {
    return "Qoder 插件安装完成，正在准备登录…";
  }
  return null;
}

function startOrJoinQoderPluginInstall(
  cliPath: string,
  onMessage?: (message: string) => void
): Promise<void> {
  if (qoderPluginInstallRuntime) {
    const active = qoderPluginInstallRuntime;
    if (onMessage) {
      onMessage(active.message);
      active.listeners.add(onMessage);
    }
    return active.promise.finally(() => {
      if (onMessage) active.listeners.delete(onMessage);
    });
  }

  const listeners = new Set<(message: string) => void>();
  if (onMessage) listeners.add(onMessage);

  const active: ActiveQoderPluginInstall = {
    promise: Promise.resolve(),
    message: "正在安装 Magpie Qoder 插件…",
    listeners
  };

  const emitMessage = (msg: string) => {
    if (active.message === msg) return;
    active.message = msg;
    for (const listener of active.listeners) {
      listener(msg);
    }
  };

  active.promise = new Promise<void>((resolve, reject) => {
    const magpieEnv = resolveMagpieSpawnEnv();
    const child = spawn(cliPath, ["plugin", "add", "qoder"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: magpieEnv.env,
      shell: false,
      windowsHide: true
    });
    active.child = child;
    let stderr = "";
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("安装 Qoder 插件超时，请直接在 Magpie → Plugins 中安装。"));
    }, PLUGIN_INSTALL_TIMEOUT_MS);

    const inspectOutput = (buf: Buffer, isErr: boolean) => {
      const text = buf.toString("utf8");
      if (isErr) {
        if (stderr.length < 4096) stderr += text;
      } else if (stdout.length < 4096) {
        stdout += text;
      }
      const nextStage = parseQoderPluginInstallStage(stripAnsi(text));
      if (nextStage) emitMessage(nextStage);
    };

    child.stdout?.on("data", (d: Buffer) => inspectOutput(d, false));
    child.stderr?.on("data", (d: Buffer) => inspectOutput(d, true));
    child.once("error", (err) => {
      clearTimeout(timer);
      if (qoderPluginInstallRuntime === active) qoderPluginInstallRuntime = null;
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (active.child === child) active.child = undefined;
      if (qoderPluginInstallRuntime === active) qoderPluginInstallRuntime = null;
      invalidateQoderPluginCache();
      if (code === 0) {
        resolve();
        return;
      }
      if (/EACCES|EPERM|EROFS|permission denied|access is denied|拒绝访问/i.test(stderr + stdout)) {
        reject(new Error("安装 Qoder 插件时没有写入权限。请检查 Magpie 插件目录及缓存目录，或将 XDG_CACHE_HOME 设为可写的绝对路径后重启 Pi Studio。"));
        return;
      }
      const detail = stripAnsi(stderr || stdout).trim().split(/\r?\n/).pop() || `退出码 ${code}`;
      reject(new Error(`安装 Qoder 插件失败：${detail.slice(0, 160)}`));
    });
  });

  qoderPluginInstallRuntime = active;
  if (onMessage) onMessage(active.message);
  return active.promise.finally(() => {
    if (onMessage) active.listeners.delete(onMessage);
  });
}

async function runQoderPluginInstall(cliPath: string, runtime?: ActiveQoderLogin): Promise<void> {
  const onMessage = runtime
    ? (msg: string) => {
        if (!runtime.cancelled && runtime.state.phase === "installing") {
          runtime.state = { ...runtime.state, message: msg };
        }
      }
    : undefined;
  const installPromise = startOrJoinQoderPluginInstall(cliPath, onMessage);
  if (!runtime) {
    await installPromise;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    runtime.onCancel = () => reject(new Error("已取消 Qoder 登录"));
    installPromise.then(
      () => {
        runtime.onCancel = undefined;
        resolve();
      },
      (err) => {
        runtime.onCancel = undefined;
        reject(err);
      }
    );
  });
}

function prepareQoderPluginInBackground(cliPath: string): { message: string } {
  void (async () => {
    try {
      const installed = await detectQoderPluginInstalled(cliPath);
      if (installed) return;
      await startOrJoinQoderPluginInstall(cliPath);
    } catch {
      // Background pre-warm is best-effort; explicit login will surface any real error.
    }
  })();
  return { message: "正在后台准备 Qoder 插件…" };
}

async function waitForQoderModelsInGateway(
  gatewayUrl: string,
  runtime: ActiveQoderLogin,
  timeoutMs = 12_000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!runtime.cancelled && Date.now() < deadline) {
    const modelsRes = await loopbackGetJson(`${gatewayUrl}/v1/models`, 2_500, {
      Authorization: `Bearer ${MAGPIE_PI_API_KEY}`
    }).catch(() => null);
    if (modelsRes?.status === 200) {
      const parsed = buildMagpieProviderModels(modelsRes.data, gatewayUrl);
      if (parsed.qoderModelCount > 0) {
        return true;
      }
    }
    await sleep(350);
  }
  return false;
}

function startMagpieQoderLoginFlow(
  cliPath: string,
  site: MagpieQoderSite = "qoder",
  gatewayUrlInput?: string
): { message: string } {
  if (
    qoderLoginRuntime &&
    (qoderLoginRuntime.state.phase === "installing" ||
      qoderLoginRuntime.state.phase === "signing_in" ||
      qoderLoginRuntime.state.phase === "syncing")
  ) {
    return { message: "Qoder 登录流程正在进行中，请在浏览器完成授权。" };
  }

  const gatewayUrl = resolveConfiguredMagpieUrl(undefined, gatewayUrlInput);
  const siteLabel = site === "qoder-cn" ? "Qoder CN" : "Qoder";
  const runtime: ActiveQoderLogin = {
    state: {
      phase: "installing",
      site,
      message: "正在检查并准备 Qoder 插件…"
    },
    cancelled: false
  };
  qoderLoginRuntime = runtime;

  void (async () => {
    try {
      const alreadyInstalled = await detectQoderPluginInstalled(cliPath);
      if (runtime.cancelled) {
        runtime.state = { phase: "cancelled", site, message: "已取消 Qoder 登录" };
        return;
      }
      if (!alreadyInstalled) {
        runtime.state = {
          phase: "installing",
          site,
          message: qoderPluginInstallRuntime?.message || "正在安装 Magpie Qoder 插件…"
        };
        await runQoderPluginInstall(cliPath, runtime);
      }
      if (runtime.cancelled) {
        runtime.state = { phase: "cancelled", site, message: "已取消 Qoder 登录" };
        return;
      }

      runtime.state = {
        phase: "signing_in",
        site,
        message: `正在启动 ${siteLabel} 授权，即将打开浏览器…`
      };

      const magpieEnv = resolveMagpieSpawnEnv();
      await new Promise<void>((resolve, reject) => {
        const child = spawn(cliPath, ["plugin", "login", site, "oauth"], {
          stdio: ["pipe", "pipe", "pipe"],
          env: magpieEnv.env,
          shell: false,
          windowsHide: true
        });
        runtime.child = child;
        let outputTail = "";
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("Qoder 登录超时，请重试。"));
        }, PLUGIN_LOGIN_TIMEOUT_MS);

        const inspectChunk = (buf: Buffer) => {
          const clean = stripAnsi(buf.toString("utf8"));
          outputTail = (outputTail + clean).slice(-4096);
          if (!runtime.state.authUrl) {
            const match = AUTH_URL_RE.exec(clean);
            if (match?.[0]) {
              runtime.state = {
                ...runtime.state,
                authUrl: match[0],
                message: `浏览器已打开，请在授权页完成 ${siteLabel} 登录…`
              };
            }
          }
        };

        child.stdout?.on("data", inspectChunk);
        child.stderr?.on("data", inspectChunk);
        child.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.once("close", (code) => {
          clearTimeout(timer);
          if (runtime.child === child) runtime.child = undefined;
          invalidateQoderPluginCache();
          if (runtime.cancelled) {
            resolve();
            return;
          }
          if (code === 0) {
            resolve();
            return;
          }
          const line = outputTail
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .pop();
          reject(new Error(line ? `Qoder 登录失败：${line.slice(0, 160)}` : `Qoder 登录未完成（退出码 ${code}）`));
        });
      });

      if (runtime.cancelled) {
        runtime.state = { phase: "cancelled", site, message: "已取消 Qoder 登录" };
        return;
      }

      runtime.state = {
        phase: "syncing",
        site,
        message: `已登录 ${siteLabel}，正在同步可用模型…`
      };
      const modelsReady = await waitForQoderModelsInGateway(
        gatewayUrl,
        runtime,
        magpieEnv.usedFallback ? 3_500 : 12_000
      );
      if (!modelsReady && !runtime.cancelled && magpieEnv.usedFallback) {
        // An existing Magpie daemon launched before the fallback may still point at the unwritable default cache.
        // Restart it in background with the writable XDG_CACHE_HOME so it can locate Bun and load the Qoder plugin.
        runtime.state = {
          phase: "syncing",
          site,
          message: "正在以可写缓存目录重启 Magpie 网关以加载插件…"
        };
        try {
          const install = detectMagpieInstall();
          await stopRunningMagpieProcess(gatewayUrl);
          if (!runtime.cancelled) {
            await launchInstalledMagpie(install, "background");
            await waitForQoderModelsInGateway(gatewayUrl, runtime, 12_000);
          }
        } catch {
          // Best-effort restart; fall through so user can still refresh or inspect status.
        }
      }

      if (runtime.cancelled) {
        runtime.state = { phase: "cancelled", site, message: "已取消 Qoder 登录" };
        return;
      }
      runtime.state = {
        phase: "completed",
        site,
        message: `${siteLabel} 登录成功，请选择要同步的模型。`
      };
    } catch (err) {
      if (runtime.cancelled) {
        runtime.state = { phase: "cancelled", site, message: "已取消 Qoder 登录" };
        return;
      }
      runtime.state = {
        phase: "failed",
        site,
        error: err instanceof Error ? err.message : "Qoder 登录失败，请重试。"
      };
    }
  })();

  return { message: "正在启动 Qoder 登录，请在弹出的浏览器中完成授权。" };
}

export function cancelMagpieQoderLogin(): { message: string } {
  if (!qoderLoginRuntime) {
    return { message: "当前没有进行中的 Qoder 登录。" };
  }
  qoderLoginRuntime.cancelled = true;
  qoderLoginRuntime.onCancel?.();
  if (qoderLoginRuntime.child && qoderLoginRuntime.child.exitCode === null) {
    qoderLoginRuntime.child.kill();
  }
  qoderLoginRuntime.state = { phase: "cancelled", message: "已取消 Qoder 登录" };
  return { message: "已取消 Qoder 登录。" };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isWritableDir(dir: string): boolean {
  try {
    if (!statSync(dir).isDirectory()) return false;
    accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function canUseMagpieCacheRoot(cacheRoot: string): boolean {
  const magpieDir = join(cacheRoot, "magpie");
  const bunDir = join(magpieDir, "bun");
  if (existsSync(bunDir)) {
    return isWritableDir(bunDir) && isWritableDir(magpieDir);
  }
  if (existsSync(magpieDir)) {
    return isWritableDir(magpieDir);
  }
  if (existsSync(cacheRoot)) {
    return isWritableDir(cacheRoot);
  }
  // Walk up to the nearest existing ancestor so we check whether mkdir -p will succeed.
  let probe = dirname(cacheRoot);
  while (probe && probe !== dirname(probe)) {
    if (existsSync(probe)) return isWritableDir(probe);
    probe = dirname(probe);
  }
  return existsSync(probe) && isWritableDir(probe);
}

export interface MagpieSpawnEnvResult {
  env: NodeJS.ProcessEnv;
  usedFallback: boolean;
  cacheHome?: string;
}

/**
 * Resolves the spawn environment for Magpie CLI / daemon subprocesses.
 * Magpie downloads Bun and plugin runtimes under `$XDG_CACHE_HOME/magpie` (defaulting to `~/.cache/magpie`).
 * On developer Macs where `~/.cache` was previously created by `sudo` (root-owned), `mkdir ~/.cache/magpie`
 * fails with `EACCES: permission denied`. When the default cache location is not writable by the current user,
 * this helper transparently redirects `XDG_CACHE_HOME` to a writable user-owned cache directory.
 */
export function resolveMagpieSpawnEnv(options?: {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  fallbackCandidates?: readonly string[];
}): MagpieSpawnEnvResult {
  const baseEnv: NodeJS.ProcessEnv = { ...(options?.env ?? process.env) };
  const home = options?.home ?? homedir();
  const platform = options?.platform ?? process.platform;

  const configuredCache = typeof baseEnv.XDG_CACHE_HOME === "string" ? baseEnv.XDG_CACHE_HOME.trim() : "";
  const defaultCacheRoot =
    configuredCache && isAbsolute(configuredCache) ? configuredCache : join(home, ".cache");
  // Never let a relative XDG override redirect plugin downloads into the open project.
  if (configuredCache && isAbsolute(configuredCache)) baseEnv.XDG_CACHE_HOME = configuredCache;
  else delete baseEnv.XDG_CACHE_HOME;

  if (canUseMagpieCacheRoot(defaultCacheRoot)) {
    return { env: baseEnv, usedFallback: false };
  }

  const candidates = options?.fallbackCandidates ?? [
    ...(platform === "darwin" ? [join(home, "Library", "Caches")] : []),
    ...(platform === "win32" && baseEnv.LOCALAPPDATA && isAbsolute(baseEnv.LOCALAPPDATA)
      ? [join(baseEnv.LOCALAPPDATA, "Pi Studio", "Cache")] : []),
    join(home, ".pi", "studio", "cache"),
    join(tmpdir(), "pi-studio-cache")
  ];

  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate)) continue;
    try {
      mkdirSync(candidate, { recursive: true });
    } catch {
      continue;
    }
    if (canUseMagpieCacheRoot(candidate)) {
      baseEnv.XDG_CACHE_HOME = candidate;
      return { env: baseEnv, usedFallback: true, cacheHome: candidate };
    }
  }

  return { env: baseEnv, usedFallback: false };
}

async function launchInstalledMagpie(
  install: MagpieInstallInfo,
  mode: "background" | "window" = "window"
): Promise<void> {
  const magpieEnv = resolveMagpieSpawnEnv();
  if (mode === "background") {
    if (process.platform === "darwin") {
      const bundleBin = install.appPath ? join(install.appPath, "Contents", "MacOS", "magpie") : undefined;
      const bin = bundleBin && existsSync(bundleBin) ? bundleBin : install.cliPath;
      if (bin) {
        const child = spawn(bin, ["tray"], {
          detached: true,
          stdio: "ignore",
          env: magpieEnv.env,
          shell: false
        });
        child.unref();
        return;
      }
    }
    if (process.platform === "win32") {
      const bin = install.appPath || install.cliPath;
      if (bin) {
        const child = spawn(bin, ["tray"], {
          detached: true,
          stdio: "ignore",
          env: magpieEnv.env,
          shell: false,
          windowsHide: true
        });
        child.unref();
        return;
      }
    }
    if (install.cliPath) {
      const child = spawn(install.cliPath, ["serve"], {
        detached: true,
        stdio: "ignore",
        env: magpieEnv.env,
        shell: false,
        windowsHide: true
      });
      child.unref();
      return;
    }
  }

  if (process.platform === "darwin" && install.appPath) {
    await new Promise<void>((resolve, reject) => {
      const openArgs =
        magpieEnv.usedFallback && magpieEnv.cacheHome
          ? ["--env", `XDG_CACHE_HOME=${magpieEnv.cacheHome}`, "-a", install.appPath!]
          : ["-a", install.appPath!];
      const child = spawn("open", openArgs, { stdio: "ignore", env: magpieEnv.env, shell: false });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error("无法打开 Magpie 应用"));
      });
    });
    return;
  }
  if (process.platform === "win32" && install.appPath) {
    const child = spawn(install.appPath, [], {
      detached: true,
      stdio: "ignore",
      env: magpieEnv.env,
      shell: false,
      windowsHide: false
    });
    child.unref();
    return;
  }
  if (install.cliPath) {
    const child = spawn(install.cliPath, ["serve"], {
      detached: true,
      stdio: "ignore",
      env: magpieEnv.env,
      shell: false,
      windowsHide: true
    });
    child.unref();
    return;
  }
  throw new Error("未找到可启动的 Magpie 程序");
}

function installMacSymlink(targetBin: string): void {
  const localBin = join(homedir(), ".local", "bin");
  mkdirSync(localBin, { recursive: true });
  const linkPath = join(localBin, "magpie");
  try {
    lstatSync(linkPath);
    rmSync(linkPath, { force: true });
  } catch {
    // link does not exist
  }
  try {
    symlinkSync(targetBin, linkPath);
  } catch {
    // Non-fatal; app bundle binary itself is still directly discovered.
  }
}

function startMagpieInstallFlow(gatewayUrlInput?: string): { message: string } {
  const assetName = resolveMagpieReleaseAssetName();
  if (!assetName) {
    throw new Error("当前系统架构暂不支持一键下载 Magpie，请前往官网手动下载。");
  }
  if (
    magpieInstallRuntime &&
    ["downloading", "verifying", "installing", "starting"].includes(magpieInstallRuntime.state.phase)
  ) {
    return { message: "正在下载安装 Magpie，请稍候…" };
  }

  const controller = new AbortController();
  const runtime: ActiveMagpieInstall = {
    state: {
      phase: "downloading",
      percent: 0,
      message: "正在获取 Magpie 最新官方版本…"
    },
    controller
  };
  magpieInstallRuntime = runtime;
  const gatewayUrl = resolveConfiguredMagpieUrl(undefined, gatewayUrlInput);

  void (async () => {
    const stagingDir = mkdtempSync(join(tmpdir(), "pi-web-magpie-install-"));
    try {
      const feedRaw = await httpsGetJson(MAGPIE_LATEST_FEED_URL, controller.signal);
      const feed = asRecord(feedRaw);
      const version = typeof feed?.version === "string" ? feed.version.trim() : "";
      const assets = asRecord(feed?.assets);
      const asset = asRecord(assets?.[assetName]);
      const primaryUrl = typeof asset?.url === "string" ? asset.url.trim() : "";
      const fallbackUrl = typeof asset?.github === "string" ? asset.github.trim() : "";
      const expectedSha = typeof asset?.sha256 === "string" ? asset.sha256.trim().toLowerCase() : "";
      const expectedSize = typeof asset?.size === "number" && Number.isFinite(asset.size) ? asset.size : undefined;

      if (!primaryUrl || !/^[0-9a-f]{64}$/.test(expectedSha)) {
        throw new Error(`未在 Magpie 官方发布清单中找到当前平台安装包（${assetName}）。`);
      }

      const archivePath = join(stagingDir, assetName);
      runtime.state = {
        phase: "downloading",
        version,
        percent: 0,
        message: version ? `正在下载 Magpie v${version}…` : "正在下载 Magpie…"
      };

      const onProgress = (percent: number | undefined) => {
        if (controller.signal.aborted) return;
        runtime.state = {
          ...runtime.state,
          phase: "downloading",
          percent,
          message:
            percent !== undefined
              ? `正在下载 Magpie${version ? ` v${version}` : ""}（${percent}%）…`
              : `正在下载 Magpie${version ? ` v${version}` : ""}…`
        };
      };

      try {
        await httpsDownloadWithProgress(primaryUrl, archivePath, expectedSize, controller.signal, onProgress);
      } catch (primaryErr) {
        if (controller.signal.aborted || !fallbackUrl || fallbackUrl === primaryUrl) {
          throw primaryErr;
        }
        rmSync(archivePath, { force: true });
        await httpsDownloadWithProgress(fallbackUrl, archivePath, expectedSize, controller.signal, onProgress);
      }

      if (controller.signal.aborted) throw new Error("已取消安装");

      runtime.state = {
        phase: "verifying",
        version,
        percent: 100,
        message: "正在校验安装包 SHA-256 完整性…"
      };
      const actualSha = await sha256File(archivePath);
      if (actualSha !== expectedSha) {
        throw new Error("Magpie 安装包 SHA-256 校验失败，已中止安装。");
      }

      runtime.state = {
        phase: "installing",
        version,
        message: "正在安装 Magpie 到本机…"
      };

      if (process.platform === "darwin") {
        const unzipDir = join(stagingDir, "unzip");
        mkdirSync(unzipDir, { recursive: true });
        await new Promise<void>((resolve, reject) => {
          const child = spawn("ditto", ["-x", "-k", archivePath, unzipDir], {
            stdio: ["ignore", "ignore", "pipe"],
            shell: false
          });
          runtime.child = child;
          let stderr = "";
          child.stderr?.on("data", (d: Buffer) => {
            if (stderr.length < 2048) stderr += d.toString("utf8");
          });
          child.once("error", reject);
          child.once("close", (code) => {
            if (runtime.child === child) runtime.child = undefined;
            if (code === 0) resolve();
            else reject(new Error(`解压 Magpie 失败：${stderr.trim() || `退出码 ${code}`}`));
          });
        });

        const extractedApp = existsSync(join(unzipDir, "magpie.app"))
          ? join(unzipDir, "magpie.app")
          : join(unzipDir, "Magpie.app");
        if (!existsSync(extractedApp)) {
          throw new Error("安装包中未找到 magpie.app。");
        }
        const targetRoot = isWritableDir("/Applications") ? "/Applications" : join(homedir(), "Applications");
        mkdirSync(targetRoot, { recursive: true });
        const destApp = join(targetRoot, "magpie.app");
        rmSync(destApp, { recursive: true, force: true });
        rmSync(join(targetRoot, "Magpie.app"), { recursive: true, force: true });
        renameAtomicWithRetry(extractedApp, destApp);
        installMacSymlink(join(destApp, "Contents", "MacOS", "magpie"));
      } else if (process.platform === "win32") {
        const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
        const destDir = join(localAppData, "magpie");
        mkdirSync(destDir, { recursive: true });
        const destExe = join(destDir, "magpie.exe");
        renameAtomicWithRetry(archivePath, destExe);
      } else {
        const binDir = join(homedir(), ".local", "bin");
        mkdirSync(binDir, { recursive: true });
        const destBin = join(binDir, "magpie");
        chmodSync(archivePath, 0o755);
        renameAtomicWithRetry(archivePath, destBin);
        chmodSync(destBin, 0o755);
      }

      invalidateQoderPluginCache();
      runtime.state = {
        phase: "starting",
        version,
        message: "安装完成，正在启动 Magpie 网关…"
      };

      const installed = detectMagpieInstall();
      await launchInstalledMagpie(installed, "background").catch(() => {});

      for (let i = 0; i < 16; i += 1) {
        if (controller.signal.aborted) break;
        const probe = await loopbackGetJson(`${gatewayUrl}/`, 1000).catch(() => null);
        const info = asRecord(probe?.data) as MagpieInfoResponse | undefined;
        if (probe?.status === 200 && info?.name === "magpie") {
          break;
        }
        await sleep(500);
      }

      if (controller.signal.aborted) {
        runtime.state = { phase: "cancelled", message: "已取消安装 Magpie" };
        return;
      }
      runtime.state = {
        phase: "completed",
        version,
        message: "Magpie 已安装并启动。"
      };
    } catch (err) {
      if (controller.signal.aborted) {
        runtime.state = { phase: "cancelled", message: "已取消安装 Magpie" };
        return;
      }
      runtime.state = {
        phase: "failed",
        error: err instanceof Error ? err.message : "下载安装 Magpie 失败，请重试。"
      };
    } finally {
      rmSync(stagingDir, { recursive: true, force: true });
    }
  })();

  return { message: "开始下载并安装 Magpie…" };
}

export function cancelMagpieInstall(): { message: string } {
  if (!magpieInstallRuntime) {
    return { message: "当前没有进行中的 Magpie 安装。" };
  }
  magpieInstallRuntime.controller.abort();
  if (magpieInstallRuntime.child && magpieInstallRuntime.child.exitCode === null) {
    magpieInstallRuntime.child.kill();
  }
  magpieInstallRuntime.state = { phase: "cancelled", message: "已取消安装 Magpie" };
  return { message: "已取消安装 Magpie。" };
}

async function stopRunningMagpieProcess(gatewayUrl: string): Promise<void> {
  const probe = await loopbackGetJson(`${gatewayUrl}/`, 1500).catch(() => null);
  const info = asRecord(probe?.data) as MagpieInfoResponse | undefined;
  if (!probe || probe.status !== 200 || info?.name !== "magpie") return;
  const pid = typeof info.pid === "number" && Number.isInteger(info.pid) && info.pid > 1 ? info.pid : undefined;

  if (process.platform === "darwin" && (info.serves === "app" || info.serves === "tray")) {
    await new Promise<void>((resolve) => {
      const child = spawn("osascript", ["-e", 'tell application "magpie" to quit'], {
        stdio: "ignore",
        shell: false
      });
      child.once("error", () => resolve());
      child.once("close", () => resolve());
    });
  }

  if (pid && pid !== process.pid) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already exited or not permitted.
    }
  }

  for (let i = 0; i < 12; i += 1) {
    await sleep(300);
    const check = await loopbackGetJson(`${gatewayUrl}/`, 800).catch(() => null);
    if (!check || check.status !== 200) return;
  }
}

/**
 * Cleanly uninstalls Magpie from Pi Studio and this machine:
 * 1. Disconnects `providers.magpie` and prunes stale `magpie/*` entries from Pi settings.
 * 2. Gracefully stops any running local Magpie gateway process.
 * 3. Runs official `magpie uninstall --yes` to restore wired agents and remove Magpie's config/service.
 * 4. Removes installed Magpie app bundle / binary / symlink in standard install locations.
 */
export async function uninstallMagpieFromHost(
  agentDirOverride?: string,
  gatewayUrlInput?: string
): Promise<{ message: string; status: MagpieStatusInfo }> {
  if (
    magpieInstallRuntime &&
    ["downloading", "verifying", "installing", "starting"].includes(magpieInstallRuntime.state.phase)
  ) {
    cancelMagpieInstall();
  }
  if (
    qoderLoginRuntime &&
    (qoderLoginRuntime.state.phase === "installing" ||
      qoderLoginRuntime.state.phase === "signing_in" ||
      qoderLoginRuntime.state.phase === "syncing")
  ) {
    cancelMagpieQoderLogin();
  }
  if (qoderPluginInstallRuntime?.child && qoderPluginInstallRuntime.child.exitCode === null) {
    qoderPluginInstallRuntime.child.kill();
  }
  qoderPluginInstallRuntime = null;

  const gatewayUrl = resolveConfiguredMagpieUrl(agentDirOverride, gatewayUrlInput);
  disconnectMagpieFromPi(agentDirOverride);

  const install = detectMagpieInstall();
  await stopRunningMagpieProcess(gatewayUrl);

  if (install.cliPath && existsSync(install.cliPath)) {
    const magpieEnv = resolveMagpieSpawnEnv();
    await new Promise<void>((resolve) => {
      const child = spawn(install.cliPath!, ["uninstall", "--yes"], {
        stdio: "ignore",
        env: magpieEnv.env,
        shell: false,
        windowsHide: true
      });
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 25_000);
      child.once("error", () => {
        clearTimeout(timer);
        resolve();
      });
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  const home = homedir();
  if (process.platform === "darwin") {
    for (const appPath of [
      "/Applications/magpie.app",
      "/Applications/Magpie.app",
      join(home, "Applications", "magpie.app"),
      join(home, "Applications", "Magpie.app")
    ]) {
      try {
        if (existsSync(appPath)) rmSync(appPath, { recursive: true, force: true });
      } catch {
        // Ignore non-writable system paths if app lives elsewhere.
      }
    }
    const localLink = join(home, ".local", "bin", "magpie");
    try {
      lstatSync(localLink);
      rmSync(localLink, { force: true });
    } catch {
      // No symlink present.
    }
  } else if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    const winDir = join(localAppData, "magpie");
    try {
      if (existsSync(winDir)) rmSync(winDir, { recursive: true, force: true });
    } catch {
      // Ignore locked file errors.
    }
  } else {
    const linuxBin = join(home, ".local", "bin", "magpie");
    try {
      if (existsSync(linuxBin)) rmSync(linuxBin, { force: true });
    } catch {
      // Ignore permission errors.
    }
  }

  invalidateQoderPluginCache();
  qoderLoginRuntime = null;
  magpieInstallRuntime = null;

  const status = await inspectMagpieStatus(agentDirOverride, gatewayUrl);
  return {
    message: status.installed
      ? "已断开 Pi Studio 与 Magpie 的连接；部分系统级路径中的 Magpie 文件需要手动移除。"
      : "已卸载 Magpie 并清理 Pi Studio 中的相关配置。",
    status
  };
}

/**
 * Runs a user-initiated helper action for local Magpie setup & management.
 * Uses `shell: false` strictly against detected local paths or official HTTPS release feeds.
 */
export async function runMagpieAction(
  action: MagpieActionKind,
  gatewayUrlInput?: string,
  options?: { site?: MagpieQoderSite; background?: boolean }
): Promise<{ message: string }> {
  if (action === "cancel_qoder_login") {
    return cancelMagpieQoderLogin();
  }
  if (action === "install_magpie") {
    return startMagpieInstallFlow(gatewayUrlInput);
  }
  if (action === "cancel_magpie_install") {
    return cancelMagpieInstall();
  }

  const install = detectMagpieInstall();
  if (action === "launch") {
    if (!install.appPath && !install.cliPath) {
      throw new Error("未检测到已安装的 Magpie，请先点击一键下载安装。");
    }
    const mode = options?.background ? "background" : "window";
    await launchInstalledMagpie(install, mode);
    return { message: mode === "background" ? "已在后台启动 Magpie 网关。" : "已打开 Magpie 应用。" };
  }

  if (action === "prepare_qoder_plugin") {
    if (!install.cliPath) {
      return { message: "未检测到本机 magpie 命令。" };
    }
    return prepareQoderPluginInBackground(install.cliPath);
  }

  if (action === "install_qoder_plugin") {
    if (!install.cliPath) {
      throw new Error("未检测到本机 magpie 命令，请先安装 Magpie。");
    }
    await runQoderPluginInstall(install.cliPath);
    return { message: "已为 Magpie 安装 Qoder 插件，现在可直接点击「一键登录 Qoder」。" };
  }

  if (action === "login_qoder") {
    if (!install.cliPath) {
      throw new Error("未检测到本机 magpie 命令，请先安装 Magpie。");
    }
    const site: MagpieQoderSite = options?.site === "qoder-cn" ? "qoder-cn" : "qoder";
    return startMagpieQoderLoginFlow(install.cliPath, site, gatewayUrlInput);
  }

  throw new Error("不支持的 Magpie 操作");
}

function clampPercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function configuredMagpieUpstreamProviders(agentDirOverride?: string): Set<string> | undefined {
  const configured = getConfiguredMagpie(agentDirOverride);
  if (!configured.configured || configured.modelIds.length === 0) return undefined;
  const providers = new Set<string>();
  for (const id of configured.modelIds) {
    const slash = id.indexOf("/");
    if (slash > 0) providers.add(id.slice(0, slash).toLowerCase());
  }
  return providers.size > 0 ? providers : undefined;
}

/**
 * Normalizes Magpie `GET /v1/magpie/quotas` response into sanitized `ProviderQuotaWindow[]`.
 * Intentionally strips `user`, `alias`, `seat`, and any account identifiers before reaching the browser.
 * When `allowedProviders` is supplied, only quotas for those upstream providers are included
 * to avoid duplicating native Pi providers (e.g. Codex) that weren't synced through Magpie.
 */
export function normalizeMagpieQuotas(
  payload: unknown,
  allowedProviders?: ReadonlySet<string>
): MagpieNormalizedQuota | null {
  const rec = asRecord(payload);
  const rawItems = Array.isArray(rec?.data) ? rec.data : [];
  const windows: ProviderQuotaWindow[] = [];
  const balanceParts: string[] = [];
  const planSet = new Set<string>();
  const providerCount = new Map<string, number>();
  let sawQoder = false;
  let qoderQuotaMissing = false;

  for (const rawItem of rawItems) {
    const item = asRecord(rawItem);
    if (!item) continue;
    const providerKey = typeof item.provider === "string" && item.provider.trim() ? item.provider.trim() : "gateway";
    if (allowedProviders && allowedProviders.size > 0 && !allowedProviders.has(providerKey.toLowerCase())) {
      continue;
    }
    const isQoder = providerKey.toLowerCase() === "qoder";
    if (isQoder) sawQoder = true;
    if (item.error) {
      if (isQoder) qoderQuotaMissing = true;
      continue;
    }
    const displayName = typeof item.name === "string" && item.name.trim() ? item.name.trim() : providerKey;
    const seq = (providerCount.get(providerKey) ?? 0) + 1;
    providerCount.set(providerKey, seq);
    const groupLabel = seq > 1 ? `${displayName} #${seq}` : displayName;

    if (typeof item.plan === "string" && item.plan.trim()) {
      planSet.add(`${displayName} ${item.plan.trim()}`);
    }
    if (typeof item.balance === "string" && item.balance.trim()) {
      balanceParts.push(`${groupLabel}: ${item.balance.trim()}`);
    }

    const rawWindows = Array.isArray(item.windows) ? item.windows : [];
    const start = windows.length;
    let hasSharedCredits = false;
    for (let i = 0; i < rawWindows.length; i += 1) {
      const win = asRecord(rawWindows[i]);
      if (!win) continue;
      const winName = typeof win.name === "string" && win.name.trim() ? win.name.trim() : `额度 ${i + 1}`;
      const isTextOnly = win.text === true || win.unlimited === true;
      const reportedUsed = clampPercent(win.used);
      const remainingPercent = isTextOnly ? undefined : clampPercent(win.remaining) ??
        (isQoder && reportedUsed !== undefined ? 100 - reportedUsed : undefined);
      const usedPercent = isTextOnly
        ? undefined
        : reportedUsed ?? (remainingPercent !== undefined ? 100 - remainingPercent : undefined);
      const resetAt = typeof win.resetsAt === "string" && win.resetsAt.trim() ? win.resetsAt.trim() : undefined;
      const display = typeof win.display === "string" && win.display.trim() ? win.display.trim() : undefined;
      const detail = win.unlimited === true ? "无限制" : display;
      if (remainingPercent === undefined && !detail) continue;
      if (/shared credits|org(?:anization)? resource package|组织资源包|共享额度/i.test(winName)) {
        hasSharedCredits = true;
      }
      windows.push({
        id: `magpie-${providerKey}-${seq}-${i}`,
        label: `${groupLabel} · ${winName}`,
        group: groupLabel,
        ...(remainingPercent !== undefined ? { remainingPercent } : {}),
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(resetAt ? { resetAt } : {}),
        ...(detail ? { detail } : {})
      });
    }
    // A failed Enterprise lookup can still return the plan or personal add-ons.
    if (isQoder) {
      const enterprise = typeof item.plan === "string" && /enterprise|企业版/i.test(item.plan);
      const hasBalance = typeof item.balance === "string" && item.balance.trim();
      if (enterprise ? !hasSharedCredits : windows.length === start && !hasBalance) qoderQuotaMissing = true;
    }
  }

  if (!sawQoder && allowedProviders?.has("qoder")) qoderQuotaMissing = true;
  if (windows.length === 0 && balanceParts.length === 0 && !qoderQuotaMissing) return null;
  return {
    ...(qoderQuotaMissing ? { qoderQuotaMissing: true } : {}),
    ...(balanceParts.length > 0 ? { balanceText: balanceParts.slice(0, 3).join(" · ") } : {}),
    ...(planSet.size > 0 ? { plan: Array.from(planSet).slice(0, 2).join(" / ") } : {}),
    windows: windows.slice(0, 12)
  };
}

/**
 * Reads cached quotas from local Magpie (`GET /v1/magpie/quotas?kept=1`) without triggering upstream vendor bursts.
 */
export async function readMagpieQuotas(
  agentDirOverride?: string,
  gatewayUrlInput?: string
): Promise<MagpieNormalizedQuota | null> {
  const gatewayUrl = resolveConfiguredMagpieUrl(agentDirOverride, gatewayUrlInput);
  const res = await loopbackGetJson(`${gatewayUrl}/v1/magpie/quotas?kept=1`, QUOTA_TIMEOUT_MS, {
    Authorization: `Bearer ${MAGPIE_PI_API_KEY}`
  });
  if (res.status !== 200) {
    throw new Error(`HTTP ${res.status}`);
  }
  const allowedProviders = configuredMagpieUpstreamProviders(agentDirOverride);
  return normalizeMagpieQuotas(res.data, allowedProviders);
}
