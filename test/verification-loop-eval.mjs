// Run after npm run build. Real Pi 1.11+ offline replay eval for M4 bg_process + browser_verify + /goal gate.
import assert from "node:assert/strict";
import net from "node:net";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";

const dist = resolve("dist");
const { SessionRuntime } = await import(pathToFileURL(join(dist, "server/session-runtime.js")).href);
const { ExecutionPolicy } = await import(pathToFileURL(join(dist, "server/execution-policy.js")).href);
const { BgProcessManager } = await import(pathToFileURL(join(dist, "server/bg-process-manager.js")).href);
const { readVerifyArtifactFile } = await import(pathToFileURL(join(dist, "server/browser-verify.js")).href);
const { resolvePiBinary } = await import(pathToFileURL(join(dist, "pi/discovery.js")).href);

const piInfo = resolvePiBinary(process.env.PI_WEB_PI_BIN);
assert.ok(piInfo.compatible, `Incompatible Pi binary at ${piInfo.path} (${piInfo.version})`);

async function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolvePort(addr.port));
    });
    srv.on("error", reject);
  });
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-m4-eval-")));
const cwd = join(root, "workspace");
const agentDir = join(root, "agent");
const sessionDir = join(root, "sessions");
const artifactsDir = join(root, "artifacts");
for (const dir of [cwd, agentDir, sessionDir, artifactsDir]) {
  mkdirSync(dir, { recursive: true });
}

const appPort = await findFreePort();
writeFileSync(
  join(cwd, "index.html"),
  `<!doctype html><html><body>
  <h1>Demo App</h1>
  <div style="width:2400px;height:32px;">overflow-defect</div>
  <button id="go" onclick="document.getElementById('status').textContent='DONE'">Go</button>
  <p id="status">INIT</p>
  <script>setTimeout(() => { throw new Error("UI_BUG_BOOM"); }, 5);</script>
</body></html>\n`,
  "utf8"
);

writeFileSync(
  join(cwd, "server.mjs"),
  `
import http from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const port = Number(process.argv[2]);
const srv = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(readFileSync(join(process.cwd(), "index.html"), "utf8"));
});
srv.listen(port, "127.0.0.1", () => console.log("DEV_SERVER_READY :" + port));
`,
  "utf8"
);

let phase = 0;
const mock = await startMockOpenAiServer({
  nextTool(body) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    const lastMsg = msgs.at(-1);
    const rawUser = msgs.findLast((m) => m.role === "user")?.content;
    const userPrompt = Array.isArray(rawUser)
      ? rawUser.map((p) => (p && typeof p.text === "string" ? p.text : "")).join(" ")
      : String(rawUser ?? "");

    if (lastMsg?.role === "tool") {
      const lastText = typeof lastMsg.content === "string"
        ? lastMsg.content
        : Array.isArray(lastMsg.content) ? lastMsg.content.map((c) => c?.text ?? "").join("\n") : "";

      if (phase === 1 && lastText.includes("DEV_SERVER_READY")) {
        phase = 2;
        return {
          name: "browser_verify",
          args: {
            url: `http://127.0.0.1:${appPort}`,
            label: "homepage",
            viewports: [{ width: 900, height: 600 }],
            failOnOverflow: true
          }
        };
      }
      if (phase === 2 && lastText.includes("[Browser Verify · FAILED")) {
        phase = 3;
        return {
          name: "goal_complete",
          args: { summary: "Premature finish", verification: "tried early" }
        };
      }
      if (phase === 3 && lastText.includes("Browser verification failed")) {
        phase = 4;
        return {
          name: "write",
          args: {
            path: "index.html",
            content: `<!doctype html><html><body style="margin:0;padding:16px;">
  <h1>Demo App</h1>
  <button id="go" onclick="document.getElementById('status').textContent='DONE'">Go</button>
  <p id="status">INIT</p>
</body></html>\n`
          }
        };
      }
      if (phase === 4 && lastText.includes("Successfully wrote")) {
        phase = 5;
        return {
          name: "browser_verify",
          args: {
            url: `http://127.0.0.1:${appPort}`,
            label: "homepage",
            viewports: [{ width: 900, height: 600 }],
            steps: [
              { action: "click", selector: "#go" },
              { action: "assertText", selector: "#status", text: "DONE" },
              { action: "assertNoOverflow" }
            ]
          }
        };
      }
      if (phase === 5 && lastText.includes("[Browser Verify · PASSED")) {
        phase = 6;
        return {
          name: "goal_complete",
          args: { summary: "Fixed UI bug and overflow", verification: "browser_verify passed with 0 errors and 0px overflow" }
        };
      }
      return undefined;
    }

    if (phase === 0 && userPrompt.includes("VERIFY_FULL_LOOP")) {
      phase = 1;
      return {
        name: "bg_process",
        args: {
          action: "start",
          label: "demo-web",
          command: `${JSON.stringify(process.execPath)} server.mjs ${appPort}`,
          readyPort: appPort,
          readyPattern: "DEV_SERVER_READY",
          timeoutSec: 10
        }
      };
    }
    return undefined;
  }
});

writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "local-mock", defaultModel: "mock-gpt" }));
writeFileSync(join(agentDir, "models.json"), JSON.stringify({
  providers: {
    "local-mock": {
      baseUrl: mock.baseUrl,
      apiKey: "mock-local-key",
      api: "openai-completions",
      models: [{ id: "mock-gpt", name: "Mock GPT", input: ["text"], contextWindow: 128000, maxTokens: 4096 }]
    }
  }
}));

const execution = new ExecutionPolicy();
const bgProcesses = new BgProcessManager();
let rt;
let bgPid;

try {
  rt = new SessionRuntime({
    sessionKey: "m4-verify-eval",
    projectId: "fixture",
    projectName: "fixture",
    piBin: piInfo.path,
    piVersion: piInfo.version,
    agentDir,
    cwd,
    sessionDir,
    execution,
    bgProcesses,
    verifyArtifactsDir: artifactsDir,
    getDaemonPort: () => (appPort === 4721 ? 4722 : 4721),
    offline: true,
    approveMode: "approve"
  });
  await rt.ensureStarted();
  await rt.setPermissionMode("standard");

  await rt.sendPrompt({ message: "/goal VERIFY_FULL_LOOP" });
  const deadline = Date.now() + 60_000;
  while ((rt.isBusy || phase < 6) && Date.now() < deadline) {
    await wait(50);
  }
  while (rt.isBusy && Date.now() < deadline) {
    await wait(50);
  }

  const snap = rt.getSnapshot();
  assert.equal(
    phase,
    6,
    `Expected full 6-phase verification loop to complete, reached phase=${phase}; calls=${JSON.stringify(
      snap.turns.flatMap((t) =>
        t.toolCalls.map((c) => ({
          name: c.toolName,
          isError: c.isError,
          output: (c.outputText ?? "").slice(0, 240)
        }))
      )
    )}`
  );
  assert.ok(snap.bgProcesses && snap.bgProcesses.length === 1, "Expected 1 running bg process before shutdown");
  bgPid = snap.bgProcesses[0].pid;
  assert.ok(typeof bgPid === "number" && isPidAlive(bgPid), "Expected bg process PID alive before shutdown");

  assert.ok(snap.browserVerifications && snap.browserVerifications.length >= 2, "Expected both failed & passed verification records");
  assert.equal(snap.browserVerifications[0].passed, true, "Latest verification must be passed");
  const shotFile = snap.browserVerifications[0].results[0]?.screenshotFile;
  assert.ok(shotFile, "Expected saved screenshot artifact filename");
  const shot = readVerifyArtifactFile(artifactsDir, snap.sessionId || snap.sessionKey, shotFile);
  assert.ok(shot && shot.bytes.length > 500, "Expected non-empty JPEG evidence screenshot on disk");

  // Confirm goal_complete blocked on failed verify and succeeded after fix!
  const allCalls = snap.turns.flatMap((t) => t.toolCalls);
  const goalCalls = allCalls.filter((c) => c.toolName === "goal_complete");
  assert.equal(goalCalls.length, 2, "Expected 1 blocked + 1 accepted goal_complete call");
  assert.equal(goalCalls[0].isError, true, "First goal_complete before UI fix must be blocked");
  assert.equal(goalCalls[1].isError, false, "Second goal_complete after fix must succeed");
  assert.deepEqual(
    goalCalls[1].goalAcceptance?.browserChecks,
    { total: 1, passed: 1, failed: 0 },
    "Self-healed target must report 1/1 passed and 0 failed on goalAcceptance"
  );

  // Shutdown session -> background process tree MUST be completely cleaned up!
  await rt.shutdown("stopped");
  rt = null;
  await wait(200);
  assert.equal(bgProcesses.list("m4-verify-eval").length, 0, "Expected 0 bg processes after session shutdown");
  assert.equal(isPidAlive(bgPid), false, "Expected bg process PID dead (zero orphan processes)");

  console.log(JSON.stringify({
    piVersion: piInfo.version,
    bgStartedReady: true,
    failedVerifyBlockedGoal: true,
    fixedVerifyPassed: true,
    screenshotSaved: true,
    zeroOrphanProcesses: true
  }));
} finally {
  if (rt) await rt.shutdown("stopped");
  await bgProcesses.shutdownAll();
  await mock.close();
  rmSync(root, { recursive: true, force: true });
}
