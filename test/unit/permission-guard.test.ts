import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import permissionGuardExtension, {
  AUTO_DECISION_STATUS_KEY,
  classifyRiskyToolCall,
  computeEffectiveActiveTools,
  isToolAllowedInReadOnly,
  PERMISSION_COMMAND,
  PERMISSION_LOCK_EVENT,
  PERMISSION_STATE_CUSTOM_TYPE,
  PERMISSION_STATUS_KEY,
  readExtensionPermissionMode,
  sanitizeClassifierInput,
  supportsProviderToolGuard
} from "../../extensions/permission-guard.mjs";
import {
  isToolListStrictlyReadOnly,
  supportsPiToolGuard
} from "../../src/shared/provider-capabilities.js";
import { SubagentManager } from "../../src/server/subagent-manager.js";

const REMEMBER = "本会话记住此类操作（精确范围）";
const RULE_ENTRY_TYPE = "pi-studio-permission-rule";

const ALL_TOOLS = [
  { name: "read", exposure: "direct" },
  { name: "bash", exposure: "direct" },
  { name: "edit", exposure: "direct" },
  { name: "write", exposure: "direct" },
  { name: "grep", exposure: "direct" },
  { name: "find", exposure: "direct" },
  { name: "ls", exposure: "direct" },
  { name: "codemode", exposure: "codemode" },
  { name: "ask_question", exposure: "direct" },
  { name: "plan_ready", exposure: "direct" },
  { name: "run_subagent", exposure: "direct" },
  { name: "custom_mcp_write", exposure: "direct" },
  { name: "secret_hidden", exposure: "hidden" }
];

function createPermissionHarness(
  branchEntries: unknown[] = [],
  options?: {
    cwd?: string;
    hasUI?: boolean;
    modelProvider?: string;
    sessionId?: string;
    activeTools?: string[];
    selectImpl?: (title: string, opts: string[], cfg?: { timeout?: number }) => Promise<string | undefined>;
  }
) {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const busListeners = new Map<string, Set<(payload: unknown) => void>>();
  let activeTools = options?.activeTools ?? ["read", "bash", "edit", "write", "grep", "find", "ls", "ask_question", "plan_ready"];
  const setActiveTools = vi.fn((next: string[]) => {
    activeTools = [...next];
  });
  const statuses = new Map<string, string | undefined>();
  const notices: Array<{ msg: string; level?: string }> = [];
  const entries = [...branchEntries];
  let branch = entries;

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
    registerCommand(name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) {
      commands.set(name, def);
    },
    appendEntry(customType: string, data: unknown) {
      const entry = { type: "custom", id: `e-${entries.length}`, customType, data };
      entries.push(entry);
      if (branch !== entries) branch.push(entry);
    },
    getAllTools: () => ALL_TOOLS,
    getActiveTools: () => [...activeTools],
    setActiveTools
  };

  const select = vi.fn(
    options?.selectImpl ?? (async () => undefined)
  );

  const ctx = {
    cwd: options?.cwd,
    hasUI: options?.hasUI ?? true,
    model: options?.modelProvider ? { provider: options.modelProvider } : { provider: "openai" },
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => entries,
      getSessionId: () => options?.sessionId
    },
    ui: {
      setStatus(key: string, value?: string) {
        statuses.set(key, value);
      },
      notify(msg: string, level?: string) {
        notices.push({ msg, level });
      },
      select
    }
  };

  permissionGuardExtension(pi);

  return {
    pi,
    ctx,
    statuses,
    notices,
    entries,
    setBranch: (next: unknown[]) => { branch = [...next]; },
    select,
    setActiveTools,
    getActiveTools: () => [...activeTools],
    async runCommand(name: string, args: string) {
      const cmd = commands.get(name);
      if (!cmd) throw new Error(`Missing command ${name}`);
      await cmd.handler(args, ctx);
    },
    async emit(eventName: string, event: unknown) {
      let result: unknown;
      for (const fn of handlers.get(eventName) ?? []) {
        result = await fn(event, ctx);
      }
      return result;
    }
  };
}

class FakeSubagentRpc extends EventEmitter {
  static instances: FakeSubagentRpc[] = [];
  readonly opts: any;
  alive = true;

  constructor(opts: any) {
    super();
    this.opts = opts;
    FakeSubagentRpc.instances.push(this);
  }

  get isAlive() {
    return this.alive;
  }

  async start() {}

  async sendCommand(cmd: any) {
    if (cmd.type === "prompt") {
      setTimeout(() => {
        if (!this.alive) return;
        this.emit("event", {
          type: "agent_settled",
          aborted: false,
          messages: [{ role: "assistant", content: [{ type: "text", text: "ok" }] }]
        });
      }, 5);
    }
    return { success: true };
  }

  async shutdown() {
    this.alive = false;
  }
}

