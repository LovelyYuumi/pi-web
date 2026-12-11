import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { PERMISSION_STATE_CUSTOM_TYPE, PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import { startPiWebServer } from "../../src/daemon.js";
import { resolvePiSessionDir } from "../../src/pi/discovery.js";
import { getPiDefaultPermissionPath, writeDefaultPermissionMode } from "../../src/pi/settings-store.js";
import type { SessionRuntime } from "../../src/server/session-runtime.js";
import type { SessionPermissionMode, SessionPermissionState, SessionSnapshot } from "../../src/shared/types.js";

const piBin = fileURLToPath(new URL("../fixtures/fake-permission-default-pi.mjs", import.meta.url));
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
  vi.unstubAllEnvs();
});

async function setup(provider?: string) {
  vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY", undefined);
  vi.stubEnv("TEST_PI_PERMISSION_PROVIDER", provider);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-web-permission-default-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const cwd = join(dir, "project");
  const agentDir = join(dir, "agent");
  mkdirSync(cwd);
  const server = await startPiWebServer({
    preferredPort: 0, strictPort: true, piBin, agentDirOverride: agentDir,
    offline: true, writeStateFiles: false, idleTimeoutMs: 0
  });
  cleanup.push(() => server.stop());
  const { projectId } = server.runtimes.registerProject(cwd);
  return { cwd, agentDir, server, runtimes: server.runtimes, projectId };
}

function expectMode(runtime: SessionRuntime, baseMode: SessionPermissionMode, defaultMode = baseMode) {
  const snapshot = runtime.getSnapshot();
  expect(snapshot.permission).toMatchObject({ baseMode, defaultMode, effectiveReadOnly: baseMode === "read-only" });
  expect(JSON.parse(snapshot.extensionStatuses[PERMISSION_STATUS_KEY]!)).toMatchObject({ baseMode });
}

it("starts a new Studio draft in ask-risky for missing or invalid mode and honors all explicit modes", async () => {
  const { agentDir, runtimes, projectId } = await setup();
  const draft = await runtimes.createDraftSession(projectId);
  expectMode(draft, "ask-risky");
  await draft.setPermissionMode("standard");
  expectMode(draft, "standard", "ask-risky");

  const permissionsPath = getPiDefaultPermissionPath(agentDir);
  mkdirSync(dirname(permissionsPath), { recursive: true });
  const malformed = "{ invalid JSON";
  writeFileSync(permissionsPath, malformed);
  expectMode(await runtimes.createDraftSession(projectId), "ask-risky");
  expect(readFileSync(permissionsPath, "utf8")).toBe(malformed);

  writeFileSync(permissionsPath, "{}");
  for (const mode of ["standard", "read-only", "ask-risky"] as const) {
    writeDefaultPermissionMode(mode, agentDir);
    expectMode(await runtimes.createDraftSession(projectId), mode);
  }
});

it("returns the updated draft snapshot when changing permission over HTTP without a WebSocket", async () => {
  const { server, runtimes, projectId } = await setup();
  const draft = await runtimes.createDraftSession(projectId);
  const before = draft.getSnapshot();
  const { handoffCode } = server.auth.mintHandoff(projectId);
  const exchange = await fetch(`${server.url}/api/auth/exchange`, {
    method: "POST",
    headers: { Origin: server.url, "Content-Type": "application/json" },
    body: JSON.stringify({ code: handoffCode })
  });
  expect(exchange.status).toBe(200);
  const cookie = exchange.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = (await exchange.json()) as { csrfToken: string };

  const sessionUrl = `${server.url}/api/sessions/${encodeURIComponent(draft.sessionKey)}`;
  const response = await fetch(`${sessionUrl}/permission`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: server.url, "Content-Type": "application/json", "x-pi-web-csrf": csrfToken },
    body: JSON.stringify({ mode: "read-only" })
  });
  expect(response.status).toBe(200);
  const { permission, snapshot } = (await response.json()) as { permission: SessionPermissionState; snapshot: SessionSnapshot };
  expect(permission).toMatchObject({ baseMode: "read-only", defaultMode: "ask-risky", effectiveReadOnly: true });
  expect(snapshot.permission).toEqual(permission);
  expect(snapshot.sessionKey).toBe(before.sessionKey);
  expect(snapshot.seq).toBeGreaterThan(before.seq);
  expect(JSON.parse(snapshot.extensionStatuses[PERMISSION_STATUS_KEY]!)).toMatchObject({ baseMode: "read-only" });

  const current = await fetch(`${sessionUrl}/snapshot`, { headers: { Cookie: cookie } });
  expect(current.status).toBe(200);
  expect(await current.json()).toEqual({ snapshot });
});

