import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import type { Duplex } from "node:stream";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalPiUsageScanner, parseGoogleAiUltraExhaustion } from "../../src/pi/local-usage.js";
import { httpsJsonRequest, parseDarwinScutilProxy } from "../../src/pi/net-proxy.js";
import {
  isCodexCustomProvider,
  normalizeCodexQuota,
  normalizeCodexResetCards,
  normalizeDeepSeekQuota,
  normalizeKimiQuota,
  normalizeMinimaxQuota,
  normalizeOpenRouterQuota,
  normalizeZaiQuota,
  ProviderQuotaManager,
  readLocalCodexAuthContext,
  readLocalCodexSessionRateLimits,
  selectPrimaryQuotaWindow
} from "../../src/pi/provider-quota.js";
import type { ProviderAuthManager } from "../../src/pi/provider-auth.js";
import { normalizeMagpieQuotas } from "../../src/pi/magpie.js";
import { parseQoderCmdShim } from "../../extensions/qoder/cli.mjs";
import { normalizeQoderQuota, readQoderQuota } from "../../src/pi/qoder-quota.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.promises.rm(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

describe("Magpie Qoder organization quota fallback", () => {
  const missing = { provider: "qoder", plan: "Enterprise", user: "private@example.test" };
  const personal = { name: "Add-on credits", remaining: 99 };
  const org = { cap: 2000, used: 500 };
  const other = { provider: "codex", windows: [{ name: "Week", remaining: 85 }] };

  function setup(rows: unknown[], direct = false, offline = false) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-org-"));
    tempDirs.push(dir);
    const runMagpieQuota = vi.fn(async () => normalizeMagpieQuotas({ data: rows }));
    const runQoderQuota = vi.fn(async () => normalizeQoderQuota({
      userId: "another-id", orgId: "another-org", orgResourcePackage: org,
      addOnQuota: { total: 100, remaining: 95 }
    }));
    const ids = direct ? ["magpie", "qoder-acp"] : ["magpie"];
    const manager = new ProviderQuotaManager({
      piBin: "pi", stateDir: dir, agentDirOverride: dir, codexHomeOverride: dir, offline,
      providerAuth: { listProviders: async () => ids.map(id => ({ id, label: id, status: "ready" })) } as unknown as ProviderAuthManager,
      scanLocalUsage: async () => new Map(), runMagpieQuota, runQoderQuota
    });
    return { manager, runMagpieQuota, runQoderQuota };
  }

  it("keeps CLI organization credits independent from gateway percentages, history and account data", async () => {
    const { manager, runQoderQuota } = setup([missing, other]);
    const [result] = await Promise.all([manager.getQuotas([]), manager.getQuotas([], true)]);
    await manager.getQuotas([]);
    expect(runQoderQuota).toHaveBeenCalledTimes(1);
    expect(result.live).toHaveLength(1);
    expect(result.live[0]).toMatchObject({
      providerId: "magpie", primaryRemainingPercent: 85, minRemainingPercent: 85,
      qoderCliReference: { stale: false, window: { id: "qoder-orgResourcePackage", remainingPercent: 75 } }
    });
    expect(result.headerBadges?.map(b => b.label)).toEqual(["Qoder CLI", "magpie"]);
    expect(result.live[0].windows).toHaveLength(1);
    expect(JSON.stringify(manager.getQuotaHistory())).not.toContain("orgResourcePackage");
    expect(JSON.stringify(result)).not.toMatch(/private@example|another-id|another-org|addOnQuota/);
  });

  it("reuses the direct CLI reading, then stops supplementing when gateway shared credits return", async () => {
    const rows = [{ ...missing, windows: [personal] }];
    const { manager, runQoderQuota } = setup(rows, true);
    const first = await manager.getQuotas([], true);
    expect(first.headerBadges?.map(b => b.remainingPercent)).toEqual([75, 99]);
    expect(runQoderQuota).toHaveBeenCalledTimes(1);
    rows[0].windows.push({ name: "Shared credits", remaining: 0 });
    const second = await manager.getQuotas([], true);
    expect(second.live.find(e => e.providerId === "magpie")?.qoderCliReference).toBeUndefined();
    expect(second.lowestRemainingPercent).toBe(0);
    expect(runQoderQuota).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ ...missing, plan: "Free", windows: [personal] }],
    [{ ...missing, plan: "Teams", windows: [personal] }],
    [{ ...missing, windows: [{ name: "Shared credits", used: 100 }] }],
    [{ ...missing, provider: "qoder-cn" }],
    [other]
  ])("does not launch a CLI for healthy or unrelated cards %#", async row => {
    const { manager, runQoderQuota } = setup([row]);
    await manager.getQuotas([]);
    expect(runQoderQuota).not.toHaveBeenCalled();
  });

  it("never queries either channel offline", async () => {
    const { manager, runQoderQuota, runMagpieQuota } = setup([missing], false, true);
    await manager.getQuotas([], true);
    expect(runQoderQuota).not.toHaveBeenCalled();
    expect(runMagpieQuota).not.toHaveBeenCalled();
  });

  it("ignores personal CLI balances and suppresses raw provider errors", async () => {
    const { manager, runQoderQuota } = setup([{ ...missing, error: "private-error" }]);
    runQoderQuota.mockResolvedValueOnce(normalizeQoderQuota({ userQuota: { total: 100, remaining: 95 } }))
      .mockRejectedValueOnce(new Error("private-cli-error"));
    for (let i = 0; i < 2; i++) {
      const result = await manager.getQuotas([], true);
      expect(result.live[0]).toMatchObject({ qoderQuotaMissing: true, windows: [] });
      expect(result.headerBadges).toEqual([]);
      expect(JSON.stringify(result)).not.toMatch(/private|userQuota|qoderCliReference/);
    }
    expect(runQoderQuota).toHaveBeenCalledTimes(2);
  });

  it("handles an absent or unreachable gateway only for configured international Qoder models", async () => {
    const { manager, runMagpieQuota } = setup([]);
    const models = [{ provider: "magpie", id: "qoder/example", name: "Example", reasoning: false,
      input: [], contextWindow: 1000, maxTokens: 100 }];
    expect((await manager.getQuotas(models)).live[0].qoderCliReference?.window.remainingPercent).toBe(75);
    runMagpieQuota.mockRejectedValueOnce(new Error("gateway unavailable"));
    expect((await manager.getQuotas(models, true)).live[0].qoderCliReference?.window.remainingPercent).toBe(75);
  });

  it("shows uncapped usage as text, and marks a failed refresh as stale without a live badge", async () => {
    const { manager, runQoderQuota } = setup([missing]);
    runQoderQuota.mockResolvedValueOnce(normalizeQoderQuota({ orgResourcePackage: { used: 120 } }));
    const first = await manager.getQuotas([]);
    expect(first.live[0].qoderCliReference?.window.detail).toBe("已用 120 Credits");
    expect(first.headerBadges).toEqual([]);
    await manager.getQuotas([], true);
    runQoderQuota.mockRejectedValueOnce(new Error("timeout"));
    const last = await manager.getQuotas([], true);
    expect(last.live[0].qoderCliReference).toMatchObject({ stale: true, window: { remainingPercent: 75 } });
    expect(last.headerBadges).toEqual([]);
  });
});

