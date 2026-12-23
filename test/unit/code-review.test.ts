import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import permissionGuardExtension, { PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import codeReviewExtension, {
  buildReviewSystemDirective,
  parseReviewArgs,
  resolveFixedMergeBase,
  REVIEW_STATUS_KEY
} from "../../extensions/code-review.mjs";

function createReviewHarness(opts: { provider?: string; cwd?: string } = {}) {
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const busListeners = new Map<string, Set<(payload: unknown) => void>>();
  const commands = new Map<string, { description: string; handler: (args: string, ctx: unknown) => Promise<void> }>();
  let activeTools = ["read", "bash", "edit", "write", "grep", "find", "ls"];
  const statuses = new Map<string, string | undefined>();
  const notifications: Array<{ msg: string; level: string }> = [];
  const userMessages: Array<{ text: string; opts?: unknown }> = [];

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
    getAllTools: () => [
      { name: "read" },
      { name: "bash" },
      { name: "edit" },
      { name: "write" },
      { name: "grep" },
      { name: "find" },
      { name: "ls" }
    ],
    getActiveTools: () => [...activeTools],
    setActiveTools: vi.fn((next: string[]) => {
      activeTools = [...next];
    }),
    sendUserMessage: vi.fn(async (text: string, sendOpts?: unknown) => {
      userMessages.push({ text, opts: sendOpts });
    })
  };

  const ctx = {
    cwd: opts.cwd ?? process.cwd(),
    isIdle: () => true,
    model: { provider: opts.provider ?? "openai", id: "gpt-5" },
    sessionManager: {
      getBranch: () => []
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
  codeReviewExtension(pi);

  return {
    ctx,
    commands,
    statuses,
    notifications,
    userMessages,
    getActiveTools: () => [...activeTools],
    async emit(eventName: string, event: unknown) {
      let last: unknown;
      for (const fn of handlers.get(eventName) ?? []) {
        last = await fn(event, ctx);
      }
      return last;
    }
  };
}

describe("code-review extension, read-only lock, and merge-base resolution", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("parses review presets safely and rejects invalid option-like refs", () => {
    expect(parseReviewArgs("")).toEqual({ mode: "uncommitted", focus: "" });
    expect(parseReviewArgs("--base main --focus race conditions")).toEqual({
      mode: "base",
      baseBranch: "main",
      focus: "race conditions"
    });
    expect(parseReviewArgs("--commit abc1234")).toEqual({
      mode: "commit",
      commitRef: "abc1234",
      focus: ""
    });
    expect(parseReviewArgs("--structured --focus auth")).toEqual({
      mode: "uncommitted",
      structured: true,
      focus: "auth"
    });
    expect(parseReviewArgs("--base --exec=evil")).toMatchObject({
      error: expect.stringContaining("--exec=evil")
    });

    const directive = buildReviewSystemDirective(
      { mode: "base", baseBranch: "main", focus: "security" },
      { mergeBaseSha: "1234567890abcdef" }
    );
    expect(directive).toContain("1234567890abcdef...HEAD");
    expect(directive).toContain("STRICT READ-ONLY");
  });

  it("resolves fixed merge-base SHA against a real git branch", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-mb-"));
    dirs.push(repo);
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });

    fs.writeFileSync(path.join(repo, "a.txt"), "1\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "base"], { cwd: repo });
    const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    execFileSync("git", ["branch", "-M", "main"], { cwd: repo });

    execFileSync("git", ["checkout", "-b", "feat"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "b.txt"), "2\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "feat"], { cwd: repo });

    expect(resolveFixedMergeBase(repo, "main")).toBe(baseSha);
    expect(resolveFixedMergeBase(repo, "--bad-ref")).toBeNull();
  });

  it("refuses /review on ACP providers, injects real git diff, acquires read-only lock, and releases on agent_end", async () => {
    const blocked = createReviewHarness({ provider: "qoder-acp" });
    await blocked.commands.get("review")!.handler("--uncommitted", blocked.ctx);
    expect(blocked.userMessages).toHaveLength(0);
    expect(blocked.notifications.some((n) => n.level === "error" && n.msg.includes("qoder-acp"))).toBe(true);

    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-review-diff-"));
    dirs.push(repo);
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "app.ts"), "export const x = 1;\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    fs.writeFileSync(path.join(repo, "app.ts"), "export const x = 2;\n", "utf8");
    fs.writeFileSync(path.join(repo, ".env"), "SECRET_KEY=super-secret-value\n", "utf8");

    const h = createReviewHarness({ cwd: repo });
    // Invalid --base aborts clearly instead of falling back silently
    await h.commands.get("review")!.handler("--base nonexistent-branch", h.ctx);
    expect(h.notifications.some((n) => n.level === "error" && n.msg.includes("merge-base"))).toBe(true);
    expect(h.userMessages).toHaveLength(0);

    await h.commands.get("review")!.handler("--uncommitted", h.ctx);
    expect(h.statuses.get(REVIEW_STATUS_KEY)).toBeTruthy();
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(true);
    expect(h.getActiveTools()).not.toContain("write");

    const started = (await h.emit("before_agent_start", { systemPrompt: "BASE", prompt: "/review --uncommitted" })) as {
      systemPrompt: string;
    };
    expect(started.systemPrompt).toContain("[Pi Studio · Read-Only Code Review (/review)]");
    expect(started.systemPrompt).toContain("export const x = 2;");
    expect(started.systemPrompt).not.toContain("super-secret-value");
    expect(await h.emit("tool_call", { toolName: "edit", input: {} })).toMatchObject({ block: true });

    await h.emit("agent_end", { willRetry: false });
    expect(h.statuses.get(REVIEW_STATUS_KEY)).toBeUndefined();
    expect(JSON.parse(h.statuses.get(PERMISSION_STATUS_KEY)!).effectiveReadOnly).toBe(false);
    expect(h.getActiveTools()).toContain("write");

    // Confined --bundle-file works inside tmpdir/PI_STUDIO_TURN_SNAPSHOT_DIR and cleans up after read,
    // while ignoring files outside allowed snapshot directory.
    const bundlePath = path.join(os.tmpdir(), `review-bundle-${Date.now()}.md`);
    fs.writeFileSync(bundlePath, "### file.ts (+1/-1)\n```diff\n-old\n+new\n```", "utf8");
    await h.commands.get("review")!.handler(`--session --bundle-file ${bundlePath}`, h.ctx);
    const sessionStarted = (await h.emit("before_agent_start", { systemPrompt: "BASE", prompt: "/review --session" })) as {
      systemPrompt: string;
    };
    expect(sessionStarted.systemPrompt).toContain("+new");
    expect(fs.existsSync(bundlePath)).toBe(false);
    await h.emit("agent_end", { willRetry: false });
  });
});
