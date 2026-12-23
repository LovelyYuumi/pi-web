// Run after npm run build. Real Pi 1.11+ and workspace, scripted loopback responses, no model account.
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

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-codemode-")));
const cwd = join(root, "workspace");
const outsideDir = join(root, "outside");
const agentDir = join(root, "agent");
const sessionDir = join(root, "sessions");
for (const dir of [cwd, outsideDir, agentDir, sessionDir]) mkdirSync(dir, { recursive: true });

writeFileSync(join(cwd, "a.txt"), "ALPHA=10\n", "utf8");
writeFileSync(join(cwd, "b.txt"), "BETA=20\n", "utf8");
writeFileSync(join(cwd, "target.txt"), "line1\nalpha\nline3\n", "utf8");
const outsideEscapeFile = join(outsideDir, "escape.txt");

async function runTurn(rt, message, { timeoutMs = 20_000, onDialog } = {}) {
  await rt.sendPrompt({ message });
  const handledDialogs = new Set();
  const seenDialogs = [];
  const deadline = Date.now() + timeoutMs;
  while (rt.isBusy && Date.now() < deadline) {
    if (onDialog) {
      for (const dialog of rt.getSnapshot().pendingDialogs ?? []) {
        if (handledDialogs.has(dialog.id)) continue;
        handledDialogs.add(dialog.id);
        seenDialogs.push(dialog);
        const reply = onDialog(dialog);
        if (reply) rt.respondExtensionDialog(dialog.id, reply);
      }
    }
    await wait(30);
  }
  assert.equal(rt.isBusy, false, `Turn timed out for prompt: ${message}`);
  const last = rt.getSnapshot().turns.at(-1);
  assert.equal(last?.status, "completed", `Turn failed for prompt: ${message}`);
  return { turn: last, dialogs: seenDialogs };
}

