import http from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyRiskyToolCall } from "../../extensions/permission-guard.mjs";
import { BgProcessManager } from "../../src/server/bg-process-manager.js";
import {
  parseLoopbackVerifyOrigin,
  readVerifyArtifactFile,
  runBrowserVerification
} from "../../src/server/browser-verify.js";

const tempDirs: string[] = [];
const managers: BgProcessManager[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function startFixtureHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ port: number; origin: string }> {
  const srv = http.createServer(handler);
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind fixture HTTP server");
  return { port: addr.port, origin: `http://127.0.0.1:${addr.port}` };
}

afterEach(async () => {
  while (managers.length > 0) {
    await managers.pop()!.shutdownAll().catch(() => {});
  }
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  }
});

describe("M4 BgProcessManager & BrowserVerify", () => {
  it("guards bg_process start commands with Shell AST & cwd confinement while keeping logs/list safe", () => {
    const ws = makeTempDir("pi-bg-guard-");
    expect(classifyRiskyToolCall("bg_process", { action: "list" }, [ws], ws).risky).toBe(false);
    expect(classifyRiskyToolCall("bg_process", { action: "logs", processId: "bg-1" }, [ws], ws).risky).toBe(false);
    expect(classifyRiskyToolCall("bg_process", { action: "start", command: "npm run dev" }, [ws], ws).risky).toBe(false);

    const dangerous = classifyRiskyToolCall(
      "bg_process",
      { action: "start", command: `sh -c "rm -rf /"` },
      [ws],
      ws
    );
    expect(dangerous.risky).toBe(true);
    expect(dangerous.hardRedline).toBe(true);

    const outsideCwd = classifyRiskyToolCall(
      "bg_process",
      { action: "start", command: "npm run dev", cwd: "/etc" },
      [ws],
      ws
    );
    expect(outsideCwd.risky).toBe(true);
    expect(outsideCwd.hardRedline).toBe(true);
  });

  it("starts a background server with port & pattern readiness, tails/filters ring-buffered logs, and kills tree on stopSession", async () => {
    const ws = makeTempDir("pi-bg-ws-");
    const serverScript = join(ws, "dev-server.mjs");
    writeFileSync(
      serverScript,
      `
import http from "node:http";
const srv = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ok");
});
srv.listen(0, "127.0.0.1", () => {
  const port = srv.address().port;
  console.log("WARN_SAMPLE something-noticeable");
  for (let i = 0; i < 40; i++) console.log("line-" + i);
  console.log("BOOT_READY port=" + port);
});
setInterval(() => {}, 10_000);
`,
      "utf8"
    );

    const manager = new BgProcessManager({ maxPerSession: 2 });
    managers.push(manager);

    // Rejects non-loopback readyUrl & outside cwd
    const badUrl = await manager.handleBridgeRequest(
      { action: "start", command: "echo hi", readyUrl: "https://example.com" },
      { sessionKey: "s1", cwd: ws, authorizedRoots: [ws] }
    );
    expect(badUrl.ok).toBe(false);

    const started = await manager.handleBridgeRequest(
      {
        action: "start",
        command: `${JSON.stringify(process.execPath)} ${JSON.stringify(serverScript)}`,
        label: "fixture-http",
        readyPattern: "BOOT_READY",
        timeoutSec: 10
      },
      { sessionKey: "s1", cwd: ws, authorizedRoots: [ws] }
    );
    expect(started.ok).toBe(true);
    expect(started.ready).toBe(true);
    expect(started.process?.status).toBe("running");
    const pid = started.process?.pid;
    expect(pid).toBeTypeOf("number");
    const processId = started.process!.processId;

    // Filter logs
    const filtered = await manager.handleBridgeRequest(
      { action: "logs", processId, filter: "WARN_SAMPLE", tailLines: 10 },
      { sessionKey: "s1", cwd: ws, authorizedRoots: [ws] }
    );
    expect(filtered.ok).toBe(true);
    expect(filtered.logs?.lines).toEqual(["WARN_SAMPLE something-noticeable"]);

    // Session stop kills child process cleanly with zero orphans
    const stoppedCount = await manager.stopSession("s1");
    expect(stoppedCount).toBe(1);
    expect(manager.list("s1")).toEqual([]);
    await new Promise((r) => setTimeout(r, 150));
    expect(isPidAlive(pid!)).toBe(false);
  }, 20_000);

  it("enforces strict loopback-only origin checks and rejects Pi Studio's own daemonPort", () => {
    expect(parseLoopbackVerifyOrigin("http://127.0.0.1:3000/home", 4721)).toEqual({
      origin: "http://127.0.0.1:3000",
      initialRoute: "/home"
    });
    expect(parseLoopbackVerifyOrigin("http://localhost:5173", 4721)?.origin).toBe("http://localhost:5173");
    expect(parseLoopbackVerifyOrigin("http://127.0.0.1:4721/", 4721)).toBeNull();
    expect(parseLoopbackVerifyOrigin("https://example.com:443/", 4721)).toBeNull();
    expect(parseLoopbackVerifyOrigin("http://user:pass@127.0.0.1:3000/", 4721)).toBeNull();
    expect(parseLoopbackVerifyOrigin("http://127.0.0.1/", 4721)).toBeNull();
  });

  it("captures pageerror, console.error, horizontal overflow, interactive steps, and private JPEG screenshots", async () => {
    const artifactsDir = makeTempDir("pi-verify-artifacts-");
    let broken = true;
    const { origin } = await startFixtureHttpServer((req, res) => {
      if (req.url === "/api/ping") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      if (broken) {
        res.end(`<!doctype html><html><body>
          <h1>Buggy Page</h1>
          <div style="width:2400px;height:40px;">overflow</div>
          <script>
            console.error("BOOM_CONSOLE");
            setTimeout(() => { throw new Error("BOOM_PAGEERROR"); }, 5);
          </script>
        </body></html>`);
      } else {
        res.end(`<!doctype html><html><body style="margin:0;padding:16px;">
          <h1>Healthy Page</h1>
          <button id="inc" onclick="document.getElementById('out').textContent='COUNT_1'">Click me</button>
          <p id="out">COUNT_0</p>
        </body></html>`);
      }
    });

    const failSummary = await runBrowserVerification(
      {
        url: origin,
        label: "buggy-check",
        viewports: [{ width: 800, height: 600 }],
        themes: ["light"],
        failOnOverflow: true,
        captureScreenshots: true
      },
      { daemonPort: 4721, artifactsDir, sessionId: "sess-test-1" }
    );
    expect(failSummary.passed).toBe(false);
    expect(failSummary.consoleErrorCount).toBeGreaterThanOrEqual(1);
    expect(failSummary.pageErrorCount).toBeGreaterThanOrEqual(1);
    expect(failSummary.maxOverflowPx).toBeGreaterThan(100);
    const shotName = failSummary.results[0]?.screenshotFile;
    expect(shotName).toBeTruthy();

    // Artifact reader serves valid JPEG and blocks traversal
    const shot = readVerifyArtifactFile(artifactsDir, "sess-test-1", shotName!);
    expect(shot?.mimeType).toBe("image/jpeg");
    expect(shot?.bytes.length).toBeGreaterThan(500);
    expect(readVerifyArtifactFile(artifactsDir, "sess-test-1", "../secret.jpg")).toBeNull();

    // Now fix the page and verify interactive click + assertText + assertNoOverflow pass!
    broken = false;
    const passSummary = await runBrowserVerification(
      {
        url: origin,
        label: "fixed-check",
        viewports: [{ width: 800, height: 600 }],
        themes: ["light"],
        steps: [
          { action: "click", selector: "#inc" },
          { action: "assertText", selector: "#out", text: "COUNT_1" },
          { action: "assertNoOverflow" }
        ]
      },
      { daemonPort: 4721, artifactsDir, sessionId: "sess-test-1" }
    );
    expect(passSummary.passed).toBe(true);
    expect(passSummary.consoleErrorCount).toBe(0);
    expect(passSummary.pageErrorCount).toBe(0);
    expect(passSummary.failedRequestCount).toBe(0);
    expect(passSummary.maxOverflowPx).toBe(0);
    expect(passSummary.results[0]?.stepResults?.every((s) => s.passed)).toBe(true);
  }, 35_000);
});
