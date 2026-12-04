import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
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

describe("Multi-folder projects, persistence, FS browser & read-only workbench APIs", () => {
  it("reopens the tab's unused draft only within its project and working folder", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-drafts-"));
    const folders = ["web", "cli", "other", "agent"].map((name) => path.join(tmp, name));
    for (const dir of folders) fs.mkdirSync(dir);
    const server = await startPiWebServer({
      piBin: FAKE_PI, agentDirOverride: folders[3], preferredPort: 0, strictPort: true,
      offline: true, writeStateFiles: false, idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const project = server.runtimes.createProject({ folders: folders.slice(0, 2) });
    const other = server.runtimes.registerProject(folders[2]!);
    const headers = await authenticate(server, project.projectId);
    const create = async (projectId: string, previousDraftKey?: string, folderId?: string) => {
      const res = await fetch(`${server.url}/api/projects/${projectId}/sessions/new`, {
        method: "POST", headers, body: JSON.stringify({ folderId, previousDraftKey })
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { snapshot: { sessionKey: string } }).snapshot.sessionKey;
    };
    const first = await create(project.projectId);
    expect(await create(project.projectId, first)).toBe(first);
    expect(await create(project.projectId)).not.toBe(first);
    await server.runtimes.getRuntime(first)!.shutdown("reclaimed");
    const reopened = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST", headers, body: JSON.stringify({ draftKeysByFolder: { [project.defaultFolderId]: first } })
    });
    expect(reopened.status).toBe(200);
    expect((await reopened.json()).snapshot.sessionKey).toBe(first);
    expect(await create(project.projectId, first, project.folders[1]!.folderId)).not.toBe(first);
    expect(await create(other.projectId, first)).not.toBe(first);
    await server.runtimes.getRuntime(first)!.sendPrompt({ message: "first message", clientRequestId: "first" });
    expect(await create(project.projectId, first)).not.toBe(first);
  });

  it("creates/persists/reloads multi-folder projects, aggregates sessions, inspects files/git diffs, and enforces path confinement", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-wb-"));
    const stateDir = path.join(tmp, "state");
    const agentDir = path.join(tmp, "agent");
    const dirA = path.join(tmp, "frontend-app");
    const dirB = path.join(tmp, "backend-api");
    const outsideDir = path.join(tmp, "secret-outside");

    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(path.join(dirA, "src"), { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.writeFileSync(path.join(dirA, "README.md"), "# Frontend App\n\nHello workspace.\n", "utf8");
    fs.writeFileSync(path.join(dirA, "src", "index.ts"), "export const answer = 42;\n", "utf8");
    fs.writeFileSync(path.join(dirB, "server.ts"), "export const port = 8080;\n", "utf8");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "TOP_SECRET_OUTSIDE", "utf8");

    // Symlink inside dirA pointing outside dirA (must be blocked with 403!).
    // Creating symlinks needs elevated rights on Windows, so that one assertion is conditional.
    let hasSymlink = true;
    try {
      fs.symlinkSync(path.join(outsideDir, "secret.txt"), path.join(dirA, "leak.txt"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      hasSymlink = false;
    }
    // NTFS cannot store names that end with a space, so those fixtures are POSIX-only.
    const spacedNames = process.platform !== "win32";

    // Initialize git repo in dirA with one committed file and one modified/untracked file
    execFileSync("git", ["init"], { cwd: dirA });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dirA });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: dirA });
    fs.writeFileSync(path.join(dirA, ".gitignore"), "ignored.txt\n");
    fs.writeFileSync(path.join(dirA, "ignored.txt"), "ignored by Git\n");
    if (spacedNames) {
      fs.writeFileSync(path.join(dirA, " "), "space only\n");
      fs.writeFileSync(path.join(dirA, "notes.txt "), "trailing space\n");
    }
    fs.writeFileSync(path.join(dirA, "notes.txt"), "no space\n");
    execFileSync("git", ["add", "README.md", ".gitignore"], { cwd: dirA });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dirA });
    fs.writeFileSync(path.join(dirA, "README.md"), "# Frontend App\n\nUpdated line.\n", "utf8");

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      stateDir,
      writeStateFiles: true,
      idleTimeoutMs: 0
    });

    const stopCurrent = { fn: () => server.stop() };
    cleanups.push(async () => {
      await stopCurrent.fn();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    // Seed initial auth with fake projectId then test /api/projects POST
    const seed = server.runtimes.registerProject(dirA);
    const headers = await authenticate(server, seed.projectId);
    await fetch(`${server.url}/api/projects/${seed.projectId}`, { method: "DELETE", headers });

    // 1. Auth & CSRF boundary checks on new FS/project endpoints
    const unauthBrowse = await fetch(`${server.url}/api/fs/browse?path=${encodeURIComponent(tmp)}`);
    expect(unauthBrowse.status).toBe(401);

    const noCsrfCreate = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: server.url,
        Cookie: headers.Cookie
      },
      body: JSON.stringify({ folders: [dirA] })
    });
    expect(noCsrfCreate.status).toBe(403);

    // 1b. Authenticated directory browse (must succeed & list dirs only, no files)
    const browseRes = await fetch(
      `${server.url}/api/fs/browse?path=${encodeURIComponent(tmp)}`,
      { headers }
    );
    expect(browseRes.status).toBe(200);
    const browseJson = (await browseRes.json()) as {
      directories: Array<{ name: string; path: string; isGitRepo: boolean }>;
    };
    expect(browseJson.directories.some((d) => d.name === "frontend-app" && d.isGitRepo)).toBe(true);
    expect(browseJson.directories.some((d) => d.name === "backend-api" && !d.isGitRepo)).toBe(true);

    // 2. Create multi-folder project with dirB as default primary folder
    const createRes = await fetch(`${server.url}/api/projects`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Fullstack Workspace",
        folders: [dirA, dirB],
        defaultFolderPath: dirB
      })
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: any }).project;
    expect(created.name).toBe("Fullstack Workspace");
    expect(created.folders).toHaveLength(2);
    expect(created.cwd).toBe(fs.realpathSync(dirB));
    expect(created.folders[0]?.path).toBe(fs.realpathSync(dirB));

    const folderA = created.folders.find((f: any) => f.path === fs.realpathSync(dirA));
    const folderB = created.folders.find((f: any) => f.path === fs.realpathSync(dirB));
    expect(folderA).toBeTruthy();
    expect(folderB).toBeTruthy();

    // Registering secondary folder A via CLI path helper reuses the existing project instead of duplicating
    const reused = server.runtimes.registerProject(dirA);
    expect(reused.projectId).toBe(created.projectId);

    // 3. Switch primary default folder to dirA via PATCH
    const patchRes = await fetch(`${server.url}/api/projects/${created.projectId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ defaultFolderId: folderA.folderId })
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { project: any }).project;
    expect(patched.cwd).toBe(fs.realpathSync(dirA));
    expect(patched.folders[0]?.path).toBe(fs.realpathSync(dirA));

    // 4. Restart server from persisted stateDir -> project & folders must reload cleanly
    await server.stop();
    const server2 = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      stateDir,
      writeStateFiles: true,
      idleTimeoutMs: 0
    });
    stopCurrent.fn = () => server2.stop();

    const reloadedProjects = server2.runtimes.getProjects();
    const reloaded = reloadedProjects.find((p) => p.projectId === created.projectId);
    expect(reloaded?.folders).toHaveLength(2);
    expect(reloaded?.folders[0]?.path).toBe(fs.realpathSync(dirA));

    const headers2 = await authenticate(server2, created.projectId);

    // 5. File tree & preview inside authorized folders
    const generatedDir = ".pi-studio-images";
    const generatedName = "84ba8b6a-9b48-4926-8196-8f3a94100700.png";
    const generatedPath = `${generatedDir}/${generatedName}`;
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmKkAAAAASUVORK5CYII=";
    fs.mkdirSync(path.join(dirA, generatedDir));
    fs.writeFileSync(path.join(dirA, generatedPath), Buffer.from(png, "base64"));
    fs.writeFileSync(path.join(dirA, ".fixture-hidden"), "private fixture");
    const treeRes = await fetch(
      `${server2.url}/api/projects/${created.projectId}/tree?folderId=${folderA.folderId}`,
      { headers: headers2 }
    );
    expect(treeRes.status).toBe(200);
    const treeData = (await treeRes.json()) as { entries: Array<{ name: string; relPath: string }> };
    expect(treeData.entries.some((e) => e.name === "README.md")).toBe(true);
    expect(treeData.entries).toContainEqual(expect.objectContaining({ name: generatedDir, kind: "dir" }));
    expect(treeData.entries).not.toContainEqual(expect.objectContaining({ name: ".fixture-hidden" }));

    const imageRes = await fetch(
      `${server2.url}/api/projects/${created.projectId}/file?folderId=${folderA.folderId}&relPath=${encodeURIComponent(generatedPath)}`,
      { headers: headers2 }
    );
    expect(imageRes.status).toBe(200);
    expect(await imageRes.json()).toMatchObject({ kind: "image", relPath: generatedPath, dataUrl: `data:image/png;base64,${png}` });

    const fileRes = await fetch(
      `${server2.url}/api/projects/${created.projectId}/file?folderId=${folderA.folderId}&relPath=${encodeURIComponent("src/index.ts")}`,
      { headers: headers2 }
    );
    expect(fileRes.status).toBe(200);
    const fileData = (await fileRes.json()) as { kind: string; content: string };
    expect(fileData.kind).toBe("text");
    expect(fileData.content).toContain("answer = 42");

    // 6. Traversal & symlink escape blocked with 403
    const traversalRes = await fetch(
      `${server2.url}/api/projects/${created.projectId}/file?folderId=${folderA.folderId}&relPath=${encodeURIComponent("../secret-outside/secret.txt")}`,
      { headers: headers2 }
    );
    expect(traversalRes.status).toBe(403);

    if (hasSymlink) {
      const symlinkRes = await fetch(
        `${server2.url}/api/projects/${created.projectId}/file?folderId=${folderA.folderId}&relPath=${encodeURIComponent("leak.txt")}`,
        { headers: headers2 }
      );
      expect(symlinkRes.status).toBe(403);
    }

    const reveal = (relPath: string, headers: HeadersInit = headers2) => fetch(`${server2.url}/api/projects/${created.projectId}/reveal`, {
      method: "POST", headers, body: JSON.stringify({ folderId: folderA.folderId, relPath })
    });
    for (const target of ["../secret-outside/secret.txt", ...(hasSymlink ? ["leak.txt"] : []), path.join(outsideDir, "secret.txt")]) {
      expect((await reveal(target)).status).toBe(403);
    }
    expect((await reveal("missing.txt")).status).toBe(404);
    const noCsrf = new Headers(headers2);
    noCsrf.delete("x-pi-web-csrf");
    expect((await reveal("README.md", noCsrf)).status).toBe(403);

    // 7. Git status & diff inspection
    const gitRes = await fetch(`${server2.url}/api/projects/${created.projectId}/git`, { headers: headers2 });
    expect(gitRes.status).toBe(200);
    const gitData = (await gitRes.json()) as {
      folders: Array<{ folderId: string; isGitRepo: boolean; changes: Array<{ path: string }> }>;
    };
    const gitA = gitData.folders.find((g) => g.folderId === folderA.folderId)!;
    expect(gitA.isGitRepo).toBe(true);
    expect(gitA.changes.some((c) => c.path === "README.md")).toBe(true);

    const diffRes = await fetch(
      `${server2.url}/api/projects/${created.projectId}/git/diff?folderId=${folderA.folderId}&relPath=README.md`,
      { headers: headers2 }
    );
    expect(diffRes.status).toBe(200);
    const diffData = (await diffRes.json()) as { diff: string };
    expect(diffData.diff).toContain("+Updated line.");

    const getDiff = (file: string, folderId = folderA.folderId) =>
      fetch(`${server2.url}/api/projects/${created.projectId}/git/diff?` + new URLSearchParams({ folderId, relPath: file }), { headers: headers2 });
    for (const file of [".gitignore", "ignored.txt"]) {
      expect(await (await getDiff(file)).json()).toMatchObject({ isUntracked: false, diff: "" });
    }
    if (spacedNames) {
      expect(await (await getDiff("notes.txt ")).json()).toMatchObject({ isUntracked: true, diff: expect.stringContaining("+trailing space") });
    }
    expect((await getDiff("server.ts", folderB.folderId)).status).toBe(400);
    for (const [relPath, content] of spacedNames ? [["notes.txt ", "trailing space\n"], [" ", "space only\n"]] : []) {
      const spacedFile = await fetch(`${server2.url}/api/projects/${created.projectId}/file?` +
        new URLSearchParams({ folderId: folderA.folderId, relPath }), { headers: headers2 });
      expect(await spacedFile.json()).toMatchObject({ content });
    }

    // 8. Cannot remove last folder from project
    const delB = await fetch(
      `${server2.url}/api/projects/${created.projectId}/folders/${folderB.folderId}`,
      { method: "DELETE", headers: headers2 }
    );
    expect(delB.status).toBe(200);

    const delLast = await fetch(
      `${server2.url}/api/projects/${created.projectId}/folders/${folderA.folderId}`,
      { method: "DELETE", headers: headers2 }
    );
    expect(delLast.status).toBe(400);

    // 9. Deleting a project refuses with 409 while a session is busy, then succeeds without touching disk files
    const openProjRes = await fetch(`${server2.url}/api/projects/${created.projectId}/open`, {
      method: "POST",
      headers: headers2,
      body: "{}"
    });
    expect(openProjRes.status).toBe(200);
    const { snapshot: activeSnap } = (await openProjRes.json()) as { snapshot: { sessionKey: string } };
    const rt = server2.runtimes.getRuntime(activeSnap.sessionKey)!;
    await rt.sendPrompt({ message: "hold before delete [CONFIRM]" });
    await new Promise<void>((resolveWait) => {
      const check = () => {
        if (rt.waitingInput) return resolveWait();
        setTimeout(check, 20);
      };
      check();
    });

    const busyDelete = await fetch(`${server2.url}/api/projects/${created.projectId}`, {
      method: "DELETE",
      headers: headers2
    });
    expect(busyDelete.status).toBe(409);

    const dialogId = rt.getSnapshot().pendingDialogs[0]!.id;
    rt.respondExtensionDialog(dialogId, { confirmed: true });
    await new Promise<void>((resolveIdle) => {
      const check = () => {
        if (!rt.isBusy) return resolveIdle();
        setTimeout(check, 20);
      };
      check();
    });

    const cleanDelete = await fetch(`${server2.url}/api/projects/${created.projectId}`, {
      method: "DELETE",
      headers: headers2
    });
    expect(cleanDelete.status).toBe(200);
    expect(fs.existsSync(path.join(dirA, "README.md"))).toBe(true);
  });
});
