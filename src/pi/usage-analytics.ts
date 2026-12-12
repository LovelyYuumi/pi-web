import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { REPLY_TIMING_ENTRY } from "../../extensions/reply-timing.mjs";
import type {
  UsageAnalyticsPayload,
  UsageAnalyticsRange,
  UsageHourlyBucket,
  UsageModelBreakdown,
  UsageProviderBreakdown,
  UsageTimelineBucket
} from "../shared/types.js";
import { addCacheUsage } from "../shared/execution.js";
import { resolveAgentDir } from "./discovery.js";
import { listEphemeralUsageFiles } from "./ephemeral-usage.js";

interface FollowUp {
  previousAt: number;
  group: "same" | "switched";
}

interface ParsedUsageEvent {
  followUp?: FollowUp;
  entryId?: string;
  tsMs: number;
  provider: string;
  modelId: string;
  modelName?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: number;
  decodeMs?: number;
  ttftMs?: number;
}

interface CachedAnalyticsFile {
  mtimeMs: number;
  size: number;
  events: ParsedUsageEvent[];
}

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  anthropic: "Anthropic",
  "google-ai-ultra": "Google AI Ultra",
  google: "Google Gemini",
  "antigravity-acp": "Antigravity ACP",
  "qoder-acp": "Qoder ACP",
  qoder: "Qoder",
  "qoder-cn": "Qoder CN",
  codex: "Codex",
  "github-copilot": "GitHub Copilot",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  "kimi-coding": "Kimi",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax CN",
  zai: "z.ai",
  "zai-coding-cn": "智谱 GLM",
  "qwen-token-plan-individual": "Qwen Token Plan",
  "qwen-token-plan-individual-cn": "Qwen Token Plan CN",
  qwen: "Qwen",
  xai: "xAI",
  groq: "Groq",
  "google-gemini-cli": "Gemini CLI",
  "google-vertex": "Google Vertex",
  "amazon-bedrock": "Amazon Bedrock",
  "azure-openai": "Azure OpenAI"
};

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

function nonNegNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function parseUsageFields(usage: unknown): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: number;
} {
  if (!usage || typeof usage !== "object") {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, cost: 0 };
  }
  const u = usage as Record<string, unknown>;
  const inputTokens = Math.round(nonNegNum(u.input));
  const outputTokens = Math.round(nonNegNum(u.output));
  const cacheReadTokens = Math.round(nonNegNum(u.cacheRead));
  const cacheWriteTokens = Math.round(nonNegNum(u.cacheWrite));
  const explicitTotal = Math.round(nonNegNum(u.totalTokens));
  const sum = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = explicitTotal > 0 ? explicitTotal : sum;
  const costObj = u.cost && typeof u.cost === "object" ? (u.cost as Record<string, unknown>) : undefined;
  const cost = nonNegNum(costObj?.total);
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, cost };
}

function resolveProviderBucket(provider: string, modelId: string): { id: string; label: string } {
  const low = provider.trim().toLowerCase();
  if (low === "magpie") {
    const slash = modelId.indexOf("/");
    if (slash > 0) {
      const upstream = modelId.slice(0, slash).trim().toLowerCase();
      const upstreamLabel = PROVIDER_DISPLAY_NAMES[upstream] ?? upstream;
      return {
        id: `magpie/${upstream}`,
        label: `Magpie · ${upstreamLabel}`
      };
    }
    return { id: "magpie", label: "Magpie" };
  }
  return {
    id: provider,
    label: PROVIDER_DISPLAY_NAMES[low] ?? provider
  };
}

function formatDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDayLabel(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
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

function parseSessionFile(filePath: string): ParsedUsageEvent[] {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    return [];
  }

  const timingByEntryId = new Map<string, { decodeMs?: number; ttftMs?: number; modelName?: string }>();
  // Compare only adjacent calls on a continuous parent chain. A fork,
  // compaction, gap or incomplete usage starts a new observation window.
  let tip: string | undefined;
  let last: {tsMs:number; provider:string; modelId:string} | undefined;
  const rawAssistants: Array<{
    followUp?: FollowUp;
    entryId?: string;
    tsMs: number;
    provider: string;
    modelId: string;
    usage: ReturnType<typeof parseUsageFields>;
  }> = [];

  // Zero-split line scan avoids allocating huge string arrays on multi-MB JSONL files.
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    let nl = text.indexOf("\n", pos);
    if (nl === -1) nl = len;
    const lineLen = nl - pos;
    const lineStart = pos;
    pos = nl + 1;
    if (lineLen < 20) continue;
    const line = text.slice(lineStart, lineStart + lineLen);
    const isAssistantHint = line.includes('"assistant"');
    const isTimingHint = line.includes(REPLY_TIMING_ENTRY);
    if (!isAssistantHint && !isTimingHint) {
      // Skip tool bodies, which may contain MB of text or image data.
      const header = /^\{"type":"([\w_-]+)","id":"([\w-]+)","parentId":"([\w-]+)"/.exec(line.slice(0,256));
      if (!header || header[3] !== tip || header[1] === "compaction" || header[1] === "branch_summary") last = undefined;
      tip = header?.[2];
      continue;
    }

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      last = undefined;
      continue;
    }
    if (!obj || typeof obj !== "object") { last = undefined; continue; }
    if (!tip || obj.parentId !== tip || obj.type === "compaction" || obj.type === "branch_summary") last = undefined;
    tip = typeof obj.id === "string" ? obj.id : undefined;

    if (isTimingHint && obj.type === "custom" && obj.customType === REPLY_TIMING_ENTRY) {
      const data = obj.data && typeof obj.data === "object" ? (obj.data as Record<string, unknown>) : undefined;
      if (!data || data.version !== 1 || typeof data.messageEntryId !== "string") continue;
      const llmMs = typeof data.llmMs === "number" && Number.isFinite(data.llmMs) && data.llmMs > 0 ? data.llmMs : undefined;
      const ttftMs =
        typeof data.ttftMs === "number" && Number.isFinite(data.ttftMs) && data.ttftMs >= 0 && (!llmMs || data.ttftMs <= llmMs)
          ? data.ttftMs
          : undefined;
      let decodeMs: number | undefined;
      if (llmMs !== undefined && llmMs >= 50) {
        // Match src/server/turn-aggregator.ts: fall back to llmMs when decode burst < 50ms.
        decodeMs = ttftMs !== undefined && llmMs - ttftMs >= 50 ? llmMs - ttftMs : llmMs;
      }
      const modelRec = data.model && typeof data.model === "object" ? (data.model as Record<string, unknown>) : undefined;
      const modelName = typeof modelRec?.name === "string" && modelRec.name.trim() ? modelRec.name.trim() : undefined;
      if (!timingByEntryId.has(data.messageEntryId)) {
        timingByEntryId.set(data.messageEntryId, { decodeMs, ttftMs, modelName });
      }
      continue;
    }

    if (isAssistantHint && obj.type === "message" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as Record<string, unknown>;
      if (msg.role !== "assistant") continue;
      const previous = last;
      last = undefined;
      if (typeof msg.provider !== "string" || !msg.provider.trim()) continue;
      const tsMs = parseTimestampMs(msg.timestamp) || parseTimestampMs(obj.timestamp);
      if (!tsMs) continue;
      const modelId = typeof msg.model === "string" && msg.model.trim() ? msg.model.trim() : "unknown";
      const usage = parseUsageFields(msg.usage);
      // Skip 0-token failed or aborted assistant stubs so they do not inflate calls or unmetered ACP counts.
      const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : "";
      if ((stopReason === "error" || stopReason === "aborted") && usage.totalTokens === 0) {
        continue;
      }
      let followUp: FollowUp | undefined;
      if (tip && modelId !== "unknown" && (stopReason === "stop" || stopReason === "toolUse") &&
          addCacheUsage(undefined,msg.usage)) {
        const provider = msg.provider.trim();
        if (previous && tsMs >= previous.tsMs && tsMs - previous.tsMs <= 300_000) {
          followUp = { previousAt: previous.tsMs,
            group: previous.provider === provider && previous.modelId === modelId ? "same" : "switched" };
        }
        last = {tsMs, provider, modelId};
      }
      rawAssistants.push({
        followUp,
        entryId: typeof obj.id === "string" ? obj.id : undefined,
        tsMs,
        provider: msg.provider.trim(),
        modelId,
        usage
      });
    }
  }

  return rawAssistants.map((item) => {
    const timing = item.entryId ? timingByEntryId.get(item.entryId) : undefined;
    return {
      followUp: item.followUp,
      entryId: item.entryId,
      tsMs: item.tsMs,
      provider: item.provider,
      modelId: item.modelId,
      modelName: timing?.modelName,
      ...item.usage,
      decodeMs: timing?.decodeMs,
      ttftMs: timing?.ttftMs
    };
  });
}

