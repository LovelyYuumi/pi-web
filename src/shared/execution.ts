export const STRATEGIES = ["balanced", "economy", "speed"] as const;
export type Strategy = (typeof STRATEGIES)[number];

export interface ExecutionSettings {
  mode: Strategy;
  pool: string[];
  allowPaid: boolean;
  taskUsd: number | null;
  dailyUsd: number | null;
  localTitles: boolean;
  foldToolLogs: boolean;
  reuseFileReads: boolean;
  enableCodemode: boolean;
}

export interface ExecutionView extends ExecutionSettings {
  revision: number;
  locked: string | null;
  spentUsd: number;
  reservedUsd: number;
  unknown: number;
  last?: TaskUsage;
}

export interface CacheUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  lastRead: number;
}

// Pi counts uncached input, reads and writes separately. Never average response percentages.
export function addCacheUsage(previous: CacheUsage | undefined, usage: unknown): CacheUsage | undefined {
  const raw = usage as Partial<CacheUsage> | undefined;
  const read = raw?.cacheRead, write = raw?.cacheWrite, input = raw?.input;
  if (read === undefined || write === undefined || input === undefined ||
      ![read,write,input].every(n => Number.isSafeInteger(n) && n >= 0) || !(read + write + input)) return;
  return {
    input: (previous?.input ?? 0) + input, cacheRead: (previous?.cacheRead ?? 0) + read,
    cacheWrite: (previous?.cacheWrite ?? 0) + write, lastRead: read
  };
}

export function cacheRate(usage: Pick<CacheUsage, "input" | "cacheRead" | "cacheWrite">) {
  const total = usage.input + usage.cacheRead + usage.cacheWrite;
  return total > 0 ? usage.cacheRead / total : undefined;
}

export interface TaskUsage {
  cacheDecision?: "reuse" | "switch";
  priorCacheRate?: number;
  /** Catalog comparison to charging all input at the regular rate, never an invoice. */
  cacheDeltaUsd?: number;
  model: string;
  strategy: Strategy;
  reason: "locked" | "current" | "economy" | "speed" | "capability" | "pool";
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  children: number;
  estimatedUsd: number;
  unknown: number;
  subscription: boolean;
}

export const DEFAULT_EXECUTION: ExecutionSettings = {
  mode: "balanced", pool: [], allowPaid: false, taskUsd: null, dailyUsd: null, localTitles: true, foldToolLogs: true, reuseFileReads: true, enableCodemode: true
};

export function hasPrice(cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }) {
  return !!cost && [cost.input, cost.output, cost.cacheRead, cost.cacheWrite]
    .every(price => Number.isFinite(price) && price >= 0) && cost.input > 0 && cost.output > 0;
}
