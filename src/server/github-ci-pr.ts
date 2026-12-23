import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sanitizeTextAttachment } from "../shared/secret-file-guard.js";
import type {
  GhCiCheckItem,
  GhCiFailedLogPayload,
  GhCiPrOverviewPayload,
  GhPrCommentReplyResult,
  GhPrReviewComment,
  GitExistingPrInfo
} from "../shared/types.js";
import { getGitRemoteDeliveryStatus } from "./git-delivery.js";
import { inspectGitRepoContext } from "./git-ops.js";

const execFilePromise = promisify(execFile);

export const MAX_CI_FAILED_LOG_BYTES = 24 * 1024;
const VALID_RUN_ID_RE = /^\d{1,20}$/;
const VALID_PR_NUMBER_RE = /^\d{1,10}$/;
const VALID_COMMENT_ID_RE = /^\d{1,20}$/;
const VALID_OWNER_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export type GhExecRunner = (
  args: readonly string[],
  cwd: string,
  timeoutMs?: number
) => Promise<{ stdout: string; stderr: string }>;

const defaultGhRunner: GhExecRunner = async (args, cwd, timeoutMs = 15_000) => {
  const res = await execFilePromise("gh", [...args], {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GH_PROMPT_DISABLED: "1" }
  });
  return { stdout: res.stdout, stderr: res.stderr };
};

export function extractRunIdFromLink(link?: string): string | undefined {
  if (!link) return undefined;
  const m = /\/actions\/runs\/(\d{1,20})/.exec(link);
  return m?.[1];
}

export function extractJobIdFromLink(link?: string): string | undefined {
  if (!link) return undefined;
  const m = /\/jobs?\/(\d{1,20})/.exec(link);
  return m?.[1];
}

function normalizeCheckStatus(raw: string): GhCiCheckItem["status"] {
  const s = raw.trim().toLowerCase();
  if (s === "completed" || s === "success" || s === "failure" || s === "fail" || s === "pass" || s === "skipped" || s === "cancelled") {
    return "completed";
  }
  if (s === "in_progress" || s === "pending" || s === "running") return "in_progress";
  if (s === "queued" || s === "waiting" || s === "requested") return "queued";
  return "unknown";
}

function normalizeCheckConclusion(bucketOrConclusion: string, state: string): GhCiCheckItem["conclusion"] {
  const v = (bucketOrConclusion || state || "").trim().toLowerCase();
  if (v === "pass" || v === "success" || v === "completed_success") return "success";
  if (v === "fail" || v === "failure" || v === "timed_out" || v === "startup_failure" || v === "action_required") {
    return "failure";
  }
  if (v === "cancel" || v === "cancelled" || v === "canceled") return "cancelled";
  if (v === "skipping" || v === "skipped") return "skipped";
  if (v === "neutral") return "neutral";
  return "pending";
}

