import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import goalModeExtension, { GOAL_STATUS_KEY } from "../../extensions/goal-mode.mjs";
import permissionGuardExtension, { PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import planModeExtension, {
  PLAN_STATE_CUSTOM_TYPE,
  PLAN_STATUS_KEY,
  parsePlanArgs,
  planCheckIndexes
} from "../../extensions/plan-mode.mjs";
import { parsePlanInvocation } from "../../src/shared/prompt-invocations.js";

function createPlanHarness(opts: {
  branchEntries?: unknown[];
  provider?: string;
  leafId?: string;
  sessionId?: string;
} = {}) {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const busListeners = new Map<string, Set<(payload: unknown) => void>>();
  const commands = new Map<string, { description: string; handler: (args: string, ctx: unknown) => Promise<void> }>();
  const tools = new Map<string, { execute: (...args: unknown[]) => Promise<any> }>();
  let activeTools = ["read", "bash", "edit", "write", "grep", "find", "ls", "ask_question", "plan_ready"];
  const branch = [...(opts.branchEntries ?? [])];
  const statuses = new Map<string, string | undefined>();
  const notifications: Array<{ msg: string; level: string }> = [];
  const userMessages: Array<{ text: string; opts?: unknown }> = [];
  let leafId = opts.leafId ?? "leaf-1";

  const pi = {
    events: {
      on(name: string, fn: (payload: unknown) => void) {
        const set = busListeners.get(name) ?? new Set();
        set.add(fn);
        busListeners.set(name, set);
        return () => set.delete(fn);
      },
      emit(name: string, payload: unknown) {
        for (const fn of busListeners.get(name) ?? []) fn(payload);
      }
    },
    on(eventName: string, fn: (event: unknown, ctx: unknown) => unknown) {
      const list = handlers.get(eventName) ?? [];
      list.push(fn);
      handlers.set(eventName, list);
    },
    registerCommand(name: string, def: { description: string; handler: (args: string, ctx: unknown) => Promise<void> }) {
      commands.set(name, def);
    },
    registerTool(tool: { name: string; execute: (...args: unknown[]) => Promise<any> }) {
      tools.set(tool.name, tool);
    },
    getAllTools: () => [
      { name: "read" },
      { name: "bash" },
      { name: "edit" },
      { name: "write" },
      { name: "grep" },
      { name: "find" },
      { name: "ls" },
      { name: "ask_question" },
      { name: "plan_ready" }
    ],
    getActiveTools: () => [...activeTools],
    setActiveTools: vi.fn((next: string[]) => {
      activeTools = [...next];
    }),
    appendEntry(customType: string, data: unknown) {
      branch.push({ type: "custom", id: `entry-${branch.length + 1}`, customType, data });
    },
    sendUserMessage: vi.fn(async (text: string, sendOpts?: unknown) => {
      userMessages.push({ text, opts: sendOpts });
    })
  };

  const ctx = {
    isIdle: () => true,
    model: { provider: opts.provider ?? "openai", id: "gpt-5" },
    sessionManager: {
      getBranch: () => branch,
      getLeafId: () => leafId,
      getSessionId: () => opts.sessionId ?? "sess-1"
    },
    ui: {
      confirm: vi.fn(async () => true),
      setStatus(key: string, text?: string) {
        statuses.set(key, text);
      },
      notify(msg: string, level = "info") {
        notifications.push({ msg, level });
      }
    }
  };

  permissionGuardExtension(pi);
  planModeExtension(pi);
  goalModeExtension(pi);

  return {
    ctx,
    branch,
    commands,
    tools,
    statuses,
    notifications,
    userMessages,
    getActiveTools: () => [...activeTools],
    setLeafId(next: string) {
      leafId = next;
    },
    async emit(eventName: string, event: unknown) {
      let last: unknown;
      for (const fn of handlers.get(eventName) ?? []) {
        last = (await fn(event, ctx)) ?? last;
      }
      return last;
    }
  };
}

describe("plan-mode extension & invocation parsing", () => {
  it("parses start, stop/exit/--cancel, status, and approve --goal variants cleanly", () => {
    expect(parsePlanArgs("重构登录态校验")).toEqual({ action: "start", topic: "重构登录态校验" });
    expect(parsePlanArgs("stop")).toEqual({ action: "stop", topic: "" });
    expect(parsePlanArgs("--cancel")).toEqual({ action: "stop", topic: "" });
    expect(parsePlanArgs("exit")).toEqual({ action: "stop", topic: "" });
    expect(parsePlanArgs("status")).toEqual({ action: "status", topic: "" });
    expect(parsePlanInvocation("/plan approve --rev 3 --leaf entry-9 --session sess-1 --no-run --goal")).toEqual({
      action: "approve",
      topic: "",
      revision: 3,
      leafId: "entry-9",
      sessionId: "sess-1",
      noRun: true,
      goal: true
    });
  });

  it("refuses to enter /plan on unsupported ACP providers", async () => {
    const h = createPlanHarness({ provider: "qoder-acp" });
    await h.commands.get("plan")!.handler("分析项目架构", h.ctx);

    expect(h.statuses.get(PLAN_STATUS_KEY)).toBeUndefined();
    expect(h.userMessages).toHaveLength(0);
    expect(h.notifications.some((n) => n.level === "error" && n.msg.includes("qoder-acp"))).toBe(true);
  });

  it("locks tools via shared guard, validates revision + leafId, and guards against double-approve", async () => {
    const h = createPlanHarness({ leafId: "L1", sessionId: "sess-1" });
    h.branch.push({ type: "message", id: "L1" });

    await h.commands.get("plan")!.handler("优化权限边界", h.ctx);
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!).status).toBe("planning");
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(true);
    expect(h.getActiveTools()).not.toContain("write");

    const beforeStart = (await h.emit("before_agent_start", { systemPrompt: "BASE", prompt: "/plan 优化权限边界" })) as {
      systemPrompt: string;
    };
    expect(beforeStart.systemPrompt).toContain("Read-Only Plan Mode");

    // Submit plan v1
    const readyRes = await h.tools.get("plan_ready")!.execute(
      "tc-1",
      {
        title: "权限隔离收口方案",
        summary: "收窄 tools 并核对工具调用",
        steps: [{ title: "新增 permission-guard.mjs" }, { title: "接入 plan-mode.mjs" }],
        files: [{ path: "extensions/plan-mode.mjs", action: "create" }],
        verification: ["npm run typecheck", "npx vitest run test/unit/plan-mode.test.ts"]
      },
      undefined,
      undefined,
      h.ctx
    );
    expect(readyRes.isError).toBeFalsy();
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!)).toMatchObject({
      active: true,
      status: "awaiting_approval",
      revision: 1,
      leafId: "L1"
    });

    // Stale revision or mismatched leaf is rejected cleanly without unlocking tools
    await h.commands.get("plan")!.handler("approve --rev 99 --leaf L1 --session sess-1", h.ctx);
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!).status).toBe("awaiting_approval");
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(true);

    await h.commands.get("plan")!.handler("approve --rev 1 --leaf WRONG_LEAF --session sess-1", h.ctx);
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!).status).toBe("awaiting_approval");

    // Valid approval unlocks tools and triggers execution prompt (or atomic --goal)
    const beforeMsgs = h.userMessages.length;
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf L1 --session sess-1", h.ctx);
    expect(h.statuses.get(PLAN_STATUS_KEY)).toBeUndefined();
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(false);
    expect(h.getActiveTools()).toContain("write");
    expect(h.userMessages.length).toBe(beforeMsgs + 1);
    expect(h.userMessages.at(-1)!.text).toContain("权限隔离收口方案");

    // Duplicate approve click from another tab is ignored
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf L1 --session sess-1", h.ctx);
    expect(h.userMessages.length).toBe(beforeMsgs + 1);
  });

  it("handles atomic --goal escalation and rejects missing leaf or stale rev", async () => {
    const h = createPlanHarness({ leafId: "L2", sessionId: "sess-g" });
    h.branch.push({ type: "message", id: "L2" });
    await h.commands.get("plan")!.handler("自动化收口", h.ctx);
    await h.tools.get("plan_ready")!.execute(
      "tc-g1",
      {
        title: "目标模式闭环",
        summary: "ok",
        steps: [{ title: "done" }],
        files: [],
        verification: ["npm test"]
      },
      undefined,
      undefined,
      h.ctx
    );

    const beforeCount = h.userMessages.length;
    // Omitting --leaf or passing wrong rev does NOT send /goal
    await h.commands.get("plan")!.handler("approve --rev 1 --session sess-g --goal", h.ctx);
    expect(h.userMessages).toHaveLength(beforeCount);

    await h.commands.get("plan")!.handler("approve --rev 1 --leaf L2 --session sess-g --goal", h.ctx);
    expect(h.userMessages).toHaveLength(beforeCount + 1);
    expect(h.userMessages.at(-1)!.text).toContain("/goal ");
    expect(h.userMessages.at(-1)!.text).toContain("npm test");
    expect(JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!)).toMatchObject({
      active:true,round:1,planRevision:1,checkProgress:{passed:0,total:1}
    });
  });

  it("keeps direct checks separate from manual items and rejects an empty checklist", async () => {
    const h = createPlanHarness();
    await h.commands.get("plan")!.handler("Verify", h.ctx);
    const params={title:"Plan",summary:"Changes",steps:[{title:"Check"}],files:[]};
    const submit=(verification:string[])=>h.tools.get("plan_ready")!.execute("id",{...params,verification},undefined,undefined,h.ctx);
    expect((await submit([" "])).isError).toBe(true);
    const list=["npm test","node --test","npm test && echo ok","pytest --help","inspect screen","npm run build"];
    expect(planCheckIndexes(list)).toEqual([0,1,5]);
    expect(planCheckIndexes(["pytest --collect-only","go test -list .","cargo test --no-run",
      "npx vitest list","node --test --help","pytest -q"])).toEqual([5]);
    await submit([...list," npm test "]);
    const current=JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!);
    expect(current.plan.verification).toEqual(list);
    expect(current.revision).toBe(1);
    expect(current.checkIndexes).toEqual([0,1,5]);
    await submit(["npm test"]);
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!)).toEqual(current);
  });

  it("requires current evidence for each approved command and drops proofs on edits, shell changes and restore", async () => {
    const h = createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],files:[],
      verification:["npm test","node --test","Check colors"]},undefined,undefined,h.ctx);
    const approve = (flags:string)=>h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 "+flags,h.ctx);
    await approve("--no-run --goal");
    expect(h.statuses.has(PLAN_STATUS_KEY)).toBe(true);
    await approve("--goal");
    const run=(command:string,isError=false)=>h.emit("tool_result",{toolName:"bash",input:{command},isError});
    const progress=()=>JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!).checkProgress;
    const finish=()=>h.tools.get("goal_complete")!.execute("finish",{summary:"done",verification:"ok"},undefined,undefined,h.ctx);
    await run("npm test");
    await h.emit("tool_result",{toolName:"bash",input:{command:"node --test"},isError:false,
      content:[{type:"text",text:"ℹ tests 0\nℹ pass 0\nℹ fail 0"}]});
    expect(progress().passed).toBe(1);
    for (const text of ["Tests 4 passed, 1 failed", "test result: FAILED. 3 passed; 1 failed",
        "4 passed, 1 error in 1s", "FAILED (failures=1)", "No test files found",
        "ℹ tests 3\nℹ pass 0\nℹ skipped 3", "FAIL\texample.com/pkg\t0.001s"]) {
      await h.emit("tool_result",{toolName:"bash",input:{command:"node --test"},isError:false,
        content:[{type:"text",text}]});
      expect(progress().passed,text).toBe(1);
    }
    await h.emit("tool_result",{toolName:"bash",input:{command:"node --test"},isError:false,
      details:{truncation:{truncated:true}}});
    expect(progress().passed).toBe(1);
    await run("node --test",true);
    expect(progress()).toEqual({passed:1,total:2});
    expect((await finish()).isError).toBe(true);
    await run("node --test");
    expect(progress().passed).toBe(2);
    await h.emit("tool_result",{toolName:"edit",isError:false});
    expect(progress().passed).toBe(0);
    await run("npm test");
    await run("npm test; echo yes");
    expect(progress().passed).toBe(0);
    await run("npm test");
    await h.emit("session_tree",{});
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    await h.commands.get("goal")!.handler("resume",h.ctx);
    expect(progress().passed).toBe(0);
    await run("npm test");
    await run("node --test");
    expect((await finish()).isError).toBeFalsy();
    expect(h.ctx.ui.confirm).toHaveBeenCalledOnce();
    expect(h.branch.at(-1)).toMatchObject({data:{status:"completed",acceptance:{commands:2,manual:1}}});
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
  });

  it("rejects uncovered requirements, invalid references and ambiguous renumbering",async () => {
    const h=createPlanHarness();
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    const submit=(checks:number[],verification=["npm test"])=>h.tools.get("plan_ready")!.execute(
      "plan",{title:"Plan",summary:"Scope",steps:[{title:"Implement"}],files:[],
        verification,requirements:[{text:"Only the current branch",checks}]},undefined,undefined,h.ctx);
    for (const checks of [[],[2],[0],[1,1],[1.2]]) expect((await submit(checks)).isError).toBe(true);
    expect((await submit([1],["npm test"," npm test "])).isError).toBe(true);
    await submit([1]);
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!).plan.requirements).toEqual([{text:"Only the current branch",checks:[1]}]);
  });

  it("never accepts a model assertion in place of a manual review",async () => {
    const h=createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
      files:[],verification:["Confirm keyboard navigation"]},undefined,undefined,h.ctx);
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
    const confirm = vi.fn(async()=>false);
    const result=await h.tools.get("goal_complete")!.execute("done",{summary:"done",verification:"checked"},
      undefined,undefined,{...h.ctx,ui:{...h.ctx.ui,confirm}});
    expect(result.isError).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    const lateWrite = {toolName:"write",input:{path:"late.txt",content:"unexpected"}};
    expect(await h.emit("tool_call",lateWrite)).toMatchObject({block:true});
    await h.emit("before_agent_start",{prompt:"new request",systemPrompt:"base"});
    expect(await h.emit("tool_call",lateWrite)).toBeUndefined();
    expect(h.branch.at(-1)).toMatchObject({data:{status:"blocked"}});
  });

  it("checks file postconditions without writing files or following links",async () => {
    const cwd = await mkdtemp(join(tmpdir(),"goal-files-"));
    try {
      const {auditFiles}=await import("../../extensions/goal-audit.mjs");
      await writeFile(join(cwd,"old.ts"),"preserve");
      const files = [{path:"new.ts",action:"create"},{path:"old.ts",action:"delete"},
        {path:"../outside",action:"modify"},{path:"*.md",action:"verify"}];
      const first = await auditFiles({files},cwd);
      expect(first.conflicts).toEqual([1,2]);
      expect(first.manual).toHaveLength(2);
      await writeFile(join(cwd,"new.ts"),"created");
      await rm(join(cwd,"old.ts"));
      const second = await auditFiles({files},cwd);
      expect(second.conflicts).toEqual([]);
      expect(second.stamp).not.toBe(first.stamp);
      if (process.platform!=="win32") {
        await symlink(tmpdir(),join(cwd,"link"));
        expect((await auditFiles({files:[{path:"link/file",action:"create"}]},cwd)).manual).toHaveLength(1);
      }
    } finally { await rm(cwd,{recursive:true,force:true}); }
  });

  it("rejects changes during a check and during manual signoff without borrowing another run's evidence",async () => {
    const cwd = await mkdtemp(join(tmpdir(),"goal-audit-"));
    try {
      const target=join(cwd,"a.ts");
      await writeFile(target,"first");
      const h=createPlanHarness({leafId:"start"});
      Object.assign(h.ctx,{cwd});
      h.branch.push({type:"message",id:"start"});
      await h.commands.get("plan")!.handler("Verify",h.ctx);
      await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
        files:[{path:"a.ts",action:"modify"}],verification:["npm test","Inspect UI","npm run lint"],
        requirements:[{text:"behavior",checks:[1,2]},{text:"style",checks:[3]}]},undefined,undefined,h.ctx);
      await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
      const finish=()=>h.tools.get("goal_complete")!.execute("finish",{summary:"done",verification:"ok"},undefined,undefined,h.ctx);
      const test={toolName:"bash",input:{command:"npm test"},toolCallId:"test",isError:false};
      await h.emit("tool_call",test);
      await writeFile(target,"concurrent change");
      await h.emit("tool_result",test);
      await h.emit("tool_result",{...test,input:{command:"npm run lint"}});
      const failed=await finish();
      expect(failed.content[0].text).toContain("#1 (changed during check)");
      expect(failed.content[0].text).toContain("Affected requirement numbers: 1.");
      expect(h.ctx.ui.confirm).not.toHaveBeenCalled();
      await h.emit("tool_call",test);
      await h.emit("tool_result",test);
      h.ctx.ui.confirm.mockImplementationOnce(async()=>{
        expect((await finish()).isError).toBe(true);
        await writeFile(target,"changed again");
        return true;
      });
      expect((await finish()).isError).toBe(true);
      expect(h.branch.at(-1)).toMatchObject({data:{status:"blocked",reason:"核对期间文件已变化，请重新验证。"}});
      expect(h.ctx.ui.confirm).toHaveBeenCalledOnce();
    } finally { await rm(cwd,{recursive:true,force:true}); }
  });

  it("invalidates prior evidence when a write starts before the completion claim",async () => {
    const h=createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
      files:[],verification:["npm test"]},undefined,undefined,h.ctx);
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
    await h.emit("tool_result",{toolName:"bash",input:{command:"npm test"},isError:false});
    await h.emit("tool_call",{toolName:"edit",toolCallId:"pending",input:{path:"src/a.ts"}});
    const finish=()=>h.tools.get("goal_complete")!.execute("done",{summary:"ok",verification:"ok"},undefined,undefined,h.ctx);
    expect((await finish()).isError).toBe(true);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeDefined();
    await h.emit("tool_result",{toolName:"edit",toolCallId:"pending",isError:false});
    await h.emit("tool_result",{toolName:"bash",input:{command:"npm test"},isError:false});
    expect((await finish()).isError).toBeFalsy();
  });

  it("isolates the interrupted branch tail from subsequent chat and warns about a write without a result",async ()=>{
    const h=createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
      files:[],verification:["npm test"]},undefined,undefined,h.ctx);
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
    const result=(toolCallId:string)=>({type:"message",message:{role:"toolResult",toolName:"edit",toolCallId,isError:false}});
    h.branch.push(result("a"),{type:"message",message:{role:"assistant",content:[{type:"toolCall",name:"write",id:"b"}]}});
    await h.emit("session_start",{});
    const paused=()=>JSON.parse(h.statuses.get("pi-studio-goal-recovery")!);
    expect(paused()).toMatchObject({edits:1,cause:"uncertain"});
    await h.emit("before_agent_start",{prompt:"Unrelated work"});
    h.branch.push(result("other"));
    await h.emit("session_start",{});
    expect(paused()).toMatchObject({edits:1,cause:"uncertain"});
  });

  it.each([["EACCES","permission"],["MODULE_NOT_FOUND","dependency"],["1 failed","check"]])(
    "distinguishes %s from model failures and does not reuse prior results",async (error,cause)=>{
      const h=createPlanHarness({leafId:"start"});
      h.branch.push({type:"message",id:"start"});
      await h.commands.get("plan")!.handler("Verify",h.ctx);
      await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
        files:[],verification:["npm test","node --test"]},undefined,undefined,h.ctx);
      await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
      await h.emit("tool_result",{toolName:"bash",input:{command:"npm test"},isError:false});
      await h.emit("tool_result",{toolName:"bash",input:{command:"node --test"},isError:true,
        content:[{type:"text",text:error}]});
      await h.tools.get("goal_blocked")!.execute("x",{reason:"Needs review"},undefined,undefined,h.ctx);
      const recovery=JSON.parse(h.statuses.get("pi-studio-goal-recovery")!);
      expect(recovery).toMatchObject({cause,progress:{passed:1,total:2,failed:2}});
      await h.commands.get("goal")!.handler("resume",h.ctx);
      expect(JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!)).toMatchObject({checkProgress:{passed:0,total:2}});
    });

  it.each(["bash","run_subagents"])("marks failed %s work as partial even without a direct edit",async toolName=>{
    const h=createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
      files:[],verification:["npm test"]},undefined,undefined,h.ctx);
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
    await h.emit("tool_result",{toolName,input:{command:"setup"},isError:true});
    await h.tools.get("goal_blocked")!.execute("stop",{reason:"Check changes"},undefined,undefined,h.ctx);
    expect(h.branch.at(-1)).toMatchObject({data:{partial:true}});
  });

  it.each(["reason","file"])("pauses for repeated missing items even when %s evidence evolves",async variant => {
    const h=createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    Object.assign(h.ctx,{cwd:tmpdir()});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
      files:variant==="file"?[{action:"create",path:"pi-studio-absent-"+crypto.randomUUID()}]:[],
      verification:["npm test"]},undefined,undefined,h.ctx);
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
    const finish=()=>h.tools.get("goal_complete")!.execute("done",{summary:"ok",verification:"ok"},undefined,undefined,h.ctx);
    const result=()=>h.emit("tool_result",{toolName:"bash",input:{command:"npm test"},isError:variant==="reason"});
    if (variant==="file") await result();
    expect((await finish()).isError).toBe(true);
    await result();
    expect((await finish()).isError).toBe(true);
    expect(h.branch.at(-1)).toMatchObject({data:{status:"blocked"}});
  });

  it("pauses a goal after a second unsupported completion claim without launching checks itself", async () => {
    const h=createPlanHarness({leafId:"start"});
    h.branch.push({type:"message",id:"start"});
    await h.commands.get("plan")!.handler("Verify",h.ctx);
    await h.tools.get("plan_ready")!.execute("x",{title:"Plan",summary:"Scope",steps:[{title:"step"}],
      files:[],verification:["npm test"]},undefined,undefined,h.ctx);
    await h.commands.get("plan")!.handler("approve --rev 1 --leaf start --session sess-1 --goal",h.ctx);
    for(let i=0;i<2;i++) await h.tools.get("goal_complete")!.execute("done",{summary:"done",verification:"ok"},undefined,undefined,h.ctx);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    expect(h.branch.at(-1)).toMatchObject({customType:"pi-studio-goal-state",data:{status:"blocked"}});
    expect(h.userMessages).toHaveLength(2);
  });

  it("reverts awaiting_approval to planning on user follow-up and restores state on session_tree", async () => {
    const h = createPlanHarness();
    await h.commands.get("plan")!.handler("设计缓存失效", h.ctx);
    const initial = await h.emit("before_agent_start",{systemPrompt:"BASE",prompt:"/plan 设计缓存失效"});
    await h.tools.get("plan_ready")!.execute(
      "tc-1",
      {
        title: "初稿",
        summary: "v1",
        steps: [{ title: "step 1" }],
        files: [],
        verification: ["npm test"]
      },
      undefined,
      undefined,
      h.ctx
    );
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!).status).toBe("awaiting_approval");

    // Follow-up revision prompt puts state back to planning so stale v1 card cannot be clicked
    const revision = await h.emit("before_agent_start", { systemPrompt: "BASE", prompt: "请补充 Windows 边界情况" });
    const next = JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!);
    expect(next.revision).toBe(1);
    expect(revision).toEqual(initial);
    expect(JSON.parse(h.statuses.get(PLAN_STATUS_KEY)!).status).toBe("planning");

    // Simulate navigating back to a branch where plan was stopped
    h.branch.push({
      type: "custom",
      id: "entry-stop",
      customType: PLAN_STATE_CUSTOM_TYPE,
      data: { active: false, status: "stopped", revision: 1 }
    });
    await h.emit("session_tree", {});
    expect(h.statuses.get(PLAN_STATUS_KEY)).toBeUndefined();
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(false);
  });
});
