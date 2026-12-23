import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { DEFAULT_RELEASE_API, STUDIO_RELEASES_URL, type UpdateCheckResult } from "../../src/cli/update.js";
import { startPiWebServer } from "../../src/daemon.js";
import { readControlToken, readDaemonInfo } from "../../src/server/state-files.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");
const DIST_CLI = path.resolve(__dirname, "../../dist/cli.js");
const DIST_DAEMON = path.resolve(__dirname, "../../dist/daemon.js");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("Stale build detection, service restart lifecycle, image dedup, and live TPS", () => {
  it("checks official releases once for multiple tabs and protects the browser installer", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-release-"));
    const version = "99.1.0";
    const asset = `${STUDIO_RELEASES_URL}/download/v${version}/pi-web-${version}.tgz`;
    const check = vi.fn(async (currentVersion: string): Promise<UpdateCheckResult> => ({
      status: "update_available", currentVersion, latestVersion: version,
      release: { tagName: `v${version}`, version, htmlUrl: `${STUDIO_RELEASES_URL}/tag/v${version}`, tarballAssetUrl: asset }
    }));
    let finishInstall: (installed: boolean) => void = () => {};
    const install = vi.fn((_url: string) => new Promise<boolean>((resolve) => { finishInstall = resolve; }));
    let finishRestart = () => {};
    const restart = vi.fn((_options: { handoffCode: string; projectId?: string }) =>
      new Promise<void>((resolve) => { finishRestart = resolve; }));
    const server = await startPiWebServer({
      preferredPort: 0, strictPort: true, piBin: FAKE_PI, writeStateFiles: false,
      agentDirOverride: path.join(tmp, "agent"), sessionDirOverride: path.join(tmp, "sessions"),
      updateOverrides: { check, install }, onRequestRestart: restart
    });
    cleanups.push(async () => {
      finishInstall(false);
      finishRestart();
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const { projectId } = server.runtimes.registerProject(tmp);
    const code = server.auth.mintHandoff(projectId).handoffCode;
    const pair = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: server.url }, body: JSON.stringify({ code })
    });
    const headers = { Cookie: pair.headers.get("set-cookie")!.split(";")[0]!, Origin: server.url, "Content-Type": "application/json" };
    const { csrfToken } = await pair.json() as { csrfToken: string };
    const mutationHeaders = { ...headers, "x-pi-web-csrf": csrfToken };
    const endpoint = `${server.url}/api/service/update`;
    expect((await fetch(endpoint)).status).toBe(401);
    const checks = await Promise.all([fetch(endpoint, { headers }), fetch(endpoint, { headers })]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith(expect.any(String), DEFAULT_RELEASE_API);
    for (const response of checks) expect(await response.json()).toMatchObject({
      state: "available", latestVersion: version, canInstall: true
    });
    const apply = (target: string, csrf = true) => fetch(endpoint, {
      method: "POST", headers: { ...headers, ...(csrf ? { "x-pi-web-csrf": csrfToken } : {}) },
      body: JSON.stringify({ version: target, projectId })
    });
    expect((await apply(version, false)).status).toBe(403);
    expect((await apply("https://example.invalid/package.tgz")).status).toBe(409);

    const runtime = await server.runtimes.openProjectDefaultSession(projectId);
    await runtime.sendPrompt({ message: "hold [CONFIRM]" });
    await vi.waitFor(() => expect(runtime.waitingInput).toBe(true));
    expect((await apply(version)).status).toBe(409);
    expect(install).not.toHaveBeenCalled();
    runtime.respondExtensionDialog(runtime.getSnapshot().pendingDialogs[0]!.id, { confirmed: true });
    await vi.waitFor(() => expect(runtime.getSnapshot().isStreaming).toBe(false));

    // Confirmation can happen after the manual refresh window. GitHub can be
    // unavailable then, even though the browser already has a valid release offer.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    cleanups.push(() => { clock.mockRestore(); });
    check.mockRejectedValue(new Error("GitHub is temporarily unavailable"));
    const offlineCheck = await fetch(`${endpoint}?refresh=1`, { headers });
    expect(await offlineCheck.json()).toMatchObject({ state: "unavailable" });
    const request = apply(version);
    await vi.waitFor(() => expect(install).toHaveBeenCalledWith(asset, expect.any(Function)));
    const progressCb = install.mock.calls[0]?.[1] as ((p: { phase: string; percent: number; downloadedBytes?: number; totalBytes?: number }) => void) | undefined;
    progressCb?.({ phase: "downloading", percent: 42, downloadedBytes: 1_800_000, totalBytes: 4_000_000 });
    const progressRes = await fetch(endpoint, { headers });
    expect(await progressRes.json()).toMatchObject({
      state: "available",
      latestVersion: version,
      progress: { active: true, phase: "downloading", percent: 42, downloadedBytes: 1_800_000, totalBytes: 4_000_000 }
    });
    expect(check).toHaveBeenCalledTimes(2);
    expect((await apply(version)).status).toBe(409);
    expect((await fetch(`${server.url}/api/service/restart`, {
      method: "POST", headers: { ...headers, "x-pi-web-csrf": csrfToken }, body: JSON.stringify({ confirm: true })
    })).status).toBe(409);
    finishInstall(true);
    const response = await request;
    expect(response.status).toBe(200);
    const result = await response.json() as { installedVersion: string; handoffCode: string };
    expect(result.installedVersion).toBe(version);
    await vi.waitFor(() => expect(restart).toHaveBeenCalledWith({ handoffCode: result.handoffCode, projectId }));
    expect((await fetch(`${server.url}/api/automations`, {
      method: "POST", headers: mutationHeaders, body: JSON.stringify({ name: "No work after the restart handoff" })
    })).status).toBe(503);
    finishRestart();
    expect((await apply(version)).status).toBe(409);
  });

  it("reports staleBuild on mismatch and supports POST /api/service/restart confirmation & busy guard", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-stale-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    let simulatedDiskBuild = "build-v1";
    let restartCalledWith: { handoffCode: string; projectId?: string } | null = null;

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      writeStateFiles: false,
      buildId: "build-v1",
      getCurrentBuildId: () => simulatedDiskBuild,
      onRequestRestart: async (opts) => {
        restartCalledWith = opts;
      }
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const reg = server.runtimes.registerProject(proj);
    const { handoffCode } = server.auth.mintHandoff(reg.projectId);
    const ex = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
    const { csrfToken } = (await ex.json()) as { csrfToken: string };
    const headers = {
      "Content-Type": "application/json",
      Origin: server.url,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    };

    const freshSession = await (await fetch(`${server.url}/api/auth/session`, { headers: { Cookie: cookie } })).json() as {
      staleBuild: boolean;
      canRestart: boolean;
    };
    expect(freshSession.staleBuild).toBe(false);
    expect(freshSession.canRestart).toBe(true);

    // Simulate disk build change (e.g., npm run build or upgrade)
    simulatedDiskBuild = "build-v2";
    const staleSession = await (await fetch(`${server.url}/api/auth/session`, { headers: { Cookie: cookie } })).json() as {
      staleBuild: boolean;
      buildId: string;
    };
    expect(staleSession.staleBuild).toBe(true);
    expect(staleSession.buildId).toBe("build-v1");

    const statusJson = await (await fetch(`${server.url}/api/service/status`, { headers })).json() as {
      staleBuild: boolean;
      currentBuildId: string;
    };
    expect(statusJson.staleBuild).toBe(true);
    expect(statusJson.currentBuildId).toBe("build-v2");

    // Busy guard on /api/service/restart
    const rt = await server.runtimes.openProjectDefaultSession(reg.projectId);
    await rt.sendPrompt({ message: "hold [CONFIRM]" });
    await new Promise<void>((r) => {
      const check = () => (rt.waitingInput ? r() : setTimeout(check, 20));
      check();
    });

    const blockedRestart = await fetch(`${server.url}/api/service/restart`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirm: true, force: false, projectId: reg.projectId })
    });
    expect(blockedRestart.status).toBe(409);

    const dialogId = rt.getSnapshot().pendingDialogs[0]!.id;
    rt.respondExtensionDialog(dialogId, { confirmed: true });
    await new Promise((r) => setTimeout(r, 150));

    // Clean restart when idle
    const okRestart = await fetch(`${server.url}/api/service/restart`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirm: true, force: false, projectId: reg.projectId })
    });
    expect(okRestart.status).toBe(200);
    const okJson = (await okRestart.json()) as { restarting: boolean; handoffCode: string };
    expect(okJson.restarting).toBe(true);
    expect(okJson.handoffCode.length).toBeGreaterThan(10);

    await new Promise((r) => setTimeout(r, 80));
    expect(restartCalledWith?.handoffCode).toBe(okJson.handoffCode);
    expect(restartCalledWith?.projectId).toBe(reg.projectId);
  });

  it("handles CLI `piw restart` and delivers single-bubble image turns plus accurate live TPS over WS", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-cli-restart-"));
    const stateDir = path.join(tmp, "state");
    const agentDir = path.join(tmp, "agent");
    const proj = path.join(tmp, "proj");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(proj, { recursive: true });

    const env = {
      ...process.env,
      PI_WEB_STATE_DIR: stateDir,
      PI_CODING_AGENT_DIR: agentDir,
      PI_WEB_PI_BIN: FAKE_PI
    };
    cleanups.push(async () => {
      await execFileAsync(process.execPath, [DIST_CLI, "stop", "--force"], { env });
      // Windows can briefly retain detached daemon log handles after stop succeeds.
      await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    });

    // This test uses a fake Pi and does not need the real web-tool installer.
    await execFileAsync(process.execPath, [DIST_CLI, proj, "--offline", "--no-open", "--port", "0"], { env });
    const firstInfo = readDaemonInfo(stateDir)!;
    expect(firstInfo.buildId).toBeTruthy();

    // Restart replaces daemon PID cleanly
    const restartOut = await execFileAsync(process.execPath, [DIST_CLI, "restart"], { env });
    expect(restartOut.stdout).toContain("已重启");
    const secondInfo = readDaemonInfo(stateDir)!;
    const token = readControlToken(stateDir)!;
    expect(secondInfo.pid).not.toBe(firstInfo.pid);

    const openRes = await fetch(`http://127.0.0.1:${secondInfo.port}/internal/open-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-pi-web-control": token },
      body: JSON.stringify({ cwd: proj })
    });
    const { project, handoffCode } = (await openRes.json()) as {
      project: { projectId: string };
      handoffCode: string;
    };
    const baseUrl = `http://127.0.0.1:${secondInfo.port}`;
    const ex = await fetch(`${baseUrl}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
    const { csrfToken } = (await ex.json()) as { csrfToken: string };
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    };

    const opened = await fetch(`${baseUrl}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    });
    const { snapshot } = (await opened.json()) as { snapshot: { sessionKey: string } };

    // Connect WS to wait for turn completion
    const ws = new WebSocket(`ws://127.0.0.1:${secondInfo.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: baseUrl, Cookie: cookie }
    });
    cleanups.push(() => ws.close());
    await new Promise<void>((r) => ws.once("open", () => r()));

    // Wait for idle status after image + [TPS] prompt
    const waitSettled = (expectedTurnCount: number) =>
      new Promise<void>((resolveWait, rejectWait) => {
        const deadline = setTimeout(() => rejectWait(new Error("Timed out waiting for turn")), 5000);
        const onMsg = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(String(raw)) as { type?: string; patch?: { isStreaming?: boolean } };
          if (msg.type === "state_patch" && msg.patch?.isStreaming === false) {
            void fetch(`${baseUrl}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
              headers: { Cookie: cookie }
            })
              .then((r) => r.json())
              .then((d: { snapshot: { turns: Array<{ status: string }> } }) => {
                if (
                  d.snapshot.turns.length >= expectedTurnCount &&
                  d.snapshot.turns.every((t) => t.status === "completed")
                ) {
                  clearTimeout(deadline);
                  ws.off("message", onMsg);
                  resolveWait();
                }
              });
          }
        };
        ws.on("message", onMsg);
      });

    const settledPromise = waitSettled(1);
    await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        message: "分析图片 [TPS]",
        images: [{ type: "image", data: "ZmFrZQ==", mimeType: "image/png" }],
        clientRequestId: "img-tps-1"
      })
    });
    await settledPromise;

    const snapRes = await (
      await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
        headers: { Cookie: cookie }
      })
    ).json() as {
      snapshot: {
        turns: Array<{
          userMessage: { text: string; images?: unknown[] };
          metrics?: { outputTokens: number; reasoningTokens?: number; decodeTps?: number; ttftMs?: number };
        }>;
      };
    };

    // Must be ONLY 1 turn (no duplicate user bubble!) and stripped of [Image: original ...]
    expect(snapRes.snapshot.turns).toHaveLength(1);
    expect(snapRes.snapshot.turns[0]!.userMessage.text).toBe("分析图片 [TPS]");
    expect(snapRes.snapshot.turns[0]!.metrics?.outputTokens).toBe(120);
    expect(snapRes.snapshot.turns[0]!.metrics?.reasoningTokens).toBe(30);
    expect(snapRes.snapshot.turns[0]!.metrics?.decodeTps).toBeGreaterThan(10);
    expect(snapRes.snapshot.turns[0]!.metrics?.ttftMs).toBeGreaterThanOrEqual(25);

    const restartResponse = await fetch(`${baseUrl}/api/service/restart`, {
      method: "POST", headers: authHeaders, body: JSON.stringify({ confirm: true, projectId: project.projectId })
    });
    expect(restartResponse.status).toBe(200);
    const { handoffCode: restartCode } = await restartResponse.json() as { handoffCode: string };
    await vi.waitFor(async () => {
      const restarted = readDaemonInfo(stateDir);
      expect(restarted).not.toBeNull();
      expect(restarted!.pid).not.toBe(secondInfo.pid);
      expect(restarted!.port).toBe(secondInfo.port);
      const exchange = await fetch(`${baseUrl}/api/auth/exchange`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify({ code: restartCode })
      });
      expect(exchange.status).toBe(200);
      expect(await exchange.json()).toMatchObject({ authenticated: true, projectId: project.projectId });
    }, { timeout: 10_000 });
  });

  it("auto-restarts an idle stale daemon on `piw` startup but preserves a busy stale daemon", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-cli-stale-"));
    const stateDir = path.join(tmp, "state");
    const agentDir = path.join(tmp, "agent");
    const proj = path.join(tmp, "proj");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(proj, { recursive: true });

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

    const spawnStaleChild = async () => {
      const code = `
        import { startPiWebServer } from ${JSON.stringify(pathToFileURL(DIST_DAEMON).href)};
        const s = await startPiWebServer({
          preferredPort: 0,
          strictPort: true,
          piBin: process.env.PI_WEB_PI_BIN,
          stateDir: process.env.PI_WEB_STATE_DIR,
          agentDirOverride: process.env.PI_CODING_AGENT_DIR,
          writeStateFiles: true,
          exitOnStop: true,
          buildId: "old-stale-build-0001"
        });
        process.send?.({ ready: true, pid: process.pid, port: s.port });
      `;
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
        env,
        stdio: ["ignore", "pipe", "pipe", "ipc"]
      });
      await new Promise<void>((resolveReady, rejectReady) => {
        const timer = setTimeout(() => rejectReady(new Error("Stale child startup timeout")), 6000);
        child.once("message", () => {
          clearTimeout(timer);
          child.disconnect();
          resolveReady();
        });
        child.once("exit", (c) => {
          clearTimeout(timer);
          rejectReady(new Error(`Stale child exited early: ${c}`));
        });
      });
      return child;
    };

    // 1. Idle stale daemon -> CLI auto-restarts it
    await spawnStaleChild();
    const beforeIdle = readDaemonInfo(stateDir)!;
    expect(beforeIdle.buildId).toBe("old-stale-build-0001");

    const openIdleOut = await execFileAsync(process.execPath, [DIST_CLI, proj, "--no-open", "--port", "0"], { env });
    expect(openIdleOut.stdout).toContain("已自动重启后台服务");
    const afterIdle = readDaemonInfo(stateDir)!;
    expect(afterIdle.pid).not.toBe(beforeIdle.pid);
    expect(afterIdle.buildId).not.toBe("old-stale-build-0001");

    await execFileAsync(process.execPath, [DIST_CLI, "stop", "--force"], { env });

    // 2. Busy stale daemon -> CLI must NOT interrupt active task
    const busyChild = await spawnStaleChild();
    cleanups.push(() => {
      try {
        busyChild.kill("SIGKILL");
      } catch {}
    });
    const busyInfo = readDaemonInfo(stateDir)!;
    const busyToken = readControlToken(stateDir)!;
    const baseUrl = `http://127.0.0.1:${busyInfo.port}`;
    const openRes = await fetch(`${baseUrl}/internal/open-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-pi-web-control": busyToken },
      body: JSON.stringify({ cwd: proj })
    });
    const { project, handoffCode } = (await openRes.json()) as {
      project: { projectId: string };
      handoffCode: string;
    };
    const ex = await fetch(`${baseUrl}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
    const { csrfToken } = (await ex.json()) as { csrfToken: string };
    const authHeaders = {
      "Content-Type": "application/json",
      Origin: baseUrl,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    };
    const opened = await fetch(`${baseUrl}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: authHeaders,
      body: "{}"
    });
    const { snapshot } = (await opened.json()) as { snapshot: { sessionKey: string } };
    await fetch(`${baseUrl}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "hold [CONFIRM]", clientRequestId: "hold-stale" })
    });
    await new Promise((r) => setTimeout(r, 150));

    const openBusyOut = await execFileAsync(process.execPath, [DIST_CLI, proj, "--no-open", "--port", "0"], { env });
    expect(openBusyOut.stdout).toContain("暂保留旧后台服务");
    expect(readDaemonInfo(stateDir)!.pid).toBe(busyInfo.pid);
  });

  it("keeps existing browser session cookies valid across `piw restart` and tags WS shutdown as restarting", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-cookie-restart-"));
    const stateDir = path.join(tmp, "state");
    const agentDir = path.join(tmp, "agent");
    const proj = path.join(tmp, "proj");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(proj, { recursive: true });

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

    await execFileAsync(process.execPath, [DIST_CLI, proj, "--no-open", "--port", "0"], { env });
    const firstInfo = readDaemonInfo(stateDir)!;
    const firstToken = readControlToken(stateDir)!;
    const baseUrl = `http://127.0.0.1:${firstInfo.port}`;

    const openRes = await fetch(`${baseUrl}/internal/open-project`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-pi-web-control": firstToken },
      body: JSON.stringify({ cwd: proj })
    });
    const { handoffCode } = (await openRes.json()) as { handoffCode: string };
    const ex = await fetch(`${baseUrl}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;

    // Connect a global WS client to observe the `service_stopping` broadcast during `piw restart`.
    const ws = new WebSocket(`ws://127.0.0.1:${firstInfo.port}/ws?sessionKey=__global__`, {
      headers: { Origin: baseUrl, Cookie: cookie }
    });
    cleanups.push(() => ws.close());
    await new Promise<void>((r) => ws.once("open", () => r()));

    let stoppingMsg: { type: string; restarting?: boolean } | null = null;
    ws.on("message", (raw) => {
      const parsed = JSON.parse(String(raw)) as { type: string; restarting?: boolean };
      if (parsed.type === "service_stopping") stoppingMsg = parsed;
    });

    // Run CLI `piw restart` while the tab is open.
    await execFileAsync(process.execPath, [DIST_CLI, "restart"], { env });
    const secondInfo = readDaemonInfo(stateDir)!;
    expect(secondInfo.pid).not.toBe(firstInfo.pid);
    expect(secondInfo.port).toBe(firstInfo.port);
    expect(stoppingMsg).toMatchObject({ type: "service_stopping", restarting: true });

    // The exact same browser cookie remains valid against the original loopback origin — no re-pairing needed.
    const sessionCheck = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookie }
    });
    expect(sessionCheck.status).toBe(200);
    const sessionJson = (await sessionCheck.json()) as {
      authenticated: boolean;
      csrfToken?: string;
      instanceId?: string;
      stopping?: boolean;
    };
    expect(sessionJson.authenticated).toBe(true);
    expect(sessionJson.csrfToken).toBeTruthy();
    expect(sessionJson.instanceId).toBe(secondInfo.instanceId);
    expect(sessionJson.stopping).toBe(false);

    // Explicit `piw stop --revoke` removes persisted browser sessions so old cookies are rejected on next start.
    await execFileAsync(process.execPath, [DIST_CLI, "stop", "--force", "--revoke"], { env });
    expect(fs.existsSync(path.join(stateDir, "browser-sessions.json"))).toBe(false);
  });
});
