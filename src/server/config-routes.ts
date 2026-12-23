import type { IncomingMessage, ServerResponse } from "node:http";
import type { ConfigScope, DefaultProjectTrust, McpImportApplyItem, ThinkingLevel } from "../shared/types.js";
import { inspectProjectTrust } from "../pi/discovery.js";
import { deleteAgentRole, listAgentRoles, upsertAgentRole } from "../pi/agents-store.js";
import { patchScopedSettings, readDualScopeSettings, readRawConfig, RawConfigConflictError, writeRawConfig } from "../pi/config-store.js";
import { listContextFiles, readContextFile, writeContextFile } from "../pi/context-files.js";
import { applyMcpImport, scanExternalMcpConfigs } from "../pi/mcp-importer.js";
import {
  McpAuthFlowManager,
  deleteMcpServer,
  listMcpServersOverview,
  readMcpLogTail,
  setMcpAutoEnableCodemode,
  testSingleMcpServer,
  upsertMcpServer
} from "../pi/mcp-manager.js";
import {
  installPiPackage,
  listPackagesOverview,
  removePiPackage,
  updatePackageFilters,
  updatePiPackages
} from "../pi/package-manager.js";
import { searchPiPackageRegistry } from "../pi/package-registry.js";
import { deletePromptTemplate, listPromptsOverview, upsertPromptTemplate } from "../pi/prompts-store.js";
import { deleteSkill, listSkillsOverview, upsertSkill } from "../pi/skills-store.js";
import { auditProjectTrust, listTrustStore, setDefaultProjectTrust, updateProjectTrust } from "../pi/trust-store.js";
import {
  deleteThemeConfig,
  listThemesOverview,
  readKeybindingsConfig,
  upsertThemeConfig,
  writeKeybindingsConfig
} from "../pi/tui-config-store.js";
import { readHooksOverview, saveHooksConfig } from "./hooks-engine.js";
import { saveLspSettings } from "./lsp-registry.js";
import { saveOsSandboxSettings } from "./os-sandbox.js";
import { readCodebaseIntelSettings, saveCodebaseIntelSettings } from "./repo-map-index.js";
import type { RuntimeManager } from "./runtime-manager.js";
import { ForbiddenPathError } from "./workspace-inspector.js";
import type { PiWebWsServer } from "./ws-server.js";

export interface ConfigRouteContext {
  piBin: string;
  piVersion: string;
  runtimes: RuntimeManager;
  wsServer: PiWebWsServer;
  mcpAuthFlows: McpAuthFlowManager;
  readJsonBody: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  markInternalWrite?: (resource: string) => void;
  nextConfigRevision?: () => number;
}

function parseScope(raw: unknown): ConfigScope {
  if (raw === undefined || raw === null || raw === "") return "global";
  if (raw === "global" || raw === "project") return raw;
  throw new Error(`无效的配置作用域：${String(raw)}`);
}

function resolveProjectCwd(runtimes: RuntimeManager, projectId: unknown): string | undefined {
  if (typeof projectId !== "string" || !projectId.trim()) return undefined;
  const proj = runtimes.getProjects().find((p) => p.projectId === projectId.trim());
  if (!proj) throw new Error(`未找到指定的项目：${projectId}`);
  return proj.cwd;
}

const NO_RELOAD_SETTINGS_KEYS = new Set([
  "theme",
  "hideThinkingBlock",
  "quietStartup",
  "collapseChangelog",
  "doubleEscapeAction",
  "treeFilterMode",
  "editorPaddingX",
  "autocompleteMaxVisible",
  "showHardwareCursor",
  "clearOnShrink",
  "enabledModels",
  "defaultProvider",
  "defaultModel",
  "defaultThinkingLevel",
  "terminal",
  "markdown",
  "notices",
  "warnings",
  "lastChangelogVersion",
  "extensionChangelogVersions",
  "enableAnalytics",
  "trackingId",
  "deviceId"
]);

