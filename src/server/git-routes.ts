import type { IncomingMessage, ServerResponse } from "node:http";
import type { GitDiscardFileItem, GitPullMode, ReviewFindingStatus } from "../shared/types.js";
import {
  createGitPullRequest,
  generateAiCommitMessage,
  getGitRemoteDeliveryStatus,
  pushGitBranch,
  stageOrUnstageGitHunk
} from "./git-delivery.js";
import {
  fetchGitHubCiFailedLog,
  fetchGitHubCiPrOverview,
  replyToGitHubPrComment
} from "./github-ci-pr.js";
import { runStructuredCodeReview } from "./structured-review.js";
import {
  checkoutOrCreateBranch,
  commitStagedChanges,
  discardGitFiles,
  getGitBranchesAndState,
  stageGitFiles,
  unstageGitFiles
} from "./git-ops.js";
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
} from "./git-workstation.js";
import type { RuntimeManager } from "./runtime-manager.js";
import { FileConflictError, ForbiddenPathError, getProjectGitStatus } from "./workspace-inspector.js";
import { parseWorktreeFolderId } from "./worktree-manager.js";
import type { PiWebWsServer } from "./ws-server.js";

export interface GitRouteContext {
  runtimes: RuntimeManager;
  wsServer: PiWebWsServer;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

function sendGitRouteError(sendJson: GitRouteContext["sendJson"], res: ServerResponse, err: unknown, fallback: string): void {
  if (err instanceof ForbiddenPathError) {
    sendJson(res, 403, { error: err.message });
    return;
  }
  if (err instanceof FileConflictError) {
    sendJson(res, 409, { error: err.message });
    return;
  }
  sendJson(res, 400, { error: err instanceof Error ? err.message : fallback });
}

export async function handleGitRoute(
  ctx: GitRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  method: string
): Promise<boolean> {
  const match = /^\/api\/projects\/([a-f0-9]+)\/git\/(branches|branch|branch-delete|stage|unstage|discard|commit|stage-hunk|unstage-hunk|ai-commit-message|remote-status|push|pr|fetch|pull|merge|rebase|abort|compare|compare-diff|log|commit-files|commit-diff|structured-review|structured-review-status|ci-pr|ci-log|pr-comment-reply)$/.exec(path);
  if (!match) return false;

  const projectId = match[1]!;
  const action = match[2]!;
  const projectRec = ctx.runtimes.getProject(projectId);
  if (!projectRec) {
    ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
    return true;
  }

  if (action === "branches" && method === "GET") {
    const folderId = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
      return true;
    }
    try {
      const payload = await getGitBranchesAndState(folderRec.folder.folderId, folderRec.folder.path);
      ctx.sendJson(res, 200, payload);
    } catch (err) {
      sendGitRouteError(ctx.sendJson, res, err, "读取 Git 分支列表失败");
    }
    return true;
  }

