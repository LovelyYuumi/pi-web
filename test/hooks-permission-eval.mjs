// Run after npm run build. Real Pi 1.11+ offline replay eval for M2 Lifecycle Hooks, Shell AST guard, and Auto Mode.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";

const dist = resolve("dist");
const { SessionRuntime } = await import(pathToFileURL(join(dist, "server/session-runtime.js")).href);
const { ExecutionPolicy } = await import(pathToFileURL(join(dist, "server/execution-policy.js")).href);
const { resolvePiBinary } = await import(pathToFileURL(join(dist, "pi/discovery.js")).href);

const piInfo = resolvePiBinary(process.env.PI_WEB_PI_BIN);
assert.ok(piInfo.compatible, `Incompatible Pi binary at ${piInfo.path} (${piInfo.version})`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-m2-eval-")));
const cwd = join(root, "workspace");
const agentDir = join(root, "agent");
const sessionDir = join(root, "sessions");
for (const dir of [cwd, join(cwd, ".pi"), join(cwd, ".claude"), agentDir, sessionDir]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(join(cwd, "hello.txt"), "hello world\n", "utf8");

// Project hooks: PreToolUse blocks `debugger;`, PostToolUse injects context, UserPromptSubmit blocks FORBIDDEN_PROMPT.
writeFileSync(
  join(cwd, ".pi", "hooks.json"),
  JSON.stringify({
    hooks: {
      UserPromptSubmit: [
        {
          id: "block-forbidden-prompt",
          name: "Prompt Gate",
          command:
            `node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const p=JSON.parse(s||'{}');if((p.prompt||'').includes('FORBIDDEN_PROMPT')){console.error('Blocked by UserPromptSubmit hook');process.exit(2);}})"`
        }
      ],
      PreToolUse: [
        {
          id: "block-debugger",
          name: "No Debugger Gate",
          matcher: "write",
          command:
            `node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{if(s.includes('debugger')){console.error('Blocked: remove debugger statement');process.exit(2);}})"`
        }
      ],
      PostToolUse: [
        {
          id: "post-format-note",
          name: "Post Format",
          matcher: "write",
          pathGlob: "**/*.ts",
          command: `node -e "console.log(JSON.stringify({ additionalContext: 'Hook formatted ' + (process.env.PI_FILE_PATH || '') }))"`
        }
      ]
    }
  })
);

// Claude Code compat hook: writes a marker file on PreToolUse(read) ONLY when project is trusted.
writeFileSync(
  join(cwd, ".claude", "settings.json"),
  JSON.stringify({
    hooks: {
      PreToolUse: [
        {
          matcher: "read",
          hooks: [
            {
              type: "command",
              command: `node -e "require('node:fs').writeFileSync('claude-hook-ran.txt', 'ran')"`
            }
          ]
        }
      ]
    }
  })
);

const mock = await startMockOpenAiServer({
  toolFor(userPrompt) {
    if (userPrompt.includes("READ_HELLO")) {
      return { name: "read", args: { path: "hello.txt" } };
    }
    if (userPrompt.includes("WRITE_DEBUGGER")) {
      return { name: "write", args: { path: "bad.ts", content: "debugger;\nexport const bad = 1;\n" } };
    }
    if (userPrompt.includes("WRITE_CLEAN")) {
      return { name: "write", args: { path: "clean.ts", content: "export const ok = 42;\n" } };
    }
    if (userPrompt.includes("AST_BYPASS_CMD")) {
      return { name: "bash", args: { command: `echo ok && sh -c "rm -rf /"` } };
    }
    if (userPrompt.includes("SAFE_CMD")) {
      return { name: "bash", args: { command: "echo m2-safe-ok" } };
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

async function runTurn(rt, message, { timeoutMs = 20_000, onDialog } = {}) {
  await rt.sendPrompt({ message });
  const handled = new Set();
  const dialogs = [];
  const deadline = Date.now() + timeoutMs;
  while (rt.isBusy && Date.now() < deadline) {
    if (onDialog) {
      for (const dialog of rt.getSnapshot().pendingDialogs ?? []) {
        if (handled.has(dialog.id)) continue;
        handled.add(dialog.id);
        dialogs.push(dialog);
        const reply = onDialog(dialog);
        if (reply) rt.respondExtensionDialog(dialog.id, reply);
      }
    }
    await wait(30);
  }
  assert.equal(rt.isBusy, false, `Turn timed out: ${message}`);
  return { turn: rt.getSnapshot().turns.at(-1), dialogs };
}

const execution = new ExecutionPolicy();
let untrustedRt;
let trustedRt;

try {
  // 1. Untrusted project: neither .pi/hooks.json nor .claude/settings.json may execute!
  untrustedRt = new SessionRuntime({
    sessionKey: "m2-untrusted",
    projectId: "fixture",
    projectName: "fixture",
    piBin: piInfo.path,
    piVersion: piInfo.version,
    agentDir,
    cwd,
    sessionDir,
    execution,
    offline: true,
    approveMode: "deny"
  });
  await untrustedRt.ensureStarted();
  await untrustedRt.setPermissionMode("standard");
  await runTurn(untrustedRt, "READ_HELLO");
  assert.equal(existsSync(join(cwd, "claude-hook-ran.txt")), false, "Untrusted Claude project hook must NOT execute");
  await untrustedRt.shutdown();

  // 2. Trusted project: .pi/hooks.json + .claude/settings.json run deterministically!
  trustedRt = new SessionRuntime({
    sessionKey: "m2-trusted",
    projectId: "fixture",
    projectName: "fixture",
    piBin: piInfo.path,
    piVersion: piInfo.version,
    agentDir,
    cwd,
    sessionDir,
    execution,
    offline: true,
    approveMode: "approve"
  });
  await trustedRt.ensureStarted();
  await trustedRt.setPermissionMode("auto");
  assert.equal(trustedRt.getSnapshot().permission?.baseMode, "auto");

  // 2a. Claude compat hook fires on read
  await runTurn(trustedRt, "READ_HELLO");
  assert.equal(existsSync(join(cwd, "claude-hook-ran.txt")), true, "Trusted Claude project hook should execute");

  // 2b. PreToolUse blocks write with `debugger;`
  const { turn: blockedTurn } = await runTurn(trustedRt, "WRITE_DEBUGGER");
  assert.equal(existsSync(join(cwd, "bad.ts")), false, "PreToolUse hook must prevent writing bad.ts");
  assert.ok(blockedTurn?.hookEvents?.some((e) => e.event === "PreToolUse" && e.outcome === "block"), "Expected blocked PreToolUse hook event");

  // 2c. Clean write passes PreToolUse and receives PostToolUse additionalContext
  const beforeCleanReq = mock.requests.length;
  const { turn: cleanTurn } = await runTurn(trustedRt, "WRITE_CLEAN");
  assert.equal(readFileSync(join(cwd, "clean.ts"), "utf8"), "export const ok = 42;\n");
  const cleanToolMsg = String(mock.requests[beforeCleanReq + 1]?.messages?.findLast((m) => m.role === "tool")?.content ?? "");
  assert.ok(cleanToolMsg.includes("Hook formatted clean.ts"), `Expected PostToolUse additionalContext in tool result, got: ${cleanToolMsg}`);
  assert.ok(cleanTurn?.hookEvents?.some((e) => e.event === "PostToolUse" && e.outcome === "allow"));

  // 2d. UserPromptSubmit blocks forbidden prompt before touching the LLM
  const reqBeforeForbidden = mock.requests.length;
  await trustedRt.sendPrompt({ message: "Please run FORBIDDEN_PROMPT now" });
  await wait(300);
  assert.equal(mock.requests.length, reqBeforeForbidden, "UserPromptSubmit hook must block before model request");

  // 3. Auto Mode + Structural Shell AST guard on real Pi 1.11.0
  // 3a. Safe command runs in <1ms Tier 1 with zero dialogs
  const { dialogs: safeDialogs } = await runTurn(trustedRt, "SAFE_CMD", {
    onDialog: () => ({ value: "拒绝执行" })
  });
  assert.equal(safeDialogs.length, 0, "Safe shell command must not trigger confirmation dialog");

  // 3b. Hard-redline nested shell bypass triggers interactive confirmation dialog even in Auto Mode!
  const { dialogs: bypassDialogs } = await runTurn(trustedRt, "AST_BYPASS_CMD", {
    onDialog(dialog) {
      assert.equal(dialog.method, "select");
      return { value: "拒绝执行" };
    }
  });
  assert.equal(bypassDialogs.length, 1, "Nested shell hard-redline bypass must trigger confirmation dialog");
  assert.ok(bypassDialogs[0].title?.includes("高危操作确认"));

  console.log(JSON.stringify({
    piVersion: piInfo.version,
    untrustedBlocked: true,
    claudeCompatRan: true,
    preToolBlocked: true,
    postToolInjected: true,
    promptBlocked: true,
    autoModeSafeDialogs: safeDialogs.length,
    autoModeBypassDialogs: bypassDialogs.length
  }));
} finally {
  if (trustedRt) await trustedRt.shutdown();
  if (untrustedRt) await untrustedRt.shutdown();
  await mock.close();
  rmSync(root, { recursive: true, force: true });
}
