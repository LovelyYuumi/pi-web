import { describe, expect, it } from "vitest";
import { convertChinesePunctuation } from "../../web/src/lib/smart-punctuation.js";
import { applyAppearanceProfile, BUILTIN_PROFILES, isAppearanceProfileApplied } from "../../web/src/lib/appearance-profiles.js";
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
  isDarkOnlyPalette,
  parseAppearance,
  readStoredAppearance,
  resolveAppearanceStyle,
  resolveColorScheme,
  resolveCustomColors,
  resolvePrismConfig,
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
  it("keeps a macOS theme source distinct from the browser preference through storage and profiles", () => {
    const prefs = { ...DEFAULT_APPEARANCE, theme: "macos" as const };
    expect(resolveColorScheme("macos", false, "dark")).toBe("dark");
    expect(resolveColorScheme("macos", true, "light")).toBe("light");
    expect(resolveColorScheme("macos", true, null)).toBe("dark");
    expect(resolveColorScheme("system", false, "dark")).toBe("light");
    expect(computeQuickThemeToggle("macos", false, "light")).toBe("dark");
    expect(computeQuickThemeToggle("macos", false, "dark")).toBe("light");
    const storage = createMemoryStorage();
    writeStoredAppearance(prefs, storage);
    expect(readStoredAppearance(storage).theme).toBe("macos");
    expect(parseAppearance(serializeAppearance(prefs))?.theme).toBe("macos");
  });

  it("derives which presets still match after overlapping presets, reload, and manual edits", () => {
    const [reading, codeReview, highContrast] = BUILTIN_PROFILES;
    const matched = (prefs: typeof DEFAULT_APPEARANCE) => BUILTIN_PROFILES
      .filter(profile => isAppearanceProfileApplied(prefs, "light", profile))
      .map(profile => profile.name);
    expect(matched(DEFAULT_APPEARANCE)).toEqual([]);

    const readingAndContrast = applyAppearanceProfile(
      applyAppearanceProfile(DEFAULT_APPEARANCE, "light", reading!), "light", highContrast!
    );
    expect(matched(readingAndContrast)).toEqual(["长文阅读", "高对比"]);
    const codeAndContrast = applyAppearanceProfile(readingAndContrast, "light", codeReview!);
    const storage = createMemoryStorage();
    writeStoredAppearance(codeAndContrast, storage);
    const restored = readStoredAppearance(storage);
    expect(matched(restored)).toEqual(["代码审查", "高对比"]);
    expect(matched({ ...restored, details: { ...restored.details, diff: undefined } })).toEqual([]);
  });

  it("matches implicit defaults and checks the body font for the scheme being edited", () => {
    const reading = BUILTIN_PROFILES[0]!;
    const separate = { ...DEFAULT_APPEARANCE, details: { separate: true } };
    const dark = applyAppearanceProfile(separate, "dark", reading);
    const implicitWidth = { ...dark, details: { ...dark.details, width: undefined } };
    expect(isAppearanceProfileApplied(implicitWidth, "dark", reading)).toBe(true);
    expect(isAppearanceProfileApplied(implicitWidth, "light", reading)).toBe(false);
  });

  it("matches a saved snapshot across reordering and normalized missing fields", () => {
    const saved = { name: "Review", appearance: { ...DEFAULT_APPEARANCE, details: { codeSize: 16, width: "wide" as const } } };
    const current = { ...DEFAULT_APPEARANCE, details: { width: "wide" as const, codeSize: 16, terminalSize: undefined } };
    expect(isAppearanceProfileApplied(current, "light", saved)).toBe(true);
    expect(isAppearanceProfileApplied({ ...current, details: { ...current.details, terminalSize: 15 } }, "light", saved)).toBe(false);
  });

  it("matches saved default selections while preserving separate mode preferences", () => {
    const saved = { name: "Defaults", appearance: DEFAULT_APPEARANCE };
    const current = { ...DEFAULT_APPEARANCE, details: {
      width: "standard" as const, previewWidth: "fit" as const, density: "default" as const,
      separate: false, bodyFont: "inherit" as const
    } };
    expect(isAppearanceProfileApplied(current, "light", saved)).toBe(true);
    const withDarkFont = { ...current, details: {
      ...current.details, variants: { light: {}, dark: { bodyFont: "inter" as const } }
    } };
    expect(isAppearanceProfileApplied(withDarkFont, "light", saved)).toBe(false);
  });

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
    }, "dark", { palette: "blueprint", bodyFont: "inherit", colors: { accent: "#112244" } });
    const stored = createMemoryStorage();
    writeStoredAppearance(prefs, stored);
    const restored = readStoredAppearance(stored);
    expect(restored).toEqual(prefs);
    expect(parseAppearance(serializeAppearance(restored))).toEqual(prefs);
    expect(resolveAppearanceStyle(restored, "light").palette).toBe("jade");
    expect(resolveAppearanceStyle(restored, "light").bodyFont).toBe("editorial-serif");
    expect(resolveAppearanceStyle(restored, "dark")).toMatchObject({ palette: "blueprint", bodyFont: undefined, colors: { accent: "#112244" } });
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
        palette: "forge",
        uiFont: "editorial-serif",
        monoFont: "pt-mono",
        fontSize: "comfortable"
      },
      store
    );
    expect(store.map.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(store.map.get(PALETTE_STORAGE_KEY)).toBe("forge");
    expect(store.map.get(UI_FONT_STORAGE_KEY)).toBe("editorial-serif");
    expect(store.map.get(MONO_FONT_STORAGE_KEY)).toBe("pt-mono");
    expect(store.map.get(FONT_SIZE_STORAGE_KEY)).toBe("comfortable");
    expect(readStoredAppearance(store)).toEqual({
      theme: "dark",
      palette: "forge",
      uiFont: "editorial-serif",
      monoFont: "pt-mono",
      fontSize: "comfortable"
    });

    // Retired legacy standard palettes ("amber" / "iris") gracefully migrate to "jade"
    store.setItem(PALETTE_STORAGE_KEY, "amber");
    expect(readStoredAppearance(store).palette).toBe("jade");
    const importedLegacy = parseAppearance(
      JSON.stringify({
        version: 1,
        appearance: { theme: "dark", palette: "iris", uiFont: "system", monoFont: "system-mono", fontSize: "default" }
      })
    );
    expect(importedLegacy?.palette).toBe("jade");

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

  it("treats Obsidian Prism as a first-class dark-only palette and keeps default theme zero-overhead", () => {
    expect(isDarkOnlyPalette("prism")).toBe(true);
    expect(isDarkOnlyPalette("jade")).toBe(false);
    expect(resolvePrismConfig(DEFAULT_APPEARANCE)).toEqual({
      enabled: false,
      matrix: true,
      snow: false,
      dashboard: true
    });

    const prismPrefs = {
      ...DEFAULT_APPEARANCE,
      theme: "dark" as const,
      palette: "prism" as const,
      details: {
        lastStandardPalette: "blueprint" as const,
        prismMatrix: true,
        prismSnow: true,
        prismDashboard: false
      }
    };
    const store = createMemoryStorage();
    writeStoredAppearance(prismPrefs, store);
    expect(store.map.get(PALETTE_STORAGE_KEY)).toBe("prism");
    expect(readStoredAppearance(store)).toEqual(prismPrefs);

    const serialized = serializeAppearance(prismPrefs);
    const parsed = parseAppearance(serialized);
    expect(parsed).toEqual(prismPrefs);
    expect(resolvePrismConfig(parsed!, "dark")).toEqual({
      enabled: true,
      matrix: true,
      snow: true,
      dashboard: false
    });

    // Separate light/dark styles: prism only activates on the scheme configured with palette === "prism"
    const separatePrism = changeAppearanceStyle(
      { ...DEFAULT_APPEARANCE, details: { separate: true } },
      "dark",
      { palette: "prism" }
    );
    expect(resolvePrismConfig(separatePrism, "light").enabled).toBe(false);
    expect(resolvePrismConfig(separatePrism, "dark").enabled).toBe(true);

    // Legacy details.prism flag still resolves as enabled for seamless migration
    const legacyPrism = { ...DEFAULT_APPEARANCE, details: { prism: true } };
    expect(resolvePrismConfig(legacyPrism, "light").enabled).toBe(true);
  });
});
