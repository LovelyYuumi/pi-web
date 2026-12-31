import { displaySessionEnv } from "../../extensions/qoder/session-env.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computerControlsStatus } from "../../src/pi/computer-controls.js";
import { managedWebTools } from "../../extensions/qoder/web-tools.mjs";
import { startPiWebServer } from "../../src/daemon.js";
import { resolvePiInvocation } from "../../src/platform/pi-spawn.js";
import { SessionRuntime } from "../../src/server/session-runtime.js";
import { PiRpcProcess } from "../../src/pi/rpc-process.js";
import { startMockOpenAiServer } from "../fixtures/mock-openai.mjs";

function runAsyncPi(args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const invocation = resolvePiInvocation("pi", args);
    const child = spawn(invocation.file, invocation.args, {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`pi timed out after ${opts.timeoutMs ?? 15000}ms`));
    }, opts.timeoutMs ?? 15_000);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

const cleanups: Array<() => Promise<void> | void> = [];
const FIXTURE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmKkAAAAASUVORK5CYII=";

function configureFixtureQoder(tmp: string): string {
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  const fixtureSrc = fs.readFileSync(new URL("../fixtures/fake-qoder.mjs", import.meta.url), "utf8");
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(bin, "fake-qoder.mjs"), fixtureSrc, "utf8");
    fs.writeFileSync(path.join(bin, "qoder.cmd"), `@node "%~dp0\\fake-qoder.mjs" %*\r\n`, "utf8");
  } else {
    fs.writeFileSync(path.join(bin, "qoder"), "#!/usr/bin/env node\n" + fixtureSrc, { mode: 0o700 });
  }
  const accountFile = path.join(tmp, "fake-qoder-account");
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
  vi.stubEnv("PI_WEB_FAKE_QODER_ACCOUNT", accountFile);
  vi.stubEnv("PI_WEB_FAKE_QODER_IMAGE", FIXTURE_PNG);
  return accountFile;
}

