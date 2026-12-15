import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import { QUOTA_REQUEST_TIMEOUT_MS } from "../../lib/api";

// A manual refresh and a range change compete for the same view. Only the
// latest request can update it, including the error and the loading indicator.
export function useUsageQuery<K, T>(
  active: boolean,
  range: K,
  read: (range: K, refresh: boolean, signal: AbortSignal) => Promise<T>,
  failure: string
) {
  const pending = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ range: K; data: T } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (refresh: boolean) => {
    pending.current?.abort();
    const ctrl = new AbortController();
    pending.current = ctrl;
    const timer = window.setTimeout(() => ctrl.abort(), QUOTA_REQUEST_TIMEOUT_MS);
    setLoading(true);
    setError("");
    try {
      const data = await read(range, refresh, ctrl.signal);
      if (pending.current !== ctrl) return;
      if (ctrl.signal.aborted) throw new Error(failure);
      setResult({ range, data });
    } catch (err) {
      if (pending.current === ctrl) {
        setError(!ctrl.signal.aborted && err instanceof Error ? err.message : failure);
      }
    } finally {
      window.clearTimeout(timer);
      if (pending.current === ctrl) {
        pending.current = null;
        setLoading(false);
      }
    }
  }, [range, read, failure]);

  useLayoutEffect(() => {
    if (!active) return;
    void load(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [active, load]);

  return { data: result && result.range === range ? result.data : null, loading, error, refresh: () => void load(true) };
}
