import crypto from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ProviderLocalModelUsage,
  ProviderLocalUsageSummary,
  ProviderQuotaEntry,
  ProviderQuotaHeaderBadge,
  ProviderQuotaResetCards,
  ProviderQuotasPayload,
  ProviderQuotaWindow,
  ProviderStatusInfo,
  QuotaHistoryPayload,
  SafeModelInfo
} from "../shared/types.js";
import { LocalPiUsageScanner } from "./local-usage.js";
import { QuotaHistoryStore } from "./quota-history.js";
import {
  httpsJsonRequest,
  type HttpJsonRequestOptions
} from "./net-proxy.js";
import type { ProviderAuthManager } from "./provider-auth.js";
import { QODER_PROVIDER } from "../../extensions/qoder/cli.mjs";
import { configuredMagpieUpstreamProviders, MAGPIE_PROVIDER_ID, readMagpieQuotas } from "./magpie.js";
import { readQoderQuota } from "./qoder-quota.js";

const LIVE_TTL_MS = 2 * 60_000;
const FAILURE_BACKOFF_MS = 5 * 60_000;
const STALE_FALLBACK_MAX_MS = 30 * 60_000;
const RESET_CARDS_TTL_MS = 6 * 3600_000;

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function toFiniteNumber(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const clean = val.trim().replace(/%$/, "");
    if (!clean) return undefined;
    const parsed = Number(clean);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function epochToIso(val: unknown): string | undefined {
  if (typeof val === "string" && val.trim()) {
    const num = Number(val);
    if (!Number.isFinite(num)) {
      const parsed = Date.parse(val);
      return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
    }
    val = num;
  }
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    const ms = val > 1e12 ? val : val * 1000;
    return new Date(ms).toISOString();
  }
  return undefined;
}

function windowDurationLabel(minutes?: number): string {
  if (!minutes || minutes <= 0) return "配额窗口";
  if (minutes >= 25 * 24 * 60) return "月额度";
  if (minutes >= 6 * 24 * 60) return "周额度";
  if (minutes >= 20 * 60) return "日额度";
  if (minutes >= 60) {
    const h = Math.round(minutes / 60);
    return `${h}小时额度`;
  }
  return `${minutes}分钟额度`;
}

function parseCodexCredits(rec: Record<string, unknown>): string | undefined {
  const credits =
    rec.credits && typeof rec.credits === "object" ? (rec.credits as Record<string, unknown>) : null;
  if (!credits) return undefined;
  if (credits.unlimited === true) return "Unlimited Credits";
  if (credits.has_credits) {
    const bal = toFiniteNumber(credits.balance);
    if (bal !== undefined && bal > 0) {
      return `Credits $${bal.toFixed(2)}`;
    }
  }
  return undefined;
}

export function normalizeCodexQuota(
  data: unknown,
  nowMs = Date.now()
): { plan?: string; balanceText?: string; windows: ProviderQuotaWindow[]; resetCardsHintCount?: number } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const rl =
    rec.rate_limit && typeof rec.rate_limit === "object"
      ? (rec.rate_limit as Record<string, unknown>)
      : rec.primary || rec.secondary
        ? rec
        : null;
  if (!rl) return null;

  const parseWin = (raw: unknown, idPrefix: string): ProviderQuotaWindow | null => {
    if (!raw || typeof raw !== "object") return null;
    const w = raw as Record<string, unknown>;
    const used = toFiniteNumber(w.used_percent);
    if (used === undefined) return null;
    const explicitMins = toFiniteNumber(w.window_minutes);
    const secs = toFiniteNumber(w.limit_window_seconds);
    const minutes =
      explicitMins && explicitMins > 0
        ? Math.round(explicitMins)
        : secs && secs > 0
          ? Math.round(secs / 60)
          : undefined;
    let resetAt = epochToIso(w.reset_at ?? w.resets_at);
    if (!resetAt) {
      const after = toFiniteNumber(w.reset_after_seconds);
      if (after !== undefined && after > 0) {
        resetAt = new Date(nowMs + after * 1000).toISOString();
      }
    }
    const clampedUsed = clampPercent(used);
    return {
      id: idPrefix,
      label: windowDurationLabel(minutes),
      remainingPercent: clampPercent(100 - clampedUsed),
      usedPercent: clampedUsed,
      resetAt,
      windowMinutes: minutes
    };
  };

  const windows: ProviderQuotaWindow[] = [];
  const p = parseWin(rl.primary_window ?? rl.primary, "codex-primary");
  const s = parseWin(rl.secondary_window ?? rl.secondary, "codex-secondary");
  if (p) windows.push(p);
  if (s) windows.push(s);
  if (windows.length === 0) return null;

  const resetCredits =
    rec.rate_limit_reset_credits && typeof rec.rate_limit_reset_credits === "object"
      ? (rec.rate_limit_reset_credits as Record<string, unknown>)
      : null;
  const availHint = resetCredits ? toFiniteNumber(resetCredits.available_count) : undefined;
  const resetCardsHintCount =
    availHint !== undefined && availHint >= 0 ? Math.floor(availHint) : undefined;

  return {
    plan: typeof rec.plan_type === "string" && rec.plan_type.trim() ? rec.plan_type.trim() : undefined,
    balanceText: parseCodexCredits(rec),
    windows,
    resetCardsHintCount
  };
}

export function normalizeCodexResetCards(
  data: unknown,
  nowMs = Date.now()
): ProviderQuotaResetCards | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  if (!Array.isArray(rec.credits)) return null;

  const epochs: number[] = [];
  for (const raw of rec.credits) {
    if (!raw || typeof raw !== "object") continue;
    const credit = raw as Record<string, unknown>;
    if (credit.status !== "available") continue;
    if (credit.is_supported_by_plan === false) continue;
    const rawExpires = typeof credit.expires_at === "string" ? credit.expires_at.trim() : "";
    if (!rawExpires) continue;
    const parsedMs = Date.parse(rawExpires);
    if (!Number.isFinite(parsedMs) || parsedMs <= nowMs) continue;
    epochs.push(parsedMs);
  }
  epochs.sort((a, b) => a - b);
  return {
    count: epochs.length,
    expiresAt: epochs.map((ms) => new Date(ms).toISOString())
  };
}

export function selectPrimaryQuotaWindow(
  providerId: string,
  windows: ProviderQuotaWindow[]
): ProviderQuotaWindow | undefined {
  const valid = windows.filter(
    (w) => typeof w.remainingPercent === "number" && Number.isFinite(w.remainingPercent)
  );
  if (valid.length === 0) return windows[0];

  const pickLowest = (arr: ProviderQuotaWindow[]): ProviderQuotaWindow =>
    arr.reduce((best, cur) =>
      (cur.remainingPercent ?? Infinity) < (best.remainingPercent ?? Infinity) ? cur : best
    );

  if (providerId === QODER_PROVIDER) {
    // Qoder buckets (plan, personal add-on, org pack) are additive pools, not simultaneous
    // rate-limit caps: prefer a pool with remaining Credits over an exhausted earlier tier.
    const available = valid.filter((w) => (w.remainingPercent ?? 0) > 0);
    if (available.length > 0) {
      return available.reduce((best, cur) =>
        (cur.remainingPercent ?? -1) > (best.remainingPercent ?? -1) ? cur : best
      );
    }
  }

  return pickLowest(valid);
}

