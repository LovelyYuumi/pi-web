import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { startPiWebServer } from "../../src/daemon.js";
import { COMPACTION_TIMEOUT_MS, PiRpcProcess } from "../../src/pi/rpc-process.js";
import { SessionRuntime } from "../../src/server/session-runtime.js";
import { SUBAGENT_PROTOCOL_PREFIX } from "../../extensions/multi-agent.mjs";
import type { SessionSnapshot, WsServerMessage } from "../../src/shared/types.js";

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

describe("Streaming, multi-tab sync, reconnect, crash recovery, and extension UI", () => {
  it("keeps the original prompt through preflight compaction and resumes the normal response timeout", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-compact-"));
    const gate = path.join(tmp, ".fake-hold-compaction");
    const runtime = new SessionRuntime({
      cwd: tmp, agentDir: tmp, sessionDir: path.join(tmp, "sessions"), piBin: FAKE_PI,
      offline: true, projectId: "fixture", projectName: "Fixture", sessionKey: "fixture:compact"
    });
    const send = PiRpcProcess.prototype.sendCommand;
    const spy = vi.spyOn(PiRpcProcess.prototype, "sendCommand").mockImplementation(function (this: PiRpcProcess, command, timeout) {
      return send.call(this, command, String(command.message).includes("[COMPACT_BEFORE_ACK]") ? 300 : timeout);
    });
    try {
      await runtime.ensureStarted();
      fs.writeFileSync(gate, "");
      const payload = {message:"[COMPACT_BEFORE_ACK] first",clientRequestId:"first"};
      const accepted = runtime.sendPrompt(payload);
      const duplicate = runtime.sendPrompt(payload);
      const results = Promise.allSettled([accepted, duplicate]);
      await waitFor(() => runtime.getSnapshot().isCompacting, "compaction started");
      await new Promise(resolve => setTimeout(resolve, 450));
      expect(runtime.getSnapshot()).toMatchObject({
        isCompacting:true, isStreaming:true, turns:[{status:"running",liveStatusText:"正在压缩上下文"}]
      });
      await expect(runtime.sendPrompt({...payload,clientRequestId:"retry"})).rejects.toThrow("正在压缩上下文");
      fs.unlinkSync(gate);
      expect(await results).toMatchObject([
        {status:"fulfilled",value:{disposition:"started"}},
        {status:"fulfilled",value:{disposition:"started",deduplicated:true}}
      ]);
      await waitFor(() => !runtime.isBusy, "original prompt settled");
      expect(runtime.getSnapshot()).toMatchObject({isCompacting:false,turns:[{status:"completed"}]});
      await expect(runtime.sendPrompt({message:"[COMPACT_BEFORE_ACK] [NO_PROMPT_ACK]"})).rejects.toThrow("prompt 超时");
      expect(runtime.getSnapshot().isCompacting).toBe(false);
    } finally {
      spy.mockRestore();
      fs.rmSync(gate,{force:true});
      await runtime.shutdown();
      fs.rmSync(tmp,{recursive:true,force:true});
    }
  });

  it("stops a queued prompt during preflight compaction without waiting for delivery", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-stop-compact-"));
    const gate = path.join(tmp, ".fake-hold-compaction");
    const runtime = new SessionRuntime({
      cwd: tmp, agentDir: tmp, sessionDir: path.join(tmp, "sessions"), piBin: FAKE_PI,
      offline: true, projectId: "fixture", projectName: "Fixture", sessionKey: "fixture:stop-compact"
    });
    try {
      fs.writeFileSync(gate, "");
      await runtime.sendPrompt({message:"first [CONFIRM]"});
      await waitFor(() => runtime.waitingInput, "first turn pending");
      for (const message of ["[COMPACT_BEFORE_ACK] second", "third"]) {
        expect(await runtime.sendPrompt({message, promotableFollowUp:true})).toMatchObject({disposition:"queued"});
      }
      runtime.respondExtensionDialog(runtime.getSnapshot().pendingDialogs[0]!.id, {confirmed:true});
      await waitFor(() => runtime.getSnapshot().isCompacting, "queued prompt compacting");
      const stop = runtime.abortAndClearQueue();
      await waitFor(() => !runtime.getSnapshot().isCompacting, "stop interrupts compaction", 2500);
      expect((await stop).followUp).toEqual(["third"]);
      await waitFor(() => !runtime.isBusy, "session idle after abort");
      expect(runtime.getSnapshot().turns.map(t => t.status)).toEqual(["completed", "interrupted"]);
    } finally {
      fs.rmSync(gate,{force:true});
      await runtime.shutdown();
      fs.rmSync(tmp,{recursive:true,force:true});
    }
  });

  it("uses the 10-minute compaction timeout, aborts Pi cleanly on timeout, and immediately unlocks prompts", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-manual-compact-timeout-"));
    const gate = path.join(tmp, ".fake-hold-compaction");
    const runtime = new SessionRuntime({
      cwd: tmp, agentDir: tmp, sessionDir: path.join(tmp, "sessions"), piBin: FAKE_PI,
      offline: true, projectId: "fixture", projectName: "Fixture", sessionKey: "fixture:manual-compact-timeout"
    });
    const observedTimeouts: number[] = [];
    const origSend = PiRpcProcess.prototype.sendCommand;
    const spy = vi.spyOn(PiRpcProcess.prototype, "sendCommand").mockImplementation(function (this: PiRpcProcess, command, timeout) {
      if (command.type === "compact") {
        if (typeof timeout === "number") observedTimeouts.push(timeout);
        return origSend.call(this, command, 250);
      }
      return origSend.call(this, command, timeout);
    });
    try {
      await runtime.ensureStarted();
      fs.writeFileSync(gate, "");
      const pendingCompact = runtime.compact();
      await waitFor(() => runtime.getSnapshot().isCompacting, "manual compaction started");
      // Concurrent trigger while compacting must fail fast without disturbing the active run.
      await expect(runtime.compact()).rejects.toThrow("正在压缩上下文，请勿重复触发。");
      await expect(pendingCompact).rejects.toThrow("上下文压缩超时，已自动中止本次压缩，请稍后重试。");
      expect(observedTimeouts).toEqual([COMPACTION_TIMEOUT_MS]);
      expect(runtime.getSnapshot().isCompacting).toBe(false);
      // Because Pi's hung compaction was actively aborted, a follow-up prompt succeeds immediately.
      const res = await runtime.sendPrompt({ message: "after-timeout-prompt" });
      expect(res.disposition).toBe("started");
      await waitFor(() => !runtime.isBusy, "prompt settled after aborted compact");
      expect(runtime.getSnapshot().turns.at(-1)?.status).toBe("completed");
    } finally {
      spy.mockRestore();
      fs.rmSync(gate, { force: true });
      await runtime.shutdown();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cancels manual compaction via Stop and reconciles authoritative Pi state if timeout abort fails", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-manual-compact-cancel-"));
    const gate = path.join(tmp, ".fake-hold-compaction");
    const runtime = new SessionRuntime({
      cwd: tmp, agentDir: tmp, sessionDir: path.join(tmp, "sessions"), piBin: FAKE_PI,
      offline: true, projectId: "fixture", projectName: "Fixture", sessionKey: "fixture:manual-compact-cancel"
    });
    const origSend = PiRpcProcess.prototype.sendCommand;
    let failAbortOnce = false;
    const spy = vi.spyOn(PiRpcProcess.prototype, "sendCommand").mockImplementation(function (this: PiRpcProcess, command, timeout) {
      if (command.type === "compact" && failAbortOnce) {
        return origSend.call(this, command, 250);
      }
      if (command.type === "abort" && failAbortOnce) {
        failAbortOnce = false;
        return Promise.reject(new Error("simulated abort transport failure"));
      }
      return origSend.call(this, command, timeout);
    });
    try {
      await runtime.ensureStarted();
      // 1) User clicks Stop while manual compaction is in progress.
      fs.writeFileSync(gate, "");
      const manualCompact = runtime.compact();
      await waitFor(() => runtime.getSnapshot().isCompacting, "manual compaction started for stop");
      await runtime.abortAndClearQueue();
      await expect(manualCompact).rejects.toThrow("已取消上下文压缩");
      expect(runtime.getSnapshot().isCompacting).toBe(false);

      // 2) If compact times out and abort fails while Pi is still compacting, state stays truthful
      //    (isCompacting === true) until Pi finishes and emits compaction_end.
      failAbortOnce = true;
      const hungCompact = runtime.compact();
      await waitFor(() => runtime.getSnapshot().isCompacting, "hung compaction started");
      await expect(hungCompact).rejects.toThrow("上下文压缩超时，但后台压缩仍在结束中，请稍候或点击停止。");
      expect(runtime.getSnapshot().isCompacting).toBe(true);
      await expect(runtime.sendPrompt({ message: "blocked-while-still-compacting" })).rejects.toThrow("正在压缩上下文");
      fs.unlinkSync(gate);
      await waitFor(() => !runtime.getSnapshot().isCompacting, "background compaction finished");
      const res = await runtime.sendPrompt({ message: "after-background-compact" });
      expect(res.disposition).toBe("started");
      await waitFor(() => !runtime.isBusy, "prompt settled after background compact");
      expect(runtime.getSnapshot().turns.at(-1)?.status).toBe("completed");
    } finally {
      spy.mockRestore();
      fs.rmSync(gate, { force: true });
      await runtime.shutdown();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("cancels the old parent’s subagent and waits for its exit before recovering", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-subagent-recover-"));
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(agentDir);
    const runtime = new SessionRuntime({
      cwd: tmp, agentDir, sessionDir: path.join(tmp, "sessions"), piBin: FAKE_PI,
      offline: true, projectId: "fixture", projectName: "Fixture", sessionKey: "fixture:recover"
    });
    const processes: PiRpcProcess[] = [];
    const { start, shutdown, sendCommand } = PiRpcProcess.prototype;
    const starts = vi.spyOn(PiRpcProcess.prototype, "start").mockImplementation(function (this: PiRpcProcess) {
      processes.push(this);
      return start.call(this);
    });
    const sends = vi.spyOn(PiRpcProcess.prototype, "sendCommand").mockImplementation(function (this: PiRpcProcess, command, timeout) {
      // Leave the test child idle in RPC until its parent requests cleanup.
      if (this === processes[1] && command.type === "prompt") return Promise.resolve(undefined);
      return sendCommand.call(this, command, timeout);
    });
    let releaseShutdown!: () => void;
    const blockedShutdown = new Promise<void>((resolve) => { releaseShutdown = resolve; });
    let childShuttingDown = false;
    const shutdowns = vi.spyOn(PiRpcProcess.prototype, "shutdown").mockImplementation(async function (this: PiRpcProcess, graceMs) {
      if (this === processes[1]) {
        childShuttingDown = true;
        await blockedShutdown;
      }
      await shutdown.call(this, graceMs);
    });
    const messages: WsServerMessage[] = [];
    runtime.on("broadcast", (message) => messages.push(message));
    try {
      await runtime.ensureStarted();
      const parent = processes[0]!;
      parent.emit("extension_ui_request", {
        id: "fixture-dispatch", method: "input",
        placeholder: SUBAGENT_PROTOCOL_PREFIX + JSON.stringify({ tasks: [{ role: "researcher", task: "Review fixture" }] })
      });
      await waitFor(() => Boolean(processes[1]?.pid), "subagent is running");
      const child = processes[1]!;
      expect(runtime.isBusy).toBe(true);

      process.kill(parent.pid!, "SIGKILL");
      await waitFor(() => runtime.currentProcessState === "crashed", "parent crashed");
      const recovering = runtime.recover();
      try {
        await waitFor(() => childShuttingDown, "child shutdown requested");
        expect(processes).toHaveLength(2);
        expect(child.isAlive).toBe(true);
      } finally {
        releaseShutdown();
        await recovering;
      }
      expect(child.isAlive).toBe(false);
      expect(processes).toHaveLength(3);
      expect(runtime.currentProcessState).toBe("ready");
      expect(messages.filter((message) => message.type === "subagent_update" && message.run.status === "cancelled")).toHaveLength(1);
    } finally {
      releaseShutdown();
      await runtime.shutdown();
      starts.mockRestore();
      sends.mockRestore();
      shutdowns.mockRestore();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports two tabs observing one process, idempotent prompts, model switch, /fast, dialogs, abort queue restore, and crash recovery", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-stream-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify({
      providers: { "qoder-acp": { models: [{ id: "fixture-qoder" }] } }
    }));
    fs.mkdirSync(path.join(agentDir, "pi-studio"), { recursive: true });
    // This test exercises ACP's independent approval workflow after explicit opt-in.
    fs.writeFileSync(path.join(agentDir, "pi-studio", "permissions.json"), '{"defaultMode":"standard"}');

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
    expect(openRes.status).toBe(200);
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };
    const sessionKey = snapshot.sessionKey;
    const sessionUrl = `${server.url}/api/sessions/${encodeURIComponent(sessionKey)}`;
    const post = (action: string, body = {}) => fetch(`${sessionUrl}/${action}`, {
      method: "POST", headers: client.headers, body: JSON.stringify(body)
    });

    const connectTab = (key = sessionKey) =>
      new Promise<{ ws: WebSocket; msgs: WsServerMessage[] }>((resolve) => {
        const msgs: WsServerMessage[] = [];
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(key)}`, {
          headers: { Origin: server.url, Cookie: client.cookie }
        });
        ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
        ws.on("open", () => resolve({ ws, msgs }));
      });

    const tab1 = await connectTab();
    const tab2 = await connectTab();
    const otherSession = await server.runtimes.createDraftSession(project.projectId);
    const sidebarTab = await connectTab(otherSession.sessionKey);
    cleanups.push(() => {
      tab1.ws.close();
      tab2.ws.close();
      sidebarTab.ws.close();
    });

    const nativeModel = snapshot.model!;
    expect((await post("model", { provider: "qoder-acp", modelId: "fixture-qoder" })).status).toBe(200);
    for (const autoApprove of [true, false]) {
      expect((await post("acp-approval", { provider: "qoder-acp", autoApprove })).status).toBe(200);
      for (const tab of [tab1, tab2]) {
        await waitFor(() => tab.msgs.some((msg) => msg.type === "state_patch" && msg.sessionKey === sessionKey &&
          msg.patch.acpSessionAutoApprove?.includes("qoder-acp") === autoApprove), "ACP approval sync");
      }
    }
    expect(sidebarTab.msgs.some((msg) => msg.type === "state_patch" && msg.patch.acpSessionAutoApprove !== undefined)).toBe(false);
    expect(otherSession.getSnapshot().acpSessionAutoApprove).toEqual([]);
    expect((await post("model", { provider: nativeModel.provider, modelId: nativeModel.id })).status).toBe(200);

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
    await waitFor(
      () => !rt.isBusy && rt.getSnapshot().turns[0]?.status === "completed",
      "initial turn completion"
    );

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
    await waitFor(
      () => tab1Reconnect.msgs.some((m) => m.type === "snapshot"),
      "tab1 reconnect snapshot"
    );
    const snapMsg = tab1Reconnect.msgs.find((m) => m.type === "snapshot") as Extract<WsServerMessage, { type: "snapshot" }>;
    expect(snapMsg.snapshot.turns).toHaveLength(1);

    // 3. Extension /fast command (disposition: "handled") completes immediately
    const fastRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "/fast", clientRequestId: "fast-1" })
    });
    expect(fastRes.status).toBe(200);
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
      const res = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ message: promptMsg, clientRequestId })
      });
      expect(res.status).toBe(200);
      await waitFor(
        () => rt.getSnapshot().pendingDialogs.length === 1,
        `pending dialog for ${expectedMethod}`
      );
      const dialog = rt.getSnapshot().pendingDialogs[0]!;
      expect(dialog.method).toBe(expectedMethod);
      await waitFor(() => sidebarTab.msgs.some(msg => msg.type === "session_status"
        && msg.sessionKey === sessionKey && msg.activeStatus === "waiting_input"), "background sidebar waits for input");
      expect((await post("unload")).status).toBe(409);
      const uiResp = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/extension-ui`, {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ dialogId: dialog.id, ...reply })
      });
      expect(uiResp.status).toBe(200);
      await waitFor(() => !rt.isBusy, `dialog turn idle (${expectedMethod})`);
    };

    await runDialogTurn("run [CONFIRM]", "confirm-1", "confirm", { confirmed: true });
    await runDialogTurn("run [SELECT]", "select-1", "select", { value: "方案 B" });
    await runDialogTurn("run [INPUT]", "input-1", "input", { value: "v2.0.0" });
    await runDialogTurn("run [EDITOR]", "editor-1", "editor", { value: "修改后摘要" });

    // Unknown custom UI does NOT hang session
    const unkRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "run [UNKNOWN_UI]", clientRequestId: "unk-1" })
    });
    expect(unkRes.status).toBe(200);
    await waitFor(() => !rt.isBusy, "unknown UI turn idle");
    expect(rt.getSnapshot().notifications.some((n) => n.message.includes("custom_tui_modal"))).toBe(true);

    // A queued duplicate can be steered by ID with its image, leaving the other entry in place.
    expect((await post("prompt", { message: "run [CONFIRM]" })).status).toBe(200);
    await waitFor(() => rt.waitingInput, "confirm before steering");
    const queuedPrompt = { message: "identical follow-up", streamingBehavior: "followUp", promotableFollowUp: true };
    const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBf0AAAAASUVORK5CYII=" };
    expect(await (await post("prompt", queuedPrompt)).json()).toMatchObject({ disposition: "queued" });
    expect(await (await post("prompt", { ...queuedPrompt, images: [image] })).json()).toMatchObject({ disposition: "queued" });
    const [, id] = rt.getSnapshot().queue.followUpIds!;
    const promotions = await Promise.all([post("promote-follow-up", { id }), post("promote-follow-up", { id })]);
    expect(promotions.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(rt.getSnapshot().queue.followUp).toEqual([queuedPrompt.message]);
    expect(rt.getSnapshot().queue.steering).toEqual([queuedPrompt.message]);
    expect((await post("extension-ui", { dialogId: rt.getSnapshot().pendingDialogs[0]!.id, confirmed: true })).status).toBe(200);
    await waitFor(() => !rt.isBusy, "steered prompt and pending follow-up finished");
    const latest = rt.getSnapshot().turns.slice(-2).map((turn) => turn.userMessage);
    expect(latest.map((message) => message.text)).toEqual([queuedPrompt.message, queuedPrompt.message]);
    expect(latest[0]?.images).toEqual([image]);
    expect(latest[1]?.images ?? []).toEqual([]);

    // A failed entry keeps its attachments, while the following entry can complete.
    expect((await post("prompt", { message: "run [CONFIRM]" })).status).toBe(200);
    await waitFor(() => rt.waitingInput, "confirm before a delivery failure");
    expect((await post("prompt", { ...queuedPrompt, message: "failed [REJECT_PROMPT]", images: [image] })).status).toBe(200);
    expect((await post("prompt", { ...queuedPrompt, message: "run the next follow-up" })).status).toBe(200);
    expect((await post("extension-ui", { dialogId: rt.getSnapshot().pendingDialogs[0]!.id, confirmed: true })).status).toBe(200);
    await waitFor(() => !rt.getSnapshot().isStreaming && rt.getSnapshot().turns.at(-1)?.userMessage.text === "run the next follow-up",
      "the next item finishes despite a failed follow-up");
    expect(rt.getSnapshot().queue.failedFollowUpIds).toEqual(rt.getSnapshot().queue.followUpIds);
    const returned = await (await post("abort")).json();
    expect(returned.cleared).toEqual({ steering: [], followUp: ["failed [REJECT_PROMPT]"], images: [image] });

    // If Pi settles during promotion preflight, automatic dispatch keeps the original order.
    expect((await post("prompt", { message: "run [CONFIRM]" })).status).toBe(200);
    await waitFor(() => rt.waitingInput, "confirm during promotion");
    expect((await post("prompt", { ...queuedPrompt, message: "first in line" })).status).toBe(200);
    expect((await post("prompt", { ...queuedPrompt, message: "second in line" })).status).toBe(200);
    const send = PiRpcProcess.prototype.sendCommand;
    let releaseState!: () => void;
    let enteredPreflight!: () => void;
    const holdState = new Promise<void>((resolve) => { releaseState = resolve; });
    const inPreflight = new Promise<void>((resolve) => { enteredPreflight = resolve; });
    const spy = vi.spyOn(PiRpcProcess.prototype, "sendCommand").mockImplementationOnce(async function (this: PiRpcProcess, command, timeoutMs) {
      expect(command.type).toBe("get_state");
      enteredPreflight();
      await holdState;
      return send.call(this, command, timeoutMs);
    });
    try {
      const promote = post("promote-follow-up", { id: rt.getSnapshot().queue.followUpIds![1] });
      await inPreflight;
      expect((await post("extension-ui", { dialogId: rt.getSnapshot().pendingDialogs[0]!.id, confirmed: true })).status).toBe(200);
      await waitFor(() => !rt.getSnapshot().isStreaming, "original turn has settled");
      releaseState();
      expect((await promote).status).toBe(409);
      await waitFor(() => !rt.isBusy, "original FIFO completes");
      expect(rt.getSnapshot().turns.slice(-2).map((turn) => turn.userMessage.text)).toEqual(["first in line", "second in line"]);
    } finally {
      releaseState();
      spy.mockRestore();
    }

    // 6. Mid-run followUp queue + abort clears queue & returns text for editor restore
    const slowRes1 = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "slow task [SLOW]", clientRequestId: "slow-1" })
    });
    expect(slowRes1.status).toBe(200);
    const slowRes2 = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "queued follow-up", streamingBehavior: "followUp", clientRequestId: "slow-2" })
    });
    expect(slowRes2.status).toBe(200);
    const abortRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/abort`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    expect(abortRes.status).toBe(200);
    const abortJson = (await abortRes.json()) as { cleared: { followUp: string[] } };
    expect(abortJson.cleared.followUp).toEqual(["queued follow-up"]);

    // 7. Acknowledge the prompt before allowing Pi to crash mid-turn.
    const crashPrompt = "trigger [CRASH]";
    const crashRes = await post("prompt", { message: crashPrompt, clientRequestId: "crash-1" });
    expect(crashRes.status, crashRes.ok ? undefined : await crashRes.text()).toBe(200);
    expect(await crashRes.json()).toMatchObject({ disposition: "started" });
    const crashDialog = () => rt.getSnapshot().pendingDialogs.find((dialog) => dialog.title === "Crash fixture");
    await waitFor(() => Boolean(crashDialog()) || rt.currentProcessState === "crashed", "crash fixture gate");
    expect(crashDialog(), "fixture exited before confirmation").toBeDefined();
    expect((await post("extension-ui", { dialogId: crashDialog()!.id, confirmed: true })).status).toBe(200);
    await waitFor(() => rt.currentProcessState === "crashed", "crashed state after [CRASH]");
    expect(rt.getSnapshot().statusLabel).toBe("已中断");
    expect(rt.getSnapshot().turns.at(-1)).toMatchObject({ status: "interrupted", userMessage: { text: crashPrompt } });
    expect(server.runtimes.listSessionsForProject(project.projectId)).toContainEqual(expect.objectContaining({
      filePath: rt.currentSessionFile, isActiveInWeb: true, isLoaded: false, canUnload: false
    }));

    const recRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(sessionKey)}/recover`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    expect(recRes.status).toBe(200);
    const recJson = (await recRes.json()) as { snapshot: SessionSnapshot };
    expect(recJson.snapshot.processState).toBe("ready");
    expect(recJson.snapshot.turns.length).toBeGreaterThanOrEqual(2);

    const historyPath = recJson.snapshot.sessionFile!;
    const history = fs.readFileSync(historyPath, "utf8");
    const listChat = () => server.runtimes.listSessionsForProject(project.projectId)
      .find(session => session.sessionId === recJson.snapshot.sessionId);
    expect(listChat()).toMatchObject({ filePath: historyPath, isLoaded: true, canUnload: true });
    const beforeUnload = sidebarTab.msgs.length;
    expect((await post("unload")).status).toBe(200);
    expect(listChat()).toMatchObject({ isActiveInWeb: false, isLoaded: false, canUnload: false });
    await waitFor(() => sidebarTab.msgs.slice(beforeUnload).some(m => m.type === "session_status"
      && m.sessionKey === sessionKey && m.sessionFile === historyPath && m.isLoaded === false && m.canUnload === false),
    "sidebar receives unloaded status");
    expect(fs.readFileSync(historyPath, "utf8")).toBe(history);
    expect(server.runtimes.getActiveSummaries()).not.toContainEqual(expect.objectContaining({ sessionKey }));
    const resynced = await connectTab();
    cleanups.push(() => { resynced.ws.close(); });
    await waitFor(() => resynced.msgs.some(m => m.type === "snapshot" && m.snapshot.processState === "reclaimed"), "unloaded tab snapshot");
    const beforeLoad = sidebarTab.msgs.length;
    const resumed = await fetch(`${server.url}/api/projects/${project.projectId}/sessions/resume`, {
      method: "POST", headers: client.headers, body: JSON.stringify({ sessionId: recJson.snapshot.sessionId })
    });
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ snapshot: { sessionKey, processState: "ready" } });
    expect(listChat()).toMatchObject({ isLoaded: true, canUnload: true });
    await waitFor(() => sidebarTab.msgs.slice(beforeLoad).some(m => m.type === "session_status"
      && m.sessionKey === sessionKey && m.sessionFile === historyPath && m.isLoaded === true && m.canUnload === true),
    "sidebar receives loaded status");
    expect((await post("prompt", { message: "continue after unloading" })).status).toBe(200);
    await waitFor(() => !rt.isBusy, "resumed turn is idle");
    expect(rt.getSnapshot().sessionFile).toBe(historyPath);
    expect(rt.getSnapshot().turns.at(-1)?.userMessage.text).toBe("continue after unloading");
  });
});
