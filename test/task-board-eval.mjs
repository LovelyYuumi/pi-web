import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";
import { RuntimeManager } from "../dist/server/runtime-manager.js";

const piBin = process.env.PI_WEB_PI_BIN;
if (!piBin) {
  console.error("PI_WEB_PI_BIN is required (run via `node scripts/test-real-pi.mjs`).");
  process.exit(1);
}

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-studio-m9-task-dag-eval-")));
const ws = path.join(root, "workspace");
const agentDir = path.join(root, "agent");
const sessionsDir = path.join(root, "sessions");
for (const d of [ws, path.join(ws, "src"), agentDir, sessionsDir]) {
  mkdirSync(d, { recursive: true });
}

writeFileSync(path.join(ws, "src", "auth.ts"), "export const AUTH_V1 = true;\n", "utf8");

const sessionASysPrompts = [];
let phase1Step = 0;
let phase2Step = 0;
let phase3Step = 0;
let phase4Step = 0;
let sawUpstreamContractNoteInSessionB = false;

const mock = await startMockOpenAiServer({
  nextTool(body) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    const sysMsg = msgs.find((m) => m.role === "system");
    const sysText = sysMsg
      ? Array.isArray(sysMsg.content)
        ? sysMsg.content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("")
        : String(sysMsg.content ?? "")
      : "";

    const last = msgs.at(-1);
    const allUserTexts = msgs
      .filter((m) => m.role === "user")
      .map((m) =>
        Array.isArray(m.content)
          ? m.content.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ")
          : String(m.content ?? "")
      )
      .join("\n");
    const lastUserRaw = msgs.findLast((m) => m.role === "user")?.content;
    const lastUserText = Array.isArray(lastUserRaw)
      ? lastUserRaw.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ")
      : String(lastUserRaw ?? "");

    // Phase 1 (Session A): create 2-node DAG board & complete T1 with contractNotes
    if (lastUserText.includes("EVAL_M9_PHASE_1")) {
      if (sysText) sessionASysPrompts.push(sysText);
      if (phase1Step === 0 && last?.role !== "tool") {
        phase1Step = 1;
        return {
          name: "task_board",
          args: {
            action: "create",
            boardId: "auth-dag",
            title: "Auth Token Pipeline",
            summary: "Migrate token signer and route verifier",
            nodes: [
              { id: "T1", title: "Create token signer", description: "Export signAccessToken" },
              { id: "T2", title: "Wire route verifier", description: "Consume signer contract", dependsOn: ["T1"] }
            ]
          }
        };
      }
      if (phase1Step === 1 && last?.role === "tool") {
        phase1Step = 2;
        return {
          name: "task_board",
          args: {
            action: "complete_node",
            boardId: "auth-dag",
            nodeId: "T1",
            contractNotes: "Exported signAccessToken(sub: string): string using HMAC-SHA256 in src/auth.ts",
            changedFiles: ["src/auth.ts"],
            verificationResult: "tsc --noEmit exited 0"
          }
        };
      }
      return undefined;
    }

    // Phase 2 (Session A in read-only mode): `get` succeeds, `complete_node` is blocked
    if (lastUserText.includes("EVAL_M9_PHASE_2_READONLY")) {
      if (phase2Step === 0 && last?.role !== "tool") {
        phase2Step = 1;
        return {
          name: "task_board",
          args: { action: "get", boardId: "auth-dag" }
        };
      }
      if (phase2Step === 1 && last?.role === "tool") {
        phase2Step = 2;
        return {
          name: "task_board",
          args: {
            action: "complete_node",
            boardId: "auth-dag",
            nodeId: "T2",
            contractNotes: "Should be blocked in read-only mode"
          }
        };
      }
      return undefined;
    }

    // Phase 3 (Session A `/goal --board auth-dag` premature goal_complete while T2 is still todo)
    if (allUserTexts.includes("EVAL_M9_PHASE_3_GOAL_GATE")) {
      if (phase3Step === 0 && last?.role !== "tool") {
        phase3Step = 1;
        return {
          name: "goal_complete",
          args: {
            summary: "Attempt premature completion while T2 is still pending",
            verification: "tsc --noEmit"
          }
        };
      }
      // After goal_complete is rejected by the task board gate, call goal_blocked once so the turn finishes cleanly
      if (phase3Step === 1 && last?.role === "tool") {
        phase3Step = 2;
        return {
          name: "goal_blocked",
          args: {
            reason: "Handing off T2 to clean relay Session B"
          }
        };
      }
      return undefined;
    }

    // Phase 4 (Brand-new clean Session B): reads T1 contractNotes from disk, completes T2, and passes goal_complete!
    if (allUserTexts.includes("EVAL_M9_PHASE_4_RELAY_SESSION_B")) {
      if (phase4Step === 0 && last?.role !== "tool") {
        phase4Step = 1;
        return {
          name: "task_board",
          args: { action: "get", boardId: "auth-dag" }
        };
      }
      if (phase4Step === 1 && last?.role === "tool") {
        const toolText = typeof last.content === "string" ? last.content : JSON.stringify(last.content ?? "");
        if (toolText.includes("Exported signAccessToken(sub: string): string")) {
          sawUpstreamContractNoteInSessionB = true;
        }
        phase4Step = 2;
        return {
          name: "task_board",
          args: {
            action: "complete_node",
            boardId: "auth-dag",
            nodeId: "T2",
            contractNotes: "Wired verifyAccessToken middleware consuming signAccessToken contract",
            changedFiles: ["src/middleware.ts"],
            verificationResult: "vitest auth suite green"
          }
        };
      }
      if (phase4Step === 2 && last?.role === "tool") {
        phase4Step = 3;
        return {
          name: "goal_complete",
          args: {
            summary: "Completed all DAG nodes across Session A and clean relay Session B",
            verification: "vitest auth suite green"
          }
        };
      }
      return undefined;
    }

    return undefined;
  }
});

