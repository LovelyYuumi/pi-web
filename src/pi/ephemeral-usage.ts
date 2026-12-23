import crypto from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProviderAllowanceExhaustion } from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";

export type EphemeralUsageSource =
  | "subagent"
  | "btw"
  | "recap"
  | "init"
  | "title"
  | "memory"
  | "commit"
  | "review"
  | "automation"
  | "ephemeral";

const MAX_SEGMENT_BYTES = 16 * 1024 * 1024;
const MAX_RESET_DURATION_MINUTES = 365 * 1440;
const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);
const MAX_VALID_EPOCH_MS = Date.UTC(2100, 0, 1);
const RETENTION_MONTHS = 7;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const SEGMENT_FILE_RE = /^(\d{4})-(\d{2})(?:\.(\d+))?\.jsonl$/;
const GOOGLE_ULTRA_ALLOWANCE_RE =
  /monthly google ai ultra allowance reached|reached (?:your monthly|today's) .*?(?:allowance|limit)|rate limit exceeded(?: for model \S+)? (?:\([^)]*per (?:month|day)\))/i;
const RESETS_IN_RE = /resets in\s+(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?/i;

const recordedMessageObjects = new WeakSet<object>();
const lastPrunedByDir = new Map<string, number>();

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
    if (Number.isFinite(totalMinutes) && totalMinutes > 0 && totalMinutes <= MAX_RESET_DURATION_MINUTES) {
      const resetMs = tsMs + totalMinutes * 60_000;
      if (Number.isFinite(resetMs) && resetMs >= MIN_VALID_EPOCH_MS && resetMs <= MAX_VALID_EPOCH_MS) {
        const resetDate = new Date(resetMs);
        if (!Number.isNaN(resetDate.getTime())) {
          resetAt = resetDate.toISOString();
        }
      }
    }
  }
  return {
    detectedAt: tsMs,
    ...(resetAt ? { resetAt } : {})
  };
}

export function getEphemeralUsageDir(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "ephemeral-usage");
}

function getLegacyEphemeralUsagePath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "ephemeral-usage.jsonl");
}

function formatSegmentPrefix(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * Returns the active monthly ledger segment file path for `tsMs` (default: now).
 * Using append-only monthly segments avoids synchronous whole-file rewrites and
 * prevents cross-daemon rename races when multiple processes share an agent directory.
 */
export function getEphemeralUsagePath(agentDirOverride?: string, tsMs: number = Date.now()): string {
  const dir = getEphemeralUsageDir(agentDirOverride);
  const prefix = formatSegmentPrefix(tsMs);
  const basePath = join(dir, `${prefix}.jsonl`);
  try {
    if (!existsSync(basePath) || statSync(basePath).size < MAX_SEGMENT_BYTES) {
      return basePath;
    }
    for (let idx = 1; idx < 100; idx++) {
      const candidate = join(dir, `${prefix}.${idx}.jsonl`);
      if (!existsSync(candidate) || statSync(candidate).size < MAX_SEGMENT_BYTES) {
        return candidate;
      }
    }
  } catch {
    // Fall back to base segment path on stat errors.
  }
  return basePath;
}

/**
 * Lists all ephemeral usage JSONL ledger files (active monthly segments plus legacy single file if present).
 */
export function listEphemeralUsageFiles(agentDirOverride?: string): string[] {
  const out: string[] = [];
  const legacy = getLegacyEphemeralUsagePath(agentDirOverride);
  if (existsSync(legacy)) out.push(legacy);
  const dir = getEphemeralUsageDir(agentDirOverride);
  if (existsSync(dir)) {
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          out.push(join(dir, entry.name));
        }
      }
    } catch {
      // Ignore unreadable directory.
    }
  }
  return out;
}

function schedulePruneExpiredSegments(dir: string): void {
  const now = Date.now();
  const lastPruned = lastPrunedByDir.get(dir) ?? 0;
  if (now - lastPruned < PRUNE_INTERVAL_MS) return;
  lastPrunedByDir.set(dir, now);

  setImmediate(() => {
    try {
      const d = new Date();
      const currentMonthIndex = d.getUTCFullYear() * 12 + d.getUTCMonth();
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const m = SEGMENT_FILE_RE.exec(entry.name);
        if (!m) continue;
        const year = Number(m[1]);
        const month = Number(m[2]) - 1;
        const monthIndex = year * 12 + month;
        if (currentMonthIndex - monthIndex > RETENTION_MONTHS) {
          try {
            unlinkSync(join(dir, entry.name));
          } catch {
            // Ignore race if another daemon already removed the segment.
          }
        }
      }
    } catch {
      // Non-fatal background maintenance failure.
    }
  });
}

