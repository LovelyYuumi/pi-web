import {
  type AppearanceDetails, type AppearancePrefs, parseAppearance,
  readStoredAppearance, writeStoredAppearance
} from "./appearance";
import { BUILTIN_PROFILES, applyAppearanceProfile, isAppearanceProfileApplied, sameAppearance, type BuiltinProfile } from "./appearance-profiles";

type Scheme = "light" | "dark";
interface Layer {
  name: string;
  scheme: Scheme;
  before: AppearancePrefs;
}
export interface AppearanceState {
  appearance: AppearancePrefs;
  layers: Layer[];
}

export const ACTIVE_PROFILES_KEY = "pi-studio-active-profiles:v1";
const HISTORY_LIMIT = 30;

function layerIndex(state: AppearanceState, profile: BuiltinProfile, scheme: Scheme) {
  return state.layers.findIndex(layer => layer.name === profile.name &&
    (!profile.details.bodyFont || !state.appearance.details?.separate || layer.scheme === scheme));
}

export function profileEnabled(state: AppearanceState, profile: BuiltinProfile, scheme: Scheme) {
  return layerIndex(state, profile, scheme) >= 0;
}

function restoreDetail(target: AppearancePrefs, layer: Layer, key: keyof AppearanceDetails, applied: unknown) {
  const before = layer.before.details;
  if (key === "bodyFont" && before?.separate) {
    const variants = target.details?.variants;
    if (!variants || variants[layer.scheme].bodyFont !== applied) return target;
    const slot = { ...variants[layer.scheme], bodyFont: before.variants?.[layer.scheme].bodyFont };
    return { ...target, details: { ...target.details, variants: { ...variants, [layer.scheme]: slot } } };
  }
  // A manual edit made while a profile was on takes precedence over its old value.
  if (target.details?.[key] !== applied) return target;
  const details = { ...target.details };
  if (before?.[key] === undefined) delete details[key];
  else Object.assign(details, { [key]: before[key] });
  return { ...target, details: Object.keys(details).length ? details : undefined };
}

export function toggleProfile(state: AppearanceState, profile: BuiltinProfile, scheme: Scheme): AppearanceState {
  const index = layerIndex(state, profile, scheme);
  if (index === -1) {
    return {
      appearance: applyAppearanceProfile(state.appearance, scheme, profile),
      layers: [...state.layers, { name: profile.name, scheme, before: state.appearance }]
    };
  }

  const layer = state.layers[index]!;
  const layers = state.layers.slice();
  let appearance = state.appearance;
  for (const key of Object.keys(profile.details) as (keyof AppearanceDetails)[]) {
    // If another profile took over this field, repair its restore point instead of
    // changing the visible value. Removing profiles in either order then works.
    const owner = layers.findIndex((other, i) => i > index &&
      (key !== "bodyFont" || other.scheme === scheme) &&
      BUILTIN_PROFILES.some(item => item.name === other.name && Object.hasOwn(item.details, key)));
    if (owner < 0) {
      appearance = restoreDetail(appearance, layer, key, profile.details[key]);
    } else {
      const next = layers[owner]!;
      layers[owner] = { ...next, before: restoreDetail(next.before, layer, key, profile.details[key]) };
    }
  }
  layers.splice(index, 1);
  return { appearance, layers };
}

export interface AppearanceHistory {
  current: AppearanceState;
  past: AppearanceState[];
}

export function recordAppearance(history: AppearanceHistory, next: AppearanceState): AppearanceHistory {
  const { current, past } = history;
  const sameLayers = current.layers === next.layers || (!current.layers.length && !next.layers.length);
  if (sameLayers && sameAppearance(current.appearance, next.appearance)) return history;
  return { current: next, past: [...past.slice(1 - HISTORY_LIMIT), current] };
}

export function undoAppearanceChange(history: AppearanceHistory): AppearanceHistory {
  const current = history.past.at(-1);
  return current ? { current, past: history.past.slice(0, -1) } : history;
}

function parsePrefs(value: unknown) {
  return parseAppearance(JSON.stringify({ version: 1, appearance: value }));
}

export function readAppearanceState(): AppearanceState {
  const appearance = readStoredAppearance();
  const layers: Layer[] = [];
  try {
    const raw = localStorage.getItem(ACTIVE_PROFILES_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (!Array.isArray(data.layers)) return { appearance, layers };
      for (const entry of data.layers.slice(0, BUILTIN_PROFILES.length + 1)) {
        const profile = BUILTIN_PROFILES.find(p => p.name === entry?.name);
        const before = parsePrefs(entry?.before);
        if (!before || !profile || !["dark","light"].includes(entry.scheme) ||
          profileEnabled({ appearance, layers }, profile, entry.scheme)) continue;
        layers.push({ name: profile.name, scheme: entry.scheme, before });
      }
    } else {
      // Older versions stored only the resulting values. Reset just the matched
      // fields to defaults if the user turns off one of those legacy presets.
      for (const profile of BUILTIN_PROFILES) {
        const schemes: Scheme[] = appearance.details?.separate && profile.details.bodyFont ? ["light","dark"] : ["light"];
        for (const scheme of schemes) {
          if (isAppearanceProfileApplied(appearance, scheme, profile)) {
            layers.push({ name: profile.name, scheme, before: { ...appearance, details: { separate: appearance.details?.separate } } });
          }
        }
      }
    }
  } catch { /* Storage can be blocked or contain an invalid record. */ }
  return { appearance, layers };
}

export function writeAppearanceState(state: AppearanceState) {
  writeStoredAppearance(state.appearance);
  try {
    localStorage.setItem(ACTIVE_PROFILES_KEY, JSON.stringify({ layers: state.layers }));
  } catch { /* The current tab still has its in-memory undo history. */ }
}