function configureFixtureImageProvider(agentDir: string) {
  fs.mkdirSync(path.join(agentDir, "extensions"), { recursive: true });
  fs.writeFileSync(path.join(agentDir, "extensions", "fixture-images.js"), `
    export default function (pi) {
      pi.registerProvider("fixture", {
        apiKey: "fixture-only-secret",
        models: [{ type: "image", id: "one", name: "Fixture Image", api: "fixture-image", baseUrl: "https://example.invalid",
          input: ["text"], output: ["image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        images: { "fixture-image": { async generateImages() {
          return { output: [{ type: "image", data: "${FIXTURE_PNG}", mimeType: "image/png" }], stopReason: "stop" };
        } } }
      });
    }
  `);
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

it("connects Qoder through real Pi, forwards web tools, and preserves an image requested in ordinary chat", async () => {
  const started = Date.now();
  const trace = (stage: string) => console.error(`QODER +${Date.now() - started}ms ${stage}`);
  trace("starting");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-real-qoder-"));
  cleanups.push(() => fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const accountFile = configureFixtureQoder(tmp);
  vi.stubEnv("PI_SKIP_VERSION_CHECK", "1");
  vi.stubEnv("PI_STUDIO_CODEX_BIN", path.join(tmp, "unused-codex"));
  cleanups.push(() => vi.unstubAllEnvs());

  const agentDir = path.join(tmp, "agent");
  configureFixtureImageProvider(agentDir);
  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    agentDirOverride: agentDir,
    sessionDirOverride: path.join(tmp, "sessions"),
    writeStateFiles: false,
    idleTimeoutMs: 0
  });
  cleanups.push(() => server.stop());

  const { projectId } = server.runtimes.registerProject(tmp);
  trace("server started");
  const { handoffCode } = server.auth.mintHandoff(projectId);
  const exchange = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { Origin: server.url, "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoffCode })
  });
  const cookie = exchange.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = await exchange.json() as { csrfToken: string };
  const headers = { Cookie: cookie, Origin: server.url, "x-pi-web-csrf": csrfToken };
  expect((await fetch(`${server.url}/api/agents/qoder/connect`, { headers, method: "POST" })).status).toBe(202);
  await vi.waitFor(async () => {
    const text = await (await fetch(`${server.url}/api/agents`, { headers })).text();
    expect(text).not.toContain("fictional-device-token");
    const qoder = JSON.parse(text).agents.find((agent: { id: string }) => agent.id === "qoder");
    expect(qoder).toMatchObject({
      extensionInstalled: true,
      setup: { phase: "ready" },
      models: [{ id: "auto" }, { id: "test-selected" }]
    });
  }, { timeout: 12_000 });

  trace("Qoder ready");
  const mcpServers = managedWebTools(agentDir);
  for (const { args: [entry] } of Object.values(mcpServers)) {
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "");
  }
  const mcpFile = path.join(agentDir, "mcp.json");
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers }));
  const mockSessions = () => fs.readFileSync(`${accountFile}.mcp`, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(mockSessions().every((mcp) => mcp.length === 0)).toBe(true);

  const rpc = new PiRpcProcess({ piBin: "pi", cwd: tmp, agentDir, offline: true, extraArgs: ["--no-session", "--no-mcp"] });
  cleanups.push(() => rpc.shutdown());
  await rpc.start();
  const list = await rpc.sendCommand<{ models: Array<{ id: string; provider: string }> }>({ type: "get_available_models" });
  expect(list.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: "test-selected", provider: "qoder-acp" })]));
  await rpc.sendCommand({ type: "set_model", provider: "qoder-acp", modelId: "test-selected" });
  const approvals: string[] = [];
  const answer = vi.fn();
  rpc.on("event", (event) => {
    if (event.type === "agent_end") answer(event);
  });
  rpc.on("extension_ui_request", (event) => {
    if (event.method !== "confirm") return;
    approvals.push(String(event.message));
    rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: event.id, confirmed: true });
  });
  trace("standalone RPC model selected");
  await rpc.sendCommand({ type: "prompt", message: "Verify the ACP path" });
  await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1), { timeout: 8_000 });
  expect(approvals).toEqual(["Read fixture.txt"]);
  expect(JSON.stringify(answer.mock.calls[0])).toContain("Qoder (test-selected, yes): Verify the ACP path");
  expect(mockSessions().at(-1)).toEqual(Object.keys(mcpServers).map((name) => ({
    name, command: process.execPath,
    args: name === "pi-studio-browser" ? mcpServers[name].args : [expect.stringMatching(/pi-studio-qoder[/\\]filtered-web-mcp\.mjs$/), agentDir, name],
    env: name === "pi-studio-browser" ? Object.entries(displaySessionEnv()).map(([name, value]) => ({ name, value })) : []
  })));

  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(mcpServers).map(
    ([name, config]) => [name, { ...config, enabled: false }]
  )) }));
  await rpc.sendCommand({ type: "prompt", message: "Continue without the web tools" });
  await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(2), { timeout: 8_000 });
  expect(mockSessions().at(-1)).toEqual([]);
  // The synthetic launchers only exist to verify ACP forwarding. They do not speak MCP;
  // do not leave them in the native Pi config for the later Studio/image sessions.
  await rpc.shutdown();
  fs.rmSync(mcpFile);

  trace("web tool toggles verified");
  const imageSettings = await (await fetch(`${server.url}/api/images/settings?refresh=1`, { headers })).json();
  expect(imageSettings).toMatchObject({ status: "ready", model: "auto", automatic: "fixture/one",
    models: expect.arrayContaining([{ id: "qoder/image-generation", provider: "qoder", name: "Qoder · ImageGen" }]) });
  const selected = await fetch(`${server.url}/api/images/settings`, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qoder/image-generation" })
  });
  expect(selected.status).toBe(200);

  trace("image settings done");
  // Keep Studio (and the fake Qoder adapter) online, but disable pi.dev startup requests in Pi itself.
  vi.stubEnv("PI_OFFLINE", "1");
  const approvalChat = await server.runtimes.createDraftSession(projectId);
  trace("approval draft created");
  await expect(approvalChat.setModel("qoder-acp", "test-selected")).rejects.toThrow("不支持 Pi 工具拦截守卫");
  trace("approval guarded selection rejected");
  await approvalChat.setPermissionMode("standard");
  trace("approval permission mode set");
  await approvalChat.setModel("qoder-acp", "test-selected");
  trace("approval chat model selected");
  const setApproval = (provider: string, autoApprove: boolean, requestHeaders: Record<string, string> = headers) =>
    fetch(`${server.url}/api/sessions/${encodeURIComponent(approvalChat.sessionKey)}/acp-approval`, {
      method: "POST",
      headers: { ...requestHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ provider, autoApprove })
    });
  expect((await setApproval("qoder-acp", true, { Cookie: cookie, Origin: server.url })).status).toBe(403);
  expect((await setApproval("antigravity-acp", true)).status).toBe(409);
  const storedAcpPolicy = path.join(agentDir, "pi-studio", "acp-permissions.json");
  const readSavedPolicy = () => fs.existsSync(storedAcpPolicy) ? fs.readFileSync(storedAcpPolicy, "utf8") : null;
  const savedPolicy = readSavedPolicy();
  vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY", "1");
  try {
    expect((await setApproval("qoder-acp", true)).status).toBe(409);
    expect(approvalChat.getSnapshot().acpSessionAutoApprove).toEqual([]);
  } finally {
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY", undefined);
  }
  expect((await setApproval("qoder-acp", true)).status).toBe(200);
  expect(approvalChat.getSnapshot().acpSessionAutoApprove).toEqual(["qoder-acp"]);
  trace("first approval chat prompt");
  await approvalChat.sendPrompt({ message: "Verify session-only approval" });
  await vi.waitFor(() => {
    const snapshot = approvalChat.getSnapshot();
    expect(snapshot.pendingDialogs).toEqual([]);
    expect(snapshot.turns[0]?.status).toBe("completed");
    expect(snapshot.turns[0]?.assistantText).toContain("Qoder (test-selected, yes)");
  }, { timeout: 8_000 });
  expect((await setApproval("qoder-acp", false)).status).toBe(200);
  expect(approvalChat.getSnapshot().acpSessionAutoApprove).toEqual([]);
  expect(readSavedPolicy()).toBe(savedPolicy);
  trace("second approval chat prompt");
  await approvalChat.sendPrompt({ message: "Verify approval after revocation" });
  await vi.waitFor(() => expect(approvalChat.getSnapshot().pendingDialogs[0]?.acpPermission).toEqual({ provider: "qoder-acp" }));
  expect((await setApproval("qoder-acp", true)).status).toBe(409);
  await expect(approvalChat.setModel("openai", "fixture-other")).rejects.toThrow("跨供应商模型切换");
  expect(approvalChat.getSnapshot().model?.provider).toBe("qoder-acp");
  const pendingApproval = approvalChat.getSnapshot().pendingDialogs[0]!;
  expect(approvalChat.respondExtensionDialog(pendingApproval.id, { confirmed: true, acpRemember: "session" })).toBe(true);
  expect(approvalChat.getSnapshot().acpSessionAutoApprove).toEqual(["qoder-acp"]);
  expect(readSavedPolicy()).toBe(savedPolicy);
  await vi.waitFor(() => expect(approvalChat.getSnapshot().turns[1]?.status).toBe("completed"));
  trace("shutdown approval chat");
  await approvalChat.shutdown();
  trace("shutdown approval chat done");
  expect(() => approvalChat.setAcpSessionApproval("qoder-acp", true)).toThrow("会话已关闭");

  const chat = await server.runtimes.createDraftSession(projectId);
  await chat.setPermissionMode("standard");
  await chat.setModel("qoder-acp", "test-selected");
  expect(chat.getSnapshot().acpSessionAutoApprove).toEqual([]);
  trace("image chat model selected");
  const imagePrompt = "帮我生成一张红色风筝的图片";
  expect((await chat.sendPrompt({ message: imagePrompt })).disposition).toBe("started");
  await vi.waitFor(() => {
    expect(chat.getSnapshot().pendingDialogs[0]).toMatchObject({
      title: "Qoder · Tool permission",
      acpPermission: { provider: "qoder-acp" }
    });
  });
  const { id } = chat.getSnapshot().pendingDialogs[0]!;
  expect(chat.respondExtensionDialog(id, { confirmed: false, acpRemember: "always" })).toBe(false);
  expect(chat.getSnapshot().pendingDialogs[0]?.id).toBe(id);
  expect(chat.respondExtensionDialog(id, { confirmed: true, acpRemember: "always" })).toBe(true);
  await vi.waitFor(() => {
    const turns = chat.getSnapshot().turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]?.userMessage.text).toBe(imagePrompt);
    expect(turns[0]?.status).toBe("completed");
    expect(turns[0]?.generatedImages).toHaveLength(1);
  }, { timeout: 8_000 });
  trace("image generated");
  // Verify the saved universal ACP permission mode skips future permission dialogs automatically.
  expect((await chat.sendPrompt({ message: "Second turn without popup" })).disposition).toBe("started");
  await vi.waitFor(() => {
    const turns = chat.getSnapshot().turns;
    expect(turns).toHaveLength(2);
    expect(turns[1]?.status).toBe("completed");
    expect(turns[1]?.assistantText).toContain("Qoder (test-selected, bypass): Second turn without popup");
  }, { timeout: 8_000 });
  expect(chat.getSnapshot().pendingDialogs).toEqual([]);
  const updatedAgents = await (await fetch(`${server.url}/api/agents`, { headers })).json() as {
    agents: Array<{ id: string; permissionMode?: string; effectiveAcpPermissionMode?: string }>;
    acpPermissions: { defaultMode: string; providers: Record<string, string> };
  };
  expect(updatedAgents.agents.find((a) => a.id === "qoder")?.permissionMode).toBe("bypass_permissions");
  expect(updatedAgents.acpPermissions.providers["qoder-acp"]).toBe("allow_all");
  expect(mockSessions().at(-1)).toEqual([
    ...(computerControlsStatus(agentDir).driverInstalled ? [{ name: "pi_studio_desktop", type: "http" }] : []),
    { name: "pi_studio_images", type: "http" }
  ]);
  const artifact = chat.getSnapshot().turns[0]!.generatedImages![0]!;
  expect(fs.readFileSync(path.join(tmp, artifact), "base64")).toBe(FIXTURE_PNG);
  expect(fs.readFileSync(`${accountFile}.images`, "utf8")).toBe("ImageGen\n");
  expect(JSON.stringify(chat.getSnapshot())).not.toContain("fixture-private-qoder-request-id");

  trace("persistent approval verified");
  fs.writeFileSync(path.join(tmp, "unchanged.md"), "Unchanged\n");
  expect((await chat.sendPrompt({ message: "Test Qoder file changes" })).disposition).toBe("started");
  await vi.waitFor(() => {
    const { turns, sessionFileChanges } = chat.getSnapshot();
    expect(turns[2]).toMatchObject({
      status: "completed",
      fileChanges: [expect.objectContaining({
        path: "design.md", source: "write", kind: "created", added: 2, removed: 0, revertible: false
      })]
    });
    expect(sessionFileChanges?.map((change) => change.path)).toEqual(["design.md"]);
  }, { timeout: 8_000 });
  const diff = await chat.getTurnFileDiff(chat.getSnapshot().turns[2]!.id, "design.md");
  expect(diff?.diff).toContain("+Final");
  expect(diff?.diff).not.toContain("Draft");
  expect(fs.existsSync(path.join(tmp, "unrelated.md"))).toBe(true);

  trace("file changes verified");
  expect((await chat.sendPrompt({ message: "/generate-image Test an image outside the temporary directory" })).disposition).toBe("handled");
  await vi.waitFor(() => expect(chat.getSnapshot().turns.at(-1)).toMatchObject({
    status: "error", generatedImages: [], errorMessage: "Qoder ImageGen 本次未返回可用的图片。"
  }));
  const copy = await server.runtimes.cloneSession(projectId, server.runtimes.getProjects()[0]!.defaultFolderId, chat.currentSessionId);
  expect(copy.getSnapshot().turns[0]?.generatedImages).toEqual([artifact]);
  const archivedChange = copy.getSnapshot().turns[2]?.fileChanges?.[0];
  expect(archivedChange).toMatchObject({ path: "design.md", kind: "created", added: 2, revertible: false });
  expect(copy.getSnapshot().sessionFileChanges?.map((change) => change.path)).toEqual(["design.md"]);
  expect(await copy.getTurnFileDiff(copy.getSnapshot().turns[2]!.id, "design.md")).toMatchObject({
    path: "design.md", added: 2, revertible: false
  });

  trace("clone verified");
  expect((await chat.sendPrompt({ message: "Test Qoder session blocked" })).disposition).toBe("started");
  await vi.waitFor(() => expect(chat.getSnapshot().turns.at(-1)).toMatchObject({
    status: "error",
    assistantText: "Fixture answer before the block.",
    errorMessage: "Qoder 拦截了本轮请求（406）。请新建会话后继续。"
  }));
  expect(JSON.stringify(chat.getSnapshot())).not.toContain("fixture-private-qoder-blocked-request-id");

  expect((await chat.sendPrompt({ message: "Test Qoder unknown error" })).disposition).toBe("started");
  await vi.waitFor(() => expect(chat.getSnapshot().turns.at(-1)).toMatchObject({
    status: "error", errorMessage: "Qoder rejected the ACP request: session/prompt."
  }));
  expect(JSON.stringify(chat.getSnapshot())).not.toContain("fixture-private-qoder-error");
  trace("body done");
}, 70_000);

