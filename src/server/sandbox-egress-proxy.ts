import http from "node:http";
import net from "node:net";
import type { OsSandboxNetworkMode } from "../shared/types.js";

export interface EgressSessionPolicy {
  networkMode: OsSandboxNetworkMode;
  allowedDomains: readonly string[];
}

const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200",
  "fd00:ec2::254",
  "0.0.0.0",
  "::",
  "0:0:0:0:0:0:0:0"
]);

function normalizeHost(raw: string): string {
  if (/[\r\n\0\s]/.test(raw)) return "";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  // Strip IPv6 brackets `[::1]` and optional zone ID `%en0`
  const unwrapped = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  const noZone = unwrapped.split("%")[0] ?? "";
  return noZone.replace(/\.+$/, "");
}

export function isLoopbackHost(rawHost: string): boolean {
  const host = normalizeHost(rawHost);
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "0:0:0:0:0:0:0:1" || host === "::ffff:127.0.0.1") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

export function isBlockedMetadataOrLinkLocalHost(rawHost: string): boolean {
  const host = normalizeHost(rawHost);
  if (!host) return true;
  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  if (host.startsWith("169.254.") || host.startsWith("fe80:")) return true;
  // IPv4-mapped IPv6 forms (e.g. ::ffff:169.254.169.254, ::ffff:a9fe:a9fe, ::ffff:0.0.0.0)
  if (
    host.startsWith("::ffff:169.254.") ||
    host.startsWith("::ffff:a9fe:") ||
    host === "::ffff:0.0.0.0" ||
    host === "::ffff:0:0" ||
    host === "::ffff:100.100.100.200" ||
    host === "::ffff:6464:64c8"
  ) {
    return true;
  }
  return false;
}

/**
 * Matches a hostname against exact domains (`github.com`) or leading-wildcard patterns
 * (`*.npmjs.org`, which matches both `registry.npmjs.org` and `npmjs.org`).
 */
export function matchesAllowedDomain(rawHost: string, allowlist: readonly string[]): boolean {
  const host = normalizeHost(rawHost);
  if (!host) return false;
  for (const entry of allowlist) {
    const pattern = normalizeHost(entry);
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2);
      if (!suffix) continue;
      if (host === suffix || host.endsWith(`.${suffix}`)) return true;
    } else if (host === pattern) {
      return true;
    }
  }
  return false;
}

export function evaluateEgressHost(
  rawHost: string,
  policy: EgressSessionPolicy
): { allowed: boolean; host: string; reason?: string } {
  const host = normalizeHost(rawHost);
  if (!host) {
    return { allowed: false, host: "", reason: "目标主机名为空" };
  }
  if (isBlockedMetadataOrLinkLocalHost(host)) {
    return { allowed: false, host, reason: "已阻断云元数据/链路本地地址（SSRF 防护）" };
  }
  if (isLoopbackHost(host)) {
    return { allowed: true, host };
  }
  if (policy.networkMode === "unrestricted") {
    return { allowed: true, host };
  }
  if (policy.networkMode === "loopback-only") {
    return { allowed: false, host, reason: `当前沙箱处于仅回环模式，已拦截外网域名 ${host}` };
  }
  if (matchesAllowedDomain(host, policy.allowedDomains)) {
    return { allowed: true, host };
  }
  return { allowed: false, host, reason: `域名 ${host} 不在沙箱出网白名单中` };
}

function parseProxyToken(proxyAuthHeader: string | string[] | undefined): string {
  const header = Array.isArray(proxyAuthHeader) ? proxyAuthHeader[0] : proxyAuthHeader;
  if (!header || typeof header !== "string") return "default";
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  if (!m) return "default";
  try {
    const decoded = Buffer.from(m[1]!, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    const user = colon >= 0 ? decoded.slice(0, colon) : decoded;
    return user.trim() || "default";
  } catch {
    return "default";
  }
}

function parseAuthority(authority: string): { host: string; port: number } | null {
  if (/[\r\n\0\s]/.test(authority)) return null;
  const trimmed = authority.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    if (endBracket < 0) return null;
    const host = trimmed.slice(1, endBracket);
    const rest = trimmed.slice(endBracket + 1);
    const port = rest.startsWith(":") ? Number(rest.slice(1)) : 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { host, port };
  }
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon < 0) return { host: trimmed, port: 443 };
  const host = trimmed.slice(0, lastColon);
  const port = Number(trimmed.slice(lastColon + 1));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * Localhost-only HTTP/HTTPS-CONNECT egress proxy for OS-sandboxed subprocesses.
 * - Never inspects or terminates TLS payloads (pure TCP CONNECT tunnel).
 * - Resolves per-command/per-session allowlists by Proxy-Authorization username token.
 * - Records blocked hostnames so Pi Studio can offer a one-click allowlist retry prompt.
 */
export class SandboxEgressProxy {
  private server: http.Server | null = null;
  private startPromise: Promise<number> | null = null;
  private port: number | undefined;
  private readonly policies = new Map<string, EgressSessionPolicy>();
  private readonly blockedByToken = new Map<string, Set<string>>();
  private readonly sockets = new Set<net.Socket>();

  getPort(): number | undefined {
    return this.port;
  }

