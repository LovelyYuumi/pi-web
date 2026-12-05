import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  ConfigOrigin,
  ConfigScope,
  DualScopeSettingsPayload,
  ProjectTrustNotice,
  RawConfigPayload
} from "../shared/types.js";
import {
  containsRedactedSentinel,
  redactConfigForBrowser,
  redactPreviewText,
  rehydrateRedactedSecrets
} from "./config-redaction.js";
import { inspectProjectTrust, resolveAgentDir } from "./discovery.js";
import { assertNoSymlinkEscape, isSymlinkPath } from "./path-guard.js";
import { isSchemaKind, type PiSchemaKind, resolvePiSchema, validatePiConfigDocument } from "./schema-validator.js";
import { withFileLock } from "./settings-lock.js";
import { readJsonObjectForWrite } from "./settings-store.js";

const DEEP_MERGE_SETTING_OBJECTS = new Set([
  "compaction",
  "branchSummary",
  "retry",
  "codemode",
  "terminal",
  "images",
  "markdown",
  "notices",
  "warnings",
  "modelThinkingLevels",
  "thinkingBudgets"
]);

const GLOBAL_ONLY_SETTINGS_KEYS = new Set([
  "defaultProjectTrust",
  "sessionDir",
  "cacheWarming",
  "npmCommand",
  "selfUpdateCommand",
  "enableAnalytics",
  "trackingId",
  "deviceId",
  "lastChangelogVersion",
  "extensionChangelogVersions"
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function readJsonSafe(filePath: string, allowedRoot: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    assertNoSymlinkEscape(filePath, allowedRoot);
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function getSettingsFilePath(scope: ConfigScope, agentDir: string, projectCwd?: string): string {
  if (scope === "project") {
    if (!projectCwd) throw new Error("项目作用域需要指定已打开的项目目录");
    return join(resolve(projectCwd), ".pi", "settings.json");
  }
  return join(agentDir, "settings.json");
}

function computeEffectiveSettings(
  globalDoc: Record<string, unknown>,
  projectDoc: Record<string, unknown>,
  trustNotice?: ProjectTrustNotice
): { effective: Record<string, unknown>; sourceMap: Record<string, ConfigOrigin> } {
  const effective: Record<string, unknown> = {};
  const sourceMap: Record<string, ConfigOrigin> = {};
  const projectApplied = !trustNotice || !trustNotice.hasProtectedResources || trustNotice.status === "saved_approved" || trustNotice.status === "global_always";

  const keys = new Set([...Object.keys(globalDoc), ...Object.keys(projectDoc)]);
  for (const key of keys) {
    if (key === "$schema") continue;
    const hasGlobal = Object.hasOwn(globalDoc, key) && globalDoc[key] !== undefined;
    const hasProject =
      projectApplied &&
      !GLOBAL_ONLY_SETTINGS_KEYS.has(key) &&
      Object.hasOwn(projectDoc, key) &&
      projectDoc[key] !== undefined;

    if (hasProject && hasGlobal && DEEP_MERGE_SETTING_OBJECTS.has(key) && isPlainObject(globalDoc[key]) && isPlainObject(projectDoc[key])) {
      effective[key] = { ...(globalDoc[key] as Record<string, unknown>), ...(projectDoc[key] as Record<string, unknown>) };
      sourceMap[key] = "project";
    } else if (hasProject) {
      effective[key] = projectDoc[key];
      sourceMap[key] = "project";
    } else if (hasGlobal) {
      effective[key] = globalDoc[key];
      sourceMap[key] = "global";
    } else {
      sourceMap[key] = "default";
    }
  }
  return { effective, sourceMap };
}

export function readDualScopeSettings(opts: {
  agentDirOverride?: string;
  projectCwd?: string;
  piBin?: string;
  piVersion?: string;
}): DualScopeSettingsPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const globalPath = getSettingsFilePath("global", agentDir);
  const globalDoc = readJsonSafe(globalPath, agentDir);
  const projectPath = opts.projectCwd ? getSettingsFilePath("project", agentDir, opts.projectCwd) : undefined;
  const projectDoc = projectPath && opts.projectCwd ? readJsonSafe(projectPath, resolve(opts.projectCwd)) : {};
  const trustStatus = opts.projectCwd ? inspectProjectTrust(opts.projectCwd, agentDir) : undefined;
  const { effective, sourceMap } = computeEffectiveSettings(globalDoc, projectDoc, trustStatus);
  const schema = resolvePiSchema("settings", opts.piBin, opts.piVersion);

  return {
    agentDir,
    projectCwd: opts.projectCwd,
    globalPath,
    projectPath,
    global: globalDoc,
    project: projectDoc,
    effective,
    sourceMap,
    trustStatus,
    schemaInfo: {
      source: schema.source,
      schemaVersion: schema.schemaVersion,
      connectedPiVersion: opts.piVersion
    }
  };
}

export function patchScopedSettings(opts: {
  scope: ConfigScope;
  agentDirOverride?: string;
  projectCwd?: string;
  patch: Record<string, unknown>;
  resetKeys?: string[];
  piBin?: string;
  piVersion?: string;
}): { payload: DualScopeSettingsPayload; trustRequired: boolean } {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const targetPath = getSettingsFilePath(opts.scope, agentDir, opts.projectCwd);
  const scopeRoot = opts.scope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir;
  assertNoSymlinkEscape(targetPath, scopeRoot);
  const targetDir = dirname(targetPath);
  if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  withFileLock(targetPath, () => {
    const current = readJsonObjectForWrite(targetPath, opts.scope === "project" ? ".pi/settings.json" : "settings.json");
    const next: Record<string, unknown> = { ...current };
    const touched = new Set<string>();

    if (Array.isArray(opts.resetKeys)) {
      for (const key of opts.resetKeys) {
        if (typeof key === "string" && key.trim()) {
          delete next[key];
        }
      }
    }

    for (const [key, val] of Object.entries(opts.patch)) {
      if (key === "$schema") continue;
      if (opts.scope === "project" && GLOBAL_ONLY_SETTINGS_KEYS.has(key)) {
        throw new Error(`设置项 ${key} 仅支持在全局 settings.json 中配置`);
      }
      touched.add(key);
      if (val === null || val === undefined) {
        delete next[key];
      } else if (DEEP_MERGE_SETTING_OBJECTS.has(key) && isPlainObject(val)) {
        const merged: Record<string, unknown> = isPlainObject(next[key]) ? { ...(next[key] as Record<string, unknown>) } : {};
        for (const [subKey, subVal] of Object.entries(val)) {
          if (subVal === null || subVal === undefined) delete merged[subKey];
          else merged[subKey] = subVal;
        }
        if (Object.keys(merged).length > 0) next[key] = merged;
        else delete next[key];
      } else {
        next[key] = val;
      }
    }

    const validation = validatePiConfigDocument({
      file: "settings",
      doc: next,
      mode: "patch",
      touchedTopKeys: touched,
      piBin: opts.piBin,
      piVersion: opts.piVersion,
      scope: opts.scope
    });
    if (!validation.valid) {
      const first = validation.errors[0]!;
      throw new Error(`${first.path || "settings"}: ${first.message}`);
    }

    writeAtomicSecure(targetPath, `${JSON.stringify(next, null, 2)}\n`);
  });
  const payload = readDualScopeSettings({
    agentDirOverride: agentDir,
    projectCwd: opts.projectCwd,
    piBin: opts.piBin,
    piVersion: opts.piVersion
  });
  const trustRequired =
    opts.scope === "project" &&
    Boolean(payload.trustStatus?.hasProtectedResources) &&
    payload.trustStatus?.status !== "saved_approved" &&
    payload.trustStatus?.status !== "global_always";

  return { payload, trustRequired };
}

function resolveRawConfigTarget(opts: {
  file: string;
  scope: ConfigScope;
  agentDir: string;
  projectCwd?: string;
  themeName?: string;
}): { kind: PiSchemaKind; path: string; allowProject: boolean } {
  if (opts.file === "auth" || opts.file === "mcp-auth" || opts.file === "auth.json" || opts.file === "mcp-auth.json") {
    throw new Error("禁止通过源码接口读取或修改凭据文件 auth.json / mcp-auth.json");
  }
  if (!isSchemaKind(opts.file)) {
    throw new Error(`不支持的配置文件类型：${opts.file}`);
  }
  if (opts.file === "settings") {
    return { kind: "settings", path: getSettingsFilePath(opts.scope, opts.agentDir, opts.projectCwd), allowProject: true };
  }
  if (opts.file === "mcp") {
    const path =
      opts.scope === "project"
        ? (() => {
            if (!opts.projectCwd) throw new Error("项目作用域需要指定当前项目");
            return join(resolve(opts.projectCwd), ".pi", "mcp.json");
          })()
        : join(opts.agentDir, "mcp.json");
    return { kind: "mcp", path, allowProject: true };
  }
  if (opts.file === "models") {
    return { kind: "models", path: join(opts.agentDir, "models.json"), allowProject: false };
  }
  if (opts.file === "keybindings") {
    return { kind: "keybindings", path: join(opts.agentDir, "keybindings.json"), allowProject: false };
  }
  const cleanTheme = (opts.themeName || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cleanTheme)) {
    throw new Error("无效的主题名称（仅允许字母、数字、_ 和 -）");
  }
  const themePath =
    opts.scope === "project"
      ? (() => {
          if (!opts.projectCwd) throw new Error("项目作用域需要指定当前项目");
          return join(resolve(opts.projectCwd), ".pi", "themes", `${cleanTheme}.json`);
        })()
      : join(opts.agentDir, "themes", `${cleanTheme}.json`);
  return { kind: "theme", path: themePath, allowProject: true };
}

function rawConfigRevision(path: string): string {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":") : "missing";
}

