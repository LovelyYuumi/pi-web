import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { startPiWebServer } from "../../src/daemon.js";
import type { SessionSnapshot, TerminalSessionInfo, WsTerminalServerMessage } from "../../src/shared/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];
const origAllowTui = process.env.FAKE_PI_ALLOW_TUI;

afterEach(async () => {
  if (origAllowTui === undefined) delete process.env.FAKE_PI_ALLOW_TUI;
  else process.env.FAKE_PI_ALLOW_TUI = origAllowTui;

  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function connectTermWs(url: string, headers: Record<string, string>) {
  return new Promise<{
    ws: WebSocket;
    initMsg: Extract<WsTerminalServerMessage, { type: "terminal_init" }>;
    outputText: () => string;
    waitForOutput: (needle: string, timeoutMs?: number) => Promise<string>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const chunks: Buffer[] = [];
    let resolvedInit = false;
    const waiters: Array<{ needle: string; ok: (text: string) => void }> = [];

    const fullText = () => Buffer.concat(chunks).toString("utf8");

    const checkWaiters = () => {
      if (waiters.length === 0) return;
      const text = fullText();
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i]!;
        if (text.includes(w.needle)) {
          waiters.splice(i, 1);
          w.ok(text);
        }
      }
    };

    const timer = setTimeout(() => {
      if (!resolvedInit) reject(new Error("Timed out waiting for terminal_init"));
    }, 5000);

    ws.on("error", (err) => {
      if (!resolvedInit) {
        clearTimeout(timer);
        reject(err);
      }
    });

    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as WsTerminalServerMessage;
      if (msg.type === "terminal_init") {
        resolvedInit = true;
        clearTimeout(timer);
        if (msg.replayBase64) {
          chunks.push(Buffer.from(msg.replayBase64, "base64"));
        }
        resolve({
          ws,
          initMsg: msg,
          outputText: fullText,
          waitForOutput: (needle, timeoutMs = 5000) => {
            const current = fullText();
            if (current.includes(needle)) return Promise.resolve(current);
            return new Promise((ok, fail) => {
              const t = setTimeout(() => fail(new Error(`Timed out waiting for "${needle}" (got: ${fullText().slice(-240)})`)), timeoutMs);
              waiters.push({
                needle,
                ok: (txt) => {
                  clearTimeout(t);
                  ok(txt);
                }
              });
            });
          }
        });
        checkWaiters();
      } else if (msg.type === "terminal_data") {
        chunks.push(Buffer.from(msg.dataBase64, "base64"));
        checkWaiters();
      }
    });
  });
}

describe("Workbench PTY terminal manager & Pi TUI takeover integration", () => {
  it("enforces auth/CSRF/project scope, streams PTY echo/resize + 64KB replay, and handles Pi TUI takeover & auto-resume", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-pty-int-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    process.env.FAKE_PI_ALLOW_TUI = "1";

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      writeStateFiles: false
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    // 1. Reject unauthenticated terminal calls
    expect((await fetch(`${server.url}/api/terminals`)).status).toBe(401);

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

    // 2. Reject unregistered projectId
    const badCreate = await fetch(`${server.url}/api/terminals`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: "deadbeef1234" })
    });
    expect(badCreate.status).toBe(404);

    // 3. Create interactive Shell PTY, run echo + resize, reconnect & verify replay buffer
    const createRes = await fetch(`${server.url}/api/terminals`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: reg.projectId, cols: 90, rows: 24 })
    });
    expect(createRes.status).toBe(200);
    const { terminal } = (await createRes.json()) as { terminal: TerminalSessionInfo };
    expect(terminal.kind).toBe("shell");
    expect(terminal.running).toBe(true);

    const wsUrl = server.url.replace("http://", "ws://") + `/ws/terminal?terminalId=${terminal.terminalId}`;
    const c1 = await connectTermWs(wsUrl, { Cookie: cookie, Origin: server.url });
    expect(c1.initMsg.terminal.terminalId).toBe(terminal.terminalId);

    c1.ws.send(JSON.stringify({ type: "resize", cols: 112, rows: 30 }));
    c1.ws.send(
      JSON.stringify({
        type: "input",
        dataBase64: Buffer.from("echo PTY_ECHO_MARKER_789\r", "utf8").toString("base64")
      })
    );
    await c1.waitForOutput("PTY_ECHO_MARKER_789");
    c1.ws.close();

    // Reconnect (simulating Dock Unpin/Pin or page refresh) -> receives replayBase64 with prior marker!
    const c2 = await connectTermWs(wsUrl, { Cookie: cookie, Origin: server.url });
    expect(c2.outputText()).toContain("PTY_ECHO_MARKER_789");
    c2.ws.close();

    const delRes = await fetch(`${server.url}/api/terminals/${terminal.terminalId}`, {
      method: "DELETE",
      headers
    });
    expect(delRes.status).toBe(200);

    // 4. Open project session and exercise Pi TUI takeover & auto-resume
    const openRes = await fetch(`${server.url}/api/projects/${reg.projectId}/open`, {
      method: "POST",
      headers,
      body: "{}"
    });
    expect(openRes.status).toBe(200);
    const { snapshot: initialSnap } = (await openRes.json()) as { snapshot: SessionSnapshot };

    const runtime = server.runtimes.getRuntime(initialSnap.sessionKey)!;
    await runtime.sendPrompt({ message: "persist this session", clientRequestId: "persist-for-tui" });
    await vi.waitFor(() => {
      expect(runtime.isBusy).toBe(false);
      expect(runtime.currentSessionFile).toBeTruthy();
    }, { timeout: 5000 });

    const takeRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(initialSnap.sessionKey)}/tui-takeover`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ cols: 96, rows: 26 })
      }
    );
    expect(takeRes.status).toBe(200);
    const takeJson = (await takeRes.json()) as { terminal: TerminalSessionInfo; snapshot: SessionSnapshot };
    expect(takeJson.terminal.kind).toBe("pi_tui");
    expect(takeJson.snapshot.tuiTerminalId).toBe(takeJson.terminal.terminalId);
    expect(takeJson.snapshot.processState).toBe("stopped");

    expect((await server.runtimes.openProjectDefaultSession(reg.projectId)).sessionKey).toBe(initialSnap.sessionKey);
    expect((await server.runtimes.resumeSession(reg.projectId, runtime.currentSessionId)).currentTuiTerminalId).toBe(takeJson.terminal.terminalId);
    expect(server.runtimes.getBusySummaries().map(s => s.sessionKey)).toContain(initialSnap.sessionKey);

    // Web prompts must be rejected while Pi TUI owns the session
    const blockedPrompt = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(initialSnap.sessionKey)}/prompt`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ message: "hello" })
      }
    );
    expect(blockedPrompt.status).toBeGreaterThanOrEqual(400);

    // Connect to the Pi TUI PTY and confirm output + return control cleanly
    const tuiWs = await connectTermWs(
      server.url.replace("http://", "ws://") + `/ws/terminal?terminalId=${takeJson.terminal.terminalId}`,
      { Cookie: cookie, Origin: server.url }
    );
    await tuiWs.waitForOutput("Fake Pi TUI ready");
    tuiWs.ws.close();

    const returnRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(initialSnap.sessionKey)}/tui-return`,
      {
        method: "POST",
        headers,
        body: "{}"
      }
    );
    expect(returnRes.status).toBe(200);
    const returnJson = (await returnRes.json()) as { snapshot: SessionSnapshot };
    expect(returnJson.snapshot.tuiTerminalId).toBeUndefined();
    expect(returnJson.snapshot.processState).toBe("ready");
  });
});
