import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { READ_ONLY_CORE_TOOLS, isToolListStrictlyReadOnly } from "../../src/shared/provider-capabilities.js";
import { isToolAllowedInReadOnly } from "../../extensions/permission-guard.mjs";
import { diffNewlyIntroducedErrors, LspManager } from "../../src/server/lsp-manager.js";
import { probeAllLanguageServers, readLspSettings, saveLspSettings } from "../../src/server/lsp-registry.js";

const tempDirs: string[] = [];
const managers: LspManager[] = [];

function makeTempDir(prefix: string): string {
  const raw = mkdtempSync(join(tmpdir(), prefix));
  const dir = realpathSync.native ? realpathSync.native(raw) : realpathSync(raw);
  tempDirs.push(dir);
  return dir;
}

function createTsFixtureWorkspace(root: string): void {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true
      },
      include: ["src/**/*.ts"]
    }),
    "utf8"
  );
  writeFileSync(
    join(root, "src", "math.ts"),
    [
      "/** Adds two numbers together. */",
      "export function addNumbers(a: number, b: number): number {",
      "  return a + b;",
      "}",
      ""
    ].join("\n"),
    "utf8"
  );
  writeFileSync(
    join(root, "src", "app.ts"),
    [
      'import { addNumbers } from "./math.js";',
      "",
      "export const total = addNumbers(2, 3);",
      "export const existingBroken: number = 'preexisting-error';",
      ""
    ].join("\n"),
    "utf8"
  );
}

afterEach(async () => {
  while (managers.length > 0) {
    const m = managers.pop()!;
    await m.shutdownAll().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  }
});

