import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type {
  ProviderAllowanceExhaustion,
  ProviderLocalModelUsage,
  ProviderLocalUsageSummary
} from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";

const REPLY_TIMING_ENTRY = "pi-studio:reply-timing";

interface CachedFileRecord {
  mtimeMs: number;
  size: number;
  entries: Array<{
    tsMs: number;
    provider: string;
    modelId: string;
    modelName?: string;
    totalTokens: number;
    isError: boolean;
    exhausted?: ProviderAllowanceExhaustion;
  }>;
}

function readableModelTitle(modelId: string, modelName?: string): string {
  const cleanName = modelName
    ?.trim()
    .replace(/\s*[·(]\s*(?:Qoder(?:\s*CN)?|Codex|Claude|Copilot|Gemini|OpenAI|Anthropic)\)?\s*$/i, "")
    .trim();
  if (cleanName) return cleanName;
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(slash + 1) : modelId;
}

function sortLocalModels(models: ProviderLocalModelUsage[]): ProviderLocalModelUsage[] {
  return models.sort((a, b) => {
    const bMax = Math.max(b.monthTokens ?? 0, b.weekTokens);
    const aMax = Math.max(a.monthTokens ?? 0, a.weekTokens);
    if (bMax !== aMax) return bMax - aMax;
    if (b.todayTokens !== a.todayTokens) return b.todayTokens - a.todayTokens;
    const bTurns = Math.max(b.monthTurns ?? 0, b.weekTurns);
    const aTurns = Math.max(a.monthTurns ?? 0, a.weekTurns);
    if (bTurns !== aTurns) return bTurns - aTurns;
    return a.modelName.localeCompare(b.modelName);
  });
}