it("requests Codex priority on the wire only for an opted-in subscription session", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-fast-test-"));
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(path.join(agentDir, "extensions"), {recursive:true});
  cleanups.push(() => fs.promises.rm(root, {recursive:true,force:true,maxRetries:4}));
  vi.stubEnv("CODEX_HOME", root);
  cleanups.push(() => vi.unstubAllEnvs());
  const claims = Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:"fixture"}})).toString("base64url");
  fs.writeFileSync(path.join(agentDir,"auth.json"), JSON.stringify({
    "openai-codex":{ type:"oauth", access:"mock." + claims + ".mock", refresh:"fixture", expires:4102444800000 }
  }));
  fs.writeFileSync(path.join(agentDir,"settings.json"), JSON.stringify({
    defaultProvider:"openai-codex", defaultModel:"gpt-6.2-sol", transport:"sse", retry:{enabled:false}
  }));
  // Intercept the serialized request inside this isolated Pi child, before any network access.
  fs.writeFileSync(path.join(agentDir,"extensions","offline-capture.js"), `
    import { appendFileSync } from "node:fs";
    import * as zlib from "node:zlib";
    export default function capture(pi) {
      appendFileSync("installed", "ok");
      globalThis.WebSocket = class { constructor() { throw new Error("offline"); } };
      globalThis.fetch = async (_, init) => {
        const data = init?.body;
        if (data) {
          const encoding = new Headers(init.headers).get("content-encoding");
          const bytes = encoding === "zstd" ? (globalThis.Bun ?? zlib).zstdDecompressSync(data) : data;
          const body = JSON.parse(typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes));
          if (body.model) appendFileSync("wire.jsonl", JSON.stringify([body.model, body.service_tier ?? null]) + "\\n");
        }
        return new Response('{"error":{"message":"offline fixture"}}',{status:400,headers:{"content-type":"application/json"}});
      };
    }
  `);
  const create = async (sessionKey: string) => {
    const rt = new SessionRuntime({sessionKey, projectId:"p", projectName:"test", cwd:root, agentDir,
      sessionDir:path.join(root,sessionKey), piBin:"pi", offline:true});
    cleanups.push(() => rt.shutdown());
    await rt.ensureStarted();
    return rt;
  };
  const first = await create("first");
  expect(fs.existsSync(path.join(root,"installed"))).toBe(true);
  const second = await create("second");
  const id = "gpt-6.2-sol";
  expect(first.getSnapshot().codexFast).toBe(false);
  expect(() => first.setCodexFast("wrong-model",true)).toThrow();
  expect(first.setCodexFast(id,true)).toBe(true);
  expect(second.getSnapshot().codexFast).toBe(false);
  for (const [index, rt] of [first, second, first].entries()) {
    if (index === 2) first.setCodexFast(id,false);
    const pending = rt.sendPrompt({message:"offline test"});
    expect(() => rt.setCodexFast(id,false)).toThrow();
    await pending;
    await vi.waitFor(() => expect(rt.isBusy).toBe(false), {timeout:6000});
    expect(rt.getSnapshot().turns.at(-1)?.errorMessage).toContain("offline fixture");
  }
  const wire = fs.readFileSync(path.join(root, "wire.jsonl"), "utf8").trim().split("\n").map(s => JSON.parse(s));
  expect(wire).toEqual([[id,"priority"],[id,null],[id,null]]);
}, 30000);