export class RawConfigConflictError extends Error {}

export function readRawConfig(opts: {
  file: string;
  scope: ConfigScope;
  agentDirOverride?: string;
  projectCwd?: string;
  themeName?: string;
  piBin?: string;
  piVersion?: string;
}): RawConfigPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const target = resolveRawConfigTarget({
    file: opts.file,
    scope: opts.scope,
    agentDir,
    projectCwd: opts.projectCwd,
    themeName: opts.themeName
  });
  const effectiveScope: ConfigScope = target.allowProject ? opts.scope : "global";
  const scopeRoot = effectiveScope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir;
  assertNoSymlinkEscape(target.path, scopeRoot);
  const schema = resolvePiSchema(target.kind, opts.piBin, opts.piVersion);
  const revision = rawConfigRevision(target.path);
  const exists = revision !== "missing";
  if (exists && isSymlinkPath(target.path)) {
    throw new Error("拒绝通过符号链接读取受限配置");
  }
  let doc: Record<string, unknown> = {};
  let parseError: string | undefined;
  if (exists) {
    try {
      doc = readJsonObjectForWrite(target.path, target.kind);
    } catch (err) {
      parseError = err instanceof Error ? err.message : "JSON 解析失败";
    }
  }
  const browserDoc =
    target.kind === "models" || target.kind === "mcp" ? redactConfigForBrowser(target.kind, doc) : doc;
  const rawText =
    exists && parseError
      ? target.kind === "models" || target.kind === "mcp"
        ? redactPreviewText(readFileSync(target.path, "utf8"))
        : readFileSync(target.path, "utf8")
      : `${JSON.stringify(browserDoc, null, 2)}\n`;
  const validation = parseError
    ? { valid: false, errors: [{ path: "", message: parseError, code: "json_parse", severity: "error" as const }], warnings: [] }
    : validatePiConfigDocument({
        file: target.kind,
        doc,
        mode: "full",
        piBin: opts.piBin,
        piVersion: opts.piVersion,
        scope: effectiveScope
      });

  return {
    file: target.kind,
    scope: effectiveScope,
    path: target.path,
    exists,
    revision,
    rawText,
    redacted: target.kind === "models" || target.kind === "mcp",
    schemaSource: schema.source,
    schemaVersion: schema.schemaVersion,
    connectedPiVersion: opts.piVersion,
    errors: validation.errors,
    warnings: validation.warnings
  };
}

