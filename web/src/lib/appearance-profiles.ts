import { changeAppearanceStyle, parseAppearance, type AppearanceDetails, type AppearancePrefs } from "./appearance";

export const PROFILES_KEY = "pi-studio-appearance-profiles:v1";
export const PROFILE_LIMIT = 12;

interface BuiltinProfile { name: string; details: AppearanceDetails }
export interface SavedProfile { name: string; appearance: AppearancePrefs }
export type AppearanceProfile = BuiltinProfile | SavedProfile;

export const BUILTIN_PROFILES: ReadonlyArray<BuiltinProfile> = [
  { name: "长文阅读", details: { bodyFont: "editorial-serif", proseSize: 18, proseLineHeight: 1.8, width: "standard", previewWidth: "reading" } },
  { name: "代码审查", details: { density: "compact", codeSize: 14, terminalSize: 14, width: "wide", previewWidth: "fit", diff: "signs" } },
  { name: "高对比", details: { contrast: "high", motion: "reduce", diff: "signs", uiSize: 15, proseSize: 18 } }
];

export function readAppearanceProfiles(): SavedProfile[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(PROFILES_KEY) ?? "[]");
    if (!Array.isArray(items)) return [];
    return items.slice(0, PROFILE_LIMIT).flatMap(item => {
      if (!item || typeof item.name !== "string" || !item.name.trim()) return [];
      const appearance = parseAppearance(JSON.stringify({ version: 1, appearance: item.appearance }));
      return appearance ? [{ name: item.name.trim().slice(0, 40), appearance }] : [];
    });
  } catch {
    return [];
  }
}

export function applyAppearanceProfile(
  appearance: AppearancePrefs, scheme: "light" | "dark", profile: AppearanceProfile
): AppearancePrefs {
  if ("appearance" in profile) return profile.appearance;
  const { bodyFont, ...details } = profile.details;
  const next = { ...appearance, details: { ...appearance.details, ...details } };
  return bodyFont ? changeAppearanceStyle(next, scheme, { bodyFont }) : next;
}
