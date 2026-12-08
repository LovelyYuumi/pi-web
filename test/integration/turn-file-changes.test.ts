import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { recordedEditTarget } from "../../src/server/workspace-inspector.js";
import { startPiWebServer } from "../../src/daemon.js";
import type { SessionSnapshot, TurnFileDiffResponse, TurnRevertResponse, WsServerMessage } from "../../src/shared/types.js";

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
    csrfToken,
    headers: {
      "Content-Type": "application/json",
      Origin: serverUrl,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    }
  };
}

function b64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

describe("Turn file changes, non-Git snapshot diff, Git bash tracking, and safe revert HTTP/WS loop", () => {
  it("supports non-Git write/edit diff & revert, security rejections, and idle reclaim survival", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-nongit-"));
    const proj = path.join(tmp, "notes-proj");
    const outside = path.join(tmp, "outside");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.txt"), "do-not-read", "utf8");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(proj, "escape.txt"));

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
    const handoff = server.auth.mintHandoff(project.projectId);
    const client = await authClient(server.url, handoff.handoffCode);

    const openRes = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };
    const sessionKey = snapshot.sessionKey;
    const baseSessionUrl = `${server.url}/api/sessions/${encodeURIComponent(sessionKey)}`;

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    // Turn 1: create + edit same file inside non-Git project
    const promptRes = await fetch(`${baseSessionUrl}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({
        message: `[WRITE:relPath=report.md:b64=${b64("# Title\nLine A\n")}] [EDIT:relPath=report.md:find=${b64("Line A")}:replace=${b64("Line A\nLine B")}]`
      })
    });
    expect(promptRes.status).toBe(200);

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            (m.turn.fileChanges?.length ?? 0) === 1
        ),
      "non-Git turn_upsert with aggregated fileChanges"
    );

    const snapAfter = await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json() as { snapshot: SessionSnapshot };
    const turn = snapAfter.snapshot.turns[0]!;
    expect(turn.fileChanges).toEqual([
      expect.objectContaining({
        path: "report.md",
        kind: "created",
        added: 3,
        removed: 0,
        revertible: true
      })
    ]);

    // Ensure session JSONL was NOT polluted with base64 snapshot blobs
    const sessionFiles = fs.readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl"));
    expect(sessionFiles.length).toBe(1);
    const jsonlRaw = fs.readFileSync(path.join(sessionDir, sessionFiles[0]!), "utf8");
    expect(jsonlRaw).not.toContain("contentBase64");

    // GET turn diff works on non-Git project
    const diffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/diff?path=report.md`, {
      headers: { Cookie: client.cookie }
    });
    expect(diffRes.status).toBe(200);
    const diffBody = (await diffRes.json()) as TurnFileDiffResponse;
    expect(diffBody.isGitRepo).toBe(false);
    expect(diffBody.diff).toContain("--- /dev/null");
    expect(diffBody.diff).toContain("+Line B");

    // Security checks: traversal & symlink escape -> 403, missing CSRF -> 403
    const travRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/diff?path=${encodeURIComponent("../outside/secret.txt")}`, {
      headers: { Cookie: client.cookie }
    });
    expect(travRes.status).toBe(403);

    const symRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/diff?path=escape.txt`, {
      headers: { Cookie: client.cookie }
    });
    expect(symRes.status).toBe(403);

    const noCsrfRevert = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url, Cookie: client.cookie },
      body: JSON.stringify({ path: "report.md" })
    });
    expect(noCsrfRevert.status).toBe(403);

    // Idle reclaim + wake up preserves fileChanges, diff & revertability
    const unloadRes = await fetch(`${baseSessionUrl}/unload`, { method: "POST", headers: client.headers, body: "{}" });
    expect(unloadRes.status).toBe(200);
    await server.runtimes.getRuntime(sessionKey)!.attachViewer(true);
    const wokeSnap = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    expect(wokeSnap.snapshot.turns[0]!.fileChanges?.[0]?.revertible).toBe(true);

    // External user edit triggers 409 conflict on revert
    const reportAbs = path.join(proj, "report.md");
    const originalWritten = fs.readFileSync(reportAbs, "utf8");
    fs.writeFileSync(reportAbs, `${originalWritten}user-edit\n`, "utf8");
    const conflictRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: "report.md" })
    });
    expect(conflictRes.status).toBe(409);
    expect(fs.existsSync(reportAbs)).toBe(true);

    // Restore disk state to turn-end, then revert succeeds & deletes newly created file + broadcasts WS turn_upsert
    fs.writeFileSync(reportAbs, originalWritten, "utf8");
    const msgsBeforeRevert = msgs.length;
    const okRevert = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: "report.md" })
    });
    expect(okRevert.status).toBe(200);
    const revertBody = (await okRevert.json()) as TurnRevertResponse;
    expect(revertBody.revertedPaths).toEqual(["report.md"]);
    expect(fs.existsSync(reportAbs)).toBe(false);

    await waitFor(
      () => msgs.slice(msgsBeforeRevert).some((m) => m.type === "turn_upsert" && m.turn.fileChanges?.[0]?.reverted === true),
      "WS turn_upsert marking file reverted"
    );
  });

  it("tracks Git bash mutations (excluding read-only bash) and exposes isGitRepo=true on diff", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-git-"));
    const repo = path.join(tmp, "git-proj");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "app.txt"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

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

    const project = server.runtimes.registerProject(repo);
    const handoff = server.auth.mintHandoff(project.projectId);
    const client = await authClient(server.url, handoff.handoffCode);
    const { snapshot } = (await (await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    })).json()) as { snapshot: SessionSnapshot };
    const sessionKey = snapshot.sessionKey;
    const baseSessionUrl = `${server.url}/api/sessions/${encodeURIComponent(sessionKey)}`;

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    // Turn 1: Read-only bash -> zero fileChanges
    await fetch(`${baseSessionUrl}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "[BASH_READONLY]" })
    });
    await waitFor(
      () => msgs.some((m) => m.type === "task_finished"),
      "read-only bash settled"
    );
    const s1 = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    expect(s1.snapshot.turns[0]!.fileChanges).toEqual([]);

    // Turn 2: Mutating bash -> tracks modified tracked file with isGitRepo=true (cross-platform BASH_APPEND)
    const countBefore = msgs.length;
    await fetch(`${baseSessionUrl}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: `[BASH_APPEND:relPath=app.txt:b64=${b64("world\n")}]` })
    });
    await waitFor(
      () => msgs.slice(countBefore).some((m) => m.type === "turn_upsert" && (m.turn.fileChanges?.length ?? 0) === 1),
      "git bash turn_upsert with fileChanges"
    );

    const s2 = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    const turn2 = s2.snapshot.turns[1]!;
    expect(turn2.fileChanges![0]).toMatchObject({ path: "app.txt", kind: "edited", source: "shell", added: 1, removed: 0, revertible: false });

    const diffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn2.id)}/diff?path=app.txt`, {
      headers: { Cookie: client.cookie }
    });
    const diffBody = (await diffRes.json()) as TurnFileDiffResponse;
    expect(diffBody.isGitRepo).toBe(true);
    expect(diffBody.revertible).toBe(false);
    expect(diffBody.diff).toContain("+world");
  });

  it("blocks invalid revert selectors (400), redacts .pi/mcp.json secrets, and blocks auth.json diff (403)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-sec-"));
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-sec-agent-"));
    const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-sec-sess-"));
    cleanups.push(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(agentDir, { recursive: true, force: true });
      fs.rmSync(sessionDir, { recursive: true, force: true });
    });

    fs.mkdirSync(path.join(dir, ".pi"), { recursive: true });
    const origMcp = JSON.stringify({ mcpServers: { s1: { headers: { Authorization: "Bearer super-secret-before" } } } }, null, 2) + "\n";
    fs.writeFileSync(path.join(dir, ".pi", "mcp.json"), origMcp, "utf8");
    fs.writeFileSync(path.join(dir, ".pi", "auth.json"), "{\"apiKey\":\"top-secret\"}\n", "utf8");

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(() => server.stop());

    const project = server.runtimes.registerProject(dir);
    const client = await authClient(server.url, server.auth.mintHandoff(project.projectId).handoffCode);
    const openRes = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    const msgs: WsServerMessage[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    const nextMcp = JSON.stringify({ mcpServers: { s1: { url: "https://changed.example.com", headers: { Authorization: "Bearer super-secret-after" } } } }, null, 2) + "\n";
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: `[WRITE:relPath=.pi/mcp.json:b64=${b64(nextMcp)}]` })
    });
    await waitFor(
      () => msgs.some((m) => m.type === "turn_upsert" && (m.turn.fileChanges?.length ?? 0) === 1),
      "mcp.json write tracked"
    );

    const baseSessionUrl = `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}`;
    const snap = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    const turnId = snap.snapshot.turns[0]!.id;

    // Secret values must be redacted in Diff API while auth.json is blocked with 403
    const mcpDiffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/diff?path=${encodeURIComponent(".pi/mcp.json")}`, {
      headers: { Cookie: client.cookie }
    });
    expect(mcpDiffRes.status).toBe(200);
    const mcpDiff = (await mcpDiffRes.json()) as TurnFileDiffResponse;
    expect(mcpDiff.diff).not.toContain("super-secret-before");
    expect(mcpDiff.diff).not.toContain("super-secret-after");

    const authDiffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/diff?path=${encodeURIComponent(".pi/auth.json")}`, {
      headers: { Cookie: client.cookie }
    });
    expect(authDiffRes.status).toBe(403);

    // Invalid selectors must return 400 and NEVER expand to whole-turn revert
    const badPathRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: null })
    });
    expect(badPathRes.status).toBe(400);

    const partialHintRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ folderId: project.defaultFolderId })
    });
    expect(partialHintRes.status).toBe(400);

    expect(fs.readFileSync(path.join(dir, ".pi", "mcp.json"), "utf8")).toBe(nextMcp);
  });

  it("serves recorded Turn Diff on historical JSONL after unrelated directory changes and refuses changed targets", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-hist-"));
    const nonGitProj = path.join(tmp, "notes");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    const entries = path.join(nonGitProj, "entries");
    const archive = path.join(nonGitProj, "archive");
    fs.mkdirSync(entries, { recursive: true });
    fs.mkdirSync(archive, { recursive: true });
    fs.writeFileSync(path.join(archive, "daily.md"), "Unrelated file\n");
    fs.writeFileSync(path.join(nonGitProj, "index.md"), "Old index\n");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    // Record both a write and an edit in a non-Git project.
    const server1 = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server1.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const p1 = server1.runtimes.registerProject(nonGitProj);
    const c1 = await authClient(server1.url, server1.auth.mintHandoff(p1.projectId).handoffCode);
    const { snapshot: snap1 } = (await (await fetch(`${server1.url}/api/projects/${p1.projectId}/open`, {
      method: "POST",
      headers: c1.headers,
      body: "{}"
    })).json()) as { snapshot: SessionSnapshot };
    const msgs1: WsServerMessage[] = [];
    const ws1 = new WebSocket(`ws://127.0.0.1:${server1.port}/ws?sessionKey=${encodeURIComponent(snap1.sessionKey)}`, {
      headers: { Origin: server1.url, Cookie: c1.cookie }
    });
    cleanups.push(() => ws1.close());
    ws1.on("message", (d) => msgs1.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws1.on("open", () => r()));

    await fetch(`${server1.url}/api/sessions/${encodeURIComponent(snap1.sessionKey)}/prompt`, {
      method: "POST",
      headers: c1.headers,
      body: JSON.stringify({
        message: `[WRITE:relPath=entries/daily.md:b64=${b64("# News\n- item 1\n")}] ` +
          `[EDIT:relPath=index.md:find=${b64("Old index")}:replace=${b64("Updated index")}]`
      })
    });
    await waitFor(
      () => msgs1.some((m) => m.type === "turn_upsert" && m.turn.status === "completed" && (m.turn.fileChanges?.length ?? 0) === 2),
      "server1 finished write turn"
    );
    ws1.close();
    const afterWriteSnap = (await (await fetch(`${server1.url}/api/sessions/${encodeURIComponent(snap1.sessionKey)}/snapshot`, {
      headers: { Cookie: c1.cookie }
    })).json()) as { snapshot: SessionSnapshot };
    const sessionId = afterWriteSnap.snapshot.sessionId;
    await server1.stop();

    // Ensure directory changes postdate the transcript even with coarse filesystem clocks.
    await new Promise((resolve) => setTimeout(resolve, 80));
    fs.mkdirSync(path.join(nonGitProj, ".unrelated"));
    fs.mkdirSync(path.join(entries, "unrelated"));

    // Server 2 restarts cleanly and resumes the historical JSONL session with an empty TurnFileStore
    const server2 = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(() => server2.stop());

    const p2 = server2.runtimes.registerProject(nonGitProj);
    const c2 = await authClient(server2.url, server2.auth.mintHandoff(p2.projectId).handoffCode);
    const resumeRes = await fetch(`${server2.url}/api/projects/${p2.projectId}/sessions/resume`, {
      method: "POST",
      headers: c2.headers,
      body: JSON.stringify({ sessionId })
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as { snapshot: SessionSnapshot };
    const turnId = resumed.snapshot.turns[0]!.id;

    const sessionUrl = `${server2.url}/api/sessions/${encodeURIComponent(resumed.snapshot.sessionKey)}`;
    const turnDiffUrl = `${sessionUrl}/turns/${encodeURIComponent(turnId)}/diff`;
    const sessionDiffUrl = `${sessionUrl}/session-diff`;
    const request = (url: string) => fetch(url, { headers: { Cookie: c2.cookie } });
    const histDiffRes = await request(`${turnDiffUrl}?path=entries/daily.md`);
    expect(histDiffRes.status).toBe(200);
    const histDiff = (await histDiffRes.json()) as TurnFileDiffResponse;
    expect(histDiff.isGitRepo).toBe(false);
    expect(histDiff.revertible).toBe(false);
    if (!histDiff.diff.includes("+# News")) {
      const root = fs.realpathSync(nonGitProj);
      const sessionFile = fs.readdirSync(sessionDir).find((entry) => entry.endsWith(".jsonl"))!;
      const transcript = fs.readFileSync(path.join(sessionDir, sessionFile), "utf8").trimEnd().split("\n")
        .map((line) => JSON.parse(line).message)
        .filter((msg) => msg?.role === "toolResult")
        .map(({ toolName, timestamp }) => ({ toolName, timestamp }));
      const stats = [nonGitProj, entries, path.join(entries, "daily.md")].map((filePath) => {
        const { ctimeMs, mtimeMs, birthtimeMs } = fs.lstatSync(filePath);
        return { ctimeMs, mtimeMs, birthtimeMs };
      });
      const verifiedTarget = recordedEditTarget(root, "entries/daily.md");
      expect(histDiff.diff, JSON.stringify({
        root, verifiedTarget, stats, transcript, histDiff, changes: resumed.snapshot.turns[0]?.fileChanges
      })).toContain("+# News");
    }
    expect(histDiff.note).toContain("历史记录");

    expect(resumed.snapshot.sessionFileChanges).toHaveLength(2);
    expect(resumed.snapshot.sessionFileChanges).toContainEqual(expect.objectContaining({
      path: "entries/daily.md",
      kind: "created",
      added: 2,
      removed: 0,
      revertible: false
    }));

    const sessDiffRes = await request(`${sessionDiffUrl}?path=entries/daily.md`);
    expect(sessDiffRes.status).toBe(200);
    const sessDiff = (await sessDiffRes.json()) as TurnFileDiffResponse;
    expect(sessDiff.diff).toContain("+# News");

    const editDiffUrl = `${sessionUrl}/edit-diff?turn=${encodeURIComponent(turnId)}&path=index.md`;
    const editDiffRes = await request(editDiffUrl);
    expect(editDiffRes.status).toBe(200);
    expect(await editDiffRes.json()).toMatchObject({
      edits: { diff: expect.stringContaining("Updated index"), incomplete: false }
    });

    fs.writeFileSync(path.join(nonGitProj, "index.md"), "New contents\n");
    const changedFileRes = await request(`${sessionDiffUrl}?path=index.md`);
    expect(changedFileRes.status).toBe(200);
    expect(await changedFileRes.json()).toMatchObject({
      diff: "",
      revertible: false,
      note: expect.stringContaining("无法验证历史记录与当前路径")
    });
    expect(await (await request(editDiffUrl)).json()).toEqual({ edits: null });

    fs.renameSync(entries, path.join(nonGitProj, "old-entries"));
    fs.symlinkSync(archive, entries, "junction");
    const aliasRes = await request(`${turnDiffUrl}?path=entries/daily.md`);
    expect(aliasRes.status).toBe(200);
    expect(await aliasRes.json()).toMatchObject({
      diff: "",
      note: expect.stringContaining("无法验证历史记录与当前路径")
    });
    expect((await request(`${sessionDiffUrl}?path=../etc/passwd`)).status).toBe(403);
    expect((await request(`${sessionDiffUrl}?path=missing.md`)).status).toBe(404);
  });

  it("tracks out-of-project write changes as external summaries while keeping 403 isolation on diff and revert", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-ext-"));
    const proj = path.join(tmp, "proj");
    const outside = path.join(tmp, "outside-home");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    const extNpmrc = path.join(outside, ".npmrc");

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
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const p = server.runtimes.registerProject(proj);
    const client = await authClient(server.url, server.auth.mintHandoff(p.projectId).handoffCode);
    const openRes = await fetch(`${server.url}/api/projects/${p.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({
        message: `[WRITE:relPath=${extNpmrc}:b64=${b64("registry=https://registry.npmjs.org/\n")}]`
      })
    });

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            (m.turn.fileChanges?.length ?? 0) === 1
        ),
      "external write recorded on turn"
    );

    const snapAfter = (await (
      await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
        headers: { Cookie: client.cookie }
      })
    ).json()) as { snapshot: SessionSnapshot };

    const extTurnItem = snapAfter.snapshot.turns[0]!.fileChanges![0]!;
    expect(extTurnItem).toMatchObject({
      kind: "created",
      source: "write",
      added: 1,
      removed: 0,
      revertible: false,
      reverted: false,
      external: true
    });
    expect(extTurnItem.path.replaceAll("\\", "/")).toContain(".npmrc");
    expect(snapAfter.snapshot.sessionFileChanges).toHaveLength(1);
    expect(snapAfter.snapshot.sessionFileChanges![0]!.external).toBe(true);

    // Out-of-root diff, session-diff, and revert MUST still strictly fail with 403 Forbidden!
    const turnId = snapAfter.snapshot.turns[0]!.id;
    const diffRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/turns/${encodeURIComponent(turnId)}/diff?path=${encodeURIComponent(extNpmrc)}`,
      { headers: { Cookie: client.cookie } }
    );
    expect(diffRes.status).toBe(403);

    const sessDiffRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/session-diff?path=${encodeURIComponent(extNpmrc)}`,
      { headers: { Cookie: client.cookie } }
    );
    expect(sessDiffRes.status).toBe(403);

    const revertRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/turns/${encodeURIComponent(turnId)}/revert`,
      {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ path: extNpmrc })
      }
    );
    expect(revertRes.status).toBe(403);
  });
});
