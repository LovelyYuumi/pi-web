import { describe, expect, it } from "vitest";
import { resolvePiSchema, validatePiConfigDocument } from "../../src/pi/schema-validator.js";

describe("Pi 1.11.0 schema validator", () => {
  it("loads bundled 1.11.0 schemas for all 5 config file kinds", () => {
    for (const kind of ["settings", "mcp", "models", "keybindings", "theme"] as const) {
      const resolved = resolvePiSchema(kind);
      expect(resolved.schemaVersion).toBe("1.11.0");
      expect(typeof resolved.schema).toBe("object");
    }
  });

  it("accepts Pi 1.11.0 typed classifier/image models, overrides, and markdown.showLinkUrls", () => {
    const modelsRes = validatePiConfigDocument({
      file: "models",
      mode: "full",
      scope: "global",
      doc: {
        providers: {
          home: {
            baseUrl: "http://127.0.0.1:4000/v1",
            api: "openai-completions",
            apiKey: "home",
            models: [
              { id: "gemma4" },
              { type: "classifier", id: "gemma4", api: "typesafe-system-one", contextWindow: 32768 },
              { type: "image", id: "flux", api: "openrouter-images" }
            ],
            imageModelOverrides: { flux: { name: "Flux" } },
            classifierModelOverrides: { gemma4: { name: "Gemma Classifier" } }
          }
        }
      }
    });
    expect(modelsRes.valid).toBe(true);
    expect(modelsRes.errors).toHaveLength(0);

    const settingsRes = validatePiConfigDocument({
      file: "settings",
      mode: "patch",
      touchedTopKeys: ["markdown"],
      doc: { markdown: { showLinkUrls: true } }
    });
    expect(settingsRes.valid).toBe(true);
    expect(settingsRes.errors).toHaveLength(0);
  });

  it("rejects legacy SSE, embedded stdio command args, alias collisions, and project auth.provider in mcp.json", () => {
    const legacy = validatePiConfigDocument({
      file: "mcp",
      mode: "full",
      scope: "global",
      doc: {
        mcpServers: {
          old: { type: "sse", url: "https://example.com/sse" },
          cli: { type: "stdio", command: "npx -y @modelcontextprotocol/server-memory" },
          partialOnly: { enabled: false }
        }
      }
    });
    expect(legacy.valid).toBe(false);
    const codes = new Set(legacy.errors.map((e) => e.code));
    expect(codes.has("mcp_legacy_sse_unsupported")).toBe(true);
    expect(codes.has("mcp_command_embedded_args")).toBe(true);
    expect(codes.has("mcp_partial_override_project_only")).toBe(true);

    const projectAuth = validatePiConfigDocument({
      file: "mcp",
      mode: "full",
      scope: "project",
      doc: {
        mcpServers: {
          remote: { url: "https://mcp.example.com/mcp", auth: { type: "oauth", provider: "github" } }
        }
      }
    });
    expect(projectAuth.valid).toBe(false);
    expect(projectAuth.errors.some((e) => e.code === "mcp_auth_global_only")).toBe(true);

    const aliasCollision = validatePiConfigDocument({
      file: "mcp",
      mode: "full",
      scope: "global",
      doc: {
        mcpServers: {
          "my-mcp": { command: "npx" },
          my_mcp: { command: "npx" }
        }
      }
    });
    expect(aliasCollision.valid).toBe(false);
    expect(aliasCollision.errors.some((e) => e.code === "mcp_alias_collision")).toBe(true);
  });

  it("preserves untouched unknown keys in patch mode and downgrades unknown keys when piVersion > schemaVersion", () => {
    const patchRes = validatePiConfigDocument({
      file: "settings",
      mode: "patch",
      touchedTopKeys: ["transport"],
      doc: {
        transport: "websocket",
        futureFeatureFlag: { nested: true }
      }
    });
    expect(patchRes.valid).toBe(true);
    expect(patchRes.errors).toHaveLength(0);

    const newerPiRes = validatePiConfigDocument({
      file: "mcp",
      mode: "full",
      piVersion: "1.12.0",
      scope: "global",
      doc: {
        futureTopLevelField: true,
        mcpServers: {
          demo: { command: "npx", args: ["-y", "demo-mcp"] }
        }
      }
    });
    expect(newerPiRes.valid).toBe(true);
    expect(newerPiRes.warnings.some((w) => w.code === "unknown_property")).toBe(true);
  });

  it("rejects invalid stdio args array in patch mode via strict anyOf pass", () => {
    const res = validatePiConfigDocument({
      file: "mcp",
      mode: "patch",
      touchedTopKeys: ["mcpServers"],
      scope: "global",
      doc: {
        mcpServers: {
          bad: { command: "npx", args: [123] }
        }
      }
    });
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThan(0);
  });
});
