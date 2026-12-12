import { changeAppearanceStyle, parseAppearance, resolveAppearanceStyle, type AppearanceDetails, type AppearancePrefs } from "./appearance";

export const PROFILES_KEY = "pi-studio-appearance-profiles:v1";
export const PROFILE_LIMIT = 12;

export interface BuiltinProfile { name: string; details: AppearanceDetails }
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

function detailsWithDefaults(appearance: AppearancePrefs): AppearanceDetails {
  const {
    bodyFont = "inherit", separate = false, density = appearance.fontSize,
    width = "standard", previewWidth = "fit", ...overrides
  } = appearance.details ?? {};
  return { bodyFont, separate, density, width, previewWidth, ...overrides };
}

function appearanceKey(appearance: AppearancePrefs): string | undefined {
  const stored = parseAppearance(JSON.stringify({ version: 1, appearance }));
  return stored ? JSON.stringify({ ...stored, details: detailsWithDefaults(stored) }) : undefined;
}

export function sameAppearance(a: AppearancePrefs, b: AppearancePrefs): boolean {
  if (a === b) return true;
  const key = appearanceKey(a);
  return key !== undefined && key === appearanceKey(b);
}

export function isAppearanceProfileApplied(
  appearance: AppearancePrefs, scheme: "light" | "dark", profile: AppearanceProfile
): boolean {
  if ("appearance" in profile) return sameAppearance(appearance, profile.appearance);
  const current: AppearanceDetails = {
    ...detailsWithDefaults(appearance),
    bodyFont: resolveAppearanceStyle(appearance, scheme).bodyFont
  };
  return (Object.keys(profile.details) as (keyof AppearanceDetails)[])
    .every(key => current[key] === profile.details[key]);
}
