import fs from "node:fs";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { startPiWebServer } from "../../src/daemon.js";

const FAKE_PI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/fake-pi.mjs");
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function setupAuthedServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-config-api-"));
  const agentDir = path.join(tmp, "agent");
  const projDir = path.join(tmp, "workspace", "app");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(tmp, "workspace", ".git"), { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(tmp, "workspace", "AGENTS.md"), "# Workspace rules\n");
  fs.writeFileSync(path.join(agentDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-auth-secret" } }));
  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        custom: { baseUrl: "https://api.example.com/v1", apiKey: "sk-model-secret", models: [{ id: "m1" }] }
      }
    })
  );

  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    piBin: FAKE_PI,
    agentDirOverride: agentDir,
    writeStateFiles: false,
    offline: true
  });
  cleanups.push(async () => {
    await server.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const reg = server.runtimes.registerProject(projDir);
  const { handoffCode } = server.auth.mintHandoff(reg.projectId);
  const ex = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: server.url },
    body: JSON.stringify({ code: handoffCode })
  });
  const exBody = (await ex.json()) as { csrfToken: string };
  const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
  const headers = {
    Cookie: cookie,
    Origin: server.url,
    "Content-Type": "application/json",
    "x-pi-web-csrf": exBody.csrfToken
  };

  return { server, tmp, agentDir, projDir, projectId: reg.projectId, headers, cookie };
}

