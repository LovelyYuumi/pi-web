import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_COMMAND, PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import { STAGE_SKILLS_COMMAND } from "../../extensions/multi-skill.mjs";
import { SessionRuntime } from "../../src/server/session-runtime.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function createRuntimeFixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-sr-bridge-"));
  const agentDir = path.join(cwd, ".agent");
  fs.mkdirSync(agentDir, { recursive: true });
  cleanups.push(() => fs.rmSync(cwd, { recursive: true, force: true }));

  const runtime = new SessionRuntime({
    sessionKey: "proj:draft-1",
    projectId: "proj",
    projectName: "demo",
    cwd,
    piBin: "fake-pi",
    agentDir,
    offline: true,
    isDraft: true
  });

  const sentCommands: Array<Record<string, unknown>> = [];
  const fakeRpc = {
    isAlive: true,
    sendCommand: vi.fn(async (cmd: Record<string, unknown>) => {
      sentCommands.push(cmd);
      return { disposition: "started" };
    }),
    sendExtensionUIResponse: vi.fn()
  };

  const r = runtime as any;
  r.rpc = fakeRpc;
  r.processState = "ready";
  r.model = { provider: "openai-codex", id: "gpt-5.4", name: "GPT-5.4" };
  r.commands = [
    { name: "skill:review", source: "skill" },
    { name: "skill:draft", source: "skill" },
    { name: PERMISSION_COMMAND, source: "extension" },
    { name: "agent", source: "extension" },
    { name: "goal", source: "extension" },
    { name: "review", source: "extension" }
  ];
  r.extensionStatuses[PERMISSION_STATUS_KEY] = JSON.stringify({
    baseMode: "standard",
    explicitMode: false,
    effectiveReadOnly: false,
    locks: [],
    forced: false,
    sessionRuleCount: 0
  });
  r.defaultPermissionMode = "standard";
  r.processPermissionMode = "standard";

  return { runtime, r, fakeRpc, sentCommands, cwd };
}

