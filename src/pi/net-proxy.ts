import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PROXY_CACHE_TTL_MS = 60_000;

export interface SystemProxyInfo {
  httpProxyUrl?: string;
  httpsProxyUrl?: string;
  exceptions: string[];
}
type DarwinProxyInfo = SystemProxyInfo;

let darwinProxyCache: { expiresAt: number; info: DarwinProxyInfo } | null = null;
let windowsProxyCache: { expiresAt: number; info: SystemProxyInfo } | null = null;

function shouldBypassProxy(hostname: string, extraExceptions: string[] = []): boolean {
  const host = hostname.toLowerCase();
  const rawList = [
    process.env.NO_PROXY || "",
    process.env.no_proxy || "",
    ...extraExceptions
  ]
    .join(",")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const rule of rawList) {
    if (rule === "*") return true;
    // Glob entries such as the WinINET "127.*" form.
    if (rule.includes("*") && !rule.startsWith("*.")) {
      const escaped = rule.replace(/[.+?^$|()[\]{}\\]/g, "\\$&").replaceAll("*", ".*");
      const pattern = new RegExp(`^${escaped}$`);
      if (pattern.test(host)) return true;
      continue;
    }
    const bare = rule.startsWith("*.") ? rule.slice(1) : rule;
    if (bare.startsWith(".")) {
      if (host.endsWith(bare) || host === bare.slice(1)) return true;
    } else if (host === bare || host.endsWith(`.${bare}`)) {
      return true;
    }
  }
  return false;
}

export function parseDarwinScutilProxy(output: string): DarwinProxyInfo {
  const getVal = (key: string): string | undefined => {
    const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, "m").exec(output);
    return m?.[1]?.trim();
  };

  const httpEnabled = getVal("HTTPEnable") === "1";
  const httpHost = getVal("HTTPProxy");
  const httpPort = getVal("HTTPPort");
  const httpsEnabled = getVal("HTTPSEnable") === "1";
  const httpsHost = getVal("HTTPSProxy");
  const httpsPort = getVal("HTTPSPort");

  const exceptions: string[] = [];
  const exMatch = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/m.exec(output);
  if (exMatch && exMatch[1]) {
    for (const line of exMatch[1].split("\n")) {
      const itemMatch = /^\s*\d+\s*:\s*(.+)$/.exec(line);
      if (itemMatch && itemMatch[1]) {
        exceptions.push(itemMatch[1].trim());
      }
    }
  }

  return {
    httpProxyUrl: httpEnabled && httpHost && httpPort ? `http://${httpHost}:${httpPort}` : undefined,
    httpsProxyUrl:
      httpsEnabled && httpsHost && httpsPort ? `http://${httpsHost}:${httpsPort}` : undefined,
    exceptions
  };
}

async function readDarwinSystemProxy(): Promise<DarwinProxyInfo> {
  const now = Date.now();
  if (darwinProxyCache && darwinProxyCache.expiresAt > now) {
    return darwinProxyCache.info;
  }
  try {
    const scutil = existsSync("/usr/sbin/scutil") ? "/usr/sbin/scutil" : "scutil";
    const { stdout } = await execFileAsync(scutil, ["--proxy"], { timeout: 2000 });
    const info = parseDarwinScutilProxy(stdout);
    darwinProxyCache = { expiresAt: now + PROXY_CACHE_TTL_MS, info };
    return info;
  } catch {
    const empty: DarwinProxyInfo = { exceptions: [] };
    darwinProxyCache = { expiresAt: now + 15_000, info: empty };
    return empty;
  }
}