describe("Real Pi 1.10.0 offline E2E via local mock OpenAI provider", () => {
  it("runs tool-call turn through real pi --mode rpc and resumes a CLI-created session without touching ~/.pi/agent", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-real-pi-"));
    const projDir = path.join(tmp, "sample-project");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, "hello.txt"), "HELLO_FROM_REAL_PI_WORKSPACE\n", "utf8");

    const mockProvider = await startMockOpenAiServer({ responseDelayMs: 100, streamDelayMs: 90 });
    cleanups.push(async () => {
      await mockProvider.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    fs.writeFileSync(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-mock": {
            baseUrl: mockProvider.baseUrl,
            apiKey: "mock-local-key",
            api: "openai-completions",
            models: [
              {
                id: "mock-gpt",
                name: "Mock GPT",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128000,
                maxTokens: 4096
              }
            ]
          }
        }
      }),
      "utf8"
    );

    fs.writeFileSync(
      path.join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "local-mock",
        defaultModel: "mock-gpt"
      }),
      "utf8"
    );

    // 1. Create an authentic session using real Pi CLI (--print) and exit
    const env = {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
      PI_OFFLINE: "1"
    };
    const cliRun = await runAsyncPi(
      [
        "--print",
        "--offline",
        "--no-extensions",
        "--no-mcp",
        "--agent-dir",
        agentDir,
        "--session-dir",
        sessionDir,
        "--model",
        "local-mock/mock-gpt",
        "First CLI turn"
      ],
      { cwd: projDir, env, timeoutMs: 15_000 }
    );
    expect(cliRun.status).toBe(0);
    expect(cliRun.stdout).toContain("Mock provider reply to: First CLI turn");

    const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    const prevSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.PI_CODING_AGENT_SESSION_DIR = sessionDir;
    cleanups.push(() => {
      if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
      if (prevSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
      else process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionDir;
    });

    // 2. Start pi-web server driving the pinned Pi CLI
    const startServer = () => startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      offline: true,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    const server = await startServer();
    let activeServer = server;
    cleanups.push(() => activeServer.stop());

    expect(server.piVersion).toMatch(/^1\./);
    const project = server.runtimes.registerProject(projDir);

    // List existing CLI session and resume it
    const sessions = server.runtimes.listSessionsForProject(project.projectId);
    expect(sessions.length).toBe(1);
    const cliSession = sessions[0]!;

    const rt = await server.runtimes.resumeSession(project.projectId, cliSession.sessionId);
    expect(rt.getSnapshot().turns).toHaveLength(1);
    expect(rt.getSnapshot().turns[0]!.userMessage.text).toBe("First CLI turn");

    // Confirm only once for an unknown price, even though the tool requires two completions.
    rt.configureExecution({ ...rt.executionView()!, pool: ["local-mock/mock-gpt"] });
    const before = mockProvider.requests.length;
    const submit = rt.sendPrompt({ message: "Please USE_READ_TOOL on hello.txt", clientRequestId: "real-tool-1" });
    await vi.waitFor(() => expect(rt.getSnapshot().pendingDialogs).toHaveLength(1));
    expect(mockProvider.requests).toHaveLength(before);
    rt.respondExtensionDialog(rt.getSnapshot().pendingDialogs[0]!.id, { confirmed: true });
    await submit;
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const iv = setInterval(() => {
        const snap = rt.getSnapshot();
        if (!rt.isBusy && snap.turns.length >= 2 && snap.turns[1]!.status === "completed") {
          clearInterval(iv);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(iv);
          reject(new Error(`Timeout waiting for real Pi tool turn: ${JSON.stringify(snap)}`));
        }
      }, 30);
    });

    const finalSnap = rt.getSnapshot();
    expect(finalSnap.turns).toHaveLength(2);
    expect(finalSnap.turns[1]!.taskUsage?.calls).toBe(2);
    expect(mockProvider.requests).toHaveLength(before + 2);
    expect(finalSnap.turns[1]!.toolCalls.length).toBeGreaterThanOrEqual(1);
    expect(finalSnap.turns[1]!.assistantText).toContain("HELLO_FROM_REAL_PI_WORKSPACE");

    // Verify Pi's native JSONL file recorded both CLI and pi-web turns
    const jsonlContent = fs.readFileSync(cliSession.filePath, "utf8");
    expect(jsonlContent).toContain("First CLI turn");
    expect(jsonlContent).toContain("USE_READ_TOOL");
    expect(jsonlContent).toContain("HELLO_FROM_REAL_PI_WORKSPACE");
    const entries = jsonlContent.trim().split("\n").map(line => JSON.parse(line));
    const timings = entries.filter(entry => entry.type === "custom" && entry.customType === "pi-studio:reply-timing");
    expect(timings).toHaveLength(2);
    for (const { data } of timings) {
      expect(data.llmMs).toBeGreaterThanOrEqual(50);
      expect(entries.find(entry => entry.id === data.messageEntryId)?.message?.role).toBe("assistant");
    }
    expect(mockProvider.requests.every(req => !JSON.stringify(req.messages).includes("pi-studio:reply-timing"))).toBe(true);
    await vi.waitFor(() => expect(rt.getSnapshot().diskTailEntryId).toBe(entries.at(-1).id));
    const liveTurn = rt.getSnapshot().turns[1]!;
    const measured = liveTurn.metrics!;
    expect(measured.decodeTps).toBeGreaterThan(0);
    expect(measured.ttftMs).toBeGreaterThanOrEqual(90);
    expect(measured.llmCallCount).toBe(2);
    const historicalModel = [{
      provider: "local-mock", id: "mock-gpt", name: "Mock GPT", thinkingLevel: "off",
      contextWindow: 128000, maxTokens: 4096
    }];
    expect(liveTurn.modelsUsed).toEqual(historicalModel);

    await server.stop();
    const modelsFile = path.join(agentDir, "models.json");
    const config = JSON.parse(fs.readFileSync(modelsFile, "utf8"));
    Object.assign(config.providers["local-mock"].models[0], { name: "Renamed GPT", contextWindow: 64000, maxTokens: 2048 });
    fs.writeFileSync(modelsFile, JSON.stringify(config));
    activeServer = await startServer();
    const reopenedProject = activeServer.runtimes.registerProject(projDir);
    const reopened = await activeServer.runtimes.resumeSession(reopenedProject.projectId, cliSession.sessionId);
    const reopenedSnapshot = reopened.getSnapshot();
    expect(reopenedSnapshot.model).toMatchObject({ name: "Renamed GPT", contextWindow: 64000, maxTokens: 2048 });
    const [legacyTurn, measuredTurn] = reopenedSnapshot.turns;
    expect(legacyTurn?.metrics?.outputTokens).toBeGreaterThan(0);
    expect(legacyTurn?.metrics?.decodeTps).toBeUndefined();
    expect(measuredTurn?.metrics).toEqual(measured);
    expect(measuredTurn?.modelsUsed).toEqual(historicalModel);
    expect(measuredTurn).toMatchObject({ startedAt: liveTurn.startedAt, completedAt: liveTurn.completedAt });
    const clone = await activeServer.runtimes.cloneSession(reopenedProject.projectId, reopenedProject.defaultFolderId, cliSession.sessionId);
    expect(clone.getSnapshot().turns.at(-1)?.metrics).toEqual(measured);
    expect(clone.getSnapshot().turns.at(-1)?.modelsUsed).toEqual(historicalModel);

    const lastTiming = timings.at(-1);
    const tree = await reopened.getSessionTree();
    expect(tree.activeLeafId).toBe(lastTiming.data.messageEntryId);
    expect(JSON.stringify(tree.roots)).not.toContain("pi-studio:reply-timing");
    expect((await reopened.navigateTree({ targetId: lastTiming.data.messageEntryId })).leafId).toBe(lastTiming.id);
    await reopened.sendPrompt({ message: "Continue from the saved reply" });
    await vi.waitFor(() => expect(reopened.getSnapshot().turns[2]?.userEntryId).toBeTruthy());
    const entryId = reopened.getSnapshot().turns[2]!.userEntryId!;
    expect((await reopened.getSessionTree()).branchCount).toBe(1);
    const fork = await activeServer.runtimes.forkSession(reopened.sessionKey, { entryId });
    expect(fork.kind).toBe("session");
    expect(fork.snapshot.turns[1]?.metrics).toEqual(measured);
    expect(fork.snapshot.turns[1]?.modelsUsed).toEqual(historicalModel);
  }, 60_000);
});

