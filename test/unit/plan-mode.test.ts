import { describe, expect, it, vi } from "vitest";
import permissionGuardExtension, { PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import planModeExtension, {
  PLAN_STATE_CUSTOM_TYPE,
  PLAN_STATUS_KEY,
  parsePlanArgs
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
        last = await fn(event, ctx);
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
