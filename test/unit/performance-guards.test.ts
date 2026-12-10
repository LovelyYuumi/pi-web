import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer, type StartedServer } from "../../src/daemon.js";
import { ProviderAuthManager } from "../../src/pi/provider-auth.js";
import { clearPiSchemaCache, resolvePiSchema } from "../../src/pi/schema-validator.js";
import { clearPiSpawnCache, resolvePiInvocation } from "../../src/platform/pi-spawn.js";
import { classifySettingsImpact } from "../../src/server/config-routes.js";
import { RuntimeManager } from "../../src/server/runtime-manager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  clearPiSchemaCache();
  clearPiSpawnCache();
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function createCountingPiScript(tmpDir: string, logPath: string): string {
  const scriptPath = path.join(tmpDir, "counting-pi.mjs");
  const script = `#!/usr/bin/env node
import fs from "node:fs";
import readline from "node:readline";

const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");

if (args.includes("auth") && args.includes("login") && args.includes("__probe_providers__")) {
  process.stderr.write("Unknown provider. Providers: openai, anthropic, google, deepseek, openrouter, groq, xai, mistral, moonshotai, minimax\\n");
  process.exit(1);
}

if (args.includes("auth") && args.includes("check")) {
  const idx = args.indexOf("--provider");
  const provider = idx >= 0 ? args[idx + 1] : "";
  if (provider === "openai") {
    process.stdout.write(JSON.stringify({ status: "ready", authType: "api_key" }) + "\\n");
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({ status: "not_ready" }) + "\\n");
  process.exit(1);
}

if (args.includes("--mode") && args.includes("rpc")) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let cmd;
    try { cmd = JSON.parse(line); } catch { return; }
    if (cmd.type === "get_available_models") {
      process.stdout.write(JSON.stringify({
        id: cmd.id,
        type: "response",
        command: "get_available_models",
        success: true,
        data: {
          models: [{
            id: "gpt-4o",
            name: "GPT-4o",
            provider: "openai",
            api: "openai-responses",
            reasoning: false,
            input: ["text"],
            contextWindow: 128000,
            maxTokens: 16384
          }]
        }
      }) + "\\n");
    }
  });
  rl.on("close", () => process.exit(0));
}
`;
  fs.writeFileSync(scriptPath, script, { encoding: "utf8", mode: 0o755 });
  return scriptPath;
}

async function authenticate(server: StartedServer, projectId: string) {
  const handoff = server.auth.mintHandoff(projectId);
  const ex = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: server.url },
    body: JSON.stringify({ code: handoff.handoffCode })
  });
  expect(ex.status).toBe(200);
  const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = (await ex.json()) as { csrfToken: string };
  return {
    "Content-Type": "application/json",
    Origin: server.url,
    Cookie: cookie,
    "x-pi-web-csrf": csrfToken
  };
}

