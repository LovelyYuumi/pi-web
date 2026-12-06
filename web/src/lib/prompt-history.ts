import { recognizePromptTags, type ComposerPrompt } from "./commands";

export const PROMPT_HISTORY_STORAGE_KEY = "pi-web-prompt-history:v1";
export const MAX_PROMPT_HISTORY_ENTRIES = 150;
export const MAX_PROMPT_HISTORY_ENTRY_CHARS = 16_384;

export interface PromptHistoryState {
  cursor: number | null;
  stashedDraft: ComposerPrompt | null;
}

export const INITIAL_PROMPT_HISTORY_STATE: PromptHistoryState = {
  cursor: null,
  stashedDraft: null
};

export interface StepPromptHistoryUpResult {
  state: PromptHistoryState;
  restoredText?: string;
  changed: boolean;
}

export interface StepPromptHistoryDownResult {
  state: PromptHistoryState;
  restoredText?: string;
  restoredDraft?: ComposerPrompt;
  changed: boolean;
}

function collapseAndBoundHistory(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const reversedDeduped: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const raw = items[i];
    if (typeof raw !== "string") continue;
    const normalized = raw.trim().slice(0, MAX_PROMPT_HISTORY_ENTRY_CHARS);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    reversedDeduped.push(normalized);
    if (reversedDeduped.length >= MAX_PROMPT_HISTORY_ENTRIES) break;
  }
  reversedDeduped.reverse();
  return reversedDeduped;
}

/**
 * Loads bounded, deduplicated prompt history from browser storage (oldest first).
 */
export function loadStoredPromptHistory(storage?: Pick<Storage, "getItem">): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PROMPT_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return collapseAndBoundHistory(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return [];
  }
}

/**
 * Appends a submitted prompt to browser history storage, enforcing size and count caps
 * while avoiding consecutive duplicates and ignoring whitespace-only strings.
 */
export function appendStoredPromptHistory(
  rawText: string,
  storage?: Pick<Storage, "getItem" | "setItem">
): string[] {
  const existing = loadStoredPromptHistory(storage);
  const trimmed = typeof rawText === "string" ? rawText.trim() : "";
  if (!trimmed) return existing;

  const next = collapseAndBoundHistory([...existing, trimmed]);
  if (storage) {
    try {
      storage.setItem(PROMPT_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota or private browsing storage failures.
    }
  }
  return next;
}

/**
 * Merges persisted cross-session history with the current session's chronological user prompts.
 * Returns oldest-first / newest-last entries with consecutive duplicates collapsed.
 */
export function buildMergedPromptHistory(
  sessionPrompts: readonly string[],
  storedPrompts: readonly string[]
): string[] {
  return collapseAndBoundHistory([...storedPrompts, ...sessionPrompts]);
}

/**
 * Steps one entry backward in prompt history (ArrowUp).
 * On the initial press (`cursor === null`), stashes `currentPrompt` so ArrowDown restores it later.
 */
export function stepPromptHistoryUp(
  state: PromptHistoryState,
  entries: readonly string[],
  currentPrompt: ComposerPrompt
): StepPromptHistoryUpResult {
  if (!entries.length) {
    return { state, changed: false };
  }
  if (state.cursor === null) {
    const nextCursor = entries.length - 1;
    return {
      state: { cursor: nextCursor, stashedDraft: currentPrompt },
      restoredText: entries[nextCursor]!,
      changed: true
    };
  }
  const safeCursor = Math.max(0, Math.min(state.cursor, entries.length - 1));
  if (safeCursor === 0) {
    return { state: { ...state, cursor: 0 }, changed: false };
  }
  const nextCursor = safeCursor - 1;
  return {
    state: { cursor: nextCursor, stashedDraft: state.stashedDraft },
    restoredText: entries[nextCursor]!,
    changed: true
  };
}

/**
 * Steps one entry forward in prompt history (ArrowDown).
 * Advancing past the newest entry restores `stashedDraft` and exits history mode.
 */
export function stepPromptHistoryDown(
  state: PromptHistoryState,
  entries: readonly string[]
): StepPromptHistoryDownResult {
  if (state.cursor === null) {
    return { state, changed: false };
  }
  if (!entries.length || state.cursor >= entries.length - 1) {
    return {
      state: INITIAL_PROMPT_HISTORY_STATE,
      restoredDraft: state.stashedDraft ?? [],
      changed: true
    };
  }
  const nextCursor = Math.max(0, state.cursor) + 1;
  return {
    state: { cursor: nextCursor, stashedDraft: state.stashedDraft },
    restoredText: entries[nextCursor]!,
    changed: true
  };
}

/**
 * Converts a plain prompt history string back into rich ComposerPrompt parts with inline command/skill pills.
 */
export function promptTextToComposerPrompt(
  text: string,
  availableSkills: ReadonlySet<string>
): ComposerPrompt {
  if (!text) return [];
  return recognizePromptTags([text], text.length, availableSkills).prompt;
}