describe("M3 LSP Code Intelligence & LspManager", () => {
  it("allows `lsp` in read-only core tools and read-only subagent tool lists", () => {
    expect(READ_ONLY_CORE_TOOLS).toContain("lsp");
    expect(isToolAllowedInReadOnly("lsp")).toBe(true);
    expect(isToolListStrictlyReadOnly(["read", "grep", "find", "ls", "lsp"])).toBe(true);
    expect(isToolListStrictlyReadOnly(["read", "lsp", "edit"])).toBe(false);
  });

  it("diffs diagnostic multisets by (code, message) so line shifts never cause false positives", () => {
    const baseline = { "TS2322|Type 'string' is not assignable to type 'number'.": 1 };
    const shiftedOnly = [
      {
        path: "src/app.ts",
        line: 20, // shifted down from line 4
        column: 14,
        severity: "error" as const,
        code: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
        fingerprint: "TS2322|Type 'string' is not assignable to type 'number'."
      }
    ];
    expect(diffNewlyIntroducedErrors(baseline, shiftedOnly)).toEqual([]);

    const withNewError = [
      ...shiftedOnly,
      {
        path: "src/app.ts",
        line: 6,
        column: 14,
        severity: "error" as const,
        code: "TS2322",
        message: "Type 'string' is not assignable to type 'number'.",
        fingerprint: "TS2322|Type 'string' is not assignable to type 'number'."
      },
      {
        path: "src/app.ts",
        line: 7,
        column: 1,
        severity: "error" as const,
        code: "TS2304",
        message: "Cannot find name 'missingIdent'.",
        fingerprint: "TS2304|Cannot find name 'missingIdent'."
      }
    ];
    const diff = diffNewlyIntroducedErrors(baseline, withNewError);
    expect(diff.map((d) => d.code)).toEqual(["TS2322", "TS2304"]);
  });

  it("zero-install TypeScript tsserver supports definition, references, symbols, hover, diagnostics, and incremental post-edit diff", async () => {
    const agentDir = makeTempDir("pi-lsp-agent-");
    const ws = makeTempDir("pi-lsp-ts-");
    createTsFixtureWorkspace(ws);

    const probes = probeAllLanguageServers(ws, agentDir);
    const tsProbe = probes.find((p) => p.languageId === "typescript");
    expect(tsProbe?.available).toBe(true);
    expect(tsProbe?.protocol).toBe("tsserver");

    const manager = new LspManager({ agentDirOverride: agentDir });
    managers.push(manager);
    const ctx = { cwd: ws, authorizedRoots: [ws] };

    // 1. Definition from app.ts -> math.ts
    const defRes = await manager.handleBridgeRequest(
      { op: "tool", action: "definition", path: "src/app.ts", line: 3, column: 24 },
      ctx
    );
    expect(defRes.ok).toBe(true);
    expect(defRes.available).toBe(true);
    expect(defRes.locations?.some((loc) => loc.path.endsWith("src/math.ts") && loc.line === 2)).toBe(true);

    // 2. Cross-file references from math.ts -> finds both math.ts and app.ts
    const refRes = await manager.handleBridgeRequest(
      { op: "tool", action: "references", path: "src/math.ts", line: 2, column: 18 },
      ctx
    );
    expect(refRes.ok).toBe(true);
    expect(refRes.locations?.some((loc) => loc.path.endsWith("src/app.ts") && loc.line === 3)).toBe(true);

    // 3. Hover type signature
    const hoverRes = await manager.handleBridgeRequest(
      { op: "tool", action: "hover", path: "src/app.ts", line: 3, column: 24 },
      ctx
    );
    expect(hoverRes.ok).toBe(true);
    expect(hoverRes.hover).toContain("addNumbers");
    expect(hoverRes.hover).toContain("number");

    // 4. File symbols & workspace symbols
    const fileSyms = await manager.handleBridgeRequest(
      { op: "tool", action: "symbols", path: "src/math.ts" },
      ctx
    );
    expect(fileSyms.ok).toBe(true);
    expect(fileSyms.symbols?.some((s) => s.name === "addNumbers")).toBe(true);

    const wsSyms = await manager.handleBridgeRequest(
      { op: "tool", action: "symbols", query: "addNumbers" },
      ctx
    );
    expect(wsSyms.ok).toBe(true);
    expect(wsSyms.symbols?.some((s) => s.name === "addNumbers")).toBe(true);

    // 5. Explicit diagnostics sees the pre-existing error in app.ts
    const diagRes = await manager.handleBridgeRequest(
      { op: "tool", action: "diagnostics", path: "src/app.ts" },
      ctx
    );
    expect(diagRes.ok).toBe(true);
    expect(diagRes.diagnostics?.some((d) => d.code === "TS2322")).toBe(true);

    // 6. Post-edit incremental diagnostics: inserting comment lines above shifts line numbers -> 0 new errors!
    const pre1 = await manager.handleBridgeRequest({ op: "pre_edit", path: "src/app.ts" }, ctx);
    expect(pre1.available).toBe(true);
    writeFileSync(
      join(ws, "src", "app.ts"),
      [
        "// line shift comment 1",
        "// line shift comment 2",
        'import { addNumbers } from "./math.js";',
        "",
        "export const total = addNumbers(2, 3);",
        "export const existingBroken: number = 'preexisting-error';",
        ""
      ].join("\n"),
      "utf8"
    );
    const post1 = await manager.handleBridgeRequest(
      { op: "post_edit", path: "src/app.ts", baselineCounts: pre1.baselineCounts },
      ctx
    );
    expect(post1.ok).toBe(true);
    expect(post1.newErrors).toEqual([]);

    // 7. Introducing a brand-new error reports ONLY that new error
    const pre2 = await manager.handleBridgeRequest({ op: "pre_edit", path: "src/app.ts" }, ctx);
    writeFileSync(
      join(ws, "src", "app.ts"),
      [
        "// line shift comment 1",
        "// line shift comment 2",
        'import { addNumbers } from "./math.js";',
        "",
        "export const total = addNumbers(2, 'bad-arg');",
        "export const existingBroken: number = 'preexisting-error';",
        ""
      ].join("\n"),
      "utf8"
    );
    const post2 = await manager.handleBridgeRequest(
      { op: "post_edit", path: "src/app.ts", baselineCounts: pre2.baselineCounts },
      ctx
    );
    expect(post2.ok).toBe(true);
    expect(post2.newErrors?.length).toBe(1);
    expect(post2.newErrors?.[0]?.code).toBe("TS2345");
    expect(post2.newErrors?.[0]?.line).toBe(5);
  }, 30_000);

  it("isolates drivers per workspace root, reuses same workspace PID, and auto-reaps idle instances", async () => {
    const agentDir = makeTempDir("pi-lsp-agent-");
    const wsA = makeTempDir("pi-lsp-wsA-");
    const wsB = makeTempDir("pi-lsp-wsB-");
    createTsFixtureWorkspace(wsA);
    createTsFixtureWorkspace(wsB);

    const manager = new LspManager({ agentDirOverride: agentDir, idleReapMs: 5_000 });
    managers.push(manager);

    await manager.handleBridgeRequest(
      { op: "tool", action: "hover", path: "src/math.ts", line: 2, column: 18 },
      { cwd: wsA, authorizedRoots: [wsA] }
    );
    const pidA1 = manager.getActiveInstances().find((i) => i.workspaceRoot === wsA)?.pid;
    expect(pidA1).toBeTypeOf("number");

    // Second call on wsA reuses the exact same tsserver PID
    await manager.handleBridgeRequest(
      { op: "tool", action: "symbols", path: "src/math.ts" },
      { cwd: wsA, authorizedRoots: [wsA] }
    );
    const pidA2 = manager.getActiveInstances().find((i) => i.workspaceRoot === wsA)?.pid;
    expect(pidA2).toBe(pidA1);

    // Call on wsB (e.g. an isolated Git worktree) spawns a separate tsserver PID
    await manager.handleBridgeRequest(
      { op: "tool", action: "hover", path: "src/math.ts", line: 2, column: 18 },
      { cwd: wsB, authorizedRoots: [wsB] }
    );
    const active = manager.getActiveInstances();
    expect(active.length).toBe(2);
    const pidB = active.find((i) => i.workspaceRoot === wsB)?.pid;
    expect(pidB).toBeTypeOf("number");
    expect(pidB).not.toBe(pidA1);

    // Deterministic idle reap check at future timestamp beyond idleReapMs
    const reaped = await manager.reapIdleDrivers(Date.now() + 10_000);
    expect(reaped).toBe(2);
    expect(manager.getActiveInstances()).toEqual([]);
  }, 30_000);

  it("supports standard JSON-RPC 2.0 stdio LSP servers via customServers config", async () => {
    const agentDir = makeTempDir("pi-lsp-jsonrpc-agent-");
    const ws = makeTempDir("pi-lsp-jsonrpc-ws-");
    const sampleFile = join(ws, "demo.mocklang");
    writeFileSync(sampleFile, "fn greet() -> ok\n", "utf8");

    // Minimal Node JSON-RPC 2.0 LSP server implementing initialize, definition, hover, publishDiagnostics
    const mockServerScript = join(ws, "mock-lsp.mjs");
    writeFileSync(
      mockServerScript,
      `
import { pathToFileURL } from "node:url";
let buf = Buffer.alloc(0);
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  process.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n");
  process.stdout.write(body);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const idx = buf.indexOf("\\r\\n\\r\\n");
    if (idx < 0) break;
    const header = buf.subarray(0, idx).toString("ascii");
    const m = /Content-Length:\\s*(\\d+)/i.exec(header);
    if (!m) { buf = buf.subarray(idx + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < idx + 4 + len) break;
    const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString("utf8"));
    buf = buf.subarray(idx + 4 + len);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { hoverProvider: true, definitionProvider: true } } });
    } else if (msg.method === "textDocument/didOpen" || msg.method === "textDocument/didChange") {
      const uri = msg.params.textDocument.uri;
      const text = msg.params.textDocument.text ?? msg.params.contentChanges?.[0]?.text ?? "";
      const diags = text.includes("ERR_TOKEN")
        ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } }, severity: 1, code: "MOCK001", message: "Unexpected ERR_TOKEN" }]
        : [];
      send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: diags } });
    } else if (msg.method === "textDocument/hover") {
      send({ jsonrpc: "2.0", id: msg.id, result: { contents: { kind: "markdown", value: "fn greet(): MockResult" } } });
    } else if (msg.method === "textDocument/definition") {
      send({ jsonrpc: "2.0", id: msg.id, result: [{ uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 3 }, end: { line: 0, character: 8 } } }] });
    } else if (msg.method === "shutdown") {
      send({ jsonrpc: "2.0", id: msg.id, result: null });
    } else if (msg.method === "exit") {
      process.exit(0);
    } else if (msg.id !== undefined) {
      send({ jsonrpc: "2.0", id: msg.id, result: null });
    }
  }
});
`,
      "utf8"
    );

    saveLspSettings(
      {
        enabled: true,
        postEditDiagnostics: true,
        customServers: {
          mocklang: {
            command: process.execPath,
            args: [mockServerScript],
            extensions: [".mocklang"],
            protocol: "lsp"
          }
        }
      },
      agentDir
    );
    expect(readLspSettings(agentDir).customServers.mocklang?.extensions).toEqual([".mocklang"]);

    const manager = new LspManager({ agentDirOverride: agentDir });
    managers.push(manager);
    const ctx = { cwd: ws, authorizedRoots: [ws] };

    const hoverRes = await manager.handleBridgeRequest(
      { op: "tool", action: "hover", path: "demo.mocklang", line: 1, column: 4 },
      ctx
    );
    expect(hoverRes.ok).toBe(true);
    expect(hoverRes.available).toBe(true);
    expect(hoverRes.hover).toContain("fn greet(): MockResult");

    const defRes = await manager.handleBridgeRequest(
      { op: "tool", action: "definition", path: "demo.mocklang", line: 1, column: 4 },
      ctx
    );
    expect(defRes.locations?.[0]?.line).toBe(1);
    expect(defRes.locations?.[0]?.column).toBe(4);

    // Push publishDiagnostics after editing to include ERR_TOKEN
    const pre = await manager.handleBridgeRequest({ op: "pre_edit", path: "demo.mocklang" }, ctx);
    expect(pre.baselineCounts).toEqual({});
    writeFileSync(sampleFile, "ERR_TOKEN\n", "utf8");
    const post = await manager.handleBridgeRequest(
      { op: "post_edit", path: "demo.mocklang", baselineCounts: pre.baselineCounts },
      ctx
    );
    expect(post.ok).toBe(true);
    expect(post.newErrors?.length).toBe(1);
    expect(post.newErrors?.[0]?.code).toBe("MOCK001");
  }, 20_000);

  it("degrades silently on unmapped files and enforces workspace root & secret file confinement", async () => {
    const agentDir = makeTempDir("pi-lsp-confine-agent-");
    const ws = makeTempDir("pi-lsp-confine-ws-");
    const outside = makeTempDir("pi-lsp-outside-");
    writeFileSync(join(ws, "notes.xyz"), "plain text\n", "utf8");
    writeFileSync(join(ws, "auth.json"), '{"secret":"no"}\n', "utf8");
    writeFileSync(join(outside, "escape.ts"), "export const x = 1;\n", "utf8");
    symlinkSync(join(outside, "escape.ts"), join(ws, "link-escape.ts"));

    const manager = new LspManager({ agentDirOverride: agentDir });
    managers.push(manager);
    const ctx = { cwd: ws, authorizedRoots: [ws] };

    // Unknown file extension -> graceful unavailable (never error)
    const unknown = await manager.handleBridgeRequest(
      { op: "tool", action: "diagnostics", path: "notes.xyz" },
      ctx
    );
    expect(unknown.ok).toBe(true);
    expect(unknown.available).toBe(false);

    // Secret basename blocked
    const secretRes = await manager.handleBridgeRequest(
      { op: "tool", action: "diagnostics", path: "auth.json" },
      ctx
    );
    expect(secretRes.ok).toBe(false);

    // Symlink escape blocked
    const escapeRes = await manager.handleBridgeRequest(
      { op: "tool", action: "diagnostics", path: "link-escape.ts" },
      ctx
    );
    expect(escapeRes.ok).toBe(false);

    // Disabled in settings -> skipped cleanly
    saveLspSettings({ enabled: false }, agentDir);
    const disabledRes = await manager.handleBridgeRequest(
      { op: "tool", action: "diagnostics", path: "notes.xyz" },
      ctx
    );
    expect(disabledRes.ok).toBe(true);
    expect(disabledRes.available).toBe(false);
    expect(disabledRes.skipped).toBe(true);
  });
});
