import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import sessionExportExtension, {
  EXPORT_CUSTOM_TYPE,
  parseExportArgs
} from "../../extensions/session-export.mjs";
import {
  buildExportFilename,
  buildRawSessionMarkdown,
  readSessionFileRawMarkdown,
  redactExportSecrets,
  saveExportMarkdownToWorkspace
} from "../../src/pi/session-export.js";
import { parseExportInvocation } from "../../src/shared/prompt-invocations.js";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";

describe("session-export parser, redaction, workspace save, and extension behavior", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function makeDir() {
    const dir = mkdtempSync(join(tmpdir(), "pi-export-"));
    dirs.push(dir);
    return dir;
  }

  it("parses --raw, --save, custom savePath, and focus prompt", () => {
    expect(parseExportArgs("")).toEqual({ raw: false, save: false, focus: "" });
    expect(parseExportArgs("--raw")).toEqual({ raw: true, save: false, focus: "" });
    expect(parseExportArgs("--save docs/handoff.md focus on backend routes")).toEqual({
      raw: false,
      save: true,
      savePath: "docs/handoff.md",
      focus: "focus on backend routes"
    });
    expect(parseExportInvocation("/export --save=handoff.md auth")).toEqual({
      raw: false,
      save: true,
      savePath: "handoff.md",
      focus: "auth"
    });
  });

  it("redacts API keys, Bearer/Basic headers, JSON secrets, and private keys", () => {
    const dirty = [
      "Authorization: Bearer super_secret_token_value_12345",
      '{"apiKey":"sk-1234567890abcdefghijklmnop","access_token":"tok_abc123456789","authorization":"Basic YWRtaW46c2VjcmV0"}',
      "GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwx",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
    ].join("\n");
    const clean = redactExportSecrets(dirty);
    expect(clean).not.toContain("super_secret_token_value_12345");
    expect(clean).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(clean).not.toContain("tok_abc123456789");
    expect(clean).not.toContain("YWRtaW46c2VjcmV0");
    expect(clean).not.toContain("ghp_1234567890abcdefghijklmnopqrstuvwx");
    expect(clean).not.toContain("MIIEowIBAAKCAQEA");
    expect(clean).toContain("[REDACTED");
  });

  it("saves exported markdown inside workspace (preserving mode) while blocking path traversal, .git, non-.md, and symlinks", () => {
    const ws = makeDir();
    const saved = saveExportMarkdownToWorkspace(ws, "# Handoff\napi_key=sk-1234567890abcdefghijklmnop");
    expect(saved.relPath).toBe(".pi-studio/exports/handoff.md");
    const disk = readFileSync(saved.absPath, "utf8");
    expect(disk).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(disk).toContain("[REDACTED]");
    if (process.platform !== "win32") {
      expect(statSync(saved.absPath).mode & 0o777).toBe(0o644);
      chmodSync(saved.absPath, 0o640);
    }
    saveExportMarkdownToWorkspace(ws, "# Handoff 2");
    expect(readFileSync(saved.absPath, "utf8")).toBe("# Handoff 2");
    if (process.platform !== "win32") {
      expect(statSync(saved.absPath).mode & 0o777).toBe(0o640);
    }

    const custom = saveExportMarkdownToWorkspace(ws, "# Custom", "notes/next.md");
    expect(custom.relPath).toBe("notes/next.md");

    expect(() => saveExportMarkdownToWorkspace(ws, "# Bad", "../escape.md")).toThrow();
    expect(() => saveExportMarkdownToWorkspace(ws, "# Bad", ".git/hooks/handoff.md")).toThrow();
    expect(() => saveExportMarkdownToWorkspace(ws, "# Bad", "handoff.txt")).toThrow();

    const outside = makeDir();
    const outFile = join(outside, "evil.md");
    writeFileSync(outFile, "x", "utf8");
    mkdirSync(join(ws, "linked"), { recursive: true });
    symlinkSync(outFile, join(ws, "linked", "target.md"));
    expect(() => saveExportMarkdownToWorkspace(ws, "# Bad", "linked/target.md")).toThrow(/符号链接/);
  });

  it("reconstructs active branch raw markdown from JSONL and generates ASCII filenames", () => {
    const ws = makeDir();
    const jsonl = join(ws, "sess.jsonl");
    writeFileSync(
      jsonl,
      [
        JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-12-04T10:00:00Z", cwd: ws }),
        JSON.stringify({
          type: "message",
          id: "m1",
          parentId: null,
          timestamp: 1000,
          message: { role: "user", content: "Inspect bug", timestamp: 1000 }
        }),
        JSON.stringify({
          type: "message",
          id: "m2",
          parentId: "m1",
          timestamp: 2000,
          message: { role: "assistant", content: [{ type: "text", text: "Found token sk-abcdefghijklmnopqr" }], stopReason: "stop", timestamp: 2000 }
        })
      ].join("\n"),
      "utf8"
    );

    const out = readSessionFileRawMarkdown({
      filePath: jsonl,
      projectName: "My Cool Project!",
      cwd: ws,
      sessionId: "s1",
      sessionName: "Fix auth"
    });
    expect(out.filename).toMatch(/^transcript-my-cool-project-\d{8}-\d{4}\.md$/);
    expect(out.markdown).toContain("# Session Transcript: Fix auth");
    expect(out.markdown).toContain("Inspect bug");
    expect(out.markdown).not.toContain("sk-abcdefghijklmnopqr");
    expect(out.markdown).toContain("[REDACTED_TOKEN]");

    expect(buildExportFilename("Pi Studio", "handoff", new Date("2026-12-04T23:15:00Z"))).toMatch(
      /^handoff-pi-studio-\d{8}-\d{4}\.md$/
    );
    expect(buildRawSessionMarkdown({ projectName: "p", cwd: ws, turns: [] })).toContain("# Session Transcript");
  });

  it("handles --raw zero-LLM export and AI handoff before_agent_start directive in session-export.mjs + TurnAggregator", async () => {
    const handlers = new Map<string, (e: unknown, c: unknown) => unknown>();
    const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
    const sentCustom: Array<{ msg: Record<string, unknown>; opts: unknown }> = [];
    const sentUser: Array<string> = [];

    sessionExportExtension({
      on(ev: string, fn: (e: unknown, c: unknown) => unknown) {
        handlers.set(ev, fn);
      },
      registerCommand(name: string, def: { handler: (args: string, ctx: unknown) => Promise<void> }) {
        commands.set(name, def);
      },
      sendMessage: vi.fn(async (msg: Record<string, unknown>, opts: unknown) => {
        sentCustom.push({ msg, opts });
      }),
      sendUserMessage: vi.fn(async (text: string) => {
        sentUser.push(text);
      })
    });

    const ctx = {
      cwd: "/repo",
      isIdle: () => true,
      sessionManager: {
        getBranch: () => [
          { type: "message", message: { role: "user", content: "Hello" } },
          { type: "message", message: { role: "assistant", content: [{ type: "text", text: "World" }] } }
        ]
      }
    };

    await commands.get("export")!.handler("--raw --save docs/raw.md", ctx);
    expect(sentCustom).toHaveLength(1);
    expect(sentCustom[0]?.msg.customType).toBe(EXPORT_CUSTOM_TYPE);
    expect(sentCustom[0]?.msg.details).toMatchObject({ mode: "raw", save: true, savePath: "docs/raw.md" });
    expect(sentCustom[0]?.opts).toEqual({ triggerTurn: false });

    const agg = new TurnAggregator();
    const rawMsg = {
      role: "custom",
      customType: EXPORT_CUSTOM_TYPE,
      content: String(sentCustom[0]?.msg.content),
      display: true,
      details: sentCustom[0]?.msg.details,
      timestamp: 100
    };
    const startRes = agg.applyPiEvent({ type: "message_start", message: rawMsg });
    expect(startRes.updatedTurn).toBeUndefined();
    const customTurnRes = agg.applyPiEvent({ type: "message_end", message: rawMsg });
    expect(customTurnRes.updatedTurn?.exportMeta?.mode).toBe("raw");
    expect(customTurnRes.updatedTurn?.userMessage.text).toBe("/export --raw --save docs/raw.md");
    expect(agg.getTurns()).toHaveLength(1);

    await commands.get("export")!.handler("--save notes/next.md for Codex", ctx);
    expect(sentUser).toEqual(["/export --save notes/next.md for Codex"]);
    const injected = handlers.get("before_agent_start")!({ systemPrompt: "BASE", prompt: "/export --save notes/next.md for Codex" }, ctx) as {
      systemPrompt: string;
    };
    expect(injected.systemPrompt).toContain("Cross-Agent Session Handoff Export");
    expect(injected.systemPrompt).toContain("STRICT SECRET HYGIENE");

    // Normal prompt afterwards must NOT receive leaked export directive
    const normal = handlers.get("before_agent_start")!({ systemPrompt: "BASE", prompt: "Write a test" }, ctx);
    expect(normal).toBeUndefined();
  });
});
