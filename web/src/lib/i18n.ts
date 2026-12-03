import { useSyncExternalStore } from "preact/compat";
import type { ThinkingLevel } from "@shared/types";
import { serverPatterns } from "./server-messages.en";

export type Language = "zh-CN" | "en";
const STORAGE_KEY = "pi-web-language";
const listeners = new Set<() => void>();

function readLanguage(): Language {
  try { return localStorage.getItem(STORAGE_KEY) === "en" ? "en" : "zh-CN"; }
  catch { return "zh-CN"; }
}
let language: Language = "zh-CN";
let requested: Language = language;
let english: Readonly<Record<string, string>> | undefined;
export const currentLanguage = () => language;

async function apply(next: Language) {
  requested = next;
  if (next === "en" && !english) {
    try { english = (await import("./messages.en")).english; }
    catch { return; }
    if (requested !== next) return;
  }
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (language === next) return;
  language = next;
  for (const listener of listeners) listener();
}

export function selectLanguage(next: Language) {
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* Storage is optional. */ }
  return apply(next);
}

export function loadSavedLanguage() {
  return apply(readLanguage());
}

function storageChanged(event: StorageEvent) {
  if (event.key === STORAGE_KEY || event.key === null) apply(readLanguage());
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener("storage", storageChanged);
    void loadSavedLanguage();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", storageChanged);
  };
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, currentLanguage);
}

function format(message: string, values: unknown[]) {
  return values.length ? message.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)] ?? "")) : message;
}

/** Only call with app-owned copy. Interpolated names, paths and message content stay verbatim. */
export function uiText(source: string, ...values: unknown[]): string {
  return format(language === "en" && english && Object.hasOwn(english, source) ? english[source]! : source, values);
}

const thinkingLabels: Record<ThinkingLevel, string> = {
  off: "关", minimal: "极简", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大"
};

export function thinkingLevelText(level: ThinkingLevel): string {
  return uiText(thinkingLabels[level] ?? level);
}

const patterns = Object.entries(serverPatterns).map(([key, translation]) => {
  const parts = key.split(/\{\d+\}/g).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return { match: new RegExp("^" + parts.join("([\\s\\S]*?)") + "$"), translation };
});
export function serverText(source: string | undefined): string {
  if (!source || language !== "en") return source ?? "";
  if (english && Object.hasOwn(english, source)) return english[source]!;
  for (const pattern of patterns) {
    const found = pattern.match.exec(source);
    if (found) return format(pattern.translation, found.slice(1));
  }
  return source;
}
