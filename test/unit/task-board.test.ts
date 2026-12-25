import { mkdtempSync, realpathSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTaskNodeRelayPrompt,
  TaskBoardStore
} from "../../src/server/task-board-store.js";
import { parseGoalInvocation, parsePlanInvocation } from "../../src/shared/prompt-invocations.js";
import { isToolAllowedInReadOnly } from "../../extensions/permission-guard.mjs";

const tempDirs: string[] = [];

function makeTempWorkspace(prefix = "pi-studio-task-board-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("M9 TaskBoardStore, DAG invariants & Goal/Plan flags", () => {
  it("projects diamond DAG layers, ready flags, newlyReadyNodes, and board auto-completion", async () => {
    const ws = makeTempWorkspace();
    const store = new TaskBoardStore();

    const board = await store.createBoard(ws, {
      boardId: "diamond-dag",
      title: "Diamond Architecture Refactor",
      summary: "Split storage and API layers then wire UI",
      nodes: [
        { id: "T1", title: "Define shared schema", description: "Types in shared/types.ts" },
        { id: "T2", title: "Implement storage", dependsOn: ["T1"] },
        { id: "T3", title: "Implement HTTP routes", dependsOn: ["T1"] },
        { id: "T4", title: "Connect frontend panel", dependsOn: ["T2", "T3"] }
      ]
    });

    expect(board.status).toBe("active");
    expect(board.stats).toMatchObject({
      total: 4,
      done: 0,
      ready: 1,
      requiredRemaining: 4
    });

    const byId = new Map(board.nodes.map((n) => [n.id, n]));
    expect(byId.get("T1")).toMatchObject({ layer: 0, ready: true, unresolvedDeps: [] });
    expect(byId.get("T2")).toMatchObject({ layer: 1, ready: false, unresolvedDeps: ["T1"] });
    expect(byId.get("T3")).toMatchObject({ layer: 1, ready: false, unresolvedDeps: ["T1"] });
    expect(byId.get("T4")).toMatchObject({ layer: 2, ready: false, unresolvedDeps: ["T2", "T3"] });

    // Completing T1 unblocks both T2 and T3 simultaneously
    const step1 = await store.updateNode(ws, "diamond-dag", "T1", {
      status: "done",
      contractNotes: "Added TaskBoardView & TaskNodeStatus in src/shared/types.ts",
      changedFiles: ["src/shared/types.ts"],
      verificationResult: "npm run typecheck passed"
    });
    expect(step1.newlyReadyNodes.map((n) => n.id)).toEqual(["T2", "T3"]);
    expect(step1.board.stats.ready).toBe(2);

    // Completing T2 alone does NOT unblock T4 yet
    const step2 = await store.updateNode(ws, "diamond-dag", "T2", {
      status: "done",
      contractNotes: "TaskBoardStore persists atomic JSON under .pi/tasks/"
    });
    expect(step2.newlyReadyNodes).toEqual([]);

    // Completing T3 now unblocks T4
    const step3 = await store.updateNode(ws, "diamond-dag", "T3", {
      status: "done",
      contractNotes: "Exposed /api/projects/:id/tasks REST endpoints"
    });
    expect(step3.newlyReadyNodes.map((n) => n.id)).toEqual(["T4"]);

    // Relay prompt for T4 includes transitive upstream contractNotes from T1, T2, and T3
    const relayPrompt = buildTaskNodeRelayPrompt(step3.board, "T4");
    expect(relayPrompt).toContain("Added TaskBoardView & TaskNodeStatus");
    expect(relayPrompt).toContain("TaskBoardStore persists atomic JSON");
    expect(relayPrompt).toContain("Exposed /api/projects/:id/tasks REST endpoints");
    expect(relayPrompt).toContain("[T4] Connect frontend panel");

    // Completing T4 transitions the whole board to "completed"
    const step4 = await store.updateNode(ws, "diamond-dag", "T4", {
      status: "done"
    });
    expect(step4.board.status).toBe("completed");
    expect(step4.board.stats.requiredRemaining).toBe(0);
  });

  it("rejects self-dependencies, cyclic dependencies, and dangling dependency IDs", async () => {
    const ws = makeTempWorkspace();
    const store = new TaskBoardStore();

    await expect(
      store.createBoard(ws, {
        boardId: "self-cycle",
        title: "Self Cycle",
        nodes: [{ id: "T1", title: "Loop", dependsOn: ["T1"] }]
      })
    ).rejects.toThrow(/不能依赖自身/);

    await expect(
      store.createBoard(ws, {
        boardId: "dangling-dep",
        title: "Dangling",
        nodes: [{ id: "T1", title: "Missing upstream", dependsOn: ["T99"] }]
      })
    ).rejects.toThrow(/不存在的前置节点/);

    await expect(
      store.createBoard(ws, {
        boardId: "three-cycle",
        title: "Three Node Cycle",
        nodes: [
          { id: "T1", title: "A", dependsOn: ["T3"] },
          { id: "T2", title: "B", dependsOn: ["T1"] },
          { id: "T3", title: "C", dependsOn: ["T2"] }
        ]
      })
    ).rejects.toThrow(/存在环路/);
  });

  it("enforces boardId sanitization, authorizedRoots confinement, and symlink escape protection", async () => {
    const ws = makeTempWorkspace();
    const outside = makeTempWorkspace("pi-studio-outside-");
    const store = new TaskBoardStore();

    await expect(
      store.createBoard(ws, { boardId: "../escape", title: "Bad ID" })
    ).rejects.toThrow(/无效的任务板 ID/);

    await expect(
      store.createBoard(outside, { boardId: "valid-id", title: "Outside Root" }, [ws])
    ).rejects.toThrow(/超出当前会话授权项目范围/);

    if (process.platform !== "win32") {
      const wsSym = makeTempWorkspace("pi-studio-symlink-ws-");
      mkdirSync(join(wsSym, ".pi"), { recursive: true });
      symlinkSync(outside, join(wsSym, ".pi", "tasks"));
      await expect(
        store.createBoard(wsSym, { boardId: "sym-escape", title: "Symlink Escape" }, [wsSym])
      ).rejects.toThrow(/符号链接/);
    }
  });

  it("serializes concurrent writes without losing parallel node additions", async () => {
    const ws = makeTempWorkspace();
    const store = new TaskBoardStore();
    await store.createBoard(ws, {
      boardId: "concurrent-board",
      title: "Concurrent Stress"
    });

    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.addNode(ws, "concurrent-board", {
          id: `N${i + 1}`,
          title: `Parallel Task ${i + 1}`
        })
      )
    );

    const finalBoard = store.getBoard(ws, "concurrent-board");
    expect(finalBoard.nodes).toHaveLength(8);
    expect(finalBoard.nodes.map((n) => n.id).sort()).toEqual([
      "N1",
      "N2",
      "N3",
      "N4",
      "N5",
      "N6",
      "N7",
      "N8"
    ]);
  });

  it("converts approved StructuredPlanPayload into a sequential DAG and enforces /goal board gate", async () => {
    const ws = makeTempWorkspace();
    const store = new TaskBoardStore();

    const board = await store.createBoardFromPlan(ws, {
      title: "Add Auth Middleware",
      summary: "Introduce JWT verification and route guards",
      steps: [
        { title: "Implement verifyJwt in src/auth/jwt.ts", detail: "Parse and verify HMAC signature" },
        { title: "Protect src/server/routes.ts", detail: "Attach middleware to private routes" }
      ],
      files: [
        { path: "src/auth/jwt.ts", action: "create" },
        { path: "src/server/routes.ts", action: "modify" }
      ],
      verification: ["npm run typecheck", "npm test"],
      risks: []
    });

    expect(board.nodes).toHaveLength(2);
    expect(board.nodes[0]).toMatchObject({
      id: "T1",
      dependsOn: [],
      ownedPaths: ["src/auth/jwt.ts"],
      ready: true
    });
    expect(board.nodes[1]).toMatchObject({
      id: "T2",
      dependsOn: ["T1"],
      ownedPaths: ["src/server/routes.ts"],
      verification: "npm run typecheck ; npm test",
      ready: false
    });

    const blockedVerdict = store.inspectGoalBoardGate(ws, [ws], board.id);
    expect(blockedVerdict.ok).toBe(false);
    expect(blockedVerdict.remainingNodes?.map((n) => n.id)).toEqual(["T1", "T2"]);

    await store.updateNode(ws, board.id, "T1", { status: "done" });
    await store.updateNode(ws, board.id, "T2", { status: "skipped" });

    const passedVerdict = store.inspectGoalBoardGate(ws, [ws], board.id);
    expect(passedVerdict.ok).toBe(true);
  });

  it("enforces read-only mode on bridge mutations and parses --board in /goal and /plan approve", async () => {
    const ws = makeTempWorkspace();
    const store = new TaskBoardStore();
    await store.createBoard(ws, {
      boardId: "ro-board",
      title: "Read Only Test",
      nodes: [{ id: "T1", title: "Step 1" }]
    });

    expect(isToolAllowedInReadOnly("task_board")).toBe(true);

    const listRes = await store.executeBridgeRequest({
      workspaceRoot: ws,
      authorizedRoots: [ws],
      readOnly: true,
      payload: { action: "list" }
    });
    expect(listRes.ok).toBe(true);

    const getRes = await store.executeBridgeRequest({
      workspaceRoot: ws,
      authorizedRoots: [ws],
      readOnly: true,
      payload: { action: "get", boardId: "ro-board" }
    });
    expect(getRes.ok).toBe(true);

    const blockedMut = await store.executeBridgeRequest({
      workspaceRoot: ws,
      authorizedRoots: [ws],
      readOnly: true,
      payload: { action: "complete_node", boardId: "ro-board", nodeId: "T1" }
    });
    expect(blockedMut.ok).toBe(false);
    expect(String(blockedMut.error)).toContain("只读模式");

    expect(parseGoalInvocation("/goal --board ro-board --max-rounds 12 Finish everything")).toEqual({
      action: "start",
      boardId: "ro-board",
      maxRounds: 12,
      objective: "Finish everything"
    });

    expect(parsePlanInvocation("/plan approve --rev 2 --goal --board ro-board")).toEqual({
      action: "approve",
      topic: "",
      revision: 2,
      goal: true,
      boardId: "ro-board"
    });
  });
});
