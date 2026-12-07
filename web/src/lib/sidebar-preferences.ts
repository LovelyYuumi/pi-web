export const SIDEBAR_EXPANDED_KEY = "pi-web-sidebar-expanded:v1";
export const SIDEBAR_PROJECT_ORDER_KEY = "pi-web-sidebar-project-order:v1";
export const SIDEBAR_SESSION_ORDER_KEY = "pi-web-sidebar-session-order:v1";

const MAX_PERSISTED_PROJECTS = 300;
const MAX_PERSISTED_SESSIONS_PER_PROJECT = 500;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function getStore(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function readJson(key: string, storage?: StorageLike | null): unknown {
  const store = getStore(storage);
  if (!store) return undefined;
  try {
    const raw = store.getItem(key);
    if (!raw) return undefined;
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown, storage?: StorageLike | null): void {
  const store = getStore(storage);
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

export function readSidebarExpanded(storage?: StorageLike | null): Record<string, boolean> {
  const raw = readJson(SIDEBAR_EXPANDED_KEY, storage);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (typeof key === "string" && key && typeof val === "boolean") {
      out[key] = val;
    }
  }
  return out;
}

export function writeSidebarExpanded(map: Record<string, boolean>, storage?: StorageLike | null): void {
  const entries = Object.entries(map)
    .filter(([k, v]) => typeof k === "string" && k.length > 0 && typeof v === "boolean")
    .slice(-MAX_PERSISTED_PROJECTS);
  writeJson(SIDEBAR_EXPANDED_KEY, Object.fromEntries(entries), storage);
}

export function readProjectOrder(storage?: StorageLike | null): string[] {
  const raw = readJson(SIDEBAR_PROJECT_ORDER_KEY, storage);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out.slice(0, MAX_PERSISTED_PROJECTS);
}

export function writeProjectOrder(order: readonly string[], storage?: StorageLike | null): void {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of order) {
    if (typeof id === "string" && id && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  writeJson(SIDEBAR_PROJECT_ORDER_KEY, clean.slice(0, MAX_PERSISTED_PROJECTS), storage);
}

export function readSessionOrderByProject(storage?: StorageLike | null): Record<string, string[]> {
  const raw = readJson(SIDEBAR_SESSION_ORDER_KEY, storage);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [projectId, list] of Object.entries(raw)) {
    if (!projectId || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const item of list) {
      if (typeof item === "string" && item && !seen.has(item)) {
        seen.add(item);
        clean.push(item);
      }
    }
    if (clean.length > 0) out[projectId] = clean.slice(0, MAX_PERSISTED_SESSIONS_PER_PROJECT);
  }
  return out;
}

export function writeSessionOrderByProject(
  map: Record<string, string[]>,
  storage?: StorageLike | null
): void {
  const out: Record<string, string[]> = {};
  for (const [projectId, list] of Object.entries(map).slice(-MAX_PERSISTED_PROJECTS)) {
    if (!projectId || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const item of list) {
      if (typeof item === "string" && item && !seen.has(item)) {
        seen.add(item);
        clean.push(item);
      }
    }
    if (clean.length > 0) out[projectId] = clean.slice(0, MAX_PERSISTED_SESSIONS_PER_PROJECT);
  }
  writeJson(SIDEBAR_SESSION_ORDER_KEY, out, storage);
}

/**
 * Orders items according to `savedOrder`. Unknown items stay in their incoming relative order:
 * - `unknownPosition: "end"` appends new projects at the bottom.
 * - `unknownPosition: "start"` places newly created sessions at the top of their group.
 */
export function applySavedOrder<T>(
  items: readonly T[],
  getKey: (item: T) => string,
  savedOrder: readonly string[] | undefined,
  unknownPosition: "start" | "end" = "end"
): T[] {
  if (!savedOrder || savedOrder.length === 0 || items.length <= 1) return [...items];
  const byKey = new Map<string, T>();
  for (const item of items) byKey.set(getKey(item), item);
  const rank = new Map<string, number>();
  savedOrder.forEach((id, idx) => rank.set(id, idx));

  const known: T[] = [];
  const unknown: T[] = [];
  for (const item of items) {
    if (rank.has(getKey(item))) known.push(item);
    else unknown.push(item);
  }
  known.sort((a, b) => (rank.get(getKey(a)) ?? 0) - (rank.get(getKey(b)) ?? 0));
  return unknownPosition === "start" ? [...unknown, ...known] : [...known, ...unknown];
}

export function reorderIds(ids: readonly string[], fromIndex: number, toIndex: number): string[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= ids.length ||
    toIndex >= ids.length
  ) {
    return [...ids];
  }
  const next = [...ids];
  const [moved] = next.splice(fromIndex, 1);
  if (moved !== undefined) next.splice(toIndex, 0, moved);
  return next;
}