function shortHeaderLabel(entry: ProviderQuotaEntry): string {
  if (entry.providerId === "google-ai-ultra") return "Google AI Ultra";
  if (entry.providerId === "openai-codex") return "Codex";
  if (entry.providerId === "openai") {
    return entry.label.toLowerCase().includes("codex") ? "Codex" : "OpenAI";
  }
  return entry.label;
}

function resolveCodexHome(override?: string): string {
  if (override) return override;
  const envHome = process.env.CODEX_HOME?.trim();
  if (envHome) return envHome;
  return path.join(os.homedir(), ".codex");
}

function decodeJwtClaimsUnsafe(token: string | undefined): Record<string, unknown> {
  if (!token) return {};
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return {};
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function isCodexCustomProvider(codexHome: string): boolean {
  const cfgPath = path.join(codexHome, "config.toml");
  if (!existsSync(cfgPath)) return false;
  try {
    const lines = readFileSync(cfgPath, "utf8").split("\n");
    for (const rawLine of lines) {
      const noComment = rawLine.replace(/#.*$/, "").trim();
      if (!noComment) continue;
      if (noComment.startsWith("[")) break;
      const m = /^model_provider\s*=\s*["']([^"']+)["']/.exec(noComment);
      if (m && m[1]) {
        return m[1].trim() !== "openai";
      }
    }
  } catch {
    // ignore malformed config.toml
  }
  return false;
}

export function readLocalCodexAuthContext(
  codexHome: string
): { accessToken: string; accountId?: string } | null {
  const authPath = path.join(codexHome, "auth.json");
  if (!existsSync(authPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const tokens =
      parsed.tokens && typeof parsed.tokens === "object"
        ? (parsed.tokens as Record<string, unknown>)
        : {};
    const pick = (...keys: string[]): string | undefined => {
      for (const src of [tokens, parsed]) {
        for (const k of keys) {
          const val = src[k];
          if (typeof val === "string" && val.trim()) return val.trim();
        }
      }
      return undefined;
    };

    const accessToken = pick("access_token", "accessToken");
    if (!accessToken) return null;

    const idToken = pick("id_token", "idToken");
    const accessClaims = decodeJwtClaimsUnsafe(accessToken);
    const idClaims = decodeJwtClaimsUnsafe(idToken);
    const accessAuth =
      accessClaims["https://api.openai.com/auth"] && typeof accessClaims["https://api.openai.com/auth"] === "object"
        ? (accessClaims["https://api.openai.com/auth"] as Record<string, unknown>)
        : undefined;
    const idAuth =
      idClaims["https://api.openai.com/auth"] && typeof idClaims["https://api.openai.com/auth"] === "object"
        ? (idClaims["https://api.openai.com/auth"] as Record<string, unknown>)
        : undefined;

    const rawAcct =
      pick("account_id", "accountId") ??
      accessAuth?.chatgpt_account_id ??
      accessClaims.chatgpt_account_id ??
      idAuth?.chatgpt_account_id ??
      idClaims.chatgpt_account_id;

    return {
      accessToken,
      accountId: typeof rawAcct === "string" && rawAcct.trim() ? rawAcct.trim() : undefined
    };
  } catch {
    return null;
  }
}

function collectCodexSessionFiles(dir: string, out: Array<{ file: string; mtimeMs: number }>): void {
  if (!existsSync(dir)) return;
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        collectCodexSessionFiles(full, out);
      } else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          out.push({ file: full, mtimeMs: statSync(full).mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

export function readLocalCodexSessionRateLimits(
  codexHome: string,
  nowMs = Date.now()
): { plan?: string; balanceText?: string; windows: ProviderQuotaWindow[] } | null {
  const sessDir = path.join(codexHome, "sessions");
  const files: Array<{ file: string; mtimeMs: number }> = [];
  collectCodexSessionFiles(sessDir, files);
  if (files.length === 0) return null;
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let reserveFallback: { plan?: string; balanceText?: string; windows: ProviderQuotaWindow[] } | null = null;
  for (const { file, mtimeMs: fileTime } of files.slice(0, 6)) {
    try {
      const lines = readFileSync(file, "utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line || !line.includes("rate_limits")) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          const payload =
            obj.payload && typeof obj.payload === "object"
              ? (obj.payload as Record<string, unknown>)
              : obj;
          const rl =
            payload.rate_limits && typeof payload.rate_limits === "object"
              ? (payload.rate_limits as Record<string, unknown>)
              : null;
          if (!rl) continue;
          const timestamp = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
          const norm = normalizeCodexQuota(rl, Number.isFinite(timestamp) ? timestamp : fileTime);
          if (!norm) continue;
          norm.windows = norm.windows.filter(w => !w.resetAt || Date.parse(w.resetAt) > nowMs);
          if (!norm.windows.length) continue;
          const limitName = typeof rl.limit_name === "string" ? rl.limit_name.trim().toLowerCase() : "";
          if (limitName === "gpt-reserve") {
            if (!reserveFallback) reserveFallback = norm;
            continue;
          }
          return norm;
        } catch {
          // ignore malformed jsonl line
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return reserveFallback;
}

export function normalizeKimiQuota(
  data: unknown,
  _nowMs = Date.now()
): { plan?: string; windows: ProviderQuotaWindow[] } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const windows: ProviderQuotaWindow[] = [];

  const parseSlot = (raw: unknown, id: string, label: string, defaultMins?: number): ProviderQuotaWindow | null => {
    if (!raw || typeof raw !== "object") return null;
    const slot = raw as Record<string, unknown>;
    const usedRatio = toFiniteNumber(slot.usedRatio);
    const limit = toFiniteNumber(slot.limit);
    const remaining = toFiniteNumber(slot.remaining);
    const used = toFiniteNumber(slot.used);
    let remPct: number | undefined;
    if (usedRatio !== undefined) {
      remPct = clampPercent((1 - usedRatio) * 100);
    } else if (limit && limit > 0) {
      if (remaining !== undefined) remPct = clampPercent((remaining / limit) * 100);
      else if (used !== undefined) remPct = clampPercent(((limit - used) / limit) * 100);
    }
    if (remPct === undefined) return null;
    const resetAt = epochToIso(slot.resetTime ?? slot.reset_at ?? slot.resetAt);
    return {
      id,
      label,
      remainingPercent: remPct,
      usedPercent: clampPercent(100 - remPct),
      resetAt,
      windowMinutes: defaultMins
    };
  };

  const pools = rec.usages && typeof rec.usages === "object" ? (rec.usages as Record<string, unknown>) : null;
  if (pools) {
    const w5h = parseSlot(pools.limit_5h, "kimi-5h", "5小时额度", 300);
    const wLong =
      parseSlot(pools.limit_7d, "kimi-7d", "周额度", 10080) ||
      parseSlot(pools.limit_month_total, "kimi-month", "月额度", 43200) ||
      parseSlot(pools.limit_month, "kimi-month", "月额度", 43200);
    if (w5h) windows.push(w5h);
    if (wLong) windows.push(wLong);
  }

  if (windows.length === 0 && Array.isArray(rec.limits)) {
    for (const item of rec.limits) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const w5 = parseSlot(obj.detail, `kimi-limit-${windows.length}`, "5小时额度", 300);
      if (w5) windows.push(w5);
    }
  }

  if (windows.length === 0 && rec.usage) {
    const sub = parseSlot(rec.usage, "kimi-sub", "周期额度");
    if (sub) windows.push(sub);
  }

  if (windows.length === 0) return null;
  const user = rec.user && typeof rec.user === "object" ? (rec.user as Record<string, unknown>) : undefined;
  const membership =
    user?.membership && typeof user.membership === "object"
      ? (user.membership as Record<string, unknown>)
      : undefined;
  return {
    plan: typeof membership?.level === "string" ? membership.level : undefined,
    windows
  };
}

export function normalizeMinimaxQuota(
  data: unknown,
  nowMs = Date.now()
): { plan?: string; windows: ProviderQuotaWindow[] } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const entries = Array.isArray(rec.model_remains)
    ? rec.model_remains.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    : [];
  if (entries.length === 0) return null;

  const isVideo = (item: Record<string, unknown>) =>
    String(item.model_name || "").toLowerCase().includes("video");
  const mainEntry =
    entries.find((e) => e.model_name === "general") || entries.find((e) => !isVideo(e));
  if (!mainEntry) return null;

  const windows: ProviderQuotaWindow[] = [];
  const specs = [
    {
      id: "minimax-5h",
      label: "5小时额度",
      prefix: "current_interval",
      endKey: "end_time",
      remainsKey: "remains_time",
      minutes: 300
    },
    {
      id: "minimax-weekly",
      label: "周额度",
      prefix: "current_weekly",
      endKey: "weekly_end_time",
      remainsKey: "weekly_remains_time",
      minutes: 10080
    }
  ];

  for (const s of specs) {
    const status = toFiniteNumber(mainEntry[`${s.prefix}_status`]);
    let usedPct: number | undefined;
    let detail: string | undefined;
    if (status === 3) {
      usedPct = 0;
      detail = "不限量";
    } else {
      const rem = toFiniteNumber(mainEntry[`${s.prefix}_remaining_percent`]);
      const used = toFiniteNumber(mainEntry[`${s.prefix}_used_percent`]);
      const totalPct = toFiniteNumber(mainEntry[`${s.prefix}_total_percent`]);
      const totalCnt = toFiniteNumber(mainEntry[`${s.prefix}_total_count`]);
      const leftCnt = toFiniteNumber(mainEntry[`${s.prefix}_usage_count`]);
      if (rem !== undefined) {
        usedPct = clampPercent(100 - rem);
      } else if (used !== undefined) {
        usedPct = clampPercent(totalPct && totalPct > 0 ? (used / totalPct) * 100 : used);
      } else if (totalCnt && totalCnt > 0 && leftCnt !== undefined) {
        const consumed = Math.max(0, totalCnt - leftCnt);
        usedPct = clampPercent((consumed / totalCnt) * 100);
        detail = `${Math.round(leftCnt)}/${Math.round(totalCnt)} 次`;
      }
    }
    if (usedPct === undefined) continue;
    let resetAt = epochToIso(mainEntry[s.endKey]);
    if (!resetAt) {
      const remainsMs = toFiniteNumber(mainEntry[s.remainsKey]);
      if (remainsMs && remainsMs > 0) {
        resetAt = new Date(nowMs + remainsMs).toISOString();
      }
    }
    windows.push({
      id: s.id,
      label: s.label,
      remainingPercent: clampPercent(100 - usedPct),
      usedPercent: usedPct,
      resetAt,
      windowMinutes: s.minutes,
      detail
    });
  }

  if (windows.length === 0) return null;
  return { plan: "Token Plan", windows };
}

export function normalizeZaiQuota(
  data: unknown
): { plan?: string; windows: ProviderQuotaWindow[] } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  if (rec.success !== true || Number(rec.code) !== 200) return null;
  const inner = rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : null;
  const limits = Array.isArray(inner?.limits) ? inner.limits : [];

  const multipliers: Record<number, number> = { 1: 1440, 3: 60, 5: 1, 6: 10080 };
  const windows: ProviderQuotaWindow[] = [];
  for (let i = 0; i < limits.length; i++) {
    const raw = limits[i];
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const type = String(item.type || "");
    if (type !== "TOKENS_LIMIT" && type !== "CREDIT_LIMIT" && type !== "TIME_LIMIT") continue;
    const unit = toFiniteNumber(item.unit);
    const num = toFiniteNumber(item.number);
    let usedPct = toFiniteNumber(item.percentage);
    const usage = toFiniteNumber(item.usage);
    const remaining = toFiniteNumber(item.remaining);
    const current = toFiniteNumber(item.currentValue);
    if (usage && usage > 0) {
      const used = remaining !== undefined ? Math.max(usage - remaining, current ?? 0) : current;
      if (used !== undefined) {
        usedPct = clampPercent((Math.max(0, Math.min(usage, used)) / usage) * 100);
      }
    }
    if (usedPct === undefined) continue;
    const clampedUsed = clampPercent(usedPct);
    const mins =
      type === "TIME_LIMIT" && unit === 5 && num === 1
        ? 30 * 24 * 60
        : unit && num && multipliers[unit]
          ? num * multipliers[unit]!
          : undefined;

    windows.push({
      id: `zai-${type.toLowerCase()}-${i}`,
      label: type === "TIME_LIMIT" ? "MCP / 月额度" : windowDurationLabel(mins),
      remainingPercent: clampPercent(100 - clampedUsed),
      usedPercent: clampedUsed,
      resetAt: epochToIso(item.nextResetTime),
      windowMinutes: mins
    });
  }

  if (windows.length === 0) return null;
  return {
    plan: typeof inner?.level === "string" ? inner.level : undefined,
    windows
  };
}

export function normalizeOpenRouterQuota(
  data: unknown
): { balanceText?: string; windows: ProviderQuotaWindow[] } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const inner = rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : rec;
  const limit = toFiniteNumber(inner.limit);
  const remaining = toFiniteNumber(inner.limit_remaining);
  const usage = toFiniteNumber(inner.usage);

  const windows: ProviderQuotaWindow[] = [];
  if (limit && limit > 0) {
    const remVal = remaining !== undefined ? remaining : usage !== undefined ? Math.max(0, limit - usage) : undefined;
    if (remVal !== undefined) {
      const remPct = clampPercent((remVal / limit) * 100);
      windows.push({
        id: "openrouter-limit",
        label: "额度上限",
        remainingPercent: remPct,
        usedPercent: clampPercent(100 - remPct),
        detail: `$${remVal.toFixed(2)} / $${limit.toFixed(2)}`
      });
    }
  }

  let balanceText: string | undefined;
  if (remaining !== undefined) {
    balanceText = `剩余 $${remaining.toFixed(2)}`;
  } else if (usage !== undefined) {
    balanceText = `已用 $${usage.toFixed(2)}`;
  }

  if (windows.length === 0 && !balanceText) return null;
  return { balanceText, windows };
}

export function normalizeDeepSeekQuota(
  data: unknown
): { balanceText?: string; windows: ProviderQuotaWindow[] } | null {
  if (!data || typeof data !== "object") return null;
  const rec = data as Record<string, unknown>;
  const infos = Array.isArray(rec.balance_infos)
    ? rec.balance_infos.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    : [];
  if (infos.length === 0) return null;

  const formatted = infos
    .map((info) => {
      const currency = String(info.currency || "CNY");
      const sym = currency === "USD" ? "$" : currency === "CNY" ? "¥" : `${currency} `;
      const total = toFiniteNumber(info.total_balance);
      return total !== undefined ? `${sym}${total.toFixed(2)}` : "";
    })
    .filter(Boolean);

  if (formatted.length === 0) return null;
  return {
    balanceText: `余额 ${formatted.join(" · ")}`,
    windows: []
  };
}

interface CacheSlot {
  entry: ProviderQuotaEntry;
  expiresAt: number;
  isError: boolean;
}

export interface ProviderQuotaManagerOptions {
  scanLocalUsage?: () => Promise<Map<string, ProviderLocalUsageSummary>>;
  piBin: string;
  agentDirOverride?: string;
  stateDir?: string;
  codexHomeOverride?: string;
  offline?: boolean;
  providerAuth: ProviderAuthManager;
  httpRequest?: (url: string, opts?: HttpJsonRequestOptions) => Promise<{ status: number; data: unknown; rawText: string }>;
  runQoderQuota?: typeof readQoderQuota;
  runMagpieQuota?: typeof readMagpieQuotas;
}

const LIVE_CAPABLE_PROVIDERS = new Set([
  QODER_PROVIDER,
  MAGPIE_PROVIDER_ID,
  "openai-codex",
  "openai",
  "kimi-coding",
  "minimax",
  "minimax-cn",
  "zai",
  "zai-coding-cn",
  "openrouter",
  "deepseek"
]);

interface ResetCardsCacheSlot {
  cards: ProviderQuotaResetCards;
  expiresAt: number;
}

function mergeLocalUsage(
  a?: ProviderLocalUsageSummary,
  b?: ProviderLocalUsageSummary
): ProviderLocalUsageSummary | undefined {
  if (!a) return b;
  if (!b) return a;
  const exhaustion =
    a.allowanceExhausted && b.allowanceExhausted
      ? a.allowanceExhausted.detectedAt >= b.allowanceExhausted.detectedAt
        ? a.allowanceExhausted
        : b.allowanceExhausted
      : a.allowanceExhausted ?? b.allowanceExhausted;
  const mergedModels = new Map<string, ProviderLocalModelUsage>();
  for (const list of [a.byModel, b.byModel]) {
    if (!list) continue;
    for (const item of list) {
      const existing = mergedModels.get(item.modelId);
      if (!existing) {
        mergedModels.set(item.modelId, { ...item });
      } else {
        existing.todayTokens += item.todayTokens;
        existing.weekTokens += item.weekTokens;
        existing.todayTurns += item.todayTurns;
        existing.weekTurns += item.weekTurns;
        if (existing.monthTokens !== undefined || item.monthTokens !== undefined) {
          existing.monthTokens = (existing.monthTokens ?? 0) + (item.monthTokens ?? 0);
        }
        if (existing.monthTurns !== undefined || item.monthTurns !== undefined) {
          existing.monthTurns = (existing.monthTurns ?? 0) + (item.monthTurns ?? 0);
        }
        if (existing.modelName === existing.modelId && item.modelName && item.modelName !== item.modelId) {
          existing.modelName = item.modelName;
        }
      }
    }
  }
  const byModel =
    mergedModels.size > 0
      ? Array.from(mergedModels.values()).sort((x, y) => {
          const yMax = Math.max(y.monthTokens ?? 0, y.weekTokens);
          const xMax = Math.max(x.monthTokens ?? 0, x.weekTokens);
          if (yMax !== xMax) return yMax - xMax;
          if (y.todayTokens !== x.todayTokens) return y.todayTokens - x.todayTokens;
          return y.weekTurns - x.weekTurns;
        })
      : undefined;
  return {
    todayTokens: a.todayTokens + b.todayTokens,
    weekTokens: a.weekTokens + b.weekTokens,
    todayTurns: a.todayTurns + b.todayTurns,
    weekTurns: a.weekTurns + b.weekTurns,
    ...(a.monthTokens !== undefined || b.monthTokens !== undefined
      ? { monthTokens: (a.monthTokens ?? 0) + (b.monthTokens ?? 0) }
      : {}),
    ...(a.monthTurns !== undefined || b.monthTurns !== undefined
      ? { monthTurns: (a.monthTurns ?? 0) + (b.monthTurns ?? 0) }
      : {}),
    ...(byModel ? { byModel } : {}),
    ...(exhaustion ? { allowanceExhausted: exhaustion } : {})
  };
}

export class ProviderQuotaManager {
  private readonly agentDirOverride?: string;
  private readonly codexHome: string;
  private readonly offline: boolean;
  private readonly providerAuth: ProviderAuthManager;
  private readonly httpRequest: NonNullable<ProviderQuotaManagerOptions["httpRequest"]>;
  private readonly runQoderQuota: typeof readQoderQuota;
  private readonly runMagpieQuota: typeof readMagpieQuotas;
  private readonly scanLocalUsage: () => Promise<Map<string, ProviderLocalUsageSummary>>;
  private readonly quotaHistory: QuotaHistoryStore;

  private cache = new Map<string, CacheSlot>();
  private resetCardsCache = new Map<string, ResetCardsCacheSlot>();
  private inFlight = new Map<string, Promise<ProviderQuotaEntry>>();
  private snapshotInFlight: Promise<ProviderQuotasPayload> | null = null;

  constructor(options: ProviderQuotaManagerOptions) {
    this.agentDirOverride = options.agentDirOverride;
    this.codexHome = resolveCodexHome(options.codexHomeOverride);
    this.offline = Boolean(options.offline);
    this.providerAuth = options.providerAuth;
    this.httpRequest = options.httpRequest ?? httpsJsonRequest;
    this.runQoderQuota = options.runQoderQuota ?? readQoderQuota;
    this.runMagpieQuota = options.runMagpieQuota ?? readMagpieQuotas;
    const scanner = new LocalPiUsageScanner(options.agentDirOverride);
    this.scanLocalUsage = options.scanLocalUsage ?? (async () => scanner.scan());
    this.quotaHistory = new QuotaHistoryStore(options.stateDir);
  }

  getQuotaHistory(days: 7 | 30 = 7): QuotaHistoryPayload {
    return this.quotaHistory.query(days);
  }

  hasQuotaHistory(): boolean {
    return this.quotaHistory.hasAnyRecords();
  }

  invalidateCache(): void {
    this.cache.clear();
    this.resetCardsCache.clear();
  }

  private tryLocalCodexFallback(reason?: string): Partial<ProviderQuotaEntry> | null {
    if (isCodexCustomProvider(this.codexHome)) return null;
    const local = readLocalCodexSessionRateLimits(this.codexHome);
    if (!local) return null;
    return {
      category: "live",
      status: "ok",
      stale: true,
      plan: local.plan,
      balanceText: local.balanceText,
      windows: local.windows,
      note: reason
        ? `使用本机 Codex 会话最新配额记录（实时刷新：${reason.slice(0, 60)}）`
        : "使用本机 Codex 会话最新配额记录"
    };
  }

  private async fetchCodexResetCards(
    token: string,
    accountId: string | undefined,
    forceRefresh: boolean,
    hintCount?: number
  ): Promise<ProviderQuotaResetCards | undefined> {
    const cacheKey = crypto
      .createHash("sha256")
      .update(accountId || token)
      .digest("hex");
    const now = Date.now();
    const cached = this.resetCardsCache.get(cacheKey);
    if (!forceRefresh && cached && cached.expiresAt > now) {
      return cached.cards;
    }

    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (accountId) headers["ChatGPT-Account-Id"] = accountId;

    try {
      const res = await this.httpRequest(
        "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
        {
          headers,
          timeoutMs: 6000,
          allowedHosts: ["chatgpt.com"]
        }
      );
      if (res.status === 200) {
        const cards = normalizeCodexResetCards(res.data, now);
        if (cards) {
          this.resetCardsCache.set(cacheKey, {
            cards,
            expiresAt: now + RESET_CARDS_TTL_MS
          });
          return cards;
        }
      }
    } catch {
      // Non-fatal: reset cards are supplemental and must never fail usage quota
    }

    if (cached) return cached.cards;
    if (hintCount !== undefined && hintCount > 0) {
      return { count: hintCount, expiresAt: [] };
    }
    return undefined;
  }

  private async fetchCodexQuotaFromCredentials(
    token: string,
    accountId: string | undefined,
    forceRefresh: boolean
  ): Promise<{
    resStatus: number;
    parsed: ReturnType<typeof normalizeCodexQuota>;
    resetCards?: ProviderQuotaResetCards;
  }> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (accountId) headers["ChatGPT-Account-Id"] = accountId;

    const res = await this.httpRequest("https://chatgpt.com/backend-api/wham/usage", {
      headers,
      timeoutMs: 8000,
      allowedHosts: ["chatgpt.com"]
    });
    if (res.status !== 200) {
      return { resStatus: res.status, parsed: null };
    }
    const parsed = normalizeCodexQuota(res.data);
    if (!parsed) {
      throw new Error("响应中缺少有效额度窗口");
    }
    const resetCards = await this.fetchCodexResetCards(
      token,
      accountId,
      forceRefresh,
      parsed.resetCardsHintCount
    );
    return { resStatus: res.status, parsed, resetCards };
  }

  private async fetchCodexLike(
    provider: ProviderStatusInfo,
    forceRefresh: boolean
  ): Promise<Partial<ProviderQuotaEntry>> {
    let token: string | null = null;
    let accountId: string | undefined;

    if (provider.authType === "codex_cli") {
      if (isCodexCustomProvider(this.codexHome)) {
        return {
          category: "local_only",
          status: "unsupported",
          note: "检测到 Codex CLI 使用了自定义 model_provider，已跳过官方配额查询"
        };
      }
      const ctx = readLocalCodexAuthContext(this.codexHome);
      if (ctx) {
        token = ctx.accessToken;
        accountId = ctx.accountId;
      } else {
        const localFallback = this.tryLocalCodexFallback();
        if (localFallback) return localFallback;
        return { category: "local_only", status: "unsupported", note: "未读取到本机 Codex CLI 登录凭据" };
      }
    } else {
      token = await this.providerAuth.resolveProviderBearerToken(provider.id);
      if (!token) {
        if (provider.id === "openai-codex" || (provider.id === "openai" && provider.authType === "oauth")) {
          const localFallback = this.tryLocalCodexFallback();
          if (localFallback) {
            return provider.id === "openai" ? { ...localFallback, label: "OpenAI (Codex)" } : localFallback;
          }
        }
        return { category: "local_only", status: "unsupported", note: "仅支持 OAuth 订阅凭据查询额度" };
      }
      const claims = decodeJwtClaimsUnsafe(token);
      const authClaim =
        claims["https://api.openai.com/auth"] && typeof claims["https://api.openai.com/auth"] === "object"
          ? (claims["https://api.openai.com/auth"] as Record<string, unknown>)
          : undefined;
      const rawAcct = authClaim?.chatgpt_account_id ?? claims.chatgpt_account_id;
      if (typeof rawAcct === "string" && rawAcct.trim()) {
        accountId = rawAcct.trim();
      }
    }

    try {
      const attempt = await this.fetchCodexQuotaFromCredentials(token, accountId, forceRefresh);

      if ((attempt.resStatus === 401 || attempt.resStatus === 403) && provider.id === "openai") {
        // Pi's `openai` Platform OAuth only carries `chatgpt.tokens.use.direct` without `wham/usage` scope.
        // Fall back seamlessly to local Codex CLI credentials (~/.codex/auth.json / sessions) when present.
        if (!isCodexCustomProvider(this.codexHome)) {
          const codexCtx = readLocalCodexAuthContext(this.codexHome);
          if (codexCtx) {
            try {
              const codexAttempt = await this.fetchCodexQuotaFromCredentials(
                codexCtx.accessToken,
                codexCtx.accountId,
                forceRefresh
              );
              if (codexAttempt.resStatus === 200 && codexAttempt.parsed) {
                return {
                  category: "live",
                  status: "ok",
                  label: "OpenAI (Codex)",
                  plan: codexAttempt.parsed.plan,
                  balanceText: codexAttempt.parsed.balanceText,
                  windows: codexAttempt.parsed.windows,
                  resetCards: codexAttempt.resetCards,
                  note: "通过本机 Codex CLI 订阅登录同步额度"
                };
              }
              throw new Error(`HTTP ${codexAttempt.resStatus}`);
            } catch (codexErr) {
              const msg = codexErr instanceof Error ? codexErr.message : String(codexErr);
              const localFallback = this.tryLocalCodexFallback(msg);
              if (localFallback) return { ...localFallback, label: "OpenAI (Codex)" };
              throw codexErr;
            }
          }
          const localFallback = this.tryLocalCodexFallback();
          if (localFallback) return { ...localFallback, label: "OpenAI (Codex)" };
        }
        return {
          category: "local_only",
          status: "unsupported",
          note: "Pi OpenAI OAuth 令牌暂未开放额度查询权限；登录本机 Codex CLI 后可自动关联 ChatGPT 订阅额度"
        };
      }
      if (attempt.resStatus !== 200 || !attempt.parsed) {
        throw new Error(`HTTP ${attempt.resStatus}`);
      }
      return {
        category: "live",
        status: "ok",
        plan: attempt.parsed.plan,
        balanceText: attempt.parsed.balanceText,
        windows: attempt.parsed.windows,
        resetCards: attempt.resetCards,
        note: provider.authType === "codex_cli" ? "读取自本机 Codex CLI 订阅登录" : undefined
      };
    } catch (err) {
      if (provider.id === "openai-codex") {
        const msg = err instanceof Error ? err.message : String(err);
        const localFallback = this.tryLocalCodexFallback(msg);
        if (localFallback) return localFallback;
      }
      throw err;
    }
  }

  private async fetchSingleLiveQuota(
    provider: ProviderStatusInfo,
    localUsage: ProviderLocalUsageSummary | undefined,
    forceRefresh = false
  ): Promise<ProviderQuotaEntry> {
    const now = Date.now();
    const baseEntry: ProviderQuotaEntry = {
      providerId: provider.id,
      label: provider.label,
      authType: provider.authType,
      category: "live",
      status: "unavailable",
      windows: [],
      localUsage
    };

    try {
      let partial: Partial<ProviderQuotaEntry> | null = null;

      if (provider.id === QODER_PROVIDER) {
        const quota = await this.runQoderQuota(this.agentDirOverride);
        if (!quota) throw new Error("暂无法读取 Qoder Credits");
        partial = { ...quota, status: "ok" };
      } else if (provider.id === "openai-codex" || provider.id === "openai") {
        if (provider.authType !== "oauth" && provider.authType !== "codex_cli") {
          return {
            ...baseEntry,
            category: "local_only",
            status: "unsupported",
            note: "API Key 模式按量计费无固定周期额度，已统计本机 Pi 用量"
          };
        }
        partial = await this.fetchCodexLike(provider, forceRefresh);
      } else if (provider.id === "kimi-coding") {
        const apiKey = await this.providerAuth.resolveProviderApiKey(provider.id);
        if (!apiKey) {
          return { ...baseEntry, category: "local_only", status: "unsupported", note: "未读取到 Kimi API Key" };
        }
        const res = await this.httpRequest("https://api.kimi.com/coding/v1/usages", {
          headers: { Authorization: `Bearer ${apiKey}` },
          allowedHosts: ["api.kimi.com"]
        });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const norm = normalizeKimiQuota(res.data, now);
        if (!norm) throw new Error("Kimi 用量响应解析失败");
        partial = { category: "live", status: "ok", plan: norm.plan, windows: norm.windows };
      } else if (provider.id === "minimax" || provider.id === "minimax-cn") {
        const apiKey = await this.providerAuth.resolveProviderApiKey(provider.id);
        if (!apiKey) {
          return { ...baseEntry, category: "local_only", status: "unsupported", note: "未读取到 MiniMax API Key" };
        }
        const hosts =
          provider.id === "minimax"
            ? ["https://api.minimax.io/v1/api/openplatform/coding_plan/remains", "https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains"]
            : ["https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains", "https://api.minimax.io/v1/api/openplatform/coding_plan/remains"];
        let norm: ReturnType<typeof normalizeMinimaxQuota> = null;
        for (const u of hosts) {
          const res = await this.httpRequest(u, {
            headers: { Authorization: `Bearer ${apiKey}` },
            allowedHosts: ["www.minimaxi.com", "api.minimax.io"]
          });
          if (res.status !== 200) continue;
          const baseResp =
            res.data && typeof res.data === "object"
              ? ((res.data as Record<string, unknown>).base_resp as Record<string, unknown> | undefined)
              : undefined;
          if (baseResp && Number(baseResp.status_code) === 1004) continue;
          norm = normalizeMinimaxQuota(res.data, now);
          if (norm) break;
        }
        if (!norm) throw new Error("MiniMax Coding Plan 额度不可用（非订阅 Key 或接口拒绝）");
        partial = { category: "live", status: "ok", plan: norm.plan, windows: norm.windows };
      } else if (provider.id === "zai" || provider.id === "zai-coding-cn") {
        const apiKey = await this.providerAuth.resolveProviderApiKey(provider.id);
        if (!apiKey) {
          return { ...baseEntry, category: "local_only", status: "unsupported", note: "未读取到 z.ai API Key" };
        }
        const url =
          provider.id === "zai-coding-cn"
            ? "https://open.bigmodel.cn/api/monitor/usage/quota/limit"
            : "https://api.z.ai/api/monitor/usage/quota/limit";
        const res = await this.httpRequest(url, {
          headers: { Authorization: `Bearer ${apiKey}` },
          allowedHosts: ["open.bigmodel.cn", "api.z.ai"]
        });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const norm = normalizeZaiQuota(res.data);
        if (!norm) throw new Error("z.ai 额度响应无效");
        partial = { category: "live", status: "ok", plan: norm.plan, windows: norm.windows };
      } else if (provider.id === "openrouter") {
        const apiKey = await this.providerAuth.resolveProviderApiKey(provider.id);
        if (!apiKey) {
          return { ...baseEntry, category: "local_only", status: "unsupported", note: "未读取到 OpenRouter API Key" };
        }
        const res = await this.httpRequest("https://openrouter.ai/api/v1/auth/key", {
          headers: { Authorization: `Bearer ${apiKey}` },
          allowedHosts: ["openrouter.ai"]
        });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const norm = normalizeOpenRouterQuota(res.data);
        if (!norm) throw new Error("OpenRouter 额度响应无效");
        partial = { category: "live", status: "ok", balanceText: norm.balanceText, windows: norm.windows };
      } else if (provider.id === "deepseek") {
        const apiKey = await this.providerAuth.resolveProviderApiKey(provider.id);
        if (!apiKey) {
          return { ...baseEntry, category: "local_only", status: "unsupported", note: "未读取到 DeepSeek API Key" };
        }
        const res = await this.httpRequest("https://api.deepseek.com/user/balance", {
          headers: { Authorization: `Bearer ${apiKey}` },
          allowedHosts: ["api.deepseek.com"]
        });
        if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
        const norm = normalizeDeepSeekQuota(res.data);
        if (!norm) throw new Error("DeepSeek 余额响应无效");
        partial = { category: "live", status: "ok", balanceText: norm.balanceText, windows: norm.windows };
      } else if (provider.id === MAGPIE_PROVIDER_ID) {
        const norm = await this.runMagpieQuota(this.agentDirOverride);
        if (!norm) {
          return {
            ...baseEntry,
            category: "local_only",
            status: "unsupported",
            note: "Magpie 暂无缓存额度数据，已统计本机 Pi 用量"
          };
        }
        partial = {
          category: "live",
          status: norm.windows.length || norm.balanceText ? "ok" : "unavailable",
          ...(norm.qoderQuotaMissing ? { qoderQuotaMissing: true } : {}),
          plan: norm.plan,
          balanceText: norm.balanceText,
          windows: norm.windows
        };
      }

      const merged: ProviderQuotaEntry = {
        ...baseEntry,
        ...partial,
        fetchedAt: now,
        stale: Boolean(partial?.stale),
        localUsage
      };
      const pcts = merged.windows
        .map((w) => w.remainingPercent)
        .filter((x): x is number => typeof x === "number" && Number.isFinite(x));
      if (pcts.length > 0) {
        merged.minRemainingPercent = Math.min(...pcts);
      }
      const primaryWin = selectPrimaryQuotaWindow(merged.providerId, merged.windows);
      if (primaryWin?.remainingPercent !== undefined) {
        merged.primaryRemainingPercent = primaryWin.remainingPercent;
        merged.primaryWindowLabel = primaryWin.label;
      }

      this.cache.set(provider.id, {
        entry: merged,
        expiresAt: now + LIVE_TTL_MS,
        isError: false
      });
      return merged;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const prev = this.cache.get(provider.id);
      if (
        prev &&
        !prev.isError &&
        prev.entry.status === "ok" &&
        prev.entry.fetchedAt &&
        now - prev.entry.fetchedAt <= STALE_FALLBACK_MAX_MS
      ) {
        const staleEntry: ProviderQuotaEntry = {
          ...prev.entry,
          stale: true,
          localUsage,
          note: `使用最近缓存（刷新失败：${msg.slice(0, 80)}）`
        };
        this.cache.set(provider.id, {
          entry: staleEntry,
          expiresAt: now + FAILURE_BACKOFF_MS,
          isError: true
        });
        return staleEntry;
      }

      const failedEntry: ProviderQuotaEntry = {
        ...baseEntry,
        status: "unavailable",
        fetchedAt: now,
        note: msg.slice(0, 140)
      };
      this.cache.set(provider.id, {
        entry: failedEntry,
        expiresAt: now + FAILURE_BACKOFF_MS,
        isError: true
      });
      return failedEntry;
    }
  }

  private async resolveProviderQuota(
    provider: ProviderStatusInfo,
    localUsage: ProviderLocalUsageSummary | undefined,
    forceRefresh: boolean
  ): Promise<ProviderQuotaEntry> {
    if (!LIVE_CAPABLE_PROVIDERS.has(provider.id)) {
      if (provider.id === "google-ai-ultra") {
        const exhausted = localUsage?.allowanceExhausted;
        const windows: ProviderQuotaWindow[] = exhausted
          ? [
              {
                id: "google-ai-ultra-monthly",
                label: "月度共享额度",
                remainingPercent: 0,
                usedPercent: 100,
                ...(exhausted.resetAt ? { resetAt: exhausted.resetAt } : {}),
                detail: "已达本月上限"
              }
            ]
          : [];
        return {
          providerId: provider.id,
          label: provider.label,
          authType: provider.authType,
          category: "local_only",
          status: exhausted ? "ok" : "unsupported",
          plan: "AI Ultra",
          windows,
          ...(exhausted ? { minRemainingPercent: 0, primaryRemainingPercent: 0, primaryWindowLabel: "月度共享额度" } : {}),
          localUsage,
          note: exhausted
            ? "已触达 Google AI Ultra 月度第三方应用额度上限，重置前可临时改用 Gemini API Key"
            : "Google AI Ultra 暂未开放剩余百分比查询接口，当前精确统计本机本月 Pi 用量（触达上限时自动显示重置倒计时）"
        };
      }
      return {
        providerId: provider.id,
        label: provider.label,
        authType: provider.authType,
        category: "local_only",
        status: "unsupported",
        windows: [],
        localUsage,
        note: "官方暂未开放通用额度查询接口，已统计本机 Pi 用量"
      };
    }

    if (this.offline) {
      const prev = this.cache.get(provider.id);
      if (prev && prev.entry.status === "ok") {
        return { ...prev.entry, stale: true, localUsage };
      }
      if (
        provider.id === "openai-codex" ||
        (provider.id === "openai" && provider.authType === "oauth")
      ) {
        const localFallback = this.tryLocalCodexFallback();
        if (localFallback && localFallback.windows) {
          const pcts = localFallback.windows
            .map((w) => w.remainingPercent)
            .filter((x): x is number => typeof x === "number" && Number.isFinite(x));
          const primaryWin = selectPrimaryQuotaWindow(provider.id, localFallback.windows);
          return {
            providerId: provider.id,
            label: provider.id === "openai" ? "OpenAI (Codex)" : provider.label,
            authType: provider.authType,
            category: "live",
            status: "ok",
            stale: true,
            plan: localFallback.plan,
            balanceText: localFallback.balanceText,
            windows: localFallback.windows,
            minRemainingPercent: pcts.length > 0 ? Math.min(...pcts) : undefined,
            primaryRemainingPercent: primaryWin?.remainingPercent,
            primaryWindowLabel: primaryWin?.label,
            localUsage,
            note: "离线模式（--offline）：使用本机 Codex 会话最新配额记录"
          };
        }
      }
      return {
        providerId: provider.id,
        label: provider.label,
        authType: provider.authType,
        category: "local_only",
        status: "offline",
        windows: [],
        localUsage,
        note: "离线模式（--offline）下仅统计本机 Pi 用量"
      };
    }

    const now = Date.now();
    const cached = this.cache.get(provider.id);
    if (!forceRefresh && cached && cached.expiresAt > now) {
      return { ...cached.entry, localUsage };
    }

    const existingFlight = this.inFlight.get(provider.id);
    if (existingFlight) {
      return existingFlight;
    }

    const work = this.fetchSingleLiveQuota(provider, localUsage, forceRefresh).finally(() => {
      if (this.inFlight.get(provider.id) === work) {
        this.inFlight.delete(provider.id);
      }
    });
    this.inFlight.set(provider.id, work);
    return work;
  }

  private async supplementMagpie(
    gateway: ProviderQuotaEntry,
    direct: ProviderQuotaEntry | undefined,
    models: SafeModelInfo[],
    forceRefresh: boolean
  ): Promise<ProviderQuotaEntry> {
    if (this.offline) return gateway;
    if (!gateway.qoderQuotaMissing) {
      if (gateway.windows.some(w => /^magpie-qoder-\d+-/.test(w.id))) return gateway;
      const runtimeQoder = models.some(m => m.provider === MAGPIE_PROVIDER_ID && m.id.startsWith("qoder/"));
      const gatewayDown = gateway.status !== "ok" || gateway.stale;
      if (!runtimeQoder && !(gatewayDown && configuredMagpieUpstreamProviders(this.agentDirOverride)?.has("qoder"))) {
        return gateway;
      }
      if (!gatewayDown && gateway.balanceText) return gateway;
    }

    // Neither interface certifies a shared account and organization. Keep this reading
    // outside Magpie's windows, local usage, quota history and model routing.
    const cli = direct ?? await this.resolveProviderQuota({
      id: QODER_PROVIDER, label: "Qoder", source: "builtin", status: "ready",
      modelCount: 0, supportsOAuth: false
    }, undefined, forceRefresh);
    const org = cli.windows.find(w => w.id === "qoder-orgResourcePackage");
    return {
      ...gateway,
      category: "live",
      status: gateway.windows.length || gateway.balanceText ? "ok" : "unavailable",
      qoderQuotaMissing: true,
      ...(org ? { qoderCliReference: { window: org, stale: !!cli.stale, fetchedAt: cli.fetchedAt } } : {})
    };
  }

  async getQuotas(
    availableModels: SafeModelInfo[],
    forceRefresh = false
  ): Promise<ProviderQuotasPayload> {
    if (!forceRefresh && this.snapshotInFlight) {
      return this.snapshotInFlight;
    }

    const work = (async (): Promise<ProviderQuotasPayload> => {
      const [providers, usageMap] = await Promise.all([
        this.providerAuth.listProviders(availableModels, false),
        this.scanLocalUsage()
      ]);
      const readyProviders = providers.filter((p) => p.status === "ready");
      const hasPiOpenAiOAuth = readyProviders.some(
        (p) => p.id === "openai" && p.authType === "oauth"
      );
      if (
        !readyProviders.some((p) => p.id === "openai-codex") &&
        !hasPiOpenAiOAuth &&
        !isCodexCustomProvider(this.codexHome) &&
        (readLocalCodexAuthContext(this.codexHome) || readLocalCodexSessionRateLimits(this.codexHome))
      ) {
        readyProviders.push({
          id: "openai-codex",
          label: "OpenAI Codex",
          source: "builtin",
          status: "ready",
          authType: "codex_cli",
          modelCount: 0,
          supportsOAuth: true
        });
      }
      const hasCodexInReady = readyProviders.some((q) => q.id === "openai-codex");
      const pending = readyProviders.map(p => {
        const baseUsage = usageMap.get(p.id);
        const mergedUsage =
          p.id === "openai" && p.authType === "oauth" && !hasCodexInReady
            ? mergeLocalUsage(baseUsage, usageMap.get("openai-codex"))
            : baseUsage;
        return this.resolveProviderQuota(p, mergedUsage, forceRefresh);
      });
      const gatewayIndex = readyProviders.findIndex(p => p.id === MAGPIE_PROVIDER_ID);
      const direct = pending[readyProviders.findIndex(p => p.id === QODER_PROVIDER)];
      const gateway = pending[gatewayIndex];
      if (gateway) {
        pending[gatewayIndex] = gateway.then(async entry =>
          this.supplementMagpie(entry, await direct, availableModels, forceRefresh)
        );
      }
      const entries = await Promise.all(pending);
      const reference = entries[gatewayIndex]?.qoderCliReference;

      let live = entries.filter((e) => e.category === "live");
      let localOnly = entries.filter((e) => e.category === "local_only");

      // Deduplicate if both openai-codex and openai resolved into Codex CLI live quota,
      // or fold redundant local_only openai into live openai-codex.
      const liveCodex = live.find((e) => e.providerId === "openai-codex");
      if (liveCodex) {
        const extraOpenAiLive = live.find((e) => e.providerId === "openai");
        if (extraOpenAiLive) {
          liveCodex.localUsage = mergeLocalUsage(liveCodex.localUsage, extraOpenAiLive.localUsage);
          live = live.filter((e) => e.providerId !== "openai");
        }
        const redundantOpenAiLocal = localOnly.find(
          (e) => e.providerId === "openai" && e.authType === "oauth"
        );
        if (redundantOpenAiLocal) {
          liveCodex.localUsage = mergeLocalUsage(liveCodex.localUsage, redundantOpenAiLocal.localUsage);
          localOnly = localOnly.filter((e) => e.providerId !== "openai");
        }
      }

      const rankPct = (e: ProviderQuotaEntry): number | undefined =>
        e.primaryRemainingPercent ?? e.minRemainingPercent;

      live.sort((a, b) => {
        const aPct = rankPct(a);
        const bPct = rankPct(b);
        if (aPct !== undefined && bPct !== undefined) return aPct - bPct;
        if (aPct !== undefined) return -1;
        if (bPct !== undefined) return 1;
        if (a.status === "ok" && b.status !== "ok") return -1;
        if (b.status === "ok" && a.status !== "ok") return 1;
        return a.label.localeCompare(b.label);
      });

      localOnly.sort((a, b) => {
        const aTok = a.localUsage?.weekTokens ?? 0;
        const bTok = b.localUsage?.weekTokens ?? 0;
        if (aTok !== bTok) return bTok - aTok;
        return a.label.localeCompare(b.label);
      });

      const headerBadges: ProviderQuotaHeaderBadge[] = [];

      for (const item of live) {
        if (reference && item.providerId === QODER_PROVIDER) continue;
        const pct = rankPct(item);
        if (pct !== undefined) {
          headerBadges.push({
            providerId: item.providerId,
            label: shortHeaderLabel(item),
            windowLabel: item.primaryWindowLabel || item.windows[0]?.label || "额度",
            remainingPercent: pct
          });
        }
      }

      if (reference && !reference.stale && reference.window.remainingPercent !== undefined) {
        headerBadges.push({
          providerId: QODER_PROVIDER,
          label: "Qoder CLI",
          windowLabel: reference.window.label,
          remainingPercent: reference.window.remainingPercent
        });
      }
      headerBadges.sort((a, b) => a.remainingPercent - b.remainingPercent);
      const first = headerBadges[0];
      const lowestRemainingPercent = first?.remainingPercent;
      const lowestProviderLabel = reference && first?.providerId === QODER_PROVIDER
        ? first.label
        : live.find(item => item.providerId === first?.providerId)?.label;

      const fetchedAt = Date.now();
      if (!this.offline && live.length > 0) {
        this.quotaHistory.recordLiveQuotas(live, fetchedAt);
      }

      return {
        live,
        localOnly,
        lowestRemainingPercent,
        lowestProviderLabel,
        headerBadges,
        fetchedAt,
        offline: this.offline
      };
    })().finally(() => {
      if (this.snapshotInFlight === work) {
        this.snapshotInFlight = null;
      }
    });

    if (!forceRefresh) {
      this.snapshotInFlight = work;
    }
    return work;
  }
}
