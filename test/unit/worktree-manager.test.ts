import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bringBackWorktree,
  createIsolatedWorktree,
  inspectWorktreeCleanup,
  inspectWorktreeDiff,
  inspectWorktreeSetupScript,
  removeIsolatedWorktree,
  runWorktreeSetupScript
} from "../../src/server/worktree-manager.js";
import { WorktreeStore } from "../../src/server/worktree-store.js";
import { FileConflictError, ForbiddenPathError } from "../../src/server/workspace-inspector.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeTempFixture(withCommit = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-wt-test-"));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const stateDir = path.join(root, "state");
  const worktreesDir = path.join(stateDir, "worktrees");
  const storePath = path.join(stateDir, "worktrees.json");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(worktreesDir, { recursive: true });

  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "core.autocrlf", "false"]);
  git(repo, ["config", "user.name", "Pi Tester"]);
  git(repo, ["config", "user.email", "tester@example.com"]);
  if (withCommit) {
    fs.writeFileSync(path.join(repo, ".gitignore"), "*.local\n", "utf8");
    fs.writeFileSync(path.join(repo, "README.md"), "# Base\n", "utf8");
    git(repo, ["add", ".gitignore", "README.md"]);
    git(repo, ["commit", "-m", "init"]);
  }

  return { root, repo, stateDir, worktreesDir, storePath };
}

