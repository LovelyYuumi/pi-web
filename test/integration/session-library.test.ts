import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import type { SessionLocation } from "../../src/shared/types.js";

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
    if (message.type === "sessions_changed" && !message.locations) invalidations.push(message.projectId);
  }));
  expect((await deleteChat("active", "duplicate-id", "copy.jsonl")).status).toBe(200);
  expect(existsSync(join(nativeDir, "copy.jsonl"))).toBe(false);
  expect(existsSync(join(nativeDir, "record.jsonl"))).toBe(true);
  expect(server.runtimes.getRuntime(record.sessionKey)).toBeDefined();
  expect(invalidations).toEqual([project.projectId]);
  expect(server.runtimes.listSessionsForProject(sharedProject.projectId)).toEqual([]);
  expect(server.runtimes.listSessionsForProject(project.projectId)).toMatchObject([{ fileName: "record.jsonl", isLoaded: true }]);
});

it("notifies connected views about external changes from the first native session to archive and deletion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-studio-library-watch-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const projectDir = join(dir, "project");
  mkdirSync(projectDir);
  const server = await startPiWebServer({ preferredPort: 0, strictPort: true, idleTimeoutMs: 0, writeStateFiles: false,
    piBin: fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url)), offline: true,
    agentDirOverride: join(dir, "agent") });
  cleanups.push(() => server.stop());
  const project = server.runtimes.registerProject(projectDir);
  const { projectId } = project;
  const sessionDir = server.runtimes.getProjectFolder(projectId)!.sessionDir;
  const file = join(sessionDir, "first.jsonl");
  const archiveDir = join(sessionDir, ".pi-studio-archive");
  const archived = join(archiveDir, "first.jsonl");
  const changes: SessionLocation[][] = [];
  cleanups.push(server.runtimes.onBroadcast((event) => {
    if (event.type === "sessions_changed" && event.projectId === projectId && event.locations) changes.push(event.locations);
  }));

  expect(server.runtimes.listSessionsForProject(projectId)).toEqual([]);
  async function changed(operation: string, locations: SessionLocation[], mutate: () => void) {
    changes.length = 0;
    mutate();
    await vi.waitFor(() => expect(changes.flat(), operation).toEqual(expect.arrayContaining(locations)), { timeout: 3000 });
  }

  const row = (entry: object) => JSON.stringify(entry) + "\n";
  await changed("create the session directory and its first session", ["active"], () => {
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(file, row({ type: "session", version: 3, id: "native-chat", cwd: project.cwd }));
  });
  expect(server.runtimes.listSessionsForProject(projectId)).toMatchObject([{ sessionId: "native-chat", messageCount: 0 }]);

  await changed("append a message", ["active"], () => appendFileSync(file, row({ type: "message", message: { role: "user", content: "Native Pi prompt" } })));
  expect(server.runtimes.listSessionsForProject(projectId)).toMatchObject([{ messageCount: 1, firstMessage: "Native Pi prompt" }]);
  await changed("rename the session", ["active"], () => appendFileSync(file, row({ type: "session_info", name: "Renamed in Pi" })));
  expect(server.runtimes.listSessionsForProject(projectId)).toMatchObject([{ name: "Renamed in Pi" }]);

  await changed("archive the session", ["active", "archive"], () => {
    mkdirSync(archiveDir);
    renameSync(file, archived);
  });
  expect(server.runtimes.listSessionsForProject(projectId)).toEqual([]);
  expect(server.runtimes.getSessionLibrary(projectId).archive).toMatchObject([{ name: "Renamed in Pi" }]);

  await changed("restore the session", ["archive", "active"], () => renameSync(archived, file));
  expect(server.runtimes.getSessionLibrary(projectId).archive).toEqual([]);
  expect(server.runtimes.listSessionsForProject(projectId)).toMatchObject([{ name: "Renamed in Pi", messageCount: 1 }]);
  await changed("delete the session", ["active"], () => unlinkSync(file));
  expect(server.runtimes.listSessionsForProject(projectId)).toEqual([]);
});

it("returns project metadata without reading history when the caller opts out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-studio-project-summary-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const server = await startPiWebServer({ preferredPort: 0, strictPort: true, idleTimeoutMs: 0, writeStateFiles: false,
    piBin: fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url)), offline: true,
    agentDirOverride: join(dir, "agent") });
  cleanups.push(() => server.stop());
  const project = server.runtimes.registerProject(dir);
  const cookie = server.auth.exchangeCode(server.auth.mintHandoff(project.projectId).handoffCode)!.session;
  const headers = { Cookie: `pi_web_sid=${cookie.sessionId}`, Origin: server.url };
  const list = vi.spyOn(server.runtimes, "listSessionsForProject");
  cleanups.push(() => list.mockRestore());
  const response = await fetch(`${server.url}/api/projects?includeSessions=0`, { headers });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ projects: [project] });
  expect(list).not.toHaveBeenCalled();
  expect(await (await fetch(`${server.url}/api/projects`, { headers })).json()).toMatchObject({ sessionsByProject: { [project.projectId]: [] } });
  expect(list).toHaveBeenCalledWith(project.projectId);
});