const MODEL_AFFECTING_RESOURCES = new Set(["models", "auth", "packages"]);

export interface ClassifiedSettingsImpact {
  requiresReload: boolean;
  livePatch: {
    steeringMode?: "all" | "one-at-a-time";
    followUpMode?: "all" | "one-at-a-time";
    autoCompaction?: boolean;
    autoRetry?: boolean;
  };
}

/**
 * Classify a settings.json patch into:
 * - L0 (UI/TUI/startup defaults): no runtime reload needed
 * - L1 (live RPC-supported flags): push via 1ms Pi RPC without restarting
 * - L2 (startup/runtime core parameters): mark active sessions for lazy reload
 */
export function classifySettingsImpact(
  patch: Record<string, unknown>,
  resetKeys?: string[]
): ClassifiedSettingsImpact {
  let requiresReload = false;
  const livePatch: ClassifiedSettingsImpact["livePatch"] = {};

  if (Array.isArray(resetKeys)) {
    for (const key of resetKeys) {
      if (!NO_RELOAD_SETTINGS_KEYS.has(key)) {
        requiresReload = true;
      }
    }
  }

  for (const [key, val] of Object.entries(patch)) {
    if (key === "$schema" || NO_RELOAD_SETTINGS_KEYS.has(key)) continue;

    if (key === "steeringMode" && (val === "all" || val === "one-at-a-time")) {
      livePatch.steeringMode = val;
      continue;
    }
    if (key === "followUpMode" && (val === "all" || val === "one-at-a-time")) {
      livePatch.followUpMode = val;
      continue;
    }
    if (key === "compaction" && val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (keys.length === 1 && keys[0] === "enabled" && typeof obj.enabled === "boolean") {
        livePatch.autoCompaction = obj.enabled;
        continue;
      }
    }
    if (key === "retry" && val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (keys.length === 1 && keys[0] === "enabled" && typeof obj.enabled === "boolean") {
        livePatch.autoRetry = obj.enabled;
        continue;
      }
    }

    requiresReload = true;
  }

  return { requiresReload, livePatch };
}

async function notifyAndReload(
  ctx: ConfigRouteContext,
  scope: ConfigScope,
  resource: string,
  options?: { mode?: "lazy" | "active-only" | "eager"; skipReload?: boolean }
): Promise<{ reloaded: number; deferred: number }> {
  ctx.markInternalWrite?.(resource);
  const { reloaded, deferred } = options?.skipReload
    ? { reloaded: 0, deferred: 0 }
    : await ctx.runtimes.refreshAfterAuthOrModelsChange({
        mode: options?.mode ?? "lazy",
        invalidateModels: MODEL_AFFECTING_RESOURCES.has(resource)
      });
  ctx.wsServer.broadcast({
    type: "config_updated",
    scope,
    resource,
    reloaded,
    deferred,
    source: "ui",
    revision: ctx.nextConfigRevision?.()
  });
  return { reloaded, deferred };
}

/** Handle M2–M4 configuration control-plane routes. Returns `true` when matched & handled. */
export async function handleConfigRoute(
  ctx: ConfigRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  method: string
): Promise<boolean> {
  try {
    return await dispatchConfigRoute(ctx, req, res, url, path, method);
  } catch (err) {
    if (err instanceof ForbiddenPathError) {
      throw err;
    }
    ctx.sendJson(res, 400, { error: err instanceof Error ? err.message : "请求处理失败" });
    return true;
  }
}