export function writeRawConfig(opts: {
  file: string;
  scope: ConfigScope;
  agentDirOverride?: string;
  projectCwd?: string;
  themeName?: string;
  rawText: string;
  expectedRevision?: string;
  allowWarnings?: boolean;
  piBin?: string;
  piVersion?: string;
}): { saved: boolean; payload: RawConfigPayload; trustRequired: boolean } {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const target = resolveRawConfigTarget({
    file: opts.file,
    scope: opts.scope,
    agentDir,
    projectCwd: opts.projectCwd,
    themeName: opts.themeName
  });
  const effectiveScope: ConfigScope = target.allowProject ? opts.scope : "global";
  const scopeRoot = effectiveScope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir;
  assertNoSymlinkEscape(target.path, scopeRoot);
  const assertRevision = (revision: string) => {
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== revision) {
      throw new RawConfigConflictError("配置文件已在磁盘上更新。请保留草稿，重新读取后合并更改。");
    }
  };
  const revision = rawConfigRevision(target.path);
  assertRevision(revision);

  let parsed: unknown;
  try {
    parsed = JSON.parse(opts.rawText.replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`JSON 语法错误：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error("配置根节点必须是 JSON 对象");
  }

  let toSave = { ...parsed };
  if (target.kind === "mcp" && !toSave.$schema) {
    toSave.$schema = "https://pi.dev/schemas/mcp.schema.json";
  } else if (target.kind === "models" && !toSave.$schema) {
    toSave.$schema = "https://pi.dev/schemas/models.schema.json";
  }

  if (target.kind === "models" || target.kind === "mcp") {
    let diskParsedOk = true;
    let existingDisk: Record<string, unknown> = {};
    if (existsSync(target.path)) {
      try {
        existingDisk = readJsonObjectForWrite(target.path, target.kind);
      } catch {
        diskParsedOk = false;
      }
    }
    toSave = rehydrateRedactedSecrets(target.kind, toSave, existingDisk);
    if (!diskParsedOk && containsRedactedSentinel(toSave)) {
      throw new Error(
        "磁盘配置文件存在 JSON 语法错误，无法自动回填 __PI_STUDIO_REDACTED__；请将占位符替换为真实凭据或 ${ENV_VAR} 后再保存。"
      );
    }
  }

  const validation = validatePiConfigDocument({
    file: target.kind,
    doc: toSave,
    mode: "full",
    piBin: opts.piBin,
    piVersion: opts.piVersion,
    scope: effectiveScope
  });
  const schema = resolvePiSchema(target.kind, opts.piBin, opts.piVersion);

  if (!validation.valid || (validation.warnings.length > 0 && !opts.allowWarnings)) {
    const previewDoc =
      target.kind === "models" || target.kind === "mcp" ? redactConfigForBrowser(target.kind, toSave) : toSave;
    return {
      saved: false,
      trustRequired: false,
      payload: {
        file: target.kind,
        scope: effectiveScope,
        path: target.path,
        exists: revision !== "missing",
        revision,
        rawText: `${JSON.stringify(previewDoc, null, 2)}\n`,
        redacted: target.kind === "models" || target.kind === "mcp",
        schemaSource: schema.source,
        schemaVersion: schema.schemaVersion,
        connectedPiVersion: opts.piVersion,
        errors: validation.errors,
        warnings: validation.warnings
      }
    };
  }

  const parentDir = dirname(target.path);
  if (!existsSync(parentDir)) mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  assertNoSymlinkEscape(target.path, scopeRoot);
  withFileLock(target.path, () => {
    assertRevision(rawConfigRevision(target.path));
    writeAtomicSecure(target.path, `${JSON.stringify(toSave, null, 2)}\n`);
  });

  const trust =
    effectiveScope === "project" && opts.projectCwd ? inspectProjectTrust(opts.projectCwd, agentDir) : undefined;
  const trustRequired =
    effectiveScope === "project" &&
    Boolean(trust?.hasProtectedResources) &&
    trust?.status !== "saved_approved" &&
    trust?.status !== "global_always";

  return {
    saved: true,
    trustRequired,
    payload: readRawConfig({
      file: target.kind,
      scope: effectiveScope,
      agentDirOverride: agentDir,
      projectCwd: opts.projectCwd,
      themeName: opts.themeName,
      piBin: opts.piBin,
      piVersion: opts.piVersion
    })
  };
}
