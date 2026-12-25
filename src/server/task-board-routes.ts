import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  ProjectTaskBoardsOverviewItem,
  StructuredPlanPayload,
  TaskBoardStatus,
  TaskNodeStatus
} from "../shared/types.js";
import type { RuntimeManager } from "./runtime-manager.js";
import { buildTaskNodeRelayPrompt, type TaskNodeInput } from "./task-board-store.js";

export interface TaskBoardRouteContext {
  runtimes: RuntimeManager;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

function sendTaskBoardError(
  sendJson: TaskBoardRouteContext["sendJson"],
  res: ServerResponse,
  err: unknown,
  fallback: string
): void {
  const msg = err instanceof Error ? err.message : fallback;
  const status = msg.includes("不存在") ? 404 : msg.includes("超出") || msg.includes("符号链接") ? 403 : 400;
  sendJson(res, status, { error: msg });
}

function parseNodeInputs(raw: unknown): TaskNodeInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => ({
      ...(typeof item.id === "string" ? { id: item.id } : {}),
      title: typeof item.title === "string" ? item.title : "",
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(typeof item.status === "string" ? { status: item.status as TaskNodeStatus } : {}),
      ...(Array.isArray(item.dependsOn) ? { dependsOn: item.dependsOn as string[] } : {}),
      ...(typeof item.required === "boolean" ? { required: item.required } : {}),
      ...(Array.isArray(item.ownedPaths) ? { ownedPaths: item.ownedPaths as string[] } : {}),
      ...(typeof item.verification === "string" ? { verification: item.verification } : {}),
      ...(typeof item.contractNotes === "string" ? { contractNotes: item.contractNotes } : {}),
      ...(Array.isArray(item.changedFiles) ? { changedFiles: item.changedFiles as string[] } : {}),
      ...(typeof item.verificationResult === "string" ? { verificationResult: item.verificationResult } : {}),
      ...(typeof item.lastSessionId === "string" ? { lastSessionId: item.lastSessionId } : {})
    }));
}

