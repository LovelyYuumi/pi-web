import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProviderQuotaEntry } from "../../src/shared/types.js";
import { QuotaHistoryStore } from "../../src/pi/quota-history.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "piw-quota-history-"));
  tempDirs.push(dir);
  return dir;
}

function makeEntry(
  providerId: string,
  label: string,
  windows: Array<{ id: string; label: string; remainingPercent: number; resetAt?: string }>
): ProviderQuotaEntry {
  return {
    providerId,
    label,
    category: "live",
    status: "ok",
    windows
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("QuotaHistoryStore", () => {
  it("deduplicates unchanged snapshots within 30 minutes and records on change or heartbeat", () => {
    const dir = makeTempDir();
    const store = new QuotaHistoryStore(dir);
    const t0 = new Date(2026, 11, 10, 10, 0, 0).getTime();

    expect(
      store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "secondary", label: "周额度", remainingPercent: 80 }])], t0)
    ).toBe(1);

    // Identical remaining % 5 minutes later -> deduplicated.
    expect(
      store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "secondary", label: "周额度", remainingPercent: 80 }])], t0 + 5 * 60_000)
    ).toBe(0);

    // Remaining % dropped -> recorded.
    expect(
      store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "secondary", label: "周额度", remainingPercent: 72.5 }])], t0 + 10 * 60_000)
    ).toBe(1);

    // Identical remaining % after 31 minutes -> heartbeat recorded.
    expect(
      store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "secondary", label: "周额度", remainingPercent: 72.5 }])], t0 + 41 * 60_000)
    ).toBe(1);

    const payload = store.query(7, t0 + 42 * 60_000);
    expect(payload.sampleCount).toBe(3);
    expect(payload.providers[0]!.windows[0]!.todayConsumedPercent).toBe(7.5);
  });

  it("accumulates daily consumption accurately across days and detects refill resets without subtracting", () => {
    const dir = makeTempDir();
    const store = new QuotaHistoryStore(dir);
    const day = (d: number, hour: number) => new Date(2026, 11, d, hour, 0, 0).getTime();

    // Dec 8: 90% -> 76% (14% burned)
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 90 }])], day(8, 9));
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 76 }])], day(8, 23));

    // Dec 9: 76% -> 47% (29% burned), then refill jump to 100% (回满 x1), then 100% -> 94.5% (5.5% burned) => 34.5% total on Dec 9
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 47 }])], day(9, 10));
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 100 }])], day(9, 12));
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 94.5 }])], day(9, 20));

    // Dec 10: tiny +2% rolling drift should NOT count as refill or negative consumption; then drop to 88.5% (8% burned)
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 96.5 }])], day(10, 8));
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 88.5 }])], day(10, 15));

    // Reload from disk into a fresh store instance to verify JSONL persistence.
    const reloaded = new QuotaHistoryStore(dir);
    const res = reloaded.query(7, day(10, 18));
    expect(res.providers).toHaveLength(1);
    const win = res.providers[0]!.windows[0]!;
    expect(win.currentRemainingPercent).toBe(88.5);
    expect(win.todayConsumedPercent).toBe(8);
    expect(win.resetCount).toBe(1);

    const byDate = new Map(win.daily.map((d) => [d.dateKey, d]));
    expect(byDate.get("2026-12-10")?.label).toBe("今天");
    expect(byDate.get("2026-12-10")?.consumedPercent).toBe(8);
    expect(byDate.get("2026-12-10")?.resetCount).toBe(0);
    expect(byDate.get("2026-12-09")?.consumedPercent).toBe(34.5);
    expect(byDate.get("2026-12-09")?.resetCount).toBe(1);
    expect(byDate.get("2026-12-08")?.consumedPercent).toBe(14);
  });

  it("ignores stale and expired readings, including old JSONL entries, without editing the file", () => {
    const dir = makeTempDir();
    const file = join(dir, "quota-history.jsonl");
    const start = new Date(2026, 11, 12).getTime();
    const hour = 3_600_000;
    const row = (h: number, remainingPercent: number, reset: number) => ({
      ts: start + h * hour, providerId: "openai-codex", label: "Codex", windowId: "week",
      windowLabel: "Week", remainingPercent, resetAt: new Date(start + reset * hour).toISOString()
    });
    const raw = [row(-1, 88, 120), row(0, 13, -30), row(1, 88, 120), row(11, 57, 120),
      row(12, 98, 180), row(18, 35, 180), row(19, 13, -30)].map(r => JSON.stringify(r)).join("\n");
    writeFileSync(file, raw);
    const store = new QuotaHistoryStore(dir);
    const now = start + 20 * hour;
    const reading = makeEntry("openai-codex", "Codex", [{ id: "week", label: "Week", remainingPercent: 13 }]);
    expect(store.recordLiveQuotas([{ ...reading, stale: true }], now)).toBe(0);
    reading.windows[0]!.resetAt = new Date(now).toISOString();
    expect(store.recordLiveQuotas([reading], now)).toBe(0);
    for (const days of [7, 30] as const) {
      const win = store.query(days, now).providers[0]!.windows[0]!;
      expect(win.daily[0]).toMatchObject({ consumedPercent: 94, parts: [31, 63], resetCount: 0 });
      expect(win.samples.map(p => p.remainingPercent)).toEqual([88, 88, 57, 98, 35]);
      expect(win.samples[3]?.breakBefore).toBe(true);
      expect(win.currentRemainingPercent).toBe(35);
    }
    expect(readFileSync(file, "utf8")).toBe(raw);
  });

  it("keeps alternating cycles separate and excludes an ambiguous overnight drop", () => {
    const store = new QuotaHistoryStore();
    const start = new Date(2026, 11, 12).getTime();
    const put = (minute: number, remainingPercent: number, resetHours: number, jitter = 0) => {
      const resetAt = new Date(start + resetHours * 3_600_000 + jitter).toISOString();
      store.recordLiveQuotas([makeEntry("codex", "Codex", [{ id: "week", label: "Week", remainingPercent, resetAt }])],
        start + minute * 60_000);
    };
    put(-360, 88, 120);
    put(225, 86, 120);
    put(717, 57, 120);
    put(719, 100, 180);
    put(720, 57, 120);
    put(721, 100, 180, 1000);
    put(810, 71, 180);
    put(814, 72, 180);
    put(815, 71, 180);
    put(1109, 34, 180, 120_000);
    put(1112, 35, 180);
    put(1113, 34, 180);
    const win = store.query(7, start + 20 * 3_600_000).providers[0]!.windows[0]!;
    expect(win.daily[0]).toMatchObject({ consumedPercent: 97, parts: [29, 68], unassigned: 2, resetCount: 0 });
    expect(win.periodConsumedPercent).toBe(97);
  });

  it("does not charge a lower first reading after a reset, even when the next reset is missing", () => {
    const store = new QuotaHistoryStore();
    const start = new Date(2026, 11, 12).getTime();
    const put = (minute: number, remainingPercent: number, reset?: number) =>
      store.recordLiveQuotas([makeEntry("test", "Test", [{ id: "day", label: "Day", remainingPercent,
        resetAt: reset ? new Date(start + reset * 60_000).toISOString() : undefined }])], start + minute * 60_000);
    expect(put(0, 90, 60)).toBe(1);
    expect(put(1, 90, 61)).toBe(0);
    put(10, 50, 120);
    put(20, 45, 120);
    put(125, 12);
    put(130, 10);
    const win = store.query(7, start + 140 * 60_000).providers[0]!.windows[0]!;
    expect(win.daily[0]).toMatchObject({ consumedPercent: 7, parts: [0, 5, 2] });
  });

  it("prefers weekly/monthly windows as defaultWindowId over 5h windows and prunes records older than 35 days", () => {
    const dir = makeTempDir();
    const store = new QuotaHistoryStore(dir);
    const now = new Date(2026, 11, 10, 16, 0, 0).getTime();
    const veryOld = now - 40 * 24 * 60 * 60 * 1000;

    store.recordLiveQuotas(
      [
        makeEntry("openai-codex", "OpenAI Codex", [
          { id: "primary", label: "5小时额度", remainingPercent: 50 },
          { id: "secondary", label: "周额度", remainingPercent: 90 }
        ])
      ],
      veryOld
    );
    store.recordLiveQuotas(
      [
        makeEntry("openai-codex", "OpenAI Codex", [
          { id: "primary", label: "5小时额度", remainingPercent: 70 },
          { id: "secondary", label: "周额度", remainingPercent: 85 }
        ])
      ],
      now
    );

    const reloaded = new QuotaHistoryStore(dir);
    const res = reloaded.query(7, now);
    expect(res.providers[0]!.defaultWindowId).toBe("secondary");
    expect(res.sampleCount).toBe(2);
  });
});
