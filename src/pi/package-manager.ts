import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  BuiltinPackageStatus,
  ConfigScope,
  PackageEntryInfo,
  PackageResourceFilters,
  PackagesOverviewPayload
} from "../shared/types.js";
import { runPiCli, withPiCliLock } from "./cli-bridge.js";
import { resolveAgentDir } from "./discovery.js";
import { getSettingsFilePath } from "./config-store.js";
import { assertNoSymlinkEscape } from "./path-guard.js";
import { withFileLock } from "./settings-lock.js";
import { readJsonObjectForWrite } from "./settings-store.js";

export const BUILTIN_PACKAGES: ReadonlyArray<{ id: string; label: string; description: string }> = [
  { id: "builtin:mcp", label: "内置 MCP 支持", description: "启用 ~/.pi/agent/mcp.json 与 .pi/mcp.json 服务连接" },
  { id: "builtin:codemode", label: "Codemode 脚本编排", description: "通过脚本沙箱调用工具并控制上下文窗口占用" },
  { id: "builtin:tool-search", label: "工具按需检索 (tool_search)", description: "当配置大量 MCP/deferred 工具时按需加载定义" },
  { id: "builtin:llama.cpp", label: "llama.cpp 本地路由", description: "自动发现与加载本地 llama.cpp / Hugging Face 模型" }
];

type RawPackageDecl = string | ({ source: string } & Partial<PackageResourceFilters> & Record<string, unknown>);

function sourceIdentity(source: string): string {
  const s = source.trim();
  if (s.startsWith("builtin:")) return s.toLowerCase();
  if (s.startsWith("npm:")) {
    const rest = s.slice(4);
    const at = rest.lastIndexOf("@");
    const name = at > 0 ? rest.slice(0, at) : rest;
    return `npm:${name.toLowerCase()}`;
  }
  if (s.startsWith("git:") || s.startsWith("https://") || s.startsWith("http://") || s.startsWith("ssh://")) {
    const clean = s.replace(/^git:/, "").replace(/#.*$/, "").replace(/\.git$/, "");
    return `git:${clean.toLowerCase()}`;
  }
  return `local:${resolve(s).toLowerCase()}`;
}

function sourceKind(source: string): PackageEntryInfo["kind"] {
  if (source.startsWith("builtin:")) return "builtin";
  if (source.startsWith("npm:")) return "npm";
  if (source.startsWith("git:") || source.startsWith("https://") || source.startsWith("http://") || source.startsWith("ssh://")) {
    return "git";
  }
  return "local";
}

function extractFilters(raw: RawPackageDecl): PackageResourceFilters {
  if (typeof raw === "string") return {};
  const out: PackageResourceFilters = {};
  for (const key of ["extensions", "skills", "prompts", "themes"] as const) {
    if (Array.isArray(raw[key])) {
      out[key] = raw[key].filter((x): x is string => typeof x === "string");
    }
  }
  return out;
}

function resolveInstalledPackageDir(source: string, scope: ConfigScope, agentDir: string, projectCwd?: string): string | null {
  const kind = sourceKind(source);
  if (kind === "builtin") return null;
  if (kind === "local") {
    const base = scope === "project" && projectCwd ? resolve(projectCwd) : agentDir;
    const p = resolve(base, source);
    return existsSync(p) ? p : null;
  }
  if (kind === "npm") {
    const rest = source.slice(4);
    const at = rest.lastIndexOf("@");
    const pkgName = at > 0 ? rest.slice(0, at) : rest;
    const parts = pkgName.split("/");
    const candidates = [
      ...(scope === "project" && projectCwd ? [join(resolve(projectCwd), ".pi", "npm", "node_modules", ...parts)] : []),
      join(agentDir, "npm", "node_modules", ...parts)
    ];
    return candidates.find((c) => existsSync(c)) ?? null;
  }
  // Git clone cache under <agent-dir>/git/<host>/<owner>/<repo>
  const stripped = source.replace(/^git:/, "").replace(/^https?:\/\//, "").replace(/^ssh:\/\//, "").replace(/#.*$/, "").replace(/\.git$/, "");
  const segs = stripped.split(/[/:]+/).filter(Boolean);
  const candidates = [
    ...(scope === "project" && projectCwd ? [join(resolve(projectCwd), ".pi", "git", ...segs)] : []),
    join(agentDir, "git", ...segs)
  ];
  return candidates.find((c) => existsSync(c)) ?? null;
}

function scanDirRelativeFiles(rootDir: string, subDir: string, predicate: (rel: string) => boolean, limit = 40): string[] {
  const start = join(rootDir, subDir);
  if (!existsSync(start)) return [];
  const results: string[] = [];
  const walk = (dir: string, prefix: string) => {
    if (results.length >= limit) return;
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of items) {
      if (results.length >= limit) return;
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const rel = `${prefix}/${entry.name}`;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (subDir === "skills" && existsSync(join(full, "SKILL.md"))) {
          results.push(`${rel}/SKILL.md`);
        } else {
          walk(full, rel);
        }
      } else if (predicate(rel)) {
        results.push(rel);
      }
    }
  };
  walk(start, subDir);
  return results;
}