writeFileSync(
  path.join(agentDir, "settings.json"),
  JSON.stringify({ defaultProvider: "local-mock", defaultModel: "mock-gpt" }, null, 2)
);
writeFileSync(
  path.join(agentDir, "models.json"),
  JSON.stringify(
    {
      providers: {
        "local-mock": {
          baseUrl: mock.baseUrl,
          apiKey: "mock-key",
          api: "openai-completions",
          models: [{ id: "mock-gpt", name: "Mock GPT", input: ["text"], contextWindow: 128000, maxTokens: 4096 }]
        }
      }
    },
    null,
    2
  )
);

const runtimes = new RuntimeManager({
  piBin,
  idleTimeoutMs: 0,
  agentDirOverride: agentDir,
  sessionDirOverride: sessionsDir,
  offline: true
});

const waitIdle = async (rt, minTurns = 1) => {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const snap = rt.getSnapshot();
    const lastTurn = snap.turns.at(-1);
    if (
      snap.turns.length >= minTurns &&
      !snap.isStreaming &&
      snap.pendingDialogs.length === 0 &&
      lastTurn &&
      lastTurn.status !== "running"
    ) {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  const debugSnap = rt.getSnapshot();
  throw new Error(
    `Timed out waiting for turn idle: isStreaming=${debugSnap.isStreaming} turns=${debugSnap.turns.length} dialogs=${JSON.stringify(debugSnap.pendingDialogs)} status=${debugSnap.statusLabel} lastTurn=${JSON.stringify(debugSnap.turns.at(-1))}`
  );
};

try {
  const { projectId } = runtimes.registerProject(ws);
  const sessionA = await runtimes.openProjectDefaultSession(projectId);
  await sessionA.ensureStarted();

  // 1. Session A creates 2-node DAG and completes T1 with contractNotes
  await sessionA.sendPrompt({ message: "EVAL_M9_PHASE_1 create board and finish T1" });
  const snap1 = await waitIdle(sessionA);
  const p1Calls = snap1.turns.at(-1)?.toolCalls ?? [];
  assert.equal(p1Calls.length, 2, "Session A must run create + complete_node");
  assert.ok(p1Calls.every((c) => !c.isError), "Both task_board calls in Session A must succeed");
  assert.ok(p1Calls[1].previewText.includes("Newly unblocked ready node(s): T2"), "Completing T1 must unblock T2");

  // Verify Prompt Cache prefix stability across task_board mutations
  assert.ok(sessionASysPrompts.length >= 2, "Must capture system prompts across Session A tool loop");
  assert.equal(
    sessionASysPrompts[0],
    sessionASysPrompts.at(-1),
    "System prompt must remain byte-identical across task_board writes (Prompt Cache preserved)"
  );
  assert.equal(
    sessionASysPrompts.at(-1).includes("signAccessToken"),
    false,
    "Task board contractNotes must never pollute fixed system prompt"
  );

  // 2. Read-only mode allows `get` and blocks `complete_node`
  await sessionA.setPermissionMode("read-only");
  await sessionA.sendPrompt({ message: "EVAL_M9_PHASE_2_READONLY inspect and attempt write" });
  const snap2 = await waitIdle(sessionA);
  const p2Calls = snap2.turns.at(-1)?.toolCalls ?? [];
  assert.equal(p2Calls.length, 2);
  assert.equal(p2Calls[0].isError, false, "task_board(get) must succeed in read-only mode");
  assert.equal(p2Calls[1].isError, true, "task_board(complete_node) must be blocked in read-only mode");
  await sessionA.setPermissionMode("standard");

  // 3. `/goal --board auth-dag` hard-blocks `goal_complete` while T2 is still `todo`
  const turnsBeforeGoal = sessionA.getSnapshot().turns.length;
  await sessionA.sendPrompt({ message: "/goal --board auth-dag EVAL_M9_PHASE_3_GOAL_GATE" });
  const snap3 = await waitIdle(sessionA, turnsBeforeGoal + 1);
  const p3Calls = snap3.turns.flatMap((t) => t.toolCalls ?? []);
  const prematureComplete = p3Calls.find((c) => c.toolName === "goal_complete");
  assert.ok(prematureComplete, "Session A must attempt goal_complete");
  assert.equal(prematureComplete.isError, true, "goal_complete must be hard-blocked while T2 is unfinished");
  assert.ok(
    prematureComplete.previewText.includes("T2"),
    "goal_complete rejection must explicitly name remaining node T2"
  );

  // Destroy Session A completely to prove zero in-memory coupling
  await sessionA.shutdown("unload");

  // 4. Spawn a brand-new clean Session B (zero chat history from Session A), inherit T1 contractNotes, complete T2 & finish /goal
  const sessionB = await runtimes.createDraftSession(projectId);
  await sessionB.ensureStarted();
  assert.equal(sessionB.getSnapshot().turns.length, 0, "Session B must start with a completely clean context");

  await sessionB.sendPrompt({
    message: "/goal --board auth-dag EVAL_M9_PHASE_4_RELAY_SESSION_B"
  });
  const snapB = await waitIdle(sessionB, 1);
  const bCalls = snapB.turns.flatMap((t) => t.toolCalls ?? []);
  const finalGoalComplete = bCalls.find((c) => c.toolName === "goal_complete");

  assert.equal(sawUpstreamContractNoteInSessionB, true, "Session B must read T1 contractNotes from .pi/tasks/auth-dag.json");
  assert.ok(finalGoalComplete && !finalGoalComplete.isError, "goal_complete must succeed once T2 is done");

  const boardFilePath = path.join(ws, ".pi", "tasks", "auth-dag.json");
  assert.equal(existsSync(boardFilePath), true, ".pi/tasks/auth-dag.json must exist on disk");
  const diskBoard = JSON.parse(readFileSync(boardFilePath, "utf8"));
  assert.equal(diskBoard.status, "completed", "Disk board must transition to completed");
  assert.equal(
    diskBoard.nodes.every((n) => n.status === "done"),
    true,
    "All DAG nodes on disk must be done"
  );

  console.log(
    JSON.stringify({
      crossSessionRelayOk: true,
      goalGateBlockedPendingNodeOk: true,
      goalGatePassedWhenCompleteOk: true,
      readOnlyGuardOk: true,
      promptCacheIntact: sessionASysPrompts[0] === sessionASysPrompts.at(-1)
    })
  );
} finally {
  await runtimes.shutdownAll().catch(() => {});
  await mock.close().catch(() => {});
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
}