function toProxyUrl(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
  try {
    const parsed = new URL(withScheme);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Parse `reg query "HKCU\\...\\Internet Settings"` output (WinINET system proxy). */
export function parseWindowsRegProxy(output: string): SystemProxyInfo {
  const read = (name: string): string | undefined => {
    const m = new RegExp(`^\\s*${name}\\s+REG_[A-Z_]+\\s+(.*)$`, "im").exec(output);
    return m?.[1]?.trim();
  };
  const enabled = /^0x0*1$|^1$/i.test(read("ProxyEnable") ?? "");
  const exceptions: string[] = [];
  for (const entry of (read("ProxyOverride") ?? "").split(";")) {
    const item = entry.trim();
    if (!item) continue;
    if (item.toLowerCase() === "<local>") exceptions.push("localhost", "127.0.0.1", "[::1]", "::1");
    else exceptions.push(item);
  }
  const server = read("ProxyServer");
  if (!enabled || !server) return { exceptions };

  if (!server.includes("=")) {
    const url = toProxyUrl(server);
    return { httpProxyUrl: url, httpsProxyUrl: url, exceptions };
  }
  const perScheme: Record<string, string> = {};
  for (const part of server.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) perScheme[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
  }
  return {
    httpProxyUrl: perScheme.http ? toProxyUrl(perScheme.http) : undefined,
    httpsProxyUrl: perScheme.https ? toProxyUrl(perScheme.https) : undefined,
    exceptions
  };
}

async function readWindowsSystemProxy(): Promise<SystemProxyInfo> {
  const now = Date.now();
  if (windowsProxyCache && windowsProxyCache.expiresAt > now) return windowsProxyCache.info;
  try {
    const { stdout } = await execFileAsync(
      "reg",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      { timeout: 2000, windowsHide: true }
    );
    const info = parseWindowsRegProxy(stdout);
    windowsProxyCache = { expiresAt: now + PROXY_CACHE_TTL_MS, info };
    return info;
  } catch {
    const empty: SystemProxyInfo = { exceptions: [] };
    windowsProxyCache = { expiresAt: now + 15_000, info: empty };
    return empty;
  }
}

export async function resolveOutboundProxyUrl(targetUrl: URL): Promise<string | undefined> {
  const isHttps = targetUrl.protocol === "https:";
  if (shouldBypassProxy(targetUrl.hostname)) {
    return undefined;
  }

  const envProxy = isHttps
    ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
    : process.env.HTTP_PROXY || process.env.http_proxy;

  if (envProxy && envProxy.trim()) {
    try {
      const parsed = new URL(envProxy.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.toString();
      }
    } catch {
      // Ignore malformed env proxy
    }
  }

  if (process.platform === "darwin") {
    const sys = await readDarwinSystemProxy();
    if (!shouldBypassProxy(targetUrl.hostname, sys.exceptions)) {
      const candidate = isHttps ? sys.httpsProxyUrl || sys.httpProxyUrl : sys.httpProxyUrl;
      if (candidate) return candidate;
    }
  }

  if (process.platform === "win32") {
    const sys = await readWindowsSystemProxy();
    if (!shouldBypassProxy(targetUrl.hostname, sys.exceptions)) {
      const candidate = isHttps ? sys.httpsProxyUrl || sys.httpProxyUrl : sys.httpProxyUrl;
      if (candidate) return candidate;
    }
  }

  return undefined;
}

/**
 * Returns additional proxy env vars for short-lived child processes when none are explicitly configured.
 */
export async function resolveProxyEnvForChild(
  probeUrl = "https://oauth2.googleapis.com/"
): Promise<NodeJS.ProcessEnv> {
  if (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
  ) {
    return {};
  }
  const proxy = await resolveOutboundProxyUrl(new URL(probeUrl));
  if (!proxy) return {};
  return {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy
  };
}

export interface HttpJsonRequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  allowedHosts?: string[];
  allowInsecureLocalhost?: boolean;
}

export function createHttpsProxyAgent(proxyUrl: URL, targetHost: string, signal?: AbortSignal): https.Agent {
  const agent = new https.Agent({ keepAlive: false });
  const proxyPort = Number(proxyUrl.port) || (proxyUrl.protocol === "https:" ? 443 : 80);

  // Use standard HTTP CONNECT tunnel to preserve end-to-end TLS + SNI verification
  const origCreate = (
    agent as unknown as {
      createConnection: (opts: Record<string, unknown>, cb: (err: Error | null, s?: tls.TLSSocket) => void) => void;
    }
  ).createConnection;

  (
    agent as unknown as {
      createConnection: (
        opts: Record<string, unknown>,
        cb: (err: Error | null, s?: tls.TLSSocket) => void
      ) => void;
    }
  ).createConnection = function (opts, cb) {
    const port = Number(opts.port) || 443;
    const host = String(opts.host || targetHost);
    const connectReq = http.request({
      signal,
      host: proxyUrl.hostname,
      port: proxyPort,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers: {
        Host: `${host}:${port}`
      },
      timeout: typeof opts.timeout === "number" ? opts.timeout : 8000
    });

    connectReq.once("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        cb(new Error(`Proxy CONNECT failed with status ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: host
      });
      cb(null, tlsSocket);
    });

    connectReq.once("timeout", () => {
      connectReq.destroy(new Error("Proxy CONNECT timed out"));
    });
    connectReq.once("error", (err) => {
      cb(err instanceof Error ? err : new Error(String(err)));
    });
    connectReq.end();
    void origCreate;
  };

  return agent;
}