describe("worktree-manager & worktree-store", () => {
  it("rejects subdirectories (403) and unborn HEAD repositories", async () => {
    const f1 = makeTempFixture(true);
    const sub = path.join(f1.repo, "sub");
    fs.mkdirSync(sub, { recursive: true });
    const store1 = new WorktreeStore(f1.storePath);
    await expect(
      createIsolatedWorktree({
        store: store1,
        worktreesBaseDir: f1.worktreesDir,
        projectId: "p1",
        sourceFolderId: "f-sub",
        sourceFolderPath: sub
      })
    ).rejects.toThrow(ForbiddenPathError);

    const f2 = makeTempFixture(false);
    const store2 = new WorktreeStore(f2.storePath);
    await expect(
      createIsolatedWorktree({
        store: store2,
        worktreesBaseDir: f2.worktreesDir,
        projectId: "p2",
        sourceFolderId: "f-root",
        sourceFolderPath: f2.repo
      })
    ).rejects.toThrow(/unborn HEAD|尚无初始提交/);
  });

  it("creates isolated worktree, gates .pi/worktree-setup.sh by exact SHA-256 hash, and blocks symlink scripts", async () => {
    const f = makeTempFixture(true);
    fs.mkdirSync(path.join(f.repo, ".pi"), { recursive: true });
    fs.writeFileSync(
      path.join(f.repo, ".pi", "worktree-setup.sh"),
      "#!/bin/sh\necho setup-ran > .setup-ok\n",
      "utf8"
    );
    git(f.repo, ["add", ".pi/worktree-setup.sh"]);
    git(f.repo, ["commit", "-m", "add setup script"]);

    const store = new WorktreeStore(f.storePath);
    const { worktree, setupScript } = await createIsolatedWorktree({
      store,
      worktreesBaseDir: f.worktreesDir,
      projectId: "proj1",
      sourceFolderId: "root",
      sourceFolderPath: f.repo,
      taskLabel: "feature auth"
    });

    expect(worktree.branchName).toMatch(/^pi\/feature-auth-/);
    expect(worktree.authorizedRoot).toBe(worktree.worktreePath);
    // Script must NEVER run automatically on creation
    expect(fs.existsSync(path.join(worktree.worktreePath, ".setup-ok"))).toBe(false);
    expect(setupScript?.alreadyApproved).toBe(false);
    expect(setupScript?.sha256).toHaveLength(64);

    // Tampered hash rejected (409)
    await expect(runWorktreeSetupScript(store, worktree, "0".repeat(64))).rejects.toThrow(FileConflictError);

    // Exact SHA-256 executes and records per-worktree approval
    const runRes = await runWorktreeSetupScript(store, worktree, setupScript!.sha256);
    expect(runRes.ok).toBe(true);
    expect(fs.readFileSync(path.join(worktree.worktreePath, ".setup-ok"), "utf8").trim()).toBe("setup-ran");
    expect(runRes.worktree.setupScriptApprovedHash).toBe(setupScript!.sha256);

    // Failed setup script must NOT persist setupScriptApprovedHash
    fs.writeFileSync(path.join(worktree.worktreePath, ".pi", "worktree-setup.sh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const failingScript = inspectWorktreeSetupScript(worktree.worktreePath)!;
    const failRes = await runWorktreeSetupScript(store, runRes.worktree, failingScript.sha256);
    expect(failRes.ok).toBe(false);
    expect(failRes.exitCode).toBe(1);
    expect(store.get(worktree.worktreeId)?.setupScriptApprovedHash).not.toBe(failingScript.sha256);

    // Replace script with symlink -> blocked with ForbiddenPathError
    const evilScript = path.join(f.root, "evil.sh");
    fs.writeFileSync(evilScript, "#!/bin/sh\necho evil\n", "utf8");
    fs.unlinkSync(path.join(worktree.worktreePath, ".pi", "worktree-setup.sh"));
    fs.symlinkSync(evilScript, path.join(worktree.worktreePath, ".pi", "worktree-setup.sh"));
    expect(() => inspectWorktreeSetupScript(worktree.worktreePath)).toThrow(ForbiddenPathError);
  });

  it("enforces conservative bring-back (clean worktree + clean parent + abort on conflict) and safe cleanup", async () => {
    const f = makeTempFixture(true);
    const store = new WorktreeStore(f.storePath);
    const { worktree } = await createIsolatedWorktree({
      store,
      worktreesBaseDir: f.worktreesDir,
      projectId: "proj1",
      sourceFolderId: "root",
      sourceFolderPath: f.repo,
      taskLabel: "safe merge"
    });

    // Uncommitted change in worktree blocks bring-back
    fs.writeFileSync(path.join(worktree.worktreePath, "feature.txt"), "hello wt\n", "utf8");
    const dirtyDiff = await inspectWorktreeDiff(worktree);
    expect(dirtyDiff.canBringBack).toBe(false);
    await expect(bringBackWorktree(store, worktree)).rejects.toThrow(FileConflictError);

    // Commit in worktree
    git(worktree.worktreePath, ["add", "feature.txt"]);
    git(worktree.worktreePath, ["commit", "-m", "feat: add feature.txt"]);

    // Dirty parent repo blocks bring-back
    fs.writeFileSync(path.join(f.repo, "parent-dirty.txt"), "wip\n", "utf8");
    await expect(bringBackWorktree(store, worktree)).rejects.toThrow(FileConflictError);
    fs.unlinkSync(path.join(f.repo, "parent-dirty.txt"));

    // Clean parent repo succeeds
    const merged = await bringBackWorktree(store, worktree);
    expect(merged.ok).toBe(true);
    expect(merged.worktree.status).toBe("merged");
    expect(fs.readFileSync(path.join(f.repo, "feature.txt"), "utf8")).toBe("hello wt\n");

    // Post-merge diff must show 0 aheadCommits and disallow redundant bring-back
    const postMergeDiff = await inspectWorktreeDiff(merged.worktree);
    expect(postMergeDiff.aheadCommits).toHaveLength(0);
    expect(postMergeDiff.canBringBack).toBe(false);

    // Ignored file warning & busy protection on cleanup
    fs.writeFileSync(path.join(worktree.worktreePath, "secret.local"), "local\n", "utf8");
    const check = await inspectWorktreeCleanup(merged.worktree, { hasActiveSession: true, isBusy: true });
    expect(check.ignoredFiles).toContain("secret.local");
    expect(check.safeToRemove).toBe(false);

    await expect(
      removeIsolatedWorktree({
        store,
        worktreesBaseDir: f.worktreesDir,
        record: merged.worktree,
        hasActiveSession: true,
        isBusy: true,
        stopIdleSession: async () => {}
      })
    ).rejects.toThrow(FileConflictError);

    // Remove cleanly when idle
    const removed = await removeIsolatedWorktree({
      store,
      worktreesBaseDir: f.worktreesDir,
      record: merged.worktree,
      force: false,
      deleteBranch: true,
      hasActiveSession: false,
      isBusy: false,
      stopIdleSession: async () => {}
    });
    expect(removed.ok).toBe(true);
    expect(removed.removedBranch).toBe(true);
    expect(fs.existsSync(worktree.worktreePath)).toBe(false);
  });

  it("aborts conflicting merge cleanly leaving parent clean and scans orphans on startup without deleting them", async () => {
    const f = makeTempFixture(true);
    const store = new WorktreeStore(f.storePath);
    const { worktree } = await createIsolatedWorktree({
      store,
      worktreesBaseDir: f.worktreesDir,
      projectId: "proj1",
      sourceFolderId: "root",
      sourceFolderPath: f.repo,
      taskLabel: "conflict"
    });

    // Conflicting edits on README.md in both worktree and main
    fs.writeFileSync(path.join(worktree.worktreePath, "README.md"), "# From Worktree\n", "utf8");
    git(worktree.worktreePath, ["add", "README.md"]);
    git(worktree.worktreePath, ["commit", "-m", "wt change"]);

    fs.writeFileSync(path.join(f.repo, "README.md"), "# From Main\n", "utf8");
    git(f.repo, ["add", "README.md"]);
    git(f.repo, ["commit", "-m", "main change"]);

    await expect(bringBackWorktree(store, worktree)).rejects.toThrow(FileConflictError);
    // Parent repo must remain completely clean after aborted merge
    expect(git(f.repo, ["status", "--porcelain"])).toBe("");
    expect(fs.readFileSync(path.join(f.repo, "README.md"), "utf8")).toBe("# From Main\n");

    // Simulate orphan directory on disk & restart WorktreeStore
    const orphanDir = path.join(f.worktreesDir, "proj1", "wt-stray999");
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, "keep.txt"), "do not auto delete", "utf8");

    const reloaded = new WorktreeStore(f.storePath);
    const scan = reloaded.scanOrphans(f.worktreesDir);
    expect(scan.orphanCount).toBe(1);
    expect(reloaded.get("wt-stray999")?.status).toBe("orphan");
    expect(fs.existsSync(path.join(orphanDir, "keep.txt"))).toBe(true);
  });
});
