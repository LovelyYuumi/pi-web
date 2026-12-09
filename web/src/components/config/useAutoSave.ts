import { useCallback, useEffect, useRef, useState } from "preact/hooks";

export type AutoSaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

export interface AutoSaveContext {
  /**
   * Returns true only if no newer local edits happened while this save request
   * was in flight. Callers must only overwrite local draft state from server
   * responses when `isLatest()` is true.
   */
  isLatest: () => boolean;
}

interface UseAutoSaveOptions {
  /** Whether the panel is loaded and allowed to auto-save (false while loading or resolving external conflict). */
  enabled: boolean;
  /** Whether the panel is currently visible; transitioning true -> false flushes pending edits immediately. */
  active: boolean;
  /** Whether local draft differs from the last persisted baseline. */
  dirty: boolean;
  /** Deterministic key representing current draft contents; changing it resets the debounce window. */
  draftKey: string;
  /** Debounce delay in milliseconds before firing a save. */
  debounceMs?: number;
  /** Perform the save. Return `false` to skip silently (e.g. incomplete draft); throw on failure. */
  onSave: (ctx: AutoSaveContext) => Promise<boolean | void>;
}

/**
 * Conflict-safe, single-flight coalescing auto-save controller for structured settings panels.
 *
 * Guarantees:
 * 1. At most one HTTP save is ever in flight — rapid clicks coalesce cleanly without out-of-order overwrites.
 * 2. Stale server responses never clobber newer local edits (`ctx.isLatest()`).
 * 3. Suppresses self-triggered WS `config_updated` echoes via `isOwnSaveRecent()`.
 * 4. Flushes pending edits immediately when leaving the panel or unmounting.
 */
export function useAutoSave({
  enabled,
  active,
  dirty,
  draftKey,
  debounceMs = 350,
  onSave
}: UseAutoSaveOptions) {
  const [status, setStatus] = useState<AutoSaveStatus>("idle");
  const [errorMessage, setErrorMessage] = useState("");

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const draftKeyRef = useRef(draftKey);
  const editSeqRef = useRef(0);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const timerRef = useRef<number | null>(null);
  const savedFadeTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const lastSavedAtRef = useRef(0);
  const mountedRef = useRef(true);
  const wasActiveRef = useRef(active);

  // Track edits whenever draftKey changes while dirty
  if (draftKeyRef.current !== draftKey) {
    draftKeyRef.current = draftKey;
    editSeqRef.current += 1;
  }

  const clearDebounce = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearSavedFade = useCallback(() => {
    if (savedFadeTimerRef.current !== null) {
      window.clearTimeout(savedFadeTimerRef.current);
      savedFadeTimerRef.current = null;
    }
  }, []);

  const runSave = useCallback(async () => {
    clearDebounce();
    if (inFlightRef.current) return;
    if (!enabledRef.current || !dirtyRef.current) return;

    inFlightRef.current = true;
    lastSavedAtRef.current = Date.now();
    const targetSeq = editSeqRef.current;
    const targetKey = draftKeyRef.current;

    if (mountedRef.current) {
      clearSavedFade();
      setStatus("saving");
      setErrorMessage("");
    }

    let shouldFollowUp = false;
    try {
      const outcome = await onSaveRef.current({
        isLatest: () => editSeqRef.current === targetSeq
      });
      lastSavedAtRef.current = Date.now();

      if (outcome === false) {
        if (mountedRef.current) setStatus("idle");
      } else if (editSeqRef.current !== targetSeq && draftKeyRef.current !== targetKey && enabledRef.current) {
        // Newer edits arrived while this request was in flight; coalesce into one follow-up save
        // AFTER `inFlightRef` is released and Preact commits the updated baseline.
        shouldFollowUp = true;
      } else if (mountedRef.current) {
        setStatus("saved");
        setErrorMessage("");
        clearSavedFade();
        savedFadeTimerRef.current = window.setTimeout(() => {
          savedFadeTimerRef.current = null;
          setStatus((cur) => (cur === "saved" ? "idle" : cur));
        }, 2200);
      }
    } catch (err) {
      if (mountedRef.current) {
        setStatus("error");
        setErrorMessage(err instanceof Error ? err.message : "自动保存失败");
      }
    } finally {
      inFlightRef.current = false;
    }

    if (shouldFollowUp && mountedRef.current && enabledRef.current) {
      clearDebounce();
      setStatus("pending");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void runSave();
      }, 40);
    }
  }, [clearDebounce, clearSavedFade]);

  // Schedule debounced save whenever dirty & draftKey changes
  useEffect(() => {
    if (!enabled || !dirty) {
      clearDebounce();
      if (!dirty && !inFlightRef.current) {
        setStatus((cur) => (cur === "pending" || cur === "error" ? "idle" : cur));
        setErrorMessage("");
      }
      return;
    }

    if (inFlightRef.current) {
      // Follow-up will run automatically once in-flight request completes.
      return;
    }

    clearDebounce();
    clearSavedFade();
    setStatus("pending");
    setErrorMessage("");
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void runSave();
    }, debounceMs);

    return () => clearDebounce();
  }, [enabled, dirty, draftKey, debounceMs, clearDebounce, clearSavedFade, runSave]);

  // Flush pending debounced edits immediately when switching away from the panel
  useEffect(() => {
    const prev = wasActiveRef.current;
    wasActiveRef.current = active;
    if (prev && !active && timerRef.current !== null && enabledRef.current && dirtyRef.current && !inFlightRef.current) {
      void runSave();
    }
  }, [active, runSave]);

  // Flush on unmount if a debounced save is waiting
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const hadTimer = timerRef.current !== null;
      clearDebounce();
      clearSavedFade();
      if (hadTimer && enabledRef.current && dirtyRef.current && !inFlightRef.current) {
        void onSaveRef.current({ isLatest: () => false }).catch(() => {});
      }
    };
  }, [clearDebounce, clearSavedFade]);

  const isOwnSaveRecent = useCallback(() => {
    return inFlightRef.current || Date.now() - lastSavedAtRef.current < 1500;
  }, []);

  const retryNow = useCallback(() => {
    void runSave();
  }, [runSave]);

  const clearError = useCallback(() => {
    setErrorMessage("");
    setStatus("idle");
  }, []);

  return {
    status,
    errorMessage,
    saving: status === "saving",
    isBusy: status === "pending" || status === "saving",
    isOwnSaveRecent,
    retryNow,
    clearError
  };
}
