import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { writeAtomicSecure } from "./state-files.js";

export interface BrowserSession {
  sessionId: string;
  csrfToken: string;
  createdAt: number;
  lastSeenAt: number;
}

interface PersistedBrowserSession {
  sessionIdHash: string;
  csrfToken: string;
  createdAt: number;
  lastSeenAt: number;
}

function hashSessionId(sessionId: string): string {
  return createHash("sha256").update(sessionId, "utf8").digest("hex");
}

export interface AuthManagerOptions {
  controlToken?: string;
  /** Optional mode-0600 file path to preserve authenticated loopback browser sessions across daemon restarts. */
  sessionsFilePath?: string;
  /** Idle TTL for persisted browser sessions (default: 7 days). */
  sessionTtlMs?: number;
}

interface PendingHandoff {
  handoffCode: string;
  pairingCode: string;
  projectId?: string;
  expiresAt: number;
}

const HANDOFF_TTL_MS = 60_000;
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_TOUCH_PERSIST_INTERVAL_MS = 5 * 60 * 1000;
const MAX_PERSISTED_SESSIONS = 32;
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function safeEqualText(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

function generatePairingCode(): string {
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += PAIRING_ALPHABET[bytes[i]! % PAIRING_ALPHABET.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/**
 * Local authentication manager:
 * - High-entropy `controlToken` for CLI <-> daemon `/internal/*` calls
 * - Single-use 60s `handoffCode` + human-readable `pairingCode`
 * - `HttpOnly; SameSite=Strict` browser sessions + per-session CSRF token,
 *   optionally persisted in mode-0600 state dir so daemon restarts keep open tabs connected
 */
export class AuthManager {
  readonly controlToken: string;
  private readonly sessionsFilePath?: string;
  private readonly sessionTtlMs: number;
  private handoffs = new Map<string, PendingHandoff>();
  private pairingIndex = new Map<string, string>();
  private sessions = new Map<string, PersistedBrowserSession>();
  private lastPersistedTouchAt = new Map<string, number>();

  constructor(controlTokenOrOptions?: string | AuthManagerOptions) {
    const opts: AuthManagerOptions =
      typeof controlTokenOrOptions === "string"
        ? { controlToken: controlTokenOrOptions }
        : controlTokenOrOptions ?? {};
    this.controlToken = opts.controlToken || randomBytes(32).toString("hex");
    this.sessionsFilePath = opts.sessionsFilePath;
    this.sessionTtlMs = Math.max(60_000, opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS);
    this.loadPersistedSessions();
  }

  verifyControlToken(candidate: string | undefined): boolean {
    if (!candidate) return false;
    return safeEqualText(candidate, this.controlToken);
  }

  mintHandoff(projectId?: string): { handoffCode: string; pairingCode: string; expiresAt: number } {
    this.pruneExpiredHandoffs();
    const handoffCode = randomBytes(24).toString("base64url");
    const pairingCode = generatePairingCode();
    const expiresAt = Date.now() + HANDOFF_TTL_MS;
    const record: PendingHandoff = { handoffCode, pairingCode, projectId, expiresAt };
    this.handoffs.set(handoffCode, record);
    this.pairingIndex.set(pairingCode, handoffCode);
    return { handoffCode, pairingCode, expiresAt };
  }

  /**
   * Pre-registers a high-entropy single-use handoff code provisioned before a daemon restart.
   */
  seedHandoff(handoffCode: string, projectId?: string, ttlMs = 30_000): void {
    const clean = handoffCode.trim();
    if (!clean) return;
    this.pruneExpiredHandoffs();
    const pairingCode = generatePairingCode();
    const expiresAt = Date.now() + Math.max(5_000, ttlMs);
    const record: PendingHandoff = { handoffCode: clean, pairingCode, projectId, expiresAt };
    this.handoffs.set(clean, record);
    this.pairingIndex.set(pairingCode, clean);
  }

  exchangeCode(submittedCode: string): { session: BrowserSession; projectId?: string } | null {
    this.pruneExpiredHandoffs();
    const trimmed = submittedCode.trim();
    if (!trimmed) return null;

    let match: PendingHandoff | undefined;
    for (const [key, rec] of this.handoffs.entries()) {
      if (safeEqualText(key, trimmed)) {
        match = rec;
        break;
      }
    }

    if (!match) {
      const normalizedPairing = trimmed.toUpperCase();
      for (const [pairKey, handoffKey] of this.pairingIndex.entries()) {
        if (safeEqualText(pairKey, normalizedPairing)) {
          match = this.handoffs.get(handoffKey);
          break;
        }
      }
    }

    if (!match || match.expiresAt <= Date.now()) {
      return null;
    }

    // Single-use: invalidate both codes immediately
    this.handoffs.delete(match.handoffCode);
    this.pairingIndex.delete(match.pairingCode);

    const sessionId = randomBytes(24).toString("base64url");
    const sessionIdHash = hashSessionId(sessionId);
    const csrfToken = randomBytes(24).toString("base64url");
    const now = Date.now();
    const persisted: PersistedBrowserSession = {
      sessionIdHash,
      csrfToken,
      createdAt: now,
      lastSeenAt: now
    };
    this.sessions.set(sessionIdHash, persisted);
    this.lastPersistedTouchAt.set(sessionIdHash, now);
    this.pruneAndPersistSessions(now);
    const session: BrowserSession = {
      sessionId,
      csrfToken,
      createdAt: now,
      lastSeenAt: now
    };
    return { session, projectId: match.projectId };
  }

  getBrowserSession(sessionId: string | undefined): BrowserSession | null {
    if (!sessionId) return null;
    const sessionIdHash = hashSessionId(sessionId);
    const found = this.sessions.get(sessionIdHash);
    if (!found) return null;
    const now = Date.now();
    if (now - found.lastSeenAt > this.sessionTtlMs) {
      this.sessions.delete(sessionIdHash);
      this.lastPersistedTouchAt.delete(sessionIdHash);
      this.pruneAndPersistSessions(now);
      return null;
    }
    found.lastSeenAt = now;
    const lastSaved = this.lastPersistedTouchAt.get(sessionIdHash) ?? 0;
    if (this.sessionsFilePath && now - lastSaved >= SESSION_TOUCH_PERSIST_INTERVAL_MS) {
      this.lastPersistedTouchAt.set(sessionIdHash, now);
      this.pruneAndPersistSessions(now);
    }
    return {
      sessionId,
      csrfToken: found.csrfToken,
      createdAt: found.createdAt,
      lastSeenAt: found.lastSeenAt
    };
  }

  verifyCsrf(session: BrowserSession, headerToken: string | undefined): boolean {
    if (!headerToken) return false;
    return safeEqualText(headerToken, session.csrfToken);
  }

  flushPersistedSessions(): void {
    if (!this.sessionsFilePath || this.sessions.size === 0) return;
    const now = Date.now();
    let dirty = false;
    for (const [hash, rec] of this.sessions.entries()) {
      const saved = this.lastPersistedTouchAt.get(hash) ?? 0;
      if (rec.lastSeenAt > saved) {
        dirty = true;
        this.lastPersistedTouchAt.set(hash, rec.lastSeenAt);
      }
    }
    if (dirty) {
      this.pruneAndPersistSessions(now);
    }
  }

  revokeAllSessions(options?: { keepPersisted?: boolean }): void {
    this.sessions.clear();
    this.lastPersistedTouchAt.clear();
    this.handoffs.clear();
    this.pairingIndex.clear();
    if (!options?.keepPersisted && this.sessionsFilePath) {
      rmSync(this.sessionsFilePath, { force: true });
    }
  }

  private readPersistedSessionsFromDisk(now = Date.now()): {
    records: PersistedBrowserSession[];
    droppedExpired: boolean;
  } {
    const records: PersistedBrowserSession[] = [];
    let droppedExpired = false;
    if (!this.sessionsFilePath || !existsSync(this.sessionsFilePath)) {
      return { records, droppedExpired };
    }
    try {
      const raw = readFileSync(this.sessionsFilePath, "utf8");
      const parsed = JSON.parse(raw) as { sessions?: unknown };
      if (!parsed || !Array.isArray(parsed.sessions)) return { records, droppedExpired };
      for (const item of parsed.sessions) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Partial<PersistedBrowserSession>;
        if (
          typeof rec.sessionIdHash !== "string" ||
          !/^[0-9a-f]{64}$/i.test(rec.sessionIdHash) ||
          typeof rec.csrfToken !== "string" ||
          rec.csrfToken.length < 16 ||
          typeof rec.createdAt !== "number" ||
          typeof rec.lastSeenAt !== "number"
        ) {
          continue;
        }
        if (now - rec.lastSeenAt > this.sessionTtlMs) {
          droppedExpired = true;
          continue;
        }
        records.push({
          sessionIdHash: rec.sessionIdHash.toLowerCase(),
          csrfToken: rec.csrfToken,
          createdAt: rec.createdAt,
          lastSeenAt: rec.lastSeenAt
        });
      }
    } catch {
      // Ignore unreadable or corrupted session store; user can re-pair via piw.
    }
    return { records, droppedExpired };
  }

  private loadPersistedSessions(): void {
    const now = Date.now();
    const { records, droppedExpired } = this.readPersistedSessionsFromDisk(now);
    for (const rec of records) {
      this.sessions.set(rec.sessionIdHash, rec);
      this.lastPersistedTouchAt.set(rec.sessionIdHash, rec.lastSeenAt);
    }
    if (droppedExpired || this.sessions.size > MAX_PERSISTED_SESSIONS) {
      this.pruneAndPersistSessions(now);
    }
  }

  private pruneAndPersistSessions(now = Date.now()): void {
    for (const [hash, rec] of this.sessions.entries()) {
      if (now - rec.lastSeenAt > this.sessionTtlMs) {
        this.sessions.delete(hash);
        this.lastPersistedTouchAt.delete(hash);
      }
    }
    if (this.sessions.size > MAX_PERSISTED_SESSIONS) {
      const sorted = Array.from(this.sessions.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
      const keep = new Set(sorted.slice(0, MAX_PERSISTED_SESSIONS).map((s) => s.sessionIdHash));
      for (const hash of Array.from(this.sessions.keys())) {
        if (!keep.has(hash)) {
          this.sessions.delete(hash);
          this.lastPersistedTouchAt.delete(hash);
        }
      }
    }
    if (!this.sessionsFilePath) return;
    try {
      const payload = {
        version: 1,
        sessions: Array.from(this.sessions.values())
      };
      writeAtomicSecure(this.sessionsFilePath, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
    } catch {
      // Best-effort persistence; in-memory sessions still work.
    }
  }

  private pruneExpiredHandoffs(): void {
    const now = Date.now();
    for (const [key, rec] of this.handoffs.entries()) {
      if (rec.expiresAt <= now) {
        this.handoffs.delete(key);
        this.pairingIndex.delete(rec.pairingCode);
      }
    }
  }
}

export function hashProjectId(canonicalCwd: string): string {
  return createHash("sha256").update(canonicalCwd).digest("hex").slice(0, 12);
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) result[name] = decodeURIComponent(val);
  }
  return result;
}