it("runs direct image commands, inline Skills and images requested through a Skill in real Pi", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-real-image-"));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  vi.stubEnv("PI_SKIP_VERSION_CHECK", "1");
  vi.stubEnv("PI_STUDIO_CODEX_BIN", path.join(tmp, "unused-codex"));
  configureFixtureQoder(tmp);
  cleanups.push(() => vi.unstubAllEnvs());
  const agentDir = path.join(tmp, "agent");
  const sessions = path.join(tmp, "sessions");
  configureFixtureImageProvider(agentDir);
  const skillDir = path.join(agentDir, "skills", "fixture-review");
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: fixture-review\ndescription: Review a fixture.\n---\n\nFixture skill instructions.");
  fs.mkdirSync(sessions);
  const mockProvider = await startMockOpenAiServer();
  cleanups.push(() => mockProvider.close());
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    "local-mock": {
      baseUrl: mockProvider.baseUrl, apiKey: "mock-local-key", api: "openai-completions",
      models: [{ id: "mock-gpt", name: "Mock GPT", input: ["text"], contextWindow: 128000, maxTokens: 4096 }]
    }
  } }));
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "local-mock", defaultModel: "mock-gpt" }));
  const sourceJsonl = path.join(sessions, "source.jsonl");
  const timestamp = new Date().toISOString();
  fs.writeFileSync(sourceJsonl, [
    { type: "session", id: "source", version: 3, timestamp, cwd: fs.realpathSync(tmp) },
    { type: "message", id: "firstuser", parentId: null, timestamp, message: { role: "user", content: "Starter message", timestamp: Date.now() } }
  ].map((line) => JSON.stringify(line)).join("\n") + "\n");
  const server = await startPiWebServer({ preferredPort: 0, strictPort: true, agentDirOverride: agentDir,
    sessionDirOverride: sessions, writeStateFiles: false, idleTimeoutMs: 0 });
  cleanups.push(() => server.stop());
  const project = server.runtimes.registerProject(tmp);
  const cookie = server.auth.exchangeCode(server.auth.mintHandoff(project.projectId).handoffCode)!.session;
  const headers = { Cookie: `pi_web_sid=${cookie.sessionId}`, Origin: server.url, "Content-Type": "application/json", "x-pi-web-csrf": cookie.csrfToken };
  const settings = await (await fetch(`${server.url}/api/images/settings`, { headers })).text();
  expect(settings).not.toContain("fixture-only-secret");
  expect(JSON.parse(settings)).toMatchObject({ status: "ready", model: "auto", automatic: "fixture/one", models: [{ id: "fixture/one" }] });
  const source = await server.runtimes.resumeSession(project.projectId, "source");
  expect((await source.sendPrompt({ message: "/generate-image Draw a small red kite" })).disposition).toBe("handled");
  await vi.waitFor(() => expect(source.getSnapshot().turns.at(-1)?.generatedImages).toHaveLength(1));
  const artifact = source.getSnapshot().turns.at(-1)!.generatedImages![0]!;
  const url = `${server.url}/api/sessions/${encodeURIComponent(source.sessionKey)}/generated-image?path=${encodeURIComponent(artifact)}`;
  expect((await fetch(url)).status).toBe(401);
  const downloaded = await fetch(url, { headers });
  expect(downloaded.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await downloaded.arrayBuffer()).toString("base64")).toBe(FIXTURE_PNG);
  const original = fs.readFileSync(sourceJsonl, "utf8");
  const copy = await server.runtimes.cloneSession(project.projectId, project.defaultFolderId, "source");
  expect(copy.getSnapshot().sessionId).not.toBe(source.getSnapshot().sessionId);
  expect(copy.getSnapshot().turns.at(-1)?.generatedImages).toEqual([artifact]);
  expect(fs.readFileSync(sourceJsonl, "utf8")).toBe(original);

  const fresh = await server.runtimes.createDraftSession(project.projectId);
  expect((await fresh.sendPrompt({ message: "/generate-image Make a paper boat" })).disposition).toBe("handled");
  await vi.waitFor(() => {
    const snapshot = fresh.getSnapshot();
    expect(snapshot.turns[0]?.generatedImages).toHaveLength(1);
    expect(server.runtimes.listSessionsForProject(project.projectId).some((entry) => entry.sessionId === snapshot.sessionId)).toBe(true);
  });
  const freshCopy = await server.runtimes.cloneSession(project.projectId, project.defaultFolderId, fresh.getSnapshot().sessionId);
  expect(freshCopy.getSnapshot().turns).toHaveLength(1);
  expect(freshCopy.getSnapshot().turns[0]?.generatedImages).toEqual(fresh.getSnapshot().turns[0]?.generatedImages);

  expect(fresh.getSnapshot().model?.input).toEqual(["text"]);
  expect((await fresh.sendPrompt({ message: "Generate an image of a red kite on a white background" })).disposition).toBe("started");
  const approval = await vi.waitFor(() => {
    const dialog = fresh.getSnapshot().pendingDialogs[0];
    expect(dialog?.method).toBe("select");
    expect(dialog?.title).toContain("generate_image");
    return dialog!;
  });
  expect(fresh.respondExtensionDialog(approval.id, { value: "仅本次允许" })).toBe(true);
  await vi.waitFor(() => {
    const turn = fresh.getSnapshot().turns.at(-1);
    expect(turn?.status).toBe("completed");
    expect(turn?.generatedImages).toHaveLength(1);
    expect(turn?.toolCalls.map(call => call.toolName)).toEqual(["generate_image"]);
  }, { timeout: 8_000 });
  expect(mockProvider.requests[0]?.tools).toEqual(expect.arrayContaining([
    expect.objectContaining({ function: expect.objectContaining({ name: "generate_image" }) })
  ]));
  expect(JSON.stringify(mockProvider.requests[0]?.messages)).toContain("Call generate_image when the user wants you to create an actual image");

  const skillChat = await server.runtimes.createDraftSession(project.projectId);
  expect((await skillChat.sendPrompt({ message: "Review this draft /skill:fixture-review with care" })).disposition).toBe("started");
  await vi.waitFor(() => expect(skillChat.getSnapshot().turns[0]).toMatchObject({
    status: "completed", userMessage: { text: "/skill:fixture-review Review this draft with care", kind: "user" }
  }));
  const lastModelPrompt = () => JSON.stringify(mockProvider.requests.at(-1)?.messages.findLast((item) => item.role === "user"));
  expect(lastModelPrompt()).toContain("Fixture skill instructions.");
  expect(lastModelPrompt()).toContain("Review this draft with care");

  await skillChat.setPermissionMode("standard");
  expect((await skillChat.sendPrompt({ message: "/generate-image /skill:fixture-review Draw an origami boat" })).disposition).toBe("started");
  const mixedPrompt = "/skill:fixture-review /generate-image Draw an origami boat";
  await vi.waitFor(() => expect(skillChat.getSnapshot().turns[1]).toMatchObject({
    status: "completed", userMessage: { text: mixedPrompt, kind: "user" }, generatedImages: [expect.any(String)]
  }));
  expect(lastModelPrompt()).toContain("Fixture skill instructions.");
  const skillCopy = await server.runtimes.cloneSession(project.projectId, project.defaultFolderId, skillChat.currentSessionId);
  expect(skillCopy.getSnapshot().turns[1]?.userMessage.text).toBe(mixedPrompt);
}, 60_000);

