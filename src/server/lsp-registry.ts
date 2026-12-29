import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { resolveAgentDir } from "../pi/discovery.js";
import { resolveCommandOnPath } from "../platform/pi-spawn.js";
import type { LspCustomServerConfig, LspServerProbeStatus, LspSettings } from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";

const require = createRequire(import.meta.url);

export type LspProtocol = "tsserver" | "lsp";

export interface ResolvedLanguageServer {
  languageId: string;
  label: string;
  protocol: LspProtocol;
  command: string;
  args: string[];
  source: "custom" | "project" | "bundled" | "path";
}

interface BuiltinLanguageSpec {
  languageId: string;
  label: string;
  extensions: readonly string[];
  installHint: string;
  candidates: ReadonlyArray<{ command: string; args: readonly string[] }>;
}

const BUILTIN_LANGUAGE_SPECS: readonly BuiltinLanguageSpec[] = [
  {
    languageId: "typescript",
    label: "TypeScript / JavaScript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    installHint: "在项目安装 `typescript`（内置 tsserver 零配置启动）或安装 `typescript-language-server`",
    candidates: [{ command: "typescript-language-server", args: ["--stdio"] }]
  },
  {
    languageId: "python",
    label: "Python",
    extensions: [".py", ".pyi"],
    installHint: "安装 `pip install basedpyright` 或 `npm i -g pyright`",
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
      { command: "pylsp", args: [] }
    ]
  },
  {
    languageId: "go",
    label: "Go",
    extensions: [".go"],
    installHint: "运行 `go install golang.org/x/tools/gopls@latest`",
    candidates: [{ command: "gopls", args: [] }]
  },
  {
    languageId: "rust",
    label: "Rust",
    extensions: [".rs"],
    installHint: "运行 `rustup component add rust-analyzer`",
    candidates: [{ command: "rust-analyzer", args: [] }]
  },
  {
    languageId: "cpp",
    label: "C / C++",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hxx"],
    installHint: "安装 `clangd`（macOS: `brew install llvm`，Windows: `winget install LLVM.LLVM`）",
    candidates: [{ command: "clangd", args: [] }]
  },
  {
    languageId: "java",
    label: "Java",
    extensions: [".java"],
    installHint: "安装 Eclipse JDT Language Server（`jdtls`）",
    candidates: [{ command: "jdtls", args: [] }]
  }
];

export const DEFAULT_LSP_SETTINGS: LspSettings = {
  enabled: true,
  postEditDiagnostics: true,
  customServers: {}
};

function lspSettingsPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "lsp.json");
}

function sanitizeCustomServer(raw: unknown): LspCustomServerConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const command = typeof obj.command === "string" ? obj.command.trim() : "";
  if (!command) return null;
  const args = Array.isArray(obj.args)
    ? obj.args.filter((item): item is string => typeof item === "string").slice(0, 32)
    : [];
  const extensions = Array.isArray(obj.extensions)
    ? obj.extensions
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((ext) => (ext.trim().startsWith(".") ? ext.trim().toLowerCase() : `.${ext.trim().toLowerCase()}`))
        .slice(0, 16)
    : [];
  const protocol = obj.protocol === "tsserver" ? "tsserver" : "lsp";
  return { command, args, extensions, protocol };
}

