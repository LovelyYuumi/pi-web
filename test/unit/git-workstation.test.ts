import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkoutOrCreateBranch, getGitBranchesAndState } from "../../src/server/git-ops.js";
import {
  abortGitInProgressOp,
  compareGitRefs,
  deleteGitBranch,
  fetchGitRemote,
  getCompareFileDiff,
  getGitCommitFileDiff,
  getGitCommitFiles,
  getGitLog,
  mergeGitBranch,
  pullGitBranch,
  rebaseGitBranch
} from "../../src/server/git-workstation.js";
import { getProjectGitStatus } from "../../src/server/workspace-inspector.js";

const tempDirs: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Pi Tester",
      GIT_AUTHOR_EMAIL: "tester@example.com",
      GIT_COMMITTER_NAME: "Pi Tester",
      GIT_COMMITTER_EMAIL: "tester@example.com"
    }
  }).trim();
}

function createRepoWithRemote(): { remoteDir: string; repoDir: string } {
  const root = mkdtempSync(join(tmpdir(), "piw-git-ws-"));
  tempDirs.push(root);
  const remoteDir = join(root, "remote.git");
  const repoDir = join(root, "repo");
  mkdirSync(remoteDir);
  mkdirSync(repoDir);

  git(remoteDir, ["init", "--bare", "--initial-branch=main"]);
  git(repoDir, ["init", "--initial-branch=main"]);
  git(repoDir, ["config", "user.name", "Pi Tester"]);
  git(repoDir, ["config", "user.email", "tester@example.com"]);
  git(repoDir, ["remote", "add", "origin", remoteDir]);

  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Demo\nLine 1\n", "utf8");
  writeFileSync(join(repoDir, "src/app.ts"), "export const version = 1;\n", "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "feat: initial commit"]);
  git(repoDir, ["push", "-u", "origin", "main"]);
  return { remoteDir, repoDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("git-workstation backend", () => {
  it("lists local and remote branches and supports checkout of remote branch", async () => {
    const { repoDir } = createRepoWithRemote();
    git(repoDir, ["checkout", "-b", "feat/remote-only"]);
    writeFileSync(join(repoDir, "src/remote.ts"), "export const r = 1;\n", "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat: remote branch commit"]);
    git(repoDir, ["push", "-u", "origin", "feat/remote-only"]);
    git(repoDir, ["checkout", "main"]);
    git(repoDir, ["branch", "-D", "feat/remote-only"]);

    const listed = await getGitBranchesAndState("f1", repoDir);
    expect(listed.branches.some((b) => b.kind === "local" && b.name === "main" && b.current)).toBe(true);
    expect(listed.branches.some((b) => b.kind === "remote" && b.name === "origin/feat/remote-only")).toBe(true);

    const switched = await checkoutOrCreateBranch("f1", repoDir, { branch: "origin/feat/remote-only" });
    expect(switched.ok).toBe(true);
    const after = await getGitBranchesAndState("f1", repoDir);
    expect(after.current).toBe("feat/remote-only");
  });

  it("compares origin/main against working tree (excluding untracked by default, opt-in includeUntracked, and fullContext)", async () => {
    const { repoDir } = createRepoWithRemote();
    git(repoDir, ["checkout", "-b", "feat/review"]);
    const longBody = Array.from({ length: 20 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n") + "\n";
    writeFileSync(join(repoDir, "src/app.ts"), `export const version = 2;\n${longBody}export const mode = 'idea';\n`, "utf8");
    git(repoDir, ["add", "src/app.ts"]);
    git(repoDir, ["commit", "-m", "feat: bump version"]);

    // Also add an uncommitted untracked file.
    writeFileSync(join(repoDir, "src/notes.txt"), "hello\nworld\n", "utf8");

    // Default compare excludes untracked (not git-added) files, matching `git diff` / IDEA.
    const cmpDefault = await compareGitRefs("f1", repoDir, { baseRef: "origin/main", targetRef: "WORKTREE" });
    expect(cmpDefault.baseRef).toBe("origin/main");
    expect(cmpDefault.targetRef).toBe("WORKTREE");
    expect(cmpDefault.files.map((f) => f.path)).toEqual(["src/app.ts"]);
    const appEntry = cmpDefault.files.find((f) => f.path === "src/app.ts")!;
    expect(appEntry.status).toBe("M");
    expect(appEntry.added).toBe(22);
    expect(appEntry.removed).toBe(1);

    // Explicit opt-in includes untracked files.
    const cmpWithUntracked = await compareGitRefs("f1", repoDir, {
      baseRef: "origin/main",
      targetRef: "WORKTREE",
      includeUntracked: true
    });
    expect(cmpWithUntracked.files.map((f) => f.path)).toEqual(["src/app.ts", "src/notes.txt"]);
    const untrackedEntry = cmpWithUntracked.files.find((f) => f.path === "src/notes.txt")!;
    expect(untrackedEntry.untracked).toBe(true);
    expect(untrackedEntry.added).toBe(2);

    // Edit only the tail of README.md to verify hunk vs fullContext diff.
    const multiReadme = Array.from({ length: 18 }, (_, i) => `Section ${i + 1}`).join("\n") + "\n";
    writeFileSync(join(repoDir, "README.md"), multiReadme, "utf8");
    git(repoDir, ["add", "README.md"]);
    git(repoDir, ["commit", "-m", "docs: expand readme"]);
    writeFileSync(join(repoDir, "README.md"), multiReadme.replace("Section 18", "Section 18 updated"), "utf8");

    const hunkDiff = await getCompareFileDiff("f1", repoDir, {
      baseRef: "HEAD",
      targetRef: "WORKTREE",
      relPath: "README.md"
    });
    expect(hunkDiff.diff).not.toContain("Section 1\n");
    expect(hunkDiff.diff).toContain("+Section 18 updated");

    const fullDiff = await getCompareFileDiff("f1", repoDir, {
      baseRef: "HEAD",
      targetRef: "WORKTREE",
      relPath: "README.md",
      fullContext: true
    });
    expect(fullDiff.diff).toContain(" Section 1\n");
    expect(fullDiff.diff).toContain(" Section 10\n");
    expect(fullDiff.diff).toContain("+Section 18 updated");

    const notesDiff = await getCompareFileDiff("f1", repoDir, {
      baseRef: "origin/main",
      targetRef: "WORKTREE",
      relPath: "src/notes.txt"
    });
    expect(notesDiff.isUntracked).toBe(true);
    expect(notesDiff.diff).toContain("+hello");
  });

  it("returns structured conflict details on merge conflict and recovers cleanly via abort", async () => {
    const { repoDir } = createRepoWithRemote();
    git(repoDir, ["checkout", "-b", "feat/conflict"]);
    writeFileSync(join(repoDir, "src/app.ts"), "export const version = 100;\n", "utf8");
    git(repoDir, ["commit", "-am", "feat: branch change"]);

    git(repoDir, ["checkout", "main"]);
    writeFileSync(join(repoDir, "src/app.ts"), "export const version = 200;\n", "utf8");
    git(repoDir, ["commit", "-am", "feat: main change"]);

    const mergeRes = await mergeGitBranch("f1", repoDir, { sourceRef: "feat/conflict" });
    expect(mergeRes.ok).toBe(false);
    expect(mergeRes.conflicted).toBe(true);
    expect(mergeRes.conflictFiles).toContain("src/app.ts");

    const [status] = await getProjectGitStatus([{ folderId: "f1", name: "repo", path: repoDir }]);
    expect(status?.inProgressOp).toBe("merge");
    expect(status?.conflictFiles).toContain("src/app.ts");

    const abortRes = await abortGitInProgressOp("f1", repoDir);
    expect(abortRes.ok).toBe(true);

    const [afterAbort] = await getProjectGitStatus([{ folderId: "f1", name: "repo", path: repoDir }]);
    expect(afterAbort?.inProgressOp).toBeUndefined();
    expect(afterAbort?.conflictFiles).toBeUndefined();
  });

  it("supports fetch, pull (merge and rebase), rebase onto branch, and protected branch deletion", async () => {
    const { remoteDir, repoDir } = createRepoWithRemote();

    // Clone a second copy to push an upstream commit.
    const peerDir = join(remoteDir, "..", "peer");
    git(join(remoteDir, ".."), ["clone", remoteDir, peerDir]);
    git(peerDir, ["config", "user.name", "Peer"]);
    git(peerDir, ["config", "user.email", "peer@example.com"]);
    writeFileSync(join(peerDir, "README.md"), "# Demo\nLine 1\nLine from peer\n", "utf8");
    git(peerDir, ["commit", "-am", "docs: update readme from peer"]);
    git(peerDir, ["push", "origin", "main"]);

    const fetchRes = await fetchGitRemote("f1", repoDir);
    expect(fetchRes.ok).toBe(true);

    const [beforePull] = await getProjectGitStatus([{ folderId: "f1", name: "repo", path: repoDir }]);
    expect(beforePull?.behind).toBe(1);

    const pullRes = await pullGitBranch("f1", repoDir, { mode: "rebase" });
    expect(pullRes.ok).toBe(true);

    // Create a branch, rebase it onto main, then test delete protection.
    git(repoDir, ["checkout", "-b", "feat/temp"]);
    writeFileSync(join(repoDir, "src/temp.ts"), "export const t = 1;\n", "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat: temp"]);

    const rebaseRes = await rebaseGitBranch("f1", repoDir, { ontoRef: "main" });
    expect(rebaseRes.ok).toBe(true);

    // Cannot delete currently checked out branch.
    await expect(deleteGitBranch("f1", repoDir, { branch: "feat/temp" })).rejects.toThrow(/不能删除当前检出的分支/);

    git(repoDir, ["checkout", "main"]);
    // Safe delete refuses unmerged branch without force.
    await expect(deleteGitBranch("f1", repoDir, { branch: "feat/temp", force: false })).rejects.toThrow(/未合并/);

    const forceDel = await deleteGitBranch("f1", repoDir, { branch: "feat/temp", force: true });
    expect(forceDel.ok).toBe(true);
    expect(forceDel.forced).toBe(true);
  });

  it("returns paginated git log, single-commit files/diff, and multi-commit range diff", async () => {
    const { repoDir } = createRepoWithRemote();
    writeFileSync(join(repoDir, "src/a.ts"), "export const a = 1;\n", "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat: add module a"]);

    writeFileSync(join(repoDir, "src/b.ts"), "export const b = 2;\n", "utf8");
    git(repoDir, ["add", "."]);
    git(repoDir, ["commit", "-m", "feat: add module b"]);

    const logPage1 = await getGitLog("f1", repoDir, { limit: 2, skip: 0 });
    expect(logPage1.commits.length).toBe(2);
    expect(logPage1.hasMore).toBe(true);
    expect(logPage1.commits[0]!.subject).toBe("feat: add module b");
    expect(logPage1.commits[0]!.refs.some((r) => r.kind === "head" && r.name === "main")).toBe(true);

    const newestHash = logPage1.commits[0]!.hash;
    const prevHash = logPage1.commits[1]!.hash;

    const singleFiles = await getGitCommitFiles("f1", repoDir, { toHash: newestHash });
    expect(singleFiles.files.map((f) => f.path)).toEqual(["src/b.ts"]);

    // Range diff (even passed in reverse order) normalizes chronologically and includes both commits.
    const rangeFiles = await getGitCommitFiles("f1", repoDir, { fromHash: newestHash, toHash: prevHash });
    expect(rangeFiles.files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);

    const diff = await getGitCommitFileDiff("f1", repoDir, {
      fromHash: prevHash,
      toHash: newestHash,
      relPath: "src/a.ts"
    });
    expect(diff.diff).toContain("+export const a = 1;");

    const searchLog = await getGitLog("f1", repoDir, { query: "module a" });
    expect(searchLog.commits.length).toBe(1);
    expect(searchLog.commits[0]!.hash).toBe(prevHash);
  });

  it("rejects option-injection ref names, escaping paths, and directory pathspecs", async () => {
    const { repoDir } = createRepoWithRemote();
    writeFileSync(join(repoDir, "src/.env"), "API_KEY=super-secret-value\n", "utf8");
    git(repoDir, ["add", "-f", "src/.env"]);
    git(repoDir, ["commit", "-m", "chore: commit secret for boundary test"]);
    const latestHash = git(repoDir, ["rev-parse", "HEAD"]);

    await expect(compareGitRefs("f1", repoDir, { baseRef: "--exec=evil" })).rejects.toThrow(/无效/);
    await expect(mergeGitBranch("f1", repoDir, { sourceRef: "--strategy=ours" })).rejects.toThrow(/无效/);
    await expect(
      getCompareFileDiff("f1", repoDir, { baseRef: "HEAD", relPath: "../outside.txt" })
    ).rejects.toThrow(/无效/);
    await expect(
      getCompareFileDiff("f1", repoDir, { baseRef: "HEAD~1", relPath: "." })
    ).rejects.toThrow(/无效/);
    await expect(
      getCompareFileDiff("f1", repoDir, { baseRef: "HEAD~1", relPath: "src" })
    ).rejects.toThrow(/单个文件/);
    await expect(
      getGitCommitFileDiff("f1", repoDir, { toHash: latestHash, relPath: "src" })
    ).rejects.toThrow(/单个文件/);
    await expect(
      getGitCommitFileDiff("f1", repoDir, { toHash: latestHash, relPath: "src/.env" })
    ).rejects.toThrow(/安全红线/);
  });
});