it("retries Codex setup without resubmitting an image and reports upstream failures", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-real-codex-image-"));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const agentDir = path.join(tmp, "agent");
  const codexBin = path.join(tmp, "fake-codex.mjs");
  const modeFile = path.join(tmp, "image-mode");
  fs.mkdirSync(agentDir);
  fs.writeFileSync(codexBin, "#!/usr/bin/env node\n" +
    fs.readFileSync(new URL("../fixtures/fake-codex-image.mjs", import.meta.url), "utf8"), { mode: 0o700 });
  vi.stubEnv("PI_SKIP_VERSION_CHECK", "1");
  vi.stubEnv("PI_STUDIO_CODEX_BIN", codexBin);
  vi.stubEnv("PI_WEB_FAKE_CODEX_IMAGE_MODE_FILE", modeFile);
  vi.stubEnv("PI_WEB_FAKE_CODEX_IMAGE", FIXTURE_PNG);
  configureFixtureQoder(tmp);
  cleanups.push(() => vi.unstubAllEnvs());

  const mockProvider = await startMockOpenAiServer();
  cleanups.push(() => mockProvider.close());
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    "local-mock": {
      baseUrl: mockProvider.baseUrl, apiKey: "mock-local-key", api: "openai-completions",
      models: [{ id: "mock-gpt", name: "Mock GPT", input: ["text"], contextWindow: 128000, maxTokens: 4096 }]
    }
  } }));
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "local-mock", defaultModel: "mock-gpt" }));
  const server = await startPiWebServer({ preferredPort: 0, strictPort: true, agentDirOverride: agentDir,
    sessionDirOverride: path.join(tmp, "sessions"), writeStateFiles: false, idleTimeoutMs: 0 });
  cleanups.push(() => server.stop());

  const { projectId } = server.runtimes.registerProject(tmp);
  const cookie = server.auth.exchangeCode(server.auth.mintHandoff(projectId).handoffCode)!.session;
  const headers = { Cookie: `pi_web_sid=${cookie.sessionId}` };
  const settings = await fetch(`${server.url}/api/images/settings`, { headers });
  expect(await settings.json()).toMatchObject({ status: "ready", model: "auto", automatic: "codex/image-generation" });

  const requestImage = async (mode: string) => {
    fs.writeFileSync(modeFile, mode);
    fs.writeFileSync(`${modeFile}.calls`, "");
    const chat = await server.runtimes.createDraftSession(projectId);
    await chat.setPermissionMode("standard");
    await chat.sendPrompt({ message: "Generate an image of a red kite on a white background" });
    await vi.waitFor(() => expect(chat.getSnapshot().turns[0]?.status).toBe("completed"), { timeout: 8_000 });
    return { sessionKey: chat.sessionKey, turn: chat.getSnapshot().turns[0]! };
  };
  const rpcCalls = () => fs.readFileSync(`${modeFile}.calls`, "utf8").trim().split("\n");

  const { sessionKey, turn } = await requestImage("recover");
  expect(rpcCalls()).toEqual(["account/read", "account/read", "turn/start"]);
  expect(turn.toolCalls).toMatchObject([{ toolName: "generate_image", isError: false }]);
  expect(turn.generatedImages).toHaveLength(1);
  expect(turn.modelsUsed).toMatchObject([{ provider: "local-mock", id: "mock-gpt", contextWindow: 128000, maxTokens: 4096 }]);
  const url = `${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/generated-image?path=${encodeURIComponent(turn.generatedImages![0]!)}`;
  const downloaded = await fetch(url, { headers });
  expect(downloaded.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await downloaded.arrayBuffer()).toString("base64")).toBe(FIXTURE_PNG);

  for (const [mode, message] of [
    ["blocked", "Codex 生图请求被内容审核拦截，服务未提供具体触发原因。"],
    ["limit", "Codex 生图额度已达上限。请在额度恢复后重试。"],
    ["failed", "Codex 本次未返回可用的图片。"],
    ["setup-disconnect", "Codex 未能建立生图会话，请检查网络和本机 Codex 后重试。"],
    ["turn-disconnect", "Codex 生图连接中断，请检查网络后重试。"],
    ["upstream-disconnect", "Codex 生图连接中断，请检查网络后重试。"]
  ] as const) {
    const failed = (await requestImage(mode)).turn;
    expect(failed.toolCalls).toMatchObject([{ toolName: "generate_image", isError: true, previewText: message }]);
    expect(failed.generatedImages ?? []).toEqual([]);
    expect(rpcCalls()).toEqual(mode === "setup-disconnect" ? ["account/read", "account/read"] : ["account/read", "turn/start"]);
  }
}, 60_000);

