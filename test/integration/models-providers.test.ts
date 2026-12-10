import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { startPiWebServer, type StartedServer } from "../../src/daemon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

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

describe("Models config sync, Provider auth CLI bridge & Custom endpoints hot-reload", () => {
  it("syncs enabledModels with settings.json, handles PTY API key login/logout, redacts custom keys, and defers reload when busy", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-models-"));
    const proj = path.join(tmp, "repo");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    // Pre-seed settings.json with an unrelated setting that must be preserved!
    fs.writeFileSync(
      path.join(agentDir, "settings.json"),
      JSON.stringify({
        quietStartup: true,
        enabledModels: ["fake-openai/fake-fast"]
      }, null, 2),
      "utf8"
    );

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const project = server.runtimes.registerProject(proj);
    const headers = await authenticate(server, project.projectId);

    // Security checks: unauthenticated & missing CSRF
    const unauthModels = await fetch(`${server.url}/api/models/config`);
    expect(unauthModels.status).toBe(401);

    const noCsrfSave = await fetch(`${server.url}/api/models/config`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: server.url,
        Cookie: headers.Cookie
      },
      body: JSON.stringify({ enabledModels: [] })
    });
    expect(noCsrfSave.status).toBe(403);

    // Open default runtime and connect WebSocket to observe broadcasts
    const opened = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers,
      body: "{}"
    });
    const { snapshot } = (await opened.json()) as {
      snapshot: { sessionKey: string; enabledModels?: string[]; availableModels: Array<{ id: string }> };
    };
    expect(snapshot.enabledModels).toEqual(["fake-openai/fake-fast"]);

    const wsMessages: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: server.url, Cookie: headers.Cookie }
    });
    cleanups.push(() => ws.close());
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    ws.on("message", (buf) => {
      wsMessages.push(JSON.parse(String(buf)) as Record<string, unknown>);
    });

    // 1. GET /api/models/config returns scopedModels
    const cfgRes = await fetch(`${server.url}/api/models/config`, { headers });
    expect(cfgRes.status).toBe(200);
    const cfgJson = (await cfgRes.json()) as {
      settings: { enabledModels: string[] };
      availableModels: Array<{ id: string }>;
      scopedModels: Array<{ id: string }>;
    };
    expect(cfgJson.availableModels.length).toBeGreaterThanOrEqual(2);
    expect(cfgJson.scopedModels.map((m) => m.id)).toEqual(["fake-fast"]);

    // 2. PUT /api/models/config preserves unrelated keys & broadcasts state_patch
    const putRes = await fetch(`${server.url}/api/models/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        enabledModels: ["fake-anthropic/fake-sonnet"],
        defaultProvider: "fake-anthropic",
        defaultModel: "fake-sonnet",
        defaultThinkingLevel: "high"
      })
    });
    expect(putRes.status).toBe(200);
    const savedSettings = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8"));
    expect(savedSettings.quietStartup).toBe(true);
    expect(savedSettings.enabledModels).toEqual(["fake-anthropic/fake-sonnet"]);
    expect(savedSettings.defaultProvider).toBe("fake-anthropic");
    expect(savedSettings.defaultModel).toBe("fake-sonnet");
    expect(savedSettings.defaultThinkingLevel).toBe("high");

    await new Promise((r) => setTimeout(r, 80));
    expect(
      wsMessages.some(
        (m) =>
          m.type === "state_patch" &&
          Array.isArray((m.patch as { enabledModels?: string[] })?.enabledModels) &&
          (m.patch as { enabledModels: string[] }).enabledModels[0] === "fake-anthropic/fake-sonnet"
      )
    ).toBe(true);

    // 3. Provider status check, PTY API key login (without leaking secret), and logout
    const provListRes = await fetch(`${server.url}/api/providers`, { headers });
    expect(provListRes.status).toBe(200);
    const provList = (await provListRes.json()) as {
      providers: Array<{ id: string; status: string; supportsOAuth: boolean; supportsApiKey: boolean }>;
    };
    expect(provList.providers.some((p) => p.id === "fake-anthropic" && p.status === "ready")).toBe(true);
    expect(provList.providers.some((p) => p.id === "deepseek" && p.status === "not_ready")).toBe(true);

    for (const id of ["google", "google-vertex", "huggingface"]) {
      expect(provList.providers.find(p => p.id === id)?.supportsOAuth).toBe(false);
    }
    for (const id of ["kimi-coding", "xai", "meta"]) {
      expect(provList.providers.find(p => p.id === id)?.supportsOAuth).toBe(true);
    }
    expect(provList.providers.find(p => p.id === "openai-codex")).toMatchObject({ supportsOAuth: true, supportsApiKey: false });
    expect(provList.providers.find(p => p.id === "google-ai-ultra")).toMatchObject({ supportsOAuth: true, supportsApiKey: false });
    const googleLoginRes = await fetch(`${server.url}/api/providers/google/login`, { method: "POST", headers, body: "{}" });
    expect(googleLoginRes.status).toBe(400);
    expect(await googleLoginRes.json()).toMatchObject({ error: expect.stringContaining("google-ai-ultra") });
    const qoderLoginRes = await fetch(`${server.url}/api/providers/qoder-acp/login`, { method: "POST", headers, body: "{}" });
    expect(qoderLoginRes.status).toBe(400);
    expect(await qoderLoginRes.json()).toMatchObject({ error: expect.stringContaining("ACP") });
    for (const id of ["google-vertex", "huggingface"]) {
      const response = await fetch(`${server.url}/api/providers/${id}/login`, { method: "POST", headers, body: "{}" });
      expect(response.status).toBe(400);
    }
    for (const id of ["openai-codex", "google-ai-ultra"]) {
      const keyRes = await fetch(`${server.url}/api/providers/${id}/api-key`, {
        method: "POST", headers, body: JSON.stringify({ apiKey: "fixture-key" })
      });
      expect(keyRes.status).toBe(400);
    }

    const secretKey = "sk-deepseek-super-secret-xyz";
    const keyLoginRes = await fetch(`${server.url}/api/providers/deepseek/api-key`, {
      method: "POST",
      headers,
      body: JSON.stringify({ apiKey: secretKey })
    });
    expect(keyLoginRes.status).toBe(200);
    const keyLoginText = await keyLoginRes.text();
    expect(keyLoginText).not.toContain(secretKey);

    const provAfterLogin = await (await fetch(`${server.url}/api/providers?refresh=1`, { headers })).json() as {
      providers: Array<{ id: string; status: string }>;
    };
    expect(provAfterLogin.providers.find((p) => p.id === "deepseek")?.status).toBe("ready");

    const logoutRes = await fetch(`${server.url}/api/providers/deepseek/logout`, {
      method: "POST",
      headers,
      body: "{}"
    });
    expect(logoutRes.status).toBe(200);

    // 4. Custom endpoint upsert -> never exposes literal apiKey, hot reloads idle runtime
    const customSecret = "sk-custom-local-secret-999";
    const upsertRes = await fetch(`${server.url}/api/providers/custom/local-ollama`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        name: "Local Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        api: "openai-completions",
        apiKey: customSecret,
        models: [{ id: "qwen2.5-coder:7b", name: "Qwen2.5 Coder 7B" }]
      })
    });
    expect(upsertRes.status).toBe(200);
    const upsertText = await upsertRes.text();
    expect(upsertText).not.toContain(customSecret);
    const upsertJson = JSON.parse(upsertText) as {
      reloaded: number;
      deferred: number;
      customProviders: Array<{ providerId: string; hasApiKey: boolean; apiKeyHint?: string }>;
    };
    expect(upsertJson.reloaded).toBeGreaterThanOrEqual(1);
    expect(upsertJson.customProviders[0]?.hasApiKey).toBe(true);

    // Reloaded runtime now includes qwen2.5-coder:7b in availableModels!
    const snapAfterReload = server.runtimes.getRuntime(snapshot.sessionKey)!.getSnapshot();
    expect(snapAfterReload.availableModels.some((m) => m.id === "qwen2.5-coder:7b")).toBe(true);

    // 5. While runtime is busy (waiting_input), custom provider delete defers reload without interrupting task
    const rt = server.runtimes.getRuntime(snapshot.sessionKey)!;
    await rt.sendPrompt({ message: "hold [CONFIRM]" });
    await new Promise<void>((resolveWait) => {
      const check = () => {
        if (rt.waitingInput) return resolveWait();
        setTimeout(check, 20);
      };
      check();
    });

    const delCustomRes = await fetch(`${server.url}/api/providers/custom/local-ollama`, {
      method: "DELETE",
      headers
    });
    expect(delCustomRes.status).toBe(200);
    const delJson = (await delCustomRes.json()) as { deferred: number };
    expect(delJson.deferred).toBe(1);
    expect(rt.waitingInput).toBe(true);

    const dialogId = rt.getSnapshot().pendingDialogs[0]!.id;
    rt.respondExtensionDialog(dialogId, { confirmed: true });
    await vi.waitFor(() => {
      expect(rt.getSnapshot().availableModels.some((m) => m.id === "qwen2.5-coder:7b")).toBe(false);
    }, { timeout: 5_000 });

    // 6. Model context window override (models.json modelOverrides) + clear + validation/CSRF
    const noCsrfCw = await fetch(`${server.url}/api/models/context-window`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: server.url,
        Cookie: headers.Cookie
      },
      body: JSON.stringify({ provider: "fake-anthropic", modelId: "fake-sonnet", contextWindow: 500000 })
    });
    expect(noCsrfCw.status).toBe(403);

    const badCw = await fetch(`${server.url}/api/models/context-window`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ provider: "fake-anthropic", modelId: "fake-sonnet", contextWindow: 1024 })
    });
    expect(badCw.status).toBe(400);

    const setCwRes = await fetch(`${server.url}/api/models/context-window`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        provider: "fake-anthropic",
        modelId: "fake-sonnet",
        contextWindow: 500000,
        sessionKey: snapshot.sessionKey
      })
    });
    expect(setCwRes.status).toBe(200);
    const setCwJson = (await setCwRes.json()) as {
      ok: boolean;
      contextWindow: number;
      reloaded: number;
      availableModels: Array<{ provider: string; id: string; contextWindow: number }>;
      snapshot?: { model?: { provider: string; id: string; contextWindow: number } };
    };
    expect(setCwJson.ok).toBe(true);
    expect(setCwJson.contextWindow).toBe(500000);
    expect(setCwJson.reloaded).toBeGreaterThanOrEqual(1);
    expect(
      setCwJson.availableModels.find((m) => m.provider === "fake-anthropic" && m.id === "fake-sonnet")?.contextWindow
    ).toBe(500000);
    expect(setCwJson.snapshot?.model?.contextWindow).toBe(500000);

    const modelsDoc = JSON.parse(fs.readFileSync(path.join(agentDir, "models.json"), "utf8")) as {
      providers: Record<string, { modelOverrides?: Record<string, { contextWindow?: number }> }>;
    };
    expect(modelsDoc.providers["fake-anthropic"]?.modelOverrides?.["fake-sonnet"]?.contextWindow).toBe(500000);

    // Clear override -> restores default 200000
    const clearCwRes = await fetch(`${server.url}/api/models/context-window`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        provider: "fake-anthropic",
        modelId: "fake-sonnet",
        contextWindow: null,
        sessionKey: snapshot.sessionKey
      })
    });
    expect(clearCwRes.status).toBe(200);
    const clearCwJson = (await clearCwRes.json()) as {
      availableModels: Array<{ provider: string; id: string; contextWindow: number }>;
      snapshot?: { model?: { contextWindow: number } };
    };
    expect(
      clearCwJson.availableModels.find((m) => m.provider === "fake-anthropic" && m.id === "fake-sonnet")?.contextWindow
    ).toBe(200000);
    expect(clearCwJson.snapshot?.model?.contextWindow).toBe(200000);
  });
});
