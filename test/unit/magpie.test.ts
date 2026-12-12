import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMagpieProviderModels,
  DEFAULT_MAGPIE_GATEWAY_URL,
  disconnectMagpieFromPi,
  hasPiMagpieExtension,
  inspectMagpieStatus,
  MAGPIE_PI_API_KEY,
  normalizeMagpieGatewayUrl,
  normalizeMagpieQuotas,
  readMagpieQuotas,
  resolveMagpieReleaseAssetName,
  resolveMagpieSpawnEnv,
  sha256File,
  syncMagpieToPi
} from "../../src/pi/magpie.js";

describe("magpie integration", () => {
  const tempDirs: string[] = [];
  const servers: Server[] = [];

  function makeTempAgentDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "pi-web-magpie-test-"));
    tempDirs.push(dir);
    return dir;
  }

  async function startMockServer(
    handler: (url: string, authHeader: string | undefined) => { status: number; body: unknown }
  ): Promise<string> {
    const server = createServer((req, res) => {
      const result = handler(req.url || "/", req.headers.authorization);
      res.writeHead(result.status, { "content-type": "application/json" });
      res.end(JSON.stringify(result.body));
    });
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("failed to bind mock server");
    return `http://127.0.0.1:${addr.port}`;
  }

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop()!;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("normalizes loopback gateway URLs and blocks non-loopback SSRF targets", () => {
    expect(normalizeMagpieGatewayUrl()).toBe(DEFAULT_MAGPIE_GATEWAY_URL);
    expect(normalizeMagpieGatewayUrl("http://127.0.0.1:3425/v1/")).toBe("http://127.0.0.1:3425");
    expect(normalizeMagpieGatewayUrl("http://localhost:4100/v1")).toBe("http://localhost:4100");
    expect(normalizeMagpieGatewayUrl("http://[::1]:3425")).toBe("http://[::1]:3425");

    expect(() => normalizeMagpieGatewayUrl("https://127.0.0.1:3425")).toThrow(/http:\/\//);
    expect(() => normalizeMagpieGatewayUrl("http://example.com:3425")).toThrow(/127\.0\.0\.1/);
    expect(() => normalizeMagpieGatewayUrl("http://user:pass@127.0.0.1:3425")).toThrow(/凭据/);
    expect(() => normalizeMagpieGatewayUrl("http://127.0.0.1:3425/custom")).toThrow(/根地址/);
  });

  it("maps Magpie /v1/models native protocols, context windows, and Qoder counts accurately", () => {
    const gateway = "http://127.0.0.1:3425";
    const built = buildMagpieProviderModels(
      {
        data: [
          {
            id: "qoder/claude-sonnet-4-5",
            owned_by: "qoder",
            magpie_label: "Claude Sonnet 4.5 (Qoder)",
            reasoning: true,
            reasoning_levels: ["low", "medium", "high"],
            context_window: 200_000,
            max_output_tokens: 64_000,
            native_endpoints: ["/v1/messages", "/v1/chat/completions"],
            modalities: { input: ["text", "image"] }
          },
          {
            id: "codex/gpt-5.4",
            owned_by: "codex",
            display_name: "GPT-5.4",
            reasoning: true,
            context_window: 272_000,
            max_output_tokens: 32_000,
            native_endpoints: ["/v1/responses"]
          },
          {
            id: "qoder-cn/qwen3-coder",
            owned_by: "qoder-cn",
            display_name: "Qwen3 Coder",
            reasoning: false,
            context_length: 128_000,
            native_endpoints: ["/v1/chat/completions"]
          }
        ]
      },
      gateway
    );

    expect(built.qoderModelCount).toBe(2);
    expect(built.models).toHaveLength(3);

    expect(built.models[0]).toMatchObject({
      id: "qoder/claude-sonnet-4-5",
      name: "Claude Sonnet 4.5 (Qoder)",
      api: "anthropic-messages",
      baseUrl: gateway,
      reasoning: true,
      contextWindow: 200_000,
      maxTokens: 64_000,
      input: ["text", "image"]
    });
    expect(built.models[1]).toMatchObject({
      id: "codex/gpt-5.4",
      api: "openai-responses",
      compat: { supportsStrictMode: true },
      contextWindow: 272_000,
      maxTokens: 32_000
    });
    expect(built.models[2]).toMatchObject({
      id: "qoder-cn/qwen3-coder",
      reasoning: false,
      contextWindow: 128_000
    });
    expect(built.models[2]?.api).toBeUndefined();
  });

  it("inspects, syncs into models.json while preserving sibling providers, and disconnects cleanly", async () => {
    const agentDir = makeTempAgentDir();
    writeFileSync(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "other-local": {
            baseUrl: "http://127.0.0.1:11434/v1",
            api: "openai-completions",
            models: [{ id: "llama3" }]
          }
        }
      }),
      "utf8"
    );

    let receivedAuth: string | undefined;
    const gwUrl = await startMockServer((url, auth) => {
      if (url === "/") {
        return { status: 200, body: { name: "magpie", version: "0.1.5934", serves: "app" } };
      }
      if (url === "/v1/models") {
        receivedAuth = auth;
        return {
          status: 200,
          body: {
            data: [
              {
                id: "qoder/claude-sonnet-4-5",
                owned_by: "qoder",
                magpie_label: "Claude Sonnet 4.5 (Qoder)",
                reasoning: true,
                context_window: 200_000,
                max_output_tokens: 64_000,
                native_endpoints: ["/v1/messages"]
              }
            ]
          }
        };
      }
      return { status: 404, body: { error: "not found" } };
    });

    const before = await inspectMagpieStatus(agentDir, gwUrl);
    expect(before.running).toBe(true);
    expect(before.version).toBe("0.1.5934");
    expect(before.configured).toBe(false);
    expect(before.hasQoderModels).toBe(true);
    expect(before.modelCount).toBe(1);
    expect(receivedAuth).toBe(`Bearer ${MAGPIE_PI_API_KEY}`);

    const synced = await syncMagpieToPi(agentDir, gwUrl);
    expect(synced.skippedBecauseExtension).toBe(false);
    expect(synced.syncedModels).toBe(1);
    expect(synced.status.configured).toBe(true);
    expect(synced.status.configuredModelCount).toBe(1);
    expect(synced.status.configuredModelIds).toEqual(["qoder/claude-sonnet-4-5"]);

    const saved = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8"));
    expect(saved.providers["other-local"]).toBeDefined();
    expect(saved.providers.magpie).toMatchObject({
      name: "Magpie",
      baseUrl: `${gwUrl}/v1`,
      api: "openai-completions",
      apiKey: MAGPIE_PI_API_KEY,
      compat: { sendSessionAffinityHeaders: true }
    });
    expect(saved.providers.magpie.models[0]).toMatchObject({
      id: "qoder/claude-sonnet-4-5",
      api: "anthropic-messages",
      baseUrl: gwUrl
    });

    // Selective sync & stale settings.json pruning
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "magpie",
        defaultModel: "qoder/claude-sonnet-4-5",
        enabledModels: ["magpie/qoder/claude-sonnet-4-5:high", "openai-codex/gpt-5.4"]
      }),
      "utf8"
    );

    await expect(syncMagpieToPi(agentDir, gwUrl, ["nonexistent/model"])).rejects.toThrow(/至少选择一个/);

    disconnectMagpieFromPi(agentDir);
    const afterDisconnect = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf8"));
    expect(afterDisconnect.providers.magpie).toBeUndefined();
    expect(afterDisconnect.providers["other-local"]).toBeDefined();

    const afterSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    expect(afterSettings.enabledModels).toEqual(["openai-codex/gpt-5.4"]);
    expect(afterSettings.defaultProvider).toBeUndefined();
    expect(afterSettings.defaultModel).toBeUndefined();
  });

  it("syncs only user-selected Magpie models and prunes unselected ones from settings.json", async () => {
    const agentDir = makeTempAgentDir();
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "magpie",
        defaultModel: "codex/gpt-6.2-sol",
        enabledModels: ["magpie/qoder/claude-sonnet-4-5", "magpie/codex/gpt-6.2-sol:high", "google/gemini-2.5-pro"]
      }),
      "utf8"
    );
    const gwUrl = await startMockServer((url) => {
      if (url === "/") return { status: 200, body: { name: "magpie", version: "0.1.6012" } };
      return {
        status: 200,
        body: {
          data: [
            { id: "qoder/claude-sonnet-4-5", owned_by: "qoder", native_endpoints: ["/v1/messages"] },
            { id: "codex/gpt-6.2-sol", owned_by: "codex", native_endpoints: ["/v1/responses"] }
          ]
        }
      };
    });

    const synced = await syncMagpieToPi(agentDir, gwUrl, ["qoder/claude-sonnet-4-5"]);
    expect(synced.syncedModels).toBe(1);
    expect(synced.addedToEnabledModels).toBe(0);
    expect(synced.status.configuredModelIds).toEqual(["qoder/claude-sonnet-4-5"]);

    const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    expect(settings.enabledModels).toEqual(["magpie/qoder/claude-sonnet-4-5", "google/gemini-2.5-pro"]);
    expect(settings.defaultProvider).toBeUndefined();
    expect(settings.defaultModel).toBeUndefined();

    // Re-syncing with an additional model appends it automatically into active enabledModels allowlist
    const syncedBoth = await syncMagpieToPi(agentDir, gwUrl, ["qoder/claude-sonnet-4-5", "codex/gpt-6.2-sol"], true);
    expect(syncedBoth.addedToEnabledModels).toBe(1);
    const settingsBoth = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    expect(settingsBoth.enabledModels).toEqual([
      "magpie/qoder/claude-sonnet-4-5",
      "google/gemini-2.5-pro",
      "magpie/codex/gpt-6.2-sol"
    ]);
  });

  it("filters Magpie quotas to only upstream providers synced in models.json", () => {
    const payload = {
      object: "list",
      data: [
        {
          provider: "qoder",
          name: "Qoder",
          plan: "Free",
          windows: [{ name: "Add-on credits", used: 35, remaining: 65, display: "215 / 600 credits" }]
        },
        {
          provider: "codex",
          name: "Codex",
          plan: "Plus",
          windows: [{ name: "5h", used: 10, remaining: 90 }]
        }
      ]
    };

    const qoderOnly = normalizeMagpieQuotas(payload, new Set(["qoder"]));
    expect(qoderOnly?.windows).toHaveLength(1);
    expect(qoderOnly?.windows[0]?.label).toBe("Qoder · Add-on credits");
    expect(qoderOnly?.windows[0]?.remainingPercent).toBe(65);
  });

  it("detects pi-magpie extension and skips duplicate models.json writes", async () => {
    const agentDir = makeTempAgentDir();
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ packages: ["npm:pi-magpie@0.1.6"] }),
      "utf8"
    );
    expect(hasPiMagpieExtension(agentDir)).toBe(true);

    const gwUrl = await startMockServer((url) => {
      if (url === "/") return { status: 200, body: { name: "magpie", version: "0.1.5934" } };
      return { status: 200, body: { data: [{ id: "qoder/glm-5", owned_by: "qoder" }] } };
    });

    const synced = await syncMagpieToPi(agentDir, gwUrl);
    expect(synced.skippedBecauseExtension).toBe(true);
    expect(synced.status.viaPiMagpieExtension).toBe(true);
    expect(synced.status.configured).toBe(true);
  });

  it("refuses sync when target loopback service is not Magpie", async () => {
    const agentDir = makeTempAgentDir();
    const otherUrl = await startMockServer(() => ({ status: 200, body: { name: "other-server" } }));
    const status = await inspectMagpieStatus(agentDir, otherUrl);
    expect(status.running).toBe(false);
    expect(status.error).toContain("不是 Magpie");
    await expect(syncMagpieToPi(agentDir, otherUrl)).rejects.toThrow(/未检测到运行中/);
  });

  it("sanitizes Magpie /v1/magpie/quotas and strips user emails/aliases", async () => {
    const payload = {
      object: "list",
      data: [
        {
          provider: "qoder",
          name: "Qoder",
          plan: "Pro",
          user: "secret.person@example.com",
          alias: "my-personal-account",
          seat: "seat-999",
          balance: "1,250 Credits",
          windows: [
            {
              name: "Monthly",
              used: 25,
              remaining: 75,
              resetsAt: "2027-01-01T00:00:00Z",
              display: "750 / 1,000 Credits"
            }
          ]
        }
      ]
    };

    const normalized = normalizeMagpieQuotas(payload);
    expect(normalized).not.toBeNull();
    expect(normalized?.balanceText).toContain("1,250 Credits");
    expect(normalized?.windows).toHaveLength(1);
    expect(normalized?.windows[0]).toMatchObject({
      label: "Qoder · Monthly",
      remainingPercent: 75,
      usedPercent: 25,
      detail: "750 / 1,000 Credits"
    });
    const serialized = JSON.stringify(normalized);
    expect(serialized).not.toContain("secret.person@example.com");
    expect(serialized).not.toContain("my-personal-account");
    expect(serialized).not.toContain("seat-999");

    const agentDir = makeTempAgentDir();
    const gwUrl = await startMockServer((url) => {
      if (url === "/v1/magpie/quotas?kept=1") return { status: 200, body: payload };
      return { status: 404, body: {} };
    });
    const fetched = await readMagpieQuotas(agentDir, gwUrl);
    expect(fetched?.windows[0]?.remainingPercent).toBe(75);
  });

  it("resolves official Magpie release asset names per platform and computes SHA-256 digests", async () => {
    expect(resolveMagpieReleaseAssetName("darwin", "arm64")).toBe("magpie-darwin-arm64.zip");
    expect(resolveMagpieReleaseAssetName("darwin", "x64")).toBe("magpie-darwin-amd64.zip");
    expect(resolveMagpieReleaseAssetName("win32", "x64")).toBe("magpie-windows-amd64.exe");
    expect(resolveMagpieReleaseAssetName("win32", "arm64")).toBe("magpie-windows-arm64.exe");
    expect(resolveMagpieReleaseAssetName("linux", "x64")).toBe("magpie-cli-linux-amd64");
    expect(resolveMagpieReleaseAssetName("linux", "arm64")).toBe("magpie-cli-linux-arm64");
    expect(resolveMagpieReleaseAssetName("freebsd", "x64")).toBeNull();

    const dir = makeTempAgentDir();
    const sample = join(dir, "sample.bin");
    writeFileSync(sample, "magpie-sha-check", "utf8");
    const digest = await sha256File(sample);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(createHash("sha256").update("magpie-sha-check").digest("hex"));
  });

  it("ignores a relative cache override and keeps Windows fallback in the user profile", () => {
    const home = makeTempAgentDir();
    const env = {XDG_CACHE_HOME:"relative-cache", LOCALAPPDATA:join(home,"Local AppData")};
    expect(resolveMagpieSpawnEnv({env,home}).env.XDG_CACHE_HOME).toBeUndefined();
    expect(env.XDG_CACHE_HOME).toBe("relative-cache");
    mkdirSync(join(home,".cache","magpie"), {recursive:true});
    writeFileSync(join(home,".cache","magpie","bun"), "unrelated file");
    const result = resolveMagpieSpawnEnv({home,env,platform:"win32"});
    expect(result.usedFallback).toBe(true);
    expect(result.env.XDG_CACHE_HOME).toBe(join(env.LOCALAPPDATA,"Pi Studio","Cache"));
    expect(readFileSync(join(home,".cache","magpie","bun"),"utf8")).toBe("unrelated file");
  });

  it("redirects XDG_CACHE_HOME to a writable fallback when ~/.cache cannot be written", () => {
    const fakeHome = makeTempAgentDir();
    const normalCache = join(fakeHome, ".cache");
    mkdirSync(normalCache, { recursive: true });

    // Writable default ~/.cache should leave env untouched
    const normal = resolveMagpieSpawnEnv({ env: {}, home: fakeHome, platform: "darwin" });
    expect(normal.usedFallback).toBe(false);
    expect(normal.env.XDG_CACHE_HOME).toBeUndefined();

    // Non-directory ~/.cache (or read-only on POSIX) triggers fallback to writable cache root
    const blockedHome = makeTempAgentDir();
    writeFileSync(join(blockedHome, ".cache"), "not-a-dir", "utf8");
    const fallbackRoot = join(blockedHome, "Library", "Caches");
    const redirected = resolveMagpieSpawnEnv({
      env: {},
      home: blockedHome,
      platform: "darwin",
      fallbackCandidates: [fallbackRoot]
    });
    expect(redirected.usedFallback).toBe(true);
    expect(redirected.cacheHome).toBe(fallbackRoot);
    expect(redirected.env.XDG_CACHE_HOME).toBe(fallbackRoot);

    if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
      const roHome = makeTempAgentDir();
      const roCache = join(roHome, ".cache");
      mkdirSync(roCache, { recursive: true });
      chmodSync(roCache, 0o555);
      try {
        const roFallback = join(roHome, "Library", "Caches");
        const roRes = resolveMagpieSpawnEnv({
          env: {},
          home: roHome,
          platform: "darwin",
          fallbackCandidates: [roFallback]
        });
        expect(roRes.usedFallback).toBe(true);
        expect(roRes.env.XDG_CACHE_HOME).toBe(roFallback);
      } finally {
        chmodSync(roCache, 0o755);
      }
    }
  });
});
