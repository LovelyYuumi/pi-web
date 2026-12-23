// Run after npm run build. Real Pi 1.11+ offline replay eval for M3 LSP Code Intelligence & Post-Edit Diagnostics.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";

const dist = resolve("dist");
const { SessionRuntime } = await import(pathToFileURL(join(dist, "server/session-runtime.js")).href);
const { ExecutionPolicy } = await import(pathToFileURL(join(dist, "server/execution-policy.js")).href);
const { LspManager } = await import(pathToFileURL(join(dist, "server/lsp-manager.js")).href);
const { resolvePiBinary } = await import(pathToFileURL(join(dist, "pi/discovery.js")).href);

const piInfo = resolvePiBinary(process.env.PI_WEB_PI_BIN);
assert.ok(piInfo.compatible, `Incompatible Pi binary at ${piInfo.path} (${piInfo.version})`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-m3-eval-")));
const cwd = join(root, "workspace");
const agentDir = join(root, "agent");
const sessionDir = join(root, "sessions");
for (const dir of [join(cwd, "src"), agentDir, sessionDir]) {
  mkdirSync(dir, { recursive: true });
}

writeFileSync(
  join(cwd, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      noEmit: true
    },
    include: ["src/**/*.ts"]
  }),
  "utf8"
);
writeFileSync(
  join(cwd, "src", "calc.ts"),
  [
    "export function computeTotal(price: number, qty: number): number {",
    "  return price * qty;",
    "}",
    ""
  ].join("\n"),
  "utf8"
);
writeFileSync(
  join(cwd, "src", "order.ts"),
  [
    'import { computeTotal } from "./calc.js";',
    "",
    "export const preexistingBroken: number = 'already-broken-before-edit';",
    "export const subtotal = computeTotal(10, 2);",
    ""
  ].join("\n"),
  "utf8"
);

const mock = await startMockOpenAiServer({
  toolFor(userPrompt) {
    if (userPrompt.includes("LSP_READONLY_REFS")) {
      return {
        name: "lsp",
        args: { action: "references", path: "src/calc.ts", line: 1, column: 18 }
      };
    }
    if (userPrompt.includes("LSP_INTRODUCE_ERR")) {
      return {
        name: "edit",
        args: {
          path: "src/order.ts",
          oldText: "export const subtotal = computeTotal(10, 2);",
          newText: "export const subtotal = computeTotal(10, 'wrong-type');"
        }
      };
    }
    if (userPrompt.includes("LSP_FIX_ERR")) {
      return {
        name: "edit",
        args: {
          path: "src/order.ts",
          oldText: "export const subtotal = computeTotal(10, 'wrong-type');",
          newText: "export const subtotal = computeTotal(10, 5);"
        }
      };
    }
    if (userPrompt.includes("LSP_CODEMODE_HOVER")) {
      return {
        name: "codemode",
        args: {
          code: `const res = await tools.lsp({ action: "hover", path: "src/order.ts", line: 4, column: 28 }); return { ok: res.ok, available: res.available, hover: res.hover };`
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

async function runTurn(rt, message, timeoutMs = 25_000) {
  const reqBefore = mock.requests.length;
  await rt.sendPrompt({ message });
  const deadline = Date.now() + timeoutMs;
  while (rt.isBusy && Date.now() < deadline) {
    await wait(30);
  }
  assert.equal(rt.isBusy, false, `Turn timed out: ${message}`);
  const toolResultMsg = mock.requests[reqBefore + 1]?.messages?.findLast((m) => m.role === "tool");
  const toolText = typeof toolResultMsg?.content === "string"
    ? toolResultMsg.content
    : Array.isArray(toolResultMsg?.content)
      ? toolResultMsg.content.map((c) => c?.text ?? "").join("\n")
      : "";
  return { turn: rt.getSnapshot().turns.at(-1), toolText };
}

const execution = new ExecutionPolicy();
const lspManager = new LspManager({ agentDirOverride: agentDir });
let rt;

try {
  rt = new SessionRuntime({
    sessionKey: "m3-lsp-eval",
    projectId: "fixture",
    projectName: "fixture",
    piBin: piInfo.path,
    piVersion: piInfo.version,
    agentDir,
    cwd,
    sessionDir,
    execution,
    lspManager,
    offline: true,
    approveMode: "approve"
  });
  await rt.ensureStarted();

  // 1. Read-only mode: `lsp` is allowed and returns cross-file references!
  await rt.setPermissionMode("read-only");
  const { toolText: refsOut } = await runTurn(rt, "LSP_READONLY_REFS");
  assert.ok(refsOut.includes("src/order.ts:4"), `Expected cross-file reference in src/order.ts:4, got: ${refsOut}`);

  // 2. Standard mode: edit introducing TS2345 injects ONLY the newly introduced error (NOT pre-existing TS2322)
  await rt.setPermissionMode("standard");
  const startedAt = Date.now();
  const { toolText: errEditOut } = await runTurn(rt, "LSP_INTRODUCE_ERR");
  const editDiagElapsedMs = Date.now() - startedAt;
  assert.ok(
    errEditOut.includes("[LSP Diagnostics · 1 newly introduced error(s) in src/order.ts]"),
    `Expected incremental post-edit LSP error block, got: ${errEditOut}`
  );
  assert.ok(errEditOut.includes("TS2345"), `Expected TS2345 in post-edit diagnostics, got: ${errEditOut}`);
  assert.ok(!errEditOut.includes("TS2322"), `Pre-existing TS2322 must NOT be re-injected, got: ${errEditOut}`);

  // 3. Fixing the error produces ZERO diagnostic noise
  const { toolText: fixEditOut } = await runTurn(rt, "LSP_FIX_ERR");
  assert.ok(!fixEditOut.includes("[LSP Diagnostics"), `Fixed edit should not inject diagnostics, got: ${fixEditOut}`);

  // 4. Codemode structured `tools.lsp(...)` call receives structured object
  const { toolText: codemodeOut } = await runTurn(rt, "LSP_CODEMODE_HOVER");
  assert.ok(codemodeOut.includes("computeTotal"), `Expected computeTotal hover inside codemode, got: ${codemodeOut}`);

  assert.equal(lspManager.getActiveInstances().length, 1, "Expected exactly 1 warm tsserver instance for workspace");

  console.log(JSON.stringify({
    piVersion: piInfo.version,
    readOnlyLspRefs: true,
    postEditNewErrorOnly: true,
    fixedEditZeroNoise: true,
    codemodeLspStructured: true,
    editDiagElapsedMs
  }));
} finally {
  if (rt) await rt.shutdown();
  await lspManager.shutdownAll();
  assert.equal(lspManager.getActiveInstances().length, 0, "Expected 0 active LSP processes after shutdownAll");
  await mock.close();
  rmSync(root, { recursive: true, force: true });
}