function discoverPackageResources(pkgDir: string | null): NonNullable<PackageEntryInfo["discoveredResources"]> {
  const empty = { extensions: [], skills: [], prompts: [], themes: [] };
  if (!pkgDir || !existsSync(pkgDir)) return empty;
  try {
    if (statSync(pkgDir).isFile()) {
      return { ...empty, extensions: [basename(pkgDir)] };
    }
  } catch {
    return empty;
  }

  const pkgJsonPath = join(pkgDir, "package.json");
  if (existsSync(pkgJsonPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
        pi?: Partial<Record<"extensions" | "skills" | "prompts" | "themes", unknown>>;
      };
      if (pkg.pi && typeof pkg.pi === "object") {
        const listOf = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
        const declared = {
          extensions: listOf(pkg.pi.extensions),
          skills: listOf(pkg.pi.skills),
          prompts: listOf(pkg.pi.prompts),
          themes: listOf(pkg.pi.themes)
        };
        if (
          declared.extensions.length ||
          declared.skills.length ||
          declared.prompts.length ||
          declared.themes.length
        ) {
          return declared;
        }
      }
    } catch {
      // fall through to conventional directories
    }
  }

  return {
    extensions: scanDirRelativeFiles(pkgDir, "extensions", (r) => /\.(?:ts|tsx|js|mjs|cjs)$/i.test(r)),
    skills: scanDirRelativeFiles(pkgDir, "skills", (r) => /(?:^|\/)SKILL\.md$/i.test(r) || r.endsWith(".md")),
    prompts: scanDirRelativeFiles(pkgDir, "prompts", (r) => r.endsWith(".md")),
    themes: scanDirRelativeFiles(pkgDir, "themes", (r) => r.endsWith(".json"))
  };
}

function readSettingsPackagesRaw(scope: ConfigScope, agentDir: string, projectCwd?: string): RawPackageDecl[] {
  const filePath = getSettingsFilePath(scope, agentDir, projectCwd);
  if (!existsSync(filePath)) return [];
  try {
    assertNoSymlinkEscape(filePath, scope === "project" && projectCwd ? resolve(projectCwd) : agentDir);
    const doc = readJsonObjectForWrite(filePath, scope === "project" ? ".pi/settings.json" : "settings.json");
    if (!Array.isArray(doc.packages)) return [];
    return doc.packages.filter(
      (item): item is RawPackageDecl =>
        typeof item === "string" || (typeof item === "object" && item !== null && typeof (item as { source?: unknown }).source === "string")
    );
  } catch {
    return [];
  }
}

