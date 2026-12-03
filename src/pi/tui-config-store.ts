import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isPathInsideDir } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  ConfigScope,
  KeybindingActionSchema,
  KeybindingsPayload,
  ThemeSummary,
  ThemesOverviewPayload
} from "../shared/types.js";
import { inspectProjectTrust, resolveAgentDir } from "./discovery.js";
import { assertNoSymlinkEscape } from "./path-guard.js";
import { resolvePiSchema, validatePiConfigDocument } from "./schema-validator.js";
import { withFileLock } from "./settings-lock.js";
import { readJsonObjectForWrite } from "./settings-store.js";

const VALID_THEME_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function readKeybindingsConfig(opts: {
  agentDirOverride?: string;
  piBin?: string;
  piVersion?: string;
}): KeybindingsPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const path = join(agentDir, "keybindings.json");
  if (existsSync(path)) assertNoSymlinkEscape(path, agentDir);
  const doc = existsSync(path) ? readJsonObjectForWrite(path, "keybindings.json") : {};
  const schemaRes = resolvePiSchema("keybindings", opts.piBin, opts.piVersion);
  const props = (schemaRes.schema.properties || {}) as Record<string, { description?: string; default?: unknown }>;

  const actions: KeybindingActionSchema[] = [];
  for (const [id, spec] of Object.entries(props)) {
    if (id === "$schema") continue;
    actions.push({
      id,
      description: typeof spec?.description === "string" ? spec.description : "",
      defaultKeys: Array.isArray(spec?.default)
        ? spec.default.filter((x): x is string => typeof x === "string")
        : typeof spec?.default === "string"
          ? [spec.default]
          : undefined
    });
  }

  const bindings: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === "$schema") continue;
    if (typeof v === "string") bindings[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) bindings[k] = v;
  }

  return {
    agentDir,
    path,
    schemaSource: schemaRes.source,
    schemaVersion: schemaRes.schemaVersion,
    actions,
    bindings
  };
}

export function writeKeybindingsConfig(opts: {
  agentDirOverride?: string;
  bindings: Record<string, string | string[]>;
  piBin?: string;
  piVersion?: string;
  allowWarnings?: boolean;
}): KeybindingsPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const path = join(agentDir, "keybindings.json");
  assertNoSymlinkEscape(path, agentDir);
  withFileLock(path, () => {
    const disk = existsSync(path) ? readJsonObjectForWrite(path, "keybindings.json") : {};
    const doc: Record<string, unknown> = {
      ...disk,
      $schema: typeof disk.$schema === "string" ? disk.$schema : "https://pi.dev/schemas/keybindings.schema.json"
    };
    const touched = new Set<string>();
    for (const [k, v] of Object.entries(opts.bindings)) {
      if (k === "$schema") continue;
      touched.add(k);
      if (typeof v === "string") {
        if (v.trim()) doc[k] = v.trim();
        else delete doc[k];
      } else if (Array.isArray(v)) {
        const clean = v.map((x) => x.trim()).filter(Boolean);
        if (clean.length > 0) doc[k] = clean;
        else delete doc[k];
      }
    }
    const validation = validatePiConfigDocument({
      file: "keybindings",
      doc,
      mode: "patch",
      touchedTopKeys: touched,
      piBin: opts.piBin,
      piVersion: opts.piVersion
    });
    if (!validation.valid) {
      throw new Error(`${validation.errors[0]!.path || "keybindings"}: ${validation.errors[0]!.message}`);
    }
    if (!existsSync(agentDir)) mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    writeAtomicSecure(path, `${JSON.stringify(doc, null, 2)}\n`);
  });
  return readKeybindingsConfig(opts);
}

function themesDirForScope(scope: ConfigScope, agentDir: string, projectCwd?: string): string {
  if (scope === "project") {
    if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
    return join(resolve(projectCwd), ".pi", "themes");
  }
  return join(agentDir, "themes");
}

