import { describe, expect, it } from "vitest";
import {
  appendStoredPromptHistory,
  buildMergedPromptHistory,
  INITIAL_PROMPT_HISTORY_STATE,
  loadStoredPromptHistory,
  MAX_PROMPT_HISTORY_ENTRIES,
  MAX_PROMPT_HISTORY_ENTRY_CHARS,
  PROMPT_HISTORY_STORAGE_KEY,
  promptTextToComposerPrompt,
  stepPromptHistoryDown,
  stepPromptHistoryUp
} from "../../web/src/lib/prompt-history.js";
import { editorPromptText, promptMessage } from "../../web/src/lib/commands.js";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    }
  };
}

describe("composer prompt history state machine & storage", () => {
  it("navigates up through previous prompts and restores stashed draft when stepping back down", () => {
    const entries = ["first prompt", "second prompt", "third prompt"];
    const draft = ["unfinished draft"];

    // 1st Up: stash draft, restore "third prompt"
    const up1 = stepPromptHistoryUp(INITIAL_PROMPT_HISTORY_STATE, entries, draft);
    expect(up1.changed).toBe(true);
    expect(up1.restoredText).toBe("third prompt");
    expect(up1.state.cursor).toBe(2);

    // 2nd Up: "second prompt"
    const up2 = stepPromptHistoryUp(up1.state, entries, ["third prompt"]);
    expect(up2.changed).toBe(true);
    expect(up2.restoredText).toBe("second prompt");
    expect(up2.state.cursor).toBe(1);

    // 3rd Up: "first prompt"
    const up3 = stepPromptHistoryUp(up2.state, entries, ["second prompt"]);
    expect(up3.changed).toBe(true);
    expect(up3.restoredText).toBe("first prompt");
    expect(up3.state.cursor).toBe(0);

    // 4th Up at oldest item: stops cleanly without wrap-around
    const up4 = stepPromptHistoryUp(up3.state, entries, ["first prompt"]);
    expect(up4.changed).toBe(false);
    expect(up4.state.cursor).toBe(0);

    // Down back to "second prompt" -> "third prompt" -> stashed draft
    const down1 = stepPromptHistoryDown(up4.state, entries);
    expect(down1.changed).toBe(true);
    expect(down1.restoredText).toBe("second prompt");

    const down2 = stepPromptHistoryDown(down1.state, entries);
    expect(down2.changed).toBe(true);
    expect(down2.restoredText).toBe("third prompt");

    const down3 = stepPromptHistoryDown(down2.state, entries);
    expect(down3.changed).toBe(true);
    expect(down3.restoredDraft).toEqual(draft);
    expect(down3.state).toEqual(INITIAL_PROMPT_HISTORY_STATE);

    // Down when not in history mode does nothing
    const noop = stepPromptHistoryDown(INITIAL_PROMPT_HISTORY_STATE, entries);
    expect(noop.changed).toBe(false);
  });

  it("deduplicates consecutive prompts, enforces max count & char limits, and handles corrupt storage", () => {
    const storage = createMemoryStorage();
    storage.setItem(PROMPT_HISTORY_STORAGE_KEY, "{not-valid-json");
    expect(loadStoredPromptHistory(storage)).toEqual([]);

    appendStoredPromptHistory("   ", storage);
    appendStoredPromptHistory("fix tests", storage);
    appendStoredPromptHistory("fix tests", storage);
    appendStoredPromptHistory("  add feature  ", storage);
    expect(loadStoredPromptHistory(storage)).toEqual(["fix tests", "add feature"]);

    // Very long prompt capped to MAX_PROMPT_HISTORY_ENTRY_CHARS
    const huge = "x".repeat(MAX_PROMPT_HISTORY_ENTRY_CHARS + 500);
    const updated = appendStoredPromptHistory(huge, storage);
    expect(updated.at(-1)?.length).toBe(MAX_PROMPT_HISTORY_ENTRY_CHARS);

    // Count capped to MAX_PROMPT_HISTORY_ENTRIES
    for (let i = 0; i < MAX_PROMPT_HISTORY_ENTRIES + 20; i++) {
      appendStoredPromptHistory(`item-${i}`, storage);
    }
    const loaded = loadStoredPromptHistory(storage);
    expect(loaded).toHaveLength(MAX_PROMPT_HISTORY_ENTRIES);
    expect(loaded[0]).toBe("item-20");
    expect(loaded.at(-1)).toBe(`item-${MAX_PROMPT_HISTORY_ENTRIES + 19}`);
  });

  it("merges and globally deduplicates session prompts keeping latest order, and reconstructs inline tags", () => {
    const merged = buildMergedPromptHistory(["a", "b", "b", "c"], ["older", "a", "b"]);
    expect(merged).toEqual(["older", "a", "b", "c"]);

    const skills = new Set(["code-review"]);
    const reconstructed = promptTextToComposerPrompt("/plan /skill:code-review check auth module", skills);
    expect(reconstructed.some((part) => typeof part !== "string" && part.kind === "plan")).toBe(true);
    expect(reconstructed.some((part) => typeof part !== "string" && part.kind === "skill" && part.name === "code-review")).toBe(true);
    expect(promptMessage(reconstructed)).toBe("/plan /skill:code-review check auth module");
    expect(editorPromptText(reconstructed).length).toBeGreaterThan(0);
  });
});
