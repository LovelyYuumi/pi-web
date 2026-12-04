import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import type { ExtensionDialogRequest, SessionSnapshot, WsServerMessage } from "../../src/shared/types.js";

const FAKE_PI = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function authClient(baseUrl: string, handoffCode: string) {
  const res = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ code: handoffCode })
  });
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const body = (await res.json()) as { csrfToken: string };
  return {
    cookie,
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
      Cookie: cookie,
      "x-pi-web-csrf": body.csrfToken
    }
  };
}

async function waitFor(fn: () => boolean, label: string, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

describe("ask_question interactive dialog protocol end-to-end", () => {
  it("opens ask_question dialog over WS, validates payload, completes tool call with structured Q&A, and supports cancel", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-askq-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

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

    // Turn 1: trigger ask_question and submit valid multi-question answer
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Ask me [ASK_QUESTION]" })
    });

    let askDialog: Extract<ExtensionDialogRequest, { method: "ask_question" }> | undefined;
    await waitFor(() => {
      const ev = msgs.find(
        (m): m is Extract<WsServerMessage, { type: "dialog_request" }> =>
          m.type === "dialog_request" && m.dialog.method === "ask_question"
      );
      if (ev && ev.dialog.method === "ask_question") {
        askDialog = ev.dialog;
        return true;
      }
      return false;
    }, "ask_question dialog_request");

    expect(askDialog!.title).toBe("确认发布方案");
    expect(askDialog!.questions).toHaveLength(2);

    // Reject malformed payload without resolving the pending dialog
    const badRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/extension-ui`,
      {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ dialogId: askDialog!.id, value: "not-json" })
      }
    );
    expect(badRes.status).toBe(409);

    // Submit valid answers
    const okRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/extension-ui`,
      {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({
          dialogId: askDialog!.id,
          value: JSON.stringify({
            answers: [
              { id: "mode", question: "选择本次升级方式", selected: ["托管官方版 v1.8.0"] },
              { id: "targets", question: "包含哪些平台？", selected: ["macOS", "Windows"], customText: "ARM64" }
            ]
          })
        })
      }
    );
    expect(okRes.status).toBe(200);

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            m.turn.toolCalls.some((c) => c.toolName === "ask_question" && c.askQuestion)
        ),
      "turn completed with askQuestion details"
    );

    const completedTurn = msgs
      .filter((m): m is Extract<WsServerMessage, { type: "turn_upsert" }> => m.type === "turn_upsert")
      .map((m) => m.turn)
      .find((t) => t.status === "completed" && t.toolCalls.some((c) => c.askQuestion));

    expect(completedTurn!.toolCalls[0]!.askQuestion).toMatchObject({
      title: "确认发布方案",
      cancelled: false,
      answers: [
        { id: "mode", selected: ["托管官方版 v1.8.0"] },
        { id: "targets", selected: ["macOS", "Windows"], customText: "ARM64" }
      ]
    });

    // Turn 2: cancel path resolves cleanly with cancelled=true
    msgs.length = 0;
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Cancel [ASK_QUESTION]" })
    });

    let askDialog2Id = "";
    await waitFor(() => {
      const ev = msgs.find(
        (m): m is Extract<WsServerMessage, { type: "dialog_request" }> =>
          m.type === "dialog_request" && m.dialog.method === "ask_question"
      );
      if (ev) {
        askDialog2Id = ev.dialog.id;
        return true;
      }
      return false;
    }, "second ask_question dialog");

    const cancelRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/extension-ui`,
      {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ dialogId: askDialog2Id, cancelled: true })
      }
    );
    expect(cancelRes.status).toBe(200);

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            m.turn.toolCalls.some((c) => c.askQuestion?.cancelled === true)
        ),
      "cancelled askQuestion recorded"
    );
  });
});
