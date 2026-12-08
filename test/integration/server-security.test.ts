import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startPiWebServer, type StartedServer } from "../../src/daemon.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("Local HTTP & WebSocket security boundaries", () => {
  it("rejects unauthorized requests, bad Host/Origin, CSRF mismatches, expired/reused codes, and unknown project/session", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-sec-"));
    const projA = path.join(tmp, "proj-a");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    const server: StartedServer = await startPiWebServer({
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

    const project = server.runtimes.registerProject(projA);
    const origin = server.url;

    // 1. Unauthenticated /api/projects -> 401
    const unauth = await fetch(`${server.url}/api/projects`);
    expect(unauth.status).toBe(401);

    // 1b. Disallowed Host header -> 403
    const badHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: server.port,
          path: "/api/projects",
          method: "GET",
          headers: { Host: `evil.example:${server.port}` }
        },
        (res) => resolve(res.statusCode || 0)
      );
      req.on("error", reject);
      req.end();
    });
    expect(badHostStatus).toBe(403);

    // 2. Unauthenticated WS upgrade -> rejected
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=fake`, { headers: { Origin: origin } });
        ws.on("open", () => {
          ws.close();
          reject(new Error("Should not open"));
        });
        ws.on("unexpected-response", (_req, res) => {
          expect(res.statusCode).toBe(401);
          resolve();
        });
        ws.on("error", () => resolve());
      })
    ).resolves.toBeUndefined();

    // 3. Cross-origin exchange -> 403
    const handoff = server.auth.mintHandoff(project.projectId);
    const badOriginExchange = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ code: handoff.handoffCode })
    });
    expect(badOriginExchange.status).toBe(403);

    // 4. Valid exchange -> sets HttpOnly SameSite=Strict cookie & returns csrfToken
    const goodExchange = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ code: handoff.handoffCode })
    });
    expect(goodExchange.status).toBe(200);
    const setCookie = goodExchange.headers.get("set-cookie") || "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookieVal = setCookie.split(";")[0]!;
    const { csrfToken } = (await goodExchange.json()) as { csrfToken: string };

    // 5. Single-use handoff & pairing code invalidated
    const replayExchange = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ code: handoff.pairingCode })
    });
    expect(replayExchange.status).toBe(401);

    // 6. Missing CSRF on POST -> 403
    const noCsrf = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookieVal },
      body: "{}"
    });
    expect(noCsrf.status).toBe(403);

    const previewBody = JSON.stringify({ url: `${origin}/api/projects` });
    const previewUrl = `${server.url}/api/workbench/page-preview`;
    const previewHeaders = { "Content-Type": "application/json", Origin: origin, Cookie: cookieVal };
    expect((await fetch(previewUrl, { method: "POST", headers: previewHeaders, body: previewBody })).status).toBe(403);
    const blockedPreview = await fetch(previewUrl, {
      method: "POST", headers: { ...previewHeaders, "x-pi-web-csrf": csrfToken }, body: previewBody
    });
    expect(await blockedPreview.json()).toEqual({ status: "blocked" });

    const revealUrl = `${server.url}/api/external-file/reveal`;
    const reveal = (target: string, headers: Record<string, string>) => fetch(revealUrl, {
      method: "POST", headers, body: JSON.stringify({ path: target })
    });
    const revealHeaders = { ...previewHeaders, "x-pi-web-csrf": csrfToken };
    const credentials = path.join(agentDir, "auth.json");
    fs.writeFileSync(credentials, "{}");
    expect((await reveal(credentials, previewHeaders)).status).toBe(403);
    expect((await reveal(credentials, revealHeaders)).status).toBe(403);
    expect((await reveal(path.join(tmp, "missing.md"), revealHeaders)).status).toBe(404);
    expect((await reveal(tmp, revealHeaders)).status).toBe(400);
    if (process.platform !== "win32") {
      const symlink = path.join(tmp, "notes.txt");
      fs.symlinkSync(credentials, symlink);
      expect((await reveal(symlink, revealHeaders)).status).toBe(403);
    }

    // 7. Unknown projectId -> 404
    const unknownProj = await fetch(`${server.url}/api/projects/deadbeefcafe/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookieVal,
        "x-pi-web-csrf": csrfToken
      },
      body: "{}"
    });
    expect(unknownProj.status).toBe(404);

    // 8. Unknown sessionKey -> 404
    const unknownSession = await fetch(`${server.url}/api/sessions/nonexistent/prompt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookieVal,
        "x-pi-web-csrf": csrfToken
      },
      body: JSON.stringify({ message: "hi" })
    });
    expect(unknownSession.status).toBe(404);

    // 9. /internal/* with Origin header forbidden even with token, and bad control token rejected
    const internalOrigin = await fetch(`${server.url}/internal/health`, {
      headers: { Origin: origin, "x-pi-web-control": server.auth.controlToken }
    });
    expect(internalOrigin.status).toBe(403);

    const internalBadToken = await fetch(`${server.url}/internal/health`, {
      headers: { "x-pi-web-control": "wrong" }
    });
    expect(internalBadToken.status).toBe(401);

    // 10. SafeModelInfo never leaks apiKey or internal baseUrl
    const opened = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookieVal,
        "x-pi-web-csrf": csrfToken
      },
      body: "{}"
    });
    expect(opened.status).toBe(200);
    const openedJson = JSON.stringify(await opened.json());
    expect(openedJson).not.toContain("sk-ant-should-never-leak");
    expect(openedJson).not.toContain("internal.secret.invalid");
  });
});