describe("Performance regression guards", () => {
  it("avoids spawning pi auth check for unconfigured providers and coalesces concurrent listProviders calls", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perf-auth-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    // Only configure openai in auth.json; leave all other built-ins unconfigured.
    fs.writeFileSync(
      path.join(agentDir, "auth.json"),
      JSON.stringify({ openai: { type: "api_key", key: "sk-test-placeholder" } }),
      "utf8"
    );

    const logPath = path.join(tmp, "calls.jsonl");
    const piBin = createCountingPiScript(tmp, logPath);
    const mgr = new ProviderAuthManager({ piBin, agentDirOverride: agentDir });

    // Clear known provider env vars in this test scope so only auth.json signals openai.
    const savedEnv: Record<string, string | undefined> = {};
    for (const key of [
      "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN",
      "GEMINI_API_KEY", "GOOGLE_API_KEY", "DEEPSEEK_API_KEY", "OPENROUTER_API_KEY",
      "GROQ_API_KEY", "XAI_API_KEY", "MISTRAL_API_KEY", "MOONSHOT_API_KEY", "MINIMAX_API_KEY"
    ]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    cleanups.push(() => {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    const [r1, r2, r3] = await Promise.all([
      mgr.listProviders([]),
      mgr.listProviders([]),
      mgr.listProviders([])
    ]);
    expect(r1.find((p) => p.id === "openai")?.status).toBe("ready");
    expect(r2.find((p) => p.id === "anthropic")?.status).toBe("not_ready");
    expect(r3.length).toBeGreaterThanOrEqual(10);

    const calls = fs.readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
    const checkCalls = calls.filter((a) => a.includes("auth") && a.includes("check"));
    // Must check ONLY openai once across 3 concurrent calls (never 10x3 = 30 spawns).
    expect(checkCalls).toHaveLength(1);
    expect(checkCalls[0]).toContain("openai");
  });

  it("coalesces concurrent cold getAvailableModelsSnapshot probes with lightweight flags and caches results", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perf-models-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    const logPath = path.join(tmp, "probe-calls.jsonl");
    const piBin = createCountingPiScript(tmp, logPath);
    const runtimes = new RuntimeManager({
      piBin,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      idleTimeoutMs: 0
    });
    cleanups.push(() => runtimes.shutdownAll());

    const [m1, m2, m3] = await Promise.all([
      runtimes.getAvailableModelsSnapshot(),
      runtimes.getAvailableModelsSnapshot(),
      runtimes.getAvailableModelsSnapshot()
    ]);
    expect(m1).toHaveLength(1);
    expect(m2).toHaveLength(1);
    expect(m3).toHaveLength(1);

    // 4th call should hit the in-memory cache with zero additional spawns.
    const m4 = await runtimes.getAvailableModelsSnapshot();
    expect(m4).toHaveLength(1);

    const calls = fs.readFileSync(logPath, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--no-mcp");
    expect(calls[0]).toContain("--no-session");
  });

  it("classifies settings patches into L0 zero-reload, L1 live RPC, and L2 lazy reload", () => {
    expect(classifySettingsImpact({ hideThinkingBlock: true, theme: "dark" })).toEqual({
      requiresReload: false,
      livePatch: {}
    });
    expect(
      classifySettingsImpact({
        steeringMode: "all",
        followUpMode: "one-at-a-time",
        compaction: { enabled: false },
        retry: { enabled: true }
      })
    ).toEqual({
      requiresReload: false,
      livePatch: {
        steeringMode: "all",
        followUpMode: "one-at-a-time",
        autoCompaction: false,
        autoRetry: true
      }
    });
    expect(classifySettingsImpact({ compaction: { enabled: true, reserveTokens: 8192 } }).requiresReload).toBe(true);
    expect(classifySettingsImpact({ httpProxy: "http://127.0.0.1:7890" }).requiresReload).toBe(true);
    expect(classifySettingsImpact({}, ["httpProxy"]).requiresReload).toBe(true);
    expect(classifySettingsImpact({}, ["hideThinkingBlock"]).requiresReload).toBe(false);
  });

  it("caches resolved Pi schemas and Windows invocation lookups", () => {
    clearPiSchemaCache();
    const s1 = resolvePiSchema("settings");
    const s2 = resolvePiSchema("settings");
    expect(s1).toBe(s2);

    clearPiSchemaCache();
    const s3 = resolvePiSchema("settings");
    expect(s3).not.toBe(s1);

    clearPiSpawnCache();
    const inv1 = resolvePiInvocation("C:\\tools\\pi.js", ["--version"], "win32");
    const inv2 = resolvePiInvocation("C:\\tools\\pi.js", ["--mode", "rpc"], "win32");
    expect(inv1.file).toBe(process.execPath);
    expect(inv1.args).toEqual(["C:\\tools\\pi.js", "--version"]);
    expect(inv2.args).toEqual(["C:\\tools\\pi.js", "--mode", "rpc"]);
  });

  it("keeps PUT /api/models/config and PUT /api/config/settings non-blocking without eager Pi restarts", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perf-save-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const proj = path.join(tmp, "repo");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      idleTimeoutMs: 0,
      stateDir: path.join(tmp, "state")
    });
    cleanups.push(() => server.stop());

    const project = server.runtimes.registerProject(proj);
    const rt = await server.runtimes.openProjectDefaultSession(project.projectId);
    const headers = await authenticate(server, project.projectId);

    // 1. Model scope change (settings.json) must NOT reload or mark runtime stale.
    const modelRes = await fetch(`${server.url}/api/models/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabledModels: ["fake-openai/fake-fast"], defaultThinkingLevel: "medium" })
    });
    expect(modelRes.status).toBe(200);
    expect(rt.hasPendingConfigReload).toBe(false);
    expect(rt.hasStaleModelsSignature()).toBe(false);

    // 2. L0/L1 settings patch must NOT restart or defer reload.
    const liveRes = await fetch(`${server.url}/api/config/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ scope: "global", patch: { hideThinkingBlock: true, steeringMode: "all" } })
    });
    expect(liveRes.status).toBe(200);
    const liveJson = (await liveRes.json()) as { reloaded: number; deferred: number };
    expect(liveJson.reloaded).toBe(0);
    expect(liveJson.deferred).toBe(0);
    expect(rt.hasPendingConfigReload).toBe(false);

    // 3. L2 settings patch must return immediately with reloaded=0 and mark runtime for lazy reload.
    const lazyRes = await fetch(`${server.url}/api/config/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ scope: "global", patch: { bashTimeout: 45 } })
    });
    expect(lazyRes.status).toBe(200);
    const lazyJson = (await lazyRes.json()) as { reloaded: number; deferred: number };
    expect(lazyJson.reloaded).toBe(0);
    expect(lazyJson.deferred).toBeGreaterThanOrEqual(1);
    expect(rt.hasPendingConfigReload).toBe(true);
  });
});
