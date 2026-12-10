import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ThirdPartyAgentManager } from "../../src/pi/third-party-agents.js";

describe("ThirdPartyAgentManager.uninstall", () => {
  const tempDirs: string[] = [];

  function makeAgentDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "pi-web-acp-uninstall-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("uninstalls Qoder ACP extension, managed CLI, and Pi auth entry without removing other providers", async () => {
    const agentDir = makeAgentDir();
    const extDir = join(agentDir, "extensions", "pi-studio-qoder");
    const cliDir = join(agentDir, "pi-studio", "qoder-cli", "node_modules", "@qoder-ai", "qodercli", "bundle");
    mkdirSync(extDir, { recursive: true });
    mkdirSync(cliDir, { recursive: true });
    for (const file of ["cli.mjs", "settings.mjs", "acp.mjs", "index.js"]) {
      writeFileSync(join(extDir, file), "// mock\n", "utf8");
    }
    writeFileSync(join(cliDir, "qodercli.js"), "// mock cli\n", "utf8");
    writeFileSync(
      join(agentDir, "auth.json"),
      JSON.stringify({
        "qoder-acp": { type: "oauth", access: "qoder-cli-login" },
        openai: { type: "api_key", key: "sk-keep" }
      }),
      "utf8"
    );
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "qoder-acp",
        defaultModel: "rmodel_latest",
        enabledModels: [
          "qoder-acp/d5fe4642-4af3-4233-aab6-d5d977ec99e4",
          "qoder-acp/rmodel_latest:high",
          "openai-codex/gpt-6.2-astra"
        ]
      }),
      "utf8"
    );

    const mgr = new ThirdPartyAgentManager({
      piBin: "",
      agentDirOverride: agentDir,
      offline: true,
      onReady: async () => {}
    });

    expect(mgr.list().find((a) => a.id === "qoder")?.extensionInstalled).toBe(true);

    const after = await mgr.uninstall("qoder");
    const qoderAfter = after.find((a) => a.id === "qoder");
    expect(qoderAfter?.extensionInstalled).toBe(false);
    expect(qoderAfter?.models).toEqual([]);
    expect(existsSync(extDir)).toBe(false);
    expect(existsSync(join(agentDir, "pi-studio", "qoder-cli"))).toBe(false);

    const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8"));
    expect(auth["qoder-acp"]).toBeUndefined();
    expect(auth.openai).toEqual({ type: "api_key", key: "sk-keep" });

    const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    expect(settings.enabledModels).toEqual(["openai-codex/gpt-6.2-astra"]);
    expect(settings.defaultProvider).toBeUndefined();
    expect(settings.defaultModel).toBeUndefined();
  });
});