export function readLspSettings(agentDirOverride?: string): LspSettings {
  const filePath = lspSettingsPath(agentDirOverride);
  try {
    if (!existsSync(filePath)) return { ...DEFAULT_LSP_SETTINGS, customServers: {} };
    const parsed = JSON.parse(readFileSync(filePath, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
    const customServers: Record<string, LspCustomServerConfig> = {};
    if (parsed.customServers && typeof parsed.customServers === "object" && !Array.isArray(parsed.customServers)) {
      for (const [langId, rawSpec] of Object.entries(parsed.customServers as Record<string, unknown>)) {
        const cleanId = langId.trim().toLowerCase();
        if (!cleanId) continue;
        const cleanSpec = sanitizeCustomServer(rawSpec);
        if (cleanSpec) customServers[cleanId] = cleanSpec;
      }
    }
    return {
      enabled: parsed.enabled !== false,
      postEditDiagnostics: parsed.postEditDiagnostics !== false,
      customServers
    };
  } catch {
    return { ...DEFAULT_LSP_SETTINGS, customServers: {} };
  }
}

export function saveLspSettings(
  patch: Partial<LspSettings>,
  agentDirOverride?: string
): LspSettings {
  const current = readLspSettings(agentDirOverride);
  const next: LspSettings = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    postEditDiagnostics:
      typeof patch.postEditDiagnostics === "boolean" ? patch.postEditDiagnostics : current.postEditDiagnostics,
    customServers: { ...current.customServers }
  };
  if (patch.customServers && typeof patch.customServers === "object") {
    const clean: Record<string, LspCustomServerConfig> = {};
    for (const [langId, rawSpec] of Object.entries(patch.customServers)) {
      const cleanId = langId.trim().toLowerCase();
      if (!cleanId) continue;
      const spec = sanitizeCustomServer(rawSpec);
      if (spec) clean[cleanId] = spec;
    }
    next.customServers = clean;
  }
  const filePath = lspSettingsPath(agentDirOverride);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeAtomicSecure(filePath, JSON.stringify(next, null, 2) + "\n");
  return next;
}

export function detectLanguageForFile(filePath: string, settings?: LspSettings): string | null {
  if (!filePath || typeof filePath !== "string") return null;
  const ext = extname(filePath).toLowerCase();
  if (!ext) return null;
  if (settings?.customServers) {
    for (const [langId, spec] of Object.entries(settings.customServers)) {
      if (spec.extensions.includes(ext)) return langId;
    }
  }
  for (const spec of BUILTIN_LANGUAGE_SPECS) {
    if (spec.extensions.includes(ext)) return spec.languageId;
  }
  return null;
}

function findProjectTsServer(workspaceRoot: string | undefined): string | null {
  if (!workspaceRoot) return null;
  let cur = resolve(workspaceRoot);
  for (let depth = 0; depth < 5; depth++) {
    const candidate = join(cur, "node_modules", "typescript", "lib", "tsserver.js");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function findBundledTsServer(): string | null {
  try {
    const resolved = require.resolve("typescript/lib/tsserver.js");
    return existsSync(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

function findBinaryInWorkspaceOrPath(command: string, workspaceRoot?: string): { path: string; source: "project" | "path" } | null {
  const isWin = process.platform === "win32";
  const suffixes = isWin ? [".exe", ".cmd", ".bat", ""] : [""];
  if (workspaceRoot) {
    const localBinDirs = [
      join(workspaceRoot, "node_modules", ".bin"),
      join(workspaceRoot, ".venv", isWin ? "Scripts" : "bin"),
      join(workspaceRoot, "venv", isWin ? "Scripts" : "bin")
    ];
    for (const dir of localBinDirs) {
      for (const suffix of suffixes) {
        const candidate = join(dir, `${command}${suffix}`);
        if (existsSync(candidate)) return { path: candidate, source: "project" };
      }
    }
  }
  const onPath = resolveCommandOnPath(command);
  if (onPath) return { path: onPath, source: "path" };

  // Common user-local toolchain bin folders (Go / Cargo) that GUI shells sometimes omit from PATH.
  const home = homedir();
  const extraDirs = [join(home, "go", "bin"), join(home, ".cargo", "bin"), join(home, ".local", "bin")];
  for (const dir of extraDirs) {
    for (const suffix of suffixes) {
      const candidate = join(dir, `${command}${suffix}`);
      if (existsSync(candidate)) return { path: candidate, source: "path" };
    }
  }
  return null;
}

export function resolveLanguageServer(
  languageId: string,
  workspaceRoot?: string,
  settings?: LspSettings
): ResolvedLanguageServer | null {
  const normalizedId = languageId.trim().toLowerCase();
  const custom = settings?.customServers?.[normalizedId];
  if (custom) {
    const resolved = custom.command.includes("/") || custom.command.includes("\\")
      ? (existsSync(custom.command) ? custom.command : null)
      : findBinaryInWorkspaceOrPath(custom.command, workspaceRoot)?.path ?? null;
    if (resolved) {
      return {
        languageId: normalizedId,
        label: `${normalizedId} (custom)`,
        protocol: custom.protocol ?? "lsp",
        command: resolved,
        args: [...custom.args],
        source: "custom"
      };
    }
  }

  if (normalizedId === "typescript") {
    const projectTs = findProjectTsServer(workspaceRoot);
    if (projectTs) {
      return {
        languageId: "typescript",
        label: "TypeScript (project tsserver)",
        protocol: "tsserver",
        command: process.execPath,
        args: [projectTs, "--disableAutomaticTypingAcquisition"],
        source: "project"
      };
    }
    const bundledTs = findBundledTsServer();
    if (bundledTs) {
      return {
        languageId: "typescript",
        label: "TypeScript (built-in tsserver)",
        protocol: "tsserver",
        command: process.execPath,
        args: [bundledTs, "--disableAutomaticTypingAcquisition"],
        source: "bundled"
      };
    }
  }

  const spec = BUILTIN_LANGUAGE_SPECS.find((s) => s.languageId === normalizedId);
  if (!spec) return null;
  for (const cand of spec.candidates) {
    const found = findBinaryInWorkspaceOrPath(cand.command, workspaceRoot);
    if (found) {
      return {
        languageId: spec.languageId,
        label: `${spec.label} (${cand.command})`,
        protocol: "lsp",
        command: found.path,
        args: [...cand.args],
        source: found.source
      };
    }
  }
  return null;
}

export function probeAllLanguageServers(
  workspaceRoot?: string,
  agentDirOverride?: string
): LspServerProbeStatus[] {
  const settings = readLspSettings(agentDirOverride);
  const results: LspServerProbeStatus[] = [];

  for (const spec of BUILTIN_LANGUAGE_SPECS) {
    const resolved = resolveLanguageServer(spec.languageId, workspaceRoot, settings);
    results.push({
      languageId: spec.languageId,
      label: spec.label,
      extensions: [...spec.extensions],
      available: Boolean(resolved),
      ...(resolved
        ? {
            protocol: resolved.protocol,
            source: resolved.source,
            command: resolved.protocol === "tsserver" ? resolved.args[0] ?? resolved.command : resolved.command
          }
        : { installHint: spec.installHint })
    });
  }

  for (const [langId, custom] of Object.entries(settings.customServers)) {
    if (BUILTIN_LANGUAGE_SPECS.some((s) => s.languageId === langId)) continue;
    const resolved = resolveLanguageServer(langId, workspaceRoot, settings);
    results.push({
      languageId: langId,
      label: `${langId} (自定义)`,
      extensions: [...custom.extensions],
      available: Boolean(resolved),
      ...(resolved ? { protocol: resolved.protocol, source: resolved.source, command: resolved.command } : {})
    });
  }

  return results;
}
