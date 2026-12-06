import type { IncomingMessage, ServerResponse } from "node:http";
import type { GitDiscardFileItem } from "../shared/types.js";
import {
  checkoutOrCreateBranch,
  commitStagedChanges,
  discardGitFiles,
  getGitBranchesAndState,
  stageGitFiles,
  unstageGitFiles
} from "./git-ops.js";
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
  const match = /^\/api\/projects\/([a-f0-9]+)\/git\/(branches|branch|stage|unstage|discard|commit)$/.exec(path);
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
  } catch (err) {
    sendGitRouteError(ctx.sendJson, res, err, "执行 Git 操作失败");
    return true;
  }

  return false;
}
