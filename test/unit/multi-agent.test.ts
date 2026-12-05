import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAgentInvocation, teamCommandPrompt } from "../../src/shared/prompt-invocations.js";
import { MAX_CONCURRENT_SUBAGENTS, SubagentManager } from "../../src/server/subagent-manager.js";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";
import { parseSubagentProtocol } from "../../extensions/multi-agent.mjs";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

class FakeSubagentRpc extends EventEmitter {
  readonly opts: any;
  alive = true;
  private aborted = false;

  constructor(opts: any) {
    super();
    this.opts = opts;
    FakeSubagentRpc.instances.push(this);
  }

  static instances: FakeSubagentRpc[] = [];
  static activeCount = 0;
  static peakActive = 0;
  static holdUntilCancel = false;

  get isAlive() {
    return this.alive;
  }

  async start() {
    FakeSubagentRpc.activeCount++;
    if (FakeSubagentRpc.activeCount > FakeSubagentRpc.peakActive) {
      FakeSubagentRpc.peakActive = FakeSubagentRpc.activeCount;
    }
  }

  async sendCommand(cmd: any) {
    if (cmd.type === "abort") {
      this.aborted = true;
      this.emit("event", { type: "agent_settled", aborted: true, messages: [] });
      return { success: true };
    }
    if (cmd.type === "prompt") {
      if (FakeSubagentRpc.holdUntilCancel) {
        this.emit("event", {
          type: "tool_execution_start",
          toolCallId: "tc1",
          toolName: "read",
          args: { path: "README.md" }
        });
        // Wait until aborted/shutdown
        await new Promise<void>((resolve) => {
          const check = setInterval(() => {
            if (!this.alive || this.aborted) {
              clearInterval(check);
              resolve();
            }
          }, 15);
        });
        return { success: true };
      }

      setTimeout(() => {
        if (!this.alive || this.aborted) return;
        this.emit("event", {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: `done:${cmd.message}` }
        });
        this.emit("event", {
          type: "agent_settled",
          aborted: false,
          messages: [{ role: "assistant", content: [{ type: "text", text: `done:${cmd.message}` }] }]
        });
      }, 25);
    }
    return { success: true };
  }

  async shutdown() {
    if (this.alive) {
      this.alive = false;
      FakeSubagentRpc.activeCount = Math.max(0, FakeSubagentRpc.activeCount - 1);
    }
  }
}

describe("Multi-agent prompts, protocol, SubagentManager & TurnAggregator", () => {
  it("parses /agent, /team, and extension subagent protocol payloads safely", () => {
    expect(parseAgentInvocation("/agent researcher check src/auth.ts")).toEqual({
      role: "researcher",
      task: "check src/auth.ts"
    });
    expect(parseAgentInvocation("hello world")).toBeUndefined();
    expect(teamCommandPrompt("/team inspect UI and API")).toBe("inspect UI and API");

    const parsed = parseSubagentProtocol(
      '__PI_STUDIO_SUBAGENT_V1__:{"tasks":[{"role":"coder","task":"fix bug","thinking":"HIGH"}]}'
    );
    expect(parsed).toEqual({
      tasks: [{ role: "coder", task: "fix bug", thinking: "high" }]
    });
    expect(parseSubagentProtocol("other prompt")).toBeNull();
  });

  it("caps parallel subagents at 4, sets non-recursive env, passes role flags, and supports cancellation", async () => {
    FakeSubagentRpc.instances = [];
    FakeSubagentRpc.activeCount = 0;
    FakeSubagentRpc.peakActive = 0;
    FakeSubagentRpc.holdUntilCancel = false;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-sub-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const mgr = new SubagentManager({ rpcFactory: (opts) => new FakeSubagentRpc(opts) as any });
    const updates: any[] = [];
    const batch = await mgr.dispatchBatch({
      sessionKey: "s1",
      turnId: "t1",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      tasks: Array.from({ length: 6 }, (_, i) => ({
        role: "researcher",
        task: `task-${i + 1}`,
        ...(i === 0 ? { model: "openai/gpt-5", thinking: "low" as const } : {})
      })),
      onUpdate: (s) => updates.push(s)
    });

    expect(FakeSubagentRpc.peakActive).toBeLessThanOrEqual(MAX_CONCURRENT_SUBAGENTS);
    expect(batch.runs).toHaveLength(6);
    expect(batch.runs.every((r) => r.summary.status === "completed")).toBe(true);
    expect(FakeSubagentRpc.instances[0]!.opts.extraArgs).toContain("--no-session");
    expect(FakeSubagentRpc.instances[0]!.opts.extraArgs).toContain("read,grep,find,ls");
    expect(FakeSubagentRpc.instances[0]!.opts.extraArgs).toContain("openai/gpt-5");
    expect(FakeSubagentRpc.instances[0]!.opts.extraArgs).toContain("low");
    expect(FakeSubagentRpc.instances[0]!.opts.extraEnv?.PI_STUDIO_IS_SUBAGENT).toBe("1");
    expect(FakeSubagentRpc.instances[0]!.opts.extraEnv?.PI_STUDIO_SUBAGENT).toBeUndefined();
    expect(updates.length).toBeGreaterThan(6);

    // Cancellation path
    FakeSubagentRpc.holdUntilCancel = true;
    const cancelUpdates: string[] = [];
    const dispatchPromise = mgr.dispatchBatch({
      sessionKey: "s2",
      turnId: "t2",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      tasks: [{ role: "coder", task: "long running task" }],
      onUpdate: (s) => cancelUpdates.push(`${s.runId}:${s.status}`)
    });

    await new Promise((r) => setTimeout(r, 30));
    const running = mgr.listSessionRuns("s2");
    expect(running).toHaveLength(1);
    const cancelled = await mgr.cancelRun("s2", running[0]!.runId);
    expect(cancelled).toBe(true);
    const res = await dispatchPromise;
    expect(res.runs[0]!.summary.status).toBe("cancelled");
  });

  it("restores subagentRuns from historical JSONL toolResult details", () => {
    const agg = new TurnAggregator();
    agg.loadFromAgentMessages([
      {
        role: "user",
        timestamp: 1000,
        content: "/team audit modules"
      },
      {
        role: "assistant",
        timestamp: 1100,
        content: [{ type: "toolCall", id: "tc-sub-1", name: "run_subagents", arguments: { tasks: [] } }]
      },
      {
        role: "toolResult",
        timestamp: 1200,
        toolCallId: "tc-sub-1",
        toolName: "run_subagents",
        isError: false,
        content: [{ type: "text", text: "summary" }],
        details: {
          runs: [
            {
              runId: "r-abc",
              batchId: "b-1",
              role: "researcher",
              task: "inspect store",
              tools: ["read", "grep"],
              status: "completed",
              startedAt: 1050,
              endedAt: 1190,
              toolCount: 2,
              outputPreview: "Looks solid"
            }
          ]
        }
      }
    ]);
    const turns = agg.getTurns();

    expect(turns).toHaveLength(1);
    expect(turns[0]!.subagentRuns).toHaveLength(1);
    expect(turns[0]!.subagentRuns![0]).toMatchObject({
      runId: "r-abc",
      role: "researcher",
      status: "completed",
      toolCount: 2,
      outputPreview: "Looks solid"
    });
  });
});