function readSettingsExtensionsRaw(scope: ConfigScope, agentDir: string, projectCwd?: string): string[] {
  const filePath = getSettingsFilePath(scope, agentDir, projectCwd);
  if (!existsSync(filePath)) return [];
  try {
    assertNoSymlinkEscape(filePath, scope === "project" && projectCwd ? resolve(projectCwd) : agentDir);
    const doc = readJsonObjectForWrite(filePath, scope === "project" ? ".pi/settings.json" : "settings.json");
    if (!Array.isArray(doc.extensions)) return [];
    return doc.extensions.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

function resolveBuiltinFromExtensions(id: string, exts: string[]): { present: boolean; enabled: boolean } {
  let state: { present: boolean; enabled: boolean } = { present: false, enabled: true };
  for (const raw of exts) {
    const clean = raw.trim();
    if (clean === `-${id}` || clean === `!${id}`) state = { present: true, enabled: false };
    else if (clean === `+${id}` || clean === id) state = { present: true, enabled: true };
  }
  return state;
}

export function listPackagesOverview(agentDirOverride?: string, projectCwd?: string): PackagesOverviewPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const packages: PackageEntryInfo[] = [];

  const collectScope = (scope: ConfigScope) => {
    const rawList = readSettingsPackagesRaw(scope, agentDir, projectCwd);
    for (const raw of rawList) {
      const source = typeof raw === "string" ? raw : raw.source;
      const kind = sourceKind(source);
      if (kind === "builtin") continue;
      const installDir = resolveInstalledPackageDir(source, scope, agentDir, projectCwd);
      let version: string | undefined;
      if (installDir && existsSync(join(installDir, "package.json"))) {
        try {
          const parsed = JSON.parse(readFileSync(join(installDir, "package.json"), "utf8")) as { version?: unknown };
          if (typeof parsed.version === "string") version = parsed.version;
        } catch {
          // ignore
        }
      }
      packages.push({
        source,
        identity: sourceIdentity(source),
        scope,
        kind,
        installed: installDir !== null,
        installPath: installDir ?? undefined,
        version,
        filters: extractFilters(raw),
        discoveredResources: discoverPackageResources(installDir)
      });
    }
  };

  collectScope("global");
  if (projectCwd) collectScope("project");

  const globalExts = readSettingsExtensionsRaw("global", agentDir);
  const projectExts = projectCwd ? readSettingsExtensionsRaw("project", agentDir, projectCwd) : [];

  const builtins: BuiltinPackageStatus[] = BUILTIN_PACKAGES.map((b) => {
    const g = resolveBuiltinFromExtensions(b.id, globalExts);
    const p = resolveBuiltinFromExtensions(b.id, projectExts);
    const scope: ConfigScope = p.present ? "project" : "global";
    const enabled = p.present ? p.enabled : g.enabled;
    return { ...b, enabled, scope };
  });

  return { agentDir, projectCwd, packages, builtins };
}

export async function installPiPackage(opts: {
  piBin: string;
  source: string;
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  offline?: boolean;
}): Promise<PackagesOverviewPayload> {
  const clean = opts.source.trim();
  if (!clean) throw new Error("请提供安装包来源（npm:...、git:... 或本地路径）");
  if (/[\r\n\0]/.test(clean) || clean.startsWith("-")) {
    throw new Error("非法的包来源格式");
  }
  const kind = sourceKind(clean);
  const args = ["install", clean];
  if (opts.scope === "project") {
    if (!opts.projectCwd) throw new Error("项目级安装需要先打开项目");
    args.push("-l");
  }

  return withPiCliLock(opts.agentDirOverride, async () => {
    const res = await runPiCli(opts.piBin, args, {
      cwd: opts.scope === "project" ? opts.projectCwd : undefined,
      agentDirOverride: opts.agentDirOverride,
      offline: opts.offline,
      requiresNetwork: kind === "npm" || kind === "git",
      proxyProbeUrl: "https://registry.npmjs.org/",
      timeoutMs: 120_000
    });
    if (res.exitCode !== 0) {
      throw new Error((res.stderr || res.stdout || `pi install 退出码 ${res.exitCode}`).trim());
    }
    return listPackagesOverview(opts.agentDirOverride, opts.projectCwd);
  });
}

export async function removePiPackage(opts: {
  piBin: string;
  source: string;
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
}): Promise<PackagesOverviewPayload> {
  const clean = opts.source.trim();
  if (!clean || clean.startsWith("-")) throw new Error("非法的包来源名称");
  const args = ["remove", clean];
  if (opts.scope === "project") {
    if (!opts.projectCwd) throw new Error("项目级卸载需要先打开项目");
    args.push("-l");
  }

  return withPiCliLock(opts.agentDirOverride, async () => {
    const res = await runPiCli(opts.piBin, args, {
      cwd: opts.scope === "project" ? opts.projectCwd : undefined,
      agentDirOverride: opts.agentDirOverride,
      timeoutMs: 60_000
    });
    if (res.exitCode !== 0) {
      throw new Error((res.stderr || res.stdout || `pi remove 退出码 ${res.exitCode}`).trim());
    }
    return listPackagesOverview(opts.agentDirOverride, opts.projectCwd);
  });
}

export async function updatePiPackages(opts: {
  piBin: string;
  source?: string;
  projectCwd?: string;
  agentDirOverride?: string;
  offline?: boolean;
}): Promise<PackagesOverviewPayload> {
  const clean = opts.source?.trim();
  if (clean && clean.startsWith("-")) throw new Error("非法的包来源名称");
  const args = clean ? ["update", clean] : ["update", "--extensions"];

  return withPiCliLock(opts.agentDirOverride, async () => {
    const res = await runPiCli(opts.piBin, args, {
      cwd: opts.projectCwd,
      agentDirOverride: opts.agentDirOverride,
      offline: opts.offline,
      requiresNetwork: true,
      proxyProbeUrl: "https://registry.npmjs.org/",
      timeoutMs: 180_000
    });
    if (res.exitCode !== 0) {
      throw new Error((res.stderr || res.stdout || `pi update 退出码 ${res.exitCode}`).trim());
    }
    return listPackagesOverview(opts.agentDirOverride, opts.projectCwd);
  });
}

/** Update per-resource filters (+path/-path/!glob/[]) or Pi 1.8.0 `extensions` `-builtin:*` / `+builtin:*` toggle. */
export function updatePackageFilters(opts: {
  source: string;
  scope: ConfigScope;
  projectCwd?: string;
  agentDirOverride?: string;
  filters?: PackageResourceFilters;
  builtinEnabled?: boolean;
}): PackagesOverviewPayload {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const settingsPath = getSettingsFilePath(opts.scope, agentDir, opts.projectCwd);
  const scopeRoot = opts.scope === "project" && opts.projectCwd ? resolve(opts.projectCwd) : agentDir;
  assertNoSymlinkEscape(settingsPath, scopeRoot);

  withFileLock(settingsPath, () => {
    const doc = readJsonObjectForWrite(settingsPath, opts.scope === "project" ? ".pi/settings.json" : "settings.json");

    if (opts.builtinEnabled !== undefined && opts.source.startsWith("builtin:")) {
      const exts = Array.isArray(doc.extensions)
        ? doc.extensions.filter((x): x is string => typeof x === "string")
        : [];
      const stripped = exts.filter((e) => {
        const c = e.trim();
        return c !== opts.source && c !== `-${opts.source}` && c !== `+${opts.source}` && c !== `!${opts.source}`;
      });
      if (!opts.builtinEnabled) {
        stripped.push(`-${opts.source}`);
      } else if (opts.scope === "project") {
        // Explicit project `+builtin:*` overrides any global `-builtin:*`.
        const gExts = readSettingsExtensionsRaw("global", agentDir);
        if (!resolveBuiltinFromExtensions(opts.source, gExts).enabled) {
          stripped.push(`+${opts.source}`);
        }
      }
      if (stripped.length > 0) doc.extensions = stripped;
      else delete doc.extensions;

      // Also clean up any legacy placeholder object in `packages`.
      if (Array.isArray(doc.packages)) {
        const cleanedPkgs = doc.packages.filter(
          (item) => (typeof item === "string" ? item : (item as { source?: string })?.source) !== opts.source
        );
        if (cleanedPkgs.length > 0) doc.packages = cleanedPkgs;
        else delete doc.packages;
      }
    } else {
      const list: RawPackageDecl[] = Array.isArray(doc.packages) ? [...(doc.packages as RawPackageDecl[])] : [];
      const targetId = sourceIdentity(opts.source);
      const idx = list.findIndex((item) => sourceIdentity(typeof item === "string" ? item : item.source) === targetId);
      const prev = idx !== -1 ? list[idx] : opts.source;
      const base: Record<string, unknown> =
        typeof prev === "string" ? { source: prev } : { ...(prev as Record<string, unknown>) };
      const nextFilters = opts.filters ?? {};
      for (const key of ["extensions", "skills", "prompts", "themes"] as const) {
        if (nextFilters[key] === undefined) delete base[key];
        else base[key] = nextFilters[key];
      }
      const onlySource = Object.keys(base).filter((k) => base[k] !== undefined).length === 1;
      const replacement: RawPackageDecl = onlySource ? String(base.source) : (base as RawPackageDecl);
      if (idx !== -1) list[idx] = replacement;
      else list.push(replacement);
      if (list.length > 0) doc.packages = list;
      else delete doc.packages;
    }

    if (!existsSync(dirname(settingsPath))) {
      mkdirSync(dirname(settingsPath), { recursive: true, mode: 0o700 });
    }
    writeAtomicSecure(settingsPath, `${JSON.stringify(doc, null, 2)}\n`);
  });
  return listPackagesOverview(agentDir, opts.projectCwd);
}
