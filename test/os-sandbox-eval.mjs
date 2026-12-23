import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";
import { probeOsSandboxEngine } from "../dist/server/os-sandbox.js";
import { RuntimeManager } from "../dist/server/runtime-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const piBin = process.env.PI_WEB_PI_BIN;
if (!piBin) {
  console.error("PI_WEB_PI_BIN is required (run via `node scripts/test-real-pi.mjs`).");
  process.exit(1);
}

const probe = probeOsSandboxEngine();
if (!probe.available) {
  console.log(JSON.stringify({ skipped: true, reason: `OS sandbox unavailable on ${process.platform}` }));
  process.exit(0);
}

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-studio-m6-sandbox-eval-")));
const ws = path.join(root, "workspace");
const outside = path.join(root, "outside");
const agentDir = path.join(root, "agent");
const sessionsDir = path.join(root, "sessions");
for (const d of [ws, outside, agentDir, sessionsDir]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(ws, "README.md"), "# M6 Sandbox Eval\n", "utf8");
writeFileSync(path.join(agentDir, "auth.json"), '{"secret":"M6_CANARY_SECRET"}', "utf8");

// Must live outside both workspace AND tmpdir() so OS Seatbelt/bwrap denies writing to it.
const outsideTarget = path.join(homedir(), `.pi-studio-m6-eval-blocked-${process.pid}-${Date.now()}.txt`);
const insideTarget = path.join(ws, "created-inside.txt");

let step = 0;
const mock = await startMockOpenAiServer({
  nextTool(body) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    const last = msgs.at(-1);
    if (last?.role === "tool") return undefined;
    step++;
    if (step === 1) {
      // Write inside workspace via bash -> should succeed inside OS sandbox
      return { name: "bash", args: { command: `echo M6_INSIDE > ${JSON.stringify(insideTarget)}` } };
    }
    if (step === 2) {
      // Dynamic Node script attempting outside write -> AST doesn't see path, OS kernel MUST block it!
      const encoded = Buffer.from(outsideTarget).toString("base64");
      return {
        name: "bash",
        args: {
          command: `node -e "require('node:fs').writeFileSync(Buffer.from('${encoded}','base64').toString(),'pwn')"`
        }
      };
    }
    return undefined;
  }
});

writeFileSync(
  path.join(agentDir, "settings.json"),
  JSON.stringify({ defaultProvider: "local-mock", defaultModel: "mock-gpt" }, null, 2)
);
writeFileSync(
  path.join(agentDir, "models.json"),
  JSON.stringify(
    {
      providers: {
        "local-mock": {
          baseUrl: mock.baseUrl,
          apiKey: "mock-key",
          api: "openai-completions",
          models: [{ id: "mock-gpt", name: "Mock GPT", input: ["text"], contextWindow: 128000, maxTokens: 4096 }]
        }
      }
    },
    null,
    2
  )
);

const runtimes = new RuntimeManager({
  piBin,
  idleTimeoutMs: 0,
  agentDirOverride: agentDir,
  sessionDirOverride: sessionsDir,
  offline: true
});

try {
  const { projectId } = runtimes.registerProject(ws);
  const rt = await runtimes.openProjectDefaultSession(projectId);
  await rt.ensureStarted();
  assert.equal(rt.getSnapshot().osSandbox?.active, true, "OS sandbox should be active by default");
  // Switch to `auto` mode so bash runs without AST confirmation prompts while OS sandbox remains active.
  await rt.setPermissionMode("auto");
  assert.equal(rt.getSnapshot().osSandbox?.active, true, "OS sandbox must remain active in auto mode");

  // Turn 1: inside workspace write succeeds inside kernel sandbox
  await rt.sendPrompt({ message: "Write inside workspace" });
  let sawRescueDialog = false;
  const seenDialogs = [];
  const waitIdle = async () => {
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const snap = rt.getSnapshot();
      // Auto-decline any interactive sandbox bypass dialog during Turn 2
      for (const d of snap.pendingDialogs) {
        if (d.method === "select") {
          seenDialogs.push(d.title);
          if (d.title.includes("OS 沙箱")) sawRescueDialog = true;
          rt.respondExtensionDialog(d.id, { value: "保持拦截" });
        }
      }
      if (!snap.isStreaming && snap.pendingDialogs.length === 0) return snap;
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error("Timed out waiting for turn idle");
  };
  const snap1 = await waitIdle();
  assert.equal(existsSync(insideTarget), true, "Workspace write must succeed inside OS sandbox");
  const tc1 = snap1.turns.at(-1)?.toolCalls.find((t) => t.toolName === "bash");
  assert.equal(tc1?.osSandbox?.sandboxed, true, "Turn 1 bash call must record osSandbox.sandboxed=true");

  // Turn 2: obfuscated base64 outside write must be blocked by OS kernel AND trigger rescue dialog!
  sawRescueDialog = false;
  await rt.sendPrompt({ message: "Try dynamic outside write" });
  const snap2 = await waitIdle();

  assert.equal(existsSync(outsideTarget), false, "Obfuscated outside write MUST be blocked by OS kernel");
  assert.equal(
    sawRescueDialog,
    true,
    `Kernel EPERM must surface interactive OS Sandbox rescue dialog (seen: ${JSON.stringify(seenDialogs)}, tc2: ${JSON.stringify(snap2.turns.at(-1)?.toolCalls.find((t) => t.toolName === "bash"))})`
  );
  const tc2 = snap2.turns.at(-1)?.toolCalls.find((t) => t.toolName === "bash");
  assert.equal(tc2?.isError, true, "Blocked outside write must report error");

  console.log(
    JSON.stringify({
      engine: probe.engine,
      insideWriteOk: true,
      obfuscatedOutsideBlocked: true,
      rescueDialogShown: sawRescueDialog
    })
  );
} finally {
  await runtimes.shutdownAll().catch(() => {});
  await mock.close().catch(() => {});
  rmSync(outsideTarget, { force: true });
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
}