it("uses the effort actually accepted by Pi 1.10.0 for GPT-6.3 Astra without sending a prompt", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-astra-"));
  cleanups.push(() => fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 4 }));
  vi.stubEnv("OPENAI_API_KEY", "offline-fixture");
  cleanups.push(() => vi.unstubAllEnvs());
  const agentDir = path.join(tmp, "agent");
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "openai", defaultModel: "gpt-6.3-astra"
  }));
  const server = await startPiWebServer({
    preferredPort: 0, strictPort: true, offline: true, agentDirOverride: agentDir,
    sessionDirOverride: path.join(tmp, "sessions"), writeStateFiles: false, idleTimeoutMs: 0
  });
  cleanups.push(() => server.stop());
  const { projectId } = server.runtimes.registerProject(tmp);
  const runtime = await server.runtimes.createDraftSession(projectId);
  const state = runtime.getSnapshot();
  expect(state.model?.id).toBe("gpt-6.3-astra");
  expect(state.availableThinkingLevels).toEqual(["low", "medium", "high", "xhigh", "max"]);
  expect(state.model?.thinkingLevels).toEqual(state.availableThinkingLevels);
  expect(await runtime.setThinkingLevel("off")).toBe("low");
  expect(runtime.getSnapshot().thinkingLevel).toBe("low");
  expect(runtime.getSnapshot().turns).toHaveLength(0);
});

it("discovers native google-ai-ultra and preserves Pi 1.10.0 model label and rank metadata", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-pi19-models-"));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const agentDir = path.join(tmp, "agent");
  fs.mkdirSync(path.join(agentDir, "extensions"), { recursive: true });
  fs.writeFileSync(path.join(agentDir, "extensions", "test-ranked-models.js"), `
    export default function (pi) {
      pi.registerProvider({
        id: "ranked-fixture",
        name: "Ranked Fixture",
        getModels: () => [
          {
            id: "draft-model",
            name: "Draft Copy",
            provider: "ranked-fixture",
            api: "fixture-chat",
            baseUrl: "http://127.0.0.1",
            label: "draft for primary",
            rank: 50,
            input: ["text"],
            reasoning: false,
            contextWindow: 128000,
            maxTokens: 2048,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
          },
          {
            id: "primary-preset",
            name: "Primary Preset",
            provider: "ranked-fixture",
            api: "fixture-chat",
            baseUrl: "http://127.0.0.1",
            label: "preset",
            rank: 1,
            input: ["text"],
            reasoning: true,
            contextWindow: 128000,
            maxTokens: 2048,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
          }
        ],
        auth: {
          apiKey: {
            name: "Fixture",
            async check() { return { type: "api_key", source: "fixture" }; },
            async resolve() { return { auth: { apiKey: "offline-fixture" }, source: "fixture" }; }
          }
        }
      });
    }
  `);
  vi.stubEnv("PI_SKIP_VERSION_CHECK", "1");
  cleanups.push(() => vi.unstubAllEnvs());
  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    agentDirOverride: agentDir,
    sessionDirOverride: path.join(tmp, "sessions"),
    writeStateFiles: false,
    idleTimeoutMs: 0
  });
  cleanups.push(() => server.stop());

  const { projectId } = server.runtimes.registerProject(tmp);
  const { handoffCode } = server.auth.mintHandoff(projectId);
  const ex = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { Origin: server.url, "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoffCode })
  });
  const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;

  const models = await server.runtimes.getAvailableModelsSnapshot();
  const ranked = models.filter((m) => m.provider === "ranked-fixture");
  expect(ranked).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "primary-preset", label: "preset", rank: 1 }),
      expect.objectContaining({ id: "draft-model", label: "draft for primary", rank: 50 })
    ])
  );

  const providersRes = await fetch(`${server.url}/api/providers`, {
    headers: { Cookie: cookie }
  });
  expect(providersRes.status).toBe(200);
  const { providers } = (await providersRes.json()) as {
    providers: Array<{ id: string; supportsOAuth?: boolean; supportsApiKey?: boolean }>;
  };
  expect(providers.find((p) => p.id === "google-ai-ultra")).toMatchObject({
    id: "google-ai-ultra",
    supportsOAuth: true,
    supportsApiKey: false
  });
}, 45_000);