describe("SessionRuntime critical dispatch bridges", () => {
  it("forwards per-task timeoutMinutes through handleSubagentDispatchRequest", async () => {
    const { r } = createRuntimeFixture();
    const dispatchSpy = vi.spyOn(r.subagents, "dispatchBatch").mockResolvedValue({ batchId: "b1", runs: [] });

    r.handleSubagentDispatchRequest("req-1", [
      { role: "coder", task: "fast patch", timeoutMinutes: 2 },
      { role: "reviewer", task: "deep audit", timeoutMinutes: 45 }
    ]);
    await Promise.resolve();

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    const callArg = dispatchSpy.mock.calls[0]![0] as { tasks: Array<{ role: string; timeoutMinutes?: number }> };
    expect(callArg.tasks[0]?.timeoutMinutes).toBe(2);
    expect(callArg.tasks[1]?.timeoutMinutes).toBe(45);
  });

  it("parses workflow commands separately from selected skills, ignores prose mentions, queues busy workflows, and stages+cancels cleanly", async () => {
    const { runtime, r, sentCommands } = createRuntimeFixture();

    // 1. /agent + /skill:review: role & task remain uncorrupted, skill is staged before dispatch & cancelled in finally
    await runtime.sendPrompt({ message: "/agent /skill:review reviewer check auth middleware" });
    expect(sentCommands).toHaveLength(3);
    const stageCmd = JSON.parse(String(sentCommands[0]?.message).slice(`/${STAGE_SKILLS_COMMAND} `.length));
    expect(stageCmd).toMatchObject({ action: "stage", skills: ["review"] });
    expect(sentCommands[1]).toEqual({ type: "prompt", message: "/agent reviewer check auth middleware" });
    const cancelCmd = JSON.parse(String(sentCommands[2]?.message).slice(`/${STAGE_SKILLS_COMMAND} `.length));
    expect(cancelCmd).toEqual({ action: "cancel", id: stageCmd.id });

    // 1b. While streaming, another workflow command (/review) MUST queue cleanly in Pi Studio's
    // post-settle queue instead of bypassing before_agent_start/read-only locks via native followUp.
    sentCommands.length = 0;
    const queuedRes = await runtime.sendPrompt({ message: "/review --base main check busy queue" });
    expect(queuedRes.disposition).toBe("queued");
    expect(sentCommands).toHaveLength(0);
    r.followUps.clear();
    r.isStreaming = false;

    // 2. /goal + /skill:draft stop: parsed as stop (non-LLM), does NOT start a goal or stage skills
    sentCommands.length = 0;
    await runtime.sendPrompt({ message: "/goal /skill:draft stop" });
    expect(sentCommands).toEqual([{ type: "prompt", message: "/goal stop" }]);
    r.isStreaming = false;

    // 3. /review --base main prose mentioning /skill:draft: does NOT activate or delete the prose mention
    sentCommands.length = 0;
    await runtime.sendPrompt({ message: "/review --base main document that /skill:draft is deprecated" });
    expect(sentCommands).toHaveLength(1);
    expect(sentCommands[0]).toMatchObject({
      type: "prompt",
      message: "/review --base main document that /skill:draft is deprecated"
    });
    r.isStreaming = false;

    // 4. /review + /skill:review --session: prepares session review bundle AND stages skill
    sentCommands.length = 0;
    await runtime.sendPrompt({ message: "/review /skill:review --session focus security" });
    const reviewStage = JSON.parse(String(sentCommands[0]?.message).slice(`/${STAGE_SKILLS_COMMAND} `.length));
    expect(reviewStage).toMatchObject({ action: "stage", skills: ["review"] });
    expect(String(sentCommands[1]?.message)).toMatch(/^\/review --session --bundle-file ".*" focus security$/);
  });

  it("blocks prompt dispatch even after /permission status or an in-flight stricter default change", async () => {
    const { runtime, fakeRpc } = createRuntimeFixture();
    fakeRpc.sendCommand.mockImplementation(async (cmd: Record<string, unknown>) => {
      if (cmd.message === `/${PERMISSION_COMMAND} _sync-default`) {
        throw new Error("rpc timeout");
      }
      if (cmd.message === "/permission status") {
        return { disposition: "handled" };
      }
      return { disposition: "started" };
    });

    await expect(runtime.syncDefaultPermissionMode("read-only")).rejects.toThrow("rpc timeout");

    // Even before sending, permission state already reflects the stricter pending default (protects ACP gates).
    expect(runtime.getPermissionState().baseMode).toBe("read-only");
    expect(runtime.getPermissionState().effectiveReadOnly).toBe(true);

    // Running `/permission status` creates a local command card, which must NOT bypass the fail-closed guard.
    await runtime.sendPrompt({ message: "/permission status" });
    await expect(runtime.sendPrompt({ message: "delete files" })).rejects.toThrow("会话默认权限同步失败");
    // Tab-separated `/permission\tstatus` is NOT a valid Pi slash command and must also be blocked.
    await expect(runtime.sendPrompt({ message: "/permission\tstatus" })).rejects.toThrow("会话默认权限同步失败");

    // Newer restrictive setting arriving while first prompt is in-flight must also fail closed instead of clearing pending sync.
    const f2 = createRuntimeFixture();
    let releaseFirstSync!: () => void;
    let firstSyncBlocked = true;
    f2.fakeRpc.sendCommand.mockImplementation(async (cmd: Record<string, unknown>) => {
      if (cmd.message === `/${PERMISSION_COMMAND} _sync-default`) {
        if (firstSyncBlocked) {
          firstSyncBlocked = false;
          await new Promise<void>((resolve) => {
            releaseFirstSync = resolve;
          });
        }
        throw new Error("sync failed");
      }
      return { disposition: "started" };
    });
    const firstSync = f2.runtime.syncDefaultPermissionMode("ask-risky").catch(() => {});
    const promptAttempt = f2.runtime.sendPrompt({ message: "rm -rf /tmp/demo" });
    // Stricter default arrives while promptAttempt is waiting on the first sync
    await f2.runtime.syncDefaultPermissionMode("read-only");
    releaseFirstSync();
    await firstSync;
    await expect(promptAttempt).rejects.toThrow("会话默认权限同步失败");
  });
});
