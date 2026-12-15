import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePiSessionDir } from "../../src/pi/discovery.js";
import { startPiWebServer } from "../../src/daemon.js";
import { loadPersistedProjects } from "../../src/server/projects-store.js";
import { RuntimeManager } from "../../src/server/runtime-manager.js";
import { buildPiTuiLaunchSpec } from "../../src/server/terminal-manager.js";
import type { SessionSnapshot } from "../../src/shared/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

function writeLegacySessionFile(opts: {
  cwd: string;
  agentDir: string;
  sessionId: string;
  userText: string;
  projectId?: string;
}): string {
  const canonicalCwd = fs.realpathSync(opts.cwd);
  const { sessionDir } = resolvePiSessionDir(canonicalCwd, { agentDir: opts.agentDir });
  fs.mkdirSync(sessionDir, { recursive: true });
  const filePath = path.join(sessionDir, `2026-12-04T10-00-00-000Z_${opts.sessionId}.jsonl`);
  const lines: string[] = [
    JSON.stringify({
      type: "session",
      version: 3,
      id: opts.sessionId,
      timestamp: "2026-12-04T10:00:00.000Z",
      cwd: canonicalCwd
    })
  ];
  if (opts.projectId) {
    lines.push(
      JSON.stringify({
        type: "custom",
        customType: "pi-studio:project",
        id: "cust01",
        parentId: null,
        timestamp: "2026-12-04T10:00:00.001Z",
        data: { projectId: opts.projectId }
      })
    );
  }
  lines.push(
    JSON.stringify({
      type: "message",
      id: "msg01",
      parentId: opts.projectId ? "cust01" : null,
      timestamp: "2026-12-04T10:00:01.000Z",
      message: {
        role: "user",
        content: [{ type: "text", text: opts.userText }],
        timestamp: Date.now()
      }
    })
  );
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  return filePath;
}

