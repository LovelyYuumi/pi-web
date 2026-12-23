import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import turnFileTracker, {
  captureGitPreSnapshot,
  captureCheckBase, takeCheckBase,
  captureToolPreSnapshot,
  isWithinAuthorizedRoots,
  MAX_SNAPSHOT_BYTES
} from "../../extensions/turn-file-tracker.mjs";
import type { RegisteredProject } from "../../src/shared/types.js";
import { MAX_SESSION_CACHE_BYTES, TurnFileStore } from "../../src/server/turn-file-store.js";
import { SessionRuntime } from "../../src/server/session-runtime.js";
import { ForbiddenPathError } from "../../src/server/workspace-inspector.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
});

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

it("binds a pre-test Git base to one process and call, without recording paths or test arguments", async () => {
  const cwd = makeTmpDir("pi-base-");
  const snapshots = makeTmpDir("pi-check-");
  const git = (...args: string[]) => execFileSync("git",args,{cwd,encoding:"utf8"});
  git("init","-q");
  git("-c","user.name=Tester","-c","user.email=test@example.invalid","commit","--allow-empty","-qm","initial");
  const head = git("rev-parse","HEAD").trim();
  await captureCheckBase(snapshots,cwd,1,"a","npm test");
  expect(takeCheckBase(snapshots,1,"a")).toEqual({head,dirty:false});
  expect(takeCheckBase(snapshots,1,"a")).toBeUndefined();
  fs.writeFileSync(path.join(cwd,"untracked"),"new");
  await captureCheckBase(snapshots,cwd,1,"b","vitest run untracked");
  expect(takeCheckBase(snapshots,1,"b")).toEqual({head,dirty:true});
  await captureCheckBase(snapshots,cwd,1,"c","pytest");
  expect(takeCheckBase(snapshots,2,"c")).toBeUndefined();
  await captureCheckBase(snapshots,cwd,1,"d","echo test");
  expect(fs.readdirSync(snapshots)).toEqual([]);
});

function makeProject(cwd: string, extraFolders: string[] = []): RegisteredProject {
  const all = [cwd, ...extraFolders];
  return {
    projectId: "proj-1",
    cwd,
    name: path.basename(cwd),
    defaultFolderId: "f0",
    folders: all.map((p, idx) => ({
      folderId: `f${idx}`,
      path: p,
      name: path.basename(p),
      addedAt: 0
    })),
    addedAt: 0,
    lastOpenedAt: 0
  };
}