function themeFilePath(scope: ConfigScope, name: string, agentDir: string, projectCwd?: string): string {
  const clean = name.trim().replace(/\.json$/i, "");
  if (!VALID_THEME_NAME_RE.test(clean)) {
    throw new Error("主题名称仅允许字母、数字、_ 和 -");
  }
  const scopeRoot = scope === "project" ? (() => {
    if (!projectCwd) throw new Error("项目作用域需要指定当前项目");
    return resolve(projectCwd);
  })() : agentDir;
  const dir = themesDirForScope(scope, agentDir, projectCwd);
  const full = join(dir, `${clean}.json`);
  assertNoSymlinkEscape(full, scopeRoot);
  return full;
}

export function listThemesOverview(agentDirOverride?: string, projectCwd?: string): ThemesOverviewPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const themes: ThemeSummary[] = [];

  const scan = (scope: ConfigScope) => {
    const dir = themesDirForScope(scope, agentDir, projectCwd);
    if (!existsSync(dir)) return;
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of items) {
      if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".json")) continue;
      const full = join(dir, entry.name);
      try {
        assertNoSymlinkEscape(full, scope === "project" && projectCwd ? resolve(projectCwd) : agentDir);
      } catch {
        continue;
      }
      try {
        const parsed = JSON.parse(readFileSync(full, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
        const id = basename(entry.name, ".json");
        themes.push({
          id,
          name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : id,
          appearance: typeof parsed.appearance === "string" ? parsed.appearance : undefined,
          scope,
          path: full,
          trustGated: scope === "project",
          rawText: `${JSON.stringify(parsed, null, 2)}\n`
        });
      } catch {
        // surface unreadable files without crashing list
        const id = basename(entry.name, ".json");
        themes.push({ id, name: id, scope, path: full, trustGated: scope === "project", rawText: readFileSync(full, "utf8") });
      }
    }
  };

  scan("global");
  if (projectCwd) scan("project");
  const trustStatus = projectCwd ? inspectProjectTrust(projectCwd, agentDir) : undefined;
  return { agentDir, projectCwd, themes, trustStatus };
}

export function upsertThemeConfig(opts: {
  scope: ConfigScope;
  name: string;
  rawText: string;
  agentDirOverride?: string;
  projectCwd?: string;
  piBin?: string;
  piVersion?: string;
  allowWarnings?: boolean;
}): { themes: ThemesOverviewPayload; trustRequired: boolean } {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const fullPath = themeFilePath(opts.scope, opts.name, agentDir, opts.projectCwd);
  let parsed: unknown;
  try {
    parsed = JSON.parse(opts.rawText.replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`主题 JSON 语法错误：${err instanceof Error ? err.message : String(err)}`);
  }
  const validation = validatePiConfigDocument({
    file: "theme",
    doc: parsed,
    mode: "full",
    scope: opts.scope,
    piBin: opts.piBin,
    piVersion: opts.piVersion
  });
  if (!validation.valid) {
    throw new Error(`${validation.errors[0]!.path || "theme"}: ${validation.errors[0]!.message}`);
  }
  if (validation.warnings.length > 0 && !opts.allowWarnings) {
    throw new Error(`${validation.warnings[0]!.path}: ${validation.warnings[0]!.message}`);
  }
  const dir = dirname(fullPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const scopeRoot = opts.scope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir;
  if (!isPathInsideDir(realpathSync(scopeRoot), realpathSync(dir))) {
    throw new Error("拒绝写入符号链接逃逸目录");
  }
  if (lstatSync(fullPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("拒绝写入符号链接目标文件");
  }
  writeAtomicSecure(fullPath, `${JSON.stringify(parsed, null, 2)}\n`);

  const themes = listThemesOverview(agentDir, opts.projectCwd);
  const trustRequired =
    opts.scope === "project" &&
    Boolean(themes.trustStatus?.hasProtectedResources) &&
    themes.trustStatus?.status !== "saved_approved" &&
    themes.trustStatus?.status !== "global_always";

  return { themes, trustRequired };
}

export function deleteThemeConfig(opts: {
  scope: ConfigScope;
  name: string;
  agentDirOverride?: string;
  projectCwd?: string;
}): ThemesOverviewPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const fullPath = themeFilePath(opts.scope, opts.name, agentDir, opts.projectCwd);
  if (existsSync(fullPath)) rmSync(fullPath, { force: true });
  return listThemesOverview(agentDir, opts.projectCwd);
}