export function normalizeUsageRange(raw: string | null | undefined): UsageAnalyticsRange {
  switch ((raw || "").trim().toLowerCase()) {
    case "today":
      return "today";
    case "30d":
      return "30d";
    case "all":
      return "all";
    default:
      return "7d";
  }
}

/**
 * Incrementally scans local Pi native JSONL sessions to build rich token, cache, cost,
 * provider/model breakdown, and Decode TPS analytics without retaining any prompt text.
 */
const DISK_SCAN_TTL_MS = 10_000;
const QUERY_CACHE_TTL_MS = 15_000;

export class LocalUsageAnalyticsScanner {
  private readonly agentDirOverride?: string;
  private fileCache = new Map<string, CachedAnalyticsFile>();
  private lastDiskScanAt = 0;
  private lastDiskScanDir = "";
  private cacheVersion = 0;
  private queryCache = new Map<string, { payload: UsageAnalyticsPayload; cachedAt: number }>();

  constructor(agentDirOverride?: string) {
    this.agentDirOverride = agentDirOverride;
  }

  private refreshFileCache(sessionsDir: string, ephemeralFiles: string[], force: boolean): boolean {
    if (!force && this.lastDiskScanDir === sessionsDir && Date.now() - this.lastDiskScanAt < DISK_SCAN_TTL_MS) {
      return this.fileCache.size > 0 || existsSync(sessionsDir) || ephemeralFiles.length > 0;
    }
    const hasSessionsDir = existsSync(sessionsDir);
    if (!hasSessionsDir && ephemeralFiles.length === 0) {
      if (this.fileCache.size > 0) {
        this.fileCache.clear();
        this.cacheVersion += 1;
        this.queryCache.clear();
      }
      this.lastDiskScanDir = sessionsDir;
      this.lastDiskScanAt = Date.now();
      return false;
    }
    const files: string[] = [];
    if (hasSessionsDir) collectJsonlFiles(sessionsDir, files);
    files.push(...ephemeralFiles);
    const fileSet = new Set(files);
    let mutated = this.lastDiskScanDir !== sessionsDir;
    for (const cachedPath of this.fileCache.keys()) {
      if (!fileSet.has(cachedPath)) {
        this.fileCache.delete(cachedPath);
        mutated = true;
      }
    }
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
        cached = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          events: parseSessionFile(filePath)
        };
        this.fileCache.set(filePath, cached);
        mutated = true;
      }
    }
    if (mutated) {
      this.cacheVersion += 1;
      this.queryCache.clear();
    }
    this.lastDiskScanDir = sessionsDir;
    this.lastDiskScanAt = Date.now();
    return true;
  }

  query(range: UsageAnalyticsRange, now?: Date): UsageAnalyticsPayload {
    const forceDiskScan = now !== undefined;
    const effectiveNow = now ?? new Date();
    const agentDir = resolveAgentDir(this.agentDirOverride);
    const sessionsDir = join(agentDir, "sessions");
    const ephemeralFiles = listEphemeralUsageFiles(this.agentDirOverride);
    const granularity: "hour" | "day" = range === "today" ? "hour" : "day";

    const hasDir = this.refreshFileCache(sessionsDir, ephemeralFiles, forceDiskScan);
    const dayKey = formatDayKey(effectiveNow);
    const memoKey = !forceDiskScan ? `${sessionsDir}\0${range}\0${dayKey}\0${this.cacheVersion}` : "";
    if (memoKey) {
      const hit = this.queryCache.get(memoKey);
      if (hit && Date.now() - hit.cachedAt < QUERY_CACHE_TTL_MS) {
        return hit.payload;
      }
      if (hit) this.queryCache.delete(memoKey);
    }

    const nowMs = effectiveNow.getTime();
    const startOfToday = new Date(effectiveNow.getFullYear(), effectiveNow.getMonth(), effectiveNow.getDate()).getTime();
    let minTsMs = 0;
    if (range === "today") {
      minTsMs = startOfToday;
    } else if (range === "7d") {
      minTsMs = startOfToday - 6 * 24 * 60 * 60 * 1000;
    } else if (range === "30d") {
      minTsMs = startOfToday - 29 * 24 * 60 * 60 * 1000;
    }

    // Prepare timeline buckets upfront for fixed ranges so empty days/hours still plot cleanly.
    const timelineMap = new Map<string, UsageTimelineBucket>();
    if (range === "today") {
      for (let h = 0; h < 24; h += 1) {
        const key = `${String(h).padStart(2, "0")}:00`;
        timelineMap.set(key, {
          key,
          label: `${String(h).padStart(2, "0")}h`,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          calls: 0
        });
      }
    } else if (range === "7d" || range === "30d") {
      const days = range === "7d" ? 7 : 30;
      for (let i = days - 1; i >= 0; i -= 1) {
        const d = new Date(effectiveNow.getFullYear(), effectiveNow.getMonth(), effectiveNow.getDate() - i);
        const key = formatDayKey(d);
        timelineMap.set(key, {
          key,
          label: formatDayLabel(d),
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          calls: 0
        });
      }
    }

    const hourly: UsageHourlyBucket[] = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      tokens: 0,
      calls: 0
    }));

    if (!hasDir) {
      return {
        range,
        granularity,
        generatedAt: nowMs,
        summary: {
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          calls: 0,
          sessions: 0,
          totalCost: 0,
          timedCalls: 0,
          unmeteredCalls: 0
        },
        timeline: Array.from(timelineMap.values()),
        byProvider: [],
        byModel: [],
        hourly
      };
    }

    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let calls = 0;
    let totalCost = 0;
    let timedOutputTokens = 0;
    let timedDecodeMs = 0;
    let ttftSumMs = 0;
    let ttftCount = 0;
    let timedCalls = 0;
    let unmeteredCalls = 0;
    const activeSessions = new Set<string>();
    const seenForkedEntries = new Set<string>();

    const providerAcc = new Map<
      string,
      {
        id: string;
        label: string;
        totalTokens: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        calls: number;
        timedOutput: number;
        timedDecodeMs: number;
      }
    >();

    const emptyGroup = () => ({calls:0, inputTokens:0, cacheReadTokens:0, pricedCalls:0, estimatedCost:0,
      timedCalls:0, totalTtftMs:0});
    const followUps = {same:emptyGroup(), switched:emptyGroup()};
    const modelAcc = new Map<
      string,
      {
        key: string;
        provider: string;
        providerLabel: string;
        modelId: string;
        modelName: string;
        totalTokens: number;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        calls: number;
        sessions: Set<string>;
        cost: number;
        timedOutput: number;
        timedDecodeMs: number;
        ttftSumMs: number;
        ttftCount: number;
      }
    >();

    for (const [filePath, cached] of this.fileCache.entries()) {
      for (const ev of cached.events) {
        if (ev.tsMs < minTsMs || ev.tsMs > nowMs + 60_000) continue;

        // Deduplicate identical ancestor entries copied across forked session files.
        if (ev.entryId) {
          const dedupKey = `${ev.entryId}|${ev.tsMs}|${ev.provider}|${ev.modelId}|${ev.totalTokens}`;
          if (seenForkedEntries.has(dedupKey)) continue;
          seenForkedEntries.add(dedupKey);
        }

        const uncachedInput = ev.inputTokens + ev.cacheWriteTokens;
        if (ev.followUp && ev.followUp.previousAt >= minTsMs) {
          const group = followUps[ev.followUp.group];
          group.calls++;
          group.inputTokens += uncachedInput + ev.cacheReadTokens;
          group.cacheReadTokens += ev.cacheReadTokens;
          if (ev.cost > 0) {
            group.pricedCalls++;
            group.estimatedCost += ev.cost;
          }
          if (ev.ttftMs !== undefined) {
            group.timedCalls++;
            group.totalTtftMs += ev.ttftMs;
          }
        }

        activeSessions.add(filePath);
        calls += 1;
        totalTokens += ev.totalTokens;
        inputTokens += ev.inputTokens;
        outputTokens += ev.outputTokens;
        cacheReadTokens += ev.cacheReadTokens;
        cacheWriteTokens += ev.cacheWriteTokens;
        totalCost += ev.cost;
        if (ev.totalTokens === 0) {
          unmeteredCalls += 1;
        }

        const hasValidTps = ev.outputTokens > 0 && typeof ev.decodeMs === "number" && ev.decodeMs >= 50;
        if (hasValidTps) {
          timedOutputTokens += ev.outputTokens;
          timedDecodeMs += ev.decodeMs!;
          timedCalls += 1;
        }
        if (typeof ev.ttftMs === "number" && ev.ttftMs >= 0) {
          ttftSumMs += ev.ttftMs;
          ttftCount += 1;
        }

        const d = new Date(ev.tsMs);
        const hr = hourly[d.getHours()];
        if (hr) {
          hr.tokens += ev.totalTokens;
          hr.calls += 1;
        }

        const bucketKey = range === "today" ? `${String(d.getHours()).padStart(2, "0")}:00` : formatDayKey(d);
        let bucket = timelineMap.get(bucketKey);
        if (!bucket) {
          bucket = {
            key: bucketKey,
            label: formatDayLabel(d),
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            calls: 0
          };
          timelineMap.set(bucketKey, bucket);
        }
        bucket.inputTokens += uncachedInput;
        bucket.cacheReadTokens += ev.cacheReadTokens;
        bucket.outputTokens += ev.outputTokens;
        bucket.totalTokens += ev.totalTokens;
        bucket.calls += 1;

        const provBucket = resolveProviderBucket(ev.provider, ev.modelId);
        let pRow = providerAcc.get(provBucket.id);
        if (!pRow) {
          pRow = {
            id: provBucket.id,
            label: provBucket.label,
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            calls: 0,
            timedOutput: 0,
            timedDecodeMs: 0
          };
          providerAcc.set(provBucket.id, pRow);
        }
        pRow.totalTokens += ev.totalTokens;
        pRow.inputTokens += uncachedInput;
        pRow.outputTokens += ev.outputTokens;
        pRow.cacheReadTokens += ev.cacheReadTokens;
        pRow.calls += 1;
        if (hasValidTps) {
          pRow.timedOutput += ev.outputTokens;
          pRow.timedDecodeMs += ev.decodeMs!;
        }

        const mKey = `${ev.provider}/${ev.modelId}`;
        let mRow = modelAcc.get(mKey);
        if (!mRow) {
          mRow = {
            key: mKey,
            provider: provBucket.id,
            providerLabel: provBucket.label,
            modelId: ev.modelId,
            modelName: readableModelTitle(ev.modelId, ev.modelName),
            totalTokens: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            calls: 0,
            sessions: new Set<string>(),
            cost: 0,
            timedOutput: 0,
            timedDecodeMs: 0,
            ttftSumMs: 0,
            ttftCount: 0
          };
          modelAcc.set(mKey, mRow);
        } else if (ev.modelName && mRow.modelName === readableModelTitle(ev.modelId)) {
          mRow.modelName = readableModelTitle(ev.modelId, ev.modelName);
        }
        mRow.totalTokens += ev.totalTokens;
        mRow.inputTokens += uncachedInput;
        mRow.outputTokens += ev.outputTokens;
        mRow.cacheReadTokens += ev.cacheReadTokens;
        mRow.calls += 1;
        mRow.sessions.add(filePath);
        mRow.cost += ev.cost;
        if (hasValidTps) {
          mRow.timedOutput += ev.outputTokens;
          mRow.timedDecodeMs += ev.decodeMs!;
        }
        if (typeof ev.ttftMs === "number" && ev.ttftMs >= 0) {
          mRow.ttftSumMs += ev.ttftMs;
          mRow.ttftCount += 1;
        }
      }
    }

    const timeline = Array.from(timelineMap.values())
      .sort((a, b) => a.key.localeCompare(b.key))
      .slice(-60);

    const byProvider: UsageProviderBreakdown[] = Array.from(providerAcc.values())
      .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls)
      .map((p) => ({
        id: p.id,
        label: p.label,
        totalTokens: p.totalTokens,
        inputTokens: p.inputTokens,
        outputTokens: p.outputTokens,
        cacheReadTokens: p.cacheReadTokens,
        calls: p.calls,
        sharePercent:
          totalTokens > 0
            ? Math.round((p.totalTokens / totalTokens) * 1000) / 10
            : calls > 0
              ? Math.round((p.calls / calls) * 1000) / 10
              : 0,
        ...(p.timedOutput > 0 && p.timedDecodeMs > 0
          ? { avgTps: Math.round((p.timedOutput / (p.timedDecodeMs / 1000)) * 10) / 10 }
          : {})
      }));

    const byModel: UsageModelBreakdown[] = Array.from(modelAcc.values())
      .sort((a, b) => b.totalTokens - a.totalTokens || b.calls - a.calls)
      .slice(0, 30)
      .map((m) => {
        const cacheBase = m.inputTokens + m.cacheReadTokens;
        return {
          key: m.key,
          provider: m.provider,
          providerLabel: m.providerLabel,
          modelId: m.modelId,
          modelName: m.modelName,
          totalTokens: m.totalTokens,
          inputTokens: m.inputTokens,
          outputTokens: m.outputTokens,
          cacheReadTokens: m.cacheReadTokens,
          ...(cacheBase > 0 ? { cacheHitRate: Math.round((m.cacheReadTokens / cacheBase) * 1000) / 10 } : {}),
          calls: m.calls,
          sessions: m.sessions.size,
          cost: Math.round(m.cost * 10_000) / 10_000,
          ...(m.timedOutput > 0 && m.timedDecodeMs > 0
            ? { avgTps: Math.round((m.timedOutput / (m.timedDecodeMs / 1000)) * 10) / 10 }
            : {}),
          ...(m.ttftCount > 0 ? { avgTtftMs: Math.round(m.ttftSumMs / m.ttftCount) } : {})
        };
      });

    const totalCacheBase = inputTokens + cacheReadTokens + cacheWriteTokens;
    const payload: UsageAnalyticsPayload = {
      ...(followUps.same.calls || followUps.switched.calls ? {followUps} : {}),
      range,
      granularity,
      generatedAt: nowMs,
      summary: {
        totalTokens,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        ...(totalCacheBase > 0 ? { cacheHitRate: Math.round((cacheReadTokens / totalCacheBase) * 1000) / 10 } : {}),
        calls,
        sessions: activeSessions.size,
        totalCost: Math.round(totalCost * 10_000) / 10_000,
        ...(timedOutputTokens > 0 && timedDecodeMs > 0
          ? { avgTps: Math.round((timedOutputTokens / (timedDecodeMs / 1000)) * 10) / 10 }
          : {}),
        ...(ttftCount > 0 ? { avgTtftMs: Math.round(ttftSumMs / ttftCount) } : {}),
        timedCalls,
        unmeteredCalls
      },
      timeline,
      byProvider,
      byModel,
      hourly
    };
    if (memoKey) {
      if (this.queryCache.size >= 16) {
        const oldest = this.queryCache.keys().next().value;
        if (oldest !== undefined) this.queryCache.delete(oldest);
      }
      this.queryCache.set(memoKey, { payload, cachedAt: Date.now() });
    }
    return payload;
  }
}