async function authClient(serverUrl: string, code: string) {
  const res = await fetch(`${serverUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: serverUrl },
    body: JSON.stringify({ code })
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  return {
    cookie,
    headers: {
      "Content-Type": "application/json",
      Origin: serverUrl,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    }
  };
}

describe("Project-level session isolation across shared and overlapping directories", () => {
  it("does not detach busy sessions or commit a removal when the project store is unwritable", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-busy-detach-"));
    const folders = ["one", "two"].map(name => path.join(root, name));
    const projectsFilePath = path.join(root, "projects.json");
    for (const folder of folders) fs.mkdirSync(folder);
    const manager = new RuntimeManager({
      piBin: FAKE_PI, idleTimeoutMs: 0, agentDirOverride: path.join(root, "agent"), projectsFilePath, offline: true
    });
    cleanups.push(async () => {
      await manager.shutdownAll();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });
    const project = manager.createProject({ folders });
    const { projectId, defaultFolderId: first } = project;
    const runtime = await manager.createDraftSession(projectId, first);
    manager.updateProject(projectId, { name: "Updated" });
    expect(runtime.getSnapshot().projectName).toBe("Updated");
    expect(() => manager.updateProject(projectId, { name: "Bad", defaultFolderId: "unknown" })).toThrow();
    expect(project.name).toBe("Updated");
    await runtime.sendPrompt({ message: "busy [CONFIRM]" });
    await waitFor(() => runtime.waitingInput, "pending approval");
    await expect(manager.removeFolderFromProject(projectId, first)).rejects.toThrow(/任务结束/);
    expect(manager.getRuntime(runtime.sessionKey)).toBe(runtime);
    runtime.respondExtensionDialog(runtime.getSnapshot().pendingDialogs[0]!.id, { confirmed: true });
    await waitFor(() => runtime.canMoveSession, "idle");
    fs.renameSync(projectsFilePath, projectsFilePath + ".bak");
    fs.mkdirSync(projectsFilePath);
    await expect(manager.removeFolderFromProject(projectId, first)).rejects.toThrow(/无法保存/);
    expect(manager.getRuntime(runtime.sessionKey)).toBe(runtime);
    expect(project.defaultFolderId).toBe(first);
    expect(project.folders).toHaveLength(2);
    expect(manager.listSessionsForProject(projectId)[0]?.detached).toBeUndefined();
  });

  it("keeps two owned history links on detach and reconnects them without changing a shared default", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-detach-"));
    const oldDir = path.join(tmp, "old");
    const shared = path.join(tmp, "shared");
    const agentDir = path.join(tmp, "agent");
    const projectsFilePath = path.join(tmp, "projects.json");
    for (const dir of [oldDir, shared, agentDir]) fs.mkdirSync(dir);
    const options = { piBin: FAKE_PI, idleTimeoutMs: 0, offline: true, agentDirOverride: agentDir, projectsFilePath };
    let manager = new RuntimeManager(options);
    cleanups.push(async () => {
      await manager.shutdownAll();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });
    const original = manager.registerProject(oldDir);
    const { projectId, defaultFolderId: oldId } = original;
    const other = manager.createProject({ name: "Other", folders: [shared] });
    const files = ["legacy", "studio", "archived", "trashed"].map(sessionId =>
      writeLegacySessionFile({ cwd: oldDir, agentDir, sessionId, userText: "body-not-for-index",
        projectId: sessionId === "legacy" ? undefined : projectId }));
    const originals = files.slice(0, 2).map(f => fs.readFileSync(f));
    writeLegacySessionFile({ cwd: shared, agentDir, sessionId: "other", projectId: other.projectId, userText: "other" });
    await manager.manageSession(projectId, oldId, "archived", "active", "archive");
    await manager.manageSession(projectId, oldId, "trashed", "active", "trash");
    manager.addFolderToProject(projectId, shared);
    const primary = other.defaultFolderId;
    manager.updateProject(projectId, { name: "Renamed", defaultFolderId: primary });
    const ids = (id: string) => manager.listSessionsForProject(id).map(s => s.sessionId).sort();
    expect(ids(projectId)).toEqual(["legacy", "studio"]);
    expect(ids(other.projectId)).toEqual(["other"]);
    await manager.removeFolderFromProject(projectId, oldId);
    expect(manager.getProjectFolder(projectId, oldId)).toBeUndefined();
    expect(ids(projectId)).toEqual(["legacy", "studio"]);
    expect(manager.listSessionsForProject(projectId).every(s => s.detached && !s.firstMessage)).toBe(true);
    expect(fs.readFileSync(projectsFilePath, "utf8")).not.toContain("body-not-for-index");
    await expect(manager.resumeSession(projectId, "studio")).rejects.toThrow();
    await expect(manager.manageSession(projectId, oldId, "archived", "archive", "restore")).rejects.toThrow();
    const separate = manager.registerProject(oldDir);
    expect(separate.projectId).not.toBe(projectId);
    expect(ids(separate.projectId)).toEqual([]);
    writeLegacySessionFile({ cwd: oldDir, agentDir, sessionId: "later", userText: "created after detach" });
    await manager.shutdownAll();
    manager = new RuntimeManager(options);
    expect(manager.getProject(projectId)?.project).toMatchObject({ name: "Renamed", defaultFolderId: primary });
    expect(ids(projectId)).toEqual(["legacy", "studio"]);
    expect(ids(separate.projectId)).toEqual(["later"]);
    expect(manager.getSessionLibrary(projectId)).toMatchObject({
      archive: [{ sessionId: "archived", detached: true }], trash: [{ sessionId: "trashed", detached: true }]
    });
    expect(() => manager.addFolderToProject(projectId, shared, false, true)).toThrow();
    const reconnected = manager.addFolderToProject(projectId, fs.realpathSync(oldDir), false, true);
    expect(reconnected.defaultFolderId).toBe(primary);
    expect(ids(projectId)).toEqual(["legacy", "studio"]);
    expect(ids(other.projectId)).toEqual(["other"]);
    expect(ids(separate.projectId)).toEqual(["later"]);
    expect(manager.listSessionsForProject(projectId).every(s => !s.detached && s.firstMessage === "body-not-for-index")).toBe(true);
    expect(manager.getSessionLibrary(projectId).archive[0]?.detached).toBeUndefined();
    expect(loadPersistedProjects(projectsFilePath).projects.find(p => p.projectId === projectId)?.detachedSessions).toBeUndefined();
    expect(files.slice(0, 2).map(f => fs.readFileSync(f))).toEqual(originals);
    const resumed = await manager.resumeSession(projectId, "studio");
    expect(resumed.cwd).toBe(fs.realpathSync(oldDir));
    await manager.removeFolderFromProject(projectId, oldId);
    expect(manager.getRuntime(resumed.sessionKey)).toBeUndefined();
  });

  it("keeps newly created project empty when sharing an existing project's folder and blocks cross-project resume/archive", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-iso-same-"));
    const dirA = path.join(tmp, "shared-root");
    const agentDir = path.join(tmp, "agent");
    const projectsFile = path.join(tmp, "projects.json");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    // Pre-existing untagged Pi CLI session created before Pi Studio knew about Project B.
    writeLegacySessionFile({
      cwd: dirA,
      agentDir,
      sessionId: "legacy-a1",
      userText: "Legacy task on Project A"
    });

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      projectsFilePath: projectsFile,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const projA = server.runtimes.registerProject(dirA);
    const client = await authClient(server.url, server.auth.mintHandoff(projA.projectId).handoffCode);

    // Project A sees pre-existing CLI session.
    expect(server.runtimes.listSessionsForProject(projA.projectId).map((s) => s.sessionId)).toEqual(["legacy-a1"]);

    // Create a web session inside Project A and send a prompt so it persists with `pi-studio:project`.
    const openARes = await fetch(`${server.url}/api/projects/${projA.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot: snapA } = (await openARes.json()) as { snapshot: SessionSnapshot };
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapA.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Chat owned by Project A" })
    });
    await waitFor(
      () => server.runtimes.listSessionsForProject(projA.projectId).some((s) => s.sessionId === snapA.sessionId),
      "Project A session persisted"
    );
    const webASession = server.runtimes
      .listSessionsForProject(projA.projectId)
      .find((s) => s.sessionId === snapA.sessionId)!;
    expect(webASession.projectId).toBe(projA.projectId);

    // Create Project B pointing at the EXACT SAME folder via HTTP POST /api/projects.
    const createBRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ name: "Project B", folders: [dirA] })
    });
    expect(createBRes.status).toBe(201);
    const { project: projB } = (await createBRes.json()) as {
      project: { projectId: string; folders: Array<{ folderId: string }> };
    };
    expect(projB.projectId).not.toBe(projA.projectId);

    // Newly created Project B MUST start completely clean with 0 inherited sessions!
    expect(server.runtimes.listSessionsForProject(projB.projectId)).toEqual([]);
    // Project A retains both its stamped session and its claimed legacy session.
    expect(server.runtimes.listSessionsForProject(projA.projectId).map((s) => s.sessionId).sort()).toEqual(
      [snapA.sessionId, "legacy-a1"].sort()
    );

    // Cross-project resume & archive MUST be rejected.
    await expect(server.runtimes.resumeSession(projB.projectId, snapA.sessionId)).rejects.toThrow();
    await expect(server.runtimes.resumeSession(projB.projectId, "legacy-a1")).rejects.toThrow();
    await expect(
      server.runtimes.manageSession(
        projB.projectId,
        projB.folders[0]!.folderId,
        snapA.sessionId,
        "active",
        "archive"
      )
    ).rejects.toThrow();

    // Create a session inside Project B — it stays strictly isolated to Project B.
    const openBRes = await fetch(`${server.url}/api/projects/${projB.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot: snapB } = (await openBRes.json()) as { snapshot: SessionSnapshot };
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapB.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Chat owned by Project B" })
    });
    await waitFor(
      () => server.runtimes.listSessionsForProject(projB.projectId).some((s) => s.sessionId === snapB.sessionId),
      "Project B session persisted"
    );

    expect(server.runtimes.listSessionsForProject(projB.projectId).map((s) => s.sessionId)).toEqual([snapB.sessionId]);
    expect(server.runtimes.listSessionsForProject(projA.projectId).map((s) => s.sessionId)).not.toContain(snapB.sessionId);

    // Archiving Project B's session leaves Project A untouched and shows ONLY in Project B's archive.
    const metaB = server.runtimes.listSessionsForProject(projB.projectId)[0]!;
    await server.runtimes.manageSession(projB.projectId, metaB.folderId!, metaB.sessionId, "active", "archive");
    expect(server.runtimes.getSessionLibrary(projB.projectId).archive.map((s) => s.sessionId)).toEqual([snapB.sessionId]);
    expect(server.runtimes.getSessionLibrary(projA.projectId).archive).toEqual([]);
  });

  it("assigns pre-existing overlapping secondary/primary sessions deterministically and keeps secondary-folder chats isolated", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-iso-multi-"));
    const dirReports = path.join(tmp, "reports");
    const dirShared = path.join(tmp, "vipernew-console");
    const agentDir = path.join(tmp, "agent");
    const projectsFile = path.join(tmp, "projects.json");
    fs.mkdirSync(dirReports, { recursive: true });
    fs.mkdirSync(dirShared, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      projectsFilePath: projectsFile,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    // Existing multi-folder project "WeeklyReport" (primary: dirReports, secondary: dirShared)
    const weeklyReport = server.runtimes.createProject({
      name: "周报",
      folders: [dirReports, dirShared],
      defaultFolderPath: dirReports
    });
    // Pre-existing "Console" project (primary: dirShared)
    const consoleProj = server.runtimes.createProject({
      name: "控制台",
      folders: [dirShared],
      defaultFolderPath: dirShared
    });
    const client = await authClient(server.url, server.auth.mintHandoff(weeklyReport.projectId).handoffCode);

    // Suppose an untagged pre-upgrade JSONL exists in `dirShared`: it must resolve to Console ONLY (primary folder owner),
    // never duplicated under WeeklyReport!
    writeLegacySessionFile({
      cwd: dirShared,
      agentDir,
      sessionId: "untagged-shared-1",
      userText: "Console untagged work"
    });
    expect(server.runtimes.listSessionsForProject(consoleProj.projectId).map((s) => s.sessionId)).toEqual([
      "untagged-shared-1"
    ]);
    expect(server.runtimes.listSessionsForProject(weeklyReport.projectId)).toEqual([]);

    // Start a brand-new chat in `weeklyReport` specifically inside its secondary folder `dirShared`.
    const sharedFolderInWeekly = weeklyReport.folders.find((f) => f.path === fs.realpathSync(dirShared))!;
    const draft = await server.runtimes.createDraftSession(weeklyReport.projectId, sharedFolderInWeekly.folderId);
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(draft.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Weekly report prompt in secondary folder" })
    });
    await waitFor(
      () => server.runtimes.listSessionsForProject(weeklyReport.projectId).some((s) => s.sessionId === draft.currentSessionId),
      "weeklyReport secondary-folder session persisted"
    );

    // That chat MUST show up in WeeklyReport ONLY (not in Console)!
    expect(server.runtimes.listSessionsForProject(weeklyReport.projectId).map((s) => s.sessionId)).toEqual([
      draft.currentSessionId
    ]);
    expect(server.runtimes.listSessionsForProject(consoleProj.projectId).map((s) => s.sessionId)).toEqual([
      "untagged-shared-1"
    ]);
  });

  it("still shows pre-existing external CLI sessions on a first-time folder and persists ownership claims & clones across restarts", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-iso-persist-"));
    const dir = path.join(tmp, "repo");
    const dirExtra = path.join(tmp, "extra");
    const agentDir = path.join(tmp, "agent");
    const projectsFile = path.join(tmp, "projects.json");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(dirExtra, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    // Pre-existing external Pi CLI session in `dir` before any project is registered.
    writeLegacySessionFile({
      cwd: dir,
      agentDir,
      sessionId: "cli-external-1",
      userText: "External CLI session"
    });

    const mgr1 = new RuntimeManager({
      piBin: FAKE_PI,
      idleTimeoutMs: 0,
      agentDirOverride: agentDir,
      projectsFilePath: projectsFile,
      offline: true
    });
    const proj1 = mgr1.createProject({ name: "Original", folders: [dir] });
    expect(mgr1.listSessionsForProject(proj1.projectId).map((s) => s.sessionId)).toEqual(["cli-external-1"]);

    // Clone the legacy session inside Original, then create a second project on the same `dir`
    // AND add `dir` via addFolderToProject on a third project.
    const meta1 = mgr1.listSessionsForProject(proj1.projectId)[0]!;
    const cloned = await mgr1.cloneSession(proj1.projectId, meta1.folderId!, meta1.sessionId);
    const clonedId = cloned.currentSessionId;

    const proj2 = mgr1.createProject({ name: "Duplicate", folders: [dir] });
    const proj3 = mgr1.createProject({ name: "Extra", folders: [dirExtra] });
    mgr1.addFolderToProject(proj3.projectId, dir);

    expect(mgr1.listSessionsForProject(proj2.projectId)).toEqual([]);
    expect(mgr1.listSessionsForProject(proj3.projectId)).toEqual([]);
    expect(mgr1.listSessionsForProject(proj1.projectId).map((s) => s.sessionId).sort()).toEqual(
      ["cli-external-1", clonedId].sort()
    );

    await mgr1.shutdownAll();

    // Restart RuntimeManager from persisted `projects.json` — isolation & legacy claims remain intact!
    const mgr2 = new RuntimeManager({
      piBin: FAKE_PI,
      idleTimeoutMs: 0,
      agentDirOverride: agentDir,
      projectsFilePath: projectsFile,
      offline: true
    });
    cleanups.push(() => mgr2.shutdownAll().finally(() => fs.rmSync(tmp, { recursive: true, force: true })));

    expect(mgr2.listSessionsForProject(proj1.projectId).map((s) => s.sessionId).sort()).toEqual(
      ["cli-external-1", clonedId].sort()
    );
    expect(mgr2.listSessionsForProject(proj2.projectId)).toEqual([]);
    expect(mgr2.listSessionsForProject(proj3.projectId)).toEqual([]);
  });

  it("persists sessionOwners for new Web chats, prevents untagged leaks on removeProject/updateProject, and passes project scope to Pi TUI", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-iso-edge-"));
    const dirShared = path.join(tmp, "shared");
    const dirOther = path.join(tmp, "other");
    const agentDir = path.join(tmp, "agent");
    const stateDir = path.join(tmp, "state");
    const projectsFile = path.join(stateDir, "projects.json");
    fs.mkdirSync(dirShared, { recursive: true });
    fs.mkdirSync(dirOther, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      stateDir,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const projA = server.runtimes.createProject({ name: "Proj A", folders: [dirShared] });
    const projB = server.runtimes.createProject({ name: "Proj B", folders: [dirOther, dirShared], defaultFolderPath: dirOther });
    const client = await authClient(server.url, server.auth.mintHandoff(projA.projectId).handoffCode);

    // 1. New Web session in Proj A is persisted into `projects.json` `sessionOwners`
    const openA = await fetch(`${server.url}/api/projects/${projA.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot: snapA } = (await openA.json()) as { snapshot: SessionSnapshot };
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapA.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Persisted Web chat in Proj A" })
    });
    await waitFor(() => {
      const rt = server.runtimes.getRuntime(snapA.sessionKey);
      return (
        Boolean(rt && !rt.isBusy && rt.currentSessionFile) &&
        server.runtimes.listSessionsForProject(projA.projectId).some((s) => s.sessionId === snapA.sessionId)
      );
    }, "Proj A session settled and persisted");
    const metaA = server.runtimes.listSessionsForProject(projA.projectId).find((s) => s.sessionId === snapA.sessionId)!;
    const persistedAfterPrompt = loadPersistedProjects(projectsFile);
    expect(persistedAfterPrompt.sessionOwners[`${metaA.sessionId}:${metaA.fileName}`]).toBe(projA.projectId);

    // 2. Untagged external CLI session created in dirShared belongs to Proj A (primary owner).
    //    Changing Proj B's default primary folder to dirShared MUST NOT steal it.
    writeLegacySessionFile({
      cwd: dirShared,
      agentDir,
      sessionId: "untagged-cli-1",
      userText: "CLI chat created under Proj A"
    });
    expect(server.runtimes.listSessionsForProject(projA.projectId).map((s) => s.sessionId)).toContain("untagged-cli-1");
    expect(server.runtimes.listSessionsForProject(projB.projectId)).toEqual([]);

    const sharedInB = projB.folders.find((f) => f.path === fs.realpathSync(dirShared))!;
    server.runtimes.updateProject(projB.projectId, { defaultFolderId: sharedInB.folderId });
    expect(server.runtimes.listSessionsForProject(projA.projectId).map((s) => s.sessionId)).toContain("untagged-cli-1");
    expect(server.runtimes.listSessionsForProject(projB.projectId)).toEqual([]);

    // 3. Removing Proj A MUST NOT leak Proj A's untagged legacy session into surviving Proj B.
    await server.runtimes.removeProject(projA.projectId);
    expect(server.runtimes.listSessionsForProject(projB.projectId)).toEqual([]);

    // 4. Pi TUI takeover command carries project-session-scope extension & PI_STUDIO_PROJECT_ID.
    const launch = buildPiTuiLaunchSpec({
      projectId: projB.projectId,
      sessionId: "draft-tui-1",
      agentDir,
      offline: true
    });
    expect(launch.extraEnv.PI_STUDIO_PROJECT_ID).toBe(projB.projectId);
    const extIdx = launch.args.indexOf("--extension");
    expect(extIdx).toBeGreaterThanOrEqual(0);
    expect(launch.args[extIdx + 1]).toContain("project-session-scope.mjs");
  });
});