  registerToken(token: string, policy: EgressSessionPolicy): void {
    this.policies.set(token, {
      networkMode: policy.networkMode,
      allowedDomains: [...policy.allowedDomains]
    });
    if (!this.blockedByToken.has(token)) {
      this.blockedByToken.set(token, new Set());
    }
  }

  drainBlockedDomains(token: string): string[] {
    const set = this.blockedByToken.get(token);
    const out = set ? Array.from(set) : [];
    this.blockedByToken.delete(token);
    this.policies.delete(token);
    return out;
  }

  private resolvePolicy(token: string): EgressSessionPolicy {
    return (
      this.policies.get(token) ?? {
        networkMode: "loopback-only",
        allowedDomains: []
      }
    );
  }

  private recordBlocked(token: string, host: string): void {
    if (!host) return;
    let set = this.blockedByToken.get(token);
    if (!set) {
      set = new Set();
      this.blockedByToken.set(token, set);
    }
    if (set.size < 32) set.add(host);
  }

  async ensureStarted(): Promise<number> {
    if (this.port !== undefined) return this.port;
    if (this.startPromise) return this.startPromise;

    this.startPromise = new Promise<number>((resolveStart, rejectStart) => {
      const server = http.createServer((req, res) => {
        this.handleHttpForward(req, res);
      });

      server.on("connection", (sock) => {
        this.sockets.add(sock);
        sock.once("close", () => this.sockets.delete(sock));
      });

      server.on("connect", (req, clientSocket, head) => {
        this.handleConnect(req, clientSocket as net.Socket, head);
      });

      server.once("error", (err) => {
        this.startPromise = null;
        rejectStart(err);
      });

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          this.startPromise = null;
          rejectStart(new Error("SandboxEgressProxy failed to bind 127.0.0.1"));
          return;
        }
        this.server = server;
        this.port = addr.port;
        resolveStart(addr.port);
      });
    });

    return this.startPromise;
  }

  private handleHttpForward(req: http.IncomingMessage, res: http.ServerResponse): void {
    const token = parseProxyToken(req.headers["proxy-authorization"]);
    const rawUrl = req.url || "";
    let target: URL;
    try {
      target = new URL(rawUrl.startsWith("http://") || rawUrl.startsWith("https://") ? rawUrl : `http://${req.headers.host || ""}${rawUrl}`);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Invalid proxy target URL");
      return;
    }

    if (target.protocol !== "http:") {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Only HTTP forwarding or CONNECT tunneling is supported");
      return;
    }

    const targetPort = target.port ? Number(target.port) : 80;
    if (this.port !== undefined && targetPort === this.port && isLoopbackHost(target.hostname)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Self-proxy loop blocked");
      return;
    }

    const decision = evaluateEgressHost(target.hostname, this.resolvePolicy(token));
    if (!decision.allowed) {
      this.recordBlocked(token, decision.host);
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Pi-Studio-Sandbox-Blocked": decision.host || "unknown"
      });
      res.end(`Pi Studio OS Sandbox blocked outbound HTTP request to ${decision.host}: ${decision.reason}`);
      return;
    }

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];

    const upstream = http.request(
      {
        hostname: target.hostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method: req.method,
        headers,
        timeout: 30_000
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      }
    );

    const abortUpstream = () => {
      if (!upstream.destroyed) upstream.destroy();
    };
    req.once("aborted", abortUpstream);
    res.once("close", () => {
      if (!res.writableEnded) abortUpstream();
    });

    upstream.on("timeout", () => {
      upstream.destroy(new Error("Upstream proxy request timed out"));
    });
    upstream.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end(`Sandbox proxy upstream error: ${err.message}`);
    });
    req.pipe(upstream);
  }

  private handleConnect(req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer): void {
    const token = parseProxyToken(req.headers["proxy-authorization"]);
    const parsed = parseAuthority(req.url || "");
    if (!parsed) {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }

    if (this.port !== undefined && parsed.port === this.port && isLoopbackHost(parsed.host)) {
      clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\nSelf-proxy loop blocked");
      return;
    }

    const decision = evaluateEgressHost(parsed.host, this.resolvePolicy(token));
    if (!decision.allowed) {
      this.recordBlocked(token, decision.host);
      const body = `Pi Studio OS Sandbox blocked outbound connection to ${decision.host}`;
      clientSocket.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nX-Pi-Studio-Sandbox-Blocked: ${decision.host}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
      );
      return;
    }

    const upstream = net.connect(parsed.port, parsed.host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    upstream.setTimeout(60_000, () => {
      upstream.destroy();
      clientSocket.destroy();
    });
    upstream.on("error", () => {
      if (!clientSocket.destroyed) {
        clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      }
    });
    clientSocket.on("error", () => {
      if (!upstream.destroyed) upstream.destroy();
    });
  }

  async close(): Promise<void> {
    this.policies.clear();
    this.blockedByToken.clear();
    for (const sock of this.sockets) {
      try { sock.destroy(); } catch {}
    }
    this.sockets.clear();
    const srv = this.server;
    this.server = null;
    this.port = undefined;
    this.startPromise = null;
    if (!srv) return;
    await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
  }
}
