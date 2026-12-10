import { performance } from "node:perf_hooks";

/**
 * Opt-in slow-operation logger (`PI_WEB_PERF_LOG=1`) for diagnosing latency
 * spikes on Windows or constrained hardware without adding overhead by default.
 * Never logs secrets, tokens, headers, or request payloads.
 */
export function isPerfLogEnabled(): boolean {
  const raw = process.env.PI_WEB_PERF_LOG;
  return raw === "1" || raw === "true";
}

function defaultThresholdMs(): number {
  const raw = process.env.PI_WEB_PERF_THRESHOLD_MS;
  if (!raw) return 80;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 80;
}

export function perfLog(
  category: string,
  label: string,
  durationMs: number,
  detail?: string,
  thresholdMs?: number
): void {
  if (!isPerfLogEnabled()) return;
  const limit = thresholdMs ?? defaultThresholdMs();
  if (durationMs < limit) return;
  const ms = Math.round(durationMs * 10) / 10;
  const extra = detail ? ` ${detail}` : "";
  process.stderr.write(`[piw:perf] ${category} ${label} ${ms}ms${extra}\n`);
}

export function perfStart(category: string, label: string, thresholdMs?: number): (detail?: string) => void {
  if (!isPerfLogEnabled()) {
    return () => {};
  }
  const started = performance.now();
  return (detail?: string) => {
    perfLog(category, label, performance.now() - started, detail, thresholdMs);
  };
}
