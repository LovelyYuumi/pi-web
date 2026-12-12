import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addMemoryNote,
  readMemoryIndex,
  redactMemorySecrets,
  resolveSafeMemoryFile,
  selectRolloutsForPhase2,
  truncateUtf8Bytes
} from "../../src/pi/memory-store.js";
import {
  MemoryManager,
  parseSessionJsonlForMemory,
  parseStageOneJson
} from "../../src/pi/memory-manager.js";
import memoryExtension, { buildMemoryDirective } from "../../extensions/memory.mjs";

const tempDirs: string[] = [];

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Local memory store, redaction, and path safety", () => {
  it("redacts API keys, tokens, private keys, and credential URLs", () => {
    const raw = [
      "Key: sk-proj-abc1234567890123456789",
      "Auth: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      "URL: https://alice:s3cr3t@example.com/api?token=xyz987&ok=1",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
    ].join("\n");
    const safe = redactMemorySecrets(raw);
    expect(safe).not.toContain("sk-proj-abc1234567890123456789");
    expect(safe).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(safe).not.toContain("alice:s3cr3t");
    expect(safe).not.toContain("xyz987");
    expect(safe).not.toContain("MIIEowIBAAKCAQEA");
    expect(safe).toContain("[REDACTED_PRIVATE_KEY]");
    expect(safe).toContain("ok=1");
  });

  it("truncates multi-byte UTF-8 text without splitting code points", () => {
    const text = "中文记忆测试内容";
    const truncated = truncateUtf8Bytes(text, 10);
    expect(Buffer.byteLength(truncated, "utf8")).toBeLessThanOrEqual(10);
    expect(truncated).toBe("中文记");
  });

  it("rejects traversal, non-markdown files, and symlinks inside memory root", () => {
    const root = mkTemp("pi-web-mem-safe-");
    fs.mkdirSync(path.join(root, "notes"), { recursive: true });
    expect(() => resolveSafeMemoryFile(root, "../secret.md")).toThrow();
    expect(() => resolveSafeMemoryFile(root, "config.json")).toThrow();
    expect(() => resolveSafeMemoryFile(root, "notes/../../etc/passwd")).toThrow();

    const outside = path.join(root, "outside.md");
    fs.writeFileSync(outside, "nope");
    const link = path.join(root, "notes", "escape.md");
    fs.symlinkSync(outside, link);
    expect(() => resolveSafeMemoryFile(root, "notes/escape.md")).toThrow();
  });

  it("ranks Phase 2 rollout candidates by usage count then recency and drops expired records", () => {
    const now = Date.UTC(2026, 11, 10);
    const day = 24 * 60 * 60 * 1000;
    const records = {
      expired: {
        sessionId: "expired",
        filePath: "/tmp/a.jsonl",
        projectName: "p",
        cwd: "/tmp",
        sourceMtimeMs: now - 40 * day,
        sourceSize: 100,
        status: "succeeded" as const,
        slug: "old",
        summaryFile: "rollout_summaries/old.md",
        generatedAt: now - 40 * day,
        usageCount: 10
      },
      fresh: {
        sessionId: "fresh",
        filePath: "/tmp/b.jsonl",
        projectName: "p",
        cwd: "/tmp",
        sourceMtimeMs: now - 1 * day,
        sourceSize: 100,
        status: "succeeded" as const,
        slug: "fresh",
        summaryFile: "rollout_summaries/fresh.md",
        generatedAt: now - 1 * day,
        usageCount: 0
      },
      popular: {
        sessionId: "popular",
        filePath: "/tmp/c.jsonl",
        projectName: "p",
        cwd: "/tmp",
        sourceMtimeMs: now - 10 * day,
        sourceSize: 100,
        status: "succeeded" as const,
        slug: "popular",
        summaryFile: "rollout_summaries/popular.md",
        generatedAt: now - 10 * day,
        lastUsedAt: now - 2 * day,
        usageCount: 4
      }
    };
    const selected = selectRolloutsForPhase2(records, { maxSummaries: 10, maxUnusedDays: 30 }, now);
    expect(selected.map((r) => r.sessionId)).toEqual(["popular", "fresh"]);
  });

  it("parses Stage 1 JSON even with markdown fences or trailing commentary", () => {
    const fenced = parseStageOneJson(
      "Here is the result:\n```json\n{\"rollout_summary\":\"Key note\",\"rollout_slug\":\"key-note\"}\n```\nDone!"
    );
    expect(fenced.rolloutSlug).toBe("key-note");
    expect(fenced.rolloutSummary).toBe("Key note");

    const trailing = parseStageOneJson(
      "Output: {\"rollout_summary\":\"Uses {braces} cleanly.\",\"rollout_slug\":\"trailing-prose\"} extra {ignored}"
    );
    expect(trailing.rolloutSlug).toBe("trailing-prose");
    expect(trailing.rolloutSummary).toBe("Uses {braces} cleanly.");
  });
});

