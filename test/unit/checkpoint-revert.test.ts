import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as stateFiles from "../../src/server/state-files.js";
import { captureToolPreSnapshot } from "../../extensions/turn-file-tracker.mjs";
import { reconcileInterruptedCheckpointJournals, TurnFileStore } from "../../src/server/turn-file-store.js";
import { FileConflictError } from "../../src/server/workspace-inspector.js";

const tempDirs: string[] = [];

function makeWorkspace(): { root: string; snapDir: string; journalDir: string; store: TurnFileStore } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-checkpoint-"));
  tempDirs.push(base);
  const rawRepo = path.join(base, "repo");
  const snapDir = path.join(base, "snap");
  fs.mkdirSync(rawRepo, { recursive: true });
  fs.mkdirSync(snapDir, { recursive: true });
  const root = fs.realpathSync.native(rawRepo);
  const journalDir = path.join(base, "checkpoint-journal");
  const store = new TurnFileStore({
    cwd: root,
    getProject: () => ({
      projectId: "p1",
      name: "demo",
      cwd: root,
      defaultFolderId: "f1",
      folders: [{ folderId: "f1", name: "repo", path: root, addedAt: Date.now() }],
      addedAt: Date.now(),
      lastOpenedAt: Date.now()
    })
  });
  return { root, snapDir, journalDir, store };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("§7.2 Atomic Joint Checkpoint Revert (Two-Phase Preflight + Journal + Compensation)", () => {
  it("preflights multi-turn tail edits, refuses 100% atomically on any conflict, compensates on tree failure, and commits cleanly", () => {
    const { root, snapDir, journalDir, store } = makeWorkspace();
    const fileA = path.join(root, "a.ts");
    const fileB = path.join(root, "b.ts");
    fs.writeFileSync(fileA, "export const v = 0;\n", "utf8");

    const mutate = (turnId: string, callId: string, relPath: string, nextContent: string, ts: number) => {
      captureToolPreSnapshot({
        snapDir,
        toolCallId: callId,
        toolName: "write",
        rawPath: relPath,
        cwd: root,
        authorizedRoots: [root]
      });
      fs.writeFileSync(path.join(root, relPath), nextContent, "utf8");
      store.recordToolMutation({
        turnId,
        startedAt: ts,
        snapDir,
        toolCallId: callId,
        toolName: "write",
        filePath: relPath
      });
    };

    // Turn 1 edits fileA: 0 -> 1
    mutate("t1", "c1", "a.ts", "export const v = 1;\n", 1000);
    // Turn 2 edits fileA: 1 -> 2
    mutate("t2", "c2", "a.ts", "export const v = 2;\n", 2000);
    // Turn 3 edits fileA: 2 -> 3 AND creates fileB
    mutate("t3", "c3", "a.ts", "export const v = 3;\n", 3000);
    mutate("t3", "c4", "b.ts", "export const b = true;\n", 3000);

    // External modification to fileB -> Phase 1 preflight MUST fail atomically with 0 bytes modified
    fs.writeFileSync(fileB, "export const b = 'externally edited';\n", "utf8");
    const blocked = store.preflightAtomicTailRevert(["t2", "t3"]);
    expect(blocked.ok).toBe(false);
    expect(blocked.blockers.some((b) => b.code === "file_conflict" && b.path === "b.ts")).toBe(true);
    // File A MUST still be untouched
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 3;\n");

    // Restore fileB to expected post-t3 state -> preflight passes cleanly!
    fs.writeFileSync(fileB, "export const b = true;\n", "utf8");
    const preflight = store.preflightAtomicTailRevert(["t2", "t3"]);
    expect(preflight.ok).toBe(true);
    expect(preflight.plannedFiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "a.ts", action: "restore", turnCount: 2 }),
        expect.objectContaining({ path: "b.ts", action: "delete", turnCount: 1 })
      ])
    );

    // Phase 2 write + simulated tree-nav failure -> compensation restores BOTH a.ts and b.ts and removes journal!
    const applied = store.applyAtomicTailPlan(preflight.planItems, {
      journalDir,
      sessionKey: "p1:s1",
      originalLeafId: "leaf-t3",
      targetLeafId: "leaf-t1"
    });
    expect(applied.journalPath && fs.existsSync(applied.journalPath)).toBe(true);
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 1;\n");
    expect(fs.existsSync(fileB)).toBe(false);

    const comp = store.compensateAtomicTailPlan(applied.mutatedItems, applied.journalPath);
    expect(comp.ok).toBe(true);
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 3;\n");
    expect(fs.readFileSync(fileB, "utf8")).toBe("export const b = true;\n");
    expect(applied.journalPath && fs.existsSync(applied.journalPath)).toBe(false);

    // Concurrent mutation between Phase 1 and Phase 2 -> throws FileConflictError before writing a single byte!
    const preflight2 = store.preflightAtomicTailRevert(["t2", "t3"]);
    fs.writeFileSync(fileA, "export const v = 999;\n", "utf8");
    expect(() =>
      store.applyAtomicTailPlan(preflight2.planItems, {
        journalDir,
        sessionKey: "p1:s1",
        originalLeafId: "leaf-t3",
        targetLeafId: "leaf-t1"
      })
    ).toThrow(FileConflictError);
    expect(fs.existsSync(fileB)).toBe(true);

    // Happy-path Phase 2 + commit -> restores fileA to v=1, deletes fileB, removes journal!
    fs.writeFileSync(fileA, "export const v = 3;\n", "utf8");
    const preflight3 = store.preflightAtomicTailRevert(["t2", "t3"]);
    const applied3 = store.applyAtomicTailPlan(preflight3.planItems, {
      journalDir,
      sessionKey: "p1:s1",
      originalLeafId: "leaf-t3",
      targetLeafId: "leaf-t1"
    });
    store.commitAtomicTailPlan(preflight3.planItems, applied3.journalPath);
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const v = 1;\n");
    expect(fs.existsSync(fileB)).toBe(false);
    expect(applied3.journalPath && fs.existsSync(applied3.journalPath)).toBe(false);
  });

  it.each([false, true])("reports compensation on a mid-apply write failure (compensation fails: %s)", (failCompensation) => {
    const { root, snapDir, journalDir, store } = makeWorkspace();
    const first = path.join(root, "first.txt");
    const second = path.join(root, "second.txt");
    for (const relPath of ["first.txt", "second.txt"]) {
      const file = path.join(root, relPath);
      fs.writeFileSync(file, "before\n");
      captureToolPreSnapshot({ snapDir, toolCallId: relPath, toolName: "write", rawPath: relPath, cwd: root, authorizedRoots: [root] });
      fs.writeFileSync(file, "after\n");
      store.recordToolMutation({ turnId: "t1", startedAt: 1000, snapDir, toolCallId: relPath, toolName: "write", filePath: relPath });
    }
    const plan = store.preflightAtomicTailRevert(["t1"]);
    expect(plan.ok).toBe(true);
    const rename = stateFiles.renameAtomicWithRetry;
    let applyFailed = false;
    const injected = vi.spyOn(stateFiles, "renameAtomicWithRetry").mockImplementation((from, to) => {
      if (to === second) {
        applyFailed = true;
        throw new Error("injected apply error");
      }
      if (to === first && applyFailed && failCompensation) throw new Error("injected compensation error");
      return rename(from, to);
    });
    try {
      expect(() => store.applyAtomicTailPlan(plan.planItems, {
        journalDir, sessionKey: "p1:s1", originalLeafId: "leaf-t1", targetLeafId: "leaf-before"
      })).toThrow(failCompensation
        ? /injected apply error.*部分文件补偿失败.*first\.txt/
        : /injected apply error.*已自动补偿恢复全部磁盘文件/);
    } finally {
      injected.mockRestore();
    }
    expect(fs.readFileSync(first, "utf8")).toBe(failCompensation ? "before\n" : "after\n");
    expect(fs.readFileSync(second, "utf8")).toBe("after\n");
    const journals = fs.readdirSync(journalDir);
    if (failCompensation) {
      expect(journals).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(journalDir, journals[0]!), "utf8"))).toMatchObject({
        status: "compensation_failed", failedPaths: ["first.txt"]
      });
    } else {
      expect(journals).toEqual([]);
    }
  });

  it("blocks rollback across manual inter-turn edits and recovers interrupted journals on startup", () => {
    const { root, snapDir, journalDir, store } = makeWorkspace();
    const fileA = path.join(root, "a.ts");
    fs.writeFileSync(fileA, "v0\n", "utf8");

    const runTurn = (turnId: string, callId: string, nextContent: string, ts: number) => {
      captureToolPreSnapshot({
        snapDir,
        toolCallId: callId,
        toolName: "write",
        rawPath: "a.ts",
        cwd: root,
        authorizedRoots: [root]
      });
      fs.writeFileSync(fileA, nextContent, "utf8");
      store.recordToolMutation({
        turnId,
        startedAt: ts,
        snapDir,
        toolCallId: callId,
        toolName: "write",
        filePath: "a.ts"
      });
    };

    runTurn("t1", "c1", "v1\n", 1000);
    // Manual edit between Turn 1 and Turn 2!
    fs.writeFileSync(fileA, "v1-manual\n", "utf8");
    runTurn("t2", "c2", "v2\n", 2000);

    // Inter-turn manual edit breaks chain continuity -> must fail closed instead of silently wiping manual work
    const broken = store.preflightAtomicTailRevert(["t1", "t2"]);
    expect(broken.ok).toBe(false);
    expect(broken.blockers.some((b) => b.code === "file_conflict" && b.path === "a.ts")).toBe(true);

    // Simulate a daemon crash mid-apply leaving a `status: "applying"` journal on disk
    const preSingle = store.preflightAtomicTailRevert(["t2"]);
    expect(preSingle.ok).toBe(true);
    const applied = store.applyAtomicTailPlan(preSingle.planItems, {
      journalDir,
      sessionKey: "p1:s1",
      originalLeafId: "leaf-2",
      targetLeafId: "leaf-1"
    });
    expect(fs.readFileSync(fileA, "utf8")).toBe("v1-manual\n");
    expect(applied.journalPath && fs.existsSync(applied.journalPath)).toBe(true);

    // Startup crash reconciliation restores fileA back to pre-revert backup ("v2\n") and deletes the journal
    const rec = reconcileInterruptedCheckpointJournals(journalDir, [root]);
    expect(rec.recovered).toBe(1);
    expect(rec.failed).toBe(0);
    expect(fs.readFileSync(fileA, "utf8")).toBe("v2\n");
    expect(applied.journalPath && fs.existsSync(applied.journalPath)).toBe(false);
  });
});
