import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startPiWebServer } from "../../src/daemon.js";
import type { SessionSnapshot, WsServerMessage } from "../../src/shared/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function authClient(serverUrl: string, code: string) {
  const res = await fetch(`${serverUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: serverUrl },
    body: JSON.stringify({ code })
  });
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

describe("Streaming, multi-tab sync, reconnect, crash recovery, and extension UI", () => {
  it("supports two tabs observing one process, idempotent prompts, model switch, /fast, dialogs, abort queue restore, and crash recovery", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-stream-"));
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

    const connectTab = () =>
      new Promise<{ ws: WebSocket; msgs: WsServerMessage[] }>((resolve) => {
        const msgs: WsServerMessage[] = [];
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
          headers: { Origin: server.url, Cookie: client.cookie }
        });
        ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
        ws.on("open", () => resolve({ ws, msgs }));
      });

    const tab1 = await connectTab();
    const tab2 = await connectTab();
    cleanups.push(() => {
      tab1.ws.close();
      tab2.ws.close();
    });

    // 1. Idempotent prompt with [TOOL] + [THINK]
    const reqBody = JSON.stringify({
      message: "请读取 README [TOOL] [THINK]",
      clientRequestId: "idemp-1"
    });
    const [p1, p2] = await Promise.all([
      fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
        method: "POST",
        headers: client.headers,
        body: reqBody
      }),
      fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
        method: "POST",
        headers: client.headers,
        body: reqBody
      })
    ]);
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);

    // Wait for completion on runtime
    const rt = server.runtimes.getRuntime(sessionKey)!;
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (!rt.isBusy && rt.getSnapshot().turns[0]?.status === "completed") {
          clearInterval(iv);
          resolve();
        }
      }, 20);
    });

    // Only 1 turn created (not 2!), and both tabs received events
    const afterTool = rt.getSnapshot();
    expect(afterTool.turns).toHaveLength(1);
    expect(afterTool.turns[0]!.toolCalls).toHaveLength(1);
    expect(afterTool.turns[0]!.thinkingBlocks).toHaveLength(1);
    expect(tab1.msgs.some((m) => m.type === "turn_upsert")).toBe(true);
    expect(tab2.msgs.some((m) => m.type === "turn_upsert")).toBe(true);

    // 2. Disconnect tab1 and reconnect -> snapshot restores completed turns without re-sending prompt
    tab1.ws.close();
    const tab1Reconnect = await connectTab();
    cleanups.push(() => tab1Reconnect.ws.close());
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (tab1Reconnect.msgs.some((m) => m.type === "snapshot")) {
          clearInterval(iv);
          resolve();
        }
      }, 15);
    });
    const snapMsg = tab1Reconnect.msgs.find((m) => m.type === "snapshot") as Extract<WsServerMessage, { type: "snapshot" }>;
    expect(snapMsg.snapshot.turns).toHaveLength(1);

    // 3. Extension /fast command (disposition: "handled") completes immediately
    const fastRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "/fast", clientRequestId: "fast-1" })
    });
    const fastJson = (await fastRes.json()) as { disposition: string };
    expect(fastJson.disposition).toBe("handled");
    expect(rt.isBusy).toBe(false);

    // 4. Switch model & thinking level
    const modelRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/model`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ provider: "fake-openai", modelId: "fake-fast" })
    });
    expect(modelRes.status).toBe(200);
    expect(rt.getSnapshot().model?.id).toBe("fake-fast");

    // 5. Extension confirm, select, input, editor dialogs + unknown UI auto-cancel
    const runDialogTurn = async (promptMsg: string, clientRequestId: string, expectedMethod: string, reply: Record<string, unknown>) => {
      await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ message: promptMsg, clientRequestId })
      });
      await new Promise<void>((resolve) => {
        const iv = setInterval(() => {
          if (rt.getSnapshot().pendingDialogs.length === 1) {
            clearInterval(iv);
            resolve();
          }
        }, 15);
      });
      const dialog = rt.getSnapshot().pendingDialogs[0]!;
      expect(dialog.method).toBe(expectedMethod);
      const uiResp = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/extension-ui`, {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ dialogId: dialog.id, ...reply })
      });
      expect(uiResp.status).toBe(200);
      await new Promise<void>((resolve) => {
        const iv = setInterval(() => {
          if (!rt.isBusy) {
            clearInterval(iv);
            resolve();
          }
        }, 20);
      });
    };

    await runDialogTurn("run [CONFIRM]", "confirm-1", "confirm", { confirmed: true });
    await runDialogTurn("run [SELECT]", "select-1", "select", { value: "方案 B" });
    await runDialogTurn("run [INPUT]", "input-1", "input", { value: "v2.0.0" });
    await runDialogTurn("run [EDITOR]", "editor-1", "editor", { value: "修改后摘要" });

    // Unknown custom UI does NOT hang session
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "run [UNKNOWN_UI]", clientRequestId: "unk-1" })
    });
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (!rt.isBusy) {
          clearInterval(iv);
          resolve();
        }
      }, 20);
    });
    expect(rt.getSnapshot().notifications.some((n) => n.message.includes("custom_tui_modal"))).toBe(true);

    // 6. Mid-run followUp queue + abort clears queue & returns text for editor restore
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "slow task [SLOW]", clientRequestId: "slow-1" })
    });
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "queued follow-up", streamingBehavior: "followUp", clientRequestId: "slow-2" })
    });
    const abortRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/abort`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const abortJson = (await abortRes.json()) as { cleared: { followUp: string[] } };
    expect(abortJson.cleared.followUp).toEqual(["queued follow-up"]);

    // 7. Pi crash -> explicit interrupted/crashed state (no fake success or auto-rerun), then manual recover
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "trigger [CRASH]", clientRequestId: "crash-1" })
    });
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (rt.currentProcessState === "crashed") {
          clearInterval(iv);
          resolve();
        }
      }, 20);
    });
    expect(rt.getSnapshot().statusLabel).toBe("已中断");

    const recRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/recover`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as { snapshot: SessionSnapshot };
    expect(recJson.snapshot.processState).toBe("ready");
    expect(recJson.snapshot.turns.length).toBeGreaterThanOrEqual(2);
  });
});