it("rewinds and resends in one real Pi session, with an explicit choice about files", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-rewind-test-")));
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd);
  fs.mkdirSync(agentDir);
  const file = path.join(cwd, "example.txt");
  fs.writeFileSync(file, "before");
  const mock = await startMockOpenAiServer({ toolFor: (prompt: string) => prompt.startsWith("EDIT_FILE")
    ? { name: "write", args: {path:"example.txt",content:"after"} } : undefined });
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({defaultProvider:"local-mock",defaultModel:"mock-gpt"}));
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({providers:{"local-mock":{
    api:"openai-completions",apiKey:"mock-local-key",baseUrl:mock.baseUrl,
    models:[{id:"mock-gpt",name:"Mock GPT",reasoning:false,input:["text","image"],contextWindow:128000,maxTokens:4096}]
  }}}));
  const server = await startPiWebServer({piBin:"pi", stateDir:path.join(root,"state"), agentDirOverride:agentDir,
    offline:true, preferredPort:0, strictPort:true, idleTimeoutMs:0});
  cleanups.push(async () => {
    await server.stop();
    await mock.close();
    fs.rmSync(root, {recursive:true,force:true,maxRetries:10,retryDelay:50});
  });
  const project = server.runtimes.registerProject(cwd);
  const rt = await server.runtimes.createDraftSession(project.projectId);
  const waitForTurn = async (text: string) => {
    await vi.waitFor(() => {
      const last = rt.getSnapshot().turns.at(-1)!;
      expect(last.userMessage.text).toBe(text);
      expect(last.status).toBe("completed");
      expect(last.userEntryId).toBeTruthy();
      expect(rt.isBusy).toBe(false);
    }, {timeout:5500});
    return rt.getSnapshot().turns.at(-1)!;
  };
  const preview = async (turn: {id: string; userEntryId?: string}) => {
    const plan = await rt.previewCheckpointRevert(turn.id);
    return {turnId:turn.id, entryId:turn.userEntryId!, expectedLeafId:plan.activeLeafId!,
      planFingerprint:plan.planFingerprint, message:"replacement"};
  };
  await rt.sendPrompt({message:"seed"});
  await waitForTurn("seed");
  const original = rt.currentSessionFile;
  const attachment = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAEElEQVR4nGNgGAWjYBTAAAADEAABPywr7AAAAABJRU5ErkJggg==";
  await rt.sendPrompt({message:"EDIT_FILE one", images:[{type:"image",mimeType:"image/png",data:attachment}]});
  const old = await waitForTurn("EDIT_FILE one");
  expect(fs.readFileSync(file,"utf8")).toBe("after");
  const stale = await preview(old);
  await rt.sendPrompt({message:"later message"});
  await waitForTurn("later message");
  await expect(rt.rewindAndResend({...stale,mode:"conversation"})).rejects.toThrow();
  const current = await preview(old);
  fs.writeFileSync(file,"manual");
  await expect(rt.rewindAndResend({...current,mode:"both"})).rejects.toThrow();
  expect(fs.readFileSync(file,"utf8")).toBe("manual");
  expect(rt.getSnapshot().turns).toHaveLength(3);
  const replacement = await rt.rewindAndResend({...current,mode:"conversation"});
  expect(replacement.sent).toBe(true);
  await waitForTurn("replacement");
  expect(JSON.stringify(mock.requests.at(-1).messages)).toContain("data:image");
  expect(rt.getSnapshot().turns.at(-1)?.userMessage.images?.[0]?.data).toBe(attachment);
  expect(rt.getSnapshot().turns.map(t => t.userMessage.text)).toEqual(["seed","replacement"]);
  expect(JSON.stringify(mock.requests.at(-1).messages)).not.toContain("later message");
  expect(fs.readFileSync(file,"utf8")).toBe("manual");
  await rt.sendPrompt({message:"EDIT_FILE two"});
  const second = await waitForTurn("EDIT_FILE two");
  expect(fs.readFileSync(file,"utf8")).toBe("after");
  const combined = await rt.rewindAndResend({...await preview(second),mode:"both",message:"fixed"});
  expect(combined.sent).toBe(true);
  await waitForTurn("fixed");
  expect(fs.readFileSync(file,"utf8")).toBe("manual");
  expect(rt.currentSessionFile).toBe(original);
  expect(rt.getSnapshot().turns.map(t => t.userMessage.text)).toEqual(["seed","replacement","fixed"]);
  expect(fs.readFileSync(original!,"utf8")).toContain("later message");
  expect(server.runtimes.listSessionsForProject(project.projectId)).toHaveLength(1);
  const first = await preview(rt.getSnapshot().turns[0]!);
  expect((await rt.rewindAndResend({...first,mode:"conversation",message:"first rewritten"})).sent).toBe(true);
  await waitForTurn("first rewritten");
  expect(rt.getSnapshot().turns).toHaveLength(1);
  expect(rt.currentSessionFile).toBe(original);
  // First-turn rewind-to-composer with conversation mode leaves empty conversation and restores prompt text.
  const firstAgain = await preview(rt.getSnapshot().turns[0]!);
  const rewoundFirst = await rt.executeAtomicCheckpointRevert({
    turnId: firstAgain.turnId,
    expectedLeafId: firstAgain.expectedLeafId,
    mode: "conversation"
  });
  expect(rewoundFirst.editorText).toBe("first rewritten");
  expect(rewoundFirst.snapshot.turns).toHaveLength(0);
}, 35000);
