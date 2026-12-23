import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  REDACTED_SENTINEL,
  redactConfigForBrowser,
  rehydrateRedactedSecrets
} from "../../src/pi/config-redaction.js";
import {
  applyGlobalDefaultContextWindowToModels,
  deleteCustomProvider,
  getPiDefaultPermissionPath,
  readConfiguredDefaultPermissionMode,
  readCustomProvidersSafe,
  readDefaultPermissionMode,
  readGlobalDefaultContextWindow,
  readModelContextWindowOverrides,
  readPiModelSettings,
  setModelContextWindowOverride,
  upsertCustomProvider,
  writeDefaultPermissionMode,
  writeGlobalDefaultContextWindow,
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
  it("retains model pricing on same-endpoint compact edits only", () => {
    const agentDir = mkAgentDir();
    const file = path.join(agentDir, "models.json");
    const baseUrl = "https://example.invalid";
    const cost = { input: 0.5, output: 1, tiers: [{ inputTokensAbove: 10000, input: 2 }] };
    fs.writeFileSync(file, JSON.stringify({ providers: { demo: { baseUrl, models: [{ id: "a", cost }] } } }));
    const saved = () => JSON.parse(fs.readFileSync(file, "utf8")).providers.demo.models[0];
    upsertCustomProvider("demo", { baseUrl, models: [{ id: "a", name: "New name" }] }, agentDir);
    expect(saved().cost).toEqual(cost);
    upsertCustomProvider("demo", { baseUrl: baseUrl + "/other", models: [{ id: "a" }] }, agentDir);
    expect(saved().cost).toBeUndefined();
  });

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

  it("persists global default context window separately from settings.json and respects per-model override priority", () => {
    const agentDir = mkAgentDir();

    // Global default context window stored cleanly in pi-studio/context-window.json
    const updated = writePiModelSettings({ defaultContextWindow: 200_000 }, agentDir);
    expect(updated.defaultContextWindow).toBe(200_000);
    expect(readGlobalDefaultContextWindow(agentDir)).toBe(200_000);

    // Must not pollute settings.json with non-standard keys
    const rawSettings = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(rawSettings.defaultContextWindow).toBeUndefined();

    // Per-model override takes precedence over global default
    setModelContextWindowOverride("openai", "gpt-6.2-sol", 512_000, agentDir);
    expect(readModelContextWindowOverrides(agentDir)).toEqual({ "openai/gpt-6.2-sol": 512_000 });

    const effective = applyGlobalDefaultContextWindowToModels(
      [
        {
          provider: "openai",
          id: "gpt-6.2-sol",
          name: "GPT-6.2 Sol",
          reasoning: true,
          input: ["text"],
          contextWindow: 512_000,
          maxTokens: 16_000
        },
        {
          provider: "google",
          id: "gemini-4-carbon",
          name: "Gemini 4 Carbon",
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 1_000_000,
          maxTokens: 64_000
        }
      ],
      agentDir
    );

    expect(effective[0]?.contextWindow).toBe(512_000);
    expect(effective[1]?.contextWindow).toBe(200_000);

    // Custom provider (e.g. magpie) catalog models still follow global default unless individually overridden
    upsertCustomProvider(
      "magpie",
      {
        baseUrl: "http://127.0.0.1:4190/v1",
        api: "openai-completions",
        apiKey: "magpie-local",
        models: [{ id: "qoder/qmodel_latest", name: "Qwen4-Max", contextWindow: 128_000 }]
      },
      agentDir
    );
    expect(readModelContextWindowOverrides(agentDir)).toEqual({ "openai/gpt-6.2-sol": 512_000 });
    const magpieApplied = applyGlobalDefaultContextWindowToModels(
      [
        {
          provider: "magpie",
          id: "qoder/qmodel_latest",
          name: "Qwen4-Max",
          reasoning: true,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 16_000
        }
      ],
      agentDir
    );
    expect(magpieApplied[0]?.contextWindow).toBe(200_000);

    // Per-model override on a custom model writes to modelOverrides without mutating models[].contextWindow
    setModelContextWindowOverride("magpie", "qoder/qmodel_latest", 256_000, agentDir);
    expect(readModelContextWindowOverrides(agentDir)["magpie/qoder/qmodel_latest"]).toBe(256_000);
    setModelContextWindowOverride("magpie", "qoder/qmodel_latest", null, agentDir);
    const modelsJsonAfterReset = JSON.parse(fs.readFileSync(path.join(agentDir, "models.json"), "utf8")) as {
      providers: Record<string, { models?: Array<{ id: string; contextWindow?: number }> }>;
    };
    expect(modelsJsonAfterReset.providers.magpie?.models?.[0]?.contextWindow).toBe(128_000);

    // Clearing global default restores unset state
    expect(writeGlobalDefaultContextWindow(null, agentDir)).toBeUndefined();
    expect(readPiModelSettings(agentDir).defaultContextWindow).toBeUndefined();

    // Rejects out-of-range values
    expect(() => writeGlobalDefaultContextWindow(1024, agentDir)).toThrow(/4K ~ 10M/);
  });

  it("defaults missing or invalid Studio permissions to ask-risky without writing configuration", () => {
    const agentDir = mkAgentDir();
    const permissionsPath = getPiDefaultPermissionPath(agentDir);
    expect(readConfiguredDefaultPermissionMode(agentDir)).toBeUndefined();
    expect(readDefaultPermissionMode(agentDir)).toBe("ask-risky");
    expect(fs.existsSync(permissionsPath)).toBe(false);

    fs.mkdirSync(path.dirname(permissionsPath));
    for (const raw of ['{ broken json', '[]', '{}', '{"defaultMode":null}', '{"defaultMode":"unknown"}']) {
      fs.writeFileSync(permissionsPath, raw);
      expect(readConfiguredDefaultPermissionMode(agentDir)).toBeUndefined();
      expect(readDefaultPermissionMode(agentDir)).toBe("ask-risky");
      expect(fs.readFileSync(permissionsPath, "utf8")).toBe(raw);
    }
  });

  it("reads and writes explicit global permission modes without touching settings.json", () => {
    const agentDir = mkAgentDir();
    for (const mode of ["standard", "ask-risky", "read-only"] as const) {
      expect(writeDefaultPermissionMode(mode, agentDir)).toBe(mode);
      expect(readConfiguredDefaultPermissionMode(agentDir)).toBe(mode);
      expect(readDefaultPermissionMode(agentDir)).toBe(mode);
    }
    expect(fs.existsSync(getPiDefaultPermissionPath(agentDir))).toBe(true);
    expect(fs.existsSync(path.join(agentDir, "settings.json"))).toBe(false);
    expect(() => writeDefaultPermissionMode("invalid" as "standard", agentDir)).toThrow(/无效的默认权限模式/);
  });

  it("redacts and rehydrates Pi 1.11.0 imageModelOverrides, classifierModelOverrides, and same-ID typed models", () => {
    const disk = {
      providers: {
        home: {
          baseUrl: "http://127.0.0.1:4000/v1",
          apiKey: "sk-provider-literal",
          models: [
            { id: "shared", headers: { Authorization: "Bearer chat-secret" } },
            { type: "classifier", id: "shared", api: "typesafe-system-one", headers: { Authorization: "Bearer clf-secret" } },
            { type: "image", id: "shared", api: "openrouter-images", headers: { "X-Img-Key": "img-secret" } }
          ],
          modelOverrides: {
            m1: { headers: { Authorization: "Bearer mo-secret" } }
          },
          imageModelOverrides: {
            img1: { headers: { Authorization: "Bearer imo-secret", "X-Ref": "${IMG_TOKEN}" } }
          },
          classifierModelOverrides: {
            clf1: { headers: { Authorization: "Bearer cmo-secret" } }
          }
        }
      }
    };

    const redacted = redactConfigForBrowser("models", disk) as {
      providers: { home: Record<string, unknown> };
    };
    const serialized = JSON.stringify(redacted);
    for (const secret of ["sk-provider-literal", "chat-secret", "clf-secret", "img-secret", "mo-secret", "imo-secret", "cmo-secret"]) {
      expect(serialized).not.toContain(secret);
    }
    expect((redacted.providers.home.imageModelOverrides as Record<string, { headers: Record<string, string> }>).img1.headers).toEqual({
      Authorization: REDACTED_SENTINEL,
      "X-Ref": "${IMG_TOKEN}"
    });
    expect((redacted.providers.home.classifierModelOverrides as Record<string, { headers: Record<string, string> }>).clf1.headers).toEqual({
      Authorization: REDACTED_SENTINEL
    });

    const restored = rehydrateRedactedSecrets("models", redacted, disk) as typeof disk;
    expect(restored.providers.home.apiKey).toBe("sk-provider-literal");
    expect(restored.providers.home.models[0]?.headers?.Authorization).toBe("Bearer chat-secret");
    expect(restored.providers.home.models[1]?.headers?.Authorization).toBe("Bearer clf-secret");
    expect(restored.providers.home.models[2]?.headers?.["X-Img-Key"]).toBe("img-secret");
    expect(restored.providers.home.modelOverrides.m1.headers.Authorization).toBe("Bearer mo-secret");
    expect(restored.providers.home.imageModelOverrides.img1.headers.Authorization).toBe("Bearer imo-secret");
    expect(restored.providers.home.classifierModelOverrides.clf1.headers.Authorization).toBe("Bearer cmo-secret");
  });

  it("preserves Pi 1.11.0 classifier and image models when editing chat models in upsertCustomProvider", () => {
    const agentDir = mkAgentDir();
    const file = path.join(agentDir, "models.json");
    const baseUrl = "http://127.0.0.1:4000/v1";
    const classifierEntry = {
      type: "classifier",
      id: "gemma4",
      api: "typesafe-system-one",
      contextWindow: 32768
    };
    const imageEntry = {
      type: "image",
      id: "flux",
      api: "openrouter-images"
    };
    fs.writeFileSync(
      file,
      JSON.stringify({
        providers: {
          home: {
            baseUrl,
            api: "openai-completions",
            models: [{ id: "gemma4", name: "Gemma Chat" }, classifierEntry, imageEntry]
          },
          typesafe: {
            classifierModelOverrides: { "jev-latest": { name: "Jev" } }
          }
        }
      })
    );

    const customs = readCustomProvidersSafe(agentDir);
    expect(customs.map((c) => c.providerId)).toEqual(["home"]);
    expect(customs[0]?.models.map((m) => m.id)).toEqual(["gemma4"]);

    upsertCustomProvider(
      "home",
      { baseUrl, api: "openai-completions", models: [{ id: "gemma4", name: "Gemma Chat v2" }] },
      agentDir
    );
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as {
      providers: { home: { models: Array<Record<string, unknown>> } };
    };
    expect(saved.providers.home.models).toEqual([
      { id: "gemma4", name: "Gemma Chat v2" },
      classifierEntry,
      imageEntry
    ]);
  });
});