describe("Provider quota parsers, proxy parser, local Pi usage scanner & caching", () => {
  it("cancels a pending proxy CONNECT when the quota request expires", async () => {
    const proxy = http.createServer();
    let tunnel: Duplex | undefined;
    const disconnected = new Promise<void>(resolve => {
      proxy.once("connect", (_req, socket) => {
        tunnel = socket;
        socket.once("end", () => resolve());
        socket.resume();
      });
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    try {
      const addr = proxy.address();
      if (!addr || typeof addr === "string") throw new Error("Missing proxy port");
      vi.stubEnv("HTTPS_PROXY", `http://127.0.0.1:${addr.port}`);
      vi.stubEnv("NO_PROXY", "");
      vi.stubEnv("no_proxy", "");
      await expect(httpsJsonRequest("https://quota.invalid/", { timeoutMs: 300 }))
        .rejects.toThrow("Request timed out");
      expect(tunnel).toBeDefined();
      await disconnected;
    } finally {
      vi.unstubAllEnvs();
      tunnel?.destroy();
      proxy.close();
    }
  }, 4000);

  it("releases shared quota lookups on timeout or a truncated body and lets a forced retry succeed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piw-quota-timeout-"));
    tempDirs.push(dir);
    let attempts = 0;
    const server = http.createServer((_req, res) => {
      attempts++;
      if (attempts === 1) return;
      if (attempts === 2) {
        res.writeHead(200, { "Content-Length": 100, Connection: "close" });
        res.end("{");
        return;
      }
      res.end(JSON.stringify({ usages: { limit_5h: { usedRatio: 0.51 } } }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("Missing port");
      const mgr = new ProviderQuotaManager({
        piBin: "pi",
        stateDir: dir,
        agentDirOverride: dir,
        codexHomeOverride: path.join(dir, "empty-codex"),
        providerAuth: {
          listProviders: async () => ["kimi-coding", "magpie"].map(id => ({
            id, label: id, status: "ready", authType: "api_key"
          })),
          resolveProviderApiKey: async () => "fixture"
        } as unknown as ProviderAuthManager,
        runMagpieQuota: async () => ({ windows: [{ label: "Week", remainingPercent: 75 }] }),
        httpRequest: () => httpsJsonRequest(`http://127.0.0.1:${addr.port}/`, {
          allowInsecureLocalhost: true, timeoutMs: 250
        })
      });
      const results = await Promise.all([mgr.getQuotas([]), mgr.getQuotas([]), mgr.getQuotas([], true)]);
      expect(attempts).toBe(1);
      for (const result of results) {
        expect(result.headerBadges?.map(b => b.remainingPercent)).toEqual([75]);
        expect(result.live.find(e => e.providerId === "kimi-coding")?.status).toBe("unavailable");
      }
      const broken = await mgr.getQuotas([], true);
      expect(broken.live.find(e => e.providerId === "kimi-coding")?.status).toBe("unavailable");
      const recovered = await mgr.getQuotas([], true);
      expect(recovered.headerBadges?.map(b => b.remainingPercent)).toEqual([49, 75]);
      expect(attempts).toBe(3);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }, 4000);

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
        windows: [
          {
            id: "qoder-addOnQuota",
            label: "个人资源包",
            remainingPercent: 100,
            usedPercent: 0,
            detail: "已用 0.22 / 700 Credits"
          }
        ]
      });
      await vi.waitFor(() => {
        expect(fs.readFileSync(`${marker}.quota-requests`, "utf8")).toEqual(
          "daemon.initialize\ndaemon.get_usage_info\ndaemon.shutdown\n"
        );
      });
      fs.writeFileSync(`${marker}.enterprise`, "");
      const manager = new ProviderQuotaManager({
        piBin: "pi", agentDirOverride: tmp, stateDir: tmp, codexHomeOverride: tmp,
        providerAuth: {
          listProviders: async () => [{ id: "magpie", label: "Magpie", status: "ready" }]
        } as unknown as ProviderAuthManager,
        runMagpieQuota: async () => normalizeMagpieQuotas({ data: [{ provider: "qoder", plan: "Enterprise" }] })
      });
      const payload = await manager.getQuotas([]);
      expect(payload.headerBadges).toMatchObject([{ label: "Qoder CLI", remainingPercent: 76 }]);
      expect(JSON.stringify(payload)).not.toMatch(/test-account-id|test-private-org|699\.78|detailUrl/);
      await vi.waitFor(() => {
        expect(fs.readFileSync(`${marker}.quota-requests`, "utf8")).toEqual(
          "daemon.initialize\ndaemon.get_usage_info\ndaemon.shutdown\n".repeat(2)
        );
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps plan, add-on, and organization Credits independent and computes quota ratios", () => {
    expect(normalizeQoderQuota({
      orgResourcePackage: { cap: 0, used: 0 }, addOnQuota: { total: 100, used: 5 }
    })?.windows[1]).toEqual({ id: "qoder-orgResourcePackage", label: "组织资源包", detail: "已用 0 Credits" });
    expect(normalizeQoderQuota({
      userQuota: { total: 100, used: 100, unit: "credits" },
      addOnQuota: { total: 25, remaining: 15 },
      orgResourcePackage: { cap: 50, remaining: 3.5 },
    })).toEqual({
      balanceText: undefined,
      windows: [
        { id: "qoder-userQuota", label: "订阅额度", remainingPercent: 0, usedPercent: 100, detail: "剩余 0 / 100 Credits" },
        { id: "qoder-addOnQuota", label: "个人资源包", remainingPercent: 60, usedPercent: 40, detail: "剩余 15 / 25 Credits" },
        { id: "qoder-orgResourcePackage", label: "组织资源包", remainingPercent: 7, usedPercent: 93, detail: "剩余 3.5 / 50 Credits" }
      ]
    });
    expect(normalizeQoderQuota({
      userQuota: { total: 0, used: 0, remaining: 0 },
      orgResourcePackage: { cap: 1000, used: 240 }
    })).toEqual({
      balanceText: "剩余 760 Credits",
      windows: [
        {
          id: "qoder-orgResourcePackage",
          label: "组织资源包",
          remainingPercent: 76,
          usedPercent: 24,
          detail: "已用 240 / 1,000 Credits"
        }
      ]
    });
    // Overspend clamps to 0% remaining / 100% used while keeping raw Credits detail.
    expect(normalizeQoderQuota({
      orgResourcePackage: { cap: 500, used: 520 }
    })).toEqual({
      balanceText: "剩余 0 Credits",
      windows: [
        {
          id: "qoder-orgResourcePackage",
          label: "组织资源包",
          remainingPercent: 0,
          usedPercent: 100,
          detail: "已用 520 / 500 Credits"
        }
      ]
    });
    // Uncapped bucket without cap/total keeps text-only detail without fabricating a percentage.
    expect(normalizeQoderQuota({
      orgResourcePackage: { used: 120 }
    })).toEqual({
      balanceText: undefined,
      windows: [{ id: "qoder-orgResourcePackage", label: "组织资源包", detail: "已用 120 Credits" }]
    });
    // Zero-allocated fallback omits percentage to avoid division by zero.
    expect(normalizeQoderQuota({
      userQuota: { total: 0, used: 0, remaining: 0 }
    })).toEqual({
      balanceText: "剩余 0 Credits",
      windows: [{ id: "qoder-userQuota", label: "订阅额度", detail: "已用 0 / 0 Credits" }]
    });
    // Primary window for qoder-acp prefers an active pool over an exhausted earlier tier.
    expect(
      selectPrimaryQuotaWindow("qoder-acp", [
        { id: "qoder-userQuota", label: "订阅额度", remainingPercent: 0, usedPercent: 100 },
        { id: "qoder-orgResourcePackage", label: "组织资源包", remainingPercent: 76, usedPercent: 24 }
      ])
    ).toMatchObject({ id: "qoder-orgResourcePackage", remainingPercent: 76 });
    expect(
      selectPrimaryQuotaWindow("qoder-acp", [
        { id: "qoder-userQuota", label: "订阅额度", remainingPercent: 0, usedPercent: 100 },
        { id: "qoder-orgResourcePackage", label: "组织资源包", remainingPercent: 0, usedPercent: 100 }
      ])
    ).toMatchObject({ remainingPercent: 0 });
    expect(normalizeQoderQuota({ session: { total_credits: 0.22 } })).toBeNull();
    expect(normalizeQoderQuota({ userQuota: { total: 1000, unit: "tokens" } })).toBeNull();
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

    let kimiCalls = 0;
    let shouldFail = false;

    const fakeAuth = {
      listProviders: async () => [
        {
          id: "kimi-coding",
          label: "Kimi for Coding",
          source: "builtin",
          status: "ready",
          authType: "api_key",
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
      ],
      resolveProviderApiKey: async (id: string) => (id === "kimi-coding" ? "sk-kimi-test" : null)
    } as unknown as ProviderAuthManager;

    const mgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: dir,
      codexHomeOverride: path.join(dir, "empty-codex"),
      providerAuth: fakeAuth,
      httpRequest: async () => {
        kimiCalls++;
        if (shouldFail) throw new Error("network down");
        return {
          status: 200,
          rawText: "{}",
          data: {
            user: { membership: { level: "pro" } },
            usages: {
              limit_5h: { usedRatio: 0.51, resetTime: 1800000000 },
              limit_7d: { limit: 1000, remaining: 720, resetTime: 1800400000 }
            }
          }
        };
      }
    });

    const p1 = await mgr.getQuotas([]);
    expect(kimiCalls).toBe(1);
    expect(p1.live).toHaveLength(1);
    expect(p1.live[0]!.minRemainingPercent).toBe(49);
    expect(p1.localOnly).toHaveLength(1);

    // Within 2-min TTL -> cached
    const p2 = await mgr.getQuotas([]);
    expect(kimiCalls).toBe(1);
    expect(p2.live[0]!.stale).toBe(false);

    // Forced refresh failure -> returns stale cached data and enters backoff
    shouldFail = true;
    const p3 = await mgr.getQuotas([], true);
    expect(kimiCalls).toBe(2);
    expect(p3.live[0]!.stale).toBe(true);
    expect(p3.live[0]!.minRemainingPercent).toBe(49);

    // Offline mode skips live runner
    const offlineMgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: dir,
      codexHomeOverride: path.join(dir, "empty-codex"),
      offline: true,
      providerAuth: fakeAuth,
      httpRequest: async () => {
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

    const futureReset = Math.floor(Date.now() / 1000) + 86_400;
    // Reserve limits are ignored in favor of main codex limit when both exist
    fs.writeFileSync(
      path.join(sessDir, "rollout-1.jsonl"),
      [
        JSON.stringify({
          payload: {
            rate_limits: {
              limit_id: "codex",
              limit_name: null,
              primary: { used_percent: 9, window_minutes: 10080, resets_at: futureReset },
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
              primary: { used_percent: 50, window_minutes: 300, resets_at: futureReset }
            }
          }
        })
      ].join("\n") + "\n"
    );

    fs.appendFileSync(path.join(sessDir, "rollout-1.jsonl"), JSON.stringify({
      payload: { rate_limits: { limit_id: "codex", primary: {
        used_percent: 87, window_minutes: 10080, resets_at: futureReset - 90_000
      } } }
    }) + "\n");
    expect(readLocalCodexSessionRateLimits(codexHome, futureReset * 1000)).toBeNull();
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

  it("normalizes Codex reset cards, selects primary windows, and unifies Pi openai OAuth with Codex CLI", async () => {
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

    const kimiParsed = normalizeKimiQuota({
      user: { membership: { level: "pro" } },
      usages: {
        limit_5h: { usedRatio: 0.3, resetTime: 1800000000 },
        limit_7d: { limit: 1000, remaining: 920, resetTime: 1800400000 }
      }
    });
    const kimiPrimary = selectPrimaryQuotaWindow("kimi-coding", kimiParsed!.windows);
    expect(kimiPrimary?.label).toBe("5小时额度");
    expect(kimiPrimary?.remainingPercent).toBe(70);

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
          id: "kimi-coding",
          label: "Kimi for Coding",
          source: "builtin",
          status: "ready",
          authType: "api_key",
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
      resolveProviderApiKey: async (id: string) => (id === "kimi-coding" ? "sk-kimi-tok" : null),
      resolveProviderBearerToken: async (id: string) => (id === "openai" ? "pi-openai-tok" : null)
    } as unknown as ProviderAuthManager;

    const mgr = new ProviderQuotaManager({
      piBin: "pi",
      agentDirOverride: agentDir,
      codexHomeOverride: codexHome,
      providerAuth: fakeAuth,
      httpRequest: async (url, opts) => {
        if (url.includes("api.kimi.com")) {
          return {
            status: 200,
            rawText: "{}",
            data: {
              user: { membership: { level: "pro" } },
              usages: {
                limit_5h: { usedRatio: 0.3, resetTime: 1800000000 },
                limit_7d: { limit: 1000, remaining: 920, resetTime: 1800400000 }
              }
            }
          };
        }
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
                {
                  status: "available",
                  is_supported_by_plan: true,
                  expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString()
                }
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
    expect(payload.lowestProviderLabel).toBe("Kimi for Coding");
    expect(payload.headerBadges).toEqual([
      {
        providerId: "kimi-coding",
        label: "Kimi for Coding",
        windowLabel: "5小时额度",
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

  it("tracks calendar-month usage and parses/clears Google AI Ultra 429 allowance exhaustion", async () => {
    const baseMs = Date.parse("2026-12-10T04:00:00.000Z");
    expect(
      parseGoogleAiUltraExhaustion(
        "429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in 12d 4h. Learn more: https://ai.dev/connect",
        baseMs
      )
    ).toEqual({
      detectedAt: baseMs,
      resetAt: new Date(baseMs + (12 * 1440 + 4 * 60) * 60_000).toISOString()
    });
    expect(
      parseGoogleAiUltraExhaustion(
        "429 Monthly Google AI Ultra allowance reached (resets in 5h 18m). Use a Gemini API key until then.",
        baseMs
      )
    ).toEqual({
      detectedAt: baseMs,
      resetAt: new Date(baseMs + (5 * 60 + 18) * 60_000).toISOString()
    });
    expect(
      parseGoogleAiUltraExhaustion("ECONNRESET: The socket connection was closed unexpectedly", baseMs)
    ).toBeNull();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ultra-usage-"));
    tempDirs.push(dir);
    const sessDir = path.join(dir, "sessions", "proj-u");
    fs.mkdirSync(sessDir, { recursive: true });
    const file = path.join(sessDir, "u1.jsonl");

    const now = new Date("2026-12-10T10:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      const earlierMonthTs = "2026-12-01T10:00:00.000Z"; // >7 days ago, same month
      const todayTs = "2026-12-10T08:00:00.000Z";
      const exhaustedTs = "2026-12-10T09:00:00.000Z";

      fs.writeFileSync(
        file,
        [
          JSON.stringify({ type: "message", timestamp: earlierMonthTs, message: { role: "assistant", provider: "google-ai-ultra", usage: { totalTokens: 4000 } } }),
          JSON.stringify({ type: "message", timestamp: todayTs, message: { role: "assistant", provider: "google-ai-ultra", usage: { totalTokens: 1500 } } }),
          JSON.stringify({
            type: "message",
            timestamp: exhaustedTs,
            message: {
              role: "assistant",
              provider: "google-ai-ultra",
              stopReason: "error",
              errorMessage: "429 Monthly Google AI Ultra allowance reached (resets in 2d 3h).",
              usage: { totalTokens: 0 }
            }
          })
        ].join("\n") + "\n"
      );

      const scanner = new LocalPiUsageScanner(dir);
      const first = scanner.scan(now).get("google-ai-ultra")!;
      expect(first.todayTokens).toBe(1500);
      expect(first.todayTurns).toBe(1);
      expect(first.weekTokens).toBe(1500);
      expect(first.weekTurns).toBe(1);
      expect(first.monthTokens).toBe(5500);
      expect(first.monthTurns).toBe(2);
      expect(first.allowanceExhausted?.resetAt).toBe(
        new Date(Date.parse(exhaustedTs) + (2 * 1440 + 3 * 60) * 60_000).toISOString()
      );

      const fakeAuth = {
        listProviders: async () => [
          {
            id: "google-ai-ultra",
            label: "Google AI Ultra",
            source: "builtin",
            status: "ready",
            authType: "oauth",
            modelCount: 4,
            supportsOAuth: true
          }
        ]
      } as unknown as ProviderAuthManager;
      const mgr = new ProviderQuotaManager({
        piBin: "pi",
        agentDirOverride: dir,
        codexHomeOverride: path.join(dir, "empty-codex"),
        providerAuth: fakeAuth
      });
      const payload = await mgr.getQuotas([]);
      expect(payload.localOnly).toHaveLength(1);
      const ultra = payload.localOnly[0]!;
      expect(ultra.providerId).toBe("google-ai-ultra");
      expect(ultra.plan).toBe("AI Ultra");
      expect(ultra.localUsage?.monthTokens).toBe(5500);
      expect(ultra.windows).toHaveLength(1);
      expect(ultra.windows[0]).toMatchObject({ label: "月度共享额度", remainingPercent: 0 });

      // A later successful response clears allowanceExhausted automatically
      fs.appendFileSync(
        file,
        JSON.stringify({
          type: "message",
          timestamp: "2026-12-10T09:30:00.000Z",
          message: { role: "assistant", provider: "google-ai-ultra", stopReason: "stop", usage: { totalTokens: 500 } }
        }) + "\n"
      );
      const recovered = scanner.scan(now).get("google-ai-ultra")!;
      expect(recovered.monthTokens).toBe(6000);
      expect(recovered.allowanceExhausted).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("aggregates local Pi token usage per model with friendly names from reply-timing entries", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-quota-models-"));
    tempDirs.push(dir);
    const sessionsDir = path.join(dir, "sessions", "proj");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const now = new Date("2026-12-10T10:00:00.000Z");
    const file = path.join(sessionsDir, "per-model.jsonl");

    fs.writeFileSync(
      file,
      [
        // Same month, >7 days ago: gemini-4-neon
        JSON.stringify({
          type: "message",
          id: "m1",
          timestamp: "2026-12-01T10:00:00.000Z",
          message: {
            role: "assistant",
            provider: "google-ai-ultra",
            model: "gemini-4-neon",
            stopReason: "stop",
            usage: { totalTokens: 4000 }
          }
        }),
        JSON.stringify({
          type: "custom",
          customType: "pi-studio:reply-timing",
          data: { version: 1, messageEntryId: "m1", model: { id: "gemini-4-neon", name: "Gemini 4 Neon" } }
        }),
        // Today: gemini-4-hydrogen
        JSON.stringify({
          type: "message",
          id: "m2",
          timestamp: "2026-12-10T08:00:00.000Z",
          message: {
            role: "assistant",
            provider: "google-ai-ultra",
            model: "gemini-4-hydrogen",
            stopReason: "stop",
            usage: { totalTokens: 1500 }
          }
        }),
        JSON.stringify({
          type: "custom",
          customType: "pi-studio:reply-timing",
          data: { version: 1, messageEntryId: "m2", model: { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" } }
        }),
        // Today: magpie qoder model with provider suffix cleaned
        JSON.stringify({
          type: "message",
          id: "m3",
          timestamp: "2026-12-10T09:00:00.000Z",
          message: {
            role: "assistant",
            provider: "magpie",
            model: "qoder/qmodel_latest",
            stopReason: "stop",
            usage: { totalTokens: 3200 }
          }
        }),
        JSON.stringify({
          type: "custom",
          customType: "pi-studio:reply-timing",
          data: { version: 1, messageEntryId: "m3", model: { id: "qoder/qmodel_latest", name: "Qwen4-Max · Qoder" } }
        }),
        JSON.stringify({
          type: "message",
          id: "m4",
          timestamp: "2026-12-10T09:10:00.000Z",
          message: {
            role: "assistant",
            provider: "magpie",
            model: "qoder/deepseek-flash",
            stopReason: "stop",
            usage: { totalTokens: 800 }
          }
        })
      ].join("\n") + "\n"
    );

    const scanner = new LocalPiUsageScanner(dir);
    const scanned = scanner.scan(now);

    const ultra = scanned.get("google-ai-ultra")!;
    expect(ultra.byModel).toHaveLength(2);
    expect(ultra.byModel![0]).toMatchObject({
      modelId: "gemini-4-neon",
      modelName: "Gemini 4 Neon",
      monthTokens: 4000,
      monthTurns: 1,
      weekTokens: 0,
      todayTokens: 0
    });
    expect(ultra.byModel![1]).toMatchObject({
      modelId: "gemini-4-hydrogen",
      modelName: "Gemini 4 Hydrogen",
      monthTokens: 1500,
      weekTokens: 1500,
      todayTokens: 1500,
      todayTurns: 1
    });

    const magpie = scanned.get("magpie")!;
    expect(magpie.byModel).toHaveLength(2);
    expect(magpie.byModel![0]).toMatchObject({
      modelId: "qoder/qmodel_latest",
      modelName: "Qwen4-Max",
      todayTokens: 3200,
      weekTokens: 3200
    });
    expect(magpie.byModel![1]).toMatchObject({
      modelId: "qoder/deepseek-flash",
      modelName: "deepseek-flash",
      todayTokens: 800,
      weekTokens: 800
    });
  });
});
