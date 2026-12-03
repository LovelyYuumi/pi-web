import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyMcpImport,
  parseCodexMcpToml,
  scanExternalMcpConfigs,
  splitEmbeddedCommand
} from "../../src/pi/mcp-importer.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("Universal MCP Importer (6 clients + Pi 1.8.0 rules)", () => {
  it("splits embedded command strings cleanly and flags complex shell constructs", () => {
    expect(splitEmbeddedCommand("npx -y @acme/mcp --port 3000")).toEqual({
      command: "npx",
      args: ["-y", "@acme/mcp", "--port", "3000"],
      splitApplied: true,
      needsManualReview: false
    });
    const shellCmd = splitEmbeddedCommand("sh -c 'npx foo | cat'");
    expect(shellCmd.needsManualReview).toBe(true);
  });

  it("parses Codex TOML mcp_servers blocks", () => {
    const parsed = parseCodexMcpToml(`
[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]

[mcp_servers.context7.env]
CONTEXT7_API_KEY = "ctx-secret"

[mcp_servers.remote]
url = "https://mcp.example.com/mcp"

[mcp_servers.remote.http_headers]
Authorization = "Bearer tok-123"
`);
    expect(parsed.context7).toMatchObject({
      command: "npx",
      args: ["-y", "@upstash/context7-mcp"],
      env: { CONTEXT7_API_KEY: "ctx-secret" }
    });
    expect(parsed.remote).toMatchObject({
      url: "https://mcp.example.com/mcp",
      http_headers: { Authorization: "Bearer tok-123" }
    });
  });

  it("scans isolated client configs, masks secrets, rejects SSE, and always sets enabled: false on apply", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mcp-import-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const home = path.join(tmp, "home");
    const agentDir = path.join(tmp, "agent");
    const cwd = path.join(tmp, "proj");
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });

    fs.writeFileSync(
      path.join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          github: {
            command: "npx -y @modelcontextprotocol/server-github",
            env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_realSecretValue999" }
          },
          legacySse: { type: "sse", url: "https://old.example.com/sse" }
        }
      })
    );
    fs.writeFileSync(
      path.join(home, ".codex", "config.toml"),
      `
[mcp_servers.docs]
url = "https://docs.example.com/mcp"
[mcp_servers.docs.http_headers]
Authorization = "Bearer secretHeaderToken"
`
    );

    const scan = scanExternalMcpConfigs({ agentDirOverride: agentDir, projectCwd: cwd, homeDirOverride: home });
    const githubCand = scan.candidates.find((c) => c.name === "github")!;
    const sseCand = scan.candidates.find((c) => c.name === "legacySse")!;
    const docsCand = scan.candidates.find((c) => c.name === "docs")!;

    expect(githubCand.config).toMatchObject({
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      enabled: false
    });
    expect((githubCand.config.env as Record<string, string>).GITHUB_PERSONAL_ACCESS_TOKEN).toBe("__PI_STUDIO_REDACTED__");
    expect(sseCand.unsupportedSse).toBe(true);
    expect(JSON.stringify(scan)).not.toContain("ghp_realSecretValue999");
    expect(JSON.stringify(scan)).not.toContain("secretHeaderToken");

    const applied = applyMcpImport({
      scope: "global",
      agentDirOverride: agentDir,
      homeDirOverride: home,
      items: [
        { id: githubCand.id, conflictPolicy: "overwrite", convertSecretsToEnvRef: true },
        { id: docsCand.id, conflictPolicy: "overwrite", convertSecretsToEnvRef: true },
        { id: sseCand.id, conflictPolicy: "skip", convertSecretsToEnvRef: true }
      ]
    });

    expect(applied.imported).toEqual(["github", "docs"]);
    expect(applied.skipped).toEqual(["legacySse"]);

    const written = JSON.parse(fs.readFileSync(path.join(agentDir, "mcp.json"), "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    // Critical safety invariant: imported MCPs always start disabled!
    expect(written.mcpServers.github?.enabled).toBe(false);
    expect(written.mcpServers.docs?.enabled).toBe(false);
    expect((written.mcpServers.github?.env as Record<string, string>).GITHUB_PERSONAL_ACCESS_TOKEN).toMatch(/^\$\{[A-Z0-9_]+\}$/);
    expect((written.mcpServers.docs?.headers as Record<string, string>).Authorization).toBe("Bearer ${DOCS_AUTHORIZATION}");
  });

  it("parses multiline TOML arrays/inline env, preserves OpenCode cwd, and disambiguates colliding sanitized names", () => {
    const parsedToml = parseCodexMcpToml(`
[mcp_servers.multi]
command = "npx"
args = [
  "-y",
  "@acme/multi-mcp", # inline comment
]
env = { KEY_A = "valA", KEY_B = "valB" }
`);
    expect(parsedToml.multi).toMatchObject({
      command: "npx",
      args: ["-y", "@acme/multi-mcp"],
      env: { KEY_A: "valA", KEY_B: "valB" }
    });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mcp-import-edge-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const home = path.join(tmp, "home");
    const agentDir = path.join(tmp, "agent");
    const cwd = path.join(tmp, "proj");
    fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });

    fs.writeFileSync(
      path.join(home, ".config", "opencode", "opencode.json"),
      JSON.stringify({
        mcp: {
          "my:mcp": { type: "local", command: ["node", "one.js"], cwd: "/opt/mcp-one", environment: { TOKEN: "tok-one" } }
        }
      })
    );
    fs.writeFileSync(
      path.join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "my/mcp": { command: "node", args: ["two.js"], env: { TOKEN: "tok-two" } }
        }
      })
    );

    const scan = scanExternalMcpConfigs({
      agentDirOverride: agentDir,
      projectCwd: cwd,
      homeDirOverride: home,
      platformOverride: "linux"
    });
    const oneCand = scan.candidates.find((c) => c.source === "opencode")!;
    const twoCand = scan.candidates.find((c) => c.source === "cursor")!;
    expect(oneCand.name).toBe("my-mcp");
    expect(twoCand.name).toBe("my-mcp");
    expect(oneCand.id).not.toBe(twoCand.id);
    expect(oneCand.config.cwd).toBe("/opt/mcp-one");

    const applied = applyMcpImport({
      scope: "global",
      agentDirOverride: agentDir,
      projectCwd: cwd,
      homeDirOverride: home,
      platformOverride: "linux",
      items: [
        { id: oneCand.id, conflictPolicy: "overwrite", convertSecretsToEnvRef: false },
        { id: twoCand.id, conflictPolicy: "rename", targetName: "my-mcp-two", convertSecretsToEnvRef: false }
      ]
    });
    expect(applied.imported).toEqual(["my-mcp", "my-mcp-two"]);
    const disk = JSON.parse(fs.readFileSync(path.join(agentDir, "mcp.json"), "utf8")) as {
      mcpServers: Record<string, { env?: Record<string, string>; cwd?: string; enabled?: boolean }>;
    };
    expect(disk.mcpServers["my-mcp"]?.env?.TOKEN).toBe("tok-one");
    expect(disk.mcpServers["my-mcp"]?.cwd).toBe("/opt/mcp-one");
    expect(disk.mcpServers["my-mcp-two"]?.env?.TOKEN).toBe("tok-two");
    expect(disk.mcpServers["my-mcp"]?.enabled).toBe(false);
    expect(disk.mcpServers["my-mcp-two"]?.enabled).toBe(false);
  });
});