function safeNonNegative(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * Records token/cost/exhaustion metadata from a `--no-session` Pi assistant `message_end` event
 * into `<agent-dir>/pi-studio/ephemeral-usage/YYYY-MM.jsonl` using Pi's minimal message JSONL shape.
 * Zero prompt text, zero assistant content, zero raw provider diagnostics, and zero credentials are ever stored.
 */
export function recordEphemeralAssistantMessage(
  msg: Record<string, unknown>,
  options?: {
    agentDir?: string;
    source?: EphemeralUsageSource;
    runId?: string;
    fallbackProvider?: string;
    fallbackModelId?: string;
  }
): boolean {
  if (!msg || typeof msg !== "object") return false;
  if (recordedMessageObjects.has(msg)) return false;
  if (msg.role !== "assistant") return false;

  const provider =
    typeof msg.provider === "string" && msg.provider.trim()
      ? msg.provider.trim()
      : options?.fallbackProvider?.trim() || "";
  if (!provider) return false;

  const modelId =
    typeof msg.model === "string" && msg.model.trim()
      ? msg.model.trim()
      : options?.fallbackModelId?.trim() || "unknown";

  const usageRaw = msg.usage && typeof msg.usage === "object" ? (msg.usage as Record<string, unknown>) : undefined;
  const input = safeNonNegative(usageRaw?.input);
  const output = safeNonNegative(usageRaw?.output);
  const cacheRead = safeNonNegative(usageRaw?.cacheRead);
  const cacheWrite = safeNonNegative(usageRaw?.cacheWrite);
  const totalTokens = safeNonNegative(usageRaw?.totalTokens) || input + output + cacheRead + cacheWrite;
  const costObj = usageRaw?.cost && typeof usageRaw.cost === "object" ? (usageRaw.cost as Record<string, unknown>) : undefined;
  const costTotal = safeNonNegative(costObj?.total);
  const stopReason = typeof msg.stopReason === "string" ? msg.stopReason : "stop";
  const isError = stopReason === "error";

  const rawTs = typeof msg.timestamp === "number" ? msg.timestamp : NaN;
  const tsMs =
    Number.isFinite(rawTs) && rawTs >= MIN_VALID_EPOCH_MS && rawTs <= MAX_VALID_EPOCH_MS
      ? rawTs
      : Date.now();
  const tsDate = new Date(tsMs);
  const safeTsMs = Number.isNaN(tsDate.getTime()) ? Date.now() : tsMs;
  const isoTimestamp = new Date(safeTsMs).toISOString();

  // Parse Google AI Ultra exhaustion BEFORE writing and persist ONLY structured timestamps (never raw error text).
  const exhaustion =
    isError && provider === "google-ai-ultra"
      ? parseGoogleAiUltraExhaustion(msg.errorMessage, safeTsMs) ?? undefined
      : undefined;

  // Skip entries with zero tokens unless they carry structured quota exhaustion metadata.
  if (totalTokens <= 0 && !exhaustion) return false;

  const entry = {
    type: "message",
    id: `eph-${crypto.randomUUID().slice(0, 12)}`,
    timestamp: isoTimestamp,
    ephemeralSource: options?.source ?? "ephemeral",
    ...(options?.runId ? { runId: options.runId } : {}),
    message: {
      role: "assistant",
      provider,
      model: modelId,
      timestamp: safeTsMs,
      stopReason,
      ...(exhaustion ? { exhaustion } : {}),
      usage: {
        input,
        output,
        cacheRead,
        cacheWrite,
        totalTokens,
        ...(costTotal > 0 ? { cost: { total: costTotal } } : {})
      }
    }
  };

  recordedMessageObjects.add(msg);

  try {
    const filePath = getEphemeralUsagePath(options?.agentDir, safeTsMs);
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    schedulePruneExpiredSegments(dir);
    return true;
  } catch {
    return false;
  }
}
