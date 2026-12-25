import type { IncomingMessage, ServerResponse } from "node:http";
import type { PickedDomElementPayload } from "../shared/types.js";
import { locateDomElementSource } from "./dom-source-locator.js";
import type { LivePreviewProxyManager } from "./live-preview-proxy.js";
import type { RuntimeManager } from "./runtime-manager.js";

export interface LivePreviewRouteContext {
  runtimes: RuntimeManager;
  livePreview: LivePreviewProxyManager;
  daemonPort: number;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

export async function handleLivePreviewRoute(
  ctx: LivePreviewRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  method: string
): Promise<boolean> {
  const sessionMatch = /^\/api\/projects\/([a-f0-9]+)\/preview\/session$/.exec(path);
  if (sessionMatch && method === "POST") {
    const projectId = sessionMatch[1]!;
    if (!ctx.runtimes.getProject(projectId)) {
      ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
      return true;
    }
    try {
      const body = await ctx.readJsonBody(req);
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      const reqOrigin =
        typeof req.headers.origin === "string" && req.headers.origin
          ? req.headers.origin
          : `http://${req.headers.host || `127.0.0.1:${ctx.daemonPort}`}`;
      const session = await ctx.livePreview.createSession({
        projectId,
        rawUrl,
        daemonPort: ctx.daemonPort,
        parentOrigin: reqOrigin
      });
      ctx.sendJson(res, 200, { session });
    } catch (err) {
      ctx.sendJson(res, 400, {
        error: err instanceof Error ? err.message : "创建隔离实时预览会话失败"
      });
    }
    return true;
  }

  const locateMatch = /^\/api\/projects\/([a-f0-9]+)\/preview\/locate-source$/.exec(path);
  if (locateMatch && method === "POST") {
    const projectId = locateMatch[1]!;
    if (!ctx.runtimes.getProject(projectId)) {
      ctx.sendJson(res, 404, { error: `未知项目：${projectId}` });
      return true;
    }
    try {
      const body = await ctx.readJsonBody(req);
      const folderId =
        typeof body.folderId === "string" && body.folderId.trim()
          ? body.folderId.trim()
          : url.searchParams.get("folderId") || undefined;
      const folderRec = ctx.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        ctx.sendJson(res, 404, { error: "未找到指定的项目目录。" });
        return true;
      }
      const rawEl = body.element;
      if (!rawEl || typeof rawEl !== "object") {
        ctx.sendJson(res, 400, { error: "缺少拾取元素描述（element）。" });
        return true;
      }
      const elObj = rawEl as Record<string, unknown>;
      const element: PickedDomElementPayload = {
        tagName: typeof elObj.tagName === "string" ? elObj.tagName.slice(0, 64) : "div",
        ...(typeof elObj.id === "string" && elObj.id ? { id: elObj.id.slice(0, 120) } : {}),
        classList: Array.isArray(elObj.classList)
          ? elObj.classList.filter((x): x is string => typeof x === "string").slice(0, 20)
          : [],
        selector: typeof elObj.selector === "string" ? elObj.selector.slice(0, 320) : "",
        ...(typeof elObj.role === "string" ? { role: elObj.role.slice(0, 80) } : {}),
        ...(typeof elObj.ariaLabel === "string" ? { ariaLabel: elObj.ariaLabel.slice(0, 160) } : {}),
        ...(typeof elObj.testId === "string" ? { testId: elObj.testId.slice(0, 120) } : {}),
        ...(typeof elObj.sourceHint === "string" ? { sourceHint: elObj.sourceHint.slice(0, 320) } : {}),
        ...(typeof elObj.componentName === "string"
          ? { componentName: elObj.componentName.slice(0, 120) }
          : {}),
        textPreview: typeof elObj.textPreview === "string" ? elObj.textPreview.slice(0, 160) : "",
        outerHtmlPreview:
          typeof elObj.outerHtmlPreview === "string" ? elObj.outerHtmlPreview.slice(0, 1024) : "",
        rect: {
          x: 0,
          y: 0,
          width: 0,
          height: 0
        },
        computedStyles: {
          display: "",
          position: "",
          fontSize: "",
          fontWeight: "",
          color: "",
          backgroundColor: "",
          padding: "",
          margin: "",
          borderRadius: ""
        },
        route: typeof elObj.route === "string" ? elObj.route.slice(0, 240) : "/"
      };

      const projectRec = ctx.runtimes.getProject(projectId);
      const authorizedRoots = projectRec
        ? [...projectRec.project.folders.map((f) => f.path), folderRec.folder.path]
        : [folderRec.folder.path];

      const located = await locateDomElementSource({
        workspaceRoot: folderRec.folder.path,
        authorizedRoots,
        element,
        repoMapIndex: ctx.runtimes.repoMapIndex,
        limit: 3
      });
      ctx.sendJson(res, 200, located);
    } catch (err) {
      ctx.sendJson(res, 400, {
        error: err instanceof Error ? err.message : "定位元素源码位置失败"
      });
    }
    return true;
  }

  return false;
}
