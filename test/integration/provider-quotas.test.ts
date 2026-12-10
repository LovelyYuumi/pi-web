import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import type { ProviderQuotasPayload } from "../../src/shared/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("GET /api/providers/quotas integration", () => {
  it("requires browser auth, returns grouped/sorted live quotas + local usage, and never leaks credentials", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-quotas-int-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    const sessDir = path.join(agentDir, "sessions", "--proj--");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(sessDir, { recursive: true });

    const secretApiKey = "sk-ds-should-never-appear-in-browser-response";
    fs.writeFileSync(
      path.join(agentDir, "auth.json"),
      JSON.stringify({
        "openai-codex": { type: "oauth" },
        deepseek: { type: "api_key" }
      })
    );
    fs.writeFileSync(
      path.join(agentDir, ".fake-auth.json"),
      JSON.stringify({
        "fake-anthropic": { status: "ready", authType: "oauth" },
        "fake-openai": { status: "ready", authType: "api_key" },
        "antigravity-acp": { status: "not_ready", exposeModels: true },
        "openai-codex": { status: "ready", authType: "oauth", accountId: "acct-codex-999" },
        deepseek: { status: "ready", authType: "api_key", apiKey: secretApiKey }
      })
    );

    // Seed local Pi JSONL session usage for fake-openai (localOnly) & openai-codex (live)
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      path.join(sessDir, "2026-12-02_s1.jsonl"),
      [
        JSON.stringify({ type: "session", id: "s1", timestamp: nowIso }),
        JSON.stringify({
          type: "message",
          timestamp: nowIso,
          message: { role: "assistant", provider: "fake-openai", usage: { totalTokens: 4200 } }
        })
      ].join("\n") + "\n"
    );

    const codexHome = path.join(tmp, "empty-codex");
    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      writeStateFiles: false,
      quotaOverrides: {
        codexHomeOverride: codexHome,
        httpRequest: async (url, opts) => {
          if (url.includes("chatgpt.com/backend-api/wham/usage")) {
            expect(opts?.headers?.["ChatGPT-Account-Id"]).toBe("acct-codex-999");
            return {
              status: 200,
              rawText: "{}",
              data: {
                plan_type: "pro",
                rate_limit: {
                  primary_window: { used_percent: 70, limit_window_seconds: 18000, reset_at: Math.floor(Date.now() / 1000) + 7200 },
                  secondary_window: { used_percent: 15, limit_window_seconds: 604800, reset_at: Math.floor(Date.now() / 1000) + 86400 }
                }
              }
            };
          }
          if (url.includes("api.deepseek.com/user/balance")) {
            expect(opts?.headers?.Authorization).toBe(`Bearer ${secretApiKey}`);
            return {
              status: 200,
              rawText: "{}",
              data: { balance_infos: [{ currency: "CNY", total_balance: "42.50" }] }
            };
          }
          return { status: 404, rawText: "", data: null };
        }
      }
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const unauth = await fetch(`${server.url}/api/providers/quotas`);
    expect(unauth.status).toBe(401);

    const reg = server.runtimes.registerProject(proj);
    const { handoffCode } = server.auth.mintHandoff(reg.projectId);
    const ex = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;

    const res = await fetch(`${server.url}/api/providers/quotas`, {
      headers: { Cookie: cookie }
    });
    expect(res.status).toBe(200);
    const rawBody = await res.text();
    expect(rawBody).not.toContain(secretApiKey);
    expect(rawBody).not.toContain("acct-codex-999");

    const payload = JSON.parse(rawBody) as ProviderQuotasPayload;
    expect(payload.lowestRemainingPercent).toBe(30);
    expect(payload.lowestProviderLabel).toBe("OpenAI Codex");

    const codex = payload.live.find((e) => e.providerId === "openai-codex")!;
    expect(codex.plan).toBe("pro");
    expect(codex.minRemainingPercent).toBe(30);
    expect(codex.windows).toHaveLength(2);

    const antigravity = payload.live.find((e) => e.providerId === "antigravity-acp")!;
    expect(antigravity.status).toBe("ok");
    expect(antigravity.minRemainingPercent).toBe(49);
    expect(antigravity.primaryRemainingPercent).toBe(72);
    expect(antigravity.primaryWindowLabel).toBe("Gemini · 周额度");
    expect(antigravity.windows).toHaveLength(4);
    expect(payload.headerBadges?.slice(0, 2).map((b) => b.remainingPercent)).toEqual([30, 72]);

    const ds = payload.live.find((e) => e.providerId === "deepseek")!;
    expect(ds.balanceText).toBe("余额 ¥42.50");

    expect(payload.live.map((e) => e.providerId)).toEqual([
      "openai-codex",
      "antigravity-acp",
      "deepseek"
    ]);

    const fakeOpenAi = payload.localOnly.find((e) => e.providerId === "fake-openai")!;
    expect(fakeOpenAi.localUsage?.todayTokens).toBe(4200);
    expect(fakeOpenAi.localUsage?.weekTokens).toBe(4200);
  });

  it("reads local ~/.codex/auth.json for OpenAI Codex quota without leaking tokens when Pi lacks openai-codex", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-codex-int-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    const codexHome = path.join(tmp, "codex");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(codexHome, { recursive: true });

    const secretCodexToken = "eyJ.secret-codex-token-payload.sig";
    const secretCreditId = "reset-credit-id-should-never-leak";
    fs.writeFileSync(
      path.join(agentDir, ".fake-auth.json"),
      JSON.stringify({
        "fake-anthropic": { status: "ready", authType: "oauth" },
        "fake-openai": { status: "ready", authType: "api_key" }
      })
    );
    fs.writeFileSync(
      path.join(codexHome, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: secretCodexToken, account_id: "acct-local-codex-888" }
      })
    );

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      writeStateFiles: false,
      quotaOverrides: {
        codexHomeOverride: codexHome,
        httpRequest: async (url, opts) => {
          if (url.includes("chatgpt.com/backend-api/wham/usage")) {
            expect(opts?.headers?.Authorization).toBe(`Bearer ${secretCodexToken}`);
            expect(opts?.headers?.["ChatGPT-Account-Id"]).toBe("acct-local-codex-888");
            return {
              status: 200,
              rawText: "{}",
              data: {
                plan_type: "prolite",
                rate_limit: {
                  primary_window: { used_percent: 9, limit_window_seconds: 604800, reset_at: Math.floor(Date.now() / 1000) + 86400 }
                }
              }
            };
          }
          if (url.includes("chatgpt.com/backend-api/wham/rate-limit-reset-credits")) {
            return {
              status: 200,
              rawText: "{}",
              data: {
                credits: [
                  {
                    id: secretCreditId,
                    status: "available",
                    is_supported_by_plan: true,
                    expires_at: new Date(Date.now() + 5 * 86400_000).toISOString()
                  }
                ]
              }
            };
          }
          return { status: 404, rawText: "", data: null };
        }
      }
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const reg = server.runtimes.registerProject(proj);
    const { handoffCode } = server.auth.mintHandoff(reg.projectId);
    const ex = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;

    const res = await fetch(`${server.url}/api/providers/quotas`, {
      headers: { Cookie: cookie }
    });
    expect(res.status).toBe(200);
    const rawBody = await res.text();
    expect(rawBody).not.toContain(secretCodexToken);
    expect(rawBody).not.toContain("acct-local-codex-888");
    expect(rawBody).not.toContain(secretCreditId);

    const payload = JSON.parse(rawBody) as ProviderQuotasPayload;
    expect(payload.lowestRemainingPercent).toBe(91);
    const codex = payload.live.find((e) => e.providerId === "openai-codex")!;
    expect(codex.authType).toBe("codex_cli");
    expect(codex.plan).toBe("prolite");
    expect(codex.minRemainingPercent).toBe(91);
    expect(codex.resetCards?.count).toBe(1);
    expect(codex.resetCards?.expiresAt).toHaveLength(1);
  });
});
