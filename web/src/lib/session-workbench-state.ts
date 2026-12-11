import type { Turn } from "@shared/types";
import type { WorkbenchTab } from "../components/WorkbenchPane";

export interface HistoricalTurnTarget {
  turnId: string;
  userEntryId?: string;
  assistantLeafEntryId?: string;
}

export function captureHistoricalTurn(turn: Turn): HistoricalTurnTarget {
  return { turnId: turn.id, userEntryId: turn.userEntryId, assistantLeafEntryId: turn.assistantLeafEntryId };
}

export function resolveHistoricalTurn(turns: readonly Turn[], target: HistoricalTurnTarget): Turn | undefined {
  // A turn ID is a route, not an identity. Never infer a missing native entry from that route.
  if (typeof target.userEntryId !== "string" || !target.userEntryId) return undefined;
  const turn = turns.find((turn) => turn.id === target.turnId);
  return turn?.userEntryId === target.userEntryId && turn.assistantLeafEntryId === target.assistantLeafEntryId
    ? turn : undefined;
}

export type WorkbenchChangesScope = "session" | "git" | "compare" | "log";

export interface SessionWorkbenchTabState {
  tabs: WorkbenchTab[];
  activeTabId: string;
  mdSourceMode: Record<string, boolean>;
  htmlSourceMode: Record<string, boolean>;
  changesScope?: WorkbenchChangesScope;
  reviewTurn?: HistoricalTurnTarget | null;
  /** Legacy saved state: a route without a native identity cannot be reopened. */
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
  const { reviewTurnId, reviewTurn = reviewTurnId ? { turnId: reviewTurnId } : null, ...tabs } = entry.tabs;
  return { ...copyTabState(tabs), reviewTurn: reviewTurn && { ...reviewTurn } };
}

export function saveSessionWorkbenchTabs(key: string, tabsState: SessionWorkbenchTabState): void {
  if (!key || tabsState.tabs.length === 0) return;
  hydrateFromSessionStorage();
  const prev = stateMap.get(key) ?? {};
  touch(key, { ...prev, tabs: copyTabState(tabsState) });
}

function copyTabState(state: SessionWorkbenchTabState): SessionWorkbenchTabState {
  return {
    ...state,
    tabs: state.tabs.map((t) => t.turnDiff ? { ...t, turnDiff: { ...t.turnDiff } } : { ...t }),
    mdSourceMode: { ...state.mdSourceMode },
    htmlSourceMode: { ...state.htmlSourceMode },
    ...(state.reviewTurn ? { reviewTurn: { ...state.reviewTurn } } : {})
  };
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
