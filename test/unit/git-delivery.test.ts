import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateAiCommitMessage,
  getGitRemoteDeliveryStatus,
  pushGitBranch,
  stageOrUnstageGitHunk
} from "../../src/server/git-delivery.js";
import { FileConflictError, ForbiddenPathError, getFolderGitDiff } from "../../src/server/workspace-inspector.js";

const tempDirs: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-git-delivery-"));
  tempDirs.push(dir);
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "user.name", "Pi Test"]);
  git(dir, ["config", "user.email", "pi-test@example.com"]);
  const lines = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`);
  fs.writeFileSync(path.join(dir, "demo.txt"), `${lines.join("\n")}\n`, "utf8");
  git(dir, ["add", "demo.txt"]);
  git(dir, ["commit", "-m", "chore: initial"]);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("§7.4 Git Advanced Delivery (Hunk Staging, AI Commit Guards, Push)", () => {
  it("issues deterministic diffVersion + hunkIds and stages/unstages a single hunk with 409 conflict protection", async () => {
    const repo = makeTempRepo();
    const file = path.join(repo, "demo.txt");
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
    // Modify two far-apart lines to create 2 discrete hunks
    lines[1] = "line-2-hunk-A";
    lines[27] = "line-28-hunk-B";
    fs.writeFileSync(file, `${lines.join("\n")}\n`, "utf8");

    const diff1 = await getFolderGitDiff("root", repo, "demo.txt");
    const unstagedLayer = diff1.layers?.find((l) => l.layer === "git-unstaged");
    expect(unstagedLayer?.diffVersion).toBeTruthy();
    expect(unstagedLayer?.hunkIds).toHaveLength(2);

    // Stale diffVersion must fail closed with FileConflictError (409)
    await expect(
      stageOrUnstageGitHunk("root", repo, {
        relPath: "demo.txt",
        mode: "stage",
        diffVersion: "stale00000000000",
        hunkId: unstagedLayer!.hunkIds![0]!
      })
    ).rejects.toThrow(FileConflictError);

    // Stage ONLY hunk #0
    await stageOrUnstageGitHunk("root", repo, {
      relPath: "demo.txt",
      mode: "stage",
      diffVersion: unstagedLayer!.diffVersion!,
      hunkId: unstagedLayer!.hunkIds![0]!
    });

    const stagedText = git(repo, ["diff", "--cached", "--", "demo.txt"]);
    const remainingUnstaged = git(repo, ["diff", "--", "demo.txt"]);
    expect(stagedText).toContain("+line-2-hunk-A");
    expect(stagedText).not.toContain("+line-28-hunk-B");
    expect(remainingUnstaged).toContain("+line-28-hunk-B");
    expect(remainingUnstaged).not.toContain("+line-2-hunk-A");

    // Unstage hunk #0 via server-issued staged diffVersion + hunkId
    const diff2 = await getFolderGitDiff("root", repo, "demo.txt");
    const stagedLayer = diff2.layers?.find((l) => l.layer === "git-staged");
    expect(stagedLayer?.hunkIds).toHaveLength(1);
    await stageOrUnstageGitHunk("root", repo, {
      relPath: "demo.txt",
      mode: "unstage",
      diffVersion: stagedLayer!.diffVersion!,
      hunkId: stagedLayer!.hunkIds![0]!
    });
    expect(git(repo, ["diff", "--cached", "--", "demo.txt"])).toBe("");
  });

  it("blocks hunk operations on protected config files and blocks AI commit on empty stage or auth.json", async () => {
    const repo = makeTempRepo();
    fs.writeFileSync(path.join(repo, ".env"), "SECRET=1234567890\n", "utf8");
    await expect(
      stageOrUnstageGitHunk("root", repo, {
        relPath: ".env",
        mode: "stage",
        diffVersion: "abc",
        hunkId: "h0:123"
      })
    ).rejects.toThrow(ForbiddenPathError);

    // Empty staging area rejected before spawning Pi
    await expect(
      generateAiCommitMessage({ folderPath: repo, piBin: "pi" })
    ).rejects.toThrow(/暂存区为空/);

    // Credential / secret / config files staged -> blocked with ForbiddenPathError
    fs.writeFileSync(path.join(repo, "auth.json"), "{\"key\":\"secret\"}\n", "utf8");
    git(repo, ["add", "auth.json"]);
    await expect(
      generateAiCommitMessage({ folderPath: repo, piBin: "pi" })
    ).rejects.toThrow(ForbiddenPathError);

    git(repo, ["reset", "HEAD", "--", "auth.json"]);
    fs.unlinkSync(path.join(repo, "auth.json"));
    git(repo, ["add", ".env"]);
    await expect(
      generateAiCommitMessage({ folderPath: repo, piBin: "pi" })
    ).rejects.toThrow(ForbiddenPathError);

    // Stale expectedFingerprint rejected with 409 FileConflictError before spawning Pi
    git(repo, ["reset", "HEAD", "--", ".env"]);
    fs.writeFileSync(path.join(repo, "normal.txt"), "hello\n", "utf8");
    git(repo, ["add", "normal.txt"]);
    await expect(
      generateAiCommitMessage({ folderPath: repo, piBin: "pi", expectedFingerprint: "stale-fp-0000" })
    ).rejects.toThrow(FileConflictError);
  });

  it("pushes to a local bare remote, sets upstream, and rejects branch mismatch with 409", async () => {
    const repo = makeTempRepo();
    const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-git-remote-"));
    tempDirs.push(remoteDir);
    git(remoteDir, ["init", "--bare"]);
    git(repo, ["remote", "add", "origin", remoteDir]);

    const beforeStatus = await getGitRemoteDeliveryStatus("root", repo);
    expect(beforeStatus.branch).toBe("main");
    expect(beforeStatus.upstream).toBeNull();
    expect(beforeStatus.remotes).toContain("origin");

    // Branch mismatch or stale HEAD rejected with FileConflictError (409)
    await expect(
      pushGitBranch("root", repo, { expectedBranch: "other-branch" })
    ).rejects.toThrow(FileConflictError);
    await expect(
      pushGitBranch("root", repo, { expectedBranch: "main", expectedHead: "0000000000000000000000000000000000000000" })
    ).rejects.toThrow(FileConflictError);

    // Initial push sets upstream origin/main
    const pushed = await pushGitBranch("root", repo, { expectedBranch: "main" });
    expect(pushed.ok).toBe(true);
    expect(pushed.upstream).toBe("origin/main");

    const afterStatus = await getGitRemoteDeliveryStatus("root", repo);
    expect(afterStatus.upstream).toBe("origin/main");
    expect(afterStatus.ahead).toBe(0);
    expect(afterStatus.behind).toBe(0);
  });

  it("stages and unstages single hunks cleanly on CRLF files", async () => {
    const repo = makeTempRepo();
    const crlfFile = path.join(repo, "win.txt");
    const lines = Array.from({ length: 24 }, (_, i) => `row-${i + 1}`);
    fs.writeFileSync(crlfFile, `${lines.join("\r\n")}\r\n`, "utf8");
    git(repo, ["add", "win.txt"]);
    git(repo, ["commit", "-m", "chore: add crlf file"]);

    lines[1] = "row-2-edited";
    lines[21] = "row-22-edited";
    fs.writeFileSync(crlfFile, `${lines.join("\r\n")}\r\n`, "utf8");

    const diff1 = await getFolderGitDiff("root", repo, "win.txt");
    const unstaged = diff1.layers?.find((l) => l.layer === "git-unstaged");
    expect(unstaged?.hunkIds).toHaveLength(2);
    await stageOrUnstageGitHunk("root", repo, {
      relPath: "win.txt",
      mode: "stage",
      diffVersion: unstaged!.diffVersion!,
      hunkId: unstaged!.hunkIds![0]!
    });
    expect(git(repo, ["diff", "--cached", "--", "win.txt"])).toContain("row-2-edited");
    expect(git(repo, ["diff", "--", "win.txt"])).toContain("row-22-edited");
  });
});
