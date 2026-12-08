import type { IncomingMessage, ServerResponse } from "node:http";
import type { AutomationScheduler } from "./automation-scheduler.js";

export interface AutomationRouteContext {
  scheduler: AutomationScheduler;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

export async function handleAutomationRoute(
  ctx: AutomationRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  method: string
): Promise<boolean> {
  if (path === "/api/automations" && method === "GET") {
    ctx.sendJson(res, 200, ctx.scheduler.getOverview());
    return true;
  }

  if (path === "/api/automations" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    try {
      const automation = ctx.scheduler.createAutomation({
        name: typeof body.name === "string" ? body.name : "",
        projectId: typeof body.projectId === "string" ? body.projectId : "",
        prompt: typeof body.prompt === "string" ? body.prompt : "",
        model: body.model,
        thinkingLevel: body.thinkingLevel,
        cron: typeof body.cron === "string" ? body.cron : "",
        runAt: typeof body.runAt === "number" ? body.runAt : undefined,
        timezone: typeof body.timezone === "string" ? body.timezone : undefined,
        mode: typeof body.mode === "string" ? body.mode : undefined,
        enabled: body.enabled !== false,
        misfirePolicy: typeof body.misfirePolicy === "string" ? body.misfirePolicy : undefined,
        maxDurationSec: typeof body.maxDurationSec === "number" ? body.maxDurationSec : undefined,
        maxSubagents: typeof body.maxSubagents === "number" ? body.maxSubagents : undefined,
        maxCostUsd: typeof body.maxCostUsd === "number" ? body.maxCostUsd : undefined
      });
      ctx.sendJson(res, 201, { automation, overview: ctx.scheduler.getOverview() });
    } catch (err) {
      ctx.sendJson(res, 400, { error: err instanceof Error ? err.message : "创建定时巡检失败" });
    }
    return true;
  }

  const cancelRunMatch = /^\/api\/automations\/runs\/([a-zA-Z0-9_-]+)\/cancel$/.exec(path);
  if (cancelRunMatch && method === "POST") {
    const runId = cancelRunMatch[1]!;
    const ok = ctx.scheduler.cancelRun(runId);
    if (!ok) {
      ctx.sendJson(res, 404, { error: "未找到运行中的巡检任务" });
      return true;
    }
    ctx.sendJson(res, 200, { ok: true, overview: ctx.scheduler.getOverview() });
    return true;
  }

  const runNowMatch = /^\/api\/automations\/([a-zA-Z0-9_-]+)\/run$/.exec(path);
  if (runNowMatch && method === "POST") {
    const id = runNowMatch[1]!;
    try {
      const run = await ctx.scheduler.triggerRun(id, "manual");
      ctx.sendJson(res, 202, { run, overview: ctx.scheduler.getOverview() });
    } catch (err) {
      ctx.sendJson(res, 409, { error: err instanceof Error ? err.message : "启动巡检任务失败" });
    }
    return true;
  }

  const singleMatch = /^\/api\/automations\/([a-zA-Z0-9_-]+)$/.exec(path);
  if (singleMatch && method === "PATCH") {
    const id = singleMatch[1]!;
    const body = await ctx.readJsonBody(req);
    try {
      const automation = ctx.scheduler.updateAutomation(id, body);
      ctx.sendJson(res, 200, { automation, overview: ctx.scheduler.getOverview() });
    } catch (err) {
      ctx.sendJson(res, 400, { error: err instanceof Error ? err.message : "更新定时巡检失败" });
    }
    return true;
  }

  if (singleMatch && method === "DELETE") {
    const id = singleMatch[1]!;
    try {
      ctx.scheduler.deleteAutomation(id);
      ctx.sendJson(res, 200, { ok: true, overview: ctx.scheduler.getOverview() });
    } catch (err) {
      ctx.sendJson(res, 409, { error: err instanceof Error ? err.message : "删除定时巡检失败" });
    }
    return true;
  }

  return false;
}
