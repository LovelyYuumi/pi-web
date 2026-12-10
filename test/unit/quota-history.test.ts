import { mkdtempSync, rmSync } from "node:fs";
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
    store.recordLiveQuotas([makeEntry("openai-codex", "OpenAI Codex", [{ id: "week", label: "周额度", remainingPercent: 76 }])], day(8, 18));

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
