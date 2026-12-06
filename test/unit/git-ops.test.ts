import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkoutOrCreateBranch,
  commitStagedChanges,
  discardGitFiles,
  getGitBranchesAndState,
  stageGitFiles,
  unstageGitFiles
} from "../../src/server/git-ops.js";
import { FileConflictError, ForbiddenPathError, getProjectGitStatus } from "../../src/server/workspace-inspector.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeTempRepo(withInitialCommit = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-ops-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "user.name", "Pi Tester"]);
  git(dir, ["config", "user.email", "tester@example.com"]);
  if (withInitialCommit) {
    fs.writeFileSync(path.join(dir, "README.md"), "# Init\n", "utf8");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-m", "init"]);
  }
  return dir;
}

describe("git-ops", () => {
  it("flags repository subdirectories as unauthorized and rejects write operations with 403 error", async () => {
    const repo = makeTempRepo(true);
    const subDir = path.join(repo, "packages", "web");
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, "app.ts"), "export const v = 1;\n", "utf8");

    const statuses = await getProjectGitStatus([{ folderId: "sub", name: "web", path: subDir }]);
    expect(statuses[0]?.isGitRepo).toBe(true);
    expect(statuses[0]?.repoRootAuthorized).toBe(false);

    await expect(stageGitFiles("sub", subDir, ["app.ts"])).rejects.toThrow(ForbiddenPathError);
    await expect(unstageGitFiles("sub", subDir, ["app.ts"])).rejects.toThrow(ForbiddenPathError);
    await expect(discardGitFiles("sub", subDir, [{ path: "app.ts" }])).rejects.toThrow(ForbiddenPathError);
    await expect(commitStagedChanges("sub", subDir, "msg", "fp")).rejects.toThrow(ForbiddenPathError);
    await expect(checkoutOrCreateBranch("sub", subDir, { branch: "feat", create: true })).rejects.toThrow(
      ForbiddenPathError
    );
  });

  it("handles unborn HEAD stage, unstage via git rm --cached without deleting disk file, and initial commit via stdin", async () => {
    const repo = makeTempRepo(false);
    const file = path.join(repo, "hello.txt");
    fs.writeFileSync(file, "hello unborn\n", "utf8");

    await stageGitFiles("root", repo, ["hello.txt"]);
    let statuses = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    expect(statuses[0]?.hasHead).toBe(false);
    expect(statuses[0]?.stagedCount).toBe(1);

    await unstageGitFiles("root", repo, ["hello.txt"]);
    expect(fs.existsSync(file)).toBe(true);
    statuses = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    expect(statuses[0]?.stagedCount).toBe(0);
    expect(statuses[0]?.changes[0]?.untracked).toBe(true);

    await stageGitFiles("root", repo, ["hello.txt"]);
    statuses = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    const fp = statuses[0]!.indexFingerprint!;
    const res = await commitStagedChanges("root", repo, "feat: initial\n\nwith body & $quotes `ok`", fp);
    expect(res.ok).toBe(true);
    expect(res.summary).toBe("feat: initial");
    expect(git(repo, ["log", "-1", "--pretty=%B"])).toContain("with body & $quotes `ok`");
  });

  it("enforces mtimeMs/size guard on discard and restores/deletes cleanly when matching", async () => {
    const repo = makeTempRepo(true);
    const readme = path.join(repo, "README.md");
    const scratch = path.join(repo, "scratch.tmp");
    fs.writeFileSync(readme, "# Modified\n", "utf8");
    fs.writeFileSync(scratch, "temp\n", "utf8");

    const statuses = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    const readmeEntry = statuses[0]!.changes.find((c) => c.path === "README.md")!;
    const scratchEntry = statuses[0]!.changes.find((c) => c.path === "scratch.tmp")!;

    // Modify externally so mtime/size diverges from snapshot
    fs.writeFileSync(readme, "# Modified Externally With Different Size\n", "utf8");
    await expect(
      discardGitFiles("root", repo, [
        { path: "README.md", mtimeMs: readmeEntry.mtimeMs, size: readmeEntry.size }
      ])
    ).rejects.toThrow(FileConflictError);

    // Missing mtimeMs/size on existing file must fail closed with FileConflictError
    await expect(discardGitFiles("root", repo, [{ path: "README.md" }])).rejects.toThrow(FileConflictError);

    // Refresh snapshot then discard both tracked & untracked files
    const refreshed = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    const latestReadme = refreshed[0]!.changes.find((c) => c.path === "README.md")!;
    await discardGitFiles("root", repo, [
      { path: "README.md", mtimeMs: latestReadme.mtimeMs, size: latestReadme.size },
      { path: "scratch.tmp", mtimeMs: scratchEntry.mtimeMs, size: scratchEntry.size }
    ]);
    expect(fs.readFileSync(readme, "utf8")).toBe("# Init\n");
    expect(fs.existsSync(scratch)).toBe(false);
  });

  it("enforces indexFingerprint on commit and surfaces pre-commit hook errors", async () => {
    const repo = makeTempRepo(true);
    const a = path.join(repo, "a.txt");
    const b = path.join(repo, "b.txt");
    fs.writeFileSync(a, "1\n", "utf8");
    fs.writeFileSync(b, "2\n", "utf8");

    await stageGitFiles("root", repo, ["a.txt"]);
    const s1 = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    const staleFp = s1[0]!.indexFingerprint!;

    // Mutate staging area after snapshot
    await stageGitFiles("root", repo, ["b.txt"]);
    await expect(commitStagedChanges("root", repo, "should conflict", staleFp)).rejects.toThrow(FileConflictError);

    // Empty staging area check
    await unstageGitFiles("root", repo, ["a.txt", "b.txt"]);
    const sEmpty = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    await expect(commitStagedChanges("root", repo, "empty commit", sEmpty[0]!.indexFingerprint!)).rejects.toThrow(
      "暂存区为空"
    );

    // Failing pre-commit hook error propagation
    const hookPath = path.join(repo, ".git", "hooks", "pre-commit");
    fs.writeFileSync(hookPath, "#!/bin/sh\necho 'lint failed on hook' >&2\nexit 1\n", { mode: 0o755 });
    await stageGitFiles("root", repo, ["a.txt"]);
    const sHook = await getProjectGitStatus([{ folderId: "root", name: "repo", path: repo }]);
    await expect(
      commitStagedChanges("root", repo, "trigger hook", sHook[0]!.indexFingerprint!)
    ).rejects.toThrow(/lint failed on hook/);
  });

  it("lists branches, creates and switches branches, and validates branch names", async () => {
    const repo = makeTempRepo(true);
    const before = await getGitBranchesAndState("root", repo);
    expect(before.current).toBe("main");
    expect(before.branches.map((b) => b.name)).toContain("main");

    await checkoutOrCreateBranch("root", repo, { branch: "feat/m2-git", create: true });
    const afterCreate = await getGitBranchesAndState("root", repo);
    expect(afterCreate.current).toBe("feat/m2-git");

    await checkoutOrCreateBranch("root", repo, { branch: "main", create: false });
    const afterSwitch = await getGitBranchesAndState("root", repo);
    expect(afterSwitch.current).toBe("main");

    await expect(checkoutOrCreateBranch("root", repo, { branch: "--bad-flag", create: true })).rejects.toThrow();
    await expect(checkoutOrCreateBranch("root", repo, { branch: "bad..name", create: true })).rejects.toThrow();

    // Missing branch name matching a modified file must fail without discarding the file
    const readme = path.join(repo, "README.md");
    fs.writeFileSync(readme, "# Unsaved local edit\n", "utf8");
    await expect(checkoutOrCreateBranch("root", repo, { branch: "README.md", create: false })).rejects.toThrow(/找不到本地分支/);
    expect(fs.readFileSync(readme, "utf8")).toBe("# Unsaved local edit\n");

    // Literal pathspecs prevent wildcard glob staging
    fs.writeFileSync(path.join(repo, "wild.txt"), "secret\n", "utf8");
    await expect(stageGitFiles("root", repo, ["*.txt"])).rejects.toThrow();
  });
});
