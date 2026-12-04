import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";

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
    headers: {
      "Content-Type": "application/json",
      Origin: serverUrl,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    }
  };
}

describe("Streaming immediate interrupt mode", () => {
  it("aborts the active run immediately, submits the interrupt prompt right away, preserves queued follow-ups, and still supports idle/steer", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-interrupt-"));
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
      body: JSON.stringify({})
    });
    expect(openRes.status).toBe(200);
    const { snapshot } = (await openRes.json()) as { snapshot: { sessionKey: string } };
    const sessionKey = snapshot.sessionKey;
    const rt = server.runtimes.getRuntime(sessionKey)!;

    const postPrompt = (body: Record<string, unknown>) =>
      fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify(body)
      });

    // 1. Interrupt behavior while idle simply runs normally
    const idleRes = await postPrompt({
      message: "idle check",
      streamingBehavior: "interrupt",
      promotableFollowUp: true,
      clientRequestId: "int-idle"
    });
    expect(idleRes.status).toBe(200);
    expect(await idleRes.json()).toMatchObject({ disposition: "started" });
    await waitFor(() => !rt.isBusy && rt.getSnapshot().turns.length === 1, "idle interrupt turn completes");
    expect(rt.getSnapshot().turns[0]?.status).toBe("completed");

    // 2. Start a [SLOW] turn, queue a follow-up, then interrupt immediately
    expect((await postPrompt({ message: "first slow [SLOW]", clientRequestId: "int-slow" })).status).toBe(200);
    await waitFor(() => rt.getSnapshot().isStreaming, "slow run is streaming");

    const queuedRes = await postPrompt({
      message: "queued follow-up after immediate",
      streamingBehavior: "followUp",
      promotableFollowUp: true,
      clientRequestId: "int-queue"
    });
    expect(queuedRes.status).toBe(200);
    expect(await queuedRes.json()).toMatchObject({ disposition: "queued" });

    const immediateRes = await postPrompt({
      message: "urgent immediate override",
      streamingBehavior: "interrupt",
      promotableFollowUp: true,
      clientRequestId: "int-now"
    });
    expect(immediateRes.status).toBe(200);
    expect(await immediateRes.json()).toMatchObject({ disposition: "started" });

    // Wait for both the immediate prompt and the preserved queued follow-up to complete
    await waitFor(
      () => !rt.isBusy && rt.getSnapshot().turns.length === 4,
      "interrupted + immediate + queued follow-up turns settle"
    );

    const turns = rt.getSnapshot().turns;
    expect(turns[1]?.userMessage.text).toBe("first slow [SLOW]");
    expect(turns[1]?.status).toBe("interrupted");
    expect(turns[2]?.userMessage.text).toBe("urgent immediate override");
    expect(turns[2]?.status).toBe("completed");
    expect(turns[3]?.userMessage.text).toBe("queued follow-up after immediate");
    expect(turns[3]?.status).toBe("completed");

    // 3. Backward-compatible explicit API steer still works
    expect((await postPrompt({ message: "run [CONFIRM]", clientRequestId: "int-confirm" })).status).toBe(200);
    await waitFor(() => rt.waitingInput, "confirm dialog open");
    const steerRes = await postPrompt({
      message: "compat steer prompt",
      streamingBehavior: "steer",
      clientRequestId: "int-steer"
    });
    expect(steerRes.status).toBe(200);
    expect(await steerRes.json()).toMatchObject({ disposition: "queued" });
    expect(rt.getSnapshot().queue.steering).toEqual(["compat steer prompt"]);
    const dialogId = rt.getSnapshot().pendingDialogs[0]!.id;
    const dialogRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/extension-ui`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ dialogId, confirmed: true })
    });
    expect(dialogRes.status).toBe(200);
    await waitFor(() => !rt.isBusy && rt.getSnapshot().turns.length === 6, "compat steer completes");
    expect(rt.getSnapshot().turns[5]?.userMessage.text).toBe("compat steer prompt");
  });
});
