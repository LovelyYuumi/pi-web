import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RepoMapIndexManager,
  readCodebaseIntelSettings,
  saveCodebaseIntelSettings,
  tokenizeSearchText
} from "../../src/server/repo-map-index.js";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const raw = mkdtempSync(path.join(tmpdir(), prefix));
  const canon = realpathSync.native ? realpathSync.native(raw) : realpathSync(raw);
  tempRoots.push(canon);
  return canon;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  }
});

describe("M7 RepoMapIndexManager & Codebase Intelligence", () => {
  it("tokenizes camelCase, PascalCase, snake_case, and CJK cleanly", () => {
    const tokens = tokenizeSearchText("SessionRuntimeManager get_user_auth_token 沙箱隔离");
    expect(tokens).toContain("sessionruntimemanager");
    expect(tokens).toContain("session");
    expect(tokens).toContain("runtime");
    expect(tokens).toContain("manager");
    expect(tokens).toContain("user");
    expect(tokens).toContain("auth");
    expect(tokens).toContain("token");
    expect(tokens).toContain("沙箱");
  });

  it("extracts multi-language symbols, ranks core imported modules higher, and respects maxTokens", async () => {
    const ws = makeTempDir("pi-studio-m7-multi-");
    mkdirSync(path.join(ws, "src"), { recursive: true });
    mkdirSync(path.join(ws, "py"), { recursive: true });
    mkdirSync(path.join(ws, "go"), { recursive: true });
    mkdirSync(path.join(ws, "rs"), { recursive: true });

    // Core TS module imported by 3 callers -> should rank near top via PageRank-lite
    writeFileSync(
      path.join(ws, "src", "authCore.ts"),
      `export interface SessionToken { id: string; expiresAt: number; }\n` +
        `export class AuthTokenManager {\n` +
        `  verifySessionToken(raw: string): SessionToken | null { return null; }\n` +
        `}\n` +
        `export function createAuthTokenManager(): AuthTokenManager { return new AuthTokenManager(); }\n`,
      "utf8"
    );
    for (const caller of ["apiA.ts", "apiB.ts", "apiC.ts"]) {
      writeFileSync(
        path.join(ws, "src", caller),
        `import { createAuthTokenManager } from "./authCore.js";\nexport function run_${caller.slice(0, 4)}() { return createAuthTokenManager(); }\n`,
        "utf8"
      );
    }
    writeFileSync(
      path.join(ws, "py", "worker.py"),
      `class BillingWorker:\n    def settle_invoice(self, invoice_id: str) -> bool:\n        return True\n\ndef compute_tax_rate(region: str) -> float:\n    return 0.08\n`,
      "utf8"
    );
    writeFileSync(
      path.join(ws, "go", "router.go"),
      `package router\ntype RouteTable struct {}\nfunc NewRouteTable() *RouteTable { return &RouteTable{} }\n`,
      "utf8"
    );
    writeFileSync(
      path.join(ws, "rs", "engine.rs"),
      `pub struct LedgerEngine {}\npub fn reconcile_balance(amount: i64) -> i64 { amount }\n`,
      "utf8"
    );

    const mgr = new RepoMapIndexManager();
    try {
      const status = await mgr.getStatus(ws);
      expect(status.fileCount).toBe(7);
      expect(status.symbolCount).toBeGreaterThanOrEqual(10);
      expect(status.edgeCount).toBeGreaterThanOrEqual(3);
      expect(status.languages.typescript).toBe(4);
      expect(status.languages.python).toBe(1);
      expect(status.languages.go).toBe(1);
      expect(status.languages.rust).toBe(1);

      const map = await mgr.renderRepoMap({ workspaceRoot: ws, maxTokens: 1200 });
      expect(map.ok).toBe(true);
      expect(map.tree).toContain("src/authCore.ts");
      expect(map.tree).toContain("AuthTokenManager");
      expect(map.tree).toContain("BillingWorker");
      expect(map.tree).toContain("NewRouteTable");
      expect(map.tree).toContain("reconcile_balance");
      // Core imported module must appear before leaf callers
      expect(map.tree.indexOf("src/authCore.ts")).toBeLessThan(map.tree.indexOf("src/apiA.ts"));

      // Strict token cap truncation
      const tight = await mgr.renderRepoMap({ workspaceRoot: ws, maxTokens: 200 });
      expect(tight.ok).toBe(true);
      expect(tight.estimatedTokens).toBeLessThanOrEqual(260);
    } finally {
      mgr.disposeAll();
    }
  });

  it("updates incrementally on file edit and deletion and ranks camelCase/snake_case hybrid search accurately", async () => {
    const ws = makeTempDir("pi-studio-m7-inc-");
    mkdirSync(path.join(ws, "src"), { recursive: true });
    const fileA = path.join(ws, "src", "scheduler.ts");
    const fileB = path.join(ws, "src", "tempHelper.ts");
    writeFileSync(fileA, `export function dispatchCronJob(id: string) { return id; }\n`, "utf8");
    writeFileSync(fileB, `export function obsoleteScratchFn() { return 1; }\n`, "utf8");

    const mgr = new RepoMapIndexManager();
    try {
      const hit1 = await mgr.searchCodebase({ workspaceRoot: ws, query: "dispatch cron" });
      expect(hit1.ok).toBe(true);
      expect(hit1.hits[0]?.path).toBe("src/scheduler.ts");
      expect(hit1.hits[0]?.symbol).toBe("dispatchCronJob");

      // Edit fileA to add a new symbol and delete fileB
      writeFileSync(
        fileA,
        `export function dispatchCronJob(id: string) { return id; }\nexport function reconcileBackoffWindow(ms: number) { return ms * 2; }\n`,
        "utf8"
      );
      unlinkSync(fileB);
      mgr.markFileDirty(ws, fileA);
      mgr.markFileDirty(ws, fileB);

      const hit2 = await mgr.searchCodebase({ workspaceRoot: ws, query: "backoff window", kind: "symbol" });
      expect(hit2.ok).toBe(true);
      expect(hit2.hits[0]?.symbol).toBe("reconcileBackoffWindow");
      expect(hit2.hits[0]?.line).toBe(2);

      const deletedSearch = await mgr.searchCodebase({ workspaceRoot: ws, query: "obsoleteScratchFn" });
      expect(deletedSearch.hits.length).toBe(0);
    } finally {
      mgr.disposeAll();
    }
  });

  it("filters secret files, skips outside symlinks, and rejects path traversal outside authorizedRoots", async () => {
    const root = makeTempDir("pi-studio-m7-sec-");
    const ws = path.join(root, "ws");
    const outside = path.join(root, "outside");
    mkdirSync(ws, { recursive: true });
    mkdirSync(outside, { recursive: true });

    writeFileSync(path.join(ws, "app.ts"), `export function healthyApp() { return true; }\n`, "utf8");
    writeFileSync(path.join(ws, ".env"), `API_KEY=SHOULD_NEVER_BE_INDEXED\n`, "utf8");
    writeFileSync(path.join(ws, "auth.json"), `{"secret":"CANARY_AUTH"}\n`, "utf8");
    const outsideFile = path.join(outside, "escape.ts");
    writeFileSync(outsideFile, `export function secretOutsideSymbol() { return 42; }\n`, "utf8");
    try {
      symlinkSync(outsideFile, path.join(ws, "linked-escape.ts"));
    } catch {
      // Windows unprivileged symlink creation may fail; skip link creation cleanly
    }

    const mgr = new RepoMapIndexManager();
    try {
      const searchSecret = await mgr.searchCodebase({ workspaceRoot: ws, query: "SHOULD_NEVER_BE_INDEXED" });
      expect(searchSecret.hits.length).toBe(0);

      const searchOutside = await mgr.searchCodebase({ workspaceRoot: ws, query: "secretOutsideSymbol" });
      expect(searchOutside.hits.length).toBe(0);

      const escapeMap = await mgr.renderRepoMap({
        workspaceRoot: ws,
        authorizedRoots: [ws],
        path: "../outside"
      });
      expect(escapeMap.ok).toBe(false);
      expect(escapeMap.error).toContain("越出");
    } finally {
      mgr.disposeAll();
    }
  });

  it("discovers deferred codemode MCP servers and skills via tool_search while enforcing Project Trust and settings persistence", () => {
    const root = makeTempDir("pi-studio-m7-tools-");
    const agentDir = path.join(root, "agent");
    const ws = path.join(root, "ws");
    mkdirSync(path.join(agentDir, "skills", "deploy-canary"), { recursive: true });
    mkdirSync(path.join(ws, ".pi", "skills", "repo-release"), { recursive: true });

    writeFileSync(
      path.join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "linear-tracker": {
            command: "npx",
            args: ["-y", "linear-mcp"],
            exposure: "codemode",
            description: "Track Linear issues and sprint milestones",
            env: { LINEAR_API_KEY: "sk-secret-must-not-leak" }
          }
        }
      }),
      "utf8"
    );
    writeFileSync(
      path.join(ws, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "internal-db": {
            command: "node",
            args: ["db-mcp.js"],
            exposure: "codemode",
            description: "Query project staging postgres schema"
          }
        }
      }),
      "utf8"
    );
    writeFileSync(
      path.join(agentDir, "skills", "deploy-canary", "SKILL.md"),
      `---\nname: deploy-canary\ndescription: Roll out canary deployments safely\n---\n# Canary\n`,
      "utf8"
    );
    writeFileSync(
      path.join(ws, ".pi", "skills", "repo-release", "SKILL.md"),
      `---\nname: repo-release\ndescription: Prepare project release changelog and tag\n---\n# Release\n`,
      "utf8"
    );

    const mgr = new RepoMapIndexManager();
    try {
      // Untrusted project: global MCP/skills visible, project-scoped MCP/skills excluded, zero secrets leaked!
      const untrusted = mgr.searchTools({
        query: "linear",
        agentDirOverride: agentDir,
        projectCwd: ws,
        projectTrusted: false
      });
      expect(untrusted.ok).toBe(true);
      expect(untrusted.matches.some((m) => m.name === "linear-tracker" && m.exposure === "codemode")).toBe(true);
      expect(JSON.stringify(untrusted)).not.toContain("sk-secret-must-not-leak");

      const untrustedProj = mgr.searchTools({
        query: "postgres",
        agentDirOverride: agentDir,
        projectCwd: ws,
        projectTrusted: false
      });
      expect(untrustedProj.matches.some((m) => m.name === "internal-db")).toBe(false);

      // Trusted project: project MCP and project skill become discoverable
      const trustedProj = mgr.searchTools({
        query: "release",
        scope: "skill",
        agentDirOverride: agentDir,
        projectCwd: ws,
        projectTrusted: true
      });
      expect(trustedProj.matches.some((m) => m.name === "repo-release")).toBe(true);

      // Settings persistence
      const saved = saveCodebaseIntelSettings({ enabled: false, defaultMaxTokens: 2500 }, agentDir);
      expect(saved).toEqual({ enabled: false, defaultMaxTokens: 2500 });
      expect(readCodebaseIntelSettings(agentDir)).toEqual({ enabled: false, defaultMaxTokens: 2500 });
    } finally {
      mgr.disposeAll();
    }
  });
});
