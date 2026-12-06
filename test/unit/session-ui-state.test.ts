import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionUiStateStore } from "../../src/server/session-ui-state.js";

describe("SessionUiStateStore", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeStateFile(): string {
    const dir = mkdtempSync(join(tmpdir(), "piw-ui-state-"));
    dirs.push(dir);
    return join(dir, "session-ui-state.json");
  }

  it("pins and unpins sessions idempotently without duplicates", () => {
    const file = makeStateFile();
    const store = new SessionUiStateStore(file);

    store.setPinned("proj1:/tmp/a.jsonl", true);
    store.setPinned("proj1:/tmp/b.jsonl", true);
    store.setPinned("proj1:/tmp/a.jsonl", true);

    expect(store.getSnapshot().pinned).toEqual(["proj1:/tmp/b.jsonl", "proj1:/tmp/a.jsonl"]);

    store.applyPatch({ action: "unpin", id: "proj1:/tmp/a.jsonl" });
    expect(store.getSnapshot().pinned).toEqual(["proj1:/tmp/b.jsonl"]);
  });

  it("advances activitySeq and enforces monotonic markRead cursors", () => {
    const file = makeStateFile();
    const store = new SessionUiStateStore(file);

    const s1 = store.recordActivity("sess-1", "waiting_input");
    const seq1 = s1.activitySeq["sess-1"];
    expect(seq1).toBe(1);
    expect(s1.activityReason["sess-1"]).toBe("waiting_input");

    const s2 = store.recordActivity("sess-1", "completed");
    const seq2 = s2.activitySeq["sess-1"];
    expect(seq2).toBeGreaterThan(seq1);

    // Mark read up to latest
    const s3 = store.applyPatch({ action: "mark_read", id: "sess-1" });
    expect(s3.readSeq["sess-1"]).toBe(seq2);

    // Stale client tab tries to mark read with an older cursor (seq1): must NOT roll backward
    const s4 = store.applyPatch({ action: "mark_read", id: "sess-1", readSeq: seq1 });
    expect(s4.readSeq["sess-1"]).toBe(seq2);

    // Out-of-bounds future readSeq clamps to latestActivity rather than pre-acknowledging future events
    const s5 = store.recordActivity("sess-1", "error");
    const seq3 = s5.activitySeq["sess-1"];
    const s6 = store.markRead("sess-1", 99999);
    expect(s6.readSeq["sess-1"]).toBe(seq3);
  });

  it("persists to disk and reloads cleanly while pruning deleted sessions", () => {
    const file = makeStateFile();
    const store1 = new SessionUiStateStore(file);
    store1.setPinned("sess-keep", true);
    store1.setPinned("sess-del", true);
    store1.recordActivity("sess-del", "completed");
    store1.markRead("sess-del");

    expect(existsSync(file)).toBe(true);
    const persistedRaw = JSON.parse(readFileSync(file, "utf8")) as { pinned: string[] };
    expect(persistedRaw.pinned).toContain("sess-del");

    store1.pruneDeleted("sess-del");

    const store2 = new SessionUiStateStore(file);
    const snap = store2.getSnapshot();
    expect(snap.pinned).toEqual(["sess-keep"]);
    expect(snap.activitySeq["sess-del"]).toBeUndefined();
    expect(snap.readSeq["sess-del"]).toBeUndefined();
    expect(snap.activityReason["sess-del"]).toBeUndefined();

    // Subsequent sequence numbers stay strictly monotonic across reloads
    const nextSnap = store2.recordActivity("sess-keep", "completed");
    expect(nextSnap.activitySeq["sess-keep"]).toBeGreaterThanOrEqual(2);
  });
});
