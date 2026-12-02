import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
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

describe("Streaming latency & long-output bounds benchmark", () => {
  it("measures server-to-WS-client event delivery latency separately from model work and bounds 12k-line tool output", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perf-"));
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
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const project = server.runtimes.registerProject(proj);
    const handoff = server.auth.mintHandoff(project.projectId);
    const ex = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ code: handoff.handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
    const { csrfToken } = (await ex.json()) as { csrfToken: string };

    const openRes = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url, Cookie: cookie, "x-pi-web-csrf": csrfToken },
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };
    const sessionKey = snapshot.sessionKey;
    const rt = server.runtimes.getRuntime(sessionKey)!;

    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
      headers: { Origin: server.url, Cookie: cookie }
    });
    cleanups.push(() => ws.close());

    await new Promise<void>((resolve) => {
      ws.on("message", (d) => {
        const msg = JSON.parse(d.toString()) as WsServerMessage;
        if (msg.type === "snapshot") resolve();
      });
    });

    // Measure pure pi-web broadcast -> WS client delivery latency over 300 delta events
    const latenciesMs: number[] = [];
    let sentAt = 0;
    let receivedCount = 0;
    const targetCount = 300;

    await new Promise<void>((resolve) => {
      ws.on("message", (d) => {
        const msg = JSON.parse(d.toString()) as WsServerMessage;
        if (msg.type === "turn_delta") {
          latenciesMs.push(performance.now() - sentAt);
          receivedCount++;
          if (receivedCount < targetCount) {
            sentAt = performance.now();
            rt.emit("broadcast", {
              type: "turn_delta",
              sessionKey,
              seq: 1000 + receivedCount,
              turnId: "turn-bench",
              field: "assistantText",
              delta: "token "
            });
          } else {
            resolve();
          }
        }
      });

      sentAt = performance.now();
      rt.emit("broadcast", {
        type: "turn_delta",
        sessionKey,
        seq: 1000,
        turnId: "turn-bench",
        field: "assistantText",
        delta: "token "
      });
    });

    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length * 0.5)]!;
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    const max = sorted[sorted.length - 1]!;
    console.log(
      `[pi-web-perf] WS delta overhead over ${targetCount} events: p50=${p50.toFixed(3)}ms, p95=${p95.toFixed(3)}ms, max=${max.toFixed(3)}ms`
    );

    expect(p95).toBeLessThan(15);

    // Also verify 12,000-line [LONG_TOOL] output is capped & sliceable
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url, Cookie: cookie, "x-pi-web-csrf": csrfToken },
      body: JSON.stringify({ message: "run [LONG_TOOL]", clientRequestId: "long-1" })
    });
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (!rt.isBusy && rt.getSnapshot().turns.length === 1 && rt.getSnapshot().turns[0]!.status === "completed") {
          clearInterval(iv);
          resolve();
        }
      }, 20);
    });

    const tc = rt.getSnapshot().turns[0]!.toolCalls[0]!;
    expect(tc.totalBytes).toBeGreaterThan(256 * 1024);
    expect(tc.bufferedBytes).toBe(256 * 1024);
    expect(tc.truncated).toBe(true);
    expect(tc.previewText.length).toBe(4096);
  });
});
