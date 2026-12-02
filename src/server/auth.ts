import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export interface BrowserSession {
  sessionId: string;
  csrfToken: string;
  createdAt: number;
  lastSeenAt: number;
}

interface PendingHandoff {
  handoffCode: string;
  pairingCode: string;
  projectId?: string;
  expiresAt: number;
}

const HANDOFF_TTL_MS = 60_000;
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
 * - In-memory `HttpOnly; SameSite=Strict` browser sessions + per-session CSRF token
 */
export class AuthManager {
  readonly controlToken: string;
  private handoffs = new Map<string, PendingHandoff>();
  private pairingIndex = new Map<string, string>();
  private sessions = new Map<string, BrowserSession>();

  constructor(controlToken?: string) {
    this.controlToken = controlToken || randomBytes(32).toString("hex");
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
    const csrfToken = randomBytes(24).toString("base64url");
    const now = Date.now();
    const session: BrowserSession = {
      sessionId,
      csrfToken,
      createdAt: now,
      lastSeenAt: now
    };
    this.sessions.set(sessionId, session);
    return { session, projectId: match.projectId };
  }

  getBrowserSession(sessionId: string | undefined): BrowserSession | null {
    if (!sessionId) return null;
    const found = this.sessions.get(sessionId);
    if (!found) return null;
    found.lastSeenAt = Date.now();
    return found;
  }

  verifyCsrf(session: BrowserSession, headerToken: string | undefined): boolean {
    if (!headerToken) return false;
    return safeEqualText(headerToken, session.csrfToken);
  }

  revokeAllSessions(): void {
    this.sessions.clear();
    this.handoffs.clear();
    this.pairingIndex.clear();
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