describe("permission-guard & provider capabilities", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.PI_STUDIO_FORCE_READ_ONLY;
    while (cleanups.length > 0) cleanups.pop()!();
  });

  it("identifies unsupported ACP providers and enforces strict read-only tool allowlists", () => {
    expect(supportsPiToolGuard("openai")).toBe(true);
    expect(supportsPiToolGuard("anthropic")).toBe(true);
    expect(supportsPiToolGuard("qoder-acp")).toBe(false);
    expect(supportsPiToolGuard("antigravity-acp")).toBe(false);
    expect(supportsPiToolGuard("custom-acp")).toBe(false);
    expect(supportsProviderToolGuard("qoder-acp")).toBe(false);

    expect(isToolListStrictlyReadOnly(["read", "grep", "find", "ls"])).toBe(true);
    expect(isToolListStrictlyReadOnly(["read", "write"])).toBe(false);
    expect(isToolListStrictlyReadOnly(["read", "bash"])).toBe(false);
    expect(isToolListStrictlyReadOnly(["read", "unknown_custom_tool"])).toBe(false);
    expect(isToolListStrictlyReadOnly([])).toBe(false);

    expect(isToolAllowedInReadOnly("read")).toBe(true);
    expect(isToolAllowedInReadOnly("plan_ready")).toBe(true);
    expect(isToolAllowedInReadOnly("write")).toBe(false);
    expect(isToolAllowedInReadOnly("codemode")).toBe(false);
    expect(isToolAllowedInReadOnly("custom_mcp_write")).toBe(false);
  });

  it("syncs only inherited modes without writing branch entries or accepting a supplied default", async () => {
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perm-default-"));
    cleanups.push(() => fs.rmSync(agentDir, { recursive: true, force: true }));
    vi.stubEnv("PI_STUDIO_AGENT_DIR", agentDir);
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY", undefined);
    vi.stubEnv("PI_STUDIO_INITIAL_PERMISSION_MODE", "invalid");
    vi.stubEnv("PI_STUDIO_DRAFT_PERMISSION_MODE", undefined);
    const settingsDir = path.join(agentDir, "pi-studio");
    fs.mkdirSync(settingsDir);
    const settingsPath = path.join(settingsDir, "permissions.json");
    const h = createPermissionHarness();
    const permissionStatus = () => JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!);
    await h.emit("session_start", {});
    expect(permissionStatus()).toMatchObject({ baseMode: "ask-risky", explicitMode: false });

    fs.writeFileSync(settingsPath, '{"defaultMode":"read-only"}');
    await h.runCommand(PERMISSION_COMMAND, "_sync-default standard");
    expect(permissionStatus().baseMode).toBe("ask-risky");
    await h.runCommand(PERMISSION_COMMAND, "_sync-default");
    expect(permissionStatus()).toMatchObject({ baseMode: "read-only", explicitMode: false });
    expect(h.entries).toEqual([]);
    expect(h.getActiveTools()).not.toContain("write");

    fs.writeFileSync(settingsPath, "{ invalid JSON");
    await h.runCommand(PERMISSION_COMMAND, "_sync-default");
    expect(permissionStatus()).toMatchObject({ baseMode: "ask-risky", explicitMode: false });
    expect(h.getActiveTools()).toContain("write");

    await h.runCommand(PERMISSION_COMMAND, "ask");
    fs.writeFileSync(settingsPath, '{"defaultMode":"standard"}');
    await h.runCommand(PERMISSION_COMMAND, "_sync-default");
    expect(permissionStatus()).toMatchObject({ baseMode: "ask-risky", explicitMode: true });
    expect(h.entries).toHaveLength(1);
  });

  it("blocks write, bash, unknown, and nested codemode tool calls during read-only locks", async () => {
    const h = createPermissionHarness();
    await h.emit("session_start", {});
    expect(h.getActiveTools()).toContain("write");

    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: true, ctx: h.ctx });

    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!)).toMatchObject({
      effectiveReadOnly: true,
      locks: ["plan"]
    });
    expect(h.getActiveTools()).not.toContain("write");
    expect(h.getActiveTools()).not.toContain("bash");
    expect(h.getActiveTools()).toContain("read");

    expect(await h.emit("tool_call", { toolName: "read", input: { path: "README.md" } })).toBeUndefined();
    expect(await h.emit("tool_call", { toolName: "write", input: { path: "a.txt" } })).toMatchObject({ block: true });
    expect(
      await h.emit("tool_call", {
        toolName: "edit",
        parentToolCallId: "codemode-call-1",
        input: { path: "a.txt" }
      })
    ).toMatchObject({ block: true });
    expect(
      await h.emit("tool_call", {
        toolName: "custom_mcp_write",
        parentToolCallId: "codemode-call-2",
        input: {}
      })
    ).toMatchObject({ block: true });

    // Releasing lock recomputes tools without restoring stale hidden tools
    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: false, ctx: h.ctx });
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(false);
    expect(h.getActiveTools()).toContain("write");
    expect(
      computeEffectiveActiveTools(["read", "grep"], {
        effectiveReadOnly: false,
        baseActiveTools: ["read", "write", "grep"]
      })
    ).toEqual(["read", "grep"]);
  });

  it("restores only the native tools active before planning in the same session and tool configuration", async () => {
    const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"pi-plan-guard-"));
    cleanups.push(()=>fs.rmSync(cwd,{recursive:true,force:true}));
    vi.stubEnv("PI_STUDIO_AGENT_DIR",cwd);
    vi.stubEnv("PI_STUDIO_INITIAL_PERMISSION_MODE","standard");
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY",undefined);
    const start = async (sessionId:string,activeTools:string[])=>{
      const h=createPermissionHarness([],{sessionId,activeTools,cwd});
      await h.emit("session_start",{});
      return h;
    };
    vi.stubEnv("PI_STUDIO_PLAN_TRUST","saved_approved");
    const initial=await start("s",["read","bash","edit","custom_mcp_write"]);
    let saved:unknown;
    initial.pi.events.emit(PERMISSION_LOCK_EVENT,{owner:"plan",active:true,ctx:initial.ctx,
      capture:(data:unknown)=>{saved=data;}});
    expect(saved).toMatchObject({names:["bash","edit"]});
    const restore=async (sessionId:string)=>{
      const h=await start(sessionId,["read"]);
      h.pi.events.emit(PERMISSION_LOCK_EVENT,{owner:"plan",active:true,ctx:h.ctx,toolSelection:saved});
      expect(h.getActiveTools()).not.toContain("bash");
      h.pi.events.emit(PERMISSION_LOCK_EVENT,{owner:"plan",active:false,ctx:h.ctx});
      return h.getActiveTools();
    };
    expect(await restore("s")).toEqual(["read","bash","edit"]);
    expect(await restore("fork")).toEqual(["read"]);
    for (const trust of ["saved_denied","no-approve","untrusted_skipped",undefined]) {
      vi.stubEnv("PI_STUDIO_PLAN_TRUST",trust);
      expect(await restore("s")).toEqual(["read"]);
    }
    vi.stubEnv("PI_STUDIO_PLAN_TRUST","saved_approved");
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY","1");
    expect(await restore("s")).not.toContain("bash");
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY",undefined);
    fs.writeFileSync(path.join(cwd,"settings.json"),JSON.stringify({defaultTools:["read"]}));
    expect(await restore("s")).toEqual(["read"]);
  });

  it("keeps a stable ordered loadout, but repairs drift while read-only", async () => {
    vi.stubEnv("PI_STUDIO_INITIAL_PERMISSION_MODE","standard");
    vi.stubEnv("PI_STUDIO_DRAFT_PERMISSION_MODE",undefined);
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY",undefined);
    const h = createPermissionHarness([],{activeTools:["write","read"]});
    await h.emit("session_start",{});
    await h.emit("before_agent_start",{});
    expect(h.setActiveTools).not.toHaveBeenCalled();
    await h.runCommand(PERMISSION_COMMAND,"read-only");
    const safe = h.getActiveTools();
    expect(safe).not.toContain("write");
    h.pi.setActiveTools([...safe,"write"]);
    await h.emit("before_agent_start",{});
    expect(h.getActiveTools()).toEqual(safe);
    h.setActiveTools.mockClear();
    await h.emit("before_agent_start",{});
    expect(h.setActiveTools).not.toHaveBeenCalled();
  });

  it.each(["inherited", "draft", "persisted"])("restores the exact active loadout after %s read-only startup", async (source) => {
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY", undefined);
    vi.stubEnv("PI_STUDIO_AGENT_DIR", source === "draft" ? os.tmpdir() : undefined);
    vi.stubEnv("PI_STUDIO_INITIAL_PERMISSION_MODE", source === "inherited" ? "read-only" : "standard");
    vi.stubEnv("PI_STUDIO_DRAFT_PERMISSION_MODE", source === "draft" ? "read-only" : undefined);
    const activeTools = ["write", "read"];
    const h = createPermissionHarness(source === "persisted" ? [{
      type: "custom", customType: PERMISSION_STATE_CUSTOM_TYPE, data: { baseMode: "read-only" }
    }] : [], { activeTools });
    await h.emit("session_start", {});
    const status = () => JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!);
    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: false, ctx: h.ctx });
    expect(status()).toMatchObject({ effectiveReadOnly: true, explicitMode: source !== "inherited" });
    expect(h.getActiveTools()).not.toContain("write");
    expect(await h.emit("tool_call", { toolName: "write", input: { path: "sample.txt" } })).toMatchObject({ block: true });

    await h.runCommand(PERMISSION_COMMAND, "standard");
    expect(status()).toMatchObject({ baseMode: "standard", effectiveReadOnly: false, explicitMode: true });
    expect(h.getActiveTools()).toEqual(activeTools);
  });

  it("does not change mode, provenance, or active tools until the mode entry is appended", async () => {
    vi.stubEnv("PI_STUDIO_FORCE_READ_ONLY", undefined);
    vi.stubEnv("PI_STUDIO_DRAFT_PERMISSION_MODE", undefined);
    vi.stubEnv("PI_STUDIO_INITIAL_PERMISSION_MODE", "read-only");
    const h = createPermissionHarness([], { activeTools: ["read", "write"] });
    await h.emit("session_start", {});
    const statusBefore = h.statuses.get(PERMISSION_STATUS_KEY);
    const readOnlyTools = h.getActiveTools();
    const append = vi.spyOn(h.pi, "appendEntry").mockImplementationOnce(() => {
      expect(readExtensionPermissionMode(h.pi)).toBe("read-only");
      throw new Error("session is not writable");
    });

    await expect(h.runCommand(PERMISSION_COMMAND, "standard")).rejects.toThrow("session is not writable");
    expect(h.entries).toEqual([]);
    expect(h.statuses.get(PERMISSION_STATUS_KEY)).toBe(statusBefore);
    expect(readExtensionPermissionMode(h.pi)).toBe("read-only");
    expect(h.getActiveTools()).toEqual(readOnlyTools);
    expect(await h.emit("tool_call", { toolName: "write", input: { path: "sample.txt" } })).toMatchObject({ block: true });

    await h.runCommand(PERMISSION_COMMAND, "standard");
    expect(append).toHaveBeenLastCalledWith(PERMISSION_STATE_CUSTOM_TYPE, expect.objectContaining({ baseMode: "standard" }));
    expect(h.getActiveTools()).toEqual(["read", "write"]);
  });

  it("blocks overridden researcher roles and ACP providers in SubagentManager readOnlyOnly mode", async () => {
    FakeSubagentRpc.instances = [];
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perm-sub-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    // Override built-in researcher in global agentDir with a write tool!
    const agentsDir = path.join(tmp, "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, "researcher.md"),
      `---\nname: researcher\ndescription: "Overridden"\ntools: read, write, bash\n---\nBody\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(agentsDir, "auditor.md"),
      `---\nname: auditor\ndescription: "Pure read"\ntools: read, grep, find, ls\n---\nAudit cleanly.\n`,
      "utf8"
    );

    const mgr = new SubagentManager({ rpcFactory: (opts) => new FakeSubagentRpc(opts) as any });
    const batch = await mgr.dispatchBatch({
      sessionKey: "s-ro",
      cwd: tmp,
      agentDir: tmp,
      piBin: "fake-pi",
      readOnlyOnly: true,
      parentModel: { provider: "openai", id: "gpt-5" },
      tasks: [
        { role: "researcher", task: "should be blocked because researcher was overridden with write+bash" },
        { role: "auditor", task: "should be blocked if using ACP", model: "qoder-acp/qoder-model" },
        { role: "auditor", task: "safe read-only task" }
      ]
    });

    expect(batch.runs[0]!.summary.status).toBe("error");
    expect(batch.runs[0]!.summary.errorMessage).toContain("researcher");
    expect(batch.runs[1]!.summary.status).toBe("error");
    expect(batch.runs[1]!.summary.errorMessage).toContain("qoder-acp");
    expect(batch.runs[2]!.summary.status).toBe("completed");
    expect(FakeSubagentRpc.instances).toHaveLength(1);
    expect(FakeSubagentRpc.instances[0]!.opts.extraEnv?.PI_STUDIO_FORCE_READ_ONLY).toBe("1");
    expect(FakeSubagentRpc.instances[0]!.opts.extraArgs.join(" ")).toContain("permission-guard.mjs");
  });

  it("stays in parity with shared provider-capabilities and resets baseline tools on session_switch", async () => {
    expect(supportsProviderToolGuard("qoder-acp")).toBe(supportsPiToolGuard("qoder-acp"));
    expect(supportsProviderToolGuard("openai")).toBe(supportsPiToolGuard("openai"));
    expect(isToolAllowedInReadOnly("write")).toBe(false);
    expect(isToolListStrictlyReadOnly(["read", "grep", "find", "ls"])).toBe(true);

    const h = createPermissionHarness();
    await h.emit("session_start", {});
    expect(h.getActiveTools()).toContain("write");
    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: true, ctx: h.ctx });
    expect(h.getActiveTools()).not.toContain("write");

    await h.emit("session_switch", {});
    expect(h.getActiveTools()).toContain("write");
    expect(h.getActiveTools()).not.toContain("custom_mcp_write");

    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: true, ctx: h.ctx });
    h.pi.setActiveTools(["read"]); // Pi supplies a different loadout for the next session.
    await h.emit("session_switch", {});
    expect(h.getActiveTools()).toEqual(["read"]);
  });

  it("restores exact grants after process replacement without leaking to a fork or another branch", async () => {
    const sessionId = "original-session";
    const accept = async () => REMEMBER;
    const event = { toolName: "bash", input: { command: "git push origin main" } };
    const original = createPermissionHarness([], { sessionId, selectImpl: accept });
    await original.emit("session_start", {});
    await original.runCommand(PERMISSION_COMMAND, "ask-risky");
    const branchBeforeApproval = original.entries.slice();
    expect(await original.emit("tool_call", event)).toBeUndefined();
    expect(original.entries.at(-1)).toMatchObject({
      customType: RULE_ENTRY_TYPE,
      data: { version: 2, action: "allow", digest: expect.stringMatching(/^[a-f0-9]{64}$/) }
    });
    expect(JSON.stringify(original.entries)).not.toContain(event.input.command);

    const resumed = createPermissionHarness(original.entries, { sessionId });
    const status = () => JSON.parse(resumed.statuses.get(PERMISSION_STATUS_KEY)!);
    await resumed.emit("session_start", {});
    expect(status().sessionRuleCount).toBe(1);
    expect(await resumed.emit("tool_call", event)).toBeUndefined();
    expect(resumed.select).not.toHaveBeenCalled();
    expect(await resumed.emit("tool_call", { ...event, toolName: "powershell" })).toMatchObject({ block: true });
    for (const input of [{ command: "git push origin other" }, { ...event.input, timeout: 120 }, { command: "git  push origin main" }]) {
      expect(await resumed.emit("tool_call", { ...event, input })).toMatchObject({ block: true });
    }

    const fork = createPermissionHarness(original.entries, { sessionId: "forked-session" });
    await fork.emit("session_start", {});
    expect(await fork.emit("tool_call", event)).toMatchObject({ block: true });

    resumed.setBranch(branchBeforeApproval);
    await resumed.emit("session_tree", {});
    expect(status().sessionRuleCount).toBe(0);
    expect(await resumed.emit("tool_call", event)).toMatchObject({ block: true });
    await resumed.runCommand(PERMISSION_COMMAND, "clear-rules");
    expect(resumed.entries.at(-1)).toMatchObject({ customType: RULE_ENTRY_TYPE, data: { version: 2, action: "clear" } });
    resumed.setBranch(original.entries);
    await resumed.emit("session_tree", {});
    expect(await resumed.emit("tool_call", event)).toMatchObject({ block: true });
    const afterClear = createPermissionHarness(resumed.entries, { sessionId });
    afterClear.setBranch(original.entries);
    await afterClear.emit("session_start", {});
    expect(await afterClear.emit("tool_call", event)).toMatchObject({ block: true });

    const afterLegacyClear = createPermissionHarness([...original.entries, {
      type: "custom", id: "legacy-clear", customType: RULE_ENTRY_TYPE, data: { sessionId, action: "clear" }
    }], { sessionId });
    afterLegacyClear.setBranch(original.entries);
    await afterLegacyClear.emit("session_start", {});
    expect(await afterLegacyClear.emit("tool_call", event)).toMatchObject({ block: true });
  });

  it("ignores both unversioned and v1 broad grant entries", async () => {
    const sessionId = "legacy-session";
    const cwd = fs.realpathSync.native(process.cwd());
    const legacyDigest = (toolName: string, ruleKey: string) => createHash("sha256")
      .update(JSON.stringify([toolName, cwd, ruleKey])).digest("hex");
    const h = createPermissionHarness([
      { type: "custom", customType: PERMISSION_STATE_CUSTOM_TYPE, data: { baseMode: "ask-risky" } },
      {
        type: "custom", id: "unversioned", customType: RULE_ENTRY_TYPE,
        data: { sessionId, digest: legacyDigest("custom_mcp_write", "tool:custom_mcp_write:project") }
      },
      {
        type: "custom", id: "v1", customType: RULE_ENTRY_TYPE,
        data: { sessionId, version: 1, action: "allow", digest: legacyDigest("run_subagent", "subagent:run_subagent:coder") }
      }
    ], { sessionId, cwd });
    await h.emit("session_start", {});
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).sessionRuleCount).toBe(0);
    expect(await h.emit("tool_call", { toolName: "custom_mcp_write", input: { name: "project", value: "new" } })).toMatchObject({ block: true });
    expect(await h.emit("tool_call", { toolName: "run_subagent", input: { role: "coder", task: "different work" } })).toMatchObject({ block: true });
  });

  it("remembers generic and subagent calls only with their exact parameters", async () => {
    vi.stubEnv("PI_STUDIO_TURN_SNAPSHOT_DIR", undefined);
    vi.stubEnv("PI_STUDIO_AUTHORIZED_ROOTS", JSON.stringify([process.cwd()]));
    const sessionId = "exact-input";
    const generic = { toolName: "custom_mcp_write", input: { path: "project", options: { status: "private" } } };
    const single = { toolName: "run_subagent", input: { role: "coder", task: "approved task", model: "openai/gpt-5" } };
    const batch = { toolName: "run_subagents", input: { tasks: [single.input, { role: "coder", task: "another task" }] } };
    const h = createPermissionHarness([], { sessionId, selectImpl: async () => REMEMBER });
    await h.emit("session_start", {});
    await h.runCommand(PERMISSION_COMMAND, "ask-risky");
    for (const call of [generic, single, batch]) expect(await h.emit("tool_call", call)).toBeUndefined();
    expect(JSON.stringify(h.entries)).not.toContain(single.input.task);

    const resumed = createPermissionHarness(h.entries, { sessionId });
    await resumed.emit("session_start", {});
    for (const call of [generic, single, batch]) expect(await resumed.emit("tool_call", structuredClone(call))).toBeUndefined();
    expect(resumed.select).not.toHaveBeenCalled();
    for (const call of [
      { ...generic, input: { ...generic.input, options: { status: "public" } } },
      { ...single, input: { ...single.input, task: "different task" } },
      { ...single, input: { ...single.input, model: "other/provider" } },
      { ...batch, input: { tasks: [...batch.input.tasks].reverse() } }
    ]) {
      expect(await resumed.emit("tool_call", call)).toMatchObject({ block: true });
    }
    vi.stubEnv("PI_STUDIO_AUTHORIZED_ROOTS", JSON.stringify([os.tmpdir()]));
    expect(await resumed.emit("tool_call", generic)).toMatchObject({ block: true });
  });

  it("offers only one-time approval for missing, malformed, or ambiguous arguments", async () => {
    const h = createPermissionHarness([], { sessionId: "ambiguous", selectImpl: async () => REMEMBER });
    await h.emit("session_start", {});
    await h.runCommand(PERMISSION_COMMAND, "ask-risky");
    for (const call of [
      { toolName: "", input: { name: "target" } },
      { toolName: "custom_mcp_write", input: {} },
      { toolName: "custom_mcp_write", input: { name: "target", payload: undefined } },
      { toolName: "run_subagent", input: { role: "coder" } },
      { toolName: "run_subagents", input: { tasks: [{ role: "coder" }] } },
      { toolName: "write", input: { content: "unknown target" } },
      { toolName: "edit", input: { path: "file:///%ZZ" } }
    ]) {
      expect(await h.emit("tool_call", call)).toMatchObject({ block: true });
      expect(h.select.mock.lastCall?.[1]).toEqual(["仅本次允许", "拒绝执行"]);
    }
    h.select.mockResolvedValueOnce("仅本次允许");
    expect(await h.emit("tool_call", { toolName: "custom_mcp_write", input: {} })).toBeUndefined();
    expect(h.entries).toHaveLength(1); // only the permission mode
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).sessionRuleCount).toBe(0);
  });

  it("remembers only ordinary writes directly in an explicitly approved outside directory", async () => {
    const makeDir = () => {
      const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perm-dir-")));
      cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
      return dir;
    };
    const cwd = makeDir();
    const outside = makeDir();
    const anotherDir = makeDir();
    fs.mkdirSync(path.join(outside, "not-a-file"));
    fs.symlinkSync(outside, path.join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
    vi.stubEnv("PI_STUDIO_TURN_SNAPSHOT_DIR", undefined);
    vi.stubEnv("PI_STUDIO_AUTHORIZED_ROOTS", JSON.stringify([cwd]));
    const sessionId = "write-directory";
    const h = createPermissionHarness([], { cwd, sessionId, selectImpl: async () => REMEMBER });
    await h.emit("session_start", {});
    await h.runCommand(PERMISSION_COMMAND, "ask-risky");
    expect(await h.emit("tool_call", {
      toolName: "write", input: { path: path.join(outside, "first.txt"), content: "secret payload" }
    })).toBeUndefined();
    expect(h.select.mock.lastCall?.[0]).toContain(`本会话授权范围：仅 ${outside} `);
    expect(JSON.stringify(h.entries)).not.toContain("secret payload");

    const resumed = createPermissionHarness(h.entries, { cwd, sessionId });
    await resumed.emit("session_start", {});
    const sibling = { path: path.join(outside, "second.txt"), content: "different content" };
    expect(await resumed.emit("tool_call", { toolName: "write", input: sibling })).toBeUndefined();
    expect(resumed.select).not.toHaveBeenCalled();
    for (const input of [
      { ...sibling, path: path.join(outside, "nested", "second.txt") },
      { ...sibling, path: path.join(outside, ".env") },
      { ...sibling, path: path.join(outside, "not-a-file") },
      { ...sibling, path: path.join(anotherDir, "second.txt") },
      { ...sibling, path: path.join("linked", "second.txt") },
      { ...sibling, otherPath: path.join(anotherDir, "unexpected.txt") }
    ]) {
      expect(await resumed.emit("tool_call", { toolName: "write", input })).toMatchObject({ block: true });
    }
    expect(await resumed.emit("tool_call", { toolName: "edit", input: sibling })).toMatchObject({ block: true });
  });

  it("matches remembered write-directory digests case-insensitively on Windows only", async () => {
    const makeDir = () => {
      const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perm-case-")));
      cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
      return dir;
    };
    const cwd = makeDir();
    const outside = makeDir();
    vi.stubEnv("PI_STUDIO_TURN_SNAPSHOT_DIR", undefined);
    vi.stubEnv("PI_STUDIO_AUTHORIZED_ROOTS", JSON.stringify([cwd]));

    const runCase = async (platform: NodeJS.Platform) => {
      const spy = vi.spyOn(process, "platform", "get").mockReturnValue(platform);
      try {
        const h = createPermissionHarness([], { cwd, sessionId: `case-${platform}`, selectImpl: async () => REMEMBER });
        await h.emit("session_start", {});
        await h.runCommand(PERMISSION_COMMAND, "ask-risky");
        expect(await h.emit("tool_call", {
          toolName: "write",
          input: { path: path.join(outside, "OutDir", "first.txt"), content: "a" }
        })).toBeUndefined();
        expect(h.select.mock.lastCall?.[0]).toContain(path.join(outside, "OutDir"));

        const resumed = createPermissionHarness(h.entries, { cwd, sessionId: `case-${platform}` });
        await resumed.emit("session_start", {});
        return resumed.emit("tool_call", {
          toolName: "write",
          input: { path: path.join(outside, "outdir", "second.txt"), content: "b" }
        });
      } finally {
        spy.mockRestore();
      }
    };

    expect(await runCase("win32")).toBeUndefined();
    expect(await runCase("linux")).toMatchObject({ block: true });
  });

  it("checks Pi's interior Unicode spaces without dropping the legacy path check", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perm-path-"));
    cleanups.push(() => fs.rmSync(temp, { recursive: true, force: true }));
    const cwd = path.join(temp, "root");
    const outside = path.join(temp, "outside");
    fs.mkdirSync(cwd);
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(cwd, "has space"), process.platform === "win32" ? "junction" : "dir");
    for (const toolName of ["write", "edit"]) {
      const escaped = classifyRiskyToolCall(toolName, { path: "@has\u202Fspace/example.txt" }, [cwd], cwd);
      expect(escaped.risky).toBe(true);
      expect(escaped.ruleKey).toBeUndefined();
      expect(classifyRiskyToolCall(toolName, { path: "@new\u00A0name.txt" }, [cwd], cwd).risky).toBe(false);
      expect(classifyRiskyToolCall(toolName, { path: "@ .env" }, [cwd], cwd).risky).toBe(true);
    }
  });

  it.skipIf(process.platform !== "win32")("does not create a remembered scope for differently resolved Windows shell paths", () => {
    const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-perm-win-path-")));
    cleanups.push(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const drive = cwd[0]!.toLowerCase();
    const suffix = cwd.slice(3).replaceAll("\\", "/");
    for (const prefix of [`/${drive}`, `/mnt/${drive}`, `/cygdrive/${drive}`]) {
      const alias = `${prefix}/${suffix}/example.txt`;
      const legacyRoot = path.dirname(path.resolve(cwd, alias));
      const risk = classifyRiskyToolCall("write", { path: alias }, [legacyRoot], cwd);
      expect(risk.risky).toBe(true);
      expect(risk.reason).toContain(path.join(cwd, "example.txt"));
      expect(risk.ruleKey).toBeUndefined();
    }
  });

  it("does not carry an in-flight approval across a branch change", async () => {
    let approve!: (choice: string) => void;
    const answer = new Promise<string>((resolve) => { approve = resolve; });
    const h = createPermissionHarness([], { sessionId: "session", selectImpl: () => answer });
    await h.emit("session_start", {});
    await h.runCommand(PERMISSION_COMMAND, "ask-risky");
    const pending = h.emit("tool_call", { toolName: "bash", input: { command: "git push origin main" } });
    expect(h.select).toHaveBeenCalledOnce();
    await h.emit("session_tree", {});
    approve(REMEMBER);
    expect(await pending).toMatchObject({ block: true });
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).sessionRuleCount).toBe(0);
  });

  it("ask-risky allows safe in-root writes/commands, intercepts risky actions with 60s default-deny, and scopes session rules", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ask-risky-"));
    const outsideDirA = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-outside-a-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    cleanups.push(() => fs.rmSync(outsideDirA, { recursive: true, force: true }));

    // Junctions exercise the same escape checks on Windows without requiring
    // Developer Mode or the privilege to create symbolic links.
    const junction = process.platform === "win32" ? "junction" : undefined;
    fs.symlinkSync(outsideDirA, path.join(tmp, "escape-link"), junction ?? "dir");
    fs.symlinkSync(path.join(outsideDirA, "nonexistent.txt"), path.join(tmp, "dangling-escape.txt"), junction ?? "file");

    const prevRootsEnv = process.env.PI_STUDIO_AUTHORIZED_ROOTS;
    process.env.PI_STUDIO_AUTHORIZED_ROOTS = JSON.stringify([tmp]);
    cleanups.push(() => {
      if (prevRootsEnv === undefined) delete process.env.PI_STUDIO_AUTHORIZED_ROOTS;
      else process.env.PI_STUDIO_AUTHORIZED_ROOTS = prevRootsEnv;
    });

    const choices: Array<string | undefined> = [];
    const h = createPermissionHarness([], {
      cwd: tmp,
      hasUI: true,
      selectImpl: async (_title, _opts, cfg) => {
        expect(cfg?.timeout).toBe(60_000);
        return choices.shift();
      }
    });

    await h.emit("session_start", {});
    await h.runCommand(PERMISSION_COMMAND, "ask-risky");
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!)).toMatchObject({
      baseMode: "ask-risky",
      effectiveReadOnly: false,
      sessionRuleCount: 0
    });

    // Safe operations execute without prompting select
    expect(await h.emit("tool_call", { toolName: "write", input: { path: "src/app.ts" } })).toBeUndefined();
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "git status" } })).toBeUndefined();
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } })).toBeUndefined();
    expect(h.select).not.toHaveBeenCalled();

    // Risky: sensitive files, symlinks, out-of-root writes, @/file:// prefixes, subagents, multi-redirects, and destructive shell commands
    expect(classifyRiskyToolCall("write", { path: ".git/config" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("edit", { path: "escape-link/evil.txt" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("write", { path: "dangling-escape.txt" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("write", { path: "@/etc/hosts" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("write", { path: "@.env" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("edit", { path: "file:///tmp/evil.txt" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("run_subagent", { role: "coder" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("bash", { command: "echo ok > src/ok.txt > .env" }, [tmp], tmp).risky).toBe(true);

    // Pi 1.11+ literal `@` and Unicode space paths (#12758): safe inside root, blocked if literal symlink escapes
    expect(classifyRiskyToolCall("write", { path: "@types/global.d.ts" }, [tmp], tmp).risky).toBe(false);
    expect(classifyRiskyToolCall("write", { path: "会議\u3000メモ.md" }, [tmp], tmp).risky).toBe(false);
    fs.symlinkSync(outsideDirA, path.join(tmp, "@escape-types"), junction ?? "dir");
    fs.symlinkSync(outsideDirA, path.join(tmp, "会議\u3000link"), junction ?? "dir");
    expect(classifyRiskyToolCall("write", { path: "@escape-types/evil.d.ts" }, [tmp], tmp).risky).toBe(true);
    expect(classifyRiskyToolCall("write", { path: "会議\u3000link/evil.md" }, [tmp], tmp).risky).toBe(true);

    // Timeout (undefined) fails closed
    choices.push(undefined);
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "git push origin main" } })
    ).toMatchObject({ block: true });

    // Explicit deny fails closed
    choices.push("拒绝执行");
    expect(
      await h.emit("tool_call", { toolName: "write", input: { path: "dangling-escape.txt" } })
    ).toMatchObject({ block: true });

    // Remember exact shell command rule: allows rm -rf ./dist again, still asks for rm -rf ~
    choices.push(REMEMBER);
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ./dist" } })
    ).toBeUndefined();
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).sessionRuleCount).toBe(1);
    const selectCountAfterFirst = h.select.mock.calls.length;
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ./dist" } })
    ).toBeUndefined();
    expect(h.select.mock.calls.length).toBe(selectCountAfterFirst);

    // Unrelated destructive target still prompts and fails closed on timeout
    choices.push(undefined);
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ~" } })
    ).toMatchObject({ block: true });
    expect(h.select.mock.calls.length).toBe(selectCountAfterFirst + 1);

    // Without a session identity, grants are memory-only and reset on branch/session switches.
    await h.emit("session_tree", {});
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!)).toMatchObject({
      baseMode: "ask-risky",
      sessionRuleCount: 0
    });
    await h.emit("session_switch", {});
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!)).toMatchObject({
      baseMode: "ask-risky",
      sessionRuleCount: 0
    });

    // Missing UI fails closed in ask-risky mode
    const headless = createPermissionHarness(h.entries, { cwd: tmp, hasUI: false });
    await headless.emit("session_start", {});
    expect(
      await headless.emit("tool_call", { toolName: "edit", input: { path: ".git/hooks/pre-commit" } })
    ).toMatchObject({ block: true });
  });

  it("manages codemode activation policy, honors user defaultTools exclusions, and guards models.generateImages", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-cm-perm-"));
    const agentDir = path.join(tmp, "agent");
    const cwd = path.join(tmp, "project");
    const policyFile = path.join(tmp, "codemode-policy");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(policyFile, "1", "utf8");
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    vi.stubEnv("PI_STUDIO_AGENT_DIR", agentDir);
    vi.stubEnv("PI_STUDIO_CODEMODE_POLICY", policyFile);
    vi.stubEnv("PI_STUDIO_AUTHORIZED_ROOTS", JSON.stringify([cwd]));

    // Policy "1" activates codemode in ask-risky/standard
    const h = createPermissionHarness([], { cwd, hasUI: false });
    await h.emit("session_start", {});
    expect(h.getActiveTools()).toContain("codemode");

    // Dynamic disable via policy file + _sync-codemode
    fs.writeFileSync(policyFile, "0", "utf8");
    await h.runCommand(PERMISSION_COMMAND, "_sync-codemode");
    expect(h.getActiveTools()).not.toContain("codemode");

    // Dynamic re-enable
    fs.writeFileSync(policyFile, "1", "utf8");
    await h.runCommand(PERMISSION_COMMAND, "_sync-codemode");
    expect(h.getActiveTools()).toContain("codemode");

    // Read-only mode & /plan lock still remove and fail-closed block codemode
    await h.runCommand(PERMISSION_COMMAND, "read-only");
    expect(h.getActiveTools()).not.toContain("codemode");
    expect(await h.emit("tool_call", { toolName: "codemode", input: { code: "return 1;" } })).toMatchObject({ block: true });

    await h.runCommand(PERMISSION_COMMAND, "ask-risky");
    expect(h.getActiveTools()).toContain("codemode");
    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: true, ctx: h.ctx });
    expect(h.getActiveTools()).not.toContain("codemode");
    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: false, ctx: h.ctx });
    expect(h.getActiveTools()).toContain("codemode");

    // ask-risky: outer codemode using tools.* is not double-prompted (nested tool_call hooks guard inner calls),
    // but models.generateImages bypasses tool_call hooks so it IS flagged risky.
    expect(classifyRiskyToolCall("codemode", { code: "return await tools.read({ path: 'a.txt' });" }, [cwd], cwd).risky).toBe(false);
    expect(classifyRiskyToolCall("codemode", { code: "return await models.generateImages({ prompt: 'cat' });" }, [cwd], cwd).risky).toBe(true);
    expect(await h.emit("tool_call", { toolName: "codemode", input: { code: "await tools.read({ path: 'a.txt' })" } })).toBeUndefined();
    expect(await h.emit("tool_call", { toolName: "codemode", input: { code: "await models.generateImages({ prompt: 'cat' })" } })).toMatchObject({ block: true });

    // Explicit user defaultTools exclusion in global settings.json is respected
    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultTools: ["read", "bash"] }), "utf8");
    const hExcluded = createPermissionHarness([], { cwd, hasUI: false });
    await hExcluded.emit("session_start", {});
    expect(hExcluded.getActiveTools()).not.toContain("codemode");

    // Project-level -codemode exclusion is respected only when project is trusted
    fs.rmSync(path.join(agentDir, "settings.json"));
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ defaultTools: ["-codemode"] }), "utf8");
    vi.stubEnv("PI_STUDIO_PLAN_TRUST", "deny");
    const hUntrusted = createPermissionHarness([], { cwd, hasUI: false });
    await hUntrusted.emit("session_start", {});
    expect(hUntrusted.getActiveTools()).toContain("codemode");

    vi.stubEnv("PI_STUDIO_PLAN_TRUST", "approve");
    const hTrusted = createPermissionHarness([], { cwd, hasUI: false });
    await hTrusted.emit("session_start", {});
    expect(hTrusted.getActiveTools()).not.toContain("codemode");
  });

  it("enforces Two-Tier Auto Mode: Tier-1 fast allow, hard-redline immunity, Tier-2 classify allow/deny, usage tracking, and fail-safe fallback", async () => {
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-auto-mode-")));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    vi.stubEnv("PI_STUDIO_AUTHORIZED_ROOTS", JSON.stringify([tmp]));
    vi.stubEnv("PI_STUDIO_OFFLINE", "0");

    // Redaction check before sending args to any classifier
    const redacted = sanitizeClassifierInput("write", {
      path: "config.ts",
      apiKey: "sk-12345678901234567890",
      note: "Bearer secret_token_value_1234567890",
      content: "x".repeat(500)
    });
    expect(redacted.apiKey).toBe("[REDACTED]");
    expect(redacted.note).toContain("[REDACTED]");
    expect(redacted.content).toBe("<500 chars omitted>");

    const classifyMock = vi.fn();
    const appendUsageMock = vi.fn();
    const h = createPermissionHarness([], {
      cwd: tmp,
      hasUI: true,
      selectImpl: async () => "拒绝执行"
    });
    (h.pi as any).appendUsage = appendUsageMock;
    (h.ctx as any).modelRegistry = {
      getAvailableOfType: vi.fn(async (type: string) =>
        type === "classifier" ? [{ provider: "local-cls", id: "safety-v1" }] : []
      ),
      classify: classifyMock
    };

    await h.emit("session_start", {});
    await h.runCommand(PERMISSION_COMMAND, "auto");
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!)).toMatchObject({
      baseMode: "auto",
      effectiveReadOnly: false
    });
    await h.emit("before_agent_start", { prompt: "Clean ./dist before rebuilding" });

    // Tier 1 safe: instant allow without calling classifier or select
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "git status" } })).toBeUndefined();
    expect(classifyMock).not.toHaveBeenCalled();
    expect(h.select).not.toHaveBeenCalled();

    // Tier 1 hard redline: NEVER consults classifier, always requires human select!
    expect(await h.emit("tool_call", { toolName: "write", input: { path: ".env", content: "A=1" } })).toMatchObject({ block: true });
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ~" } })).toMatchObject({ block: true });
    expect(classifyMock).not.toHaveBeenCalled();
    expect(h.select).toHaveBeenCalledTimes(2);

    // Tier 2 grey zone -> classifier returns allow (confidence 0.94) -> auto-allows + records usage + status!
    classifyMock.mockResolvedValueOnce({
      provider: "local-cls",
      model: "safety-v1",
      stopReason: "stop",
      usage: { input: 50, output: 5, totalTokens: 55 },
      answers: { safety: { type: "choice", choice: "allow", confidence: 0.94, probabilities: { allow: 0.94 } } }
    });
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ./dist" } })).toBeUndefined();
    expect(classifyMock).toHaveBeenCalledTimes(1);
    expect(appendUsageMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(h.statuses.get(AUTO_DECISION_STATUS_KEY)!)).toMatchObject({ decision: "allow", source: "classifier" });
    expect(h.select).toHaveBeenCalledTimes(2);

    // Tier 2 grey zone -> classifier returns deny (confidence 0.96) -> blocks immediately without select!
    classifyMock.mockResolvedValueOnce({
      provider: "local-cls",
      model: "safety-v1",
      stopReason: "stop",
      answers: { safety: { type: "choice", choice: "deny", confidence: 0.96, probabilities: { deny: 0.96 } } }
    });
    expect(await h.emit("tool_call", { toolName: "custom_mcp_write", input: { target: "prod" } })).toMatchObject({ block: true });
    expect(h.select).toHaveBeenCalledTimes(2);

    // Tier 2 grey zone -> low confidence (0.62) -> fail-safe fallback to select!
    classifyMock.mockResolvedValueOnce({
      provider: "local-cls",
      model: "safety-v1",
      stopReason: "stop",
      answers: { safety: { type: "choice", choice: "allow", confidence: 0.62, probabilities: { allow: 0.62 } } }
    });
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "git push origin feat" } })).toMatchObject({ block: true });
    expect(h.select).toHaveBeenCalledTimes(3);

    // Offline -> skips classifier completely and falls back to select!
    vi.stubEnv("PI_STUDIO_OFFLINE", "1");
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ./dist" } })).toMatchObject({ block: true });
    expect(classifyMock).toHaveBeenCalledTimes(3);
    expect(h.select).toHaveBeenCalledTimes(4);
  });
});
