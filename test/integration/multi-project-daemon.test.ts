import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import { readControlToken, readDaemonInfo, writeDaemonInfo } from "../../src/server/state-files.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");
const DIST_CLI = path.resolve(__dirname, "../../dist/cli.js");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("Multi-project daemon lifecycle, locking, and idle reclamation", () => {
  it("reuses one daemon across project A & B, handles concurrent launch & stale daemon.json without killing PIDs", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-daemon-"));
    const stateDir = path.join(tmp, "state");
    const agentDir = path.join(tmp, "agent");
    const projA = path.join(tmp, "project-alpha");
    const projB = path.join(tmp, "project-beta");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    // Seed stale daemon.json pointing to current test process PID on an unreachable port;
    // daemon startup MUST verify via /internal/health and NEVER kill that PID.
    writeDaemonInfo(
      {
        pid: process.pid,
        port: 65432,
        host: "127.0.0.1",
        instanceId: "stale-instance",
        startedAt: new Date(0).toISOString(),
        piBin: FAKE_PI,
        piVersion: "1.8.0",
        idleTimeoutMs: 60000
      },
      stateDir
    );

    const env = {
      ...process.env,
      PI_WEB_STATE_DIR: stateDir,
      PI_CODING_AGENT_DIR: agentDir,
      PI_WEB_PI_BIN: FAKE_PI
    };

    cleanups.push(async () => {
      await execFileAsync(process.execPath, [DIST_CLI, "stop", "--force"], { env }).catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    // Launch two terminals concurrently in project A & B
    const [resA, resB] = await Promise.all([
      execFileAsync(process.execPath, [DIST_CLI, projA, "--no-open", "--port", "0"], { env }),
      execFileAsync(process.execPath, [DIST_CLI, projB, "--no-open", "--port", "0"], { env })
    ]);

    expect(resA.stdout).toContain("project-alpha");
    expect(resB.stdout).toContain("project-beta");

    const info = readDaemonInfo(stateDir);
    const token = readControlToken(stateDir);
    expect(info).not.toBeNull();
    expect(token).not.toBeNull();
    expect(info!.instanceId).not.toBe("stale-instance");

    const statusOut = await execFileAsync(process.execPath, [DIST_CLI, "status"], { env });
    expect(statusOut.stdout).toContain("project-alpha");
    expect(statusOut.stdout).toContain("project-beta");

    // Open project-alpha via browser API and hold it in waiting_input state to verify `piw stop` guard
    const handoffRes = await fetch(`http://127.0.0.1:${info!.port}/internal/open-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-pi-web-control": token! },
      body: JSON.stringify({ cwd: projA })
    });
    const { project: regA, handoffCode } = (await handoffRes.json()) as { project: { projectId: string }; handoffCode: string };
    const ex = await fetch(`http://127.0.0.1:${info!.port}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${info!.port}` },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
    const { csrfToken } = (await ex.json()) as { csrfToken: string };
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: `http://127.0.0.1:${info!.port}`,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    };
    const opened = await fetch(`http://127.0.0.1:${info!.port}/api/projects/${regA.projectId}/open`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    });
    const { snapshot } = (await opened.json()) as { snapshot: { sessionKey: string } };
    await fetch(`http://127.0.0.1:${info!.port}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "hold [CONFIRM]", clientRequestId: "hold-1" })
    });
    await new Promise((r) => setTimeout(r, 150));

    // Non-TTY `piw stop` without --force must refuse to stop busy tasks
    await expect(execFileAsync(process.execPath, [DIST_CLI, "stop"], { env })).rejects.toThrow();
    expect(readDaemonInfo(stateDir)).not.toBeNull();

    // With --force it stops cleanly
    const stopOut = await execFileAsync(process.execPath, [DIST_CLI, "stop", "--force"], { env });
    expect(stopOut.stdout).toContain("已停止");
    expect(readDaemonInfo(stateDir)).toBeNull();
  });

  it("reclaims idle Pi processes while preserving busy or dialog-waiting sessions", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-idle-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      writeStateFiles: false,
      idleTimeoutMs: 60_000
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const project = server.runtimes.registerProject(proj);
    const idleRt = await server.runtimes.createDraftSession(project.projectId);
    const busyRt = await server.runtimes.createDraftSession(project.projectId);

    // Put busyRt into waiting_input state via [CONFIRM]
    await busyRt.sendPrompt({ message: "test [CONFIRM]" });
    await new Promise<void>((resolve) => {
      const check = () => {
        if (busyRt.waitingInput) return resolve();
        setTimeout(check, 20);
      };
      check();
    });

    // Simulate 20 minutes elapsed
    const futureNow = Date.now() + 20 * 60_000;
    const reclaimed = await server.runtimes.reclaimIdleRuntimes(futureNow);

    expect(reclaimed).toContain(idleRt.sessionKey);
    expect(reclaimed).not.toContain(busyRt.sessionKey);
    expect(idleRt.currentProcessState).toBe("reclaimed");
    expect(busyRt.currentProcessState).toBe("ready");

    // Cleanly resolve dialog so shutdown is fast
    const dialogId = busyRt.getSnapshot().pendingDialogs[0]!.id;
    busyRt.respondExtensionDialog(dialogId, { confirmed: true });
  });

  it("keeps removed project folders out of implicit CLI launches across daemon restarts", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-removed-project-"));
    const cwd = path.join(tmp, "removed");
    const sibling = path.join(tmp, "linked");
    const stateDir = path.join(tmp, "state");
    const agentDir = path.join(tmp, "agent");
    for (const dir of [cwd, sibling, agentDir]) fs.mkdirSync(dir);
    const original = path.join(cwd, "keep.txt");
    fs.writeFileSync(original, "project file");
    const env = { ...process.env, PI_WEB_STATE_DIR: stateDir, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PI_BIN: FAKE_PI };
    const cli = (args: string[], dir = cwd) => execFileAsync(process.execPath, [DIST_CLI, ...args], { cwd: dir, env });
    cleanups.push(async () => {
      await cli(["stop"]).catch(() => {});
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    expect(JSON.parse((await cli(["status", "--json"])).stdout)).toMatchObject({ running: false });
    const help = (await cli(["help", "doctor"])).stdout;
    expect(help).toContain("--network");
    expect(help).not.toContain("--foreground");
    await expect(cli(["status", "--network"])).rejects.toThrow();
    await expect(cli(["--session-dir"])).rejects.toThrow();
    const opened = await cli(["--no-open", "--port", "0"]);
    const origin = `http://127.0.0.1:${readDaemonInfo(stateDir)!.port}`;
    const connection = new URL(opened.stdout.match(/http:\/\/[^\s]+#code=[^\s]+/)![0]);
    expect(connection.origin).toBe(origin);
    expect(connection.search).toBe("");
    const handoff = new URLSearchParams(connection.hash.slice(1)).get("code");
    expect(handoff).toBeTruthy();
    expect(JSON.parse((await cli(["status", "--json"])).stdout)).toMatchObject({ running: true, busySessions: 0 });
    const first = await fetch(`${origin}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ code: handoff })
    });
    expect(first.status).toBe(200);
    const replay = await fetch(`${origin}/api/auth/exchange`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ code: handoff })
    });
    expect(replay.status).toBe(401);
    const { projectId, csrfToken } = await first.json() as { projectId: string; csrfToken: string };
    const headers = {
      "Content-Type": "application/json", Origin: origin,
      Cookie: first.headers.get("set-cookie")!.split(";")[0]!, "x-pi-web-csrf": csrfToken
    };
    const linked = await fetch(`${origin}/api/projects/${projectId}/folders`, {
      method: "POST", headers, body: JSON.stringify({ path: sibling })
    });
    expect(linked.status).toBe(200);
    const removed = await fetch(`${origin}/api/projects/${projectId}`, { method: "DELETE", headers });
    expect(removed.status).toBe(200);
    await cli(["stop"]);

    const reopened = await cli(["--no-open", "--port", "0"]);
    expect(reopened.stdout).not.toContain("#project=");
    const nextOrigin = `http://127.0.0.1:${readDaemonInfo(stateDir)!.port}`;
    const paired = await fetch(`${nextOrigin}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: nextOrigin },
      body: JSON.stringify({ code: reopened.stdout.match(/60 秒内有效）：(\S+)/)?.[1] })
    });
    expect(paired.status).toBe(200);
    const browserHeaders = { Cookie: paired.headers.get("set-cookie")!.split(";")[0]! };
    const projects = async () => (await (await fetch(`${nextOrigin}/api/projects`, { headers: browserHeaders })).json()).projects;
    expect(await projects()).toEqual([]);
    await cli(["--no-open"], sibling);
    expect(await projects()).toEqual([]);
    expect(fs.readFileSync(original, "utf8")).toBe("project file");

    await cli([".", "--no-open"]);
    expect(await projects()).toMatchObject([{ projectId, name: "removed" }]);
  }, 60_000);

  it("caps unwatched idle runtimes via LRU, prunes abandoned empty drafts early, and protects viewed sessions", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-lru-"));
    const proj = path.join(tmp, "proj");
    const sessionsDir = path.join(tmp, "sessions");
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const makeSessionFile = (id: string, text: string) => {
      const ts = new Date().toISOString();
      const lines = [
        JSON.stringify({ type: "session", version: 3, id, cwd: proj, timestamp: ts }),
        JSON.stringify({ type: "message", id: `${id}-u`, timestamp: ts, message: { role: "user", content: [{ type: "text", text }] } })
      ];
      fs.writeFileSync(path.join(sessionsDir, `${id}.jsonl`), `${lines.join("\n")}\n`);
    };
    makeSessionFile("hist-1", "First session");
    makeSessionFile("hist-2", "Second session");
    makeSessionFile("hist-3", "Third session");
    makeSessionFile("hist-4", "Fourth session");

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      sessionDirOverride: sessionsDir,
      agentDirOverride: agentDir,
      writeStateFiles: false,
      idleTimeoutMs: 15 * 60_000,
      maxIdleRuntimes: 2,
      unusedDraftIdleTimeoutMs: 60_000
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const project = server.runtimes.registerProject(proj);

    // 1. Open 4 historical sessions; mark hist-1 as actively viewed in a tab so LRU protects it.
    const r1 = await server.runtimes.resumeSession(project.projectId, "hist-1");
    server.runtimes.registerViewer(r1.sessionKey);
    const r2 = await server.runtimes.resumeSession(project.projectId, "hist-2");
    r2.lastActivityAt = Date.now() - 40_000;
    const r3 = await server.runtimes.resumeSession(project.projectId, "hist-3");
    r3.lastActivityAt = Date.now() - 20_000;
    const r4 = await server.runtimes.resumeSession(project.projectId, "hist-4");
    r4.lastActivityAt = Date.now() - 10_000;

    const evicted = await server.runtimes.enforceIdleRuntimeLimit();
    expect(evicted).toEqual([r2.sessionKey]);
    expect(r1.currentProcessState).toBe("ready"); // protected by active viewer
    expect(r2.currentProcessState).toBe("reclaimed"); // oldest unwatched evicted
    expect(r3.currentProcessState).toBe("ready");
    expect(r4.currentProcessState).toBe("ready");

    // Re-opening a reclaimed historical session restarts cleanly from its native JSONL.
    const reopened = await server.runtimes.resumeSession(project.projectId, "hist-2");
    expect(reopened.sessionKey).toBe(r2.sessionKey);
    expect(reopened.currentProcessState).toBe("ready");

    // 2. Unwatched abandoned empty drafts are evicted down to at most 1 and expire after unusedDraftIdleTimeoutMs (60s).
    const d1 = await server.runtimes.createDraftSession(project.projectId);
    d1.lastActivityAt = Date.now() - 5_000;
    const d2 = await server.runtimes.createDraftSession(project.projectId);
    d2.lastActivityAt = Date.now() - 2_000;
    await server.runtimes.enforceIdleRuntimeLimit();
    expect(d1.currentProcessState).toBe("reclaimed");
    expect(server.runtimes.getRuntime(d1.sessionKey)).toBeUndefined(); // pruned ghost empty draft

    // After 65s (< 15m main idle timeout), remaining unwatched empty draft d2 expires while hist-1/hist-2 stay ready.
    const agedReclaimed = await server.runtimes.reclaimIdleRuntimes(Date.now() + 65_000);
    expect(agedReclaimed).toContain(d2.sessionKey);
    expect(d2.currentProcessState).toBe("reclaimed");
    expect(server.runtimes.getRuntime(d2.sessionKey)).toBeUndefined();
    expect(r1.currentProcessState).toBe("ready");

    server.runtimes.unregisterViewer(r1.sessionKey);
  }, 60_000);
});