describe("M2–M4 Config Workspace Control Plane API", () => {
  it("rejects a stale JSON draft after saving core settings in the form", async () => {
    const { server, agentDir, headers } = await setupAuthedServer();
    const rawUrl = `${server.url}/api/config/raw`;
    const read = async () => (await (await fetch(rawUrl + "?file=settings&scope=global", { headers })).json()) as { revision: string };
    const first = await read();
    expect(first.revision).toBe("missing");
    const patched = await fetch(`${server.url}/api/config/settings`, {
      method: "PUT", headers, body: JSON.stringify({ scope: "global", patch: { bashTimeout: 123 } })
    });
    expect(patched.status).toBe(200);
    const save = (expectedRevision: string, raw: Record<string, unknown>) => fetch(rawUrl, {
      method: "PUT", headers,
      body: JSON.stringify({ file: "settings", scope: "global", rawText: JSON.stringify(raw), expectedRevision })
    });
    expect((await save(first.revision, { retry: { maxRetries: 2 } })).status).toBe(409);
    const onDisk = () => JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8"));
    expect(onDisk()).toEqual({ bashTimeout: 123 });
    const updated = await read();
    expect(updated.revision).not.toBe(first.revision);
    const merged = { bashTimeout: 123, retry: { maxRetries: 2 } };
    expect((await save(updated.revision, merged)).status).toBe(200);
    expect(onDisk()).toEqual(merged);
  });

  it("hot-reloads nested Skills for projects registered after the server starts", async () => {
    const { server, tmp, cookie, headers } = await setupAuthedServer();
    const cwd = path.join(tmp, "new-project");
    const skillDir = path.join(cwd, ".pi", "skills", "demo");
    const skillFile = path.join(skillDir, "SKILL.md");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(skillFile, "---\nname: demo\ndescription: Initial description\n---\nFixture\n");
    const project = server.runtimes.registerProject(cwd);
    await server.runtimes.openProjectDefaultSession(project.projectId);

    const ws = new WebSocket(`${server.url.replace("http:", "ws:")}/ws?sessionKey=__global__`, {
      headers: { Cookie: cookie, Origin: server.url }
    });
    cleanups.push(() => ws.terminate());
    const updates: unknown[] = [];
    ws.on("message", (raw) => updates.push(JSON.parse(raw.toString())));
    await once(ws, "open");

    fs.writeFileSync(skillFile, "---\nname: demo\ndescription: Updated description\n---\nFixture\n");
    await vi.waitFor(() => expect(updates).toContainEqual(expect.objectContaining({
      type: "config_updated", resource: "skills", scope: "project", source: "external", reloaded: 1
    })), { timeout: 5000 });
    const result = await fetch(`${server.url}/api/skills?projectId=${project.projectId}`, { headers });
    expect(result.status).toBe(200);
    expect((await result.json()).skills).toContainEqual(expect.objectContaining({
      name: "demo", description: "Updated description"
    }));
  });

  it("permanently blocks auth.json/mcp-auth.json and redacts/rehydrates secrets in models.json & mcp.json", async () => {
    const { server, agentDir, headers } = await setupAuthedServer();

    expect((await fetch(`${server.url}/api/config/raw?file=auth`, { headers })).status).toBe(403);
    expect((await fetch(`${server.url}/api/config/raw?file=mcp-auth`, { headers })).status).toBe(403);
    expect(
      (
        await fetch(`${server.url}/api/config/raw`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ file: "auth", scope: "global", rawText: "{}" })
        })
      ).status
    ).toBe(403);

    const modelsRaw = await fetch(`${server.url}/api/config/raw?file=models&scope=global`, { headers });
    expect(modelsRaw.status).toBe(200);
    const modelsJson = (await modelsRaw.json()) as { rawText: string; redacted: boolean };
    expect(modelsJson.redacted).toBe(true);
    expect(modelsJson.rawText).toContain("__PI_STUDIO_REDACTED__");
    expect(modelsJson.rawText).not.toContain("sk-model-secret");

    // Round-trip save keeping placeholder must preserve original secret on disk.
    const editedText = modelsJson.rawText.replace("https://api.example.com/v1", "https://api.example.com/v2");
    const putModels = await fetch(`${server.url}/api/config/raw`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ file: "models", scope: "global", rawText: editedText })
    });
    expect(putModels.status).toBe(200);
    const diskModels = fs.readFileSync(path.join(agentDir, "models.json"), "utf8");
    expect(diskModels).toContain("sk-model-secret");
    expect(diskModels).toContain("https://api.example.com/v2");

    // Malformed mcp.json fallback preview must also redact plaintext secrets.
    fs.writeFileSync(path.join(agentDir, "mcp.json"), `{ "mcpServers": { "x": { "env": { "API_KEY": "sk-bad-json" } } `);
    const badMcpRaw = (await (await fetch(`${server.url}/api/config/raw?file=mcp&scope=global`, { headers })).json()) as {
      rawText: string;
    };
    expect(badMcpRaw.rawText).not.toContain("sk-bad-json");
    expect(badMcpRaw.rawText).toContain("__PI_STUDIO_REDACTED__");
  });

  it("manages dual-scope settings, trust audit, ancestor AGENTS.md, MCP unknown-field preservation, skills/prompts/TUI & WS events", async () => {
    const { server, agentDir, projDir, projectId, headers, cookie } = await setupAuthedServer();

    // Open project session first so WS connects cleanly to a live sessionKey
    const openRes = (await (
      await fetch(`${server.url}/api/projects/${encodeURIComponent(projectId)}/open`, {
        method: "POST",
        headers,
        body: "{}"
      })
    ).json()) as { snapshot: { sessionKey: string } };
    const wsUrl = server.url.replace("http://", "ws://") + `/ws?sessionKey=${encodeURIComponent(openRes.snapshot.sessionKey)}`;
    const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie, Origin: server.url } });
    const receivedConfigEvents: string[] = [];
    ws.on("message", (buf) => {
      try {
        const msg = JSON.parse(buf.toString()) as { type: string; resource?: string };
        if (msg.type === "config_updated" && msg.resource) receivedConfigEvents.push(msg.resource);
      } catch {
        // ignore
      }
    });
    await new Promise((r) => ws.once("open", r));
    cleanups.push(() => ws.close());

    // 1. Dual-scope settings + reset
    await fetch(`${server.url}/api/config/settings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ scope: "global", patch: { transport: "websocket", compaction: { reserveTokens: 8192 } } })
    });
    const projSet = (await (
      await fetch(`${server.url}/api/config/settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          scope: "project",
          projectId,
          patch: { transport: "sse", compaction: { keepRecentTokens: 4096 } }
        })
      })
    ).json()) as { effective: Record<string, unknown>; trustRequired: boolean; sourceMap: Record<string, string> };
    expect(projSet.trustRequired).toBe(true);

    // Approve project trust -> project settings become effective!
    const approved = (await (
      await fetch(`${server.url}/api/trust`, {
        method: "POST",
        headers,
        body: JSON.stringify({ projectId, decision: true })
      })
    ).json()) as { audit: { effectiveDecision: string } };
    expect(approved.audit.effectiveDecision).toBe("trusted");

    const afterTrustSettings = (await (
      await fetch(`${server.url}/api/config/settings?projectId=${encodeURIComponent(projectId)}`, { headers })
    ).json()) as { effective: { transport: string; compaction: { reserveTokens: number; keepRecentTokens: number } }; sourceMap: Record<string, string> };
    expect(afterTrustSettings.effective.transport).toBe("sse");
    expect(afterTrustSettings.effective.compaction).toEqual({ reserveTokens: 8192, keepRecentTokens: 4096 });
    expect(afterTrustSettings.sourceMap.transport).toBe("project");

    // 2. Context files chain (including ancestor AGENTS.md read & write)
    const ctxList = (await (await fetch(`${server.url}/api/context-files?projectId=${encodeURIComponent(projectId)}`, { headers })).json()) as {
      files: Array<{ id: string; scope: string; exists: boolean }>;
    };
    const ancestorEntry = ctxList.files.find((f) => f.scope === "ancestor" && f.exists);
    expect(ancestorEntry).toBeDefined();
    const readAnc = await fetch(`${server.url}/api/context-files/content?projectId=${encodeURIComponent(projectId)}&id=${encodeURIComponent(ancestorEntry!.id)}`, { headers });
    expect(readAnc.status).toBe(200);
    const writeProjSys = await fetch(`${server.url}/api/context-files/content`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ projectId, id: "project:SYSTEM.md", content: "Custom project system prompt" })
    });
    expect(writeProjSys.status).toBe(200);

    // 3. MCP upsert preserves unknown future fields on existing entry
    fs.writeFileSync(
      path.join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          fs: { command: "npx", args: ["-y", "fs-mcp"], futureToolCap: 99, env: { SECRET: "s1" } }
        }
      })
    );
    const putMcp = await fetch(`${server.url}/api/mcp/servers`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        scope: "global",
        name: "fs",
        config: { description: "Updated description", enabled: true }
      })
    });
    expect(putMcp.status).toBe(200);
    const diskMcp = JSON.parse(fs.readFileSync(path.join(agentDir, "mcp.json"), "utf8")) as {
      mcpServers: { fs: Record<string, unknown> };
    };
    expect(diskMcp.mcpServers.fs.futureToolCap).toBe(99);
    expect(diskMcp.mcpServers.fs.command).toBe("npx");
    expect((diskMcp.mcpServers.fs.env as Record<string, string>).SECRET).toBe("s1");

    // 4. Skills, Prompts, Keybindings (preserves unknown keys), Themes
    expect(
      (
        await fetch(`${server.url}/api/skills`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ scope: "project", projectId, dirName: "sec-check", name: "sec-check", description: "Check security", body: "Step 1" })
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${server.url}/api/prompts`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ scope: "global", fileName: "lint.md", description: "Lint $1", body: "Lint $1 now" })
        })
      ).status
    ).toBe(200);

    fs.writeFileSync(path.join(agentDir, "keybindings.json"), JSON.stringify({ customFutureAction: "ctrl+y" }));
    const kbPut = await fetch(`${server.url}/api/config/keybindings`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ bindings: { "tui.select.confirm": "enter" } })
    });
    expect(kbPut.status).toBe(200);
    const diskKb = JSON.parse(fs.readFileSync(path.join(agentDir, "keybindings.json"), "utf8")) as Record<string, unknown>;
    expect(diskKb.customFutureAction).toBe("ctrl+y");
    expect(diskKb["tui.select.confirm"]).toBe("enter");

    // 5. Packages offline registry returns offline=true cleanly
    const regSearch = (await (await fetch(`${server.url}/api/packages/registry?q=mcp`, { headers })).json()) as { offline: boolean; packages: unknown[] };
    expect(regSearch.offline).toBe(true);
    expect(regSearch.packages).toEqual([]);

    // Confirm WS broadcast delivered config_updated events
    await new Promise((r) => setTimeout(r, 80));
    expect(receivedConfigEvents.length).toBeGreaterThan(0);
    expect(receivedConfigEvents).toContain("mcp");
  });

  it("enforces Codex review invariants: untrusted MCP test blocked, symlink isolation, malformed redacted guard, modelOverrides headers, and strict validation", async () => {
    const { server, agentDir, projDir, projectId, headers } = await setupAuthedServer();

    // 1. modelOverrides.*.headers redact on GET raw & rehydrate on PUT raw
    fs.writeFileSync(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          custom: {
            baseUrl: "https://api.example.com/v1",
            apiKey: "sk-model-secret",
            models: [{ id: "m1" }],
            modelOverrides: {
              m1: { headers: { "x-api-key": "sk-override-secret" } }
            }
          }
        }
      })
    );
    const modelsRaw = (await (await fetch(`${server.url}/api/config/raw?file=models&scope=global`, { headers })).json()) as {
      rawText: string;
    };
    expect(modelsRaw.rawText).not.toContain("sk-override-secret");
    expect(modelsRaw.rawText).toContain("__PI_STUDIO_REDACTED__");
    const putOverride = await fetch(`${server.url}/api/config/raw`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        file: "models",
        scope: "global",
        rawText: modelsRaw.rawText.replace("https://api.example.com/v1", "https://api.example.com/v3")
      })
    });
    expect(putOverride.status).toBe(200);
    const diskOverride = fs.readFileSync(path.join(agentDir, "models.json"), "utf8");
    expect(diskOverride).toContain("sk-override-secret");
    expect(diskOverride).toContain("sk-model-secret");

    // 2. Malformed models.json + placeholder in PUT /api/config/raw must be rejected with 400
    fs.writeFileSync(path.join(agentDir, "models.json"), `{ "providers": { "custom": { "apiKey": "sk-broken" `);
    const badRehydrate = await fetch(`${server.url}/api/config/raw`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        file: "models",
        scope: "global",
        rawText: JSON.stringify({
          providers: {
            custom: { baseUrl: "https://api.example.com/v3", apiKey: "__PI_STUDIO_REDACTED__", models: [{ id: "m1" }] }
          }
        })
      })
    });
    expect(badRehydrate.status).toBe(400);

    // 3. Symlinked .pi/settings.json -> auth.json must fail raw read and never leak auth secret into /api/config/settings
    fs.mkdirSync(path.join(projDir, ".pi"), { recursive: true });
    fs.symlinkSync(path.join(agentDir, "auth.json"), path.join(projDir, ".pi", "settings.json"));
    const symRaw = await fetch(`${server.url}/api/config/raw?file=settings&scope=project&projectId=${encodeURIComponent(projectId)}`, {
      headers
    });
    expect(symRaw.status).toBe(400);
    const dualSettingsRes = await fetch(`${server.url}/api/config/settings?projectId=${encodeURIComponent(projectId)}`, { headers });
    expect(dualSettingsRes.status).toBe(200);
    expect(await dualSettingsRes.text()).not.toContain("sk-auth-secret");
    fs.unlinkSync(path.join(projDir, ".pi", "settings.json"));

    // 4. Untrusted project MCP server cannot run testSingleMcpServer
    fs.writeFileSync(
      path.join(projDir, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { projSrv: { command: "npx", args: ["-y", "proj-mcp"] } } })
    );
    const untrustedProbe = await fetch(`${server.url}/api/mcp/servers/projSrv/test`, {
      method: "POST",
      headers,
      body: JSON.stringify({ scope: "project", projectId })
    });
    expect(untrustedProbe.status).toBe(400);

    // 5. Invalid scope & invalid trust decision return 400
    expect((await fetch(`${server.url}/api/config/raw?file=settings&scope=bogus`, { headers })).status).toBe(400);
    expect(
      (
        await fetch(`${server.url}/api/trust`, {
          method: "POST",
          headers,
          body: JSON.stringify({ projectId, decision: "yes" })
        })
      ).status
    ).toBe(400);
  });
});