async function dispatchConfigRoute(
  ctx: ConfigRouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string,
  method: string
): Promise<boolean> {
  const agentDirOverride = ctx.runtimes.options.agentDirOverride;
  const offline = ctx.runtimes.options.offline;

  // 1. Dual-scope settings.json
  if (path === "/api/config/settings" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(
      res,
      200,
      readDualScopeSettings({
        agentDirOverride,
        projectCwd,
        piBin: ctx.piBin,
        piVersion: ctx.piVersion
      })
    );
    return true;
  }

  if (path === "/api/config/settings" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const patch = (body.patch && typeof body.patch === "object" && !Array.isArray(body.patch) ? body.patch : {}) as Record<string, unknown>;
    const resetKeys = Array.isArray(body.resetKeys) ? body.resetKeys.filter((x): x is string => typeof x === "string") : undefined;
    ctx.markInternalWrite?.("settings");
    const { payload, trustRequired } = patchScopedSettings({
      scope,
      agentDirOverride,
      projectCwd,
      patch,
      resetKeys,
      piBin: ctx.piBin,
      piVersion: ctx.piVersion
    });
    const impact = classifySettingsImpact(patch, resetKeys);
    if (
      impact.livePatch.steeringMode !== undefined ||
      impact.livePatch.followUpMode !== undefined ||
      impact.livePatch.autoCompaction !== undefined ||
      impact.livePatch.autoRetry !== undefined
    ) {
      await ctx.runtimes.applyLiveSettingsPatch(impact.livePatch);
    }
    const reload = await notifyAndReload(ctx, scope, "settings", {
      mode: "lazy",
      skipReload: !impact.requiresReload
    });
    ctx.sendJson(res, 200, { ...payload, trustRequired, ...reload });
    return true;
  }

  // 2. Raw JSON Schema-validated round-trip (auth.json / mcp-auth.json permanently 403 blocked)
  if (path === "/api/config/raw" && method === "GET") {
    const file = url.searchParams.get("file") || "";
    if (file === "auth" || file === "mcp-auth" || file === "auth.json" || file === "mcp-auth.json") {
      ctx.sendJson(res, 403, { error: "禁止访问认证凭据文件 auth.json / mcp-auth.json" });
      return true;
    }
    const scope = parseScope(url.searchParams.get("scope"));
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    const themeName = url.searchParams.get("themeName") || undefined;
    ctx.sendJson(
      res,
      200,
      readRawConfig({
        file,
        scope,
        agentDirOverride,
        projectCwd,
        themeName,
        piBin: ctx.piBin,
        piVersion: ctx.piVersion
      })
    );
    return true;
  }

  if (path === "/api/config/raw" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const file = typeof body.file === "string" ? body.file : "";
    if (file === "auth" || file === "mcp-auth" || file === "auth.json" || file === "mcp-auth.json") {
      ctx.sendJson(res, 403, { error: "禁止修改认证凭据文件 auth.json / mcp-auth.json" });
      return true;
    }
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const rawText = typeof body.rawText === "string" ? body.rawText : "";
    const themeName = typeof body.themeName === "string" ? body.themeName : undefined;
    const allowWarnings = Boolean(body.allowWarnings);
    let result;
    try {
      result = writeRawConfig({
        file,
        scope,
        agentDirOverride,
        projectCwd,
        themeName,
        rawText,
        expectedRevision: typeof body.expectedRevision === "string" ? body.expectedRevision : undefined,
        allowWarnings,
        piBin: ctx.piBin,
        piVersion: ctx.piVersion
      });
    } catch (err) {
      if (!(err instanceof RawConfigConflictError)) throw err;
      ctx.sendJson(res, 409, { error: err.message });
      return true;
    }
    if (!result.saved) {
      ctx.sendJson(res, 422, result.payload);
      return true;
    }
    const notifyResource = file === "theme" ? "themes" : file;
    const reload = await notifyAndReload(ctx, scope, notifyResource);
    ctx.sendJson(res, 200, { ...result.payload, trustRequired: result.trustRequired, ...reload });
    return true;
  }

  // 3. Project Trust Ledger & Visual Audit
  if (path === "/api/trust" && method === "GET") {
    ctx.sendJson(res, 200, listTrustStore(agentDirOverride));
    return true;
  }

  if (path === "/api/trust/audit" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    if (!projectCwd) {
      ctx.sendJson(res, 400, { error: "请提供有效的 projectId" });
      return true;
    }
    ctx.sendJson(res, 200, auditProjectTrust(projectCwd, agentDirOverride));
    return true;
  }

  if (path === "/api/trust" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = body.projectId
      ? resolveProjectCwd(ctx.runtimes, body.projectId)
      : typeof body.path === "string"
        ? body.path
        : undefined;
    if (!projectCwd) {
      ctx.sendJson(res, 400, { error: "缺少 projectId 或目录路径" });
      return true;
    }
    if (body.decision !== true && body.decision !== false && body.decision !== null) {
      ctx.sendJson(res, 400, { error: "请提供有效的信任决策（true、false 或 null）" });
      return true;
    }
    const decision = body.decision;
    const updated = updateProjectTrust(projectCwd, decision, agentDirOverride);
    const reload = await notifyAndReload(ctx, "global", "trust");
    ctx.sendJson(res, 200, { ...updated, ...reload });
    return true;
  }

  if (path === "/api/trust" && method === "DELETE") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = body.projectId
      ? resolveProjectCwd(ctx.runtimes, body.projectId)
      : typeof body.path === "string"
        ? body.path
        : undefined;
    if (!projectCwd) {
      ctx.sendJson(res, 400, { error: "缺少 projectId 或目录路径" });
      return true;
    }
    const updated = updateProjectTrust(projectCwd, null, agentDirOverride);
    const reload = await notifyAndReload(ctx, "global", "trust");
    ctx.sendJson(res, 200, { ...updated, ...reload });
    return true;
  }

  if (path === "/api/trust/default" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const val = body.defaultProjectTrust as DefaultProjectTrust;
    const store = setDefaultProjectTrust(val, agentDirOverride);
    const reload = await notifyAndReload(ctx, "global", "trust");
    ctx.sendJson(res, 200, { store, ...reload });
    return true;
  }

  // 4. Context & System Prompt Files
  if (path === "/api/context-files" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listContextFiles(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/context-files/content" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    const id = url.searchParams.get("id") || "";
    ctx.sendJson(res, 200, readContextFile(id, agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/context-files/content" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const id = typeof body.id === "string" ? body.id : "";
    const content = typeof body.content === "string" ? body.content : "";
    const updated = writeContextFile(id, content, agentDirOverride, projectCwd);
    const scope = updated.entry.scope === "global" ? "global" : "project";
    const reload = await notifyAndReload(ctx, scope, "context-files");
    ctx.sendJson(res, 200, { ...updated, ...reload });
    return true;
  }

  // 5. Packages & Registry
  if (path === "/api/packages" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listPackagesOverview(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/packages/install" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const source = typeof body.source === "string" ? body.source : "";
    const packages = await installPiPackage({
      piBin: ctx.piBin,
      source,
      scope,
      projectCwd,
      agentDirOverride,
      offline
    });
    const reload = await notifyAndReload(ctx, scope, "packages");
    ctx.sendJson(res, 200, { ...packages, ...reload });
    return true;
  }

  if (path === "/api/packages/remove" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const source = typeof body.source === "string" ? body.source : "";
    const packages = await removePiPackage({
      piBin: ctx.piBin,
      source,
      scope,
      projectCwd,
      agentDirOverride
    });
    const reload = await notifyAndReload(ctx, scope, "packages");
    ctx.sendJson(res, 200, { ...packages, ...reload });
    return true;
  }

  if (path === "/api/packages/update" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const source = typeof body.source === "string" ? body.source : undefined;
    const packages = await updatePiPackages({
      piBin: ctx.piBin,
      source,
      projectCwd,
      agentDirOverride,
      offline
    });
    const reload = await notifyAndReload(ctx, "global", "packages");
    ctx.sendJson(res, 200, { ...packages, ...reload });
    return true;
  }

  if (path === "/api/packages/filters" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const source = typeof body.source === "string" ? body.source : "";
    const packages = updatePackageFilters({
      source,
      scope,
      projectCwd,
      agentDirOverride,
      filters: body.filters as Record<string, string[] | undefined> | undefined,
      builtinEnabled: typeof body.builtinEnabled === "boolean" ? body.builtinEnabled : undefined
    });
    const reload = await notifyAndReload(ctx, scope, "packages");
    ctx.sendJson(res, 200, { ...packages, ...reload });
    return true;
  }

  if (path === "/api/packages/registry" && method === "GET") {
    const query = url.searchParams.get("q") || "";
    const page = Number(url.searchParams.get("page") || "0");
    ctx.sendJson(res, 200, await searchPiPackageRegistry({ query, page, offline }));
    return true;
  }

  // 6. Universal MCP Control Center & Importer
  if (path === "/api/mcp/servers" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listMcpServersOverview(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/mcp/servers" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const name = typeof body.name === "string" ? body.name : "";
    const config = (body.config && typeof body.config === "object" && !Array.isArray(body.config) ? body.config : {}) as Record<string, unknown>;
    const resUpsert = upsertMcpServer({
      scope,
      projectCwd,
      agentDirOverride,
      name,
      config,
      piBin: ctx.piBin,
      piVersion: ctx.piVersion,
      allowWarnings: Boolean(body.allowWarnings)
    });
    const reload = await notifyAndReload(ctx, scope, "mcp");
    ctx.sendJson(res, 200, { ...resUpsert.payload, trustRequired: resUpsert.trustRequired, ...reload });
    return true;
  }

  if (path === "/api/mcp/servers" && method === "DELETE") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const name = typeof body.name === "string" ? body.name : "";
    const payload = deleteMcpServer({ scope, projectCwd, agentDirOverride, name });
    const reload = await notifyAndReload(ctx, scope, "mcp");
    ctx.sendJson(res, 200, { ...payload, ...reload });
    return true;
  }

  if (path === "/api/mcp/settings" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const value = typeof body.autoEnableCodemode === "boolean" ? body.autoEnableCodemode : null;
    const payload = setMcpAutoEnableCodemode({ scope, projectCwd, agentDirOverride, value });
    const reload = await notifyAndReload(ctx, scope, "mcp");
    ctx.sendJson(res, 200, { ...payload, ...reload });
    return true;
  }

  const mcpTestMatch = /^\/api\/mcp\/servers\/([^/]+)\/test$/.exec(path);
  if (mcpTestMatch && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const result = await testSingleMcpServer({
      piBin: ctx.piBin,
      name: decodeURIComponent(mcpTestMatch[1]!),
      scope,
      projectCwd,
      agentDirOverride,
      offline
    });
    ctx.sendJson(res, 200, result);
    return true;
  }

  const mcpLoginMatch = /^\/api\/mcp\/servers\/([^/]+)\/login$/.exec(path);
  if (mcpLoginMatch && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const flow = ctx.mcpAuthFlows.startLogin(decodeURIComponent(mcpLoginMatch[1]!), scope, projectCwd);
    ctx.sendJson(res, 200, flow);
    return true;
  }

  const mcpLogoutMatch = /^\/api\/mcp\/servers\/([^/]+)\/logout$/.exec(path);
  if (mcpLogoutMatch && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    await ctx.mcpAuthFlows.logout(decodeURIComponent(mcpLogoutMatch[1]!), scope, projectCwd);
    ctx.sendJson(res, 200, { ok: true });
    return true;
  }

  const mcpFlowPollMatch = /^\/api\/mcp\/login\/([^/]+)$/.exec(path);
  if (mcpFlowPollMatch && method === "GET") {
    const flow = ctx.mcpAuthFlows.getFlow(decodeURIComponent(mcpFlowPollMatch[1]!));
    if (!flow) {
      ctx.sendJson(res, 404, { error: "登录流程不存在" });
      return true;
    }
    ctx.sendJson(res, 200, flow);
    return true;
  }

  const mcpFlowInputMatch = /^\/api\/mcp\/login\/([^/]+)\/input$/.exec(path);
  if (mcpFlowInputMatch && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const flow = ctx.mcpAuthFlows.submitInput(decodeURIComponent(mcpFlowInputMatch[1]!), String(body.value ?? ""));
    ctx.sendJson(res, 200, flow);
    return true;
  }

  const mcpFlowCancelMatch = /^\/api\/mcp\/login\/([^/]+)\/cancel$/.exec(path);
  if (mcpFlowCancelMatch && method === "POST") {
    ctx.mcpAuthFlows.cancelFlow(decodeURIComponent(mcpFlowCancelMatch[1]!));
    ctx.sendJson(res, 200, { ok: true });
    return true;
  }

  if (path === "/api/mcp/log" && method === "GET") {
    ctx.sendJson(res, 200, readMcpLogTail(agentDirOverride));
    return true;
  }

  if (path === "/api/mcp/import/scan" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, scanExternalMcpConfigs({ agentDirOverride, projectCwd }));
    return true;
  }

  if (path === "/api/mcp/import/apply" && method === "POST") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const items = (Array.isArray(body.items) ? body.items : []) as McpImportApplyItem[];
    const resImport = applyMcpImport({ scope, projectCwd, agentDirOverride, items });
    const reload = await notifyAndReload(ctx, scope, "mcp");
    ctx.sendJson(res, 200, { ...resImport, ...reload });
    return true;
  }

  // 7. Skills & Prompt Templates
  if (path === "/api/skills" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listSkillsOverview(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/skills" && (method === "POST" || method === "PUT")) {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const resSkill = upsertSkill({
      scope,
      dirName: String(body.dirName ?? ""),
      name: String(body.name ?? ""),
      description: String(body.description ?? ""),
      disableModelInvocation: Boolean(body.disableModelInvocation),
      body: String(body.body ?? ""),
      rawMarkdown: typeof body.rawMarkdown === "string" ? body.rawMarkdown : undefined,
      agentDirOverride,
      projectCwd
    });
    const reload = await notifyAndReload(ctx, scope, "skills");
    ctx.sendJson(res, 200, { ...resSkill.skills, trustRequired: resSkill.trustRequired, ...reload });
    return true;
  }

  if (path === "/api/skills" && method === "DELETE") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const skills = deleteSkill({
      scope,
      dirName: String(body.dirName ?? ""),
      agentDirOverride,
      projectCwd
    });
    const reload = await notifyAndReload(ctx, scope, "skills");
    ctx.sendJson(res, 200, { ...skills, ...reload });
    return true;
  }

  if (path === "/api/prompts" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listPromptsOverview(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/prompts" && (method === "POST" || method === "PUT")) {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const resPrompt = upsertPromptTemplate({
      scope,
      fileName: String(body.fileName ?? ""),
      description: String(body.description ?? ""),
      argumentHint: typeof body.argumentHint === "string" ? body.argumentHint : undefined,
      body: String(body.body ?? ""),
      agentDirOverride,
      projectCwd
    });
    const reload = await notifyAndReload(ctx, scope, "prompts");
    ctx.sendJson(res, 200, { ...resPrompt.prompts, trustRequired: resPrompt.trustRequired, ...reload });
    return true;
  }

  if (path === "/api/prompts" && method === "DELETE") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const prompts = deletePromptTemplate({
      scope,
      fileName: String(body.fileName ?? ""),
      agentDirOverride,
      projectCwd
    });
    const reload = await notifyAndReload(ctx, scope, "prompts");
    ctx.sendJson(res, 200, { ...prompts, ...reload });
    return true;
  }

  // 8. Keybindings & Themes
  if (path === "/api/config/keybindings" && method === "GET") {
    ctx.sendJson(res, 200, readKeybindingsConfig({ agentDirOverride, piBin: ctx.piBin, piVersion: ctx.piVersion }));
    return true;
  }

  if (path === "/api/config/keybindings" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const bindings = (body.bindings && typeof body.bindings === "object" && !Array.isArray(body.bindings)
      ? body.bindings
      : {}) as Record<string, string | string[]>;
    const payload = writeKeybindingsConfig({
      agentDirOverride,
      bindings,
      piBin: ctx.piBin,
      piVersion: ctx.piVersion,
      allowWarnings: Boolean(body.allowWarnings)
    });
    ctx.markInternalWrite?.("keybindings");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope: "global",
      resource: "keybindings",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    ctx.sendJson(res, 200, payload);
    return true;
  }

  if (path === "/api/config/themes" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listThemesOverview(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/config/themes" && (method === "POST" || method === "PUT")) {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const resTheme = upsertThemeConfig({
      scope,
      name: String(body.name ?? ""),
      rawText: String(body.rawText ?? "{}"),
      agentDirOverride,
      projectCwd,
      piBin: ctx.piBin,
      piVersion: ctx.piVersion,
      allowWarnings: Boolean(body.allowWarnings)
    });
    ctx.markInternalWrite?.("themes");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope,
      resource: "themes",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    ctx.sendJson(res, 200, { ...resTheme.themes, trustRequired: resTheme.trustRequired });
    return true;
  }

  if (path === "/api/config/themes" && method === "DELETE") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const themes = deleteThemeConfig({
      scope,
      name: String(body.name ?? ""),
      agentDirOverride,
      projectCwd
    });
    ctx.markInternalWrite?.("themes");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope,
      resource: "themes",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    ctx.sendJson(res, 200, themes);
    return true;
  }

  // 9. Multi-Agent Role Presets
  if (path === "/api/config/agents" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, listAgentRoles(agentDirOverride, projectCwd));
    return true;
  }

  if (path === "/api/config/agents" && (method === "POST" || method === "PUT")) {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const roles = upsertAgentRole({
      scope,
      name: String(body.name ?? ""),
      description: String(body.description ?? ""),
      model: typeof body.model === "string" ? body.model : undefined,
      thinking: typeof body.thinking === "string" ? (body.thinking as ThinkingLevel | "") : undefined,
      tools: Array.isArray(body.tools) ? body.tools.map(String) : undefined,
      body: String(body.body ?? ""),
      agentDirOverride,
      projectCwd
    });
    const reload = await notifyAndReload(ctx, scope, "agents");
    ctx.sendJson(res, 200, { ...roles, ...reload });
    return true;
  }

  if (path === "/api/config/agents" && method === "DELETE") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const roles = deleteAgentRole({
      scope,
      name: String(body.name ?? ""),
      agentDirOverride,
      projectCwd
    });
    const reload = await notifyAndReload(ctx, scope, "agents");
    ctx.sendJson(res, 200, { ...roles, ...reload });
    return true;
  }

  // 10. Deterministic Lifecycle Hooks
  if (path === "/api/config/hooks" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, readHooksOverview({ agentDirOverride, cwd: projectCwd }));
    return true;
  }

  if (path === "/api/config/hooks" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const scope = parseScope(body.scope);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const overview = saveHooksConfig({
      scope,
      agentDirOverride,
      cwd: projectCwd,
      document: body.document ?? { hooks: body.hooks ?? {} }
    });
    ctx.markInternalWrite?.("hooks");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope,
      resource: "hooks",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    ctx.sendJson(res, 200, overview);
    return true;
  }

  // 11. LSP Code Intelligence
  if (path === "/api/config/lsp" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    ctx.sendJson(res, 200, ctx.runtimes.lspManager.getOverview(projectCwd));
    return true;
  }

  if (path === "/api/config/lsp" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const saved = saveLspSettings(
      {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.postEditDiagnostics === "boolean"
          ? { postEditDiagnostics: body.postEditDiagnostics }
          : {}),
        ...(body.customServers && typeof body.customServers === "object"
          ? { customServers: body.customServers as Record<string, import("../shared/types.js").LspCustomServerConfig> }
          : {})
      },
      agentDirOverride
    );
    if (!saved.enabled) {
      await ctx.runtimes.lspManager.stopAllDrivers();
    }
    ctx.markInternalWrite?.("lsp");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope: "global",
      resource: "lsp",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    ctx.sendJson(res, 200, ctx.runtimes.lspManager.getOverview(projectCwd));
    return true;
  }

  // 12. OS-Level Kernel Sandbox & Egress Domain Allowlist
  if (path === "/api/config/sandbox" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    const trusted = projectCwd
      ? inspectProjectTrust(projectCwd, agentDirOverride).status === "saved_approved" ||
        inspectProjectTrust(projectCwd, agentDirOverride).status === "global_always"
      : undefined;
    ctx.sendJson(res, 200, ctx.runtimes.osSandbox.getOverview(projectCwd, trusted));
    return true;
  }

  if (path === "/api/config/sandbox" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    saveOsSandboxSettings(
      {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.networkMode === "string"
          ? { networkMode: body.networkMode as import("../shared/types.js").OsSandboxNetworkMode }
          : {}),
        ...(Array.isArray(body.allowedDomains) ? { allowedDomains: body.allowedDomains.map(String) } : {}),
        ...(Array.isArray(body.extraWritablePaths) ? { extraWritablePaths: body.extraWritablePaths.map(String) } : {}),
        ...(typeof body.sandboxInFullMode === "boolean" ? { sandboxInFullMode: body.sandboxInFullMode } : {})
      },
      agentDirOverride
    );
    ctx.runtimes.broadcastOsSandboxState();
    ctx.markInternalWrite?.("sandbox");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope: "global",
      resource: "sandbox",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    const trusted = projectCwd
      ? inspectProjectTrust(projectCwd, agentDirOverride).status === "saved_approved" ||
        inspectProjectTrust(projectCwd, agentDirOverride).status === "global_always"
      : undefined;
    ctx.sendJson(res, 200, ctx.runtimes.osSandbox.getOverview(projectCwd, trusted));
    return true;
  }

  // 13. Incremental Repo Map & Codebase Intelligence
  if (path === "/api/config/codebase-intel" && method === "GET") {
    const projectCwd = resolveProjectCwd(ctx.runtimes, url.searchParams.get("projectId"));
    const rebuild = url.searchParams.get("rebuild") === "1";
    const settings = readCodebaseIntelSettings(agentDirOverride);
    const status = projectCwd
      ? await ctx.runtimes.repoMapIndex.getStatus(projectCwd, agentDirOverride, rebuild)
      : null;
    ctx.sendJson(res, 200, { settings, status });
    return true;
  }

  if (path === "/api/config/codebase-intel" && method === "PUT") {
    const body = await ctx.readJsonBody(req);
    const projectCwd = resolveProjectCwd(ctx.runtimes, body.projectId);
    const saved = saveCodebaseIntelSettings(
      {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.defaultMaxTokens === "number" ? { defaultMaxTokens: body.defaultMaxTokens } : {})
      },
      agentDirOverride
    );
    ctx.markInternalWrite?.("codebase-intel");
    ctx.wsServer.broadcast({
      type: "config_updated",
      scope: "global",
      resource: "codebase-intel",
      reloaded: 0,
      deferred: 0,
      source: "ui",
      revision: ctx.nextConfigRevision?.()
    });
    const status = projectCwd
      ? await ctx.runtimes.repoMapIndex.getStatus(projectCwd, agentDirOverride, false)
      : null;
    ctx.sendJson(res, 200, { settings: saved, status });
    return true;
  }

  return false;
}