describe("turn-file-tracker extension & TurnFileStore", () => {
  it("flags an uncovered external edit even when the same turn has a reviewed project file",()=>{
    const cwd=makeTmpDir("pi-review-");
    const snapDir=makeTmpDir("pi-snap-");
    const rt=new SessionRuntime({sessionKey:"a",projectId:"p",projectName:"project",cwd,piBin:"unused"});
    const agg=rt["aggregator"];
    agg.beginOptimisticTurn("verify");
    agg.applyPiEvent({type:"message_start",message:{role:"user",content:"verify",timestamp:1}});
    const turnId=agg.lastTurn!.id;
    const pathInside="ok.ts";
    const outside=path.join(snapDir,"private-name.env");
    captureToolPreSnapshot({snapDir,toolCallId:"inside",toolName:"write",rawPath:pathInside,cwd,authorizedRoots:[cwd]});
    fs.writeFileSync(path.join(cwd,pathInside),"ok");
    for(const [toolCallId,filePath] of [["inside",pathInside],["other",outside]]) {
      const call={toolCallId,toolName:"write",args:{path:filePath,content:"ok"}};
      agg.applyPiEvent({type:"tool_execution_start",...call});
      agg.applyPiEvent({type:"tool_execution_end",...call,result:{content:[]},isError:false});
      rt["turnFiles"].recordToolMutation({turnId,startedAt:1,snapDir,toolCallId,toolName:"write",filePath});
    }
    rt["extensionStatuses"]["pi-studio-goal"]=JSON.stringify({active:true,planRevision:1,startedAt:1});
    const report=rt["goalReviewReply"](JSON.stringify({action:"review",revision:1,startedAt:1,
      calls:["inside","other"],paths:[pathInside]}));
    expect(report).toMatchObject({reviewed:1,partial:true,outside:1});
    expect("manual" in report && report.manual).toHaveLength(1);
    expect(JSON.stringify(report)).not.toContain("private-name");
  });

  it("tracks non-Git write/edit accurately, aggregates net diff, and removes zero-net-change edits", async () => {
    const dir = makeTmpDir("pi-tfs-nongit-");
    const snapDir = makeTmpDir("pi-tfs-snap-");
    const file = path.join(dir, "notes.md");
    fs.writeFileSync(file, "line1\nline2\nline3\n", "utf8");

    const store = new TurnFileStore({ cwd: dir, getProject: () => makeProject(dir) });

    // Edit 1 on existing file (@-prefixed path like Pi allows)
    captureToolPreSnapshot({
      snapDir,
      toolCallId: "tc-1",
      toolName: "edit",
      rawPath: "@notes.md",
      cwd: dir,
      authorizedRoots: [dir]
    });
    fs.writeFileSync(file, "line1\nline2-v1\nline3\nline4\n", "utf8");
    const s1 = store.recordToolMutation({
      turnId: "turn-1",
      startedAt: 1000,
      snapDir,
      toolCallId: "tc-1",
      toolName: "edit",
      filePath: "@notes.md"
    });
    expect(s1).toHaveLength(1);
    expect(s1![0]).toMatchObject({ path: "notes.md", kind: "edited", added: 2, removed: 1, revertible: true });

    // Edit 2 in the SAME turn restores original line2-v1 -> line2-v2 + line5
    captureToolPreSnapshot({
      snapDir,
      toolCallId: "tc-2",
      toolName: "write",
      rawPath: "notes.md",
      cwd: dir,
      authorizedRoots: [dir]
    });
    fs.writeFileSync(file, "line1\nline2\nline3\nline4\nline5\n", "utf8");
    const s2 = store.recordToolMutation({
      turnId: "turn-1",
      startedAt: 1000,
      snapDir,
      toolCallId: "tc-2",
      toolName: "write",
      filePath: "notes.md"
    });
    // Net diff vs original: +2 (line4, line5), -0!
    expect(s2![0]).toMatchObject({ path: "notes.md", kind: "edited", added: 2, removed: 0, revertible: true });

    const diff = await store.getTurnFileDiff("turn-1", "notes.md");
    expect(diff?.isGitRepo).toBe(false);
    expect(diff?.diff).toContain("+line4");
    expect(diff?.diff).toContain("+line5");

    // Edit 3 undoes everything back to original -> should leave 0 net files in this turn!
    captureToolPreSnapshot({
      snapDir,
      toolCallId: "tc-3",
      toolName: "write",
      rawPath: "notes.md",
      cwd: dir,
      authorizedRoots: [dir]
    });
    fs.writeFileSync(file, "line1\nline2\nline3\n", "utf8");
    const s3 = store.recordToolMutation({
      turnId: "turn-1",
      startedAt: 1000,
      snapDir,
      toolCallId: "tc-3",
      toolName: "write",
      filePath: "notes.md"
    });
    expect(s3).toEqual([]);
  });

  it("handles Pi extension tool_call hook input, lazy bash git snapshot, and pre-existing dirty files", async () => {
    const repo = makeTmpDir("pi-tfs-git-");
    const snapDir = makeTmpDir("pi-tfs-gitsnap-");
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "clean.txt"), "base\n", "utf8");
    fs.writeFileSync(path.join(repo, "dirty.txt"), "committed\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    // Pre-existing user dirty changes before turn begins
    fs.writeFileSync(path.join(repo, "dirty.txt"), "user-dirty-state\n", "utf8");
    fs.writeFileSync(path.join(repo, "untouched-untracked.txt"), "leave-me-alone\n", "utf8");

    // Simulate Pi 1.8.0 extension registration & synchronous hooks
    const handlers: Record<string, Array<(ev: unknown, ctx: unknown) => unknown>> = {};
    const fakePi = {
      events: { on() {} },
      on(name: string, fn: (ev: unknown, ctx: unknown) => unknown) {
        handlers[name] = handlers[name] || [];
        handlers[name]!.push(fn);
      }
    };
    const prevEnvSnap = process.env.PI_STUDIO_TURN_SNAPSHOT_DIR;
    const prevEnvRoots = process.env.PI_STUDIO_AUTHORIZED_ROOTS;
    process.env.PI_STUDIO_TURN_SNAPSHOT_DIR = snapDir;
    process.env.PI_STUDIO_AUTHORIZED_ROOTS = JSON.stringify([repo]);
    cleanups.push(() => {
      if (prevEnvSnap === undefined) delete process.env.PI_STUDIO_TURN_SNAPSHOT_DIR;
      else process.env.PI_STUDIO_TURN_SNAPSHOT_DIR = prevEnvSnap;
      if (prevEnvRoots === undefined) delete process.env.PI_STUDIO_AUTHORIZED_ROOTS;
      else process.env.PI_STUDIO_AUTHORIZED_ROOTS = prevEnvRoots;
    });

    turnFileTracker(fakePi);
    const manifest = JSON.stringify({roots:[repo]});
    fs.writeFileSync(path.join(snapDir,"authorized-roots.json"),manifest);
    const parse=vi.spyOn(JSON,"parse");
    try {
      for (const hook of handlers.tool_call || []) {
        for (const name of ["read","grep","find","ls","plan_ready"]) {
          await hook({toolName:name,input:{}},{cwd:repo});
        }
        expect(parse.mock.calls.filter(([s])=>s===manifest)).toHaveLength(0);
        await hook({toolName:"edit",toolCallId:"pre",input:{path:"dirty.txt"}},{cwd:repo});
        expect(parse.mock.calls.filter(([s])=>s===manifest)).toHaveLength(1);
      }
    } finally {
      parse.mockRestore();
    }
    const store = new TurnFileStore({ cwd: repo, getProject: () => makeProject(repo) });

    // Turn 1: Read-only bash must yield ZERO changes and ignore pre-existing dirty files
    for (const h of handlers.agent_start || []) await h({}, { cwd: repo });
    for (const h of handlers.tool_call || []) {
      await h({ type: "tool_call", toolCallId: "b1", toolName: "bash", input: { command: "git status" } }, { cwd: repo });
    }
    for (const h of handlers.agent_end || []) await h({}, { cwd: repo });
    const t1 = await store.finalizeTurnFromSnapDir({ turnId: "turn-1", startedAt: 1000, snapDir });
    expect(t1 ?? []).toEqual([]);

    // Turn 2: bash creates created.txt, modifies clean.txt, and FURTHER edits dirty.txt
    for (const h of handlers.agent_start || []) await h({}, { cwd: repo });
    for (const h of handlers.tool_call || []) {
      await h({ type: "tool_call", toolCallId: "b2", toolName: "bash", input: { command: "mutate" } }, { cwd: repo });
    }
    fs.writeFileSync(path.join(repo, "created.txt"), "new-file\n", "utf8");
    fs.writeFileSync(path.join(repo, "clean.txt"), "base\nadded-by-bash\n", "utf8");
    fs.writeFileSync(path.join(repo, "dirty.txt"), "user-dirty-state\nbash-extra\n", "utf8");
    for (const h of handlers.agent_end || []) await h({}, { cwd: repo });

    const t2 = await store.finalizeTurnFromSnapDir({ turnId: "turn-2", startedAt: 2000, snapDir });
    const byPath = new Map((t2 ?? []).map((x) => [x.path, x]));
    expect(byPath.has("untouched-untracked.txt")).toBe(false);
    expect(byPath.get("created.txt")).toMatchObject({ kind: "created", source: "shell", added: 1, removed: 0, revertible: false });
    expect(byPath.get("clean.txt")).toMatchObject({ kind: "edited", source: "shell", added: 1, removed: 0, revertible: false });
    // Pre-existing dirty file shows incremental diff only (+1 added vs pre-turn dirty state)!
    expect(byPath.get("dirty.txt")).toMatchObject({ kind: "edited", source: "shell", added: 1, removed: 0, revertible: false });

    // Pure shell-inferred changes stay review-only so external writers cannot be deleted on revert.
    const revAll = store.revertTurnFiles("turn-2");
    expect(revAll.revertedPaths).toEqual([]);
    expect(revAll.outcomes.every((o) => o.status === "skipped")).toBe(true);
    expect(fs.existsSync(path.join(repo, "created.txt"))).toBe(true);
    expect(fs.readFileSync(path.join(repo, "dirty.txt"), "utf8")).toBe("user-dirty-state\nbash-extra\n");
  });

  it("blocks outside paths & symlinks and prevents revert when file changed after turn (afterHash conflict)", async () => {
    const dir = makeTmpDir("pi-tfs-sec-");
    const outside = makeTmpDir("pi-tfs-out-");
    const snapDir = makeTmpDir("pi-tfs-secsnap-");

    fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret", "utf8");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(dir, "escape-link.txt"));
    expect(isWithinAuthorizedRoots(path.join(dir, "escape-link.txt"), [dir])).toBe(false);
    expect(isWithinAuthorizedRoots(path.join(outside, "secret.txt"), [dir])).toBe(false);

    const store = new TurnFileStore({ cwd: dir, getProject: () => makeProject(dir) });
    await expect(store.getTurnFileDiff("turn-1", "../outside.txt")).rejects.toThrow(ForbiddenPathError);
    await expect(store.getTurnFileDiff("turn-1", "escape-link.txt")).rejects.toThrow(ForbiddenPathError);
    expect(() => store.revertTurnFiles("turn-1", "../outside.txt")).toThrow(ForbiddenPathError);

    // Create + conflict test
    const doc = path.join(dir, "doc.txt");
    fs.writeFileSync(doc, "v1\n", "utf8");
    captureToolPreSnapshot({ snapDir, toolCallId: "e1", toolName: "edit", rawPath: "doc.txt", cwd: dir, authorizedRoots: [dir] });
    fs.writeFileSync(doc, "v2\n", "utf8");
    store.recordToolMutation({ turnId: "turn-1", startedAt: 1000, snapDir, toolCallId: "e1", toolName: "edit", filePath: "doc.txt" });

    // Simulate user making a subsequent manual edit
    fs.writeFileSync(doc, "v3-manual\n", "utf8");
    const res = store.revertTurnFiles("turn-1", "doc.txt");
    expect(res.revertedPaths).toEqual([]);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]!.status).toBe("conflict");
    expect(fs.readFileSync(doc, "utf8")).toBe("v3-manual\n");
  });

  it("enforces 2MB binary/size caps and 16MB LRU session cache eviction while preserving summary", async () => {
    const dir = makeTmpDir("pi-tfs-lru-");
    const snapDir = makeTmpDir("pi-tfs-lrusnap-");
    const store = new TurnFileStore({ cwd: dir, getProject: () => makeProject(dir) });

    // Oversize (> 2MB) file is non-revertible and skips text diff
    const huge = path.join(dir, "huge.txt");
    captureToolPreSnapshot({ snapDir, toolCallId: "h1", toolName: "write", rawPath: "huge.txt", cwd: dir, authorizedRoots: [dir] });
    fs.writeFileSync(huge, Buffer.alloc(MAX_SNAPSHOT_BYTES + 100, "x"));
    const hugeSum = store.recordToolMutation({ turnId: "turn-huge", startedAt: 100, snapDir, toolCallId: "h1", toolName: "write", filePath: "huge.txt" });
    expect(hugeSum![0]!.tooLarge).toBe(true);
    expect(hugeSum![0]!.revertible).toBe(false);

    // Create multiple ~1.9MB turns so total exceeds 16MB and oldest turn snapshot is evicted
    const payloadA = "line\n".repeat(380_000); // ~1.9 MB
    for (let i = 1; i <= 10; i++) {
      const f = path.join(dir, `chunk-${i}.txt`);
      captureToolPreSnapshot({ snapDir, toolCallId: `c-${i}`, toolName: "write", rawPath: `chunk-${i}.txt`, cwd: dir, authorizedRoots: [dir] });
      fs.writeFileSync(f, `${payloadA}v${i}\n`, "utf8");
      store.recordToolMutation({
        turnId: `turn-${i}`,
        startedAt: i * 1000,
        snapDir,
        toolCallId: `c-${i}`,
        toolName: "write",
        filePath: `chunk-${i}.txt`
      });
    }
    expect(MAX_SESSION_CACHE_BYTES).toBe(16 * 1024 * 1024);
    const oldestSummaries = store.getTurnSummaries("turn-1");
    expect(oldestSummaries).toHaveLength(1);
    expect(oldestSummaries![0]!.revertible).toBe(false);
    expect(oldestSummaries![0]!.added).toBeGreaterThan(100_000);
    const evictedDiff = await store.getTurnFileDiff("turn-1", "chunk-1.txt");
    expect(evictedDiff?.note).toContain("缓存上限");
  });

  it("tracks files inside secondary folders of multi-folder projects and isolates paths outside them", async () => {
    const dirA = makeTmpDir("pi-tfs-multiA-");
    const dirB = makeTmpDir("pi-tfs-multiB-");
    const snapDir = makeTmpDir("pi-tfs-multisnap-");
    const store = new TurnFileStore({ cwd: dirA, getProject: () => makeProject(dirA, [dirB]) });

    const fileB = path.join(dirB, "shared.ts");
    captureToolPreSnapshot({
      snapDir,
      toolCallId: "mb-1",
      toolName: "write",
      rawPath: fileB,
      cwd: dirA,
      authorizedRoots: [dirA, dirB]
    });
    fs.writeFileSync(fileB, "export const x = 1;\n", "utf8");
    const sum = store.recordToolMutation({
      turnId: "turn-m1",
      startedAt: 5000,
      snapDir,
      toolCallId: "mb-1",
      toolName: "write",
      filePath: fileB
    });
    expect(sum).toHaveLength(1);
    expect(sum![0]!.folderId).toBe("f1");
    expect(sum![0]!.relPath).toBe("shared.ts");

    const diff = await store.getTurnFileDiff("turn-m1", sum![0]!.path);
    expect(diff?.diff).toContain("+export const x = 1;");
    const rev = store.revertTurnFiles("turn-m1", sum![0]!.path);
    expect(rev.revertedPaths).toHaveLength(1);
    expect(fs.existsSync(fileB)).toBe(false);
  });

  it("blocks broken-symlink ancestors and avoids folder-name prefix hijacking", async () => {
    const parent = makeTmpDir("pi-tfs-collide-");
    const cwd = path.join(parent, "src");
    const otherRoot = makeTmpDir("pi-tfs-other-");
    const outside = makeTmpDir("pi-tfs-broken-");
    const snapDir = makeTmpDir("pi-tfs-csnap-");
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.mkdirSync(path.join(otherRoot, "sub"), { recursive: true });

    // Broken symlink inside `cwd` pointing to a missing path inside `outside`
    fs.symlinkSync(path.join(outside, "missing-dir"), path.join(cwd, "broken-dir"));
    expect(isWithinAuthorizedRoots(path.join(cwd, "broken-dir", "pwn.txt"), [cwd])).toBe(false);

    // Editing `src/a.ts` inside a folder named `src` MUST map to `<cwd>/src/a.ts`, NOT `<cwd>/a.ts`
    const nestedFile = path.join(cwd, "src", "a.ts");
    const decoyFile = path.join(cwd, "a.ts");
    fs.writeFileSync(nestedFile, "export const v = 1;\n", "utf8");
    fs.writeFileSync(decoyFile, "export const decoy = true;\n", "utf8");

    const store = new TurnFileStore({ cwd, getProject: () => makeProject(cwd, [otherRoot]) });
    captureToolPreSnapshot({
      snapDir,
      toolCallId: "col-1",
      toolName: "edit",
      rawPath: "src/a.ts",
      cwd,
      authorizedRoots: [cwd, otherRoot]
    });
    fs.writeFileSync(nestedFile, "export const v = 2;\n", "utf8");
    const sum = store.recordToolMutation({
      turnId: "turn-col",
      startedAt: 1000,
      snapDir,
      toolCallId: "col-1",
      toolName: "edit",
      filePath: "src/a.ts"
    });
    expect(sum).toHaveLength(1);
    expect(sum![0]!.path).toBe("src/a.ts");
    const rev = store.revertTurnFiles("turn-col", "src/a.ts");
    expect(rev.revertedPaths).toEqual(["src/a.ts"]);
    expect(fs.readFileSync(nestedFile, "utf8")).toBe("export const v = 1;\n");
    expect(fs.readFileSync(decoyFile, "utf8")).toBe("export const decoy = true;\n");
  });

  it("ignores >200 and >2MB untouched dirty files during bash and backfills baseline for bash -> edit", async () => {
    const repo = makeTmpDir("pi-tfs-bash-edit-");
    const snapDir = makeTmpDir("pi-tfs-besnap-");
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    const tracked = path.join(repo, "target.txt");
    fs.writeFileSync(tracked, "head-line\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    // Create 205 untouched pre-existing untracked files + 1 large (>2MB) untracked dirty file
    for (let i = 0; i < 205; i++) {
      fs.writeFileSync(path.join(repo, `extra-${String(i).padStart(3, "0")}.txt`), "keep\n", "utf8");
    }
    fs.writeFileSync(path.join(repo, "big-dirty.bin"), Buffer.alloc(MAX_SNAPSHOT_BYTES + 128, "a"));

    const store = new TurnFileStore({ cwd: repo, getProject: () => makeProject(repo) });

    // Turn 1: read-only bash must produce 0 changes despite >200 & >2MB pre-dirty files
    captureGitPreSnapshot({ snapDir, cwd: repo, authorizedRoots: [repo] });
    const t1 = await store.finalizeTurnFromSnapDir({ turnId: "turn-ro", startedAt: 1000, snapDir });
    expect(t1 ?? []).toEqual([]);

    // Turn 2: bash modifies target.txt first, THEN edit modifies it further in the same turn
    captureGitPreSnapshot({ snapDir, cwd: repo, authorizedRoots: [repo] });
    fs.writeFileSync(tracked, "head-line\nbash-line\n", "utf8");
    captureToolPreSnapshot({
      snapDir,
      toolCallId: "ed-after-bash",
      toolName: "edit",
      rawPath: "target.txt",
      cwd: repo,
      authorizedRoots: [repo]
    });
    fs.writeFileSync(tracked, "head-line\nbash-line\nedit-line\n", "utf8");
    store.recordToolMutation({
      turnId: "turn-be",
      startedAt: 2000,
      snapDir,
      toolCallId: "ed-after-bash",
      toolName: "edit",
      filePath: "target.txt"
    });
    const t2 = await store.finalizeTurnFromSnapDir({ turnId: "turn-be", startedAt: 2000, snapDir });
    expect(t2).toHaveLength(1);
    expect(t2![0]).toMatchObject({ path: "target.txt", kind: "edited", added: 2, removed: 0, revertible: true });

    const rev = store.revertTurnFiles("turn-be", "target.txt");
    expect(rev.revertedPaths).toEqual(["target.txt"]);
    // Restored all the way back to pre-bash HEAD content, NOT post-bash intermediate!
    expect(fs.readFileSync(tracked, "utf8")).toBe("head-line\n");
  });

  it("aggregates net session file changes across chronological turns and computes session-wide net diff", async () => {
    const dir = makeTmpDir("pi-tfs-session-");
    const snapDir = makeTmpDir("pi-tfs-sessnap-");
    const store = new TurnFileStore({ cwd: dir, getProject: () => makeProject(dir) });

    const note = path.join(dir, "note.md");
    const scratch = path.join(dir, "scratch.txt");
    fs.writeFileSync(note, "a\nb\nc\n", "utf8");

    // Turn 1: create scratch.txt and replace line b -> b1 in note.md
    captureToolPreSnapshot({ snapDir, toolCallId: "t1-s", toolName: "write", rawPath: "scratch.txt", cwd: dir, authorizedRoots: [dir] });
    fs.writeFileSync(scratch, "temp\n", "utf8");
    store.recordToolMutation({ turnId: "t1", startedAt: 1000, snapDir, toolCallId: "t1-s", toolName: "write", filePath: "scratch.txt" });

    captureToolPreSnapshot({ snapDir, toolCallId: "t1-n", toolName: "edit", rawPath: "note.md", cwd: dir, authorizedRoots: [dir] });
    fs.writeFileSync(note, "a\nb1\nc\n", "utf8");
    store.recordToolMutation({ turnId: "t1", startedAt: 1000, snapDir, toolCallId: "t1-n", toolName: "edit", filePath: "note.md" });

    // Turn 2: edit note.md again (b1 -> b2, add d) and delete scratch.txt via shell
    captureToolPreSnapshot({ snapDir, toolCallId: "t2-n", toolName: "edit", rawPath: "note.md", cwd: dir, authorizedRoots: [dir] });
    fs.writeFileSync(note, "a\nb2\nc\nd\n", "utf8");
    store.recordToolMutation({ turnId: "t2", startedAt: 2000, snapDir, toolCallId: "t2-n", toolName: "edit", filePath: "note.md" });

    // Touch t1 again via recordToolMutation or ensureTurn won't corrupt chronological order
    fs.rmSync(scratch);
    store.recordToolMutation({ turnId: "t2", startedAt: 2000, snapDir, toolCallId: "t2-del", toolName: "edit", filePath: "scratch.txt" });
    // Actually simulate deleting pre-existing file tracked in t1 when t2 didn't pre-capture: note scratch's t2 before existed, t2 after !existed -> net t1(!existed) vs t2(!existed) cancels!

    const summary = store.getSessionFileSummaries(["t1", "t2"]);
    // scratch.txt was created in t1 and deleted in t2 -> net cancelled!
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      path: "note.md",
      kind: "edited",
      added: 2,
      removed: 1,
      turnCount: 2,
      latestTurnId: "t2",
      revertible: true
    });

    const netDiff = await store.getSessionFileDiff(["t1", "t2"], "note.md");
    expect(netDiff?.diff).toContain("-b\n");
    expect(netDiff?.diff).toContain("+b2\n");
    expect(netDiff?.diff).not.toContain("+b1\n");
    expect(netDiff?.added).toBe(2);
    expect(netDiff?.removed).toBe(1);

    await expect(store.getSessionFileDiff(["t1", "t2"], "../outside.txt")).rejects.toThrow(ForbiddenPathError);
  });

  it("never records or deletes targets of new Git symlinks or git rm --cached files", async () => {
    const repo = makeTmpDir("pi-tfs-gitp0-");
    const snapDir = makeTmpDir("pi-tfs-gitp0s-");
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    const orig = path.join(repo, "keep.txt");
    const cachedOnly = path.join(repo, "cached-keep.txt");
    fs.writeFileSync(orig, "keep-me\n", "utf8");
    fs.writeFileSync(cachedOnly, "stay-on-disk\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const store = new TurnFileStore({ cwd: repo, getProject: () => makeProject(repo) });
    captureGitPreSnapshot({ snapDir, cwd: repo, authorizedRoots: [repo], runEpoch: 1 });
    // P0-1: Create an internal symlink pointing at keep.txt
    fs.symlinkSync(orig, path.join(repo, "alias.txt"));
    // P0-2: git rm --cached produces both D and ?? in porcelain output while disk file is unchanged
    execFileSync("git", ["rm", "--cached", "cached-keep.txt"], { cwd: repo });

    const changes = await store.finalizeTurnFromSnapDir({ turnId: "turn-p0", startedAt: 1000, snapDir, runEpoch: 1 });
    expect(changes ?? []).toEqual([]);
    store.revertTurnFiles("turn-p0");
    expect(fs.readFileSync(orig, "utf8")).toBe("keep-me\n");
    expect(fs.readFileSync(cachedOnly, "utf8")).toBe("stay-on-disk\n");
  });

  it("redacts secrets in diff responses, blocks auth.json diff, and preserves exact raw revert", async () => {
    const dir = makeTmpDir("pi-tfs-redact-");
    const snapDir = makeTmpDir("pi-tfs-redsnap-");
    fs.mkdirSync(path.join(dir, ".pi"), { recursive: true });
    const mcpFile = path.join(dir, ".pi", "mcp.json");
    const authFile = path.join(dir, ".pi", "auth.json");
    const origMcp = JSON.stringify({ mcpServers: { srv: { url: "https://example.com", headers: { Authorization: "Bearer old-secret-999" } } } }, null, 2) + "\n";
    fs.writeFileSync(mcpFile, origMcp, "utf8");
    fs.writeFileSync(authFile, "{\"token\":\"raw-auth\"}\n", "utf8");

    const store = new TurnFileStore({ cwd: dir, getProject: () => makeProject(dir) });
    captureToolPreSnapshot({ snapDir, toolCallId: "m1", toolName: "edit", rawPath: ".pi/mcp.json", cwd: dir, authorizedRoots: [dir] });
    fs.writeFileSync(
      mcpFile,
      JSON.stringify({ mcpServers: { srv: { url: "https://new.example.com", headers: { Authorization: "Bearer new-secret-777" } } } }, null, 2) + "\n",
      "utf8"
    );
    store.recordToolMutation({ turnId: "turn-sec", startedAt: 1000, snapDir, toolCallId: "m1", toolName: "edit", filePath: ".pi/mcp.json" });

    const diff = await store.getTurnFileDiff("turn-sec", ".pi/mcp.json");
    expect(diff?.diff).not.toContain("old-secret-999");
    expect(diff?.diff).not.toContain("new-secret-777");
    expect(diff?.diff).toContain("new.example.com");

    await expect(store.getTurnFileDiff("turn-sec", ".pi/auth.json")).rejects.toThrow(ForbiddenPathError);

    // Reverting still restores exact unredacted original secrets on disk
    const rev = store.revertTurnFiles("turn-sec", ".pi/mcp.json");
    expect(rev.revertedPaths).toEqual([".pi/mcp.json"]);
    expect(fs.readFileSync(mcpFile, "utf8")).toBe(origMcp);
  });

  it("blocks symlink-redirected authorized root, preflights multi-folder revert atomically, and preserves POSIX mode", async () => {
    const parent = makeTmpDir("pi-tfs-p1-");
    const dirA = path.join(parent, "projA");
    const dirB = path.join(parent, "projB");
    const outside = path.join(parent, "outside");
    const snapDir = makeTmpDir("pi-tfs-p1s-");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    let folders = [dirA, dirB];
    const store = new TurnFileStore({
      cwd: dirA,
      getProject: () => makeProject(dirA, folders.slice(1))
    });

    const script = path.join(dirA, "run.sh");
    fs.writeFileSync(script, "#!/bin/sh\necho v1\n", { mode: 0o755 });
    const fileB = path.join(dirB, "shared.txt");
    fs.writeFileSync(fileB, "b1\n", "utf8");

    captureToolPreSnapshot({ snapDir, toolCallId: "s1", toolName: "write", rawPath: script, cwd: dirA, authorizedRoots: folders });
    fs.rmSync(script);
    captureToolPreSnapshot({ snapDir, toolCallId: "s2", toolName: "edit", rawPath: fileB, cwd: dirA, authorizedRoots: folders });
    fs.writeFileSync(fileB, "b2\n", "utf8");
    store.recordToolMutation({ turnId: "t-multi", startedAt: 1000, snapDir, toolCallId: "s1", toolName: "write", filePath: script });
    store.recordToolMutation({ turnId: "t-multi", startedAt: 1000, snapDir, toolCallId: "s2", toolName: "edit", filePath: fileB });

    // Remove dirB from authorized folders: whole-turn revert must fail preflight cleanly BEFORE restoring run.sh!
    folders = [dirA];
    expect(() => store.revertTurnFiles("t-multi")).toThrow(ForbiddenPathError);
    expect(fs.existsSync(script)).toBe(false);

    // Re-add dirB and revert single file run.sh: deleted file returns with original 0755 executable mode!
    folders = [dirA, dirB];
    const rev = store.revertTurnFiles("t-multi", { rawPath: "run.sh" });
    expect(rev.revertedPaths).toEqual(["run.sh"]);
    expect(fs.readFileSync(script, "utf8")).toBe("#!/bin/sh\necho v1\n");
    if (process.platform !== "win32") {
      expect(fs.statSync(script).mode & 0o777).toBe(0o755);
    }

    // Replace registered folder path with symlink redirecting to outside -> rejected!
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.symlinkSync(outside, dirB);
    await expect(store.getTurnFileDiff("t-multi", fileB)).rejects.toThrow(ForbiddenPathError);
  });

  it("ignores stale runEpoch snapshots, rekeys turns strictly 1-to-1, preserves zero-net [], and tracks in-turn git commit", async () => {
    const repo = makeTmpDir("pi-tfs-epoch-");
    const snapDir = makeTmpDir("pi-tfs-epochs-");
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "app.txt"), "base\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const store = new TurnFileStore({ cwd: repo, getProject: () => makeProject(repo) });

    // Orphan snapshot from crashed runEpoch=1 must be ignored when finalized under runEpoch=2
    captureGitPreSnapshot({ snapDir, cwd: repo, authorizedRoots: [repo], runEpoch: 1 });
    fs.writeFileSync(path.join(repo, "app.txt"), "external-edit\n", "utf8");
    const ignored = await store.finalizeTurnFromSnapDir({ turnId: "t-ep2", startedAt: 2000, snapDir, runEpoch: 2 });
    expect(ignored).toBeNull();

    // Turn under runEpoch=3 modifies and commits within shell -> still shows diff vs pre-turn HEAD!
    execFileSync("git", ["checkout", "--", "app.txt"], { cwd: repo });
    captureGitPreSnapshot({ snapDir, cwd: repo, authorizedRoots: [repo], runEpoch: 3 });
    fs.writeFileSync(path.join(repo, "app.txt"), "base\ncommitted-in-shell\n", "utf8");
    execFileSync("git", ["add", "app.txt"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "shell commit"], { cwd: repo });
    const committedSum = await store.finalizeTurnFromSnapDir({
      turnId: "t-commit",
      startedAt: 3000,
      snapDir,
      runEpoch: 3,
      turnMeta: { userText: "commit", toolCallIds: ["call-bash-commit"] }
    });
    expect(committedSum).toHaveLength(1);
    expect(committedSum![0]).toMatchObject({ path: "app.txt", kind: "edited", added: 1, removed: 0, revertible: false });

    // Record an edit on f.txt then revert/restore to zero-net -> tracked turn preserves [] across 1-to-1 rekeying
    const f = path.join(repo, "f.txt");
    fs.writeFileSync(f, "orig\n", "utf8");
    captureToolPreSnapshot({ snapDir, toolCallId: "call-z1", toolName: "edit", rawPath: "f.txt", cwd: repo, authorizedRoots: [repo], runEpoch: 3 });
    fs.writeFileSync(f, "changed\n", "utf8");
    store.recordToolMutation({ turnId: "t-zero", startedAt: 4000, snapDir, runEpoch: 3, toolCallId: "call-z1", toolName: "edit", filePath: "f.txt" });
    captureToolPreSnapshot({ snapDir, toolCallId: "call-z2", toolName: "edit", rawPath: "f.txt", cwd: repo, authorizedRoots: [repo], runEpoch: 3 });
    fs.writeFileSync(f, "orig\n", "utf8");
    const zeroOut = store.recordToolMutation({ turnId: "t-zero", startedAt: 4000, snapDir, runEpoch: 3, toolCallId: "call-z2", toolName: "edit", filePath: "f.txt" });
    expect(zeroOut).toEqual([]);

    const rekeyed = store.rekeyTurns([
      {
        id: "rebuilt-unrelated",
        userMessage: { text: "unrelated", timestamp: 4100 },
        status: "completed",
        assistantText: "",
        thinkingBlocks: [],
        toolCalls: [],
        summaryLabel: "",
        liveStatusText: "",
        startedAt: 4100,
        stats: { toolCallCount: 0, toolErrorCount: 0, thinkingBlockCount: 0 }
      },
      {
        id: "rebuilt-zero",
        userMessage: { text: "zero", timestamp: 9000 },
        status: "completed",
        assistantText: "",
        thinkingBlocks: [],
        toolCalls: [
          {
            toolCallId: "call-z1",
            toolName: "edit",
            status: "completed",
            argsPreview: "",
            position: { offset: 0, order: 0 },
            previewText: "",
            totalBytes: 0,
            bufferedBytes: 0,
            truncated: false,
            isError: false
          }
        ],
        summaryLabel: "",
        liveStatusText: "",
        startedAt: 9000,
        stats: { toolCallCount: 1, toolErrorCount: 0, thinkingBlockCount: 0 }
      }
    ]);
    expect(rekeyed.has("rebuilt-unrelated")).toBe(false);
    expect(rekeyed.get("rebuilt-zero")).toEqual([]);
  });

  it("prevents cross-session file attribution across linked secondary repos and same-repo parallel sessions", async () => {
    const parentDir = makeTmpDir("pi-web-cross-sess-");
    const repoA = path.join(parentDir, "pi-web");
    const repoB = path.join(parentDir, "tokpulse");
    const snapDirA = path.join(parentDir, "snap-a");
    const snapDirB = path.join(parentDir, "snap-b");
    const snapDirInFlight = path.join(parentDir, "snap-inflight");
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });
    fs.mkdirSync(snapDirA, { recursive: true });
    fs.mkdirSync(snapDirB, { recursive: true });
    fs.mkdirSync(snapDirInFlight, { recursive: true });

    const initAndCommit = (dir: string, message: string) => {
      execFileSync("git", ["init"], { cwd: dir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
      execFileSync("git", ["config", "user.name", "Tester"], { cwd: dir });
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-m", message], { cwd: dir });
    };

    fs.writeFileSync(path.join(repoA, "a.ts"), "export const a = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoA, "sibling.ts"), "export const s = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoA, "inflight.ts"), "export const f = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoB, "PopoverApp.tsx"), "export const p = 1;\n", "utf8");
    initAndCommit(repoA, "init a");
    initAndCommit(repoB, "init b");

    const projectA = makeProject(repoA, [repoB]);
    const storeA = new TurnFileStore({ cwd: repoA, getProject: () => projectA });
    const storeB = new TurnFileStore({ cwd: repoB, getProject: () => makeProject(repoB) });
    const storeSameRepoSibling = new TurnFileStore({ cwd: repoA, getProject: () => makeProject(repoA) });

    const now = Date.now();
    // Session A runs a bash command in repoA -> captures git-pre across both authorized roots (repoA + linked repoB).
    captureGitPreSnapshot({
      snapDir: snapDirA,
      authorizedRoots: [repoA, repoB],
      runEpoch: 1
    });

    // Session A explicitly writes 1 file inside repoA.
    captureToolPreSnapshot({
      snapDir: snapDirA,
      toolCallId: "call-a1",
      toolName: "edit",
      rawPath: "a.ts",
      cwd: repoA,
      authorizedRoots: [repoA, repoB],
      runEpoch: 1
    });
    fs.writeFileSync(path.join(repoA, "a.ts"), "export const a = 2;\n", "utf8");
    storeA.recordToolMutation({
      turnId: "turn-a",
      startedAt: now,
      snapDir: snapDirA,
      runEpoch: 1,
      toolCallId: "call-a1",
      toolName: "edit",
      filePath: "a.ts"
    });

    // Concurrently, Session B edits PopoverApp.tsx inside repoB (even via bash, no direct claim needed for Layer 2).
    fs.writeFileSync(path.join(repoB, "PopoverApp.tsx"), "export const p = 2;\n", "utf8");

    // Concurrently, a sibling session in repoA explicitly edits sibling.ts (Layer 1 recorded direct claim)
    // AND has an in-flight edit on inflight.ts whose tool_execution_end hasn't arrived yet.
    captureToolPreSnapshot({
      snapDir: snapDirB,
      toolCallId: "call-sib1",
      toolName: "edit",
      rawPath: "sibling.ts",
      cwd: repoA,
      authorizedRoots: [repoA],
      runEpoch: 1
    });
    fs.writeFileSync(path.join(repoA, "sibling.ts"), "export const s = 2;\n", "utf8");
    storeSameRepoSibling.recordToolMutation({
      turnId: "turn-sib",
      startedAt: now,
      snapDir: snapDirB,
      runEpoch: 1,
      toolCallId: "call-sib1",
      toolName: "edit",
      filePath: "sibling.ts"
    });

    captureToolPreSnapshot({
      snapDir: snapDirInFlight,
      toolCallId: "call-inflight",
      toolName: "edit",
      rawPath: "inflight.ts",
      cwd: repoA,
      authorizedRoots: [repoA],
      runEpoch: 1
    });
    fs.writeFileSync(path.join(repoA, "inflight.ts"), "export const f = 2;\n", "utf8");

    const claimed = storeSameRepoSibling.getDirectMutatedCanonicalKeys(
      now - 500,
      Date.now() + 500,
      snapDirInFlight
    );
    const summariesA = await storeA.finalizeTurnFromSnapDir({
      turnId: "turn-a",
      startedAt: now,
      snapDir: snapDirA,
      runEpoch: 1,
      externalOverlap: {
        claimedFileKeys: claimed,
        activePrimaryRoots: [repoB, repoA],
        bashCommands: ["git status --short"]
      }
    });

    // Session A must ONLY report its own `a.ts` — neither repoB's `PopoverApp.tsx`, sibling's `sibling.ts`, nor `inflight.ts`!
    const paths = (summariesA ?? []).map((s) => path.basename(s.path));
    expect(paths).toEqual(["a.ts"]);

    // Sanity check: when Session A's bash command explicitly references `tokpulse`, repoB changes ARE captured.
    const snapDirA2 = path.join(parentDir, "snap-a2");
    fs.mkdirSync(snapDirA2, { recursive: true });
    captureGitPreSnapshot({
      snapDir: snapDirA2,
      authorizedRoots: [repoA, repoB],
      runEpoch: 2
    });
    fs.writeFileSync(path.join(repoB, "PopoverApp.tsx"), "export const p = 3;\n", "utf8");
    const summariesMentioned = await storeA.finalizeTurnFromSnapDir({
      turnId: "turn-a2",
      startedAt: Date.now(),
      snapDir: snapDirA2,
      runEpoch: 2,
      externalOverlap: {
        claimedFileKeys: new Set(),
        activePrimaryRoots: [repoB],
        bashCommands: ["cd ../tokpulse && echo ok"]
      }
    });
    expect((summariesMentioned ?? []).map((s) => path.basename(s.path))).toContain("PopoverApp.tsx");
    expect(storeB.getDirectMutatedCanonicalKeys(0, Date.now()).size).toBe(0);
  });

  it("blocks revert clobbering when two concurrent sessions directly edit the same file", async () => {
    const repo = makeTmpDir("pi-web-same-file-p1-");
    const snapDirA = makeTmpDir("pi-web-same-file-snap-a-");
    const snapDirB = makeTmpDir("pi-web-same-file-snap-b-");
    const sharedFile = path.join(repo, "shared.ts");
    fs.writeFileSync(sharedFile, "export const v = 0;\n", "utf8");
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo });
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    const project = makeProject(repo);
    const storeA = new TurnFileStore({ cwd: repo, getProject: () => project });
    const storeB = new TurnFileStore({ cwd: repo, getProject: () => project });
    const now = Date.now();

    // Session A runs bash (captures git-pre) and edits shared.ts -> v = 1
    captureGitPreSnapshot({ snapDir: snapDirA, authorizedRoots: [repo], runEpoch: 1 });
    captureToolPreSnapshot({
      snapDir: snapDirA,
      toolCallId: "a-edit",
      toolName: "edit",
      rawPath: "shared.ts",
      cwd: repo,
      authorizedRoots: [repo],
      runEpoch: 1
    });
    fs.writeFileSync(sharedFile, "export const v = 1;\n", "utf8");
    storeA.recordToolMutation({
      turnId: "turn-a",
      startedAt: now,
      snapDir: snapDirA,
      runEpoch: 1,
      toolCallId: "a-edit",
      toolName: "edit",
      filePath: "shared.ts"
    });

    // Concurrently, Session B edits the SAME shared.ts -> v = 2
    captureToolPreSnapshot({
      snapDir: snapDirB,
      toolCallId: "b-edit",
      toolName: "edit",
      rawPath: "shared.ts",
      cwd: repo,
      authorizedRoots: [repo],
      runEpoch: 1
    });
    fs.writeFileSync(sharedFile, "export const v = 2;\n", "utf8");
    storeB.recordToolMutation({
      turnId: "turn-b",
      startedAt: now,
      snapDir: snapDirB,
      runEpoch: 1,
      toolCallId: "b-edit",
      toolName: "edit",
      filePath: "shared.ts"
    });

    // Session A settles while Session B holds a direct claim on shared.ts
    const claimedByB = storeB.getDirectMutatedCanonicalKeys(now - 500, Date.now() + 500, snapDirB, 1);
    const summariesA = await storeA.finalizeTurnFromSnapDir({
      turnId: "turn-a",
      startedAt: now,
      snapDir: snapDirA,
      runEpoch: 1,
      externalOverlap: {
        claimedFileKeys: claimedByB,
        activePrimaryRoots: [repo],
        bashCommands: ["git status"]
      }
    });

    expect(summariesA).toHaveLength(1);
    expect(summariesA![0]).toMatchObject({ path: "shared.ts", revertible: false });

    // Reverting Session A must NOT overwrite Session B's `v = 2` content on disk!
    const revertRes = storeA.revertTurnFiles("turn-a");
    expect(revertRes.revertedPaths).toEqual([]);
    expect(fs.readFileSync(sharedFile, "utf8")).toBe("export const v = 2;\n");

    // Session A's own diff still shows A's edit (0 -> 1), NOT Session B's edit (0 -> 2).
    const diffA = await storeA.getTurnFileDiff("turn-a", "shared.ts");
    expect(diffA?.diff).toContain("+export const v = 1;");
    expect(diffA?.diff).not.toContain("+export const v = 2;");
  });

  it("tracks and reverts Pi 1.11+ literal @scoped and Unicode-space paths cleanly", async () => {
    const repo = makeTmpDir("pi-tfs-literal-");
    const snapDir = makeTmpDir("pi-tfs-literal-snap-");
    const typesDir = path.join(repo, "@types");
    fs.mkdirSync(typesDir, { recursive: true });
    const scopedFile = path.join(typesDir, "global.d.ts");
    const unicodeFile = path.join(repo, "会議\u3000メモ.md");
    fs.writeFileSync(scopedFile, "declare const a: string;\n", "utf8");
    fs.writeFileSync(unicodeFile, "before\n", "utf8");

    vi.stubEnv("PI_STUDIO_LITERAL_TOOL_PATHS", "1");
    cleanups.push(() => vi.unstubAllEnvs());

    const store = new TurnFileStore({ cwd: repo, getProject: () => makeProject(repo) });
    expect(captureToolPreSnapshot({
      snapDir,
      toolCallId: "lit-1",
      toolName: "edit",
      rawPath: "@types/global.d.ts",
      cwd: repo,
      authorizedRoots: [repo],
      runEpoch: 1
    }).recorded).toBe(true);
    expect(captureToolPreSnapshot({
      snapDir,
      toolCallId: "lit-2",
      toolName: "write",
      rawPath: "会議\u3000メモ.md",
      cwd: repo,
      authorizedRoots: [repo],
      runEpoch: 1
    }).recorded).toBe(true);

    fs.writeFileSync(scopedFile, "declare const a: number;\n", "utf8");
    fs.writeFileSync(unicodeFile, "after\n", "utf8");

    store.recordToolMutation({
      turnId: "turn-lit",
      startedAt: 1000,
      snapDir,
      runEpoch: 1,
      toolCallId: "lit-1",
      toolName: "edit",
      filePath: "@types/global.d.ts"
    });
    const summaries = store.recordToolMutation({
      turnId: "turn-lit",
      startedAt: 1000,
      snapDir,
      runEpoch: 1,
      toolCallId: "lit-2",
      toolName: "write",
      filePath: "会議\u3000メモ.md"
    });
    expect(summaries?.map((s) => s.path).sort()).toEqual(["@types/global.d.ts", "会議\u3000メモ.md"]);
    const diff = await store.getTurnFileDiff("turn-lit", "@types/global.d.ts");
    expect(diff?.diff).toContain("-declare const a: string;");
    expect(diff?.diff).toContain("+declare const a: number;");

    const rev = store.revertTurnFiles("turn-lit");
    expect(rev.revertedPaths.sort()).toEqual(["@types/global.d.ts", "会議\u3000メモ.md"]);
    expect(fs.readFileSync(scopedFile, "utf8")).toBe("declare const a: string;\n");
    expect(fs.readFileSync(unicodeFile, "utf8")).toBe("before\n");
  });
});
