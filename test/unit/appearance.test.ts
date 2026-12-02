import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  FONT_SIZE_STORAGE_KEY,
  MONO_FONT_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  UI_FONT_STORAGE_KEY,
  computeQuickThemeToggle,
  readStoredAppearance,
  resolveColorScheme,
  writeStoredAppearance
} from "../../web/src/lib/appearance.js";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, String(value));
    },
    removeItem(key: string): void {
      map.delete(key);
    }
  };
}

describe("appearance helpers", () => {
  it("resolves color scheme across system, light, and dark modes", () => {
    expect(resolveColorScheme("system", false)).toBe("light");
    expect(resolveColorScheme("system", true)).toBe("dark");
    expect(resolveColorScheme("light", true)).toBe("light");
    expect(resolveColorScheme("dark", false)).toBe("dark");
  });

  it("flips visibly on first click and reverts to system when matching OS preference", () => {
    // OS is light, currently following system (rendered light) -> first click pins dark
    const first = computeQuickThemeToggle("system", false);
    expect(first).toBe("dark");

    // User clicks again while OS is still light -> target light matches OS -> revert to "system"
    const second = computeQuickThemeToggle(first, false);
    expect(second).toBe("system");

    // Suppose user pinned dark while OS was light, then OS turns dark later:
    // dark stays pinned until toggled; toggling while OS is dark switches to explicit "light"
    const osNowDark = computeQuickThemeToggle("dark", true);
    expect(osNowDark).toBe("light");

    // Toggling back while OS is dark reaches target dark -> reverts to "system"
    expect(computeQuickThemeToggle(osNowDark, true)).toBe("system");
  });

  it("round-trips stored preferences, removes defaults, and falls back on invalid values", () => {
    const store = createMemoryStorage();
    expect(readStoredAppearance(store)).toEqual(DEFAULT_APPEARANCE);

    writeStoredAppearance(
      {
        theme: "dark",
        palette: "amber",
        uiFont: "editorial-serif",
        monoFont: "pt-mono",
        fontSize: "comfortable"
      },
      store
    );
    expect(store.map.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(store.map.get(UI_FONT_STORAGE_KEY)).toBe("editorial-serif");
    expect(store.map.get(MONO_FONT_STORAGE_KEY)).toBe("pt-mono");
    expect(store.map.get(FONT_SIZE_STORAGE_KEY)).toBe("comfortable");
    expect(readStoredAppearance(store)).toEqual({
      theme: "dark",
      palette: "amber",
      uiFont: "editorial-serif",
      monoFont: "pt-mono",
      fontSize: "comfortable"
    });

    // Resetting back to defaults cleans up localStorage keys
    writeStoredAppearance(DEFAULT_APPEARANCE, store);
    expect(store.map.size).toBe(0);
    expect(readStoredAppearance(store)).toEqual(DEFAULT_APPEARANCE);

    // Invalid entries gracefully fall back to defaults
    const corrupted = createMemoryStorage({
      [THEME_STORAGE_KEY]: "neon",
      [PALETTE_STORAGE_KEY]: "invalid",
      [UI_FONT_STORAGE_KEY]: "comic-sans",
      [MONO_FONT_STORAGE_KEY]: "unknown-mono",
      [FONT_SIZE_STORAGE_KEY]: "giant"
    });
    expect(readStoredAppearance(corrupted)).toEqual(DEFAULT_APPEARANCE);
  });
});