export function parseGhPrChecksJson(stdout: string): GhCiCheckItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: GhCiCheckItem[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = String(rec.name ?? rec.workflow ?? "Check").trim();
    const state = String(rec.state ?? rec.status ?? "");
    const bucket = String(rec.bucket ?? rec.conclusion ?? "");
    const link = typeof rec.link === "string" ? rec.link : typeof rec.url === "string" ? rec.url : undefined;
    const runId =
      typeof rec.databaseId === "number" || typeof rec.databaseId === "string"
        ? String(rec.databaseId)
        : extractRunIdFromLink(link);
    const jobId = extractJobIdFromLink(link);
    const startedAt = typeof rec.startedAt === "string" ? rec.startedAt : typeof rec.createdAt === "string" ? rec.createdAt : undefined;
    const completedAt = typeof rec.completedAt === "string" ? rec.completedAt : typeof rec.updatedAt === "string" ? rec.updatedAt : undefined;
    let durationMs: number | undefined;
    if (startedAt && completedAt) {
      const diff = Date.parse(completedAt) - Date.parse(startedAt);
      if (Number.isFinite(diff) && diff >= 0) durationMs = diff;
    }

    out.push({
      name,
      ...(typeof rec.workflow === "string" && rec.workflow.trim()
        ? { workflow: rec.workflow.trim() }
        : typeof rec.workflowName === "string" && rec.workflowName.trim()
          ? { workflow: rec.workflowName.trim() }
          : {}),
      status: normalizeCheckStatus(state),
      conclusion: normalizeCheckConclusion(bucket, state),
      ...(runId && VALID_RUN_ID_RE.test(runId) ? { runId } : {}),
      ...(jobId ? { jobId } : {}),
      ...(link ? { link } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(completedAt ? { completedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {})
    });
  }
  return out;
}

export function parseGhPrCommentsJson(stdout: string): GhPrReviewComment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: GhPrReviewComment[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const idRaw = rec.id !== undefined ? String(rec.id) : "";
    if (!VALID_COMMENT_ID_RE.test(idRaw)) continue;
    const filePath = typeof rec.path === "string" ? rec.path.trim() : "";
    if (!filePath || filePath.includes("..") || filePath.startsWith("/")) continue;

    const lineNum = Number(rec.line ?? rec.original_line ?? 1);
    const line = Number.isFinite(lineNum) && lineNum >= 1 ? Math.floor(lineNum) : 1;
    const origNum = Number(rec.original_line);
    const originalLine = Number.isFinite(origNum) && origNum >= 1 ? Math.floor(origNum) : undefined;
    const userObj = rec.user && typeof rec.user === "object" ? (rec.user as Record<string, unknown>) : null;
    const author = typeof userObj?.login === "string" ? userObj.login : "reviewer";
    const body = sanitizeTextAttachment(String(rec.body ?? "").trim()).sanitized.slice(0, 2000);
    if (!body) continue;

    const inReplyTo = rec.in_reply_to_id !== undefined && rec.in_reply_to_id !== null ? String(rec.in_reply_to_id) : undefined;
    out.push({
      id: idRaw,
      path: filePath,
      line,
      ...(originalLine ? { originalLine } : {}),
      author,
      body,
      ...(typeof rec.html_url === "string" ? { url: rec.html_url } : {}),
      ...(typeof rec.created_at === "string" ? { createdAt: rec.created_at } : {}),
      ...(rec.position === null && rec.line === null ? { outdated: true } : {}),
      ...(inReplyTo && VALID_COMMENT_ID_RE.test(inReplyTo) ? { inReplyToId: inReplyTo } : {})
    });
  }
  return out;
}

/**
 * Strips ANSI escapes, redacts secret/token patterns, prioritizes failure/error context,
 * and caps the returned log excerpt strictly at 24 KiB.
 */
export function sanitizeAndCapCiLog(rawLog: string, maxBytes = MAX_CI_FAILED_LOG_BYTES): {
  logExcerpt: string;
  truncated: boolean;
  rawBytes: number;
} {
  const noAnsi = String(rawLog || "").replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r\n/g, "\n").trim();
  const rawBytes = Buffer.byteLength(noAnsi, "utf8");
  const truncated = rawBytes > maxBytes;
  let candidate = noAnsi;
  if (truncated) {
    // Slice the trailing window BEFORE redaction so assertion failures and stack traces at the end survive!
    const buf = Buffer.from(noAnsi, "utf8");
    const tailSlice = buf.subarray(Math.max(0, buf.byteLength - maxBytes + 120)).toString("utf8");
    const firstNl = tailSlice.indexOf("\n");
    candidate = firstNl >= 0 ? tailSlice.slice(firstNl + 1) : tailSlice;
  }
  const redacted = sanitizeTextAttachment(candidate).sanitized.trim();
  const logExcerpt = truncated
    ? `[CI 失败日志已脱敏并截取尾部 ${Math.round(maxBytes / 1024)} KiB]\n${redacted}`
    : redacted;
  return {
    logExcerpt,
    truncated,
    rawBytes
  };
}

export function buildCiFixGoalPrompt(log: GhCiFailedLogPayload, branch?: string | null): string {
  const headerParts = [
    `/goal 诊断并修复 GitHub Actions CI 失败（Run #${log.runId}`,
    log.workflowName ? ` · ${log.workflowName}` : "",
    log.jobName ? ` / ${log.jobName}` : "",
    branch ? ` · 分支 ${branch}` : "",
    `），并在本地跑通对应测试。严格遵守半自动边界：只在本地修改代码与验证测试，完成后停下等待人工审核 Diff，绝不自动执行 git push 或发送远端 PR 评论。`
  ].join("");

  return [
    headerParts,
    "",
    "### CI 失败日志摘录（已脱敏）：",
    "```text",
    log.logExcerpt,
    "```"
  ].join("\n");
}