it("supports batch archiving and deleting project sessions with busy-session protection and consolidated broadcasts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-studio-library-batch-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const projectDir = join(dir, "project");
  const nativeDir = join(dir, "native-sessions");
  mkdirSync(projectDir);
  mkdirSync(nativeDir);

  const row = (id: string) => JSON.stringify({ type: "session", version: 3, id, cwd: projectDir }) + "\n";
  for (const [file, id] of [
    ["a.jsonl", "sess-a"],
    ["b.jsonl", "sess-b"],
    ["c.jsonl", "sess-c"],
    ["busy.jsonl", "sess-busy"]
  ] as const) {
    writeFileSync(join(nativeDir, file), row(id));
  }

  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    idleTimeoutMs: 0,
    writeStateFiles: false,
    piBin: fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url)),
    offline: true,
    sessionDirOverride: nativeDir,
    agentDirOverride: join(dir, "agent")
  });
  cleanups.push(() => server.stop());

  const project = server.runtimes.registerProject(projectDir);
  const cookie = server.auth.exchangeCode(server.auth.mintHandoff(project.projectId).handoffCode)!.session;
  const headers = { Cookie: `pi_web_sid=${cookie.sessionId}`, Origin: server.url, "Content-Type": "application/json" };
  const batchUrl = `${server.url}/api/projects/${project.projectId}/session-library/batch`;
  const postBatch = (body: unknown, csrf = cookie.csrfToken) =>
    fetch(batchUrl, {
      method: "POST",
      headers: { ...headers, "x-pi-web-csrf": csrf },
      body: JSON.stringify(body)
    });

  // Security and validation checks
  expect((await postBatch({ from: "active", action: "delete", items: [] }, "")).status).toBe(403);
  expect((await postBatch({ from: "active", action: "delete", items: [] })).status).toBe(400);
  expect((await postBatch({ from: "active", action: "invalid", items: [{ folderId: project.defaultFolderId, sessionId: "sess-a", fileName: "a.jsonl" }] })).status).toBe(400);

  // Start a busy runtime on sess-busy so batch delete must skip it while deleting idle peers
  const busyRuntime = await server.runtimes.resumeSession(project.projectId, "sess-busy");
  await busyRuntime.sendPrompt({ message: "Hold open [CONFIRM]" });
  await expect.poll(() => busyRuntime.waitingInput).toBe(true);

  const broadcasts: Array<string | undefined> = [];
  cleanups.push(server.runtimes.onBroadcast((msg) => {
    if (msg.type === "sessions_changed" && !msg.locations) broadcasts.push(msg.projectId);
  }));

  // Batch archive a + b (with a duplicate entry that must be deduplicated cleanly)
  const archiveRes = await postBatch({
    from: "active",
    action: "archive",
    items: [
      { folderId: project.defaultFolderId, sessionId: "sess-a", fileName: "a.jsonl" },
      { folderId: project.defaultFolderId, sessionId: "sess-a", fileName: "a.jsonl" },
      { folderId: project.defaultFolderId, sessionId: "sess-b", fileName: "b.jsonl" }
    ]
  });
  expect(archiveRes.status).toBe(200);
  const archiveBody = await archiveRes.json();
  expect(archiveBody.succeeded).toHaveLength(2);
  expect(archiveBody.failed).toEqual([]);
  expect(archiveBody.library.archive.map((s: { sessionId: string }) => s.sessionId).sort()).toEqual(["sess-a", "sess-b"]);
  expect(broadcasts).toEqual([project.projectId]);

  // Batch delete c + busy -> c is deleted, busy is safely skipped
  broadcasts.length = 0;
  const deleteRes = await postBatch({
    from: "active",
    action: "delete",
    items: [
      { folderId: project.defaultFolderId, sessionId: "sess-c", fileName: "c.jsonl" },
      { folderId: project.defaultFolderId, sessionId: "sess-busy", fileName: "busy.jsonl" }
    ]
  });
  expect(deleteRes.status).toBe(200);
  const deleteBody = await deleteRes.json();
  expect(deleteBody.succeeded).toEqual([{ folderId: project.defaultFolderId, sessionId: "sess-c", fileName: "c.jsonl" }]);
  expect(deleteBody.failed).toHaveLength(1);
  expect(deleteBody.failed[0].sessionId).toBe("sess-busy");
  expect(existsSync(join(nativeDir, "c.jsonl"))).toBe(false);
  expect(existsSync(join(nativeDir, "busy.jsonl"))).toBe(true);
  expect(broadcasts).toEqual([project.projectId]);

  await busyRuntime.abortAndClearQueue();
  const finalDelete = await postBatch({
    from: "active",
    action: "delete",
    items: [{ folderId: project.defaultFolderId, sessionId: "sess-busy", fileName: "busy.jsonl" }]
  });
  expect(finalDelete.status).toBe(200);
  expect((await finalDelete.json()).failed).toEqual([]);
  expect(existsSync(join(nativeDir, "busy.jsonl"))).toBe(false);
});
