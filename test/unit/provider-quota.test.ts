import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalPiUsageScanner } from "../../src/pi/local-usage.js";
import { parseDarwinScutilProxy } from "../../src/pi/net-proxy.js";
import {
  isCodexCustomProvider,
  normalizeCodexQuota,
  normalizeCodexResetCards,
  normalizeDeepSeekQuota,
  normalizeKimiQuota,
  normalizeMinimaxQuota,
  normalizeOpenRouterQuota,
  normalizeZaiQuota,
  parseAntigravityQuotaText,
  ProviderQuotaManager,
  readLocalCodexAuthContext,
  readLocalCodexSessionRateLimits,
  selectPrimaryQuotaWindow
} from "../../src/pi/provider-quota.js";
import type { ProviderAuthManager } from "../../src/pi/provider-auth.js";
import { parseQoderCmdShim } from "../../extensions/qoder/cli.mjs";
import { normalizeQoderQuota, readQoderQuota } from "../../src/pi/qoder-quota.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.promises.rm(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

describe("Provider quota parsers, proxy parser, local Pi usage scanner & caching", () => {
  it("extracts JS entrypoints from Windows npm Qoder .cmd shims and ignores non-JS batch scripts", () => {
    expect(
      parseQoderCmdShim(
        "C:\\Users\\runner\\AppData\\Roaming\\npm\\qoder.cmd",
        `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\@qoder-ai\\qodercli\\bundle\\qodercli.js" %*\r\n`
      )
    ).toBe("C:\\Users\\runner\\AppData\\Roaming\\npm\\node_modules\\@qoder-ai\\qodercli\\bundle\\qodercli.js");
    expect(
      parseQoderCmdShim(
        "C:\\Temp\\qoder.cmd",
        `@node "%~dp0\\fake-qoder.mjs" %*\r\n`
      )
    ).toBe("C:\\Temp\\fake-qoder.mjs");
    expect(
      parseQoderCmdShim(
        "C:\\Temp\\qoder.cmd",
        `@ECHO off\r\n"%~dp0\\qoder.exe" %*\r\n`
      )
    ).toBeNull();
  });

  it("reads Qoder account Credits without a model prompt and drops account identifiers", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-qoder-quota-"));
    tempDirs.push(tmp);
    const marker = path.join(tmp, "account-marker");
    fs.writeFileSync(marker, "connected");
    const fixtureSrc = fs.readFileSync(new URL("../fixtures/fake-qoder.mjs", import.meta.url), "utf8");
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(tmp, "fake-qoder.mjs"), fixtureSrc, "utf8");
      fs.writeFileSync(path.join(tmp, "qoder.cmd"), `@node "%~dp0\\fake-qoder.mjs" %*\r\n`, "utf8");
    } else {
      fs.writeFileSync(path.join(tmp, "qoder"), "#!/usr/bin/env node\n" + fixtureSrc, { mode: 0o700 });
    }
    vi.stubEnv("PATH", `${tmp}${path.delimiter}${process.env.PATH}`);
    vi.stubEnv("PI_WEB_FAKE_QODER_ACCOUNT", marker);
    try {
      expect(await readQoderQuota(tmp)).toEqual({
        balanceText: "剩余 699.78 Credits",
        windows: [{ id: "qoder-addOnQuota", label: "个人资源包", detail: "已用 0.22 / 700 Credits" }]
      });
      await vi.waitFor(() => {
        expect(fs.readFileSync(`${marker}.quota-requests`, "utf8")).toEqual(
          "daemon.initialize\ndaemon.get_usage_info\ndaemon.shutdown\n"
        );
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps plan, add-on, and organization Credits independent", () => {
    expect(normalizeQoderQuota({
      userQuota: { total: 100, used: 100, unit: "credits" },
      addOnQuota: { total: 25, remaining: 15 },
      orgResourcePackage: { cap: 50, remaining: 3.5 },
    })).toEqual({
      balanceText: undefined,
      windows: [
        { id: "qoder-userQuota", label: "订阅额度", detail: "剩余 0 / 100 Credits" },
        { id: "qoder-addOnQuota", label: "个人资源包", detail: "剩余 15 / 25 Credits" },
        { id: "qoder-orgResourcePackage", label: "组织资源包", detail: "剩余 3.5 / 50 Credits" }
      ]
    });
    expect(normalizeQoderQuota({ session: { total_credits: 0.22 } })).toBeNull();
    expect(normalizeQoderQuota({ userQuota: { total: 1000, unit: "tokens" } })).toBeNull();
  });

  it("parses Antigravity ACP quota text into grouped percentage windows", () => {
    const raw = [
      "Antigravity quota:",
      "  Gemini Models: weekly 72% (resets 2026-12-08T09:08:00.000Z), 5h 49% (resets 2026-12-02T11:37:00.000Z)",
      "  Claude and GPT models: weekly 50% (resets 2026-12-05T10:46:00.000Z), 5h 100%"
    ].join("\n");

    const windows = parseAntigravityQuotaText(raw);
    expect(windows).toHaveLength(4);
    expect(windows[0]).toMatchObject({
      label: "Gemini · 周额度",
      remainingPercent: 72,
      usedPercent: 28,
      resetAt: "2026-12-08T09:08:00.000Z",
      windowMinutes: 10080
    });
    expect(windows[1]).toMatchObject({
      label: "Gemini · 5小时",
      remainingPercent: 49,
      usedPercent: 51,
      windowMinutes: 300
    });
    expect(windows[2]!.label).toBe("Claude & GPT · 周额度");
    expect(windows[2]!.remainingPercent).toBe(50);
    expect(windows[3]!.remainingPercent).toBe(100);
  });

  it("normalizes Codex, Kimi, MiniMax, z.ai, OpenRouter, and DeepSeek responses accurately", () => {
    const codex = normalizeCodexQuota({
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: 1800000000 },
        secondary_window: { used_percent: 60, limit_window_seconds: 604800, reset_at: 1800500000 }
      }
    });
    expect(codex?.plan).toBe("plus");
    expect(codex?.windows[0]).toMatchObject({ label: "5小时额度", remainingPercent: 75, usedPercent: 25 });
    expect(codex?.windows[1]).toMatchObject({ label: "周额度", remainingPercent: 40, usedPercent: 60 });

    const kimi = normalizeKimiQuota({
      user: { membership: { level: "pro" } },
      usages: {
        limit_5h: { usedRatio: 0.2, resetTime: 1800000000 },
        limit_7d: { limit: 1000, remaining: 650, resetTime: 1800400000 }
      }
    });
    expect(kimi?.plan).toBe("pro");
    expect(kimi?.windows[0]!.remainingPercent).toBe(80);
    expect(kimi?.windows[1]!.remainingPercent).toBe(65);

    const minimax = normalizeMinimaxQuota({
      model_remains: [
        {
          model_name: "general",
          current_interval_remaining_percent: 82,
          current_interval_status: 1,
          end_time: 1800000000000,
          current_weekly_status: 3
        }
      ]
    });
    expect(minimax?.windows[0]!.remainingPercent).toBe(82);
    expect(minimax?.windows[1]).toMatchObject({ remainingPercent: 100, detail: "不限量" });

    const zai = normalizeZaiQuota({
      success: true,
      code: 200,
      data: {
        level: "max",
        limits: [
          { type: "TOKENS_LIMIT", unit: 3, number: 5, usage: 100, remaining: 30, nextResetTime: 1800000000000 },
          { type: "TIME_LIMIT", unit: 5, number: 1, percentage: 12, nextResetTime: 1801000000000 }
        ]
      }
    });
    expect(zai?.plan).toBe("max");
    expect(zai?.windows[0]).toMatchObject({ label: "5小时额度", remainingPercent: 30 });
    expect(zai?.windows[1]).toMatchObject({ label: "MCP / 月额度", remainingPercent: 88 });

    const or = normalizeOpenRouterQuota({ data: { limit: 50, limit_remaining: 37.5 } });
    expect(or?.balanceText).toBe("剩余 $37.50");
    expect(or?.windows[0]!.remainingPercent).toBe(75);

    const ds = normalizeDeepSeekQuota({
      balance_infos: [{ currency: "CNY", total_balance: "18.45" }]
    });
    expect(ds?.balanceText).toBe("余额 ¥18.45");
  });

  it("parses macOS scutil --proxy output safely", () => {
    const parsed = parseDarwinScutilProxy(`
<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : localhost
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
}
`);
    expect(parsed.httpProxyUrl).toBe("http://127.0.0.1:7897");
    expect(parsed.httpsProxyUrl).toBe("http://127.0.0.1:7897");
    expect(parsed.exceptions).toEqual(["127.0.0.1", "localhost"]);
  });

  it("scans local Pi sessions by provider for today & 7d and incrementally updates on file changes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-usage-"));
    tempDirs.push(dir);
    const sessDir = path.join(dir, "sessions", "proj-a");
    fs.mkdirSync(sessDir, { recursive: true });

    const now = new Date("2026-12-02T15:00:00.000Z");
    const todayTs = new Date("2026-12-02T10:00:00.000Z").toISOString();
    const threeDaysAgoTs = new Date("2026-11-29T10:00:00.000Z").toISOString();
    const tenDaysAgoTs = new Date("2026-11-20T10:00:00.000Z").toISOString();

    const file = path.join(sessDir, "s1.jsonl");
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: "session", id: "s1", timestamp: todayTs }),
        JSON.stringify({ type: "message", timestamp: todayTs, message: { role: "assistant", provider: "qwen-token-plan-individual-cn", usage: { totalTokens: 1200 } } }),
        JSON.stringify({ type: "message", timestamp: threeDaysAgoTs, message: { role: "assistant", provider: "qwen-token-plan-individual-cn", usage: { totalTokens: 800 } } }),
        JSON.stringify({ type: "message", timestamp: tenDaysAgoTs, message: { role: "assistant", provider: "qwen-token-plan-individual-cn", usage: { totalTokens: 9999 } } })
      ].join("\n") + "\n"
    );

    const scanner = new LocalPiUsageScanner(dir);
    const first = scanner.scan(now).get("qwen-token-plan-individual-cn")!;
    expect(first.todayTokens).toBe(1200);
    expect(first.todayTurns).toBe(1);
    expect(first.weekTokens).toBe(2000);
    expect(first.weekTurns).toBe(2);

    fs.appendFileSync(
      file,
      JSON.stringify({ type: "message", timestamp: todayTs, message: { role: "assistant", provider: "qwen-token-plan-individual-cn", usage: { input: 300, output: 200 } } }) + "\n"
    );
    const second = scanner.scan(now).get("qwen-token-plan-individual-cn")!;
    expect(second.todayTokens).toBe(1700);
    expect(second.weekTokens).toBe(2500);
    expect(second.todayTurns).toBe(2);
  });

  it("caches live quotas for 2 minutes, applies 5-min error backoff with stale fallback, and respects offline", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-qcache-"));
    tempDirs.push(dir);

    let agyCalls = 0;
    let shouldFail = false;

    const fakeAuth = {
      listProviders: async () => [
        {
          id: "antigravity-acp",
          label: "Google Antigravity (ACP)",
          source: "builtin",
          status: "ready",
          authType: "extension",
          modelCount: 3,
          supportsOAuth: false
        },
        {
          id: "qwen-token-plan-individual-cn",
          label: "Qwen Token Plan Individual (CN)",
          source: "builtin",
          status: "ready",
          authType: "api_key",
          modelCount: 5,
          supportsOAuth: false
        }
      ]
    } as unknown as ProviderAuthManager;

    const mgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: dir,
      codexHomeOverride: path.join(dir, "empty-codex"),
      providerAuth: fakeAuth,
      runAntigravityQuota: async () => {
        agyCalls++;
        if (shouldFail) throw new Error("network down");
        return "Antigravity quota:\n  Gemini Models: weekly 72%, 5h 49%";
      }
    });

    const p1 = await mgr.getQuotas([]);
    expect(agyCalls).toBe(1);
    expect(p1.live).toHaveLength(1);
    expect(p1.live[0]!.minRemainingPercent).toBe(49);
    expect(p1.localOnly).toHaveLength(1);

    // Within 2-min TTL -> cached
    const p2 = await mgr.getQuotas([]);
    expect(agyCalls).toBe(1);
    expect(p2.live[0]!.stale).toBe(false);

    // Forced refresh failure -> returns stale cached data and enters backoff
    shouldFail = true;
    const p3 = await mgr.getQuotas([], true);
    expect(agyCalls).toBe(2);
    expect(p3.live[0]!.stale).toBe(true);
    expect(p3.live[0]!.minRemainingPercent).toBe(49);

    // Offline mode skips live runner
    const offlineMgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: dir,
      codexHomeOverride: path.join(dir, "empty-codex"),
      offline: true,
      providerAuth: fakeAuth,
      runAntigravityQuota: async () => {
        throw new Error("must not call in offline mode");
      }
    });
    const pOff = await offlineMgr.getQuotas([]);
    expect(pOff.offline).toBe(true);
    expect(pOff.live).toHaveLength(0);
    expect(pOff.localOnly).toHaveLength(2);
  });

  it("synthesizes Codex CLI quota from ~/.codex/auth.json & sessions/*.jsonl, honors config.toml, and parses credits", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-codex-unit-"));
    tempDirs.push(dir);
    const agentDir = path.join(dir, "agent");
    const codexHome = path.join(dir, "codex");
    const sessDir = path.join(codexHome, "sessions", "2026", "12", "02");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessDir, { recursive: true });

    const jwtPayload = Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-jwt-777" } })
    ).toString("base64url");
    fs.writeFileSync(
      path.join(codexHome, "auth.json"),
      JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: `h.${jwtPayload}.s` } })
    );
    expect(readLocalCodexAuthContext(codexHome)).toEqual({
      accessToken: `h.${jwtPayload}.s`,
      accountId: "acct-jwt-777"
    });

    // Reserve limits are ignored in favor of main codex limit when both exist
    fs.writeFileSync(
      path.join(sessDir, "rollout-1.jsonl"),
      [
        JSON.stringify({
          payload: {
            rate_limits: {
              limit_id: "codex",
              limit_name: null,
              primary: { used_percent: 9, window_minutes: 10080, resets_at: 1800500000 },
              credits: { has_credits: true, balance: "12.34" },
              plan_type: "prolite"
            }
          }
        }),
        JSON.stringify({
          payload: {
            rate_limits: {
              limit_id: "codex",
              limit_name: "gpt-reserve",
              primary: { used_percent: 50, window_minutes: 300, resets_at: 1800000000 }
            }
          }
        })
      ].join("\n") + "\n"
    );

    const parsedLocal = readLocalCodexSessionRateLimits(codexHome);
    expect(parsedLocal?.plan).toBe("prolite");
    expect(parsedLocal?.balanceText).toBe("Credits $12.34");
    expect(parsedLocal?.windows[0]).toMatchObject({ remainingPercent: 91, label: "周额度" });

    // Custom model_provider disables official OpenAI quota query
    fs.writeFileSync(path.join(codexHome, "config.toml"), 'model_provider = "custom-proxy"\n');
    expect(isCodexCustomProvider(codexHome)).toBe(true);
    fs.writeFileSync(path.join(codexHome, "config.toml"), 'model_provider = "openai"\n');
    expect(isCodexCustomProvider(codexHome)).toBe(false);

    // If live endpoint returns 503, falls back to local session rate_limits seamlessly
    const fakeAuth = { listProviders: async () => [] } as unknown as ProviderAuthManager;
    const mgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: agentDir,
      codexHomeOverride: codexHome,
      providerAuth: fakeAuth,
      httpRequest: async () => ({ status: 503, rawText: "unavailable", data: null })
    });
    const out = await mgr.getQuotas([]);
    expect(out.live).toHaveLength(1);
    expect(out.live[0]).toMatchObject({
      providerId: "openai-codex",
      authType: "codex_cli",
      status: "ok",
      stale: true,
      plan: "prolite",
      balanceText: "Credits $12.34",
      minRemainingPercent: 91
    });
  });

  it("normalizes Codex reset cards, prioritizes Gemini weekly for Antigravity, and unifies Pi openai OAuth with Codex CLI", async () => {
    const now = Date.parse("2026-12-02T12:00:00.000Z");
    const cards = normalizeCodexResetCards(
      {
        credits: [
          { status: "available", is_supported_by_plan: true, expires_at: "2026-12-20T00:00:00.000Z" },
          { status: "redeemed", is_supported_by_plan: true, expires_at: "2026-12-10T00:00:00.000Z" },
          { status: "available", is_supported_by_plan: false, expires_at: "2026-12-11T00:00:00.000Z" },
          { status: "available", is_supported_by_plan: true, expires_at: "2026-12-01T00:00:00.000Z" },
          { status: "available", is_supported_by_plan: true, expires_at: "2026-12-12T06:00:00.000Z" }
        ]
      },
      now
    );
    expect(cards).toEqual({
      count: 2,
      expiresAt: ["2026-12-12T06:00:00.000Z", "2026-12-20T00:00:00.000Z"]
    });

    const agWindows = parseAntigravityQuotaText(
      [
        "Antigravity quota:",
        "  Gemini Models: weekly 70% (resets 2026-12-08T09:08:00.000Z), 5h 92%",
        "  Claude and GPT models: weekly 50% (resets 2026-12-05T10:46:00.000Z), 5h 100%"
      ].join("\n")
    );
    const agPrimary = selectPrimaryQuotaWindow("antigravity-acp", agWindows);
    expect(agPrimary?.label).toBe("Gemini · 周额度");
    expect(agPrimary?.remainingPercent).toBe(70);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-openai-unify-"));
    tempDirs.push(dir);
    const agentDir = path.join(dir, "agent");
    const codexHome = path.join(dir, "codex");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(codexHome, { recursive: true });

    fs.writeFileSync(
      path.join(codexHome, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: "codex-cli-tok", account_id: "acct-codex-cli" }
      })
    );

    const fakeAuth = {
      listProviders: async () => [
        {
          id: "antigravity-acp",
          label: "Google Antigravity (ACP)",
          source: "builtin",
          status: "ready",
          authType: "extension",
          modelCount: 3,
          supportsOAuth: false
        },
        {
          id: "openai",
          label: "OpenAI",
          source: "builtin",
          status: "ready",
          authType: "oauth",
          modelCount: 5,
          supportsOAuth: true
        }
      ],
      resolveProviderBearerToken: async (id: string) => (id === "openai" ? "pi-openai-tok" : null)
    } as unknown as ProviderAuthManager;

    const mgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: agentDir,
      codexHomeOverride: codexHome,
      providerAuth: fakeAuth,
      runAntigravityQuota: async () =>
        [
          "Antigravity quota:",
          "  Gemini Models: weekly 70%, 5h 92%",
          "  Claude and GPT models: weekly 50%, 5h 100%"
        ].join("\n"),
      httpRequest: async (url, opts) => {
        if (url.includes("wham/usage")) {
          if (opts?.headers?.Authorization === "Bearer pi-openai-tok") {
            return { status: 401, rawText: "{}", data: { status: 401 } };
          }
          if (opts?.headers?.Authorization === "Bearer codex-cli-tok") {
            return {
              status: 200,
              rawText: "{}",
              data: {
                plan_type: "prolite",
                rate_limit: {
                  primary_window: { used_percent: 10, limit_window_seconds: 604800, reset_after_seconds: 3600 }
                }
              }
            };
          }
        }
        if (url.includes("wham/rate-limit-reset-credits") && opts?.headers?.Authorization === "Bearer codex-cli-tok") {
          return {
            status: 200,
            rawText: "{}",
            data: {
              credits: [
                { status: "available", is_supported_by_plan: true, expires_at: "2026-12-25T00:00:00.000Z" }
              ]
            }
          };
        }
        return { status: 404, rawText: "{}", data: null };
      }
    });

    const payload = await mgr.getQuotas([]);
    expect(payload.localOnly).toHaveLength(0);
    expect(payload.live).toHaveLength(2);
    expect(payload.lowestRemainingPercent).toBe(70);
    expect(payload.lowestProviderLabel).toBe("Google Antigravity (ACP)");
    expect(payload.headerBadges).toEqual([
      {
        providerId: "antigravity-acp",
        label: "Antigravity",
        windowLabel: "Gemini · 周额度",
        remainingPercent: 70
      },
      {
        providerId: "openai",
        label: "Codex",
        windowLabel: "周额度",
        remainingPercent: 90
      }
    ]);
    const unified = payload.live.find((e) => e.providerId === "openai")!;
    expect(unified.label).toBe("OpenAI (Codex)");
    expect(unified.plan).toBe("prolite");
    expect(unified.primaryRemainingPercent).toBe(90);
    expect(unified.resetCards?.count).toBe(1);
  });
});