export function buildPrCommentsFixGoalPrompt(
  pr: Pick<GitExistingPrInfo, "number" | "title" | "url">,
  comments: readonly GhPrReviewComment[]
): string {
  const lines = [
    `/goal 逐条处理 PR #${pr.number}（${pr.title}）的以下 ${comments.length} 条代码评审评论：在本地定位并修改代码、跑通相关测试，并在最终总结中为每条评论草拟一句简洁专业的技术回复（供人工确认后发送）。严格遵守半自动边界：绝不自动执行 git push 或自动向 PR 发送评论。`,
    ""
  ];
  comments.slice(0, 12).forEach((c, idx) => {
    lines.push(`${idx + 1}. [Comment #${c.id}] ${c.path}:${c.line} (@${c.author})`);
    lines.push(`   ${c.body.replace(/\n+/g, "\n   ")}`);
  });
  return lines.join("\n");
}

async function resolveOwnerRepo(cwd: string, runner: GhExecRunner): Promise<string | null> {
  try {
    const res = await runner(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], cwd, 6_000);
    const val = res.stdout.trim();
    return VALID_OWNER_REPO_RE.test(val) ? val : null;
  } catch {
    return null;
  }
}

export async function fetchGitHubCiPrOverview(
  folderId: string,
  folderPath: string,
  runner: GhExecRunner = defaultGhRunner
): Promise<GhCiPrOverviewPayload> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const delivery = await getGitRemoteDeliveryStatus(folderId, ctx.repoRoot);
  const fetchedAt = Date.now();

  if (!delivery.ghAvailable || !delivery.ghAuthenticated) {
    return {
      folderId,
      branch: delivery.branch,
      ghAvailable: delivery.ghAvailable,
      ghAuthenticated: delivery.ghAuthenticated,
      ...(delivery.ghUser ? { ghUser: delivery.ghUser } : {}),
      pr: delivery.existingPr,
      checks: [],
      prComments: [],
      fetchedAt
    };
  }

  let checks: GhCiCheckItem[] = [];
  let prComments: GhPrReviewComment[] = [];
  let error: string | undefined;

  try {
    if (delivery.existingPr) {
      const prNum = String(delivery.existingPr.number);
      if (VALID_PR_NUMBER_RE.test(prNum)) {
        const checksRes = await runner(
          ["pr", "checks", prNum, "--json", "name,workflow,state,bucket,link,startedAt,completedAt"],
          ctx.repoRoot,
          12_000
        ).catch(() => null);
        if (checksRes?.stdout) {
          checks = parseGhPrChecksJson(checksRes.stdout);
        }

        const ownerRepo = await resolveOwnerRepo(ctx.repoRoot, runner);
        if (ownerRepo) {
          const commentsRes = await runner(
            ["api", `repos/${ownerRepo}/pulls/${prNum}/comments?per_page=40`],
            ctx.repoRoot,
            12_000
          ).catch(() => null);
          if (commentsRes?.stdout) {
            // Keep top-level (non-outdated) review comments first
            const all = parseGhPrCommentsJson(commentsRes.stdout);
            prComments = all.filter((c) => !c.inReplyToId && !c.outdated);
          }
        }
      }
    } else if (delivery.branch && !delivery.detached) {
      const runsRes = await runner(
        [
          "run",
          "list",
          "--branch",
          delivery.branch,
          "--limit",
          "8",
          "--json",
          "databaseId,name,workflowName,status,conclusion,url,createdAt,updatedAt"
        ],
        ctx.repoRoot,
        12_000
      ).catch(() => null);
      if (runsRes?.stdout) {
        checks = parseGhPrChecksJson(runsRes.stdout);
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : "读取 GitHub CI / PR 状态失败";
  }

  return {
    folderId,
    branch: delivery.branch,
    ghAvailable: true,
    ghAuthenticated: true,
    ...(delivery.ghUser ? { ghUser: delivery.ghUser } : {}),
    pr: delivery.existingPr,
    checks,
    prComments,
    fetchedAt,
    ...(error ? { error } : {})
  };
}

export async function fetchGitHubCiFailedLog(
  folderPath: string,
  runId: string,
  runner: GhExecRunner = defaultGhRunner
): Promise<GhCiFailedLogPayload> {
  const cleanId = String(runId ?? "").trim();
  if (!VALID_RUN_ID_RE.test(cleanId)) {
    throw new Error(`无效的 GitHub Actions Run ID：${runId}`);
  }
  const ctx = await inspectGitRepoContext(folderPath, true);

  let workflowName: string | undefined;
  let headBranch: string | undefined;
  const metaRes = await runner(
    ["run", "view", cleanId, "--json", "name,workflowName,headBranch"],
    ctx.repoRoot,
    10_000
  ).catch(() => null);
  if (metaRes?.stdout) {
    try {
      const parsed = JSON.parse(metaRes.stdout) as Record<string, unknown>;
      if (typeof parsed.workflowName === "string") workflowName = parsed.workflowName;
      else if (typeof parsed.name === "string") workflowName = parsed.name;
      if (typeof parsed.headBranch === "string") headBranch = parsed.headBranch;
    } catch {
      // ignore
    }
  }

  let rawLog = "";
  try {
    const failedRes = await runner(["run", "view", cleanId, "--log-failed"], ctx.repoRoot, 20_000);
    rawLog = failedRes.stdout || failedRes.stderr;
  } catch {
    const fullRes = await runner(["run", "view", cleanId, "--log"], ctx.repoRoot, 20_000);
    rawLog = fullRes.stdout || fullRes.stderr;
  }

  const { logExcerpt, truncated, rawBytes } = sanitizeAndCapCiLog(rawLog, MAX_CI_FAILED_LOG_BYTES);
  return {
    runId: cleanId,
    ...(workflowName ? { workflowName } : {}),
    ...(headBranch ? { headBranch } : {}),
    logExcerpt: logExcerpt || "(未获取到失败日志输出)",
    truncated,
    rawBytes
  };
}

/**
 * Posts a reply to a specific GitHub PR review comment ONLY when explicitly confirmed by the user.
 * Never invoked automatically by any agent loop or tool.
 */
export async function replyToGitHubPrComment(
  folderPath: string,
  options: {
    prNumber: number | string;
    commentId: string;
    body: string;
    confirmedByUser: boolean;
  },
  runner: GhExecRunner = defaultGhRunner
): Promise<GhPrCommentReplyResult> {
  if (options.confirmedByUser !== true) {
    throw new Error("向远端 PR 发送评论回复必须由用户显式确认（confirmedByUser=true）。");
  }
  const prStr = String(options.prNumber ?? "").trim();
  const commentStr = String(options.commentId ?? "").trim();
  const body = String(options.body ?? "").trim();
  if (!VALID_PR_NUMBER_RE.test(prStr)) throw new Error(`无效的 PR 编号：${options.prNumber}`);
  if (!VALID_COMMENT_ID_RE.test(commentStr)) throw new Error(`无效的评论 ID：${options.commentId}`);
  if (!body) throw new Error("回复内容不能为空。");
  if (body.length > 4000) throw new Error("回复内容超出 4000 字符上限。");

  const ctx = await inspectGitRepoContext(folderPath, true);
  const ownerRepo = await resolveOwnerRepo(ctx.repoRoot, runner);
  if (!ownerRepo) {
    throw new Error("无法识别当前仓库的 GitHub owner/repo（请确认已登录 gh CLI）。");
  }

  const res = await runner(
    [
      "api",
      "-X",
      "POST",
      `repos/${ownerRepo}/pulls/${prStr}/comments/${commentStr}/replies`,
      "--raw-field",
      `body=${body}`
    ],
    ctx.repoRoot,
    15_000
  );

  let replyId: string | undefined;
  let url: string | undefined;
  try {
    const parsed = JSON.parse(res.stdout) as Record<string, unknown>;
    if (parsed.id !== undefined) replyId = String(parsed.id);
    if (typeof parsed.html_url === "string") url = parsed.html_url;
  } catch {
    // non-JSON ok
  }

  return {
    ok: true,
    prNumber: Number(prStr),
    commentId: commentStr,
    ...(replyId ? { replyId } : {}),
    ...(url ? { url } : {})
  };
}
