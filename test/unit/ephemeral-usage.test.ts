import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getEphemeralUsagePath, recordEphemeralAssistantMessage } from "../../src/pi/ephemeral-usage.js";
import { LocalPiUsageScanner } from "../../src/pi/local-usage.js";
import { LocalUsageAnalyticsScanner } from "../../src/pi/usage-analytics.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("ephemeral --no-session usage ledger (Subagents & auxiliary runs)", () => {
  it("merges subagent usage and structured Google AI Ultra exhaustion without persisting raw error text", () => {
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-eph-usage-"));
    cleanups.push(() => fs.rmSync(agentDir, { recursive: true, force: true }));

    // Use local noon so `now - 10s` always stays on the same local calendar day in any timezone.
    const now = new Date(2026, 11, 11, 12, 0, 0);
    const msg = {
      role: "assistant",
      provider: "google-ai-ultra",
      model: "gemini-3-pro",
      timestamp: now.getTime() - 10_000,
      stopReason: "stop",
      content: [{ type: "text", text: "TOP SECRET PROMPT OUTPUT SHOULD NEVER BE WRITTEN" }],
      usage: {
        input: 12_000,
        output: 3_000,
        cacheRead: 25_000,
        cacheWrite: 0,
        totalTokens: 40_000,
        cost: { total: 0.12 }
      }
    };

    expect(recordEphemeralAssistantMessage(msg, { agentDir, source: "subagent", runId: "sub-1" })).toBe(true);
    // Same object reference is deduplicated so PiRpcProcess + SubagentManager never double-count.
    expect(recordEphemeralAssistantMessage(msg, { agentDir, source: "subagent", runId: "sub-1" })).toBe(false);

    // Non-quota Google AI Ultra diagnostic error MUST NOT be written to the ledger.
    const arbitraryErr = {
      role: "assistant",
      provider: "google-ai-ultra",
      model: "gemini-3-pro",
      timestamp: now.getTime() - 5_000,
      stopReason: "error",
      errorMessage: "INTERNAL DIAGNOSTIC BEARER_TOKEN_12345 FAILED UPSTREAM"
    };
    expect(recordEphemeralAssistantMessage(arbitraryErr, { agentDir, source: "subagent", runId: "sub-err" })).toBe(false);

    const quotaUsage = new LocalPiUsageScanner(agentDir).scan(now);
    const ultra = quotaUsage.get("google-ai-ultra");
    expect(ultra).toBeDefined();
    expect(ultra!.todayTokens).toBe(40_000);
    expect(ultra!.monthTokens).toBe(40_000);
    expect(ultra!.monthTurns).toBe(1);

    const analytics = new LocalUsageAnalyticsScanner(agentDir).query("7d", now);
    expect(analytics.summary.totalTokens).toBe(40_000);
    expect(analytics.summary.cacheReadTokens).toBe(25_000);
    expect(analytics.summary.calls).toBe(1);
    expect(analytics.byProvider[0]?.id).toBe("google-ai-ultra");

    // Exhaustion error from a subagent is parsed BEFORE write and persisted only as structured timestamps.
    const errMsg = {
      role: "assistant",
      provider: "google-ai-ultra",
      model: "gemini-3-pro",
      timestamp: now.getTime() - 1_000,
      stopReason: "error",
      errorMessage: "Monthly Google AI Ultra allowance reached. Resets in 3h 20m. internal_trace_xyz"
    };
    expect(recordEphemeralAssistantMessage(errMsg, { agentDir, source: "subagent", runId: "sub-2" })).toBe(true);

    const ledgerPath = getEphemeralUsagePath(agentDir, now.getTime());
    const rawLedger = fs.readFileSync(ledgerPath, "utf8");
    expect(rawLedger).not.toContain("TOP SECRET");
    expect(rawLedger).not.toContain("BEARER_TOKEN_12345");
    expect(rawLedger).not.toContain("internal_trace_xyz");
    expect(rawLedger).not.toContain("errorMessage");
    expect(rawLedger).toContain('"exhaustion"');

    const afterErr = new LocalPiUsageScanner(agentDir).scan(now);
    expect(afterErr.get("google-ai-ultra")?.allowanceExhausted).toBeDefined();
    expect(afterErr.get("google-ai-ultra")?.allowanceExhausted?.resetAt).toBeTruthy();

    // Malformed / out-of-range reset durations and invalid timestamps must never throw RangeError
    expect(() =>
      recordEphemeralAssistantMessage(
        {
          role: "assistant",
          provider: "google-ai-ultra",
          model: "gemini-3.1-pro-preview",
          timestamp: Number.MAX_SAFE_INTEGER,
          stopReason: "error",
          errorMessage: "Monthly Google AI Ultra allowance reached. Resets in 999999999999999d.",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }
        },
        { agentDir, source: "subagent" }
      )
    ).not.toThrow();
  });
});