export async function handleTaskBoardRoute(
  ctx: TaskBoardRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  method: string
): Promise<boolean> {
  if (path === "/api/tasks/overview" && method === "GET") {
    const projects = ctx.runtimes.getProjects();
    const standalone = ctx.runtimes.getStandaloneScope();
    const allScopes = standalone ? [...projects, standalone] : projects;
    const items: ProjectTaskBoardsOverviewItem[] = [];
    for (const proj of allScopes) {
      const folderRec = ctx.runtimes.getProjectFolder(proj.projectId);
      if (!folderRec) continue;
      try {
        const boards = ctx.runtimes.taskBoards.listBoards(folderRec.folder.path, [folderRec.folder.path]);
        if (boards.length > 0) {
          items.push({
            projectId: proj.projectId,
            projectName: proj.name,
            folderId: folderRec.folder.folderId,
            boards
          });
        }
      } catch {
        // Ignore inaccessible folders during global overview scan.
      }
    }
    ctx.sendJson(res, 200, { projects: items });
    return true;
  }

  const listOrCreateMatch = /^\/api\/projects\/([a-f0-9]+)\/tasks$/.exec(path);
  if (listOrCreateMatch) {
    const projectId = listOrCreateMatch[1]!;
    if (!ctx.runtimes.getProject(projectId)) {
      ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
      return true;
    }

    if (method === "GET") {
      const folderIdParam = url.searchParams.get("folderId") || undefined;
      const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
      if (!folderRec) {
        ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
        return true;
      }
      try {
        const boards = ctx.runtimes.taskBoards.listBoards(folderRec.folder.path, [folderRec.folder.path]);
        ctx.sendJson(res, 200, { folderId: folderRec.folder.folderId, boards });
      } catch (err) {
        sendTaskBoardError(ctx.sendJson, res, err, "读取任务板列表失败");
      }
      return true;
    }

    if (method === "POST") {
      try {
        const body = await ctx.readJsonBody(req);
        const folderIdParam =
          typeof body.folderId === "string" && body.folderId.trim()
            ? body.folderId.trim()
            : url.searchParams.get("folderId") || undefined;
        const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
        if (!folderRec) {
          ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
          return true;
        }
        const roots = [folderRec.folder.path];
        const fromPlan =
          body.fromPlan && typeof body.fromPlan === "object"
            ? (body.fromPlan as StructuredPlanPayload)
            : undefined;
        const boardId =
          typeof body.boardId === "string" && body.boardId.trim() ? body.boardId.trim() : undefined;

        const board = fromPlan
          ? await ctx.runtimes.taskBoards.createBoardFromPlan(folderRec.folder.path, fromPlan, {
              boardId,
              dependencyMode: body.dependencyMode === "parallel" ? "parallel" : "sequential",
              authorizedRoots: roots
            })
          : await ctx.runtimes.taskBoards.createBoard(
              folderRec.folder.path,
              {
                boardId,
                title: typeof body.title === "string" ? body.title : "",
                ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
                nodes: parseNodeInputs(body.nodes)
              },
              roots
            );
        ctx.runtimes.notifyTaskBoardUpdated(projectId, folderRec.folder.folderId, board.id);
        ctx.sendJson(res, 201, { folderId: folderRec.folder.folderId, board });
      } catch (err) {
        sendTaskBoardError(ctx.sendJson, res, err, "创建任务板失败");
      }
      return true;
    }

    return false;
  }

  const nodeRelayMatch =
    /^\/api\/projects\/([a-f0-9]+)\/tasks\/([^/]+)\/nodes\/([^/]+)\/relay-brief$/.exec(path);
  if (nodeRelayMatch && method === "GET") {
    const projectId = nodeRelayMatch[1]!;
    const boardId = decodeURIComponent(nodeRelayMatch[2]!);
    const nodeId = decodeURIComponent(nodeRelayMatch[3]!);
    if (!ctx.runtimes.getProject(projectId)) {
      ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
      return true;
    }
    const folderIdParam = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
      return true;
    }
    try {
      const board = ctx.runtimes.taskBoards.getBoard(folderRec.folder.path, boardId, [folderRec.folder.path]);
      const prompt = buildTaskNodeRelayPrompt(board, nodeId);
      const node = board.nodes.find((n) => n.id === nodeId);
      ctx.sendJson(res, 200, { folderId: folderRec.folder.folderId, board, node, prompt });
    } catch (err) {
      sendTaskBoardError(ctx.sendJson, res, err, "生成节点接力简报失败");
    }
    return true;
  }

  const nodeItemMatch = /^\/api\/projects\/([a-f0-9]+)\/tasks\/([^/]+)\/nodes(?:\/([^/]+))?$/.exec(path);
  if (nodeItemMatch) {
    const projectId = nodeItemMatch[1]!;
    const boardId = decodeURIComponent(nodeItemMatch[2]!);
    const nodeId = nodeItemMatch[3] ? decodeURIComponent(nodeItemMatch[3]) : undefined;
    if (!ctx.runtimes.getProject(projectId)) {
      ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
      return true;
    }

    if (!nodeId && method === "POST") {
      try {
        const body = await ctx.readJsonBody(req);
        const folderIdParam =
          typeof body.folderId === "string" && body.folderId.trim()
            ? body.folderId.trim()
            : url.searchParams.get("folderId") || undefined;
        const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
        if (!folderRec) {
          ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
          return true;
        }
        const created = await ctx.runtimes.taskBoards.addNode(
          folderRec.folder.path,
          boardId,
          {
            ...(typeof body.id === "string" ? { id: body.id } : {}),
            title: typeof body.title === "string" ? body.title : "",
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.status === "string" ? { status: body.status as TaskNodeStatus } : {}),
            ...(Array.isArray(body.dependsOn) ? { dependsOn: body.dependsOn as string[] } : {}),
            ...(typeof body.required === "boolean" ? { required: body.required } : {}),
            ...(Array.isArray(body.ownedPaths) ? { ownedPaths: body.ownedPaths as string[] } : {}),
            ...(typeof body.verification === "string" ? { verification: body.verification } : {})
          },
          [folderRec.folder.path]
        );
        ctx.runtimes.notifyTaskBoardUpdated(projectId, folderRec.folder.folderId, created.board.id);
        ctx.sendJson(res, 201, { folderId: folderRec.folder.folderId, ...created });
      } catch (err) {
        sendTaskBoardError(ctx.sendJson, res, err, "添加任务节点失败");
      }
      return true;
    }

    if (nodeId && (method === "PATCH" || method === "POST")) {
      try {
        const body = await ctx.readJsonBody(req);
        const folderIdParam =
          typeof body.folderId === "string" && body.folderId.trim()
            ? body.folderId.trim()
            : url.searchParams.get("folderId") || undefined;
        const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
        if (!folderRec) {
          ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
          return true;
        }
        const updated = await ctx.runtimes.taskBoards.updateNode(
          folderRec.folder.path,
          boardId,
          nodeId,
          {
            ...(typeof body.title === "string" ? { title: body.title } : {}),
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.status === "string" ? { status: body.status as TaskNodeStatus } : {}),
            ...(Array.isArray(body.dependsOn) ? { dependsOn: body.dependsOn as string[] } : {}),
            ...(typeof body.required === "boolean" ? { required: body.required } : {}),
            ...(Array.isArray(body.ownedPaths) ? { ownedPaths: body.ownedPaths as string[] } : {}),
            ...(typeof body.verification === "string" ? { verification: body.verification } : {}),
            ...(typeof body.contractNotes === "string" ? { contractNotes: body.contractNotes } : {}),
            ...(Array.isArray(body.changedFiles) ? { changedFiles: body.changedFiles as string[] } : {}),
            ...(typeof body.verificationResult === "string"
              ? { verificationResult: body.verificationResult }
              : {}),
            ...(typeof body.lastSessionId === "string" ? { lastSessionId: body.lastSessionId } : {})
          },
          [folderRec.folder.path]
        );
        ctx.runtimes.notifyTaskBoardUpdated(projectId, folderRec.folder.folderId, updated.board.id);
        ctx.sendJson(res, 200, { folderId: folderRec.folder.folderId, ...updated });
      } catch (err) {
        sendTaskBoardError(ctx.sendJson, res, err, "更新任务节点失败");
      }
      return true;
    }

    if (nodeId && method === "DELETE") {
      const folderIdParam = url.searchParams.get("folderId") || undefined;
      const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
      if (!folderRec) {
        ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
        return true;
      }
      try {
        const board = await ctx.runtimes.taskBoards.deleteNode(folderRec.folder.path, boardId, nodeId, [
          folderRec.folder.path
        ]);
        ctx.runtimes.notifyTaskBoardUpdated(projectId, folderRec.folder.folderId, board.id);
        ctx.sendJson(res, 200, { folderId: folderRec.folder.folderId, board });
      } catch (err) {
        sendTaskBoardError(ctx.sendJson, res, err, "删除任务节点失败");
      }
      return true;
    }

    return false;
  }

  const boardItemMatch = /^\/api\/projects\/([a-f0-9]+)\/tasks\/([^/]+)$/.exec(path);
  if (!boardItemMatch) return false;

  const projectId = boardItemMatch[1]!;
  const boardId = decodeURIComponent(boardItemMatch[2]!);
  if (!ctx.runtimes.getProject(projectId)) {
    ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
    return true;
  }

  if (method === "GET") {
    const folderIdParam = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
      return true;
    }
    try {
      const board = ctx.runtimes.taskBoards.getBoard(folderRec.folder.path, boardId, [folderRec.folder.path]);
      ctx.sendJson(res, 200, { folderId: folderRec.folder.folderId, board });
    } catch (err) {
      sendTaskBoardError(ctx.sendJson, res, err, "读取任务板失败");
    }
    return true;
  }

  if (method === "PUT" || method === "PATCH") {
    try {
      const body = await ctx.readJsonBody(req);
      const folderIdParam =
        typeof body.folderId === "string" && body.folderId.trim()
          ? body.folderId.trim()
          : url.searchParams.get("folderId") || undefined;
      const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
      if (!folderRec) {
        ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
        return true;
      }
      const board = await ctx.runtimes.taskBoards.updateBoardMeta(
        folderRec.folder.path,
        boardId,
        {
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
          ...(typeof body.status === "string" ? { status: body.status as TaskBoardStatus } : {}),
          ...(Array.isArray(body.nodes) ? { nodes: parseNodeInputs(body.nodes) } : {})
        },
        [folderRec.folder.path]
      );
      ctx.runtimes.notifyTaskBoardUpdated(projectId, folderRec.folder.folderId, board.id);
      ctx.sendJson(res, 200, { folderId: folderRec.folder.folderId, board });
    } catch (err) {
      sendTaskBoardError(ctx.sendJson, res, err, "更新任务板失败");
    }
    return true;
  }

  if (method === "DELETE") {
    const folderIdParam = url.searchParams.get("folderId") || undefined;
    const folderRec = ctx.runtimes.getProjectFolder(projectId, folderIdParam);
    if (!folderRec) {
      ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
      return true;
    }
    try {
      await ctx.runtimes.taskBoards.deleteBoard(folderRec.folder.path, boardId, [folderRec.folder.path]);
      ctx.runtimes.notifyTaskBoardUpdated(projectId, folderRec.folder.folderId, boardId);
      ctx.sendJson(res, 200, { ok: true });
    } catch (err) {
      sendTaskBoardError(ctx.sendJson, res, err, "删除任务板失败");
    }
    return true;
  }

  return false;
}
