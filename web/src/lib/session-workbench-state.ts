import type { WorkbenchTab } from "../components/WorkbenchPane";

export type WorkbenchChangesScope = "session" | "git" | "compare" | "log";

export interface SessionWorkbenchTabState {
  tabs: WorkbenchTab[];
  activeTabId: string;
  mdSourceMode: Record<string, boolean>;
  htmlSourceMode: Record<string, boolean>;
  changesScope?: WorkbenchChangesScope;
  reviewTurnId?: string | null;
  selectedReviewPath?: string;
  treeScope?: "all" | "changed";
}

export interface SessionWorkbenchPaneState {
  open: boolean;
  maximized: boolean;
}

interface StoredSessionWorkbenchEntry {
  pane?: SessionWorkbenchPaneState;
  tabs?: SessionWorkbenchTabState;
}

const MAX_SESSION_WORKBENCH_ENTRIES = 32;
const STORAGE_KEY = "pi-studio:session-workbench-state:v1";

const stateMap = new Map<string, StoredSessionWorkbenchEntry>();
let hydratedFromStorage = false;

function hydrateFromSessionStorage(): void {
  if (hydratedFromStorage) return;
  hydratedFromStorage = true;
  if (typeof sessionStorage === "undefined") return;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Array<[string, StoredSessionWorkbenchEntry]>;
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (!Array.isArray(item) || typeof item[0] !== "string" || !item[1] || typeof item[1] !== "object") continue;
      stateMap.set(item[0], item[1]);
    }
    trimLru();
  } catch {
    // Ignore storage corruption or private-browsing restrictions.
  }
}

function persistToSessionStorage(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(stateMap.entries())));
  } catch {
    // Ignore quota or private-browsing restrictions.
  }
}

function trimLru(): void {
  while (stateMap.size > MAX_SESSION_WORKBENCH_ENTRIES) {
    const oldest = stateMap.keys().next().value;
    if (oldest === undefined) break;
    stateMap.delete(oldest);
  }
}

function touch(key: string, entry: StoredSessionWorkbenchEntry): void {
  stateMap.delete(key);
  stateMap.set(key, entry);
  trimLru();
  persistToSessionStorage();
}

export function resolveSessionWorkbenchKey(snapshot: {
  projectId: string;
  sessionKey: string;
  sessionId?: string | null;
  worktree?: { worktreeId?: string } | null;
}): string {
  const base = snapshot.sessionId
    ? `${snapshot.projectId}:${snapshot.sessionId}`
    : snapshot.sessionKey;
  return snapshot.worktree?.worktreeId ? `${base}:wt:${snapshot.worktree.worktreeId}` : base;
}

/**
 * Migrates saved workbench state when a draft session receives its persisted `sessionId`.
 */
export function migrateSessionWorkbenchState(fromKey: string, toKey: string): void {
  if (!fromKey || !toKey || fromKey === toKey) return;
  hydrateFromSessionStorage();
  const existing = stateMap.get(fromKey);
  if (!existing) return;
  if (!stateMap.has(toKey)) {
    stateMap.delete(fromKey);
    touch(toKey, existing);
  } else {
    stateMap.delete(fromKey);
    persistToSessionStorage();
  }
}

export function getSessionWorkbenchPane(key: string): SessionWorkbenchPaneState | undefined {
  if (!key) return undefined;
  hydrateFromSessionStorage();
  const entry = stateMap.get(key);
  if (!entry?.pane) return undefined;
  // Refresh LRU recency on read
  stateMap.delete(key);
  stateMap.set(key, entry);
  return { ...entry.pane };
}

export function saveSessionWorkbenchPane(key: string, pane: SessionWorkbenchPaneState): void {
  if (!key) return;
  hydrateFromSessionStorage();
  const prev = stateMap.get(key) ?? {};
  touch(key, {
    ...prev,
    pane: { open: Boolean(pane.open), maximized: Boolean(pane.maximized) }
  });
}

export function getSessionWorkbenchTabs(key: string): SessionWorkbenchTabState | undefined {
  if (!key) return undefined;
  hydrateFromSessionStorage();
  const entry = stateMap.get(key);
  if (!entry?.tabs || !Array.isArray(entry.tabs.tabs) || entry.tabs.tabs.length === 0) return undefined;
  stateMap.delete(key);
  stateMap.set(key, entry);
  return {
    ...entry.tabs,
    tabs: entry.tabs.tabs.map((t) => ({ ...t })),
    mdSourceMode: { ...entry.tabs.mdSourceMode },
    htmlSourceMode: { ...entry.tabs.htmlSourceMode }
  };
}

export function saveSessionWorkbenchTabs(key: string, tabsState: SessionWorkbenchTabState): void {
  if (!key || tabsState.tabs.length === 0) return;
  hydrateFromSessionStorage();
  const prev = stateMap.get(key) ?? {};
  touch(key, {
    ...prev,
    tabs: {
      tabs: tabsState.tabs.map((t) => ({ ...t })),
      activeTabId: tabsState.activeTabId,
      mdSourceMode: { ...tabsState.mdSourceMode },
      htmlSourceMode: { ...tabsState.htmlSourceMode },
      ...(tabsState.changesScope ? { changesScope: tabsState.changesScope } : {}),
      ...(tabsState.reviewTurnId !== undefined ? { reviewTurnId: tabsState.reviewTurnId } : {}),
      ...(tabsState.selectedReviewPath !== undefined ? { selectedReviewPath: tabsState.selectedReviewPath } : {}),
      ...(tabsState.treeScope ? { treeScope: tabsState.treeScope } : {})
    }
  });
}

export function clearSessionWorkbenchState(): void {
  stateMap.clear();
  hydratedFromStorage = true;
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}
