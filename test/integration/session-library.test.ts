import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

it("restores archived and legacy trash sessions, and permanently deletes only the authorized idle chat", async () => {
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
  const action = (from: string, action: string, sessionId = "my-session", csrf = cookie.csrfToken, fileName?: string) => fetch(libraryUrl, {
    method: "POST", headers: { ...headers, "x-pi-web-csrf": csrf },
    body: JSON.stringify({ from, action, sessionId, fileName, folderId: project.defaultFolderId })
  });
  const deleteChat = (from: string, sessionId: string, fileName: string, csrf = cookie.csrfToken) =>
    action(from, "delete", sessionId, csrf, fileName);
  expect((await action("active", "archive", "my-session", "")).status).toBe(403);
  expect((await deleteChat("active", "my-session", "first.jsonl", "")).status).toBe(403);
  expect((await action("active", "trash", "other-session")).status).toBe(409);
  expect((await deleteChat("active", "other-session", "second.jsonl")).status).toBe(409);
  expect((await deleteChat("active", "my-session", "alias.jsonl")).status).toBe(409);
  expect((await action("active", "delete")).status).toBe(400);
  expect((await action("active", "purge")).status).toBe(409);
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
  const runtime = await server.runtimes.resumeSession(project.projectId, "my-session");
  await runtime.sendPrompt({ message: "Keep this chat open [CONFIRM]" });
  await expect.poll(() => runtime.waitingInput).toBe(true);
  expect((await deleteChat("active", "my-session", "first.jsonl")).status).toBe(409);
  expect(existsSync(join(nativeDir, "first.jsonl"))).toBe(true);
  await runtime.abortAndClearQueue();

  expect(await (await deleteChat("active", "my-session", "first.jsonl")).json()).toEqual({ archive: [], trash: [] });
  expect(existsSync(join(nativeDir, "first.jsonl"))).toBe(false);
  expect(server.runtimes.getRuntime(runtime.sessionKey)).toBeUndefined();
  expect(server.runtimes.listSessionsForProject(project.projectId)).toEqual([]);
  await expect(server.runtimes.resumeSession(project.projectId, "my-session")).rejects.toThrow();
  expect((await action("archive", "restore")).status).toBe(409);
  expect((await action("trash", "restore")).status).toBe(409);
  expect(readFileSync(join(nativeDir, "second.jsonl"), "utf8")).toBe(contents("other-session", second));

  writeFileSync(join(nativeDir, "archived.jsonl"), contents("archived-session", first));
  expect((await action("active", "archive", "archived-session")).status).toBe(200);
  expect((await action("archive", "purge", "archived-session")).status).toBe(409);
  expect(await (await deleteChat("archive", "archived-session", "archived.jsonl")).json()).toEqual({ archive: [], trash: [] });
  expect(existsSync(join(nativeDir, ".pi-studio-archive", "archived.jsonl"))).toBe(false);

  writeFileSync(join(nativeDir, "legacy.jsonl"), contents("legacy-session", first));
  expect((await action("active", "trash", "legacy-session")).status).toBe(200);
  expect(await (await action("trash", "purge", "legacy-session")).json()).toEqual({ archive: [], trash: [] });

  for (const fileName of ["record.jsonl", "copy.jsonl"]) {
    writeFileSync(join(nativeDir, fileName), contents("duplicate-id", first));
  }
  const resume = async (fileName: string) => {
    const response = await fetch(`${server.url}/api/projects/${project.projectId}/sessions/resume`, {
      method: "POST", headers: { ...headers, "x-pi-web-csrf": cookie.csrfToken },
      body: JSON.stringify({ sessionId: "duplicate-id", folderId: project.defaultFolderId, fileName })
    });
    expect(response.status).toBe(200);
    const { snapshot } = await response.json();
    expect(snapshot.sessionFile).toBe(join(nativeDir, fileName));
    return snapshot;
  };
  const record = await resume("record.jsonl");
  expect(server.runtimes.listSessionsForProject(project.projectId)).toEqual(expect.arrayContaining([
    expect.objectContaining({ fileName: "record.jsonl", isLoaded: true, canUnload: true }),
    expect.objectContaining({ fileName: "copy.jsonl", isLoaded: false, canUnload: false })
  ]));
  const copy = await resume("copy.jsonl");
  expect(copy.sessionKey).not.toBe(record.sessionKey);
  expect((await resume("record.jsonl")).sessionKey).toBe(record.sessionKey);
  expect((await deleteChat("active", "my-session", "copy.jsonl")).status).toBe(409);
  const sharedProject = server.runtimes.createProject({ name: "Shared directory", folders: [first] });
  const invalidations: Array<string | undefined> = [];
  cleanups.push(server.runtimes.onBroadcast((message) => {
    if (message.type === "sessions_changed") invalidations.push(message.projectId);
  }));
  expect((await deleteChat("active", "duplicate-id", "copy.jsonl")).status).toBe(200);
  expect(existsSync(join(nativeDir, "copy.jsonl"))).toBe(false);
  expect(existsSync(join(nativeDir, "record.jsonl"))).toBe(true);
  expect(server.runtimes.getRuntime(record.sessionKey)).toBeDefined();
  expect(invalidations).toEqual([project.projectId]);
  expect(server.runtimes.listSessionsForProject(sharedProject.projectId)).toEqual([]);
  expect(server.runtimes.listSessionsForProject(project.projectId)).toMatchObject([{ fileName: "record.jsonl", isLoaded: true }]);
});
