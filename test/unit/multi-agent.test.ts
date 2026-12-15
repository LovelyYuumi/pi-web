import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAgentInvocation, teamCommandPrompt } from "../../src/shared/prompt-invocations.js";
import {
  MAX_CONCURRENT_SUBAGENTS,
  SubagentManager,
  extractSafeSubagentToolTarget,
  sanitizeRestoredSubagentError,
  sanitizeSubagentProviderError,
  sanitizeSubagentToolTarget,
  summarizeSubagentOutput
} from "../../src/server/subagent-manager.js";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";
import { parseSubagentProtocol } from "../../extensions/multi-agent.mjs";
import { groupSubagentBatches } from "../../web/src/components/SubagentRuns.js";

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

  it("rejects invalid prerequisite graphs instead of dropping or renumbering tasks", () => {
    const spec = {role:"researcher",task:"inspect"};
    const parse = (tasks:unknown[]) => parseSubagentProtocol("__PI_STUDIO_SUBAGENT_V1__:"+JSON.stringify({tasks}));
    for (const dependsOn of [[0],[-1],[2],[3],[1,1],["1"],[.5],null,1]) {
      expect(parse([spec,{...spec,dependsOn}])).toBeNull();
    }
    expect(parse([{},spec,{...spec,dependsOn:[1]}])).toBeNull();
    expect(parse([...Array(8).fill(spec),{...spec,dependsOn:[1]}])).toBeNull();
    expect(parse([spec,{...spec,dependsOn:[1]}])?.tasks[1].dependsOn).toEqual([1]);
  });

  it("waits for all prerequisites, skips failed chains and starts independent work immediately",async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"pi-dependencies-"));
    cleanups.push(() => fs.rmSync(tmp,{recursive:true,force:true}));
    FakeSubagentRpc.holdUntilCancel=false;
    const events:string[]=[];
    const mgr=new SubagentManager({rpcFactory:opts=>new FakeSubagentRpc(opts) as any});
    const task=(task:string,dependsOn?:number[],role="researcher")=>({task,role,dependsOn});
    const batch=await mgr.dispatchBatch({sessionKey:"deps",cwd:tmp,agentDir:tmp,piBin:"fake-pi",
      tasks:[task("a"),task("b",[1]),task("c"),task("d",[2,3]),task("e",[],"unknown-role"),
        task("f",[5]),task("g",[6])],
      onUpdate:r=>events.push(r.task+":"+r.status)});
    expect(batch.runs.map(r=>r.summary.status)).toEqual(["completed","completed","completed","completed","error","cancelled","cancelled"]);
    expect(events.indexOf("c:running")).toBeLessThan(events.indexOf("a:completed"));
    expect(events.indexOf("b:running")).toBeGreaterThan(events.indexOf("a:completed"));
    expect(events.indexOf("d:running")).toBeGreaterThan(events.indexOf("b:completed"));
    expect(events).not.toContain("g:running");
    expect(batch.runs[3].summary).toMatchObject({taskNumber:4,dependsOn:[2,3]});
    expect(batch.runs[5].summary.errorMessage).toContain("前置任务");
  });

  it.each(["length","toolUse","error","aborted"])("does not release dependents on a child ending with %s", async stopReason => {
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"pi-short-deps-"));
    cleanups.push(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    let starts=0;
    class Short extends FakeSubagentRpc {
      async sendCommand(cmd:any) {
        if (cmd.type === "prompt") this.emit("event",{type:"agent_settled",messages:[{role:"assistant",stopReason}]});
        return {success:true};
      }
    }
    const mgr=new SubagentManager({rpcFactory:opts=>{starts++;return new Short(opts) as any;}});
    const {runs}=await mgr.dispatchBatch({sessionKey:"short",cwd:tmp,agentDir:tmp,piBin:"fake-pi",
      tasks:[{role:"researcher",task:"a"},{role:"researcher",task:"b",dependsOn:[1]}]});
    expect(runs[1].summary).toMatchObject({status:"cancelled",skipped:true,toolCount:0});
    expect(starts).toBe(1);
  });

  it("starts the long dependency chain in the first wave without renumbering the results",async ()=>{
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"pi-priority-"));
    cleanups.push(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    const starts:string[]=[];
    const mgr=new SubagentManager({rpcFactory:opts=>new FakeSubagentRpc(opts) as any});
    const tasks = ["a","b","c","d","e","root","middle","end"].map((task,i)=>({
      task,role:"researcher",...(i>=6 ? {dependsOn:[i]} : {})
    }));
    const {runs}=await mgr.dispatchBatch({sessionKey:"priority",cwd:tmp,agentDir:tmp,piBin:"fake-pi",tasks,
      onUpdate:r=>{if(r.status==="running" && !starts.includes(r.task)) starts.push(r.task);}});
    expect(starts.slice(0,4)).toEqual(["root","a","b","c"]);
    expect(starts[4]).toBe("middle");
    expect(starts.indexOf("end")).toBeGreaterThan(starts.indexOf("middle"));
    expect(runs.map(r=>r.summary.task)).toEqual(tasks.map(t=>t.task));
    expect(runs.every(r=>r.summary.status==="completed")).toBe(true);
    expect(runs[7].summary.dependsOn).toEqual([7]);
  });

  it("cancels a blocked chain without launching dependent processes",async () => {
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"pi-cancel-deps-"));
    cleanups.push(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    FakeSubagentRpc.holdUntilCancel=true;
    let starts=0;
    const mgr=new SubagentManager({rpcFactory:opts=>{starts++;return new FakeSubagentRpc(opts) as any;}});
    try {
      const promise=mgr.dispatchBatch({sessionKey:"blocked",cwd:tmp,agentDir:tmp,piBin:"fake-pi",
        tasks:[{role:"researcher",task:"a"},{role:"researcher",task:"b",dependsOn:[1]}]});
      await mgr.cancelRun("blocked",mgr.listSessionRuns("blocked")[0].runId);
      expect((await promise).runs.map(r=>r.summary.status)).toEqual(["cancelled","cancelled"]);
      expect(starts).toBe(1);
    } finally { FakeSubagentRpc.holdUntilCancel=false; }
  });

  it("tracks same-batch write attempts by full path without exporting parent directories", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"pi-writers-"));
    cleanups.push(() => fs.rmSync(tmp,{recursive:true,force:true}));
    const paths = ["one/src/a.ts","two/src/a.ts","one/src/./a.ts",".env",".env"];
    class Writer extends FakeSubagentRpc {
      async sendCommand(cmd: any) {
        if (cmd.type === "prompt") {
          this.emit("event", {type:"tool_execution_start",toolName:"edit",args:{path:paths.shift()}});
          this.emit("event", {type:"tool_execution_start",toolName:"read",args:{path:"README.md"}});
        }
        return super.sendCommand(cmd);
      }
    }
    const mgr = new SubagentManager({rpcFactory:opts => new Writer(opts) as any});
    const batch = await mgr.dispatchBatch({sessionKey:"writers",turnId:"turn",cwd:tmp,agentDir:tmp,piBin:"fake-pi",
      tasks:paths.map((_,i) => ({role:"coder",task:"task-"+i}))});
    expect(batch.runs.map(r => r.summary.sharedWriteTarget)).toEqual(["src/a.ts",undefined,"src/a.ts",undefined,undefined]);
  });

  it("shares safe write hints across batches of one turn, without mixing sessions, turns or reads", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(),"piw-turn-writers-"));
    cleanups.push(() => fs.rmSync(cwd,{recursive:true,force:true}));
    class Writer extends FakeSubagentRpc {
      async sendCommand(cmd: any) {
        if (cmd.type === "prompt") {
          const [toolName, filePath] = cmd.message.split(" ");
          this.emit("event", {type:"tool_execution_start",toolName,args:{filePath}});
        }
        return super.sendCommand(cmd);
      }
    }
    const mgr = new SubagentManager({rpcFactory:opts => new Writer(opts) as any});
    const run = (task:string,turnId = "t",sessionKey = "s") => mgr.dispatchBatch({
      sessionKey,turnId,cwd,agentDir:cwd,piBin:"fake",tasks:[{role:"coder",task}]
    }).then(batch=>batch.runs[0]!.summary);
    const [a,b] = await Promise.all([run("edit one/src/a.ts"),run("write one/src/./a.ts")]);
    expect([a.sharedWriteTarget,b.sharedWriteTarget]).toEqual(["src/a.ts","src/a.ts"]);
    expect((await run("edit two/src/a.ts")).sharedWriteTarget).toBeUndefined();
    expect((await run("read one/src/a.ts")).sharedWriteTarget).toBeUndefined();
    expect((await run("edit one/src/a.ts","t","other")).sharedWriteTarget).toBeUndefined();
    expect((await run("edit one/src/a.ts")).sharedWriteTarget).toBe("src/a.ts");
    mgr.endTurn("s","t");
    expect((await run("edit one/src/a.ts")).sharedWriteTarget).toBeUndefined();
    expect((await run("edit one/src/a.ts","next")).sharedWriteTarget).toBeUndefined();
    await mgr.cancelSessionRuns("s");
    expect((await run("edit one/src/a.ts","next")).sharedWriteTarget).toBeUndefined();
    await mgr.shutdownAll();
  });

  it("trims finished runs after a burst while retaining active and queued runs for cancellation",async ()=>{
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(),"piw-burst-"));
    cleanups.push(() => fs.rmSync(cwd,{recursive:true,force:true}));
    const mgr = new SubagentManager({rpcFactory:opts => new FakeSubagentRpc(opts) as any});
    const start = () => Array.from({length:7},()=>mgr.dispatchBatch({
      sessionKey:"burst",turnId:"one",cwd,agentDir:cwd,piBin:"fake",
      tasks:Array.from({length:8},(_,i)=>({role:"coder",task:"job-"+i}))
    }));
    const batches = start();
    expect(mgr.listSessionRuns("burst")).toHaveLength(56);
    const runs = (await Promise.all(batches)).flatMap(batch=>batch.runs);
    expect(runs.every(r=>r.summary.status==="completed")).toBe(true);
    expect(mgr.listSessionRuns("burst")).toHaveLength(40);
    const cancel = start();
    await mgr.cancelSessionRuns("burst");
    const stopped = (await Promise.all(cancel)).flatMap(batch=>batch.runs);
    expect(stopped.every(r=>r.summary.status==="cancelled")).toBe(true);
    expect(mgr.listSessionRuns("burst")).toHaveLength(40);
    await mgr.shutdownAll();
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

  it.each([["balanced",4],["economy",2]] as const)("shares %s capacity across parallel batches and releases queued cancellations", async (mode, limit) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(),"pi-web-cap-"));
    const mgr = new SubagentManager({rpcFactory: opts => new FakeSubagentRpc(opts) as any});
    FakeSubagentRpc.instances = [];
    FakeSubagentRpc.activeCount = FakeSubagentRpc.peakActive = 0;
    FakeSubagentRpc.holdUntilCancel = true;
    const execution = {enabled:true,settings:{mode},prepareAuxiliary:async()=>undefined} as any;
    const batch = (sessionKey:string, size:number) => mgr.dispatchBatch({
      sessionKey, cwd:tmp, agentDir:tmp, piBin:"fake-pi", execution, parentAllocation:{} as any,
      tasks:Array.from({length:size},(_,i)=>({role:"researcher",task:"part-"+i}))
    });
    try {
      const running = batch("one",limit);
      const waiting = batch("one",2);
      expect(FakeSubagentRpc.activeCount).toBe(limit);
      const queued = mgr.listSessionRuns("one").filter(r=>r.status==="queued");
      expect(queued).toHaveLength(2);
      await mgr.cancelRun("one",queued[0]!.runId);
      const other = batch("other",1);
      expect(FakeSubagentRpc.activeCount).toBe(limit+1);
      await mgr.cancelSessionRuns("other");
      await other;
      FakeSubagentRpc.holdUntilCancel = false;
      await mgr.cancelRun("one",mgr.listSessionRuns("one")[0]!.runId);
      expect((await waiting).runs.map(r=>r.summary.status)).toEqual(["cancelled","completed"]);
      expect(FakeSubagentRpc.instances).toHaveLength(limit+2);
      await mgr.cancelSessionRuns("one");
      await running;
      expect(FakeSubagentRpc.activeCount).toBe(0);
      expect((await batch("one",1)).runs[0]?.summary.status).toBe("completed");
    } finally {
      FakeSubagentRpc.holdUntilCancel = false;
      await mgr.shutdownAll();
      fs.rmSync(tmp,{recursive:true,force:true});
    }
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

  it("resets idle stall timeout on activity, kills silent stalls with lastTool, and sends steer wrap-up before hard cap", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-sub-timeout-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    // Case 1: Active subagent exceeds idleTimeoutMs (60ms) via periodic tool events and completes cleanly
    class HeartbeatRpc extends EventEmitter {
      alive = true;
      steers: any[] = [];
      get isAlive() { return this.alive; }
      async start() {}
      async sendCommand(cmd: any) {
        if (cmd.streamingBehavior === "steer") {
          this.steers.push(cmd);
          setTimeout(() => {
            if (!this.alive) return;
            this.emit("event", {
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "\n\nFinal wrap-up: all 3 files updated and verified." }
            });
            this.emit("event", { type: "agent_settled", aborted: false, messages: [] });
          }, 15);
          return { success: true };
        }
        if (cmd.type === "abort") {
          this.emit("event", { type: "agent_settled", aborted: true, messages: [] });
          return { success: true };
        }
        if (cmd.type === "prompt") {
          // Emit heartbeats every 25ms (well under 60ms idleTimeout) until wrap-up steer arrives (~95ms)
          const interval = setInterval(() => {
            if (!this.alive || this.steers.length > 0) {
              clearInterval(interval);
              return;
            }
            this.emit("event", {
              type: "tool_execution_start",
              toolCallId: `tc-${Date.now()}`,
              toolName: "edit",
              args: { path: "web/src/components/WorkbenchPane.tsx" }
            });
          }, 25);
        }
        return { success: true };
      }
      async shutdown() { this.alive = false; }
    }

    const hbInstances: HeartbeatRpc[] = [];
    const mgrWrap = new SubagentManager({
      rpcFactory: () => {
        const inst = new HeartbeatRpc();
        hbInstances.push(inst);
        return inst as any;
      },
      idleTimeoutMs: 60,
      hardTimeoutMs: 180,
      wrapUpLeadMs: 85
    });

    const wrapUpdates: any[] = [];
    const wrapRes = await mgrWrap.dispatchBatch({
      sessionKey: "s-wrap",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      tasks: [{ role: "coder", task: "large refactor" }],
      onUpdate: (s) => wrapUpdates.push(s)
    });

    expect(hbInstances[0]!.steers).toHaveLength(1);
    expect(wrapUpdates.some((u) => u.wrappingUp === true)).toBe(true);
    expect(wrapRes.runs[0]!.summary.status).toBe("completed");
    expect(wrapRes.runs[0]!.summary.lastTool).toBe("edit");
    expect(wrapRes.runs[0]!.summary.lastToolTarget).toBe("components/WorkbenchPane.tsx");
    expect(wrapRes.runs[0]!.summary.outputPreview).toContain("Final wrap-up");

    // Case 2: Silent stalled subagent dies quickly at idleTimeoutMs and preserves last step
    class SilentStallRpc extends EventEmitter {
      alive = true;
      get isAlive() { return this.alive; }
      async start() {}
      async sendCommand(cmd: any) {
        if (cmd.type === "prompt") {
          this.emit("event", {
            type: "tool_execution_start",
            toolCallId: "tc-hang",
            toolName: "bash",
            args: { command: "npm test -- --watch" }
          });
        } else if (cmd.type === "abort") {
          this.emit("event", { type: "agent_settled", aborted: true, messages: [] });
        }
        return { success: true };
      }
      async shutdown() { this.alive = false; }
    }

    const mgrStall = new SubagentManager({
      rpcFactory: () => new SilentStallRpc() as any,
      idleTimeoutMs: 50,
      hardTimeoutMs: 500,
      wrapUpLeadMs: 100
    });

    const stallRes = await mgrStall.dispatchBatch({
      sessionKey: "s-stall",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      tasks: [{ role: "coder", task: "hang test" }]
    });

    expect(stallRes.runs[0]!.summary.status).toBe("error");
    expect(stallRes.runs[0]!.summary.errorMessage).toContain("无响应");
    expect(stallRes.runs[0]!.summary.lastTool).toBe("bash");
    // Shell commands MUST NEVER leak into lastToolTarget (only sanitized project-relative file paths).
    expect(stallRes.runs[0]!.summary.lastToolTarget).toBeUndefined();

    // Case 3: Provider error AFTER partial output MUST stay status="error" with partial output preserved
    class PartialErrorRpc extends EventEmitter {
      alive = true;
      get isAlive() { return this.alive; }
      async start() {}
      async sendCommand(cmd: any) {
        if (cmd.type === "prompt") {
          setTimeout(() => {
            this.emit("event", {
              type: "message_update",
              assistantMessageEvent: { type: "text_delta", delta: "Started editing auth module..." }
            });
            this.emit("event", {
              type: "message_end",
              message: {
                role: "assistant",
                stopReason: "error",
                errorMessage: "429 Rate limit exceeded",
                content: [{ type: "text", text: "Started editing auth module..." }]
              }
            });
            this.emit("event", { type: "agent_settled", aborted: false, messages: [] });
          }, 10);
        }
        return { success: true };
      }
      async shutdown() { this.alive = false; }
    }

    const mgrPartialErr = new SubagentManager({
      rpcFactory: () => new PartialErrorRpc() as any,
      idleTimeoutMs: 200,
      hardTimeoutMs: 500
    });
    const partialRes = await mgrPartialErr.dispatchBatch({
      sessionKey: "s-partial-err",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      tasks: [{ role: "coder", task: "partial fail" }]
    });
    expect(partialRes.runs[0]!.summary.status).toBe("error");
    expect(partialRes.runs[0]!.summary.errorMessage).toContain("限流");
    expect(partialRes.runs[0]!.summary.errorMessage).not.toContain("429 Rate limit");
    expect(partialRes.runs[0]!.outputText).toContain("Started editing auth module");

    // Case 4: Rejected wrap-up steer must NOT falsely report wrappingUp or disarm idle timer
    class RejectSteerRpc extends EventEmitter {
      alive = true;
      get isAlive() { return this.alive; }
      async start() {}
      async sendCommand(cmd: any) {
        if (cmd.type === "prompt" && cmd.streamingBehavior === "steer") {
          throw new Error("steer rejected");
        }
        if (cmd.type === "abort") {
          this.emit("event", { type: "agent_settled", aborted: true, messages: [] });
        }
        return { success: true };
      }
      async shutdown() { this.alive = false; }
    }
    const rejectUpdates: any[] = [];
    const mgrReject = new SubagentManager({
      rpcFactory: () => new RejectSteerRpc() as any,
      idleTimeoutMs: 80,
      hardTimeoutMs: 120,
      wrapUpLeadMs: 90
    });
    const rejectRes = await mgrReject.dispatchBatch({
      sessionKey: "s-reject-steer",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      tasks: [{ role: "coder", task: "reject steer" }],
      onUpdate: (s) => rejectUpdates.push(s)
    });
    expect(rejectUpdates.some((u) => u.wrappingUp === true)).toBe(false);
    expect(rejectRes.runs[0]!.summary.status).toBe("error");
    expect(rejectRes.runs[0]!.summary.errorMessage).toContain("无响应");
  });

  it("extracts concluding summary (stripping multi-paragraph code fences), sanitizes tool targets, clamps timeoutMinutes, and groups batches cleanly", () => {
    const rawOutput = [
      "Yuumi 老弟，我会先检查 WorkbenchPane.tsx 和相关测试文件。",
      "经过排查，发现 3 处边界问题。",
      "最终结论：已修复 3 处状态同步问题，`typecheck` 与 14 项单元测试全部通过。",
      "```ts\nconst a = 1;\n\nconst b = 2;\n```",
      "~~~json\n{\"secret\": 1}\n~~~",
      "~~~~markdown\ninner fence:\n~~~\nnestedSecret = 42\n~~~\n~~~~~",
      "```ts\nconst streamingUnclosed = true;"
    ].join("\n\n");
    const preview = summarizeSubagentOutput(rawOutput, "completed");
    expect(preview).toContain("最终结论：已修复 3 处状态同步问题");
    expect(preview).not.toContain("我会先检查");
    expect(preview).not.toContain("const b = 2");
    expect(preview).not.toContain("secret");
    expect(preview).not.toContain("nestedSecret");
    expect(preview).not.toContain("streamingUnclosed");

    // Restored historical subagent errors sanitize legacy raw provider diagnostics while keeping safe local strings
    expect(sanitizeRestoredSubagentError("子 Agent 长时间无响应（5 分钟无新活动）")).toBe("子 Agent 长时间无响应（5 分钟无新活动）");
    const restoredRaw = sanitizeRestoredSubagentError("HTTP 401 Invalid API key sk-live-secret-999");
    expect(restoredRaw).toContain("鉴权失败");
    expect(restoredRaw).not.toContain("sk-live-secret-999");

    // Safe tool target allowlist & sanitization (shared across live & historical paths)
    const cwd = "/tmp/demo-project";
    expect(extractSafeSubagentToolTarget("edit", { path: "src/server/app.ts" }, cwd)).toBe("server/app.ts");
    expect(extractSafeSubagentToolTarget("bash", { command: "curl -H 'Authorization: Bearer secret'" }, cwd)).toBeUndefined();
    expect(extractSafeSubagentToolTarget("read", { path: "/etc/passwd" }, cwd)).toBeUndefined();
    expect(extractSafeSubagentToolTarget("read", { path: ".env.local" }, cwd)).toBeUndefined();
    expect(extractSafeSubagentToolTarget("read", { path: ".pi/mcp-auth.json" }, cwd)).toBeUndefined();
    expect(sanitizeSubagentToolTarget("bash", "src/server/app.ts")).toBeUndefined();
    expect(sanitizeSubagentToolTarget("read", ".pi/mcp-auth.json")).toBeUndefined();
    expect(sanitizeSubagentToolTarget("read", "src/server/app.ts")).toBe("server/app.ts");

    // Provider error sanitization never forwards raw HTTP bodies or upstream IDs
    const safeRateErr = sanitizeSubagentProviderError("HTTP 429 rate limit exceeded org_id=secret-123 body={\"token\":\"abc\"}");
    expect(safeRateErr).toContain("限流");
    expect(safeRateErr).not.toContain("secret-123");
    expect(safeRateErr).not.toContain("abc");

    const parsed = parseSubagentProtocol(
      '__PI_STUDIO_SUBAGENT_V1__:{"tasks":[{"role":"coder","task":"big job","timeoutMinutes":999},{"role":"reviewer","task":"quick","timeoutMinutes":1}]}'
    );
    expect(parsed?.tasks[0]?.timeoutMinutes).toBe(60);
    expect(parsed?.tasks[1]?.timeoutMinutes).toBe(2);

    const batches = groupSubagentBatches([
      { runId: "1", batchId: "b1", role: "reviewer", task: "r1", tools: [], status: "completed", startedAt: 100, endedAt: 300, toolCount: 5 },
      { runId: "2", batchId: "b1", role: "reviewer", task: "r2", tools: [], status: "completed", startedAt: 110, endedAt: 350, toolCount: 7 },
      { runId: "3", batchId: "b2", role: "coder", task: "c1", tools: [], status: "error", startedAt: 400, endedAt: 900, toolCount: 12 }
    ]);
    expect(batches).toHaveLength(2);
    expect(batches[0]!.roleSummary).toBe("reviewer ×2");
    expect(batches[0]!.endedAt).toBe(350);
    expect(batches[1]!.roleSummary).toBe("coder");
    expect(batches[1]!.runs).toHaveLength(1);
  });
});
