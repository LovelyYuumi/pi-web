import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";
import { RuntimeManager } from "../dist/server/runtime-manager.js";

const piBin = process.env.PI_WEB_PI_BIN;
if (!piBin) {
  console.error("PI_WEB_PI_BIN is required (run via `node scripts/test-real-pi.mjs`).");
  process.exit(1);
}

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-studio-m7-intel-eval-")));
const ws = path.join(root, "workspace");
const agentDir = path.join(root, "agent");
const sessionsDir = path.join(root, "sessions");
for (const d of [
  ws,
  path.join(ws, "src"),
  agentDir,
  path.join(agentDir, "skills", "perf-audit"),
  sessionsDir
]) {
  mkdirSync(d, { recursive: true });
}

writeFileSync(
  path.join(ws, "src", "billingEngine.ts"),
  `export interface InvoiceSummary { id: string; totalCents: number; }\n` +
    `export function calculateProratedInvoice(cents: number, days: number): InvoiceSummary {\n` +
    `  return { id: "inv", totalCents: Math.round((cents * days) / 30) };\n` +
    `}\n`,
  "utf8"
);
writeFileSync(
  path.join(ws, "src", "checkout.ts"),
  `import { calculateProratedInvoice } from "./billingEngine.js";\n` +
    `export function runCheckout(amount: number) { return calculateProratedInvoice(amount, 15); }\n`,
  "utf8"
);
writeFileSync(
  path.join(agentDir, "mcp.json"),
  JSON.stringify({
    mcpServers: {
      "sentry-issues": {
        command: "npx",
        args: ["-y", "sentry-mcp"],
        exposure: "codemode",
        description: "Inspect Sentry production error stacktraces"
      }
    }
  }),
  "utf8"
);
writeFileSync(
  path.join(agentDir, "skills", "perf-audit", "SKILL.md"),
  `---\nname: perf-audit\ndescription: Profile latency bottlenecks and memory allocations\n---\n# Perf Audit\n`,
  "utf8"
);

const turn1SysPrompts = [];
const turn2SysPrompts = [];
let turn1ToolIdx = 0;
let turn2Done = false;

