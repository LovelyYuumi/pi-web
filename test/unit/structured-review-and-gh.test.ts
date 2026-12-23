import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCiFixGoalPrompt,
  buildPrCommentsFixGoalPrompt,
  fetchGitHubCiFailedLog,
  MAX_CI_FAILED_LOG_BYTES,
  parseGhPrChecksJson,
  parseGhPrCommentsJson,
  replyToGitHubPrComment,
  sanitizeAndCapCiLog,
  type GhExecRunner
} from "../../src/server/github-ci-pr.js";
import {
  buildFixPromptForFindings,
  extractStructuredFindingsFromText,
  mergeAndRankFindings,
  StructuredReviewStore
} from "../../src/server/structured-review.js";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const raw = mkdtempSync(path.join(tmpdir(), prefix));
  const canon = realpathSync.native ? realpathSync.native(raw) : realpathSync(raw);
  tempRoots.push(canon);
  return canon;
}

function initTempGitRepo(dir: string): void {
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(dir, ".empty-gitconfig"),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com"
  };
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, env });
  writeFileSync(path.join(dir, "README.md"), "# Test\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir, env });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, env });
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const d = tempRoots.pop()!;
    rmSync(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  }
});

describe("M8 Structured Diff Review & Semi-Auto GitHub CI / PR Loop", () => {
  it("extracts structured findings, drops out-of-bounds/secret/low-confidence entries, and deduplicates across lenses", () => {
    const root = makeTempDir("pi-studio-m8-review-");
    const ws = path.join(root, "repo");
    const outside = path.join(root, "outside");
    mkdirSync(path.join(ws, "src"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(ws, "src", "auth.ts"), "export function login() {}\n", "utf8");
    const outsideFile = path.join(outside, "leak.ts");
    writeFileSync(outsideFile, "export const x = 1;\n", "utf8");
    try {
      symlinkSync(outsideFile, path.join(ws, "src", "link-leak.ts"));
    } catch {
      // Windows symlink permissions may be restricted
    }

    const rawBugLens = [
      "Here is the review:",
      "```json",
      JSON.stringify({
        summary: "Found auth null bug",
        findings: [
          {
            path: "src/auth.ts:12",
            line: 12,
            severity: "P1",
            category: "bug",
            title: "Missing null check on session token",
            detail: "Throws TypeError when token is absent",
            suggestion: "Guard with if (!token) return null;",
            confidence: 0.92
          },
          {
            path: "../outside/leak.ts",
            line: 1,
            severity: "P0",
            category: "security",
            title: "Out of bounds path must be rejected",
            detail: "Traversal attempt"
          },
          {
            path: ".env",
            line: 1,
            severity: "P0",
            category: "security",
            title: "Secret file path must be rejected",
            detail: "Secret"
          },
          {
            path: "src/link-leak.ts",
            line: 1,
            severity: "P0",
            category: "security",
            title: "Symlink escape must be rejected",
            detail: "Symlink"
          },
          {
            path: "src/auth.ts",
            line: 50,
            severity: "P2",
            category: "maintainability",
            title: "Low confidence nitpick",
            detail: "Noise",
            confidence: 0.2
          }
        ]
      }),
      "```"
    ].join("\n");

    const rawSecLens = JSON.stringify({
      summary: "Security escalation on same line",
      findings: [
        {
          path: "src/auth.ts",
          line: 13,
          severity: "P0",
          category: "bug",
          title: "Missing null check on session token",
          detail: "Can crash auth middleware and bypass guard"
        },
        {
          path: "src/auth.ts",
          line: 30,
          severity: "P2",
          category: "test",
          title: "Add unit test for expired token",
          detail: "Expired path untested"
        }
      ]
    });

    const bugRes = extractStructuredFindingsFromText(rawBugLens, ws, "bug");
    expect(bugRes.findings.length).toBe(1);
    expect(bugRes.findings[0]?.path).toBe("src/auth.ts");

    const secRes = extractStructuredFindingsFromText(rawSecLens, ws, "security");
    const merged = mergeAndRankFindings([bugRes.findings, secRes.findings]);
    expect(merged.length).toBe(2);
    // Overlapping finding on line 12/13 merged and promoted to highest severity P0!
    expect(merged[0]?.severity).toBe("P0");
    expect(merged[0]?.line).toBe(12);
    expect(merged[1]?.severity).toBe("P2");

    // Store status transition & open summary
    const store = new StructuredReviewStore();
    store.set("proj1", "folder1", {
      reviewId: "rev_test",
      mode: "multi-lens",
      scope: "uncommitted",
      createdAt: Date.now(),
      summary: "ok",
      findings: merged,
      lensesRun: ["bug", "security"]
    });
    const dismissed = store.updateFindingStatus("proj1", "folder1", merged[1]!.id, "dismissed");
    expect(dismissed?.findings[1]?.status).toBe("dismissed");
    expect(store.listOpenSummary()[0]?.openP0).toBe(1);
    expect(store.listOpenSummary()[0]?.openTotal).toBe(1);

    // Fix prompt explicitly forbids auto-push
    const goalPrompt = buildFixPromptForFindings(merged, { asGoal: true });
    expect(goalPrompt).toContain("/goal");
    expect(goalPrompt).toContain("src/auth.ts:12");
    expect(goalPrompt).toContain("切勿自动执行 git push");
  });

  it("parses gh CI checks and PR review comments, redacts and caps failed CI logs to 24 KiB", () => {
    const checks = parseGhPrChecksJson(
      JSON.stringify([
        {
          name: "unit-tests (ubuntu)",
          workflow: "CI",
          state: "COMPLETED",
          bucket: "fail",
          link: "https://github.com/org/repo/actions/runs/9876543210/job/11223344",
          startedAt: "2026-12-23T01:00:00Z",
          completedAt: "2026-12-23T01:02:15Z"
        },
        {
          name: "typecheck",
          workflow: "CI",
          state: "COMPLETED",
          bucket: "pass",
          link: "https://github.com/org/repo/actions/runs/9876543210/job/11223345"
        }
      ])
    );
    expect(checks.length).toBe(2);
    expect(checks[0]?.conclusion).toBe("failure");
    expect(checks[0]?.runId).toBe("9876543210");
    expect(checks[0]?.jobId).toBe("11223344");
    expect(checks[0]?.durationMs).toBe(135_000);
    expect(checks[1]?.conclusion).toBe("success");

    const comments = parseGhPrCommentsJson(
      JSON.stringify([
        {
          id: 555001,
          path: "src/server/app.ts",
          line: 88,
          user: { login: "alice" },
          body: "Please handle empty array here",
          html_url: "https://github.com/org/repo/pull/42#discussion_r555001"
        },
        {
          id: 555002,
          path: "../escape.ts",
          line: 1,
          user: { login: "mallory" },
          body: "Traversal path should be dropped"
        }
      ])
    );
    expect(comments.length).toBe(1);
    expect(comments[0]?.author).toBe("alice");
    expect(comments[0]?.line).toBe(88);

    const noisyLog =
      "\x1b[31mFAIL\x1b[0m Authorization: Bearer ghp_1234567890abcdefghijklmnop1234567890\n" +
      "line of build output\n".repeat(3000) +
      "AssertionError: expected 400 to be 200\n";
    const capped = sanitizeAndCapCiLog(noisyLog, MAX_CI_FAILED_LOG_BYTES);
    expect(capped.truncated).toBe(true);
    expect(Buffer.byteLength(capped.logExcerpt, "utf8")).toBeLessThanOrEqual(MAX_CI_FAILED_LOG_BYTES + 256);
    expect(capped.logExcerpt).toContain("AssertionError: expected 400 to be 200");
    expect(capped.logExcerpt).not.toContain("ghp_1234567890abcdefghijklmnop1234567890");
    expect(capped.logExcerpt).not.toContain("\x1b[31m");

    const ciGoal = buildCiFixGoalPrompt(
      { runId: "9876543210", workflowName: "CI", logExcerpt: capped.logExcerpt, truncated: true, rawBytes: capped.rawBytes },
      "feat/m8"
    );
    expect(ciGoal).toContain("/goal");
    expect(ciGoal).toContain("绝不自动执行 git push");

    const prGoal = buildPrCommentsFixGoalPrompt({ number: 42, title: "Fix auth", url: "https://example.com/pr/42" }, comments);
    expect(prGoal).toContain("/goal");
    expect(prGoal).toContain("绝不自动执行 git push");
  });

  it("enforces strict validation on runId/prNumber/commentId and blocks unconfirmed PR replies", async () => {
    const repo = makeTempDir("pi-studio-m8-gh-");
    initTempGitRepo(repo);

    const invoked: string[][] = [];
    const mockRunner: GhExecRunner = async (args) => {
      invoked.push([...args]);
      if (args[0] === "repo") return { stdout: "owner/repo\n", stderr: "" };
      if (args[0] === "api" && args.includes("-X") && args.includes("POST")) {
        return { stdout: JSON.stringify({ id: 9991, html_url: "https://github.com/owner/repo/pull/42#discussion_r9991" }), stderr: "" };
      }
      return { stdout: "error log line\n", stderr: "" };
    };

    // Reject argument injection in runId
    await expect(fetchGitHubCiFailedLog(repo, "123; rm -rf /", mockRunner)).rejects.toThrow("无效的 GitHub Actions Run ID");
    expect(invoked.length).toBe(0);

    // Semi-auto hard guardrail: reject reply unless confirmedByUser === true
    await expect(
      replyToGitHubPrComment(
        repo,
        { prNumber: 42, commentId: "555001", body: "Fixed locally", confirmedByUser: false },
        mockRunner
      )
    ).rejects.toThrow("confirmedByUser=true");
    expect(invoked.length).toBe(0);

    // Reject invalid commentId
    await expect(
      replyToGitHubPrComment(
        repo,
        { prNumber: 42, commentId: "../evil", body: "Fixed", confirmedByUser: true },
        mockRunner
      )
    ).rejects.toThrow("无效的评论 ID");
    expect(invoked.length).toBe(0);

    // Explicit user confirmation succeeds via gh api -X POST --raw-field (safe even with leading @mention)
    const reply = await replyToGitHubPrComment(
      repo,
      { prNumber: 42, commentId: "555001", body: "@alice Handled empty array and added regression test.", confirmedByUser: true },
      mockRunner
    );
    expect(reply.ok).toBe(true);
    expect(reply.replyId).toBe("9991");
    expect(
      invoked.some(
        (cmd) =>
          cmd[0] === "api" &&
          cmd.includes("repos/owner/repo/pulls/42/comments/555001/replies") &&
          cmd.includes("--raw-field")
      )
    ).toBe(true);
  });
});
