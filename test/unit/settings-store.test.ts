import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deleteCustomProvider,
  readCustomProvidersSafe,
  setModelContextWindowOverride,
  upsertCustomProvider,
  writePiModelSettings
} from "../../src/pi/settings-store.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function mkAgentDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-settings-"));
  tempDirs.push(dir);
  return dir;
}

describe("settings-store safety & modelOverrides separation", () => {
  it("excludes modelOverrides-only providers from readCustomProvidersSafe and preserves overrides when deleting a custom endpoint", () => {
    const agentDir = mkAgentDir();
    setModelContextWindowOverride("openai", "gpt-5", 500_000, agentDir);
    upsertCustomProvider(
      "my-proxy",
      {
        name: "My Proxy",
        baseUrl: "https://proxy.example.invalid/v1",
        api: "openai-completions",
        apiKey: "secret-key",
        models: [{ id: "custom-model", name: "Custom Model", contextWindow: 128000 }]
      },
      agentDir
    );
    setModelContextWindowOverride("mixed-prov", "m1", 256_000, agentDir);
    upsertCustomProvider(
      "mixed-prov",
      {
        baseUrl: "https://mixed.example.invalid/v1",
        models: [{ id: "m2" }]
      },
      agentDir
    );

    const customs = readCustomProvidersSafe(agentDir);
    expect(customs.map((c) => c.providerId).sort()).toEqual(["mixed-prov", "my-proxy"]);
    expect(customs.some((c) => c.providerId === "openai")).toBe(false);

    // Deleting custom endpoint for mixed-prov must preserve its modelOverrides
    deleteCustomProvider("mixed-prov", agentDir);
    const modelsDoc = JSON.parse(fs.readFileSync(path.join(agentDir, "models.json"), "utf8")) as {
      providers: Record<string, Record<string, unknown>>;
    };
    expect(modelsDoc.providers["mixed-prov"]).toBeDefined();
    expect(modelsDoc.providers["mixed-prov"]?.baseUrl).toBeUndefined();
    expect(modelsDoc.providers["mixed-prov"]?.modelOverrides).toEqual({
      m1: { contextWindow: 256000 }
    });
  });

  it("refuses to overwrite malformed settings.json or models.json files", () => {
    const agentDir = mkAgentDir();
    const settingsPath = path.join(agentDir, "settings.json");
    const modelsPath = path.join(agentDir, "models.json");
    fs.writeFileSync(settingsPath, "{ broken json", "utf8");
    fs.writeFileSync(modelsPath, "[1, 2, 3]", "utf8");

    expect(() => writePiModelSettings({ enabledModels: ["openai/gpt-5"] }, agentDir)).toThrow(/JSON 格式无效/);
    expect(fs.readFileSync(settingsPath, "utf8")).toBe("{ broken json");

    expect(() => setModelContextWindowOverride("openai", "gpt-5", 200000, agentDir)).toThrow(/JSON 格式无效/);
    expect(fs.readFileSync(modelsPath, "utf8")).toBe("[1, 2, 3]");
  });
});