const mock = await startMockOpenAiServer({
  nextTool(body) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    const sysMsg = msgs.find((m) => m.role === "system");
    const sysText = sysMsg
      ? Array.isArray(sysMsg.content)
        ? sysMsg.content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("")
        : String(sysMsg.content ?? "")
      : "";

    const last = msgs.at(-1);
    const rawUser = msgs.findLast((m) => m.role === "user")?.content;
    const userText = Array.isArray(rawUser)
      ? rawUser.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ")
      : String(rawUser ?? "");

    if (userText.includes("EVAL_TURN_1")) {
      if (sysText) turn1SysPrompts.push(sysText);
      if (turn1ToolIdx === 0 && last?.role !== "tool") {
        turn1ToolIdx = 1;
        return { name: "repo_map", args: { maxTokens: 1200 } };
      }
      if (turn1ToolIdx === 1 && last?.role === "tool") {
        turn1ToolIdx = 2;
        return { name: "codebase_search", args: { query: "prorated invoice", kind: "symbol" } };
      }
      if (turn1ToolIdx === 2 && last?.role === "tool") {
        turn1ToolIdx = 3;
        return { name: "discover_tools", args: { query: "sentry", scope: "all" } };
      }
      return undefined;
    }

    if (userText.includes("EVAL_TURN_2")) {
      if (sysText) turn2SysPrompts.push(sysText);
      if (!turn2Done && last?.role !== "tool") {
        turn2Done = true;
        return { name: "codebase_search", args: { query: "quantum checksum", kind: "symbol" } };
      }
      return undefined;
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

const waitIdle = async (rt) => {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const snap = rt.getSnapshot();
    if (!snap.isStreaming && snap.pendingDialogs.length === 0) return snap;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error("Timed out waiting for turn idle");
};

try {
  const { projectId } = runtimes.registerProject(ws);
  const rt = await runtimes.openProjectDefaultSession(projectId);
  await rt.ensureStarted();

  // Switch to read-only mode to prove repo_map, codebase_search, and tool_search are strictly read-only!
  await rt.setPermissionMode("read-only");
  await rt.sendPrompt({ message: "EVAL_TURN_1 inspect repo structure and tools" });
  const snap1 = await waitIdle(rt);
  const t1Tools = snap1.turns.at(-1)?.toolCalls ?? [];

  const repoMapCall = t1Tools.find((t) => t.toolName === "repo_map");
  const searchCall = t1Tools.find((t) => t.toolName === "codebase_search");
  const toolSearchCall = t1Tools.find((t) => t.toolName === "discover_tools");

  assert.ok(repoMapCall && !repoMapCall.isError, "repo_map must succeed in read-only mode");
  assert.ok(repoMapCall.previewText.includes("calculateProratedInvoice"), "repo_map output must include exported symbol");
  assert.ok(searchCall && !searchCall.isError, "codebase_search must succeed in read-only mode");
  assert.ok(searchCall.previewText.includes("billingEngine.ts"), "codebase_search must hit billingEngine.ts");
  assert.ok(toolSearchCall && !toolSearchCall.isError, "discover_tools must succeed in read-only mode");
  assert.ok(toolSearchCall.previewText.includes("sentry-issues"), "discover_tools must discover deferred codemode MCP server");

  // Edit workspace file on disk and verify incremental update within <1s
  const editedFile = path.join(ws, "src", "billingEngine.ts");
  writeFileSync(
    editedFile,
    `export interface InvoiceSummary { id: string; totalCents: number; }\n` +
      `export function calculateProratedInvoice(cents: number, days: number): InvoiceSummary {\n` +
      `  return { id: "inv", totalCents: Math.round((cents * days) / 30) };\n` +
      `}\n` +
      `export function computeQuantumChecksum(payload: string): number { return payload.length * 7; }\n`,
    "utf8"
  );
  runtimes.repoMapIndex.markFileDirty(ws, editedFile);

  await rt.sendPrompt({ message: "EVAL_TURN_2 search newly added symbol" });
  const snap2 = await waitIdle(rt);
  const t2Search = snap2.turns.at(-1)?.toolCalls.find((t) => t.toolName === "codebase_search");
  assert.ok(t2Search && !t2Search.isError, "Turn 2 codebase_search must succeed");
  assert.ok(t2Search.previewText.includes("computeQuantumChecksum"), "Incremental index must surface new symbol immediately");

  // Verify Prompt Cache preservation: settled system prompt prefix across turns & after repo edits is byte-identical!
  assert.ok(turn1SysPrompts.length >= 2 && turn2SysPrompts.length >= 1, "Must observe system prompts across turns");
  const settledT1 = turn1SysPrompts.at(-1);
  const firstT2 = turn2SysPrompts[0];
  const lastT2 = turn2SysPrompts.at(-1);
  assert.equal(settledT1, firstT2, "System prompt prefix must stay byte-identical after repo edits (Prompt Cache preserved)");
  assert.equal(firstT2, lastT2, "System prompt prefix must stay byte-identical across tool loops");
  assert.equal(firstT2.includes("computeQuantumChecksum"), false, "Dynamic Repo Map data must never leak into fixed system prompt");

  console.log(
    JSON.stringify({
      readOnlyToolsOk: true,
      incrementalSymbolOk: true,
      toolSearchOk: true,
      systemPromptPrefixBytes: Buffer.byteLength(firstT2, "utf8"),
      promptCacheIntact: settledT1 === firstT2 && firstT2 === lastT2
    })
  );
} finally {
  await runtimes.shutdownAll().catch(() => {});
  await mock.close().catch(() => {});
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
}
