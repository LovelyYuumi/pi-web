import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import type { ThirdPartyAgentStatus } from "../../src/shared/types.js";

const fakePi = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function serverFor(offline: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-agent-test-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const agentDir = join(dir, "agent");
  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    piBin: fakePi,
    agentDirOverride: agentDir,
    offline,
    writeStateFiles: false,
    idleTimeoutMs: 0
  });
  cleanup.push(() => server.stop());
  const { handoffCode } = server.auth.mintHandoff(server.runtimes.registerProject(dir).projectId);
  const exchange = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { Origin: server.url, "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoffCode })
  });
  const cookie = exchange.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = await exchange.json() as { csrfToken: string };
  const headers = { Cookie: cookie, Origin: server.url, "x-pi-web-csrf": csrfToken };
  const request = (path = "", method = "GET") => fetch(`${server.url}/api/agents${path}`, { headers, method });
  const list = async () => {
    const response = await request();
    const raw = await response.text();
    expect(raw).not.toContain("fixture-local-secret");
    return (JSON.parse(raw) as { agents: ThirdPartyAgentStatus[] }).agents;
  };
  return { server, agentDir, cookie, request, list };
}

it("enforces auth and CSRF on /api/agents and exposes managed Qoder ACP status", async () => {
  const { server, cookie, request, list } = await serverFor(false);
  expect((await fetch(`${server.url}/api/agents`)).status).toBe(401);
  const rejected = await fetch(`${server.url}/api/agents/qoder/connect`, {
    method: "POST",
    headers: { Origin: server.url, Cookie: cookie }
  });
  expect(rejected.status).toBe(403);
  expect((await request("/external/connect", "POST")).status).toBe(404);
  expect((await request("/antigravity/connect", "POST")).status).toBe(404);
  const initialPayload = await (await request()).json() as {
    agents: ThirdPartyAgentStatus[];
    legacyAntigravity: unknown;
  };
  expect(initialPayload.legacyAntigravity).toBeNull();
  expect(initialPayload.agents).toEqual([
    expect.objectContaining({ id: "qoder", providerId: "qoder-acp", extensionInstalled: false, models: [] })
  ]);
});

it("exposes legacy Antigravity status when leftover artifacts exist and supports one-click uninstall", async () => {
  const { agentDir, request } = await serverFor(false);
  const pkgDir = join(agentDir, "npm", "node_modules", "pi-antigravity-acp-provider");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, "package.json"), "{}", "utf8");

  const before = await (await request()).json() as { legacyAntigravity: { packageInstalled: boolean } | null };
  expect(before.legacyAntigravity?.packageInstalled).toBe(true);

  const res = await request("/antigravity/uninstall", "POST");
  expect(res.status).toBe(200);
  const body = await res.json() as { legacyAntigravity: unknown };
  expect(body.legacyAntigravity).toBeNull();
});

it("refuses a setup that would install components or sign in from offline mode", async () => {
  const { request, list } = await serverFor(true);
  expect((await request("/qoder/connect", "POST")).status).toBe(202);
  await vi.waitFor(async () => {
    expect((await list())[0]).toMatchObject({
      extensionInstalled: false,
      setup: { phase: "failed", error: "offline" }
    });
  });
});

it("reads and updates universal ACP permission policy and per-provider overrides with CSRF enforcement", async () => {
  const { server, cookie, list } = await serverFor(false);
  const initialAgents = await list();
  expect(initialAgents.find((a) => a.id === "qoder")?.permissionMode).toBe("default");

  const missingCsrf = await fetch(`${server.url}/api/agents/acp-permissions`, {
    method: "PUT",
    headers: { Origin: server.url, Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ defaultMode: "allow_all" })
  });
  expect(missingCsrf.status).toBe(403);

  const { handoffCode } = server.auth.mintHandoff(server.runtimes.getProjects()[0]!.projectId);
  const exchange = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { Origin: server.url, "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoffCode })
  });
  const authedCookie = exchange.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = await exchange.json() as { csrfToken: string };
  const authHeaders = {
    Cookie: authedCookie,
    Origin: server.url,
    "x-pi-web-csrf": csrfToken,
    "Content-Type": "application/json"
  };

  const badMode = await fetch(`${server.url}/api/agents/acp-permissions`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ defaultMode: "dont_ask" })
  });
  expect(badMode.status).toBe(400);

  // Set universal default -> cascades to Qoder ACP
  const universalOk = await fetch(`${server.url}/api/agents/acp-permissions`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ defaultMode: "allow_all" })
  });
  expect(universalOk.status).toBe(200);
  const universalBody = await universalOk.json() as {
    agents: ThirdPartyAgentStatus[];
    acpPermissions: { defaultMode: string; providers: Record<string, string> };
  };
  expect(universalBody.acpPermissions.defaultMode).toBe("allow_all");
  expect(universalBody.agents.find((a) => a.id === "qoder")?.permissionMode).toBe("bypass_permissions");

  // Override an arbitrary future ACP agent & reset back to inherit
  const futureOk = await fetch(`${server.url}/api/agents/acp-permissions`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ providerId: "claude-acp", mode: "auto_edit" })
  });
  expect(futureOk.status).toBe(200);
  const futureBody = await futureOk.json() as { acpPermissions: { providers: Record<string, string> } };
  expect(futureBody.acpPermissions.providers["claude-acp"]).toBe("auto_edit");

  // Legacy Qoder settings endpoint remains compatible
  const legacyOk = await fetch(`${server.url}/api/agents/qoder/settings`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ permissionMode: "accept_edits" })
  });
  expect(legacyOk.status).toBe(200);
  expect((await list()).find((a) => a.id === "qoder")?.permissionMode).toBe("accept_edits");
});