const GOOGLE_ULTRA_ALLOWANCE_RE =
  /monthly google ai ultra allowance reached|reached (?:your monthly|today's) .*?(?:allowance|limit)|rate limit exceeded(?: for model \S+)? (?:\([^)]*per (?:month|day)\))/i;

const RESETS_IN_RE = /resets in\s+(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?/i;

/**
 * Parse Google AI Ultra 429 monthly/daily allowance exhaustion errors logged by Pi 1.9+
 * (`packages/ai/src/api/google-interactions-errors.ts`) and extract the reset timestamp if reported.
 */
export function parseGoogleAiUltraExhaustion(
  errorMessage: unknown,
  tsMs: number
): ProviderAllowanceExhaustion | null {
  if (typeof errorMessage !== "string" || !errorMessage.trim() || !Number.isFinite(tsMs) || tsMs <= 0) {
    return null;
  }
  if (!GOOGLE_ULTRA_ALLOWANCE_RE.test(errorMessage)) {
    return null;
  }
  let resetAt: string | undefined;
  const durMatch = RESETS_IN_RE.exec(errorMessage);
  if (durMatch) {
    const days = durMatch[1] ? Number(durMatch[1]) : 0;
    const hours = durMatch[2] ? Number(durMatch[2]) : 0;
    const mins = durMatch[3] ? Number(durMatch[3]) : 0;
    const totalMinutes = days * 1440 + hours * 60 + mins;
    if (Number.isFinite(totalMinutes) && totalMinutes > 0) {
      resetAt = new Date(tsMs + totalMinutes * 60_000).toISOString();
    }
  }
  return {
    detectedAt: tsMs,
    ...(resetAt ? { resetAt } : {})
  };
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
      for (const [k, v] of this.lastResult) {
        copy.set(k, {
          ...v,
          ...(v.byModel ? { byModel: v.byModel.map((m) => ({ ...m })) } : {}),
          ...(v.allowanceExhausted ? { allowanceExhausted: { ...v.allowanceExhausted } } : {})
        });
      }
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
    const startOfMonth = new Date(effectiveNow.getFullYear(), effectiveNow.getMonth(), 1).getTime();
    const sevenDaysAgo = nowMs - 7 * 24 * 60 * 60 * 1000;
    const minWindowMs = Math.min(sevenDaysAgo, startOfMonth);

    const latestSuccessByProvider = new Map<string, number>();
    const latestExhaustionByProvider = new Map<string, ProviderAllowanceExhaustion>();
    const modelAggByProvider = new Map<string, Map<string, ProviderLocalModelUsage>>();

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
          const modelNameByEntryId = new Map<string, string>();
          const rawAssistants: Array<{
            entryId?: string;
            tsMs: number;
            provider: string;
            modelId: string;
            totalTokens: number;
            isError: boolean;
            exhausted?: ProviderAllowanceExhaustion;
          }> = [];
          for (const line of text.split("\n")) {
            if (!line) continue;
            const isAssistantHint = line.includes('"assistant"');
            const isTimingHint = line.includes(REPLY_TIMING_ENTRY);
            if (!isAssistantHint && !isTimingHint) continue;
            let obj: Record<string, unknown>;
            try {
              obj = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (isTimingHint && obj.type === "custom" && obj.customType === REPLY_TIMING_ENTRY) {
              const data = obj.data && typeof obj.data === "object" ? (obj.data as Record<string, unknown>) : undefined;
              const entryId = typeof data?.messageEntryId === "string" ? data.messageEntryId : "";
              const modelRec =
                data?.model && typeof data.model === "object" ? (data.model as Record<string, unknown>) : undefined;
              const modelName = typeof modelRec?.name === "string" && modelRec.name.trim() ? modelRec.name.trim() : "";
              if (entryId && modelName && !modelNameByEntryId.has(entryId)) {
                modelNameByEntryId.set(entryId, modelName);
              }
              continue;
            }
            if (!isAssistantHint || obj.type !== "message" || !obj.message || typeof obj.message !== "object") continue;
            const msg = obj.message as Record<string, unknown>;
            if (msg.role !== "assistant" || typeof msg.provider !== "string" || !msg.provider) continue;
            const totalTokens = extractTotalTokens(msg.usage);
            const tsMs = parseTimestampMs(msg.timestamp) || parseTimestampMs(obj.timestamp);
            if (!tsMs) continue;
            const modelId = typeof msg.model === "string" && msg.model.trim() ? msg.model.trim() : "unknown";
            const isError = msg.stopReason === "error";
            const exhausted =
              isError && msg.provider === "google-ai-ultra"
                ? parseGoogleAiUltraExhaustion(msg.errorMessage, tsMs) ?? undefined
                : undefined;
            rawAssistants.push({
              entryId: typeof obj.id === "string" ? obj.id : undefined,
              tsMs,
              provider: msg.provider,
              modelId,
              totalTokens,
              isError,
              ...(exhausted ? { exhausted } : {})
            });
          }
          for (const raw of rawAssistants) {
            const modelName = raw.entryId ? modelNameByEntryId.get(raw.entryId) : undefined;
            parsedEntries.push({
              tsMs: raw.tsMs,
              provider: raw.provider,
              modelId: raw.modelId,
              ...(modelName ? { modelName } : {}),
              totalTokens: raw.totalTokens,
              isError: raw.isError,
              ...(raw.exhausted ? { exhausted: raw.exhausted } : {})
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
        if (entry.tsMs > nowMs + 60_000) continue;
        if (!entry.isError) {
          const prevOk = latestSuccessByProvider.get(entry.provider) ?? 0;
          if (entry.tsMs > prevOk) latestSuccessByProvider.set(entry.provider, entry.tsMs);
        } else if (entry.exhausted) {
          const prevEx = latestExhaustionByProvider.get(entry.provider);
          if (!prevEx || entry.exhausted.detectedAt > prevEx.detectedAt) {
            latestExhaustionByProvider.set(entry.provider, entry.exhausted);
          }
        }

        if (entry.tsMs < minWindowMs) continue;
        if (entry.isError && entry.totalTokens <= 0) continue;

        const agg = result.get(entry.provider) ?? {
          todayTokens: 0,
          weekTokens: 0,
          todayTurns: 0,
          weekTurns: 0,
          monthTokens: 0,
          monthTurns: 0
        };
        if (entry.tsMs >= startOfMonth) {
          agg.monthTokens = (agg.monthTokens ?? 0) + entry.totalTokens;
          agg.monthTurns = (agg.monthTurns ?? 0) + 1;
        }
        if (entry.tsMs >= sevenDaysAgo) {
          agg.weekTokens += entry.totalTokens;
          agg.weekTurns += 1;
        }
        if (entry.tsMs >= startOfToday) {
          agg.todayTokens += entry.totalTokens;
          agg.todayTurns += 1;
        }
        result.set(entry.provider, agg);

        let providerModels = modelAggByProvider.get(entry.provider);
        if (!providerModels) {
          providerModels = new Map<string, ProviderLocalModelUsage>();
          modelAggByProvider.set(entry.provider, providerModels);
        }
        const mKey = entry.modelId || "unknown";
        const fallbackTitle = readableModelTitle(mKey);
        const resolvedTitle = readableModelTitle(mKey, entry.modelName);
        let mAgg = providerModels.get(mKey);
        if (!mAgg) {
          mAgg = {
            modelId: mKey,
            modelName: resolvedTitle,
            todayTokens: 0,
            weekTokens: 0,
            todayTurns: 0,
            weekTurns: 0,
            monthTokens: 0,
            monthTurns: 0
          };
          providerModels.set(mKey, mAgg);
        } else if (entry.modelName && mAgg.modelName === fallbackTitle) {
          mAgg.modelName = resolvedTitle;
        }
        if (entry.tsMs >= startOfMonth) {
          mAgg.monthTokens = (mAgg.monthTokens ?? 0) + entry.totalTokens;
          mAgg.monthTurns = (mAgg.monthTurns ?? 0) + 1;
        }
        if (entry.tsMs >= sevenDaysAgo) {
          mAgg.weekTokens += entry.totalTokens;
          mAgg.weekTurns += 1;
        }
        if (entry.tsMs >= startOfToday) {
          mAgg.todayTokens += entry.totalTokens;
          mAgg.todayTurns += 1;
        }
      }
    }

    for (const [provider, providerModels] of modelAggByProvider) {
      const agg = result.get(provider);
      if (!agg || providerModels.size === 0) continue;
      agg.byModel = sortLocalModels(Array.from(providerModels.values()));
    }

    // Attach active allowance exhaustion only when no subsequent call succeeded and reset hasn't elapsed.
    for (const [provider, exhausted] of latestExhaustionByProvider) {
      const latestOk = latestSuccessByProvider.get(provider) ?? 0;
      if (latestOk > exhausted.detectedAt) continue;
      if (exhausted.resetAt) {
        const resetMs = Date.parse(exhausted.resetAt);
        if (Number.isFinite(resetMs) && resetMs <= nowMs) continue;
      } else if (exhausted.detectedAt < startOfMonth) {
        continue;
      }
      const agg = result.get(provider) ?? {
        todayTokens: 0,
        weekTokens: 0,
        todayTurns: 0,
        weekTurns: 0,
        monthTokens: 0,
        monthTurns: 0
      };
      agg.allowanceExhausted = exhausted;
      result.set(provider, agg);
    }

    if (useShortCache) {
      this.lastScanAt = Date.now();
      const snapshot = new Map<string, ProviderLocalUsageSummary>();
      for (const [k, v] of result) {
        snapshot.set(k, {
          ...v,
          ...(v.byModel ? { byModel: v.byModel.map((m) => ({ ...m })) } : {}),
          ...(v.allowanceExhausted ? { allowanceExhausted: { ...v.allowanceExhausted } } : {})
        });
      }
      this.lastResult = snapshot;
    }
    return result;
  }
}
