import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

it("archives and trashes only an authorized native session, restoring the original data until explicit deletion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-studio-library-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const first = join(dir, "first");
  const second = join(dir, "second");
  const nativeDir = join(dir, "native-sessions");
  for (const folder of [first, second, nativeDir]) mkdirSync(folder);
  const contents = (id: string, cwd: string) => JSON.stringify({ type: "session", version: 3, id, cwd }) + "\n";
  const own = contents("my-session", first);
  writeFileSync(join(nativeDir, "first.jsonl"), own);
  writeFileSync(join(nativeDir, "second.jsonl"), contents("other-session", second));
  symlinkSync(join(nativeDir, "first.jsonl"), join(nativeDir, "alias.jsonl"));
  const server = await startPiWebServer({ preferredPort: 0, strictPort: true, idleTimeoutMs: 0, writeStateFiles: false,
    piBin: fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url)), offline: true,
    sessionDirOverride: nativeDir, agentDirOverride: join(dir, "agent") });
  cleanups.push(() => server.stop());
  const project = server.runtimes.registerProject(first);
  server.runtimes.registerProject(second);
  const cookie = server.auth.exchangeCode(server.auth.mintHandoff(project.projectId).handoffCode)!.session;
  const headers = { Cookie: `pi_web_sid=${cookie.sessionId}`, Origin: server.url, "Content-Type": "application/json" };
  const libraryUrl = `${server.url}/api/projects/${project.projectId}/session-library`;
  const action = (from: string, action: string, sessionId = "my-session", csrf = cookie.csrfToken) => fetch(libraryUrl, {
    method: "POST", headers: { ...headers, "x-pi-web-csrf": csrf },
    body: JSON.stringify({ from, action, sessionId, folderId: project.defaultFolderId })
  });
  expect((await action("active", "archive", "my-session", "")).status).toBe(403);
  expect((await action("active", "trash", "other-session")).status).toBe(409);
  expect(server.runtimes.listSessionsForProject(project.projectId).map(({ sessionId }) => sessionId)).toEqual(["my-session"]);
  const archive = await action("active", "archive");
  expect(await archive.json()).toMatchObject({ archive: [{ sessionId: "my-session" }], trash: [] });
  expect(server.runtimes.listSessionsForProject(project.projectId)).toEqual([]);
  await expect(server.runtimes.resumeSession(project.projectId, "my-session")).rejects.toThrow();
  expect(await (await action("archive", "restore")).json()).toEqual({ archive: [], trash: [] });
  expect(server.runtimes.listSessionsForProject(project.projectId).map(({ sessionId }) => sessionId)).toEqual(["my-session"]);
  expect(readFileSync(join(nativeDir, "first.jsonl"), "utf8")).toBe(own);
  expect((await action("active", "archive")).status).toBe(200);
  expect(await (await action("archive", "trash")).json()).toMatchObject({ archive: [], trash: [{ sessionId: "my-session" }] });
  expect((await action("trash", "restore")).status).toBe(200);
  expect(readFileSync(join(nativeDir, "first.jsonl"), "utf8")).toBe(own);
  expect((await action("active", "purge")).status).toBe(409);
  expect((await action("active", "trash")).status).toBe(200);
  expect(await (await action("trash", "purge")).json()).toEqual({ archive: [], trash: [] });
});
