import { describe, expect, it } from "vitest";
import { convertChinesePunctuation } from "../../web/src/lib/smart-punctuation.js";
import {
  DEFAULT_APPEARANCE,
  FONT_SIZE_STORAGE_KEY,
  MONO_FONT_STORAGE_KEY,
  PALETTE_STORAGE_KEY,
  THEME_STORAGE_KEY,
  UI_FONT_STORAGE_KEY,
  changeAppearanceStyle,
  computeQuickThemeToggle,
  contrastRatio,
  parseAppearance,
  readStoredAppearance,
  resolveAppearanceStyle,
  resolveColorScheme,
  resolveCustomColors,
  serializeAppearance,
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
  it("keeps Inter selectable for both interface and content fonts", () => {
    const storage = createMemoryStorage();
    const prefs = { ...DEFAULT_APPEARANCE, uiFont: "inter" as const, details: { bodyFont: "inter" as const } };
    writeStoredAppearance(prefs, storage);
    expect(readStoredAppearance(storage)).toEqual(prefs);
    expect(parseAppearance(serializeAppearance(prefs))).toEqual(prefs);
  });

  it("limits optional smart punctuation to directly typed Chinese prose", () => {
    const convert = (text: string) => convertChinesePunctuation(text, text.length, ".");
    expect(convert("检查完成")).toBe("。");
    expect(convert("文件 @报告")).toBe(".");
    expect(convert("打开 ./报告")).toBe(".");
    expect(convert("前往 https://example.com/中文")).toBe(".");
    expect(convert("示例 `函数")).toBe(".");
    expect(convert("```js\nlet 名称")).toBe(".");
    expect(convert("\n    缩进代码")).toBe(".");
  });
  it("keeps separate styles through storage and export without losing legacy settings", () => {
    const prefs = changeAppearanceStyle({
      ...DEFAULT_APPEARANCE,
      fontSize: "comfortable",
      details: { separate: true, density: "compact", terminalSize: 17, bodyFont: "editorial-serif" }
    }, "dark", { palette: "iris", bodyFont: "inherit", colors: { accent: "#112244" } });
    const stored = createMemoryStorage();
    writeStoredAppearance(prefs, stored);
    const restored = readStoredAppearance(stored);
    expect(restored).toEqual(prefs);
    expect(parseAppearance(serializeAppearance(restored))).toEqual(prefs);
    expect(resolveAppearanceStyle(restored, "light").palette).toBe("jade");
    expect(resolveAppearanceStyle(restored, "light").bodyFont).toBe("editorial-serif");
    expect(resolveAppearanceStyle(restored, "dark")).toMatchObject({ palette: "iris", bodyFont: undefined, colors: { accent: "#112244" } });
  });

  it("bounds imported values and keeps arbitrary CSS out of the appearance model", () => {
    expect(parseAppearance(JSON.stringify({ version: 2, appearance: DEFAULT_APPEARANCE }))).toBeNull();
    const prefs = parseAppearance(JSON.stringify({ version: 1, appearance: { ...DEFAULT_APPEARANCE, details: {
      uiSize: 1000, colors: { background: "url(https://example.invalid)", accent: "#abcdef" },
      variants: { light: { palette: "system", bodyFont: "Arial; color: red" } }, ignored: "value"
    } } }));
    expect(prefs?.details).toEqual({ uiSize: 24, colors: { accent: "#abcdef" }, variants: { light: {}, dark: {} } });
  });

  it("keeps custom text and accent readable against the canvas and raised surface", () => {
    for (const background of ["#777777", "#ffffff", "#222222", "#1b88eb"]) {
      for (const high of [false, true]) {
        const result = resolveCustomColors(background, "#808080", "#999999", high);
        for (const surface of [result.background, result.surface, result.rail]) {
          for (const text of [result.ink, result.muted, result.accent]) {
            expect(contrastRatio(text, surface)).toBeGreaterThanOrEqual(high ? 7 : 4.5);
          }
        }
      }
    }
  });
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
