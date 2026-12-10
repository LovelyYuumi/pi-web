import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ProviderLocalUsageSummary } from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";

interface CachedFileRecord {
  mtimeMs: number;
  size: number;
  entries: Array<{
    tsMs: number;
    provider: string;
    totalTokens: number;
  }>;
}

function collectJsonlFiles(dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      collectJsonlFiles(full, out);
    } else if (e.isFile() && e.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e12 ? raw : raw * 1000;
  }
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

function extractTotalTokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as Record<string, unknown>;
  const explicitTotal = typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens) ? u.totalTokens : 0;
  if (explicitTotal > 0) return Math.round(explicitTotal);
  const sum = ["input", "output", "cacheRead", "cacheWrite"].reduce((acc, k) => {
    const v = u[k];
    return acc + (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  }, 0);
  return Math.round(sum);
}

/**
 * Incrementally scans `<agentDir>/sessions/*.jsonl` for per-provider today & 7-day token usage.
 * Keeps no prompt or message text in memory; caches unchanged files by mtime & size.
 */
const SCAN_RESULT_TTL_MS = 3000;

export class LocalPiUsageScanner {
  private readonly agentDirOverride?: string;
  private fileCache = new Map<string, CachedFileRecord>();
  private lastScanAt = 0;
  private lastResult: Map<string, ProviderLocalUsageSummary> | null = null;

  constructor(agentDirOverride?: string) {
    this.agentDirOverride = agentDirOverride;
  }

  scan(now?: Date): Map<string, ProviderLocalUsageSummary> {
    const useShortCache = now === undefined;
    const effectiveNow = now ?? new Date();
    if (useShortCache && this.lastResult && Date.now() - this.lastScanAt < SCAN_RESULT_TTL_MS) {
      const copy = new Map<string, ProviderLocalUsageSummary>();
      for (const [k, v] of this.lastResult) copy.set(k, { ...v });
      return copy;
    }

    const agentDir = resolveAgentDir(this.agentDirOverride);
    const sessionsDir = join(agentDir, "sessions");
    const result = new Map<string, ProviderLocalUsageSummary>();
    if (!existsSync(sessionsDir)) {
      this.fileCache.clear();
      if (useShortCache) {
        this.lastScanAt = Date.now();
        this.lastResult = result;
      }
      return result;
    }

    const files: string[] = [];
    collectJsonlFiles(sessionsDir, files);
    const fileSet = new Set(files);
    for (const cachedPath of this.fileCache.keys()) {
      if (!fileSet.has(cachedPath)) {
        this.fileCache.delete(cachedPath);
      }
    }

    const nowMs = effectiveNow.getTime();
    const startOfToday = new Date(effectiveNow.getFullYear(), effectiveNow.getMonth(), effectiveNow.getDate()).getTime();
    const sevenDaysAgo = nowMs - 7 * 24 * 60 * 60 * 1000;

    for (const filePath of files) {
      let st;
      try {
        st = statSync(filePath);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;

      let cached = this.fileCache.get(filePath);
      if (!cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size) {
        const parsedEntries: CachedFileRecord["entries"] = [];
        try {
          const text = readFileSync(filePath, "utf8");
          for (const line of text.split("\n")) {
            if (!line || !line.includes('"assistant"')) continue;
            let obj: Record<string, unknown>;
            try {
              obj = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (obj.type !== "message" || !obj.message || typeof obj.message !== "object") continue;
            const msg = obj.message as Record<string, unknown>;
            if (msg.role !== "assistant" || typeof msg.provider !== "string" || !msg.provider) continue;
            const totalTokens = extractTotalTokens(msg.usage);
            const tsMs = parseTimestampMs(msg.timestamp) || parseTimestampMs(obj.timestamp);
            if (!tsMs) continue;
            parsedEntries.push({
              tsMs,
              provider: msg.provider,
              totalTokens
            });
          }
        } catch {
          // Ignore unreadable file
        }
        cached = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          entries: parsedEntries
        };
        this.fileCache.set(filePath, cached);
      }

      for (const entry of cached.entries) {
        if (entry.tsMs < sevenDaysAgo || entry.tsMs > nowMs + 60_000) continue;
        const agg = result.get(entry.provider) ?? {
          todayTokens: 0,
          weekTokens: 0,
          todayTurns: 0,
          weekTurns: 0
        };
        agg.weekTokens += entry.totalTokens;
        agg.weekTurns += 1;
        if (entry.tsMs >= startOfToday) {
          agg.todayTokens += entry.totalTokens;
          agg.todayTurns += 1;
        }
        result.set(entry.provider, agg);
      }
    }

    if (useShortCache) {
      this.lastScanAt = Date.now();
      const snapshot = new Map<string, ProviderLocalUsageSummary>();
      for (const [k, v] of result) snapshot.set(k, { ...v });
      this.lastResult = snapshot;
    }
    return result;
  }
}
