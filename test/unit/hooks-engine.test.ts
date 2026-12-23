import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import hooksBridgeExtension from "../../extensions/hooks-bridge.mjs";
import goalModeExtension from "../../extensions/goal-mode.mjs";
import {
  HOOK_STATUS_KEY,
  executeHooksForEvent,
  loadEffectiveHooks,
  matchesPathGlob
} from "../../extensions/hooks-runtime.mjs";
import { inspectProjectTrust } from "../../src/pi/discovery.js";
import { auditProjectTrust, updateProjectTrust } from "../../src/pi/trust-store.js";
import { defaultExecutionBackend, detectExecutionBackends } from "../../src/server/execution-backend.js";
import { readHooksOverview, runWorktreeCreateHooks, saveHooksConfig } from "../../src/server/hooks-engine.js";

describe("Lifecycle Hooks engine, Project Trust gating, and ExecutionBackend seam", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.unstubAllEnvs();
    while (cleanups.length > 0) cleanups.pop()!();
  });

  function makeEnv() {
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-hooks-")));
    const agentDir = path.join(tmp, "agent");
    const cwd = path.join(tmp, "project");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 }));
    return { tmp, agentDir, cwd };
  }

  it("discovers global, .pi/hooks.json, and Claude Code hooks while strictly gating project hooks behind Project Trust", () => {
    const { agentDir, cwd } = makeEnv();
    fs.mkdirSync(path.join(agentDir, "pi-studio"), { recursive: true });
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });

    fs.writeFileSync(
      path.join(agentDir, "pi-studio", "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ id: "g1", name: "Global Guard", matcher: "bash", command: "exit 0" }]
        }
      })
    );
    fs.writeFileSync(
      path.join(cwd, ".pi", "hooks.json"),
      JSON.stringify({
        hooks: {
          PostToolUse: [{ id: "p1", name: "Project Format", matcher: "edit|write", pathGlob: "**/*.{ts,tsx}", command: "exit 0" }]
        }
      })
    );
    fs.writeFileSync(
      path.join(cwd, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "write",
              hooks: [{ type: "command", command: "exit 0", timeout: 10 }]
            }
          ]
        }
      })
    );

    // Untrusted: project & Claude hooks are flagged in trust audit and NEVER active
    const trustNotice = inspectProjectTrust(cwd, agentDir);
    expect(trustNotice.hasProtectedResources).toBe(true);
    expect(trustNotice.resources).toContain(".pi/hooks.json");
    expect(trustNotice.resources).toContain(".claude/settings.json");

    const audit = auditProjectTrust(cwd, agentDir);
    const piHookRes = audit.resources.find((r) => r.relPath === ".pi/hooks.json");
    const claudeRes = audit.resources.find((r) => r.relPath === ".claude/settings.json");
    expect(piHookRes?.risks).toContain("executable_hooks");
    expect(claudeRes?.risks).toContain("executable_hooks");

    const untrustedOverview = readHooksOverview({ agentDirOverride: agentDir, cwd });
    expect(untrustedOverview.projectTrusted).toBe(false);
    expect(untrustedOverview.globalHooks).toHaveLength(1);
    expect(untrustedOverview.projectHooks).toHaveLength(1);
    expect(untrustedOverview.claudeHooks).toHaveLength(1);
    expect(untrustedOverview.pendingTrustCount).toBe(2);

    const untrustedEffective = loadEffectiveHooks({ agentDir, cwd, projectTrusted: false });
    expect(untrustedEffective.activeHooks.map((h) => h.id)).toEqual(["g1"]);
    expect(untrustedEffective.pendingTrustHooks).toHaveLength(2);

    // Approve trust -> project & Claude hooks become active
    updateProjectTrust(cwd, true, agentDir);
    const trustedOverview = readHooksOverview({ agentDirOverride: agentDir, cwd });
    expect(trustedOverview.projectTrusted).toBe(true);
    expect(trustedOverview.pendingTrustCount).toBe(0);

    const trustedEffective = loadEffectiveHooks({ agentDir, cwd, projectTrusted: true });
    expect(trustedEffective.activeHooks).toHaveLength(3);
  });

  it("enforces exit code 0 / JSON additionalContext / exit 2 hard block / fail-open / fail-closed / timeout", async () => {
    const { cwd } = makeEnv();

    // 1. Exit 0 with JSON additionalContext
    const okRes = await executeHooksForEvent({
      event: "PostToolUse",
      cwd,
      payload: { event: "PostToolUse", toolName: "edit", filePath: "src/app.ts" },
      rules: [
        {
          id: "r-ok",
          name: "Context Hook",
          event: "PostToolUse",
          source: "global",
          filePath: "",
          type: "command",
          matcher: "edit|write",
          pathGlob: "**/*.{ts,tsx}",
          command: `node -e "console.log(JSON.stringify({ additionalContext: 'Formatted src/app.ts' }))"`,
          timeoutMs: 5000,
          onError: "fail-open",
          enabled: true
        }
      ]
    });
    expect(okRes.blocked).toBe(false);
    expect(okRes.additionalContext[0]).toContain("Formatted src/app.ts");
    expect(okRes.records[0]).toMatchObject({ outcome: "allow", exitCode: 0 });

    // 2. Exit 2 hard block with stderr feedback
    const blockRes = await executeHooksForEvent({
      event: "PreToolUse",
      cwd,
      payload: { event: "PreToolUse", toolName: "write", filePath: "src/secret.ts" },
      rules: [
        {
          id: "r-block",
          name: "Secret Gate",
          event: "PreToolUse",
          source: "global",
          filePath: "",
          type: "command",
          matcher: "write",
          command: `node -e "console.error('Hardcoded secret detected'); process.exit(2)"`,
          timeoutMs: 5000,
          onError: "fail-open",
          enabled: true
        }
      ]
    });
    expect(blockRes.blocked).toBe(true);
    expect(blockRes.blockReason).toContain("Hardcoded secret detected");
    expect(blockRes.records[0]).toMatchObject({ outcome: "block", exitCode: 2 });

    // 3. Non-zero (exit 1) respects fail-open vs fail-closed
    const warnRes = await executeHooksForEvent({
      event: "PreToolUse",
      cwd,
      payload: { event: "PreToolUse", toolName: "bash" },
      rules: [
        {
          id: "r-open",
          name: "Broken Helper",
          event: "PreToolUse",
          source: "global",
          filePath: "",
          type: "command",
          command: `node -e "console.error('script bug'); process.exit(1)"`,
          timeoutMs: 5000,
          onError: "fail-open",
          enabled: true
        }
      ]
    });
    expect(warnRes.blocked).toBe(false);
    expect(warnRes.records[0]).toMatchObject({ outcome: "warn", exitCode: 1 });

    const closedRes = await executeHooksForEvent({
      event: "PreToolUse",
      cwd,
      payload: { event: "PreToolUse", toolName: "bash" },
      rules: [
        {
          id: "r-closed",
          name: "Strict Gate",
          event: "PreToolUse",
          source: "global",
          filePath: "",
          type: "command",
          command: `node -e "console.error('strict fail'); process.exit(1)"`,
          timeoutMs: 5000,
          onError: "fail-closed",
          enabled: true
        }
      ]
    });
    expect(closedRes.blocked).toBe(true);
    expect(closedRes.records[0]).toMatchObject({ outcome: "block", exitCode: 1 });

    // 4. Timeout kills hung child and honors onError
    const timeoutRes = await executeHooksForEvent({
      event: "PreToolUse",
      cwd,
      payload: { event: "PreToolUse", toolName: "bash" },
      rules: [
        {
          id: "r-timeout",
          name: "Slow Hook",
          event: "PreToolUse",
          source: "global",
          filePath: "",
          type: "command",
          command: `node -e "setTimeout(() => {}, 10000)"`,
          timeoutMs: 1000,
          onError: "fail-closed",
          enabled: true
        }
      ]
    });
    expect(timeoutRes.blocked).toBe(true);
    expect(timeoutRes.blockReason).toContain("超时");

    // 5. Glob matching sanity
    expect(matchesPathGlob("**/*.{ts,tsx}", "src/components/App.tsx", cwd)).toBe(true);
    expect(matchesPathGlob("**/*.{ts,tsx}", "README.md", cwd)).toBe(false);
  });

  it("bridges PreToolUse, PostToolUse, UserPromptSubmit, and PreGoalComplete inside Pi extensions", async () => {
    const { agentDir, cwd } = makeEnv();
    vi.stubEnv("PI_STUDIO_AGENT_DIR", agentDir);
    vi.stubEnv("PI_STUDIO_PLAN_TRUST", "approve");

    saveHooksConfig({
      scope: "project",
      agentDirOverride: agentDir,
      cwd,
      document: {
        hooks: {
          UserPromptSubmit: [
            {
              id: "p-block",
              name: "Prompt Gate",
              command: `node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const p=JSON.parse(s);if(p.prompt.includes('FORBIDDEN')){console.error('No forbidden prompt');process.exit(2);}console.log(JSON.stringify({additionalContext:'Use strict mode'}));})"`
            }
          ],
          PreToolUse: [
            {
              id: "pre-1",
              name: "No Debugger",
              matcher: "write",
              command: `node -e "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{if(s.includes('debugger')){console.error('Remove debugger');process.exit(2);}})"`
            }
          ],
          PostToolUse: [
            {
              id: "post-1",
              name: "Lint Check",
              matcher: "write",
              command: `node -e "console.error('Lint failed on line 1'); process.exit(2)"`
            }
          ],
          PreGoalComplete: [
            {
              id: "goal-gate",
              name: "Goal Gate",
              command: `node -e "console.error('Tests still failing'); process.exit(2)"`
            }
          ]
        }
      }
    });

    const handlers = new Map<string, Array<(event: any, ctx: any) => any>>();
    const bus = new Map<string, Set<(payload: any) => void>>();
    const commands = new Map<string, any>();
    const tools = new Map<string, any>();
    const statuses: string[] = [];
    const notices: string[] = [];
    const pi = {
      events: {
        on(name: string, fn: (p: any) => void) {
          const set = bus.get(name) ?? new Set();
          set.add(fn);
          bus.set(name, set);
          return () => set.delete(fn);
        },
        emit(name: string, payload: any) {
          for (const fn of bus.get(name) ?? []) fn(payload);
        }
      },
      on(name: string, fn: (e: any, c: any) => any) {
        const list = handlers.get(name) ?? [];
        list.push(fn);
        handlers.set(name, list);
      },
      registerCommand(name: string, def: any) { commands.set(name, def); },
      registerTool(def: any) { tools.set(def.name, def); },
      appendEntry() {},
      sendUserMessage: vi.fn(),
      sendMessage: vi.fn()
    };
    const ctx = {
      cwd,
      isIdle: () => true,
      sessionManager: { getBranch: () => [], getSessionId: () => "s-hooks" },
      ui: {
        setStatus(key: string, value?: string) {
          if (key === HOOK_STATUS_KEY && value) statuses.push(value);
        },
        notify(msg: string) { notices.push(msg); }
      }
    };

    hooksBridgeExtension(pi);
    goalModeExtension(pi);

    const emit = async (name: string, ev: any) => {
      let merged: any;
      for (const fn of handlers.get(name) ?? []) {
        const res = await fn(ev, ctx);
        if (res !== undefined) merged = res;
      }
      return merged;
    };

    await emit("session_start", {});

    // UserPromptSubmit blocks FORBIDDEN and passes normal prompt with context
    expect(await emit("input", { text: "Please do FORBIDDEN thing" })).toEqual({ action: "handled" });
    expect(notices.at(-1)).toContain("No forbidden prompt");
    expect(await emit("input", { text: "Normal request" })).toBeUndefined();
    const beforeStart = await emit("before_agent_start", { prompt: "Normal request", systemPrompt: "BASE" });
    expect(beforeStart?.message?.content).toContain("Use strict mode");

    // PreToolUse blocks debugger
    expect(await emit("tool_call", { toolCallId: "t1", toolName: "write", input: { path: "a.ts", content: "debugger;" } }))
      .toMatchObject({ block: true });

    // PostToolUse appends feedback & marks error on exit 2
    await emit("tool_call", { toolCallId: "t2", toolName: "write", input: { path: "a.ts", content: "export const x = 1;" } });
    const post = await emit("tool_result", { toolCallId: "t2", toolName: "write", content: [{ type: "text", text: "ok" }] });
    expect(post?.isError).toBe(true);
    expect(post?.content?.at(-1)?.text).toContain("Lint failed on line 1");

    // PreGoalComplete blocks goal_complete cleanly
    await commands.get("goal").handler("--max-rounds 3 Ship M2", ctx);
    const gcRes = await tools.get("goal_complete").execute("tc-gc", { summary: "done", verification: "ok" }, undefined, undefined, ctx);
    expect(gcRes.isError).toBe(true);
    expect(gcRes.content[0].text).toContain("Tests still failing");
    expect(statuses.length).toBeGreaterThanOrEqual(4);
  });

  it("gates WorktreeCreate hooks behind Project Trust and runs them inside the created worktree when trusted", async () => {
    const { agentDir, cwd, tmp } = makeEnv();
    const wtDir = path.join(tmp, "wt-1");
    fs.mkdirSync(wtDir, { recursive: true });

    saveHooksConfig({
      scope: "project",
      agentDirOverride: agentDir,
      cwd,
      document: {
        hooks: {
          WorktreeCreate: [
            {
              id: "wt-init",
              name: "Write marker",
              command: `node -e "require('node:fs').writeFileSync('hook-ran.txt', process.env.PI_BRANCH_NAME || 'none')"`
            }
          ]
        }
      }
    });

    // Untrusted: does NOT execute
    const untrusted = await runWorktreeCreateHooks({
      agentDirOverride: agentDir,
      sourceRepoPath: cwd,
      worktreePath: wtDir,
      branchName: "pi/feat-1"
    });
    expect(untrusted.pendingTrustCount).toBe(1);
    expect(fs.existsSync(path.join(wtDir, "hook-ran.txt"))).toBe(false);

    // Trusted: executes in wtDir with PI_BRANCH_NAME
    updateProjectTrust(cwd, true, agentDir);
    const trusted = await runWorktreeCreateHooks({
      agentDirOverride: agentDir,
      sourceRepoPath: cwd,
      worktreePath: wtDir,
      branchName: "pi/feat-1"
    });
    expect(trusted.blocked).toBe(false);
    expect(trusted.records).toHaveLength(1);
    expect(fs.readFileSync(path.join(wtDir, "hook-ran.txt"), "utf8")).toBe("pi/feat-1");
  });

  it("exposes the default HostExecutionBackend and probes optional sandbox backends", () => {
    const spec = { command: "pi", args: ["--mode", "rpc"], cwd: "/tmp", env: {} };
    expect(defaultExecutionBackend.id).toBe("host");
    expect(defaultExecutionBackend.isAvailable()).toBe(true);
    expect(defaultExecutionBackend.prepareSpawn(spec)).toBe(spec);
    const backends = detectExecutionBackends("host");
    expect(backends.map((b) => b.id)).toEqual(["host", "docker", "gondolin"]);
    expect(backends[0]?.active).toBe(true);
  });
});
