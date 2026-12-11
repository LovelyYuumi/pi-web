import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import permissionGuardExtension, {
  classifyRiskyToolCall,
  computeEffectiveActiveTools,
  isToolAllowedInReadOnly,
  PERMISSION_COMMAND,
  PERMISSION_LOCK_EVENT,
  PERMISSION_STATE_CUSTOM_TYPE,
  PERMISSION_STATUS_KEY,
  supportsProviderToolGuard
} from "../../extensions/permission-guard.mjs";
import {
  isToolListStrictlyReadOnly,
  supportsPiToolGuard
} from "../../src/shared/provider-capabilities.js";
import { SubagentManager } from "../../src/server/subagent-manager.js";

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
    selectImpl?: (title: string, opts: string[], cfg?: { timeout?: number }) => Promise<string | undefined>;
  }
) {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
  const busListeners = new Map<string, Set<(payload: unknown) => void>>();
  let activeTools = ["read", "bash", "edit", "write", "grep", "find", "ls", "ask_question", "plan_ready"];
  const setActiveTools = vi.fn((next: string[]) => {
    activeTools = [...next];
  });
  const statuses = new Map<string, string | undefined>();
  const notices: Array<{ msg: string; level?: string }> = [];
  const entries = [...branchEntries];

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
      entries.push({ type: "custom", customType, data });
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
      getBranch: () => entries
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

  it("keeps read-only enforcement when restored branch baseMode is read-only", async () => {
    const h = createPermissionHarness([
      {
        type: "custom",
        customType: PERMISSION_STATE_CUSTOM_TYPE,
        data: { baseMode: "read-only" }
      }
    ]);
    await h.emit("session_start", {});
    // Even if plan lock is emitted false, branch baseMode read-only stays enforced!
    h.pi.events.emit(PERMISSION_LOCK_EVENT, { owner: "plan", active: false, ctx: h.ctx });
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(true);
    expect(await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf /tmp/x" } })).toMatchObject({
      block: true
    });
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
  });

  it("ask-risky allows safe in-root writes/commands, intercepts risky actions with 60s default-deny, and scopes session rules", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ask-risky-"));
    const outsideDirA = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-outside-a-"));
    const outsideDirB = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-outside-b-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    cleanups.push(() => fs.rmSync(outsideDirA, { recursive: true, force: true }));
    cleanups.push(() => fs.rmSync(outsideDirB, { recursive: true, force: true }));

    // Existing symlink escaping tmp and dangling symlink pointing outside tmp
    fs.symlinkSync(outsideDirA, path.join(tmp, "escape-link"));
    fs.symlinkSync(path.join(outsideDirA, "nonexistent.txt"), path.join(tmp, "dangling-escape.txt"));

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
    choices.push("本会话记住此类操作（精确范围）");
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ./dist" } })
    ).toBeUndefined();
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).sessionRuleCount).toBe(1);
    const selectCountAfterFirst = h.select.mock.calls.length;
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "rm  -rf   ./dist" } })
    ).toBeUndefined();
    expect(h.select.mock.calls.length).toBe(selectCountAfterFirst);

    // Unrelated destructive target still prompts and fails closed on timeout
    choices.push(undefined);
    expect(
      await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf ~" } })
    ).toMatchObject({ block: true });
    expect(h.select.mock.calls.length).toBe(selectCountAfterFirst + 1);

    // Scoped directory remember for out-of-root writes
    choices.push("本会话记住此类操作（精确范围）");
    expect(
      await h.emit("tool_call", { toolName: "write", input: { path: path.join(outsideDirA, "a.txt") } })
    ).toBeUndefined();
    choices.push("拒绝执行");
    expect(
      await h.emit("tool_call", { toolName: "write", input: { path: path.join(outsideDirB, "b.txt") } })
    ).toMatchObject({ block: true });

    // Branch persistence across session_tree (clears sessionRules) and session_switch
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
});
