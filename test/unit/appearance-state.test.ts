import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, resolveAppearanceStyle, writeStoredAppearance } from "../../web/src/lib/appearance.js";
import { BUILTIN_PROFILES, sameAppearance } from "../../web/src/lib/appearance-profiles.js";
import {
  type AppearanceHistory, type AppearanceState, ACTIVE_PROFILES_KEY, profileEnabled, readAppearanceState,
  recordAppearance, toggleProfile, undoAppearanceChange, writeAppearanceState
} from "../../web/src/lib/appearance-state.js";

const reading = BUILTIN_PROFILES[0]!;
const review = BUILTIN_PROFILES[1]!;
const contrast = BUILTIN_PROFILES[2]!;
const start: AppearanceState = {
  appearance: { ...DEFAULT_APPEARANCE, palette: "prism", details: {
    uiSize: 16, proseSize: 21, codeSize: 17, bodyFont: "inter", width: "full", prismSnow: true
  } },
  layers: []
};

function memoryStore() {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key)
  });
  return map;
}
afterEach(() => vi.unstubAllGlobals());

describe("appearance profile toggles", () => {
  it("restores custom values for every order of activation and removal", () => {
    const orders = [[reading, review, contrast], [reading, contrast, review], [review, reading, contrast],
      [review, contrast, reading], [contrast, reading, review], [contrast, review, reading]];
    for (const on of orders) {
      for (const off of orders) {
        let state = on.reduce((s, profile) => toggleProfile(s, profile, "dark"), start);
        const remaining = new Set(on);
        for (const profile of off) {
          remaining.delete(profile);
          state = toggleProfile(state, profile, "dark");
          const expected = [...remaining].reduce((s, p) => toggleProfile(s, p, "dark"), start);
          expect(state.appearance).toEqual(expected.appearance);
          expect(profileEnabled(state, profile, "dark")).toBe(false);
        }
      }
    }
  });

  it("keeps manual changes including edits to fields shared by two profiles", () => {
    const active = toggleProfile(start, review, "dark");
    const edited: AppearanceState = { ...active, appearance: { ...active.appearance,
      details: { ...active.appearance.details, diff: undefined, codeSize: 19, proseSize: 22 } } };
    const both = toggleProfile(edited, contrast, "dark");
    const restored = toggleProfile(toggleProfile(both, review, "dark"), contrast, "dark");
    expect(restored.appearance.details).toEqual({ ...start.appearance.details, codeSize: 19, proseSize: 22 });
  });

  it("keeps light and dark fonts independent", () => {
    const separate: AppearanceState = { ...start, appearance: { ...start.appearance,
      details: { ...start.appearance.details, separate: true, variants: { light: {}, dark: { bodyFont: "humanist" } } } } };
    const dark = toggleProfile(separate, reading, "dark");
    expect(profileEnabled(dark, reading, "light")).toBe(false);
    const both = toggleProfile(dark, reading, "light");
    const light = toggleProfile(both, reading, "dark");
    expect(resolveAppearanceStyle(light.appearance, "dark").bodyFont).toBe("humanist");
    expect(resolveAppearanceStyle(light.appearance, "light").bodyFont).toBe("editorial-serif");
    expect(sameAppearance(toggleProfile(light, reading, "light").appearance, separate.appearance)).toBe(true);
  });

  it("undoes multiple changes in reverse order, including a cancellation and a reset", () => {
    let history: AppearanceHistory = { past: [], current: start };
    const one = toggleProfile(start, review, "dark");
    const two = toggleProfile(one, contrast, "dark");
    const partial = toggleProfile(two, review, "dark");
    for (const next of [one, two, partial, { appearance: DEFAULT_APPEARANCE, layers: [] }]) {
      history = recordAppearance(history, next);
    }
    for (const expected of [partial, two, one, start]) {
      history = undoAppearanceChange(history);
      expect(history.current).toEqual(expected);
    }
    expect(undoAppearanceChange(history)).toBe(history);
    expect(recordAppearance(history, { ...start, layers: [] })).toBe(history);
  });

  it("recovers restore points after refresh and ignores corrupt metadata", () => {
    const storage = memoryStore();
    const two = toggleProfile(toggleProfile(start, review, "dark"), contrast, "dark");
    writeAppearanceState(two);
    const after = toggleProfile(toggleProfile(readAppearanceState(), review, "dark"), contrast, "dark");
    expect(after).toEqual(start);
    storage.set(ACTIVE_PROFILES_KEY, "{");
    expect(readAppearanceState().appearance).toEqual(two.appearance);
  });

  it("lets existing users turn off matching legacy presets without resetting the theme", () => {
    memoryStore();
    const two = toggleProfile(toggleProfile(start, review, "dark"), contrast, "dark");
    writeStoredAppearance(two.appearance);
    const after = toggleProfile(toggleProfile(readAppearanceState(), contrast, "dark"), review, "dark");
    expect(after.layers).toEqual([]);
    expect(after.appearance.palette).toBe("prism");
    expect(after.appearance.details).toEqual({ prismSnow: true, bodyFont: "inter" });
  });
});
