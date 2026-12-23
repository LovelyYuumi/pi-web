import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildBwrapArgs,
  buildSeatbeltProfile,
  DEFAULT_SANDBOX_ALLOWED_DOMAINS,
  OsSandboxManager,
  probeOsSandboxEngine,
  readOsSandboxSettings,
  sanitizeDomainList,
  sanitizeExtraWritablePaths,
  saveOsSandboxSettings
} from "../../src/server/os-sandbox.js";
import {
  evaluateEgressHost,
  matchesAllowedDomain,
  SandboxEgressProxy
} from "../../src/server/sandbox-egress-proxy.js";

const tempDirs: string[] = [];
const managers: OsSandboxManager[] = [];
const proxies: SandboxEgressProxy[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const raw = mkdtempSync(join(tmpdir(), prefix));
  const dir = realpathSync.native ? realpathSync.native(raw) : realpathSync(raw);
  tempDirs.push(dir);
  return dir;
}

function runProcess(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    child.once("close", (code) => resolveRun({ code, stdout, stderr }));
  });
}

afterEach(async () => {
  while (managers.length > 0) {
    await managers.pop()!.shutdownAll().catch(() => {});
  }
  while (proxies.length > 0) {
    await proxies.pop()!.close().catch(() => {});
  }
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((r) => srv.close(() => r()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  }
});

describe("M6 OS-Level Kernel Sandbox & Egress Domain Proxy", () => {
  it("matches exact/wildcard domains and always blocks cloud metadata SSRF hosts", () => {
    expect(matchesAllowedDomain("github.com", DEFAULT_SANDBOX_ALLOWED_DOMAINS)).toBe(true);
    expect(matchesAllowedDomain("api.github.com", DEFAULT_SANDBOX_ALLOWED_DOMAINS)).toBe(true);
    expect(matchesAllowedDomain("registry.npmjs.org", DEFAULT_SANDBOX_ALLOWED_DOMAINS)).toBe(true);
    expect(matchesAllowedDomain("evil-github.com", DEFAULT_SANDBOX_ALLOWED_DOMAINS)).toBe(false);
    expect(matchesAllowedDomain("exfil.attacker.example", DEFAULT_SANDBOX_ALLOWED_DOMAINS)).toBe(false);

    // Cloud metadata, link-local, IPv4-mapped IPv6, unspecified IP, and CRLF injection are always blocked
    expect(evaluateEgressHost("169.254.169.254", { networkMode: "unrestricted", allowedDomains: ["*"] }).allowed).toBe(false);
    expect(evaluateEgressHost("::ffff:169.254.169.254", { networkMode: "unrestricted", allowedDomains: ["*"] }).allowed).toBe(false);
    expect(evaluateEgressHost("::ffff:a9fe:a9fe", { networkMode: "unrestricted", allowedDomains: ["*"] }).allowed).toBe(false);
    expect(evaluateEgressHost("0.0.0.0", { networkMode: "unrestricted", allowedDomains: ["*"] }).allowed).toBe(false);
    expect(evaluateEgressHost("evil.com\r\nX-Injected: 1", { networkMode: "unrestricted", allowedDomains: ["*"] }).allowed).toBe(false);
    expect(evaluateEgressHost("metadata.google.internal", { networkMode: "unrestricted", allowedDomains: [] }).allowed).toBe(false);
    expect(evaluateEgressHost("127.0.0.1", { networkMode: "loopback-only", allowedDomains: [] }).allowed).toBe(true);
    expect(evaluateEgressHost("github.com", { networkMode: "loopback-only", allowedDomains: ["github.com"] }).allowed).toBe(false);
    expect(evaluateEgressHost("github.com", { networkMode: "allowlist", allowedDomains: ["github.com"] }).allowed).toBe(true);

    // Extra writable paths reject root, home, and sensitive credential dirs
    expect(sanitizeExtraWritablePaths(["/", "~/.ssh", "~/.aws/sub", "/tmp/safe-cache"])).toEqual([
      resolve("/tmp/safe-cache")
    ]);

    expect(sanitizeDomainList(["https://GitHub.com/foo", " *.NPMJS.org ", "bad domain!", "127.0.0.1"])).toEqual([
      "github.com",
      "*.npmjs.org",
      "127.0.0.1"
    ]);
  });

  it("generates Seatbelt and Bubblewrap profiles with strict write confinement and credential read blocks", () => {
    const profile = buildSeatbeltProfile({
      writableDirs: ["/workspace/my-repo"],
      networkMode: "allowlist",
      homeDir: "/Users/tester",
      agentDir: "/Users/tester/.pi/agent"
    });
    expect(profile).toContain("(deny file-write*)");
    expect(profile).toContain('(subpath "/workspace/my-repo")');
    expect(profile).toContain('(deny file-read* (subpath "/Users/tester/.ssh"))');
    expect(profile).toContain('(deny file-read* (literal "/Users/tester/.pi/agent/auth.json"))');
    expect(profile).toContain("(deny network-outbound)");
    expect(profile).toContain('(allow network-outbound (remote ip "localhost:*") (remote unix-socket))');

    const openNet = buildSeatbeltProfile({
      writableDirs: ["/workspace/my-repo"],
      networkMode: "unrestricted",
      homeDir: "/Users/tester",
      agentDir: "/Users/tester/.pi/agent"
    });
    expect(openNet).not.toContain("(deny network-outbound)");

    const bwrapArgs = buildBwrapArgs({
      writableDirs: ["/tmp"],
      cwd: "/tmp",
      networkMode: "loopback-only",
      command: "echo hi",
      homeDir: "/home/tester",
      agentDir: "/home/tester/.pi/agent"
    });
    expect(bwrapArgs).toContain("--ro-bind");
    expect(bwrapArgs).toContain("--unshare-net");
    expect(bwrapArgs.slice(-3)).toEqual(["/bin/sh", "-c", "echo hi"]);
  });

  it("enforces domain allowlists over real HTTP proxy and records blocked hostnames per token", async () => {
    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("UPSTREAM_OK");
    });
    servers.push(upstream);
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    const upPort = (upstream.address() as { port: number }).port;

    const proxy = new SandboxEgressProxy();
    proxies.push(proxy);
    const proxyPort = await proxy.ensureStarted();
    proxy.registerToken("tok-test", { networkMode: "allowlist", allowedDomains: ["allowed.example"] });

    // 1. Blocked non-allowlisted domain returns 403 + records host
    const blockedRes = await new Promise<{ status: number; header?: string }>((resolveReq, rejectReq) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: proxyPort,
          method: "GET",
          path: "http://blocked.attacker.example/secret",
          headers: {
            Host: "blocked.attacker.example",
            "Proxy-Authorization": `Basic ${Buffer.from("tok-test:").toString("base64")}`
          }
        },
        (res) => {
          res.resume();
          resolveReq({
            status: res.statusCode ?? 0,
            header: String(res.headers["x-pi-studio-sandbox-blocked"] ?? "")
          });
        }
      );
      req.on("error", rejectReq);
      req.end();
    });
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.header).toBe("blocked.attacker.example");

    // 2. Loopback target succeeds cleanly through proxy
    const okBody = await new Promise<string>((resolveReq, rejectReq) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: proxyPort,
          method: "GET",
          path: `http://127.0.0.1:${upPort}/ping`,
          headers: {
            Host: `127.0.0.1:${upPort}`,
            "Proxy-Authorization": `Basic ${Buffer.from("tok-test:").toString("base64")}`
          }
        },
        (res) => {
          let body = "";
          res.on("data", (c) => { body += c.toString("utf8"); });
          res.on("end", () => resolveReq(body));
        }
      );
      req.on("error", rejectReq);
      req.end();
    });
    expect(okBody).toBe("UPSTREAM_OK");
    expect(proxy.drainBlockedDomains("tok-test")).toEqual(["blocked.attacker.example"]);
  });

  it("persists sandbox settings and respects per-session overrides & Full Access defaults", () => {
    const agentDir = makeTempDir("pi-sb-agent-");
    const saved = saveOsSandboxSettings(
      {
        enabled: true,
        networkMode: "loopback-only",
        allowedDomains: ["github.com", "custom.internal"],
        sandboxInFullMode: false
      },
      agentDir
    );
    expect(readOsSandboxSettings(agentDir)).toEqual(saved);

    const manager = new OsSandboxManager({ agentDirOverride: agentDir });
    managers.push(manager);
    const probe = probeOsSandboxEngine();

    if (probe.available) {
      expect(manager.isEffectiveForSession("s1", "ask-risky")).toBe(true);
      expect(manager.isEffectiveForSession("s1", "auto")).toBe(true);
      expect(manager.isEffectiveForSession("s1", "standard")).toBe(false);
      manager.setSessionOverride("s1", "off");
      expect(manager.isEffectiveForSession("s1", "ask-risky")).toBe(false);
      manager.setSessionOverride("s1", "on");
      expect(manager.isEffectiveForSession("s1", "standard")).toBe(true);
    } else {
      expect(manager.isEffectiveForSession("s1", "ask-risky")).toBe(false);
    }
  });

  it("enforces real kernel write isolation and credential read blocking on supported OSes", async () => {
    const probe = probeOsSandboxEngine();
    if (!probe.available) return;

    const root = makeTempDir("pi-sb-live-");
    const agentDir = join(root, "agent");
    const ws = join(root, "ws");
    const outside = join(root, "outside");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(agentDir, "auth.json"), '{"apiKey":"TOP_SECRET_VALUE"}', "utf8");

    const manager = new OsSandboxManager({ agentDirOverride: agentDir });
    managers.push(manager);

    // 1. Writing inside workspace succeeds
    const insideTarget = join(ws, "ok.txt");
    const prepOk = await manager.prepareCommand({
      sessionKey: "s-live",
      command: `echo INSIDE_OK > ${JSON.stringify(insideTarget)}`,
      cwd: ws,
      authorizedRoots: [ws],
      permissionMode: "ask-risky"
    });
    expect(prepOk.sandboxed).toBe(true);
    const resOk = await runProcess(prepOk.spawnFile, prepOk.spawnArgs, ws, { ...process.env, ...prepOk.envPatch });
    manager.finishCommand(prepOk.profileId);
    expect(resOk.code).toBe(0);
    expect(existsSync(insideTarget)).toBe(true);

    // 2. Dynamic script writing OUTSIDE workspace is blocked at OS kernel level
    const outsideTarget = join(outside, "escape.txt");
    const prepOut = await manager.prepareCommand({
      sessionKey: "s-live",
      command: `${JSON.stringify(process.execPath)} -e "require('node:fs').writeFileSync(${JSON.stringify(outsideTarget)}, 'pwned')"`,
      cwd: ws,
      authorizedRoots: [ws],
      permissionMode: "ask-risky"
    });
    const resOut = await runProcess(prepOut.spawnFile, prepOut.spawnArgs, ws, { ...process.env, ...prepOut.envPatch });
    manager.finishCommand(prepOut.profileId);
    expect(resOut.code).not.toBe(0);
    expect(existsSync(outsideTarget)).toBe(false);

    // 3. Reading Pi auth.json credential file is blocked at OS kernel level
    const prepCred = await manager.prepareCommand({
      sessionKey: "s-live",
      command: `cat ${JSON.stringify(join(agentDir, "auth.json"))}`,
      cwd: ws,
      authorizedRoots: [ws],
      permissionMode: "ask-risky"
    });
    const resCred = await runProcess(prepCred.spawnFile, prepCred.spawnArgs, ws, { ...process.env, ...prepCred.envPatch });
    manager.finishCommand(prepCred.profileId);
    expect(resCred.stdout).not.toContain("TOP_SECRET_VALUE");
  });
});
