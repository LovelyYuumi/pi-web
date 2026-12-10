import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuthManager } from "../../src/server/auth.js";
import { isBlockedSecretFile } from "../../src/server/turn-file-store.js";

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("AuthManager persisted browser sessions", () => {
  it("persists hashed session IDs across restarts and never writes raw cookies to disk", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-auth-persist-"));
    tmpDirs.push(dir);
    const sessionsFile = path.join(dir, "browser-sessions.json");

    const first = new AuthManager({ sessionsFilePath: sessionsFile });
    const { handoffCode } = first.mintHandoff("proj-1");
    const exchanged = first.exchangeCode(handoffCode);
    expect(exchanged).not.toBeNull();
    expect(fs.existsSync(sessionsFile)).toBe(true);

    // Raw cookie value must never be stored on disk; only its SHA-256 digest is persisted.
    const rawDisk = fs.readFileSync(sessionsFile, "utf8");
    expect(rawDisk).not.toContain(exchanged!.session.sessionId);
    const expectedHash = createHash("sha256").update(exchanged!.session.sessionId, "utf8").digest("hex");
    expect(rawDisk).toContain(expectedHash);

    // Simulate graceful daemon shutdown/restart: flush lastSeenAt, clear in-memory sessions, keep persisted store.
    first.flushPersistedSessions();
    first.revokeAllSessions({ keepPersisted: true });
    expect(first.getBrowserSession(exchanged!.session.sessionId)).toBeNull();

    // New daemon loads persisted sessions and accepts the existing browser cookie + CSRF token.
    const second = new AuthManager({ sessionsFilePath: sessionsFile });
    const restored = second.getBrowserSession(exchanged!.session.sessionId);
    expect(restored).not.toBeNull();
    expect(second.verifyCsrf(restored!, exchanged!.session.csrfToken)).toBe(true);

    // Explicit full revocation removes the persisted store as well.
    second.revokeAllSessions();
    expect(fs.existsSync(sessionsFile)).toBe(false);
    const third = new AuthManager({ sessionsFilePath: sessionsFile });
    expect(third.getBrowserSession(exchanged!.session.sessionId)).toBeNull();
  });

  it("prunes expired sessions on load", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-auth-ttl-"));
    tmpDirs.push(dir);
    const sessionsFile = path.join(dir, "browser-sessions.json");
    const rawId = "expired-session-token-1234567890";
    const sessionIdHash = createHash("sha256").update(rawId, "utf8").digest("hex");
    const staleTs = Date.now() - 10 * 60 * 1000;
    fs.writeFileSync(
      sessionsFile,
      JSON.stringify({
        version: 1,
        sessions: [
          {
            sessionIdHash,
            csrfToken: "expired-csrf-token-1234567890",
            createdAt: staleTs,
            lastSeenAt: staleTs
          }
        ]
      }),
      { mode: 0o600 }
    );

    const auth = new AuthManager({ sessionsFilePath: sessionsFile, sessionTtlMs: 60_000 });
    expect(auth.getBrowserSession(rawId)).toBeNull();
  });

  it("blocks browser-sessions.json, control.token, and their temp files in file preview/write guards", () => {
    expect(isBlockedSecretFile("/Users/demo/.pi/studio/browser-sessions.json")).toBe(true);
    expect(isBlockedSecretFile("/Users/demo/.pi/studio/browser-sessions.json.tmp.123.456.abc")).toBe(true);
    expect(isBlockedSecretFile("/Users/demo/.pi/studio/control.token")).toBe(true);
    expect(isBlockedSecretFile("/Users/demo/.pi/studio/control.token.tmp.123.456.abc")).toBe(true);
    expect(isBlockedSecretFile("/Users/demo/.pi/agent/auth.json")).toBe(true);
    expect(isBlockedSecretFile("/Users/demo/project/README.md")).toBe(false);
  });
});