describe("MemoryManager two-phase pipeline and extension read path", () => {
  it("runs Phase 1 + Phase 2, skips external-tool chats unless allowed, skips unchanged consolidation, and resets cleanly", async () => {
    const root = mkTemp("pi-web-mem-pipe-");
    const stateDir = path.join(root, "state");
    const sessionsDir = path.join(root, "sessions", "proj-a");
    fs.mkdirSync(sessionsDir, { recursive: true });

    const normalSession = path.join(sessionsDir, "s1.jsonl");
    fs.writeFileSync(
      normalSession,
      [
        JSON.stringify({ type: "session", id: "sess-normal-1", cwd: "/work/pi-web" }),
        JSON.stringify({ type: "message", message: { role: "user", content: "Always run npm run typecheck before commits." } }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "Understood, running typecheck first." }] } })
      ].join("\n") + "\n"
    );

    const mcpSession = path.join(sessionsDir, "s2.jsonl");
    fs.writeFileSync(
      mcpSession,
      [
        JSON.stringify({ type: "session", id: "sess-mcp-2", cwd: "/work/pi-web" }),
        JSON.stringify({ type: "message", message: { role: "user", content: "Search the web for Pi packages." } }),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "toolCall", name: "mcp__pi-studio-web__web_search", arguments: { query: "pi packages" } },
              { type: "text", text: "Found package catalog." }
            ]
          }
        })
      ].join("\n") + "\n"
    );

    expect(parseSessionJsonlForMemory(mcpSession)?.usedExternalTools).toBe(true);
    expect(parseStageOneJson('```json\n{"rollout_summary":"ok","rollout_slug":"slug"}\n```')).toEqual({
      rolloutSummary: "ok",
      rolloutSlug: "slug"
    });

    const completePrompt = vi.fn(async ({ systemPrompt }: { systemPrompt: string }) => {
      if (systemPrompt.includes("rollout_summary")) {
        return JSON.stringify({
          rollout_summary: "User asked to run npm run typecheck before commits. Token sk-proj-12345678901234567890 must be redacted.",
          rollout_slug: "typecheck-rule"
        });
      }
      return "v1\n\n## User preferences\n- Always run `npm run typecheck` before commits.";
    });

    const manager = new MemoryManager({
      stateDir,
      piBin: "pi",
      sessionDirOverride: path.join(root, "sessions"),
      completePrompt
    });

    // Run 1: default allowToolSessions=false -> skips sess-mcp-2, extracts sess-normal-1, consolidates.
    const afterFirst = await manager.runPipeline({ manual: true });
    expect(afterFirst.stats.succeededCount).toBe(1);
    expect(afterFirst.stats.skippedToolsCount).toBe(1);
    expect(afterFirst.summaryMarkdown).toContain("npm run typecheck");
    expect(completePrompt).toHaveBeenCalledTimes(2); // 1 Phase-1 + 1 Phase-2

    // Verify secret was redacted from persisted rollout summary
    const rolloutRel = afterFirst.summaries.find((s) => s.sessionId === "sess-normal-1")?.summaryFile!;
    const rolloutBody = manager.readFile(rolloutRel).content;
    expect(rolloutBody).not.toContain("sk-proj-12345678901234567890");
    expect(rolloutBody).toContain("[REDACTED_KEY]");

    // Run 2: nothing changed -> 0 LLM calls (dirty check!)
    await manager.runPipeline({ manual: true });
    expect(completePrompt).toHaveBeenCalledTimes(2);

    fs.appendFileSync(normalSession, JSON.stringify({ type: "session_info", name: "Renamed" }) + "\n");
    await manager.runPipeline({ manual: true });
    expect(completePrompt).toHaveBeenCalledTimes(2);

    // Enable allowToolSessions -> now sess-mcp-2 is extracted and Phase 2 re-consolidates
    manager.updateSettings({ allowToolSessions: true });
    const afterAllow = await manager.runPipeline({ manual: true });
    expect(afterAllow.stats.succeededCount).toBe(2);
    expect(afterAllow.stats.skippedToolsCount).toBe(0);
    expect(completePrompt).toHaveBeenCalledTimes(4);

    // Reset clears memories & notes while preserving settings and native JSONL sessions
    addMemoryNote(manager.memoryRoot, "Prefer concise Chinese explanations", "style");
    const afterReset = manager.resetAll();
    expect(afterReset.summaryMarkdown).toBe("");
    expect(afterReset.notes).toEqual([]);
    expect(afterReset.summaries).toEqual([]);
    expect(afterReset.settings.allowToolSessions).toBe(true);
    expect(fs.existsSync(normalSession)).toBe(true);
    expect(fs.existsSync(mcpSession)).toBe(true);
  });

  it("keeps user preferences and scopes rollout pointers by actual path, not folder name", () => {
    const root = mkTemp("pi-web-mem-isolate-");
    fs.writeFileSync(path.join(root,"memory_summary.md"),"## User preferences\nConcise\n## What's in Memory\n- rollout_summaries/a.md A\n- rollout_summaries/b.md B");
    fs.writeFileSync(path.join(root,"index.json"),JSON.stringify({records:{
      a:{cwd:"/alpha/app",status:"succeeded",summaryFile:"rollout_summaries/a.md"},
      b:{cwd:"/beta/app",status:"succeeded",summaryFile:"rollout_summaries/b.md"}
    }}));
    fs.mkdirSync(path.join(root,"notes"));
    fs.writeFileSync(path.join(root,"notes","z.md"),"x".repeat(3000));
    fs.writeFileSync(path.join(root,"notes","a.md"),"Keep me");
    const first = buildMemoryDirective(root,"/alpha/app");
    expect(first).toContain("Concise");
    expect(first).toContain("Keep me");
    expect(first).toContain("a.md A");
    expect(first).not.toContain("b.md B");
    fs.writeFileSync(path.join(root,"notes","a.md"),"Corrected note");
    expect(buildMemoryDirective(root,"/alpha/app")).toContain("Corrected note");
    expect(buildMemoryDirective(root,"/beta/app")).not.toContain("a.md A");
    expect(buildMemoryDirective(root,"/beta/app")).toContain("b.md B");
  });

  it("injects memory directive via before_agent_start and tracks usage on memory_read + redacts on memory_add_note", async () => {
    const root = mkTemp("pi-web-mem-ext-");
    const manager = new MemoryManager({ stateDir: root, piBin: "pi" });
    manager.updateSummary("v1\n\n## User preferences\n- Keep replies concise.");
    const note = manager.addNote("Remember to keep tests deterministic", "tests");

    const prevEnv = process.env.PI_STUDIO_MEMORY_DIR;
    process.env.PI_STUDIO_MEMORY_DIR = manager.memoryRoot;
    try {
      const directive = buildMemoryDirective(manager.memoryRoot);
      expect(directive).toContain("MEMORY_SUMMARY BEGINS");
      expect(directive).toContain("Keep replies concise.");
      expect(directive).toContain("Remember to keep tests deterministic");

      const handlers = new Map<string, (...args: any[]) => any>();
      const tools = new Map<string, any>();
      memoryExtension({
        on: (ev: string, fn: any) => handlers.set(ev, fn),
        registerTool: (def: any) => tools.set(def.name, def)
      });

      const beforeRes = handlers.get("before_agent_start")?.({ systemPrompt: "Base" });
      expect(beforeRes.systemPrompt).toContain("Base");
      expect(beforeRes.systemPrompt).toContain("Keep replies concise.");

      const listRes = await tools.get("memory_list").execute("1", { scope: "notes" });
      expect(listRes.content[0].text).toContain(note.filename);

      const searchRes = await tools.get("memory_search").execute("2", { query: "deterministic" });
      expect(searchRes.content[0].text).toContain(note.filename);

      const addRes = await tools.get("memory_add_note").execute("3", {
        note: "Remember token sk-proj-99999999999999999999 should never be stored",
        slug: "redaction-check"
      });
      expect(addRes.content[0].text).toContain("notes/");
      const createdRel = addRes.content[0].text.replace("Saved memory note: ", "").trim();
      const readRes = await tools.get("memory_read").execute("4", { path: createdRel });
      expect(readRes.content[0].text).toContain("[REDACTED_KEY]");
      expect(readRes.content[0].text).not.toContain("sk-proj-99999999999999999999");

      // Disabling useMemories suppresses injection immediately
      manager.updateSettings({ useMemories: false });
      expect(handlers.get("before_agent_start")?.({ systemPrompt: "Base" })).toBeUndefined();
      expect(readMemoryIndex(manager.memoryRoot).version).toBe(1);
    } finally {
      if (prevEnv === undefined) delete process.env.PI_STUDIO_MEMORY_DIR;
      else process.env.PI_STUDIO_MEMORY_DIR = prevEnv;
    }
  });
});