const mock = await startMockOpenAiServer({
  toolFor(userPrompt) {
    if (userPrompt.includes("BATCH_READ_AND_FILTER")) {
      return {
        name: "codemode",
        args: {
          code: [
            "const [a, b] = await Promise.all([",
            "  tools.read({ path: 'a.txt' }),",
            "  tools.read({ path: 'b.txt' })",
            "]);",
            "const out = await tools.bash({",
            "  command: `node -e \"for (let i = 1; i <= 200; i++) console.log(i === 42 || i === 188 ? 'MATCH:' + i : 'NOISE:' + i + ':' + 'x'.repeat(80));\"`",
            "});",
            "const textOut = typeof out === 'string' ? out : out.output;",
            "const matches = textOut.split(/\\r?\\n/).filter((l) => l.startsWith('MATCH:'));",
            "return { a: a.trim(), b: b.trim(), matches };"
          ].join("\n")
        }
      };
    }
    if (userPrompt.includes("EDIT_AND_GUARD")) {
      return {
        name: "codemode",
        args: {
          code: [
            "await tools.edit({ path: 'target.txt', edits: [{ oldText: 'alpha', newText: 'beta' }] });",
            "let blocked = '';",
            "try {",
            `  await tools.write({ path: ${JSON.stringify(outsideEscapeFile)}, content: 'forbidden' });`,
            "} catch (err) {",
            "  blocked = String(err && err.message ? err.message : err);",
            "}",
            "return { edited: true, blocked };"
          ].join("\n")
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
const runtimeOptions = {
  sessionKey: "codemode-replay",
  projectId: "fixture",
  projectName: "fixture",
  piBin: piInfo.path,
  piVersion: piInfo.version,
  agentDir,
  cwd,
  sessionDir,
  execution,
  offline: true
};

let rt = new SessionRuntime(runtimeOptions);
let reloadedRt;

try {
  await rt.ensureStarted();
  assert.equal(rt.getSnapshot().model?.provider, "local-mock");
  await rt.setPermissionMode("ask-risky");

  // 1. Codemode is active by default in ask-risky; parallel reads + noisy bash filtered in JS.
  const { turn: turn1 } = await runTurn(rt, "BATCH_READ_AND_FILTER");
  const req1 = mock.requests[0];
  const req1ToolNames = (req1.tools ?? []).map((t) => t.function?.name);
  assert.ok(req1ToolNames.includes("codemode"), `Expected codemode in tools, got: ${req1ToolNames.join(", ")}`);

  const req2 = mock.requests[1];
  const toolReply1 = String(req2.messages.findLast((m) => m.role === "tool")?.content ?? "");
  assert.ok(toolReply1.includes("MATCH:42") && toolReply1.includes("MATCH:188"), `Unexpected filtered output: ${toolReply1}`);
  assert.ok(!toolReply1.includes("NOISE:"), "Raw noisy bash output leaked to model");
  assert.ok(Buffer.byteLength(toolReply1, "utf8") < 1024, `Expected compact codemode output, got ${Buffer.byteLength(toolReply1, "utf8")} bytes`);

  assert.equal(turn1.toolCalls.length, 1, "Nested calls must not pollute top-level turn.toolCalls");
  assert.equal(turn1.toolCalls[0].toolName, "codemode");
  assert.equal(turn1.toolCalls[0].nestedCalls?.length, 3);
  assert.deepEqual(
    turn1.toolCalls[0].nestedCalls.map((c) => c.toolName).sort(),
    ["bash", "read", "read"]
  );
  assert.ok(turn1.toolCalls[0].nestedCalls.every((c) => c.status === "completed"));

  // 2. Nested edit records diff + revert snapshot; nested out-of-root write triggers ask-risky dialog and is blocked on deny.
  const { turn: turn2, dialogs: turn2Dialogs } = await runTurn(rt, "EDIT_AND_GUARD", {
    onDialog(dialog) {
      assert.equal(dialog.method, "select");
      return { value: "拒绝执行" };
    }
  });
  assert.equal(turn2Dialogs.length, 1, `Expected exactly 1 permission dialog for out-of-root write, got ${turn2Dialogs.length}`);
  assert.ok(turn2Dialogs[0].title?.includes("高危操作确认"), `Unexpected dialog title: ${turn2Dialogs[0].title}`);
  assert.equal(readFileSync(join(cwd, "target.txt"), "utf8"), "line1\nbeta\nline3\n");
  assert.equal(existsSync(outsideEscapeFile), false, "Out-of-root write inside codemode must be blocked");

  const toolReply2 = String(mock.requests[3].messages.findLast((m) => m.role === "tool")?.content ?? "");
  assert.ok(toolReply2.includes("高危确认模式") || toolReply2.includes("拒绝") || toolReply2.includes("blocked"), `Expected blocked reason, got: ${toolReply2}`);

  assert.equal(turn2.toolCalls.length, 1);
  assert.equal(turn2.toolCalls[0].nestedCalls?.length, 2);
  const nestedEdit = turn2.toolCalls[0].nestedCalls.find((c) => c.toolName === "edit");
  const nestedWrite = turn2.toolCalls[0].nestedCalls.find((c) => c.toolName === "write");
  assert.equal(nestedEdit?.status, "completed");
  assert.equal(nestedEdit?.filePath, "target.txt");
  assert.equal(nestedWrite?.status, "error");
  assert.equal(nestedWrite?.isError, true);

  const fileChange = turn2.fileChanges?.find((f) => f.path === "target.txt");
  assert.ok(fileChange, `Expected target.txt in turn2.fileChanges: ${JSON.stringify(turn2.fileChanges)}`);
  assert.equal(fileChange.source, "edit");
  assert.equal(fileChange.added, 1);
  assert.equal(fileChange.removed, 1);
  assert.equal(fileChange.revertible, true);

  const diffRes = await rt.getTurnFileDiff(turn2.id, "target.txt");
  assert.ok(diffRes?.diff.includes("-alpha") && diffRes?.diff.includes("+beta"), `Unexpected diff: ${diffRes?.diff}`);

  const revertRes = await rt.revertTurnFiles(turn2.id);
  assert.ok(revertRes.revertedPaths.includes("target.txt"));
  assert.equal(readFileSync(join(cwd, "target.txt"), "utf8"), "line1\nalpha\nline3\n");

  // 3. Read-only mode removes codemode from active tools (fail-closed).
  await rt.setPermissionMode("read-only");
  const beforeRoCount = mock.requests.length;
  await runTurn(rt, "CHECK_READ_ONLY");
  const roToolNames = (mock.requests[beforeRoCount].tools ?? []).map((t) => t.function?.name);
  assert.ok(!roToolNames.includes("codemode"), `Expected codemode removed in read-only, got: ${roToolNames.join(", ")}`);

  // 4. Disabling enableCodemode removes codemode even in standard mode.
  await rt.setPermissionMode("standard");
  rt.configureExecution({ ...execution.view(), enableCodemode: false });
  await wait(150);
  const beforeDisabledCount = mock.requests.length;
  await runTurn(rt, "CHECK_DISABLED_CODEMODE");
  const disabledToolNames = (mock.requests[beforeDisabledCount].tools ?? []).map((t) => t.function?.name);
  assert.ok(!disabledToolNames.includes("codemode"), `Expected codemode removed when enableCodemode=false, got: ${disabledToolNames.join(", ")}`);

  // 5. Reloading the saved Pi JSONL restores nestedCalls on both codemode turns.
  const sessionFile = rt.getSnapshot().sessionFile;
  assert.ok(sessionFile, "Expected persisted sessionFile");
  await rt.shutdown();

  reloadedRt = new SessionRuntime({ ...runtimeOptions, sessionFile });
  await reloadedRt.ensureStarted();
  const reloadedTurns = reloadedRt.getSnapshot().turns;
  assert.equal(reloadedTurns.length, 4);
  assert.equal(reloadedTurns[0].toolCalls[0].nestedCalls?.length, 3);
  assert.equal(reloadedTurns[1].toolCalls[0].nestedCalls?.length, 2);
  assert.equal(reloadedTurns[1].toolCalls[0].nestedCalls[0].status, "completed");
  assert.equal(reloadedTurns[1].toolCalls[0].nestedCalls[1].status, "error");

  console.log(JSON.stringify({
    piVersion: piInfo.version,
    compactReplyBytes: Buffer.byteLength(toolReply1, "utf8"),
    turn1Nested: turn1.toolCalls[0].nestedCalls.length,
    turn2Nested: turn2.toolCalls[0].nestedCalls.length,
    reverted: revertRes.revertedPaths,
    readOnlyBlocked: !roToolNames.includes("codemode"),
    toggleDisabled: !disabledToolNames.includes("codemode"),
    reloadedNestedCounts: [
      reloadedTurns[0].toolCalls[0].nestedCalls.length,
      reloadedTurns[1].toolCalls[0].nestedCalls.length
    ]
  }));
} finally {
  if (reloadedRt) await reloadedRt.shutdown();
  await rt.shutdown();
  await mock.close();
  rmSync(root, { recursive: true, force: true });
}
