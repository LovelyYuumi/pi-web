import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import goalModeExtension, {
  GOAL_CONTINUE_CUSTOM_TYPE,
  GOAL_DEFAULT_MAX_ROUNDS,
  GOAL_RECOVERY_KEY,
  GOAL_STATE_CUSTOM_TYPE,
  GOAL_STATUS_KEY,
  parseGoalArgs
} from "../../extensions/goal-mode.mjs";
import { interruptedWork, modelFailure } from "../../extensions/goal-recovery.mjs";
import { parseGoalInvocation } from "../../src/shared/prompt-invocations.js";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";

function createHarness(branchEntries: unknown[] = []) {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const commands = new Map<string, { description: string; handler: (args: string, ctx: unknown) => Promise<void> }>();
  const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
  const appended: Array<{ customType: string; data: unknown }> = [];
  const userMessages: Array<{ text: string; opts?: unknown }> = [];
  const customMessages: Array<{ msg: Record<string, unknown>; opts?: unknown }> = [];
  const statuses = new Map<string, string | undefined>();
  const notifications: Array<{ msg: string; level: string }> = [];

  const pi = {
    on(event: string, fn: (event: unknown, ctx: unknown) => unknown) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    registerCommand(name: string, def: { description: string; handler: (args: string, ctx: unknown) => Promise<void> }) {
      commands.set(name, def);
    },
    registerTool(tool: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) {
      tools.set(tool.name, tool);
    },
    appendEntry(customType: string, data: unknown) {
      appended.push({ customType, data });
    },
    sendUserMessage: vi.fn(async (text: string, opts?: unknown) => {
      userMessages.push({ text, opts });
    }),
    sendMessage: vi.fn(async (msg: Record<string, unknown>, opts?: unknown) => {
      customMessages.push({ msg, opts });
    })
  };

  const ctx = {
    isIdle: () => true,
    sessionManager: {
      getBranch: () => branchEntries
    },
    ui: {
      setStatus(key: string, text?: string) {
        statuses.set(key, text);
      },
      notify(msg: string, level = "info") {
        notifications.push({ msg, level });
      }
    }
  };

  goalModeExtension(pi);

  return {
    ctx,
    commands,
    tools,
    appended,
    userMessages,
    customMessages,
    statuses,
    notifications,
    async emit(eventName: string, event: unknown) {
      let last: unknown;
      for (const fn of handlers.get(eventName) ?? []) {
        last = await fn(event, ctx);
      }
      return last;
    }
  };
}