it("updates the default only for drafts that have not chosen a permission mode", async () => {
  const { agentDir, runtimes, projectId } = await setup();
  const inherited = await runtimes.createDraftSession(projectId);
  const explicit = await runtimes.createDraftSession(projectId);
  await explicit.setPermissionMode("ask-risky"); // Choosing the current default is still an override.
  expect(explicit.isUnusedDraft).toBe(true);
  expectMode(explicit, "ask-risky");

  writeDefaultPermissionMode("standard", agentDir);
  await runtimes.syncDefaultPermissionMode("standard");

  expectMode(inherited, "standard");
  expectMode(explicit, "ask-risky", "standard");

  writeDefaultPermissionMode("read-only", agentDir);
  await runtimes.syncDefaultPermissionMode("read-only");
  expectMode(inherited, "read-only");
  expectMode(explicit, "ask-risky", "read-only");

  await runtimes.unloadSession(explicit);
  expect(await runtimes.createDraftSession(projectId, undefined, explicit.sessionKey)).toBe(explicit);
  expectMode(explicit, "ask-risky", "read-only");
  expect(await explicit.reloadForConfigChange()).toBe("reloaded");
  expectMode(explicit, "ask-risky", "read-only");

  await runtimes.unloadSession(inherited);
  writeDefaultPermissionMode("standard", agentDir);
  await runtimes.syncDefaultPermissionMode("standard");
  expect(await runtimes.createDraftSession(projectId, undefined, inherited.sessionKey)).toBe(inherited);
  expectMode(inherited, "standard");
  expectMode(explicit, "ask-risky", "standard");
});

it("preserves an explicit slash-command choice on a draft without a session file on disk", async () => {
  const { agentDir, runtimes, projectId } = await setup();
  const draft = await runtimes.createDraftSession(projectId);
  expect(await draft.sendPrompt({ message: "/permission readonly" })).toMatchObject({ disposition: "handled" });
  expect(existsSync(draft.currentSessionFile!)).toBe(false);
  expectMode(draft, "read-only", "ask-risky");

  writeDefaultPermissionMode("standard", agentDir);
  await runtimes.syncDefaultPermissionMode("standard");
  expectMode(draft, "read-only", "standard");
  expect(await draft.reloadForConfigChange()).toBe("reloaded");
  expectMode(draft, "read-only", "standard");
});

it("blocks ACP under a restrictive inherited mode while preserving an explicit standard choice", async () => {
  const { agentDir, runtimes, projectId } = await setup("qoder-acp");
  writeDefaultPermissionMode("standard", agentDir);
  const inherited = await runtimes.createDraftSession(projectId);
  const explicit = await runtimes.createDraftSession(projectId);
  await explicit.setPermissionMode("standard");

  writeDefaultPermissionMode("read-only", agentDir);
  const sync = runtimes.syncDefaultPermissionMode("read-only");
  await expect(inherited.sendPrompt({ message: "Hello" })).rejects.toThrow(/不支持 Pi 工具拦截守卫/);
  await sync;
  expectMode(inherited, "read-only");
  expectMode(explicit, "standard", "read-only");
  expect(await explicit.sendPrompt({ message: "Hello" })).toMatchObject({ disposition: "started" });
  expect(explicit.getSnapshot().acpSessionAutoApprove).toEqual([]);
});

it("uses the safe fallback on resumed history without rewriting it and honors saved branch permissions", async () => {
  const { cwd, agentDir, runtimes, projectId } = await setup();
  const { sessionDir } = resolvePiSessionDir(cwd, { agentDir });
  mkdirSync(sessionDir, { recursive: true });
  function history(mode?: SessionPermissionMode) {
    const id = randomUUID();
    const timestamp = "2026-01-01T00:00:00.000Z";
    const file = join(sessionDir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    const entries = [
      { type: "session", version: 3, id, cwd, timestamp },
      { type: "message", id: "user", parentId: null, timestamp, message: { role: "user", content: "Previous prompt" } },
      ...(mode ? [{ type: "custom", customType: PERMISSION_STATE_CUSTOM_TYPE, id: "mode", parentId: "user", timestamp, data: { baseMode: mode } }] : [])
    ];
    const raw = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    writeFileSync(file, raw);
    return { id, file, raw };
  }
  const legacy = history();
  expectMode(await runtimes.resumeSession(projectId, legacy.id), "ask-risky");

  const saved = history("standard");
  writeDefaultPermissionMode("read-only", agentDir);
  expectMode(await runtimes.resumeSession(projectId, saved.id), "standard", "read-only");
  expectMode(await runtimes.resumeSession(projectId, history().id), "read-only");
  expect(readFileSync(legacy.file, "utf8")).toBe(legacy.raw);
  expect(readFileSync(saved.file, "utf8")).toBe(saved.raw);
});
