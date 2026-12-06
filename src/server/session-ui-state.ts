import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SessionActivityReason, SessionUiStatePatchRequest, SessionUiStateSnapshot } from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";

const MAX_TRACKED_SESSIONS = 2000;

interface PersistedSessionUiStateFile {
  version: 1;
  nextSeq: number;
  pinned: string[];
  activitySeq: Record<string, number>;
  readSeq: Record<string, number>;
  activityReason: Record<string, SessionActivityReason>;
  updatedAt: number;
}

function isValidReason(value: unknown): value is SessionActivityReason {
  return value === "completed" || value === "waiting_input" || value === "error";
}

function isValidSeqMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === "string" && k && typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[k] = Math.trunc(v);
    }
  }
  return out;
}

/**
 * Persistent UI metadata store (`<state-dir>/session-ui-state.json`) for pinned sessions and
 * monotonic unread cursors. Keeps `~/.pi/agent/sessions/*.jsonl` completely untouched.
 */
export class SessionUiStateStore {
  private readonly filePath?: string;
  private nextSeq = 1;
  private pinned: string[] = [];
  private activitySeq: Record<string, number> = {};
  private readSeq: Record<string, number> = {};
  private activityReason: Record<string, SessionActivityReason> = {};
  private updatedAt = Date.now();

  constructor(filePath?: string) {
    this.filePath = filePath;
    this.load();
  }

  private load(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, "utf8"));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const rec = parsed as Partial<PersistedSessionUiStateFile>;
    const pinnedSet = new Set<string>();
    if (Array.isArray(rec.pinned)) {
      for (const id of rec.pinned) {
        if (typeof id === "string" && id.trim()) pinnedSet.add(id.trim());
      }
    }
    this.pinned = Array.from(pinnedSet);
    this.activitySeq = isValidSeqMap(rec.activitySeq);
    this.readSeq = isValidSeqMap(rec.readSeq);
    this.activityReason = {};
    if (rec.activityReason && typeof rec.activityReason === "object" && !Array.isArray(rec.activityReason)) {
      for (const [k, v] of Object.entries(rec.activityReason)) {
        if (typeof k === "string" && k && isValidReason(v)) {
          this.activityReason[k] = v;
        }
      }
    }
    const maxExisting = Math.max(
      0,
      ...Object.values(this.activitySeq),
      ...Object.values(this.readSeq)
    );
    this.nextSeq =
      typeof rec.nextSeq === "number" && Number.isFinite(rec.nextSeq) && rec.nextSeq > maxExisting
        ? Math.trunc(rec.nextSeq)
        : maxExisting + 1;
    this.updatedAt = typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now();
  }

  private boundMaps(): void {
    const keys = new Set([
      ...Object.keys(this.activitySeq),
      ...Object.keys(this.readSeq),
      ...Object.keys(this.activityReason)
    ]);
    if (keys.size <= MAX_TRACKED_SESSIONS) return;
    const pinnedSet = new Set(this.pinned);
    const evictable = Array.from(keys)
      .filter((k) => !pinnedSet.has(k))
      .sort((a, b) => Math.max(this.activitySeq[a] ?? 0, this.readSeq[a] ?? 0) - Math.max(this.activitySeq[b] ?? 0, this.readSeq[b] ?? 0));
    const excess = keys.size - MAX_TRACKED_SESSIONS;
    for (const k of evictable.slice(0, excess)) {
      delete this.activitySeq[k];
      delete this.readSeq[k];
      delete this.activityReason[k];
    }
  }

  private persist(): void {
    this.boundMaps();
    if (!this.filePath) return;
    try {
      const dir = dirname(this.filePath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      const payload: PersistedSessionUiStateFile = {
        version: 1,
        nextSeq: this.nextSeq,
        pinned: [...this.pinned],
        activitySeq: { ...this.activitySeq },
        readSeq: { ...this.readSeq },
        activityReason: { ...this.activityReason },
        updatedAt: this.updatedAt
      };
      writeAtomicSecure(this.filePath, JSON.stringify(payload, null, 2) + "\n");
    } catch {
      // Do not crash daemon mutations if state persistence fails cleanly.
    }
  }

  getSnapshot(): SessionUiStateSnapshot {
    return {
      pinned: [...this.pinned],
      activitySeq: { ...this.activitySeq },
      readSeq: { ...this.readSeq },
      activityReason: { ...this.activityReason },
      updatedAt: this.updatedAt
    };
  }

  setPinned(id: string, pinned: boolean): SessionUiStateSnapshot {
    const cleanId = id.trim();
    if (!cleanId) return this.getSnapshot();
    const exists = this.pinned.includes(cleanId);
    if (pinned && !exists) {
      this.pinned = [cleanId, ...this.pinned];
      this.updatedAt = Date.now();
      this.persist();
    } else if (!pinned && exists) {
      this.pinned = this.pinned.filter((item) => item !== cleanId);
      this.updatedAt = Date.now();
      this.persist();
    }
    return this.getSnapshot();
  }

  recordActivity(id: string, reason: SessionActivityReason): SessionUiStateSnapshot {
    const cleanId = id.trim();
    if (!cleanId) return this.getSnapshot();
    const seq = this.nextSeq++;
    this.activitySeq[cleanId] = seq;
    this.activityReason[cleanId] = reason;
    this.updatedAt = Date.now();
    this.persist();
    return this.getSnapshot();
  }

  /**
   * Monotonically advances the read cursor for `id`. Never rolls backward on stale tab requests.
   */
  markRead(id: string, readSeq?: number): SessionUiStateSnapshot {
    const cleanId = id.trim();
    if (!cleanId) return this.getSnapshot();
    const currentRead = this.readSeq[cleanId] ?? 0;
    const latestActivity = this.activitySeq[cleanId] ?? 0;
    const candidate =
      typeof readSeq === "number" && Number.isFinite(readSeq) && readSeq >= 0
        ? Math.min(Math.trunc(readSeq), Math.max(latestActivity, currentRead))
        : latestActivity;
    const nextRead = Math.max(currentRead, candidate);
    if (nextRead > currentRead) {
      this.readSeq[cleanId] = nextRead;
      this.updatedAt = Date.now();
      this.persist();
    }
    return this.getSnapshot();
  }

  applyPatch(patch: SessionUiStatePatchRequest): SessionUiStateSnapshot {
    if (patch.action === "pin") return this.setPinned(patch.id, true);
    if (patch.action === "unpin") return this.setPinned(patch.id, false);
    return this.markRead(patch.id, patch.readSeq);
  }

  pruneDeleted(id: string): SessionUiStateSnapshot {
    const cleanId = id.trim();
    if (!cleanId) return this.getSnapshot();
    let changed = false;
    if (this.pinned.includes(cleanId)) {
      this.pinned = this.pinned.filter((item) => item !== cleanId);
      changed = true;
    }
    if (cleanId in this.activitySeq) {
      delete this.activitySeq[cleanId];
      changed = true;
    }
    if (cleanId in this.readSeq) {
      delete this.readSeq[cleanId];
      changed = true;
    }
    if (cleanId in this.activityReason) {
      delete this.activityReason[cleanId];
      changed = true;
    }
    if (changed) {
      this.updatedAt = Date.now();
      this.persist();
    }
    return this.getSnapshot();
  }
}