describe("goal-mode invocation parser, extension lifecycle, and turn aggregation", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("parses /goal start with --max-rounds, stop, and status variants", () => {
    expect(parseGoalArgs("--max-rounds 12 修复所有测试并验证")).toEqual({
      action: "start",
      objective: "修复所有测试并验证",
      maxRounds: 12
    });
    expect(parseGoalInvocation("/goal stop")).toEqual({
      action: "stop",
      objective: "",
      maxRounds: GOAL_DEFAULT_MAX_ROUNDS
    });
    expect(parseGoalInvocation("/goal status")?.action).toBe("status");
    expect(parseGoalInvocation("/goal -n 999 构建发布")?.maxRounds).toBe(100);
  });

  it("injects system directive, auto-continues on agent_end, and completes via goal_complete", async () => {
    const h = createHarness();
    await h.commands.get("goal")!.handler("--max-rounds 5 Fix lint and tests", h.ctx);

    expect(h.userMessages).toHaveLength(1);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toContain('"round":1');

    const startRes = (await h.emit("before_agent_start", { systemPrompt: "BASE", prompt: "/goal Fix lint" })) as {
      systemPrompt: string;
    };
    expect(startRes.systemPrompt).toContain("Active Objective: Fix lint and tests");
    expect(startRes.systemPrompt).toContain("Round limit: 5");

    // Agent stops without calling goal_complete -> triggers round 2 continuation
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    expect(h.customMessages).toHaveLength(1);
    expect(h.customMessages[0]?.msg.customType).toBe(GOAL_CONTINUE_CUSTOM_TYPE);
    expect(h.customMessages[0]?.opts).toEqual({ triggerTurn: true });
    expect(h.statuses.get(GOAL_STATUS_KEY)).toContain('"round":2');

    // Agent calls goal_complete in round 2 -> settles cleanly and clears status
    await h.emit("before_agent_start", { systemPrompt: "BASE" });
    await h.tools.get("goal_complete")!.execute("tc1", { summary: "Done", verification: "vitest passed" }, undefined, undefined, h.ctx);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();

    // agent_end after goal_complete must NOT trigger another round
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    expect(h.customMessages).toHaveLength(1);
  });

  it("keeps the fixed goal prefix stable and pauses three identical failed tool rounds", async () => {
    const h = createHarness();
    await h.commands.get("goal")!.handler("--max-rounds 5 Fix tests", h.ctx);
    const prompts: string[] = [];
    for (let i=0; i<3; i++) {
      const e = await h.emit("before_agent_start", {systemPrompt:"BASE"});
      prompts.push((e as { systemPrompt: string }).systemPrompt);
      await h.emit("agent_end", {messages:[
        {role:"toolResult",toolName:"bash",isError:true,content:[{type:"text",text:"missing project"}]},
        {role:"assistant",stopReason:"stop"}
      ]});
    }
    expect(new Set(prompts).size).toBe(1);
    expect(h.customMessages).toHaveLength(2);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
  });

  it("pauses after three exact two-round failure cycles and resets on progress or new input", async () => {
    const h = createHarness();
    const attempt = async (command:string) => {
      await h.emit("before_agent_start", {systemPrompt:"BASE"});
      await h.emit("agent_end", {messages:[
        ...(command === "input" ? [{role:"user",content:"try again"}] : []),
        {role:"assistant",content:[{type:"toolCall",name:"bash",arguments:{command}}]},
        {role:"toolResult",toolName:"bash",isError:command !== "success",content:[{type:"text",text:"tool result"}]},
        {role:"assistant",stopReason:"stop"}
      ]});
    };
    await h.commands.get("goal")!.handler("--max-rounds 30 Fix tests",h.ctx);
    for (const change of ["success","input"]) {
      for (const cmd of ["a","b","a","b","a",change]) await attempt(cmd);
    }
    for (const cmd of ["a","b","a","b","a"]) await attempt(cmd);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeTruthy();
    await attempt("b");
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    await h.commands.get("goal")!.handler("--max-rounds 30 Another goal",h.ctx);
    await attempt("a");
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeTruthy();
  });

  it("keeps working when different commands return the same error", async () => {
    const h = createHarness();
    await h.commands.get("goal")!.handler("--max-rounds 5 Find tests", h.ctx);
    for (const command of ["test a", "test b", "test c"]) {
      await h.emit("before_agent_start", {systemPrompt:"BASE"});
      await h.emit("agent_end", {messages:[
        {role:"assistant",content:[{type:"toolCall",name:"bash",arguments:{command}}]},
        {role:"toolResult",toolName:"bash",isError:true,content:[{type:"text",text:"missing"}]},
        {role:"assistant",stopReason:"stop"}
      ]});
    }
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeTruthy();
  });

  it("stops on abort, stops on goal_blocked, enforces maxRounds & error settlement, and restores persisted branch state", async () => {
    const h = createHarness();
    await h.commands.get("goal")!.handler("--max-rounds 2 Ship feature", h.ctx);
    await h.emit("before_agent_start", { systemPrompt: "BASE" });

    // Abort stops Goal Mode immediately unless _preserve was flagged for user interrupt steering
    await h.commands.get("goal")!.handler("_preserve", h.ctx);
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeTruthy();

    // Real abort (without _preserve) stops Goal Mode immediately
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();

    // willRetry: true on agent_end must be ignored cleanly
    await h.commands.get("goal")!.handler("--max-rounds 3 Retryable", h.ctx);
    await h.emit("before_agent_start", { systemPrompt: "BASE" });
    await h.emit("agent_end", { willRetry: true, messages: [{ role: "assistant", stopReason: "error" }] });
    expect(h.statuses.get(GOAL_STATUS_KEY)).toContain('"round":1');

    // Queuing /goal while busy (!ctx.isIdle()) defers activation until /goal run starts
    const busyCtx = { ...h.ctx, isIdle: () => false };
    await h.commands.get("goal")!.handler("stop", busyCtx);
    await h.commands.get("goal")!.handler("--max-rounds 4 Deferred Goal", busyCtx);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    await h.emit("before_agent_start", { systemPrompt: "BASE", prompt: "/goal --max-rounds 4 Deferred Goal" });
    expect(h.statuses.get(GOAL_STATUS_KEY)).toContain('"goal":"Deferred Goal"');
    await h.commands.get("goal")!.handler("stop", h.ctx);

    // Re-run and pause with goal_blocked
    await h.commands.get("goal")!.handler("--max-rounds 2 Ship feature", h.ctx);
    await h.emit("before_agent_start", { systemPrompt: "BASE" });
    await h.tools.get("goal_blocked")!.execute("tc2", { reason: "Need API token" }, undefined, undefined, h.ctx);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();

    // Pi can end a failed request without providing an error string.
    for (const errorMessage of [undefined,""]) {
      const sent=h.customMessages.length;
      await h.commands.get("goal")!.handler("--max-rounds 4 Recoverable", h.ctx);
      await h.emit("before_agent_start", { systemPrompt: "BASE" });
      await h.emit("agent_end", { messages: [{ role:"assistant", stopReason:"error",errorMessage }] });
      expect(h.customMessages).toHaveLength(sent);
      await h.emit("agent_settled",{});
      expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
      expect(JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!)).toMatchObject({cause:"provider",round:1});
    }

    // A revived session must not silently attach a goal to an unrelated turn.
    const restored = createHarness([
      {
        type: "custom",
        customType: GOAL_STATE_CUSTOM_TYPE,
        data: { active: true, goal: "Resume me", round: 3, maxRounds: 20, startedAt: 1000, updatedAt: 2000, status: "running" }
      }
    ]);
    await restored.emit("session_start", {});
    expect(restored.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    expect(await restored.emit("before_agent_start", {prompt:"unrelated"})).toBeUndefined();
    await restored.emit("agent_end", {messages:[]});
    const command = (args:string) => restored.commands.get("goal")!.handler(args, restored.ctx);
    const stale = JSON.parse(restored.statuses.get(GOAL_RECOVERY_KEY)!).checkpoint;
    await restored.emit("session_tree", {});
    await command("resume --checkpoint " + stale);
    await command("dismiss --checkpoint " + stale);
    expect(restored.userMessages).toEqual([]);
    expect(restored.appended).toEqual([]);
    await command("resume");
    await command("resume");
    expect(restored.userMessages).toHaveLength(1);
    expect(JSON.parse(restored.statuses.get(GOAL_STATUS_KEY)!).round).toBe(4);
    expect(restored.statuses.get(GOAL_RECOVERY_KEY)).toBeUndefined();
    expect(restored.statuses.get(GOAL_STATUS_KEY)).toContain('"goal":"Resume me"');
    await restored.commands.get("goal")!.handler("stop", restored.ctx);
    expect(restored.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
  });

  it("does not resume copied goals or silently drop missing approval requirements",async () => {
    for (const extra of [{sessionId:"another-session"},{planRevision:2,planLeaf:"missing"}]) {
      const h = createHarness([{type:"custom",customType:GOAL_STATE_CUSTOM_TYPE,
        data:{active:true,goal:"repair",round:1,maxRounds:3,...extra}}]);
      await h.emit("session_start",{});
      await h.commands.get("goal")!.handler("resume",h.ctx);
      expect(h.userMessages).toEqual([]);
      expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
      expect(h.statuses.get(GOAL_RECOVERY_KEY)).toBeUndefined();
    }
  });

  it.each([
    ["401 Unauthorized","auth"],["429 insufficient_quota","quota"],["429 Too many requests","rate"],
    ["ETIMEDOUT","network"],["503 Service unavailable","provider"],["context_length_exceeded","context"]
  ])("waits for Pi settlement on %s and keeps raw provider details out of recovery",async (message,cause)=>{
    const h=createHarness();
    await h.commands.get("goal")!.handler("Verify",h.ctx);
    const failed={messages:[{role:"assistant",stopReason:"error",errorMessage:message+" private-data"}]};
    await h.emit("agent_end",failed);
    expect(h.statuses.get(GOAL_RECOVERY_KEY)).toBeUndefined();
    expect(h.customMessages).toHaveLength(0);
    await h.emit("agent_settled",{});
    expect(JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!)).toMatchObject({cause,round:1});
    expect(JSON.stringify(h.appended)).not.toContain("private-data");
    expect(h.customMessages).toHaveLength(0);
  });

  it("does not reopen an old failure after a successful native retry or cancellation", async ()=>{
    const h=createHarness();
    await h.commands.get("goal")!.handler("Verify",h.ctx);
    const failed={messages:[{role:"assistant",stopReason:"error",errorMessage:"503"}]};
    await h.emit("agent_end",failed);
    await h.emit("agent_end",{messages:[{role:"assistant",stopReason:"stop"}]});
    await h.emit("agent_settled",{});
    expect(h.statuses.get(GOAL_RECOVERY_KEY)).toBeUndefined();
    expect(h.customMessages).toHaveLength(1);
    await h.emit("agent_end",failed);
    await h.emit("agent_settled",{aborted:true});
    expect(JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!)).toMatchObject({cause:"interrupted"});
  });

  it("asks to check an unfinished write before resumption, even for a standalone goal",async ()=>{
    const h=createHarness();
    await h.commands.get("goal")!.handler("Verify",h.ctx);
    await h.emit("tool_call",{toolName:"edit",toolCallId:"pending"});
    await h.emit("agent_end",{messages:[{role:"assistant",stopReason:"aborted"}]});
    expect(JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!)).toMatchObject({cause:"uncertain"});
    await h.commands.get("goal")!.handler("resume",h.ctx);
    expect(h.userMessages.at(-1)?.text).toContain("上次工具调用缺少结果");
  });

  it("keeps recovery local on dismiss and renews a capped cycle only by request", async () => {
    for (const input of ["resume","dismiss","resume --checkpoint foo", "resume work"]) {
      expect(parseGoalInvocation("/goal "+input)).toEqual(parseGoalArgs(input));
    }
    const h = createHarness();
    const run = (args:string) => h.commands.get("goal")!.handler(args,h.ctx);
    await run("--max-rounds 1 finish");
    await h.emit("agent_end",{messages:[]});
    await run("resume");
    expect(JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!)).toMatchObject({round:1,maxRounds:1});
    await h.emit("agent_end",{messages:[]});
    await run("dismiss");
    await run("resume");
    expect(h.userMessages).toHaveLength(2);
    expect(h.statuses.get(GOAL_RECOVERY_KEY)).toBeUndefined();
    expect(h.appended.at(-1)?.data).toMatchObject({status:"stopped"});
  });

  it("renders pi-studio-goal-continue as goal_continue turn in live and rebuilt TurnAggregator", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-agg-"));
    dirs.push(dir);
    const agg = new TurnAggregator();
    agg.beginOptimisticTurn("/goal Build module");
    agg.applyPiEvent({ type: "message_start", message: { role: "user", content: "/goal Build module", timestamp: 1 } });
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: 2 } });
    agg.applyPiEvent({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "Round 1 progress" }], stopReason: "stop", timestamp: 3 }
    });

    const cont = agg.applyPiEvent({
      type: "message_start",
      message: {
        role: "custom",
        customType: GOAL_CONTINUE_CUSTOM_TYPE,
        content: "Hidden prompt instructions",
        details: { round: 2, maxRounds: 10, goal: "Build module" },
        timestamp: 4
      }
    });
    expect(cont.updatedTurn?.userMessage.kind).toBe("goal_continue");
    expect(cont.updatedTurn?.goalMeta).toEqual({ round: 2, maxRounds: 10, goal: "Build module" });

    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: 5 } });
    agg.applyPiEvent({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "Round 2 verified" }], stopReason: "stop", timestamp: 6 }
    });
    const turns = agg.getTurns();
    expect(turns).toHaveLength(2);
    expect(turns[1]?.assistantText).toBe("Round 2 verified");
  });

  it("tracks interrupted and completed codemode nested mutations during goal crash recovery", () => {
    const affectsFiles = (name: string) => ["edit", "write", "bash", "powershell"].includes(name);

    // Unfinished codemode call marks recovery uncertain
    const unfinishedCalls: string[] = [];
    expect(interruptedWork([
      { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "cm1", name: "codemode" }] } }
    ], 0, unfinishedCalls, affectsFiles)).toEqual({ uncertain: true, partial: true });

    // Completed codemode with nested edit records the nested call ID cleanly
    const editCalls: string[] = [];
    expect(interruptedWork([
      { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "cm2", name: "codemode" }] } },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "cm2",
          toolName: "codemode",
          isError: false,
          nestedCalls: {
            complete: true,
            calls: [
              { id: "cm2/1", name: "read", status: "ok" },
              { id: "cm2/2", name: "edit", status: "ok" }
            ]
          }
        }
      }
    ], 0, editCalls, affectsFiles)).toEqual({ uncertain: false, partial: false });
    expect(editCalls).toEqual(["cm2/2"]);

    // Completed codemode with incomplete nested capture or nested bash marks partial
    const partialCalls: string[] = [];
    expect(interruptedWork([
      { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "cm3", name: "codemode" }] } },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "cm3",
          toolName: "codemode",
          isError: false,
          nestedCalls: { complete: false, calls: [{ id: "cm3/1", name: "read", status: "ok" }] }
        }
      }
    ], 0, partialCalls, affectsFiles)).toEqual({ uncertain: false, partial: true });
  });

  it("parses /goal edit variants and supports mid-flight active editing with steering", async () => {
    expect(parseGoalArgs("edit --max-rounds 35 优化错误提示并补测")).toEqual({
      action: "edit",
      objective: "优化错误提示并补测",
      maxRounds: 35,
      hasMaxRounds: true
    });
    expect(parseGoalArgs("update 只更新目标描述")).toEqual({
      action: "edit",
      objective: "只更新目标描述",
      maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
      hasMaxRounds: false
    });
    expect(parseGoalInvocation("/goal edit -n 45")).toEqual({
      action: "edit",
      objective: "",
      maxRounds: 45,
      hasMaxRounds: true
    });

    const h = createHarness();
    await h.commands.get("goal")!.handler("--max-rounds 5 初始目标", h.ctx);
    await h.emit("before_agent_start", { systemPrompt: "BASE" });
    // Advance to round 3
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    expect(JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!)).toMatchObject({ round: 3, maxRounds: 5, goal: "初始目标" });

    // Edit while streaming (!ctx.isIdle()): floors maxRounds >= round, resets failures, and steers immediately
    const busyCtx = { ...h.ctx, isIdle: () => false };
    await h.commands.get("goal")!.handler("edit --max-rounds 2 中途调整后的目标", busyCtx);
    const updatedStatus = JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!);
    expect(updatedStatus).toMatchObject({ round: 3, maxRounds: 3, goal: "中途调整后的目标", active: true });
    expect(h.userMessages.at(-1)).toMatchObject({
      opts: { deliverAs: "steer" }
    });
    expect(h.userMessages.at(-1)?.text).toContain("Updated Objective: 中途调整后的目标");
    expect(h.userMessages.at(-1)?.text).toContain("Previous Objective: 初始目标");

    // Next before_agent_start injects the updated objective into systemPrompt
    const nextStart = (await h.emit("before_agent_start", { systemPrompt: "BASE" })) as { systemPrompt: string };
    expect(nextStart.systemPrompt).toContain("Active Objective: 中途调整后的目标");
    expect(nextStart.systemPrompt).toContain("Round limit: 3");

    // Internal _edit JSON handles newlines and steer=false cleanly
    const countBeforeSilentEdit = h.userMessages.length;
    await h.commands.get("goal")!.handler(
      `_edit ${JSON.stringify({ goal: "第一行需求\n--max-rounds 99 不是参数", maxRounds: 12, steer: false })}`,
      busyCtx
    );
    expect(JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!)).toMatchObject({
      round: 3,
      maxRounds: 12,
      goal: "第一行需求\n--max-rounds 99 不是参数"
    });
    expect(h.userMessages).toHaveLength(countBeforeSilentEdit);
  });

  it("edits a paused/recoverable goal in place and resumes with the updated objective and round budget", async () => {
    const h = createHarness();
    await h.commands.get("goal")!.handler("--max-rounds 4 原始暂停目标", h.ctx);
    await h.emit("before_agent_start", { systemPrompt: "BASE" });
    await h.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] }); // now round 2
    await h.tools.get("goal_blocked")!.execute("tc-blk", { reason: "等待用户补充需求" }, undefined, undefined, h.ctx);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    expect(JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!)).toMatchObject({
      goal: "原始暂停目标",
      round: 2,
      maxRounds: 4
    });

    const msgCountBeforeEdit = h.userMessages.length;
    // Lowering maxRounds below current round (2) floors to round so recovery stays valid
    await h.commands.get("goal")!.handler(
      `_edit ${JSON.stringify({ goal: "修订后的暂停目标", maxRounds: 1 })}`,
      h.ctx
    );
    expect(h.userMessages).toHaveLength(msgCountBeforeEdit);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    const recoveryAfterFloor = JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!);
    expect(recoveryAfterFloor).toMatchObject({ goal: "修订后的暂停目标", round: 2, maxRounds: 2 });

    // Raising maxRounds to 15 allows continuing seamlessly at round 3/15
    await h.commands.get("goal")!.handler("edit --max-rounds 15", h.ctx);
    expect(JSON.parse(h.statuses.get(GOAL_RECOVERY_KEY)!)).toMatchObject({
      goal: "修订后的暂停目标",
      round: 2,
      maxRounds: 15
    });

    await h.commands.get("goal")!.handler("resume", h.ctx);
    expect(JSON.parse(h.statuses.get(GOAL_STATUS_KEY)!)).toMatchObject({
      goal: "修订后的暂停目标",
      round: 3,
      maxRounds: 15,
      active: true
    });
    expect(h.userMessages.at(-1)?.text).toContain("修订后的暂停目标");
  });

  it("warns cleanly when /goal edit is invoked with no active or paused goal", async () => {
    const h = createHarness();
    await h.commands.get("goal")!.handler("edit 不会生效", h.ctx);
    expect(h.statuses.get(GOAL_STATUS_KEY)).toBeUndefined();
    expect(h.statuses.get(GOAL_RECOVERY_KEY)).toBeUndefined();
    expect(h.notifications.at(-1)).toMatchObject({ level: "warning" });
  });

  it("classifies Pi 1.12.0 sign-in-again model failures as auth errors", () => {
    expect(modelFailure("Your Google AI Ultra plan sign-in is no longer valid. Please sign in again.")).toBe("auth");
    expect(modelFailure("Insufficient authentication scopes. Please sign in again.")).toBe("auth");
    expect(modelFailure("Sign in to Radius again")).toBe("auth");
    expect(modelFailure("Request timed out")).toBe("network");
  });
});