export async function httpsJsonRequest(
  rawUrl: string,
  options: HttpJsonRequestOptions = {}
): Promise<{ status: number; data: unknown; rawText: string }> {
  const target = new URL(rawUrl);
  const isLocal = target.hostname === "127.0.0.1" || target.hostname === "localhost";
  if (target.protocol !== "https:") {
    if (!(options.allowInsecureLocalhost && isLocal && target.protocol === "http:")) {
      throw new Error(`Blocked insecure protocol: ${target.protocol}`);
    }
  }
  if (options.allowedHosts && options.allowedHosts.length > 0) {
    const hostLower = target.hostname.toLowerCase();
    if (!options.allowedHosts.some((h) => h.toLowerCase() === hostLower)) {
      throw new Error(`Blocked unexpected host: ${target.hostname}`);
    }
  }

  const timeoutMs = options.timeoutMs ?? 8000;
  const maxBytes = options.maxBytes ?? 256 * 1024;
  const proxyRaw =
    target.protocol === "https:" && !isLocal ? await resolveOutboundProxyUrl(target) : undefined;
  const tunnel = proxyRaw ? new AbortController() : undefined;
  const agent = proxyRaw ? createHttpsProxyAgent(new URL(proxyRaw), target.hostname, tunnel?.signal) : undefined;

  return new Promise((resolveReq, rejectReq) => {
    const mod = target.protocol === "https:" ? https : http;
    // A socket inactivity timeout misses DNS, tunnel setup and slowly trickling bodies.
    // Settle the promise directly even if destroying the request emits no error.
    let settled = false;
    function fail(error: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      rejectReq(error);
      req.destroy();
      tunnel?.abort();
    }
    const req = mod.request(
      target,
      {
        method: options.method || "GET",
        agent,
        headers: {
          Accept: "application/json",
          "User-Agent": "pi-web",
          ...(options.headers || {})
        }
      },
      (res) => {
        // Never follow redirects automatically to avoid credential leakage
        const status = res.statusCode || 500;
        const chunks: Buffer[] = [];
        let total = 0;

        res.on("error", fail);
        res.on("data", (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > maxBytes) {
            fail(new Error("Response exceeds size limit"));
            return;
          }
          chunks.push(buf);
        });

        res.on("end", () => {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          const rawText = Buffer.concat(chunks).toString("utf8");
          let data: unknown = null;
          try {
            data = rawText ? JSON.parse(rawText) : null;
          } catch {
            data = null;
          }
          resolveReq({ status, data, rawText });
        });
      }
    );

    const deadline = setTimeout(() => fail(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
    req.on("error", fail);
    req.end();
  });
}
