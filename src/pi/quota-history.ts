import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  ProviderQuotaEntry,
  QuotaHistoryDailyBurn,
  QuotaHistoryPayload,
  QuotaHistoryProviderSeries,
  QuotaHistorySample,
  QuotaHistoryWindowSeries
} from "../shared/types.js";
import { renameAtomicWithRetry } from "../server/state-files.js";

const RETENTION_DAYS = 35;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 30 * 60 * 1000;
const COMPACT_SIZE_THRESHOLD_BYTES = 512 * 1024;
const REFILL_JUMP_THRESHOLD = 15;
const RESET_ADVANCE_THRESHOLD_MS = 30 * 60 * 1000;
const MAX_CURVE_POINTS = 160;

interface StoredQuotaRecord {
  ts: number;
  providerId: string;
  label: string;
  plan?: string;
  windowId: string;
  windowLabel: string;
  remainingPercent: number;
  resetAt?: string;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPercentTenth(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, roundTenth(value)));
}

function localDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function shortMonthDay(dateKey: string): string {
  return dateKey.slice(5);
}

function startOfLocalDayMs(tsMs: number): number {
  const d = new Date(tsMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function windowPriorityScore(windowId: string, windowLabel: string): number {
  const combined = `${windowId} ${windowLabel}`.toLowerCase();
  if (/周|week|7d|7天/.test(combined)) return 100;
  if (/月|month|30d|30天/.test(combined)) return 95;
  if (/套餐|资源包|plan|pack|org|addon|credit/.test(combined)) return 85;
  if (/日|day|24h/.test(combined)) return 70;
  if (/5小时|5h|primary/.test(combined)) return 50;
  return 40;
}

function isRefillTransition(prev: QuotaHistorySample, curr: QuotaHistorySample): boolean {
  const rise = curr.remainingPercent - prev.remainingPercent;
  if (rise <= 0) return false;
  if (rise >= REFILL_JUMP_THRESHOLD) return true;
  if (prev.resetAt && curr.resetAt && prev.resetAt !== curr.resetAt) {
    const prevReset = Date.parse(prev.resetAt);
    const currReset = Date.parse(curr.resetAt);
    if (Number.isFinite(prevReset) && Number.isFinite(currReset) && currReset - prevReset >= RESET_ADVANCE_THRESHOLD_MS) {
      return true;
    }
  }
  return false;
}

function downsampleCurve(samples: readonly QuotaHistorySample[], maxPoints: number): QuotaHistorySample[] {
  if (samples.length <= maxPoints) return [...samples];
  const result: QuotaHistorySample[] = [];
  const step = (samples.length - 1) / (maxPoints - 1);
  let lastAddedIdx = -1;

  for (let i = 0; i < maxPoints; i++) {
    const idx = i === maxPoints - 1 ? samples.length - 1 : Math.round(i * step);
    if (idx === lastAddedIdx) continue;
    // Preserve sharp jumps (refills/drops) inside skipped intervals so step curves stay faithful.
    if (lastAddedIdx >= 0 && idx - lastAddedIdx > 1) {
      let sharpestIdx = -1;
      let sharpestDelta = 0;
      for (let k = lastAddedIdx + 1; k < idx; k++) {
        const delta = Math.abs(samples[k]!.remainingPercent - samples[k - 1]!.remainingPercent);
        if (delta > sharpestDelta) {
          sharpestDelta = delta;
          sharpestIdx = k;
        }
      }
      if (sharpestIdx !== -1 && sharpestDelta >= REFILL_JUMP_THRESHOLD) {
        result.push(samples[sharpestIdx - 1]!);
        result.push(samples[sharpestIdx]!);
      }
    }
    result.push(samples[idx]!);
    lastAddedIdx = idx;
  }
  return result;
}

/**
 * Append-only local JSONL store for subscription quota snapshots (`~/.pi/studio/quota-history.jsonl`).
 * Stores only anonymized provider/window labels, timestamps, and remaining percentages (zero credentials).
 */
export class QuotaHistoryStore {
  private readonly filePath: string | null;
  private loaded = false;
  private records: StoredQuotaRecord[] = [];
  private lastByKey = new Map<string, StoredQuotaRecord>();

  constructor(stateDir?: string) {
    this.filePath = stateDir ? join(stateDir, "quota-history.jsonl") : null;
  }

  private ensureLoaded(nowMs = Date.now()): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.filePath || !existsSync(this.filePath)) return;

    const cutoff = nowMs - RETENTION_MS;
    let raw = "";
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch {
      return;
    }

    const parsed: StoredQuotaRecord[] = [];
    let droppedOld = false;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const obj = JSON.parse(line) as Partial<StoredQuotaRecord>;
        if (
          typeof obj.ts !== "number" ||
          !Number.isFinite(obj.ts) ||
          typeof obj.providerId !== "string" ||
          !obj.providerId ||
          typeof obj.windowId !== "string" ||
          !obj.windowId ||
          typeof obj.remainingPercent !== "number" ||
          !Number.isFinite(obj.remainingPercent)
        ) {
          continue;
        }
        if (obj.ts < cutoff) {
          droppedOld = true;
          continue;
        }
        const rec: StoredQuotaRecord = {
          ts: obj.ts,
          providerId: obj.providerId,
          label: typeof obj.label === "string" && obj.label ? obj.label : obj.providerId,
          ...(typeof obj.plan === "string" && obj.plan ? { plan: obj.plan } : {}),
          windowId: obj.windowId,
          windowLabel: typeof obj.windowLabel === "string" && obj.windowLabel ? obj.windowLabel : obj.windowId,
          remainingPercent: clampPercentTenth(obj.remainingPercent),
          ...(typeof obj.resetAt === "string" && obj.resetAt ? { resetAt: obj.resetAt } : {})
        };
        parsed.push(rec);
      } catch {
        // Ignore malformed lines cleanly.
      }
    }

    parsed.sort((a, b) => a.ts - b.ts);
    this.records = parsed;
    this.lastByKey.clear();
    for (const rec of parsed) {
      this.lastByKey.set(`${rec.providerId}\0${rec.windowId}`, rec);
    }

    if (droppedOld) {
      this.compactFile(nowMs);
    }
  }

  private compactFile(nowMs = Date.now()): void {
    if (!this.filePath) return;
    const cutoff = nowMs - RETENTION_MS;
    this.records = this.records.filter((r) => r.ts >= cutoff);
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      const body = this.records.map((r) => JSON.stringify(r)).join("\n") + (this.records.length > 0 ? "\n" : "");
      writeFileSync(tmpPath, body, { encoding: "utf8", mode: 0o600 });
      renameAtomicWithRetry(tmpPath, this.filePath);
    } catch {
      // Non-fatal; in-memory records remain intact.
    }
  }

  /**
   * Records fresh live quota windows from `ProviderQuotaManager`, deduplicating unchanged
   * values within the 30-minute heartbeat window.
   */
  recordLiveQuotas(entries: readonly ProviderQuotaEntry[], nowMs = Date.now()): number {
    this.ensureLoaded(nowMs);
    const toAppend: StoredQuotaRecord[] = [];

    for (const entry of entries) {
      if (entry.status !== "ok" || entry.windows.length === 0) continue;
      for (const win of entry.windows) {
        if (typeof win.remainingPercent !== "number" || !Number.isFinite(win.remainingPercent)) continue;
        const remainingPercent = clampPercentTenth(win.remainingPercent);
        const key = `${entry.providerId}\0${win.id}`;
        const prev = this.lastByKey.get(key);

        const changedPct = !prev || Math.abs(remainingPercent - prev.remainingPercent) >= 0.1;
        const changedReset = Boolean(prev && (win.resetAt || "") !== (prev.resetAt || ""));
        const heartbeatDue = !prev || nowMs - prev.ts >= HEARTBEAT_INTERVAL_MS;

        if (!changedPct && !changedReset && !heartbeatDue) {
          continue;
        }

        const rec: StoredQuotaRecord = {
          ts: nowMs,
          providerId: entry.providerId,
          label: entry.label || entry.providerId,
          ...(entry.plan ? { plan: entry.plan } : {}),
          windowId: win.id,
          windowLabel: win.label || win.id,
          remainingPercent,
          ...(win.resetAt ? { resetAt: win.resetAt } : {})
        };
        this.records.push(rec);
        this.lastByKey.set(key, rec);
        toAppend.push(rec);
      }
    }

    if (toAppend.length > 0 && this.filePath) {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true });
        const lines = toAppend.map((r) => JSON.stringify(r)).join("\n") + "\n";
        appendFileSync(this.filePath, lines, { encoding: "utf8", mode: 0o600 });
        try {
          if (statSync(this.filePath).size > COMPACT_SIZE_THRESHOLD_BYTES) {
            this.compactFile(nowMs);
          }
        } catch {
          // Optional compaction check.
        }
      } catch {
        // Non-fatal persistence failure.
      }
    }

    return toAppend.length;
  }

  hasAnyRecords(nowMs = Date.now()): boolean {
    this.ensureLoaded(nowMs);
    return this.records.length > 0;
  }

  /**
   * Computes remaining-% step curves, daily quota consumption, and refill (`回满`) counts
   * over the requested local calendar day range (7 or 30 days).
   */
  query(days: 7 | 30 = 7, nowMs = Date.now()): QuotaHistoryPayload {
    this.ensureLoaded(nowMs);
    const todayStart = startOfLocalDayMs(nowMs);
    const dayKeys: string[] = [];
    for (let offset = 0; offset < days; offset++) {
      dayKeys.push(localDateKey(todayStart - offset * 24 * 60 * 60 * 1000));
    }
    const todayKey = dayKeys[0]!;
    const dayKeySet = new Set(dayKeys);
    const rangeStartMs = todayStart - (days - 1) * 24 * 60 * 60 * 1000;

    // Group records by provider -> window.
    const byProvider = new Map<
      string,
      {
        label: string;
        plan?: string;
        windows: Map<string, { label: string; records: StoredQuotaRecord[] }>;
      }
    >();

    for (const rec of this.records) {
      if (rec.ts > nowMs + 60_000) continue;
      let prov = byProvider.get(rec.providerId);
      if (!prov) {
        prov = { label: rec.label, plan: rec.plan, windows: new Map() };
        byProvider.set(rec.providerId, prov);
      } else {
        prov.label = rec.label;
        if (rec.plan) prov.plan = rec.plan;
      }
      let win = prov.windows.get(rec.windowId);
      if (!win) {
        win = { label: rec.windowLabel, records: [] };
        prov.windows.set(rec.windowId, win);
      } else {
        win.label = rec.windowLabel;
      }
      win.records.push(rec);
    }

    const providers: QuotaHistoryProviderSeries[] = [];
    let totalSamplesInRange = 0;

    for (const [providerId, prov] of byProvider.entries()) {
      const windowSeries: QuotaHistoryWindowSeries[] = [];

      for (const [windowId, win] of prov.windows.entries()) {
        const recs = win.records;
        if (recs.length === 0) continue;

        // Keep at most one anchor sample right before rangeStartMs so first in-range transition is accurate.
        let anchorBefore: StoredQuotaRecord | null = null;
        const inRange: StoredQuotaRecord[] = [];
        for (const r of recs) {
          if (r.ts < rangeStartMs) {
            anchorBefore = r;
          } else {
            inRange.push(r);
          }
        }
        if (inRange.length === 0) continue;

        totalSamplesInRange += inRange.length;

        const dailyMap = new Map<string, { consumed: number; resets: number; samples: number }>();
        for (const dk of dayKeys) {
          dailyMap.set(dk, { consumed: 0, resets: 0, samples: 0 });
        }

        let prevSample: QuotaHistorySample | null = anchorBefore
          ? {
              ts: anchorBefore.ts,
              remainingPercent: anchorBefore.remainingPercent,
              ...(anchorBefore.resetAt ? { resetAt: anchorBefore.resetAt } : {})
            }
          : null;

        for (const r of inRange) {
          const dk = localDateKey(r.ts);
          const bucket = dailyMap.get(dk);
          const currSample: QuotaHistorySample = {
            ts: r.ts,
            remainingPercent: r.remainingPercent,
            ...(r.resetAt ? { resetAt: r.resetAt } : {})
          };
          if (bucket && dayKeySet.has(dk)) {
            bucket.samples += 1;
            if (prevSample) {
              const drop = prevSample.remainingPercent - currSample.remainingPercent;
              if (drop > 0) {
                bucket.consumed += drop;
              } else if (isRefillTransition(prevSample, currSample)) {
                bucket.resets += 1;
              }
            }
          }
          prevSample = currSample;
        }

        const daily: QuotaHistoryDailyBurn[] = dayKeys.map((dk) => {
          const b = dailyMap.get(dk)!;
          return {
            dateKey: dk,
            label: dk === todayKey ? "今天" : shortMonthDay(dk),
            consumedPercent: roundTenth(b.consumed),
            resetCount: b.resets,
            sampleCount: b.samples
          };
        });

        const todayConsumedPercent = daily[0]?.consumedPercent ?? 0;
        const periodConsumedPercent = roundTenth(daily.reduce((sum, d) => sum + d.consumedPercent, 0));
        const resetCount = daily.reduce((sum, d) => sum + d.resetCount, 0);
        const latest = inRange[inRange.length - 1]!;

        const rawCurve: QuotaHistorySample[] = inRange.map((r) => ({
          ts: r.ts,
          remainingPercent: r.remainingPercent,
          ...(r.resetAt ? { resetAt: r.resetAt } : {})
        }));
        if (anchorBefore) {
          rawCurve.unshift({
            ts: rangeStartMs,
            remainingPercent: anchorBefore.remainingPercent,
            ...(anchorBefore.resetAt ? { resetAt: anchorBefore.resetAt } : {})
          });
        }

        windowSeries.push({
          windowId,
          windowLabel: win.label,
          currentRemainingPercent: latest.remainingPercent,
          ...(latest.resetAt ? { resetAt: latest.resetAt } : {}),
          todayConsumedPercent,
          periodConsumedPercent,
          resetCount,
          daily,
          samples: downsampleCurve(rawCurve, MAX_CURVE_POINTS)
        });
      }

      if (windowSeries.length === 0) continue;

      windowSeries.sort((a, b) => {
        const pa = windowPriorityScore(a.windowId, a.windowLabel);
        const pb = windowPriorityScore(b.windowId, b.windowLabel);
        if (pb !== pa) return pb - pa;
        return b.periodConsumedPercent - a.periodConsumedPercent;
      });

      providers.push({
        providerId,
        label: prov.label,
        ...(prov.plan ? { plan: prov.plan } : {}),
        defaultWindowId: windowSeries[0]!.windowId,
        windows: windowSeries
      });
    }

    // Sort providers by highest default-window period burn so top 2 expanded cards are the most active.
    providers.sort((a, b) => {
      const aWin = a.windows[0];
      const bWin = b.windows[0];
      const diff = (bWin?.periodConsumedPercent ?? 0) - (aWin?.periodConsumedPercent ?? 0);
      if (Math.abs(diff) > 0.05) return diff;
      return a.label.localeCompare(b.label);
    });

    return {
      days,
      generatedAt: nowMs,
      providers,
      sampleCount: totalSamplesInRange
    };
  }
}
