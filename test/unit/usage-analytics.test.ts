import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REPLY_TIMING_ENTRY } from "../../extensions/reply-timing.mjs";
import { LocalUsageAnalyticsScanner, normalizeUsageRange } from "../../src/pi/usage-analytics.js";

const tempDirs: string[] = [];

function makeAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-usage-analytics-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalUsageAnalyticsScanner", () => {
  it("normalizes range parameters safely", () => {
    expect(normalizeUsageRange("today")).toBe("today");
    expect(normalizeUsageRange("7d")).toBe("7d");
    expect(normalizeUsageRange("30d")).toBe("30d");
    expect(normalizeUsageRange("ALL")).toBe("all");
    expect(normalizeUsageRange("invalid")).toBe("7d");
    expect(normalizeUsageRange(undefined)).toBe("7d");
  });

  it("compares adjacent calls by provider and model, excluding gaps, incomplete usage, forks and compaction", () => {
    const agentDir = makeAgentDir();
    const dir = join(agentDir,"sessions");
    mkdirSync(dir);
    const start = Date.now()-600_000;
    const reply = (id:string,parentId:string,ms:number,provider="p",model="m",usage:object={},stopReason="stop") =>
      ({type:"message",id,parentId,message:{role:"assistant",model,provider,timestamp:start+ms,stopReason,
        usage:{input:10,cacheRead:70,cacheWrite:20,output:1,...usage}}});
    const rows = [
      reply("a","root",1),{type:"message",id:"user",parentId:"a",message:{role:"user",content:"x"}},
      reply("b","user",300001,"p","m",{cost:{total:0.3}}),
      {type:"custom",id:"time",parentId:"b",customType:REPLY_TIMING_ENTRY,data:{version:1,messageEntryId:"b",ttftMs:420,llmMs:600}},
      reply("c","time",300002,"q"),reply("d","c",300003,"q","n",{cacheRead:0}),
      reply("fork","a",300004),reply("e","fork",300005,"p","m",{cacheRead:undefined}),
      reply("f","e",300006),{type:"compaction",id:"compact",parentId:"f"},
      reply("g","compact",300007),reply("h","g",300008,"p","m",{},"error"),
      reply("i","h",300009),reply("j","i",600010)
    ];
    for (const file of ["a","b"]) writeFileSync(join(dir,file+".jsonl"),rows.map(r=>JSON.stringify(r)).join("\n"));
    const result = new LocalUsageAnalyticsScanner(agentDir).query("all",new Date(start+700000));
    expect(result.followUps?.same).toEqual({calls:1,inputTokens:100,cacheReadTokens:70,
      estimatedCost:0.3,pricedCalls:1,timedCalls:1,totalTtftMs:420});
    expect(result.followUps?.switched).toMatchObject({calls:2,inputTokens:130,cacheReadTokens:70,pricedCalls:0});
  });

  it("returns clean empty timelines when sessions directory is absent", () => {
    const agentDir = makeAgentDir();
    const scanner = new LocalUsageAnalyticsScanner(agentDir);
    const now = new Date(2026, 4, 15, 14, 30, 0);

    const today = scanner.query("today", now);
    expect(today.granularity).toBe("hour");
    expect(today.timeline).toHaveLength(24);
    expect(today.hourly).toHaveLength(24);
    expect(today.summary.calls).toBe(0);
    expect(today.summary.totalTokens).toBe(0);

    const week = scanner.query("7d", now);
    expect(week.granularity).toBe("day");
    expect(week.timeline).toHaveLength(7);

    const month = scanner.query("30d", now);
    expect(month.timeline).toHaveLength(30);
  });

  it("aggregates tokens, cache hit rate, Magpie upstream grouping, TPS/TTFT, and range filters", () => {
    const agentDir = makeAgentDir();
    const projDir = join(agentDir, "sessions", "proj-a");
    mkdirSync(projDir, { recursive: true });

    // Local clock anchor: 2026-05-15 15:00
    const now = new Date(2026, 4, 15, 15, 0, 0);
    const todayMorning = new Date(2026, 4, 15, 10, 15, 0).getTime();
    const threeDaysAgo = new Date(2026, 4, 12, 21, 0, 0).getTime();
    const twentyDaysAgo = new Date(2026, 3, 25, 9, 0, 0).getTime();

    const session1 = [
      JSON.stringify({
        type: "message",
        id: "e1",
        timestamp: todayMorning,
        message: {
          role: "assistant",
          provider: "magpie",
          model: "qoder/qmodel_latest",
          timestamp: todayMorning,
          usage: {
            input: 1000,
            cacheRead: 3000,
            output: 500,
            totalTokens: 4500,
            cost: { total: 0.012 }
          }
        }
      }),
      JSON.stringify({
        type: "custom",
        customType: REPLY_TIMING_ENTRY,
        data: {
          version: 1,
          messageEntryId: "e1",
          llmMs: 5500,
          ttftMs: 500, // decodeMs = 5000ms -> 500 / 5 = 100.0 tok/s
          model: { name: "Qwen4-Max · Qoder" }
        }
      }),
      // Unmetered ACP call today
      JSON.stringify({
        type: "message",
        id: "e2",
        timestamp: todayMorning + 60_000,
        message: {
          role: "assistant",
          provider: "antigravity-acp",
          model: "gemini-3-pro",
          timestamp: todayMorning + 60_000,
          usage: { input: 0, output: 0, totalTokens: 0 }
        }
      })
    ].join("\n");

    const session2 = [
      JSON.stringify({
        type: "message",
        id: "e3",
        timestamp: threeDaysAgo,
        message: {
          role: "assistant",
          provider: "openai-codex",
          model: "gpt-5.4",
          timestamp: threeDaysAgo,
          usage: {
            input: 2000,
            cacheRead: 2000,
            output: 1000,
            totalTokens: 5000,
            cost: { total: 0.05 }
          }
        }
      }),
      JSON.stringify({
        type: "custom",
        customType: REPLY_TIMING_ENTRY,
        data: {
          version: 1,
          messageEntryId: "e3",
          llmMs: 21000,
          ttftMs: 1000, // decodeMs = 20000ms -> 1000 / 20 = 50.0 tok/s
          model: { name: "GPT-5.4" }
        }
      }),
      JSON.stringify({
        type: "message",
        id: "e4",
        timestamp: twentyDaysAgo,
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          timestamp: twentyDaysAgo,
          usage: {
            input: 500,
            output: 500,
            totalTokens: 1000
          }
        }
      })
    ].join("\n");

    writeFileSync(join(projDir, "s1.jsonl"), session1, "utf8");
    writeFileSync(join(projDir, "s2.jsonl"), session2, "utf8");

    const scanner = new LocalUsageAnalyticsScanner(agentDir);

    // 1) Today range
    const todayRes = scanner.query("today", now);
    expect(todayRes.summary.calls).toBe(2);
    expect(todayRes.summary.sessions).toBe(1);
    expect(todayRes.summary.totalTokens).toBe(4500);
    expect(todayRes.summary.cacheHitRate).toBe(75);
    expect(todayRes.summary.avgTps).toBe(100);
    expect(todayRes.summary.avgTtftMs).toBe(500);
    expect(todayRes.summary.unmeteredCalls).toBe(1);
    expect(todayRes.hourly[10]?.tokens).toBe(4500);
    expect(todayRes.hourly[10]?.calls).toBe(2);
    expect(todayRes.byProvider[0]).toMatchObject({
      id: "magpie/qoder",
      label: "Magpie · Qoder",
      totalTokens: 4500,
      sharePercent: 100
    });
    expect(todayRes.byModel[0]).toMatchObject({
      modelId: "qoder/qmodel_latest",
      modelName: "Qwen4-Max",
      providerLabel: "Magpie · Qoder",
      avgTps: 100
    });

    // 2) 7d range (includes today + 3 days ago, excludes 20 days ago)
    const weekRes = scanner.query("7d", now);
    expect(weekRes.summary.calls).toBe(3);
    expect(weekRes.summary.sessions).toBe(2);
    expect(weekRes.summary.totalTokens).toBe(9500);
    // Weighted TPS = (500 + 1000) / (5s + 20s) = 1500 / 25 = 60.0 tok/s
    expect(weekRes.summary.avgTps).toBe(60);
    // Avg TTFT = (500 + 1000) / 2 = 750ms
    expect(weekRes.summary.avgTtftMs).toBe(750);
    // Cache hit rate = (3000 + 2000) / (1000 + 3000 + 2000 + 2000) = 5000 / 8000 = 62.5%
    expect(weekRes.summary.cacheHitRate).toBe(62.5);
    expect(weekRes.summary.totalCost).toBe(0.062);

    // 3) 30d range includes 20 days ago
    const monthRes = scanner.query("30d", now);
    expect(monthRes.summary.calls).toBe(4);
    expect(monthRes.summary.totalTokens).toBe(10500);
  });

  it("falls back to call-share percentages when all calls are unmetered and refreshes incremental cache on file edit", () => {
    const agentDir = makeAgentDir();
    const sessDir = join(agentDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const now = new Date(2026, 4, 15, 16, 0, 0);
    const ts = new Date(2026, 4, 15, 15, 30, 0).getTime();
    const filePath = join(sessDir, "acp-only.jsonl");

    const line1 = JSON.stringify({
      type: "message",
      id: "a1",
      timestamp: ts,
      message: {
        role: "assistant",
        provider: "antigravity-acp",
        model: "gemini-3-pro",
        timestamp: ts,
        usage: { input: 0, output: 0, totalTokens: 0 }
      }
    });
    writeFileSync(filePath, `${line1}\n`, "utf8");

    const scanner = new LocalUsageAnalyticsScanner(agentDir);
    const first = scanner.query("today", now);
    expect(first.summary.calls).toBe(1);
    expect(first.summary.unmeteredCalls).toBe(1);
    expect(first.byProvider[0]?.sharePercent).toBe(100);

    // Append a metered event and bump mtime/size to verify cache invalidation
    const line2 = JSON.stringify({
      type: "message",
      id: "a2",
      timestamp: ts + 5000,
      message: {
        role: "assistant",
        provider: "deepseek",
        model: "deepseek-chat",
        timestamp: ts + 5000,
        usage: { input: 400, output: 200, totalTokens: 600 }
      }
    });
    writeFileSync(filePath, `${line1}\n${line2}\n`, "utf8");
    const future = new Date(Date.now() + 2000);
    utimesSync(filePath, future, future);

    const second = scanner.query("today", now);
    expect(second.summary.calls).toBe(2);
    expect(second.summary.totalTokens).toBe(600);
    expect(second.byProvider[0]).toMatchObject({
      id: "deepseek",
      label: "DeepSeek",
      sharePercent: 100
    });
  });

  it("accounts for cacheWrite in cacheHitRate & stacks, skips 0-token errors, and deduplicates forked entries", () => {
    const agentDir = makeAgentDir();
    const sessDir = join(agentDir, "sessions");
    mkdirSync(sessDir, { recursive: true });

    const now = new Date(2026, 4, 15, 16, 0, 0);
    const ts = new Date(2026, 4, 15, 15, 0, 0).getTime();

    const sharedAncestor = JSON.stringify({
      type: "message",
      id: "fork-ancestor-1",
      timestamp: ts,
      message: {
        role: "assistant",
        provider: "openai",
        model: "gpt-6.2-sol",
        stopReason: "stop",
        timestamp: ts,
        usage: {
          input: 100,
          cacheWrite: 900,
          cacheRead: 1000,
          output: 500,
          totalTokens: 2500
        }
      }
    });
    const failedStub = JSON.stringify({
      type: "message",
      id: "failed-stub-1",
      timestamp: ts + 1000,
      message: {
        role: "assistant",
        provider: "qwen-token-plan-individual-cn",
        model: "qwen4-max",
        stopReason: "error",
        timestamp: ts + 1000,
        usage: { input: 0, output: 0, totalTokens: 0 }
      }
    });
    const abortedStub = JSON.stringify({
      type: "message",
      id: "aborted-stub-1",
      timestamp: ts + 2000,
      message: {
        role: "assistant",
        provider: "qwen-token-plan-individual-cn",
        model: "qwen4-max",
        stopReason: "aborted",
        timestamp: ts + 2000,
        usage: { input: 0, output: 0, totalTokens: 0 }
      }
    });

    // Original session + forked session containing the exact same ancestor entry
    writeFileSync(join(sessDir, "orig.jsonl"), [sharedAncestor, failedStub, abortedStub].join("\n"), "utf8");
    writeFileSync(join(sessDir, "fork.jsonl"), [sharedAncestor].join("\n"), "utf8");

    const scanner = new LocalUsageAnalyticsScanner(agentDir);
    const res = scanner.query("today", now);

    // Ancestor counted only ONCE; 0-token error & abort stubs ignored
    expect(res.summary.calls).toBe(1);
    expect(res.summary.unmeteredCalls).toBe(0);
    expect(res.summary.totalTokens).toBe(2500);
    // cacheHitRate = cacheRead / (input + cacheWrite + cacheRead) = 1000 / 2000 = 50%
    expect(res.summary.cacheHitRate).toBe(50);
    expect(res.byModel[0]?.cacheHitRate).toBe(50);
    // Stacked model inputTokens includes cacheWrite (100 + 900 = 1000) so input + cacheRead + output === totalTokens
    expect(res.byModel[0]?.inputTokens).toBe(1000);
    expect(
      (res.byModel[0]?.inputTokens ?? 0) +
        (res.byModel[0]?.cacheReadTokens ?? 0) +
        (res.byModel[0]?.outputTokens ?? 0)
    ).toBe(res.byModel[0]?.totalTokens);
  });
});
