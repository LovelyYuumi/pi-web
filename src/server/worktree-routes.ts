import type { IncomingMessage, ServerResponse } from "node:http";
import type { RuntimeManager } from "./runtime-manager.js";
import { FileConflictError, ForbiddenPathError } from "./workspace-inspector.js";

export interface WorktreeRouteContext {
  runtimes: RuntimeManager;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

function sendWorktreeError(
  sendJson: WorktreeRouteContext["sendJson"],
  res: ServerResponse,
  err: unknown,
  fallback: string
): void {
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

export async function handleWorktreeRoute(
  ctx: WorktreeRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  method: string
): Promise<boolean> {
  const listOrCreateMatch = /^\/api\/projects\/([a-f0-9]+)\/worktrees$/.exec(path);
  if (listOrCreateMatch) {
    const projectId = listOrCreateMatch[1]!;
    if (!ctx.runtimes.getProject(projectId)) {
      ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
      return true;
    }

    if (method === "GET") {
      try {
        ctx.sendJson(res, 200, ctx.runtimes.listWorktrees(projectId));
      } catch (err) {
        sendWorktreeError(ctx.sendJson, res, err, "读取隔离工作区列表失败");
      }
      return true;
    }

    if (method === "POST") {
      try {
        const body = await ctx.readJsonBody(req);
        const folderId = typeof body.folderId === "string" && body.folderId.trim() ? body.folderId.trim() : undefined;
        const taskLabel = typeof body.taskLabel === "string" ? body.taskLabel.trim() : undefined;
        const baseBranch = typeof body.baseBranch === "string" ? body.baseBranch.trim() : undefined;
        const result = await ctx.runtimes.createWorktreeSession(projectId, { folderId, taskLabel, baseBranch });
        ctx.sendJson(res, 200, result);
      } catch (err) {
        sendWorktreeError(ctx.sendJson, res, err, "创建隔离 Worktree 会话失败");
      }
      return true;
    }
    return false;
  }

  const itemMatch =
    /^\/api\/projects\/([a-f0-9]+)\/worktrees\/([^/]+)(?:\/(setup|setup\/run|diff|bring-back|cleanup-check))?$/.exec(
      path
    );
  if (!itemMatch) return false;

  const projectId = itemMatch[1]!;
  const worktreeId = decodeURIComponent(itemMatch[2]!);
  const subAction = itemMatch[3];

  if (!ctx.runtimes.getProject(projectId)) {
    ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
    return true;
  }

  try {
    if (subAction === "setup" && method === "GET") {
      const setupScript = ctx.runtimes.getWorktreeSetupScript(projectId, worktreeId);
      ctx.sendJson(res, 200, { setupScript });
      return true;
    }

    if (subAction === "setup/run" && method === "POST") {
      const body = await ctx.readJsonBody(req);
      const expectedSha256 = typeof body.expectedSha256 === "string" ? body.expectedSha256 : "";
      const result = await ctx.runtimes.approveAndRunWorktreeSetup(projectId, worktreeId, expectedSha256);
      ctx.sendJson(res, 200, result);
      return true;
    }

    if (subAction === "diff" && method === "GET") {
      const diff = await ctx.runtimes.getWorktreeDiff(projectId, worktreeId);
      ctx.sendJson(res, 200, diff);
      return true;
    }

    if (subAction === "bring-back" && method === "POST") {
      const result = await ctx.runtimes.bringBackProjectWorktree(projectId, worktreeId);
      ctx.sendJson(res, 200, result);
      return true;
    }

    if (subAction === "cleanup-check" && method === "GET") {
      const check = await ctx.runtimes.getWorktreeCleanupCheck(projectId, worktreeId);
      ctx.sendJson(res, 200, check);
      return true;
    }

    if (!subAction && method === "DELETE") {
      let force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
      let deleteBranch =
        url.searchParams.get("deleteBranch") === "1" || url.searchParams.get("deleteBranch") === "true";
      const body = await ctx.readJsonBody(req).catch(() => ({} as Record<string, unknown>));
      if (typeof body.force === "boolean") force = force || body.force;
      if (typeof body.deleteBranch === "boolean") deleteBranch = deleteBranch || body.deleteBranch;
      const result = await ctx.runtimes.deleteProjectWorktree(projectId, worktreeId, { force, deleteBranch });
      ctx.sendJson(res, 200, result);
      return true;
    }
  } catch (err) {
    sendWorktreeError(ctx.sendJson, res, err, "执行隔离工作区操作失败");
    return true;
  }

  return false;
}