  if (action === "remote-status" && method === "GET") {
    const folderId = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
      return true;
    }
    try {
      const payload = await getGitRemoteDeliveryStatus(folderRec.folder.folderId, folderRec.folder.path);
      ctx.sendJson(res, 200, payload);
    } catch (err) {
      sendGitRouteError(ctx.sendJson, res, err, "读取远端与 PR 状态失败");
    }
    return true;
  }

  if (action === "structured-review" && method === "GET") {
    const folderId = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
      return true;
    }
    const review = ctx.runtimes.structuredReviews.get(projectId, folderRec.folder.folderId);
    ctx.sendJson(res, 200, { review });
    return true;
  }

  if (action === "ci-pr" && method === "GET") {
    const folderId = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
      return true;
    }
    try {
      const payload = await fetchGitHubCiPrOverview(folderRec.folder.folderId, folderRec.folder.path);
      ctx.sendJson(res, 200, payload);
    } catch (err) {
      sendGitRouteError(ctx.sendJson, res, err, "读取 GitHub CI 与 PR 评论状态失败");
    }
    return true;
  }

  if (action === "ci-log" && method === "GET") {
    const folderId = url.searchParams.get("folderId") || undefined;
    const runId = url.searchParams.get("runId") || "";
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
      return true;
    }
    try {
      const payload = await fetchGitHubCiFailedLog(folderRec.folder.path, runId);
      ctx.sendJson(res, 200, payload);
    } catch (err) {
      sendGitRouteError(ctx.sendJson, res, err, "拉取 GitHub Actions 失败日志失败");
    }
    return true;
  }

  if (
    method === "GET" &&
    (action === "compare" || action === "compare-diff" || action === "log" || action === "commit-files" || action === "commit-diff")
  ) {
    const folderId = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
      return true;
    }
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.once("close", onClose);
    try {
      if (action === "compare") {
        const payload = await compareGitRefs(folderRec.folder.folderId, folderRec.folder.path, {
          baseRef: url.searchParams.get("base") || undefined,
          targetRef: url.searchParams.get("target") || undefined,
          includeUntracked:
            url.searchParams.get("includeUntracked") === "1" || url.searchParams.get("includeUntracked") === "true",
          signal: abortController.signal
        });
        if (!res.writableEnded) ctx.sendJson(res, 200, payload);
      } else if (action === "compare-diff") {
        const baseRef = url.searchParams.get("base") || "";
        const targetRef = url.searchParams.get("target") || undefined;
        const relPath = url.searchParams.get("path") || "";
        const fullContext = url.searchParams.get("full") === "1" || url.searchParams.get("full") === "true";
        const payload = await getCompareFileDiff(folderRec.folder.folderId, folderRec.folder.path, {
          baseRef,
          targetRef,
          relPath,
          fullContext,
          signal: abortController.signal
        });
        if (!res.writableEnded) ctx.sendJson(res, 200, payload);
      } else if (action === "log") {
        const limitParam = Number.parseInt(url.searchParams.get("limit") || "80", 10);
        const skipParam = Number.parseInt(url.searchParams.get("skip") || "0", 10);
        const payload = await getGitLog(folderRec.folder.folderId, folderRec.folder.path, {
          ref: url.searchParams.get("ref") || undefined,
          all: url.searchParams.get("all") === "1" || url.searchParams.get("all") === "true",
          query: url.searchParams.get("q") || undefined,
          limit: Number.isFinite(limitParam) ? limitParam : 80,
          skip: Number.isFinite(skipParam) ? skipParam : 0,
          signal: abortController.signal
        });
        if (!res.writableEnded) ctx.sendJson(res, 200, payload);
      } else if (action === "commit-files") {
        const fromHash = url.searchParams.get("from") || undefined;
        const toHash = url.searchParams.get("to") || "";
        const payload = await getGitCommitFiles(folderRec.folder.folderId, folderRec.folder.path, {
          fromHash,
          toHash,
          signal: abortController.signal
        });
        if (!res.writableEnded) ctx.sendJson(res, 200, payload);
      } else if (action === "commit-diff") {
        const fromHash = url.searchParams.get("from") || undefined;
        const toHash = url.searchParams.get("to") || "";
        const relPath = url.searchParams.get("path") || "";
        const fullContext = url.searchParams.get("full") === "1" || url.searchParams.get("full") === "true";
        const payload = await getGitCommitFileDiff(folderRec.folder.folderId, folderRec.folder.path, {
          fromHash,
          toHash,
          relPath,
          fullContext,
          signal: abortController.signal
        });
        if (!res.writableEnded) ctx.sendJson(res, 200, payload);
      }
    } catch (err) {
      if (!res.writableEnded && !abortController.signal.aborted) {
        sendGitRouteError(ctx.sendJson, res, err, "读取 Git 对比或提交历史失败");
      }
    } finally {
      res.off("close", onClose);
    }
    return true;
  }

  if (method !== "POST") return false;

  const body = await ctx.readJsonBody(req);
  const folderId = typeof body.folderId === "string" && body.folderId ? body.folderId : undefined;
  const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
  if (!folderRec) {
    ctx.sendJson(res, 404, { error: "未找到指定的项目目录" });
    return true;
  }

  const resolvedFolderId = folderRec.folder.folderId;
  const resolvedFolderPath = folderRec.folder.path;
  const statusFolders = parseWorktreeFolderId(resolvedFolderId) ? [folderRec.folder] : projectRec.project.folders;

  try {
    if (action === "branch") {
      const branch = typeof body.branch === "string" ? body.branch : "";
      const create = Boolean(body.create);
      const result = await checkoutOrCreateBranch(resolvedFolderId, resolvedFolderPath, { branch, create });
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "stage") {
      const paths = Array.isArray(body.paths) ? body.paths.filter((x): x is string => typeof x === "string") : [];
      const result = await stageGitFiles(resolvedFolderId, resolvedFolderPath, paths);
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "unstage") {
      const paths = Array.isArray(body.paths) ? body.paths.filter((x): x is string => typeof x === "string") : [];
      const result = await unstageGitFiles(resolvedFolderId, resolvedFolderPath, paths);
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "stage-hunk" || action === "unstage-hunk") {
      const relPath = typeof body.relPath === "string" ? body.relPath : "";
      const diffVersion = typeof body.diffVersion === "string" ? body.diffVersion : "";
      const hunkId = typeof body.hunkId === "string" ? body.hunkId : "";
      const result = await stageOrUnstageGitHunk(resolvedFolderId, resolvedFolderPath, {
        relPath,
        mode: action === "stage-hunk" ? "stage" : "unstage",
        diffVersion,
        hunkId
      });
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "discard") {
      const files: GitDiscardFileItem[] = Array.isArray(body.files)
        ? body.files
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
            .map((item) => ({
              path: typeof item.path === "string" ? item.path : "",
              ...(typeof item.mtimeMs === "number" ? { mtimeMs: item.mtimeMs } : {}),
              ...(typeof item.size === "number" ? { size: item.size } : {})
            }))
        : [];
      const result = await discardGitFiles(resolvedFolderId, resolvedFolderPath, files);
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "commit") {
      const message = typeof body.message === "string" ? body.message : "";
      const expectedFingerprint = typeof body.expectedFingerprint === "string" ? body.expectedFingerprint : "";
      const result = await commitStagedChanges(resolvedFolderId, resolvedFolderPath, message, expectedFingerprint);
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "ai-commit-message") {
      const provider = typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : undefined;
      const modelId = typeof body.modelId === "string" && body.modelId.trim() ? body.modelId.trim() : undefined;
      const expectedFingerprint =
        typeof body.expectedFingerprint === "string" && body.expectedFingerprint.trim()
          ? body.expectedFingerprint.trim()
          : undefined;
      const language = body.language === "en" ? "en" : "zh-CN";
      const result = await generateAiCommitMessage({
        execution: ctx.runtimes.execution,
        folderPath: resolvedFolderPath,
        piBin: ctx.runtimes.options.piBin,
        agentDirOverride: ctx.runtimes.options.agentDirOverride,
        preferredModel: provider && modelId ? { provider, modelId } : undefined,
        language,
        expectedFingerprint
      });
      ctx.sendJson(res, 200, result);
      return true;
    }

    if (action === "push") {
      const expectedBranch = typeof body.expectedBranch === "string" ? body.expectedBranch : "";
      const expectedHead =
        typeof body.expectedHead === "string" && body.expectedHead.trim() ? body.expectedHead.trim() : undefined;
      const remote = typeof body.remote === "string" && body.remote.trim() ? body.remote.trim() : undefined;
      const result = await pushGitBranch(resolvedFolderId, resolvedFolderPath, {
        expectedBranch,
        expectedHead,
        remote
      });
      const status = await getGitRemoteDeliveryStatus(resolvedFolderId, resolvedFolderPath);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, remoteStatus: status });
      return true;
    }

    if (action === "pr") {
      const expectedBranch = typeof body.expectedBranch === "string" ? body.expectedBranch : "";
      const title = typeof body.title === "string" ? body.title : "";
      const prBody = typeof body.body === "string" ? body.body : "";
      const base = typeof body.base === "string" && body.base.trim() ? body.base.trim() : undefined;
      const draft = Boolean(body.draft);
      const result = await createGitPullRequest(resolvedFolderId, resolvedFolderPath, {
        expectedBranch,
        title,
        body: prBody,
        base,
        draft
      });
      const status = await getGitRemoteDeliveryStatus(resolvedFolderId, resolvedFolderPath);
      ctx.sendJson(res, 200, { ...result, remoteStatus: status });
      return true;
    }

    if (action === "fetch") {
      const result = await fetchGitRemote(resolvedFolderId, resolvedFolderPath);
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "pull") {
      const modeRaw = typeof body.mode === "string" ? body.mode : "merge";
      const mode: GitPullMode = modeRaw === "rebase" || modeRaw === "ff-only" ? modeRaw : "merge";
      const result = await pullGitBranch(resolvedFolderId, resolvedFolderPath, { mode });
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "merge") {
      const sourceRef = typeof body.sourceRef === "string" ? body.sourceRef : "";
      const result = await mergeGitBranch(resolvedFolderId, resolvedFolderPath, { sourceRef });
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "rebase") {
      const ontoRef = typeof body.ontoRef === "string" ? body.ontoRef : "";
      const result = await rebaseGitBranch(resolvedFolderId, resolvedFolderPath, { ontoRef });
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "abort") {
      const result = await abortGitInProgressOp(resolvedFolderId, resolvedFolderPath);
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "branch-delete") {
      const branch = typeof body.branch === "string" ? body.branch : "";
      const force = Boolean(body.force);
      const result = await deleteGitBranch(resolvedFolderId, resolvedFolderPath, { branch, force });
      const folders = await getProjectGitStatus(statusFolders);
      ctx.wsServer.broadcast({ type: "git_status_updated", projectId, folderId: resolvedFolderId });
      ctx.sendJson(res, 200, { ...result, folders });
      return true;
    }

    if (action === "structured-review") {
      const mode = body.mode === "multi-lens" ? "multi-lens" : "single";
      const scope =
        body.scope === "base" || body.scope === "commit" ? body.scope : "uncommitted";
      const baseRef = typeof body.baseRef === "string" && body.baseRef.trim() ? body.baseRef.trim() : undefined;
      const focus = typeof body.focus === "string" && body.focus.trim() ? body.focus.trim() : undefined;
      const provider = typeof body.provider === "string" && body.provider.trim() ? body.provider.trim() : undefined;
      const modelId = typeof body.modelId === "string" && body.modelId.trim() ? body.modelId.trim() : undefined;
      const language = body.language === "en" ? "en" : "zh-CN";
      const review = await runStructuredCodeReview({
        folderPath: resolvedFolderPath,
        piBin: ctx.runtimes.options.piBin,
        agentDirOverride: ctx.runtimes.options.agentDirOverride,
        offline: ctx.runtimes.options.offline,
        execution: ctx.runtimes.execution,
        preferredModel: provider && modelId ? { provider, modelId } : undefined,
        mode,
        scope,
        baseRef,
        focus,
        language
      });
      ctx.runtimes.structuredReviews.set(projectId, resolvedFolderId, review);
      ctx.sendJson(res, 200, { review });
      return true;
    }

    if (action === "structured-review-status") {
      const findingId = typeof body.findingId === "string" ? body.findingId.trim() : "";
      const statusRaw = typeof body.status === "string" ? body.status : "";
      const status: ReviewFindingStatus =
        statusRaw === "fixed" || statusRaw === "dismissed" ? statusRaw : "open";
      if (!findingId) {
        ctx.sendJson(res, 400, { error: "缺少 findingId 参数" });
        return true;
      }
      const review = ctx.runtimes.structuredReviews.updateFindingStatus(
        projectId,
        resolvedFolderId,
        findingId,
        status
      );
      ctx.sendJson(res, 200, { review });
      return true;
    }

    if (action === "pr-comment-reply") {
      const prNumber = typeof body.prNumber === "number" || typeof body.prNumber === "string" ? body.prNumber : "";
      const commentId = typeof body.commentId === "string" ? body.commentId : "";
      const replyBody = typeof body.body === "string" ? body.body : "";
      const confirmedByUser = body.confirmedByUser === true;
      const result = await replyToGitHubPrComment(resolvedFolderPath, {
        prNumber,
        commentId,
        body: replyBody,
        confirmedByUser
      });
      ctx.sendJson(res, 200, result);
      return true;
    }
  } catch (err) {
    sendGitRouteError(ctx.sendJson, res, err, "执行 Git 操作失败");
    return true;
  }

  return false;
}
