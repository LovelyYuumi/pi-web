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
const REFILL_JUMP_THRESHOLD = 10;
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

const RESET_DRIFT_MS = 120_000;
const MIDNIGHT_TOLERANCE_MS = 2 * 60 * 60_000;

function resetMs(value?: string): number | undefined {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

function unassignableDrop(from: number, to: number): boolean {
  const today = startOfLocalDayMs(to);
  if (from >= today) return false;
  const boundary = new Date(from);
  boundary.setHours(24, 0, 0, 0);
  return boundary.getTime() < today ||
    (today - from > MIDNIGHT_TOLERANCE_MS && to - today > MIDNIGHT_TOLERANCE_MS);
}

interface Cycle {
  reset?: number;
  last: StoredQuotaRecord;
}

interface DailyBucket {
  parts: Map<Cycle, number>;
  unassigned: number;
  resets: number;
  samples: number;
}

// Two quota sources can briefly alternate between different active cycles.
// A returning cycle must compare against its own last reading.
function summarizeWindow(records: StoredQuotaRecord[], dayKeys: string[], start: number) {
  const days = new Map<string, DailyBucket>();
  for (const day of dayKeys) days.set(day, { parts: new Map(), unassigned: 0, resets: 0, samples: 0 });
  const cycles = new Map<number, Cycle>();
  const curve: QuotaHistorySample[] = [];
  let active: Cycle | undefined;
  const key = (reset: number) => Math.floor(reset / RESET_DRIFT_MS);
  for (const r of records) {
    const reset = resetMs(r.resetAt);
    if (active && (active.last.plan !== r.plan || active.last.windowLabel !== r.windowLabel)) {
      active = undefined;
      cycles.clear();
    }
    const expired = active?.reset !== undefined && active.reset <= r.ts;
    let cycle = active;
    if (reset !== undefined && cycle?.reset !== undefined && Math.abs(reset - cycle.reset) > RESET_DRIFT_MS) {
      const k = key(reset);
      cycle = [k, k - 1, k + 1].map(i => cycles.get(i)).find(c =>
        c?.reset !== undefined && c.reset > r.ts && Math.abs(c.reset - reset) <= RESET_DRIFT_MS);
    } else if (expired) {
      cycle = undefined;
    }
    const previous = cycle?.last;
    const changed = cycle !== active || !cycle;
    if (!cycle) cycle = { last: r };
    if (reset !== undefined && cycle.reset === undefined) {
      cycle.reset = reset;
      cycles.set(key(reset), cycle);
    }

    if (r.ts >= start) {
      const bucket = days.get(localDateKey(r.ts));
      if (bucket) {
        bucket.samples++;
        if (!bucket.parts.has(cycle)) bucket.parts.set(cycle, 0);
        if (previous) {
          const drop = previous.remainingPercent - r.remainingPercent;
          if (drop > 0) {
            if (unassignableDrop(previous.ts, r.ts)) bucket.unassigned += drop;
            else bucket.parts.set(cycle, bucket.parts.get(cycle)! + drop);
          } else if (-drop >= REFILL_JUMP_THRESHOLD) bucket.resets++;
        } else if (expired && active && r.remainingPercent - active.last.remainingPercent >= REFILL_JUMP_THRESHOLD) {
          bucket.resets++;
        }
      }
      if (!curve.length && previous && previous.ts < start && !unassignableDrop(previous.ts, r.ts)) {
        curve.push({ ts: start, remainingPercent: previous.remainingPercent, resetAt: previous.resetAt });
      }
      curve.push({ ts: r.ts, remainingPercent: r.remainingPercent, resetAt: r.resetAt,
        ...(changed && curve.length > 0 ? { breakBefore: true } : {}) });
    }
    cycle.last = r;
    active = cycle;
  }

  const daily: QuotaHistoryDailyBurn[] = dayKeys.map((dateKey, i) => {
    const b = days.get(dateKey)!;
    const parts = Array.from(b.parts.values(), roundTenth);
    return {
      dateKey, label: i === 0 ? "今天" : shortMonthDay(dateKey),
      consumedPercent: roundTenth(parts.reduce((sum, n) => sum + n, 0)),
      resetCount: b.resets, sampleCount: b.samples,
      ...(parts.length > 1 ? { parts } : {}),
      ...(b.unassigned > 0 ? { unassigned: roundTenth(b.unassigned) } : {})
    };
  });
  return { daily, curve };
}

function downsampleCurve(samples: readonly QuotaHistorySample[], maxPoints: number): QuotaHistorySample[] {
  if (samples.length <= maxPoints) return [...samples];
  const step = (samples.length - 1) / (maxPoints - 1);
  // Keep both sides of each discontinuity and never repeat an index.
  let next = 0;
  return samples.filter((sample, i) => {
    const scheduled = i === Math.round(next * step);
    if (scheduled) next++;
    const before = samples[i - 1];
    const after = samples[i + 1];
    return scheduled || !before || !after || sample.breakBefore || after.breakBefore ||
      Math.abs(sample.remainingPercent - before.remainingPercent) >= REFILL_JUMP_THRESHOLD ||
      Math.abs(after.remainingPercent - sample.remainingPercent) >= REFILL_JUMP_THRESHOLD;
  });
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
      if (entry.status !== "ok" || entry.stale || entry.windows.length === 0) continue;
      for (const win of entry.windows) {
        if (typeof win.remainingPercent !== "number" || !Number.isFinite(win.remainingPercent)) continue;
        if ((resetMs(win.resetAt) ?? Infinity) <= nowMs) continue;
        const remainingPercent = clampPercentTenth(win.remainingPercent);
        const key = `${entry.providerId}\0${win.id}`;
        const prev = this.lastByKey.get(key);

        const changedPct = !prev || remainingPercent !== prev.remainingPercent;
        const lastReset = resetMs(prev?.resetAt);
        const nextReset = resetMs(win.resetAt);
        const changedReset = lastReset === undefined || nextReset === undefined
          ? lastReset !== nextReset
          : lastReset <= nowMs || Math.abs(lastReset - nextReset) > RESET_DRIFT_MS;
        const changedPlan = prev && (entry.plan !== prev.plan || (win.label || win.id) !== prev.windowLabel);
        const heartbeatDue = !prev || nowMs - prev.ts >= HEARTBEAT_INTERVAL_MS;

        if (!changedPct && !changedReset && !changedPlan && !heartbeatDue) {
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
   * Computes remaining-% step curves, daily quota consumption, and observed recovery counts
   * over the requested local calendar day range (7 or 30 days).
   */
  query(days: 7 | 30 = 7, nowMs = Date.now()): QuotaHistoryPayload {
    this.ensureLoaded(nowMs);
    const start = new Date(startOfLocalDayMs(nowMs));
    const dayKeys: string[] = [];
    for (let i = 0; i < days; i++) {
      if (i) start.setDate(start.getDate() - 1);
      dayKeys.push(localDateKey(start.getTime()));
    }
    const rangeStartMs = start.getTime();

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
      // Older versions appended expired fallback readings with a fresh timestamp.
      // Filter on read so existing history is corrected without rewriting it.
      if (rec.ts > nowMs || (resetMs(rec.resetAt) ?? Infinity) <= rec.ts) continue;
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

        const latest = recs[recs.length - 1]!;
        if (latest.ts < rangeStartMs) continue;
        const { daily, curve } = summarizeWindow(recs, dayKeys, rangeStartMs);
        totalSamplesInRange += daily.reduce((sum, d) => sum + d.sampleCount, 0);
        const todayConsumedPercent = daily[0]?.consumedPercent ?? 0;
        const periodConsumedPercent = roundTenth(daily.reduce((sum, d) => sum + d.consumedPercent, 0));
        const resetCount = daily.reduce((sum, d) => sum + d.resetCount, 0);
        windowSeries.push({
          windowId,
          windowLabel: win.label,
          currentRemainingPercent: latest.remainingPercent,
          ...(latest.resetAt ? { resetAt: latest.resetAt } : {}),
          todayConsumedPercent,
          periodConsumedPercent,
          resetCount,
          daily,
          samples: downsampleCurve(curve, MAX_CURVE_POINTS)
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
