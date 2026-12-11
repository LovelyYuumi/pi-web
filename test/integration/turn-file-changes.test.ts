import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startPiWebServer } from "../../src/daemon.js";
import type {
  CheckpointPreviewResponse, RegisteredProject, SessionSnapshot, TurnFileChangeSummary,
  TurnFileDiffResponse, TurnRevertResponse, WsServerMessage
} from "../../src/shared/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_PI = path.resolve(__dirname, "../fixtures/fake-pi.mjs");
const FAKE_TURN_CONCURRENCY = path.resolve(__dirname, "../fixtures/fake-turn-concurrency.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

async function authClient(serverUrl: string, code: string) {
  const res = await fetch(`${serverUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: serverUrl },
    body: JSON.stringify({ code })
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const { csrfToken } = (await res.json()) as { csrfToken: string };
  return {
    cookie,
    csrfToken,
    headers: {
      "Content-Type": "application/json",
      Origin: serverUrl,
      Cookie: cookie,
      "x-pi-web-csrf": csrfToken
    }
  };
}

function b64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

type ToolStep =
  | { kind: "git-status" }
  | { kind: "shell-append"; path: string; text: string }
  | { kind: "edit"; path: string; before: string; after: string };
type HeldTurn = { turnId: string; dialogId: string };

function messageType<T extends WsServerMessage["type"]>(type: T) {
  return (message: WsServerMessage): message is Extract<WsServerMessage, { type: T }> => message.type === type;
}

function initRepo(repo: string, files: Record<string, string>) {
  fs.mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init");
  git("config", "core.autocrlf", "false");
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), content);
  git("add", ".");
  git("-c", "user.name=Tester", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-m", "init");
}

async function concurrencyHarness(primaryFiles: Record<string, string>, linkedFiles?: Record<string, string>) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-overlap-")));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 }));
  const primary = path.join(tmp, "primary");
  const linked = path.join(tmp, "linked-repo");
  initRepo(primary, primaryFiles);
  if (linkedFiles) initRepo(linked, linkedFiles);

  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    piBin: FAKE_TURN_CONCURRENCY,
    agentDirOverride: path.join(tmp, "agent"),
    sessionDirOverride: path.join(tmp, "sessions"),
    stateDir: path.join(tmp, "state"),
    writeStateFiles: false,
    idleTimeoutMs: 0,
    offline: true
  });
  cleanups.push(() => server.stop());
  const project = server.runtimes.registerProject(primary);
  const projectUrl = `/api/projects/${project.projectId}`;
  const client = await authClient(server.url, server.auth.mintHandoff(project.projectId).handoffCode);
  const get = (url: string) => fetch(`${server.url}${url}`, { headers: { Cookie: client.cookie } });
  const post = (url: string, body: object) => fetch(`${server.url}${url}`, {
    method: "POST", headers: client.headers, body: JSON.stringify(body)
  });

  let bFolderId = project.defaultFolderId;
  if (linkedFiles) {
    const added = await post(`${projectUrl}/folders`, { path: linked });
    expect(added.status).toBe(200);
    const { project: updated } = await added.json() as { project: RegisteredProject };
    bFolderId = updated.folders.find((folder) => folder.path === linked)!.folderId;
  }

  async function open(label: string, folderId: string) {
    const res = await post(`${projectUrl}/sessions/new`, { folderId });
    expect(res.status).toBe(200);
    const { snapshot: initial } = await res.json() as { snapshot: SessionSnapshot };
    const { sessionKey } = initial;
    const url = `/api/sessions/${encodeURIComponent(sessionKey)}`;
    const messages: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    cleanups.push(() => ws.terminate());
    ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    await waitFor(() => messages.some((m) => m.type === "snapshot"), `${label} WS subscribed`);

    const snapshot = async () => {
      const res = await get(`${url}/snapshot`);
      expect(res.status).toBe(200);
      return ((await res.json()) as { snapshot: SessionSnapshot }).snapshot;
    };
    const turnUrl = (turnId: string) => `${url}/turns/${encodeURIComponent(turnId)}`;
    const diff = (turnId: string, file: string) => get(`${turnUrl(turnId)}/diff?path=${encodeURIComponent(file)}`);

    async function hold(steps: ToolStep[]): Promise<HeldTurn> {
      const mark = messages.length;
      const response = await post(`${url}/prompt`, {
        message: JSON.stringify({ steps, expectedRepoCount: linkedFiles ? 2 : 1 })
      });
      expect(response.status, `${label} prompt`).toBe(200);
      const gate = () => messages.slice(mark).filter(messageType("dialog_request"))
        .find(({ dialog }) => dialog.title === "Ready to settle");
      await waitFor(() => Boolean(gate()), `${label} tools recorded and settlement gate reached`);
      const turn = (await snapshot()).turns.at(-1)!;
      expect(turn.status).toBe("waiting_input");
      return { turnId: turn.id, dialogId: gate()!.dialog.id };
    }

    async function finish(held: HeldTurn, fencePath: string) {
      const mark = messages.length;
      const response = await post(`${url}/extension-ui`, { dialogId: held.dialogId, confirmed: true });
      expect(response.status, `${label} gate release`).toBe(200);
      const finished = () => messages.slice(mark).filter(messageType("task_finished"))
        .find((m) => m.sessionKey === sessionKey);
      await waitFor(() => Boolean(finished()), `${label} task_finished`);
      expect(finished()!.outcome).toBe("completed");
      // task_finished can precede the Git sweep. The Diff endpoint awaits it,
      // even when this path has no recorded change (404).
      const fence = await diff(held.turnId, fencePath);
      expect([200, 404]).toContain(fence.status);
      await fence.arrayBuffer();
      await waitFor(
        () => messages.slice(mark).some((m) => m.type === "turns_sync" &&
          m.turns.some((t) => t.id === held.turnId && t.userEntryId && t.assistantLeafEntryId)),
        `${label} settled turn mapped to the persisted session tree`
      );
      const settled = await snapshot();
      const turn = settled.turns.find((t) => t.id === held.turnId)!;
      expect(turn.status).toBe("completed");

      const pingAt = messages.length;
      ws.send(JSON.stringify({ type: "ping" }));
      await waitFor(() => messages.slice(pingAt).some((m) => m.type === "pong"), `${label} WS drained after finalization`);
      const update = messages.filter(messageType("turn_upsert")).findLast((m) => m.turn.id === held.turnId);
      expect(update?.turn).toMatchObject({ status: "completed", fileChanges: turn.fileChanges });
      expect(update?.sessionFileChanges).toEqual(settled.sessionFileChanges);
      return { turn, snapshot: settled };
    }

    return {
      initial, snapshot, hold, finish, diff, messages,
      revert: (turnId: string) => post(`${turnUrl(turnId)}/revert`, {}),
      preview: (turnId: string) => get(`${url}/checkpoint/preview?turnId=${encodeURIComponent(turnId)}`),
      checkpoint: (preview: CheckpointPreviewResponse) => post(`${url}/checkpoint/revert`, {
        turnId: preview.targetTurnId, expectedLeafId: preview.activeLeafId, planFingerprint: preview.planFingerprint
      })
    };
  }

  const a = await open("A", project.defaultFolderId);
  const b = await open("B", bFolderId);
  expect(a.initial.sessionKey).not.toBe(b.initial.sessionKey);
  expect(a.initial.cwd).toBe(primary);
  expect(b.initial.cwd).toBe(linkedFiles ? linked : primary);
  return { a, b, primary, linked, bFolderId };
}

type ConcurrencySession = Awaited<ReturnType<typeof concurrencyHarness>>["a"];
type SettledTurn = Awaited<ReturnType<ConcurrencySession["finish"]>>;

async function settlePair(
  first: "A" | "B",
  a: ConcurrencySession, aTurn: HeldTurn, aPath: string,
  b: ConcurrencySession, bTurn: HeldTurn, bPath: string
): Promise<[SettledTurn, SettledTurn]> {
  if (first === "A") {
    const aResult = await a.finish(aTurn, aPath);
    expect((await b.snapshot()).turns.at(-1)).toMatchObject({ id: bTurn.turnId, status: "waiting_input" });
    return [aResult, await b.finish(bTurn, bPath)];
  }
  const bResult = await b.finish(bTurn, bPath);
  expect((await a.snapshot()).turns.at(-1)).toMatchObject({ id: aTurn.turnId, status: "waiting_input" });
  return [await a.finish(aTurn, aPath), bResult];
}

function expectChanges(result: SettledTurn, files: Array<Partial<TurnFileChangeSummary>>) {
  for (const changes of [result.turn.fileChanges, result.snapshot.sessionFileChanges]) {
    expect(changes).toHaveLength(files.length);
    for (const file of files) {
      expect(changes).toContainEqual(expect.objectContaining({ kind: "edited", ...file }));
    }
  }
}

async function readDiff(session: ConcurrencySession, turnId: string, file: string) {
  const response = await session.diff(turnId, file);
  expect(response.status).toBe(200);
  return await response.json() as TurnFileDiffResponse;
}

async function expectNoDiff(session: ConcurrencySession, turnId: string, file: string) {
  const response = await session.diff(turnId, file);
  expect(response.status).toBe(404);
  await response.arrayBuffer();
}

describe.each(["A", "B"] as const)("Overlapping SessionRuntime turns: %s settles first", (first) => {
  it("keeps an unmentioned linked repo's shell changes in the session using it as cwd", async () => {
    const { a, b, primary, linked } = await concurrencyHarness({ "main.txt": "main\n" }, { "linked.txt": "base\n" });
    const aTurn = await a.hold([{ kind: "git-status" }]);
    // B must use Shell too: an explicit edit claim would mask failure of the linked-root guard.
    const bTurn = await b.hold([{ kind: "shell-append", path: "linked.txt", text: "from B\n" }]);
    const foreignPath = path.join(linked, "linked.txt");
    const [aResult, bResult] = await settlePair(first, a, aTurn, foreignPath, b, bTurn, "linked.txt");
    expectChanges(aResult, []);
    expectChanges(bResult, [{ path: "linked.txt", source: "shell", revertible: false }]);
    await expectNoDiff(a, aTurn.turnId, foreignPath);
    expect((await readDiff(b, bTurn.turnId, "linked.txt")).diff).toContain("+from B");
    expect(fs.readFileSync(path.join(primary, "main.txt"), "utf8")).toBe("main\n");
    expect(fs.readFileSync(foreignPath, "utf8")).toBe("base\nfrom B\n");
  });

  it("does not let A's same-repo shell sweep claim B's explicit edit", async () => {
    const { a, b, primary } = await concurrencyHarness({ "a.txt": "base A\n", "b.txt": "base B\n" });
    const aTurn = await a.hold([{ kind: "shell-append", path: "a.txt", text: "from A\n" }]);
    const bTurn = await b.hold([{ kind: "edit", path: "b.txt", before: "base B\n", after: "from B\n" }]);
    const [aResult, bResult] = await settlePair(first, a, aTurn, "a.txt", b, bTurn, "b.txt");
    expectChanges(aResult, [{ path: "a.txt", source: "shell", revertible: false }]);
    expectChanges(bResult, [{ path: "b.txt", source: "edit", revertible: true }]);
    await expectNoDiff(a, aTurn.turnId, "b.txt");
    expect((await readDiff(a, aTurn.turnId, "a.txt")).diff).toContain("+from A");
    expect((await readDiff(b, bTurn.turnId, "b.txt")).diff).toContain("+from B");
    expect(fs.readFileSync(path.join(primary, "a.txt"), "utf8")).toBe("base A\nfrom A\n");
    expect(fs.readFileSync(path.join(primary, "b.txt"), "utf8")).toBe("from B\n");
  });

  it("keeps A's same-file diff, blocks joint rollback, and skips only the shared file on ordinary revert", async () => {
    const { a, b, primary } = await concurrencyHarness({ "shared.txt": "shared base\n", "a-only.txt": "private base\n" });
    // Give the target turn a real parent leaf so the checkpoint can reach file preflight.
    const seed = await a.finish(await a.hold([]), "shared.txt");
    expect(seed.turn.assistantLeafEntryId).toEqual(expect.any(String));
    const aTurn = await a.hold([
      { kind: "git-status" },
      { kind: "edit", path: "shared.txt", before: "shared base\n", after: "shared from A\n" },
      { kind: "edit", path: "a-only.txt", before: "private base\n", after: "private from A\n" }
    ]);
    const bTurn = await b.hold([{ kind: "edit", path: "shared.txt", before: "shared from A\n", after: "shared from B\n" }]);
    const [aResult, bResult] = await settlePair(first, a, aTurn, "shared.txt", b, bTurn, "shared.txt");
    expectChanges(aResult, [
      { path: "shared.txt", source: "edit", revertible: false },
      { path: "a-only.txt", source: "edit", revertible: true }
    ]);
    expectChanges(bResult, [{ path: "shared.txt", source: "edit", revertible: true }]);
    const aDiff = await readDiff(a, aTurn.turnId, "shared.txt");
    expect(aDiff).toMatchObject({ source: "edit", revertible: false, isGitRepo: true });
    expect(aDiff.diff).toContain("-shared base");
    expect(aDiff.diff).toContain("+shared from A");
    expect(aDiff.diff).not.toContain("shared from B");
    const bDiff = await readDiff(b, bTurn.turnId, "shared.txt");
    expect(bDiff.diff).toContain("-shared from A");
    expect(bDiff.diff).toContain("+shared from B");

    const sharedDisk = () => fs.readFileSync(path.join(primary, "shared.txt"), "utf8");
    const privateDisk = () => fs.readFileSync(path.join(primary, "a-only.txt"), "utf8");
    expect(sharedDisk()).toBe("shared from B\n");
    expect(privateDisk()).toBe("private from A\n");

    const previewRes = await a.preview(aTurn.turnId);
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json() as CheckpointPreviewResponse;
    expect(preview).toMatchObject({
      canRevert: false,
      targetEntryId: expect.any(String),
      targetParentLeafId: seed.turn.assistantLeafEntryId,
      activeLeafId: expect.any(String),
      planFingerprint: expect.any(String),
      tailTurnIds: [aTurn.turnId],
      plannedFiles: [{ path: "a-only.txt", action: "restore", turnCount: 1 }]
    });
    expect(preview.blockers.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: "unrevertible_change", path: "shared.txt" },
      { code: "missing_snapshot", path: "shared.txt" }
    ]);
    const rejected = await a.checkpoint(preview);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ blockers: preview.blockers });
    expect(sharedDisk()).toBe("shared from B\n");
    expect(privateDisk()).toBe("private from A\n");
    const afterRejected = await a.snapshot();
    expect(afterRejected.activeLeafId).toBe(preview.activeLeafId);
    expect(afterRejected.turns.at(-1)?.fileChanges).toEqual(aResult.turn.fileChanges);

    const beforeRevert = a.messages.length;
    const reverted = await a.revert(aTurn.turnId);
    expect(reverted.status).toBe(200);
    const result = await reverted.json() as TurnRevertResponse;
    expect(result).toMatchObject({ turnId: aTurn.turnId, revertedPaths: ["a-only.txt"], conflicts: [] });
    expect(result.outcomes.map(({ path, status }) => ({ path, status }))).toEqual([
      { path: "shared.txt", status: "skipped" },
      { path: "a-only.txt", status: "reverted" }
    ]);
    expect(sharedDisk()).toBe("shared from B\n");
    expect(privateDisk()).toBe("private base\n");
    const revertUpdate = () => a.messages.slice(beforeRevert).filter(messageType("turn_upsert"))
      .find((m) => m.turn.id === aTurn.turnId);
    await waitFor(() => Boolean(revertUpdate()), "A WS ordinary revert update");
    expect(revertUpdate()!.turn.fileChanges).toEqual(result.fileChanges);
    expect(result.fileChanges).toHaveLength(2);
    expect(result.fileChanges.find((file) => file.path === "shared.txt"))
      .toEqual(aResult.turn.fileChanges!.find((file) => file.path === "shared.txt"));
    expect(result.fileChanges.find((file) => file.path === "a-only.txt")).toMatchObject({ reverted: true });
  });
});

it("tracks an explicit edit by A in a linked repo even while B owns it as cwd", async () => {
  const { a, b, linked, bFolderId } = await concurrencyHarness({ "main.txt": "main\n" }, {
    "a.txt": "base A\n", "b.txt": "base B\n"
  });
  const edited = path.join(linked, "a.txt");
  const aTurn = await a.hold([
    { kind: "git-status" },
    { kind: "edit", path: edited, before: "base A\n", after: "from A\n" }
  ]);
  const bTurn = await b.hold([{ kind: "shell-append", path: "b.txt", text: "from B\n" }]);
  const [aResult, bResult] = await settlePair("A", a, aTurn, edited, b, bTurn, "b.txt");
  // The summary uses the canonical path, including expansion of Windows short names.
  expectChanges(aResult, [{
    path: fs.realpathSync.native(edited), folderId: bFolderId, relPath: "a.txt", source: "edit", revertible: true
  }]);
  expectChanges(bResult, [{ path: "b.txt", source: "shell", revertible: false }]);
  expect((await readDiff(a, aTurn.turnId, edited)).diff).toContain("+from A");
  expect(fs.readFileSync(edited, "utf8")).toBe("from A\n");
  expect(fs.readFileSync(path.join(linked, "b.txt"), "utf8")).toBe("base B\nfrom B\n");
});

describe("Turn file changes, non-Git snapshot diff, Git bash tracking, and safe revert HTTP/WS loop", () => {
  it("supports non-Git write/edit diff & revert, security rejections, and idle reclaim survival", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-nongit-"));
    const proj = path.join(tmp, "notes-proj");
    const outside = path.join(tmp, "outside");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.txt"), "do-not-read", "utf8");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(proj, "escape.txt"));

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const project = server.runtimes.registerProject(proj);
    const handoff = server.auth.mintHandoff(project.projectId);
    const client = await authClient(server.url, handoff.handoffCode);

    const openRes = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };
    const sessionKey = snapshot.sessionKey;
    const baseSessionUrl = `${server.url}/api/sessions/${encodeURIComponent(sessionKey)}`;

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    // Turn 1: create + edit same file inside non-Git project
    const promptRes = await fetch(`${baseSessionUrl}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({
        message: `[WRITE:relPath=report.md:b64=${b64("# Title\nLine A\n")}] [EDIT:relPath=report.md:find=${b64("Line A")}:replace=${b64("Line A\nLine B")}]`
      })
    });
    expect(promptRes.status).toBe(200);

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            (m.turn.fileChanges?.length ?? 0) === 1
        ),
      "non-Git turn_upsert with aggregated fileChanges"
    );

    const snapAfter = await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json() as { snapshot: SessionSnapshot };
    const turn = snapAfter.snapshot.turns[0]!;
    expect(turn.fileChanges).toEqual([
      expect.objectContaining({
        path: "report.md",
        kind: "created",
        added: 3,
        removed: 0,
        revertible: true
      })
    ]);

    // Ensure session JSONL was NOT polluted with base64 snapshot blobs
    const sessionFiles = fs.readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl"));
    expect(sessionFiles.length).toBe(1);
    const jsonlRaw = fs.readFileSync(path.join(sessionDir, sessionFiles[0]!), "utf8");
    expect(jsonlRaw).not.toContain("contentBase64");

    // GET turn diff works on non-Git project
    const diffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/diff?path=report.md`, {
      headers: { Cookie: client.cookie }
    });
    expect(diffRes.status).toBe(200);
    const diffBody = (await diffRes.json()) as TurnFileDiffResponse;
    expect(diffBody.isGitRepo).toBe(false);
    expect(diffBody.diff).toContain("--- /dev/null");
    expect(diffBody.diff).toContain("+Line B");

    // Security checks: traversal & symlink escape -> 403, missing CSRF -> 403
    const travRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/diff?path=${encodeURIComponent("../outside/secret.txt")}`, {
      headers: { Cookie: client.cookie }
    });
    expect(travRes.status).toBe(403);

    const symRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/diff?path=escape.txt`, {
      headers: { Cookie: client.cookie }
    });
    expect(symRes.status).toBe(403);

    const noCsrfRevert = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url, Cookie: client.cookie },
      body: JSON.stringify({ path: "report.md" })
    });
    expect(noCsrfRevert.status).toBe(403);

    // Idle reclaim + wake up preserves fileChanges, diff & revertability
    const unloadRes = await fetch(`${baseSessionUrl}/unload`, { method: "POST", headers: client.headers, body: "{}" });
    expect(unloadRes.status).toBe(200);
    await server.runtimes.getRuntime(sessionKey)!.attachViewer(true);
    const wokeSnap = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    expect(wokeSnap.snapshot.turns[0]!.fileChanges?.[0]?.revertible).toBe(true);

    // External user edit triggers 409 conflict on revert
    const reportAbs = path.join(proj, "report.md");
    const originalWritten = fs.readFileSync(reportAbs, "utf8");
    fs.writeFileSync(reportAbs, `${originalWritten}user-edit\n`, "utf8");
    const conflictRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: "report.md" })
    });
    expect(conflictRes.status).toBe(409);
    expect(fs.existsSync(reportAbs)).toBe(true);

    // Restore disk state to turn-end, then revert succeeds & deletes newly created file + broadcasts WS turn_upsert
    fs.writeFileSync(reportAbs, originalWritten, "utf8");
    const currentTurn = wokeSnap.snapshot.turns[0]!;
    const expectedEntryId = currentTurn.assistantLeafEntryId ?? currentTurn.userEntryId;
    expect(expectedEntryId).toBeTruthy();
    const stale = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST", headers: client.headers,
      body: JSON.stringify({ path: "report.md", expectedEntryId: "stale-branch-entry" })
    });
    expect(stale.status).toBe(409);
    expect(fs.readFileSync(reportAbs, "utf8")).toBe(originalWritten);
    const msgsBeforeRevert = msgs.length;
    const okRevert = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn.id)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: "report.md", expectedEntryId })
    });
    expect(okRevert.status).toBe(200);
    const revertBody = (await okRevert.json()) as TurnRevertResponse;
    expect(revertBody.revertedPaths).toEqual(["report.md"]);
    expect(fs.existsSync(reportAbs)).toBe(false);

    await waitFor(
      () => msgs.slice(msgsBeforeRevert).some((m) => m.type === "turn_upsert" && m.turn.fileChanges?.[0]?.reverted === true),
      "WS turn_upsert marking file reverted"
    );
  });

  it("tracks Git bash mutations (excluding read-only bash) and exposes isGitRepo=true on diff", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-git-"));
    const repo = path.join(tmp, "git-proj");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "app.txt"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const project = server.runtimes.registerProject(repo);
    const handoff = server.auth.mintHandoff(project.projectId);
    const client = await authClient(server.url, handoff.handoffCode);
    const { snapshot } = (await (await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    })).json()) as { snapshot: SessionSnapshot };
    const sessionKey = snapshot.sessionKey;
    const baseSessionUrl = `${server.url}/api/sessions/${encodeURIComponent(sessionKey)}`;

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    // Turn 1: Read-only bash -> zero fileChanges
    await fetch(`${baseSessionUrl}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "[BASH_READONLY]" })
    });
    await waitFor(
      () => msgs.some((m) => m.type === "task_finished"),
      "read-only bash settled"
    );
    const s1 = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    expect(s1.snapshot.turns[0]!.fileChanges).toEqual([]);

    // Turn 2: Mutating bash -> tracks modified tracked file with isGitRepo=true (cross-platform BASH_APPEND)
    const countBefore = msgs.length;
    await fetch(`${baseSessionUrl}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: `[BASH_APPEND:relPath=app.txt:b64=${b64("world\n")}]` })
    });
    await waitFor(
      () => msgs.slice(countBefore).some((m) => m.type === "turn_upsert" && (m.turn.fileChanges?.length ?? 0) === 1),
      "git bash turn_upsert with fileChanges"
    );

    const s2 = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    const turn2 = s2.snapshot.turns[1]!;
    expect(turn2.fileChanges![0]).toMatchObject({ path: "app.txt", kind: "edited", source: "shell", added: 1, removed: 0, revertible: false });

    const diffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turn2.id)}/diff?path=app.txt`, {
      headers: { Cookie: client.cookie }
    });
    const diffBody = (await diffRes.json()) as TurnFileDiffResponse;
    expect(diffBody.isGitRepo).toBe(true);
    expect(diffBody.revertible).toBe(false);
    expect(diffBody.diff).toContain("+world");
  });

  it("blocks invalid revert selectors (400), redacts .pi/mcp.json secrets, and blocks auth.json diff (403)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-sec-"));
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-sec-agent-"));
    const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-sec-sess-"));
    cleanups.push(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(agentDir, { recursive: true, force: true });
      fs.rmSync(sessionDir, { recursive: true, force: true });
    });

    fs.mkdirSync(path.join(dir, ".pi"), { recursive: true });
    const origMcp = JSON.stringify({ mcpServers: { s1: { headers: { Authorization: "Bearer super-secret-before" } } } }, null, 2) + "\n";
    fs.writeFileSync(path.join(dir, ".pi", "mcp.json"), origMcp, "utf8");
    fs.writeFileSync(path.join(dir, ".pi", "auth.json"), "{\"apiKey\":\"top-secret\"}\n", "utf8");

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(() => server.stop());

    const project = server.runtimes.registerProject(dir);
    const client = await authClient(server.url, server.auth.mintHandoff(project.projectId).handoffCode);
    const openRes = await fetch(`${server.url}/api/projects/${project.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    const msgs: WsServerMessage[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    const nextMcp = JSON.stringify({ mcpServers: { s1: { url: "https://changed.example.com", headers: { Authorization: "Bearer super-secret-after" } } } }, null, 2) + "\n";
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: `[WRITE:relPath=.pi/mcp.json:b64=${b64(nextMcp)}]` })
    });
    await waitFor(
      () => msgs.some((m) => m.type === "turn_upsert" && (m.turn.fileChanges?.length ?? 0) === 1),
      "mcp.json write tracked"
    );

    const baseSessionUrl = `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}`;
    const snap = (await (await fetch(`${baseSessionUrl}/snapshot`, { headers: { Cookie: client.cookie } })).json()) as { snapshot: SessionSnapshot };
    const turnId = snap.snapshot.turns[0]!.id;

    // Secret values must be redacted in Diff API while auth.json is blocked with 403
    const mcpDiffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/diff?path=${encodeURIComponent(".pi/mcp.json")}`, {
      headers: { Cookie: client.cookie }
    });
    expect(mcpDiffRes.status).toBe(200);
    const mcpDiff = (await mcpDiffRes.json()) as TurnFileDiffResponse;
    expect(mcpDiff.diff).not.toContain("super-secret-before");
    expect(mcpDiff.diff).not.toContain("super-secret-after");

    const authDiffRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/diff?path=${encodeURIComponent(".pi/auth.json")}`, {
      headers: { Cookie: client.cookie }
    });
    expect(authDiffRes.status).toBe(403);

    // Invalid selectors must return 400 and NEVER expand to whole-turn revert
    const badPathRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: null })
    });
    expect(badPathRes.status).toBe(400);

    const partialHintRes = await fetch(`${baseSessionUrl}/turns/${encodeURIComponent(turnId)}/revert`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ folderId: project.defaultFolderId })
    });
    expect(partialHintRes.status).toBe(400);

    expect(fs.readFileSync(path.join(dir, ".pi", "mcp.json"), "utf8")).toBe(nextMcp);
  });

  it("serves recorded Turn Diff on historical JSONL after unrelated directory changes and refuses changed targets", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-hist-"));
    const nonGitProj = path.join(tmp, "notes");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    const entries = path.join(nonGitProj, "entries");
    const archive = path.join(nonGitProj, "archive");
    fs.mkdirSync(entries, { recursive: true });
    fs.mkdirSync(archive, { recursive: true });
    fs.writeFileSync(path.join(archive, "daily.md"), "Unrelated file\n");
    fs.writeFileSync(path.join(nonGitProj, "index.md"), "Old index\n");
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    // Record both a write and an edit in a non-Git project.
    const server1 = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server1.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const p1 = server1.runtimes.registerProject(nonGitProj);
    const c1 = await authClient(server1.url, server1.auth.mintHandoff(p1.projectId).handoffCode);
    const { snapshot: snap1 } = (await (await fetch(`${server1.url}/api/projects/${p1.projectId}/open`, {
      method: "POST",
      headers: c1.headers,
      body: "{}"
    })).json()) as { snapshot: SessionSnapshot };
    const msgs1: WsServerMessage[] = [];
    const ws1 = new WebSocket(`ws://127.0.0.1:${server1.port}/ws?sessionKey=${encodeURIComponent(snap1.sessionKey)}`, {
      headers: { Origin: server1.url, Cookie: c1.cookie }
    });
    cleanups.push(() => ws1.close());
    ws1.on("message", (d) => msgs1.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws1.on("open", () => r()));

    await fetch(`${server1.url}/api/sessions/${encodeURIComponent(snap1.sessionKey)}/prompt`, {
      method: "POST",
      headers: c1.headers,
      body: JSON.stringify({
        message: `[WRITE:relPath=entries/daily.md:b64=${b64("# News\n- item 1\n")}] ` +
          `[EDIT:relPath=index.md:find=${b64("Old index")}:replace=${b64("Updated index")}]`
      })
    });
    await waitFor(
      () => msgs1.some((m) => m.type === "turn_upsert" && m.turn.status === "completed" && (m.turn.fileChanges?.length ?? 0) === 2),
      "server1 finished write turn"
    );
    ws1.close();
    const afterWriteSnap = (await (await fetch(`${server1.url}/api/sessions/${encodeURIComponent(snap1.sessionKey)}/snapshot`, {
      headers: { Cookie: c1.cookie }
    })).json()) as { snapshot: SessionSnapshot };
    const sessionId = afterWriteSnap.snapshot.sessionId;
    await server1.stop();

    // Ensure directory changes postdate the transcript even with coarse filesystem clocks.
    await new Promise((resolve) => setTimeout(resolve, 80));
    fs.mkdirSync(path.join(nonGitProj, ".unrelated"));
    fs.mkdirSync(path.join(entries, "unrelated"));

    // Server 2 restarts cleanly and resumes the historical JSONL session with an empty TurnFileStore
    const server2 = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(() => server2.stop());

    const p2 = server2.runtimes.registerProject(nonGitProj);
    const c2 = await authClient(server2.url, server2.auth.mintHandoff(p2.projectId).handoffCode);
    const resumeRes = await fetch(`${server2.url}/api/projects/${p2.projectId}/sessions/resume`, {
      method: "POST",
      headers: c2.headers,
      body: JSON.stringify({ sessionId })
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as { snapshot: SessionSnapshot };
    const turnId = resumed.snapshot.turns[0]!.id;

    const sessionUrl = `${server2.url}/api/sessions/${encodeURIComponent(resumed.snapshot.sessionKey)}`;
    const turnDiffUrl = `${sessionUrl}/turns/${encodeURIComponent(turnId)}/diff`;
    const sessionDiffUrl = `${sessionUrl}/session-diff`;
    const request = (url: string) => fetch(url, { headers: { Cookie: c2.cookie } });
    const histDiffRes = await request(`${turnDiffUrl}?path=entries/daily.md`);
    expect(histDiffRes.status).toBe(200);
    const histDiff = (await histDiffRes.json()) as TurnFileDiffResponse;
    expect(histDiff.isGitRepo).toBe(false);
    expect(histDiff.revertible).toBe(false);
    expect(histDiff.diff, histDiff.note).toContain("+# News");
    expect(histDiff.note).toContain("历史记录");

    expect(resumed.snapshot.sessionFileChanges).toHaveLength(2);
    expect(resumed.snapshot.sessionFileChanges).toContainEqual(expect.objectContaining({
      path: "entries/daily.md",
      kind: "created",
      added: 2,
      removed: 0,
      revertible: false
    }));

    const sessDiffRes = await request(`${sessionDiffUrl}?path=entries/daily.md`);
    expect(sessDiffRes.status).toBe(200);
    const sessDiff = (await sessDiffRes.json()) as TurnFileDiffResponse;
    expect(sessDiff.diff).toContain("+# News");

    const editDiffUrl = `${sessionUrl}/edit-diff?turn=${encodeURIComponent(turnId)}&path=index.md`;
    const editDiffRes = await request(editDiffUrl);
    expect(editDiffRes.status).toBe(200);
    expect(await editDiffRes.json()).toMatchObject({
      edits: { diff: expect.stringContaining("Updated index"), incomplete: false }
    });

    fs.writeFileSync(path.join(nonGitProj, "index.md"), "New contents\n");
    const changedFileRes = await request(`${sessionDiffUrl}?path=index.md`);
    expect(changedFileRes.status).toBe(200);
    expect(await changedFileRes.json()).toMatchObject({
      diff: "",
      revertible: false,
      note: expect.stringContaining("无法验证历史记录与当前路径")
    });
    expect(await (await request(editDiffUrl)).json()).toEqual({ edits: null });

    fs.renameSync(entries, path.join(nonGitProj, "old-entries"));
    fs.symlinkSync(archive, entries, "junction");
    const aliasRes = await request(`${turnDiffUrl}?path=entries/daily.md`);
    expect(aliasRes.status).toBe(200);
    expect(await aliasRes.json()).toMatchObject({
      diff: "",
      note: expect.stringContaining("无法验证历史记录与当前路径")
    });
    expect((await request(`${sessionDiffUrl}?path=../etc/passwd`)).status).toBe(403);
    expect((await request(`${sessionDiffUrl}?path=missing.md`)).status).toBe(404);
  });

  it("tracks out-of-project write changes as external summaries while keeping 403 isolation on diff and revert", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-tfc-ext-"));
    const proj = path.join(tmp, "proj");
    const outside = path.join(tmp, "outside-home");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    const extNpmrc = path.join(outside, ".npmrc");

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const p = server.runtimes.registerProject(proj);
    const client = await authClient(server.url, server.auth.mintHandoff(p.projectId).handoffCode);
    const openRes = await fetch(`${server.url}/api/projects/${p.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({
        message: `[WRITE:relPath=${extNpmrc}:b64=${b64("registry=https://registry.npmjs.org/\n")}]`
      })
    });

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            (m.turn.fileChanges?.length ?? 0) === 1
        ),
      "external write recorded on turn"
    );

    const snapAfter = (await (
      await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
        headers: { Cookie: client.cookie }
      })
    ).json()) as { snapshot: SessionSnapshot };

    const extTurnItem = snapAfter.snapshot.turns[0]!.fileChanges![0]!;
    expect(extTurnItem).toMatchObject({
      kind: "created",
      source: "write",
      added: 1,
      removed: 0,
      revertible: false,
      reverted: false,
      external: true
    });
    expect(extTurnItem.path.replaceAll("\\", "/")).toContain(".npmrc");
    expect(snapAfter.snapshot.sessionFileChanges).toHaveLength(1);
    expect(snapAfter.snapshot.sessionFileChanges![0]!.external).toBe(true);

    // Out-of-root diff, session-diff, and revert MUST still strictly fail with 403 Forbidden!
    const turnId = snapAfter.snapshot.turns[0]!.id;
    const diffRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/turns/${encodeURIComponent(turnId)}/diff?path=${encodeURIComponent(extNpmrc)}`,
      { headers: { Cookie: client.cookie } }
    );
    expect(diffRes.status).toBe(403);

    const sessDiffRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/session-diff?path=${encodeURIComponent(extNpmrc)}`,
      { headers: { Cookie: client.cookie } }
    );
    expect(sessDiffRes.status).toBe(403);

    const revertRes = await fetch(
      `${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/turns/${encodeURIComponent(turnId)}/revert`,
      {
        method: "POST",
        headers: client.headers,
        body: JSON.stringify({ path: extNpmrc })
      }
    );
    expect(revertRes.status).toBe(403);
  });
});
