import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, watch, type FSWatcher } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { resolveAgentDir } from "../pi/discovery.js";
import { listMcpServersOverview, mcpCanonicalName } from "../pi/mcp-manager.js";
import { listSkillsOverview } from "../pi/skills-store.js";
import { canonicalRealpath, isPathInsideDir } from "../platform/paths.js";
import type {
  CodebaseIntelSettings,
  CodebaseSearchHit,
  CodebaseSearchResult,
  RepoMapQueryResult,
  RepoMapStatusPayload,
  RepoMapSymbolEntry,
  RepoMapSymbolKind,
  ToolSearchMatch,
  ToolSearchResult
} from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";
import { isBlockedSecretFile } from "./turn-file-store.js";

const execFileAsync = promisify(execFile);

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".pytest_cache",
  ".mypy_cache",
  ".idea",
  ".vscode",
  "vendor",
  ".DS_Store"
]);

const MAX_FILES_PER_WORKSPACE = 4_000;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_CACHED_WORKSPACES = 16;
const WATCH_DEBOUNCE_MS = 400;
const GIT_HOTSPOT_TTL_MS = 5 * 60 * 1000;
const FALLBACK_FRESH_TTL_MS = 1_500;
const DEFAULT_MAX_TOKENS = 1_500;
const MIN_MAX_TOKENS = 200;
const MAX_MAX_TOKENS = 8_000;
const CHARS_PER_TOKEN = 3.8;

type SupportedLanguage =
  | "typescript"
  | "javascript"
  | "python"
  | "go"
  | "rust"
  | "java"
  | "c"
  | "markdown";

const EXT_TO_LANGUAGE: Record<string, SupportedLanguage> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "java",
  ".cs": "java",
  ".c": "c",
  ".h": "c",
  ".cc": "c",
  ".cpp": "c",
  ".hpp": "c",
  ".hh": "c",
  ".md": "markdown",
  ".mdx": "markdown"
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "from",
  "with",
  "that",
  "this",
  "into",
  "return",
  "const",
  "let",
  "var",
  "function",
  "export",
  "import",
  "default",
  "true",
  "false",
  "null",
  "undefined",
  "void",
  "async",
  "await"
]);

type TypeScriptApi = typeof import("typescript");

let cachedTsModule: TypeScriptApi | null | undefined;

function loadTypeScriptModule(workspaceRoot?: string): TypeScriptApi | null {
  if (cachedTsModule !== undefined) return cachedTsModule;
  const candidates: Array<() => TypeScriptApi> = [];
  if (workspaceRoot) {
    candidates.push(() => {
      const req = createRequire(join(workspaceRoot, "package.json"));
      return req("typescript") as TypeScriptApi;
    });
  }
  candidates.push(() => {
    const req = createRequire(import.meta.url);
    return req("typescript") as TypeScriptApi;
  });
  for (const loader of candidates) {
    try {
      const mod = loader();
      if (mod && typeof mod.createSourceFile === "function") {
        cachedTsModule = mod;
        return mod;
      }
    } catch {
      // try next candidate
    }
  }
  cachedTsModule = null;
  return null;
}

export function getCodebaseIntelSettingsPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "codebase-intel.json");
}

export function defaultCodebaseIntelSettings(): CodebaseIntelSettings {
  return {
    enabled: true,
    defaultMaxTokens: DEFAULT_MAX_TOKENS
  };
}

export function readCodebaseIntelSettings(agentDirOverride?: string): CodebaseIntelSettings {
  const defaults = defaultCodebaseIntelSettings();
  const filePath = getCodebaseIntelSettingsPath(agentDirOverride);
  if (!existsSync(filePath)) return defaults;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const rawMax =
      typeof parsed.defaultMaxTokens === "number" && Number.isFinite(parsed.defaultMaxTokens)
        ? Math.round(parsed.defaultMaxTokens)
        : defaults.defaultMaxTokens;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : defaults.enabled,
      defaultMaxTokens: Math.max(MIN_MAX_TOKENS, Math.min(MAX_MAX_TOKENS, rawMax))
    };
  } catch {
    return defaults;
  }
}

export function saveCodebaseIntelSettings(
  patch: Partial<CodebaseIntelSettings>,
  agentDirOverride?: string
): CodebaseIntelSettings {
  const current = readCodebaseIntelSettings(agentDirOverride);
  const rawMax =
    typeof patch.defaultMaxTokens === "number" && Number.isFinite(patch.defaultMaxTokens)
      ? Math.round(patch.defaultMaxTokens)
      : current.defaultMaxTokens;
  const next: CodebaseIntelSettings = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    defaultMaxTokens: Math.max(MIN_MAX_TOKENS, Math.min(MAX_MAX_TOKENS, rawMax))
  };
  const filePath = getCodebaseIntelSettingsPath(agentDirOverride);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeAtomicSecure(filePath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/**
 * Splits text into lowercase searchable tokens with camelCase, PascalCase, snake_case,
 * kebab-case, and CJK bigram support.
 */
export function tokenizeSearchText(input: string, includeStopWords = false): string[] {
  if (!input) return [];
  const out: string[] = [];

  // 1. ASCII identifier & word chunks (preserve whole identifier + split sub-parts)
  const rawChunks = input.match(/[A-Za-z0-9_$-]+/g);
  if (rawChunks) {
    for (const chunk of rawChunks) {
      const lowerFull = chunk.toLowerCase();
      if (lowerFull.length >= 2 && (includeStopWords || !STOP_WORDS.has(lowerFull))) {
        out.push(lowerFull);
      }
      // Split camelCase / PascalCase / acronyms + snake/kebab delimiters
      const parts = chunk
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .split(/[_\-$ ]+/)
        .map((p) => p.toLowerCase())
        .filter((p) => p.length >= 2);
      if (parts.length > 1) {
        for (const p of parts) {
          if (includeStopWords || !STOP_WORDS.has(p)) {
            out.push(p);
          }
        }
      }
    }
  }

  // 2. CJK sequences -> emit whole sequence + 2-grams for Chinese/Japanese/Korean search
  const cjkChunks = input.match(/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+/g);
  if (cjkChunks) {
    for (const seq of cjkChunks) {
      out.push(seq);
      if (seq.length >= 2) {
        for (let i = 0; i < seq.length - 1 && i < 24; i++) {
          out.push(seq.slice(i, i + 2));
        }
      }
    }
  }

  return out;
}

function cleanSignature(raw: string, maxLen = 96): string {
  const single = raw.replace(/\s+/g, " ").trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, maxLen - 1)}…`;
}

interface ParsedFileRecord {
  relPath: string;
  absPath: string;
  language: SupportedLanguage;
  mtimeMs: number;
  size: number;
  symbols: RepoMapSymbolEntry[];
  rawImports: string[];
  resolvedImports: string[];
  termFreq: Map<string, number>;
  docLength: number;
  lines: string[];
  rankScore: number;
}

function extractTsJsWithAst(
  ts: TypeScriptApi,
  fileName: string,
  content: string
): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const sf = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true);
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];

  const getLine = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const hasExportModifier = (node: import("typescript").Node): boolean => {
    const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  };
  const nodeSlice = (node: import("typescript").Node, fallback: string): string => {
    const raw = node.getText(sf);
    const bodyIdx = raw.indexOf("{");
    const head = bodyIdx > 0 ? raw.slice(0, bodyIdx) : raw.split("\n")[0] ?? raw;
    return cleanSignature(head.replace(/^export\s+(default\s+)?/, "") || fallback);
  };

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      rawImports.push(stmt.moduleSpecifier.text);
      continue;
    }
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      rawImports.push(stmt.moduleSpecifier.text);
      continue;
    }

    const exported = hasExportModifier(stmt);
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      symbols.push({
        name: stmt.name.text,
        kind: "function",
        signature: nodeSlice(stmt, `function ${stmt.name.text}()`),
        line: getLine(stmt.getStart(sf)),
        exported
      });
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      const className = stmt.name.text;
      symbols.push({
        name: className,
        kind: "class",
        signature: nodeSlice(stmt, `class ${className}`),
        line: getLine(stmt.getStart(sf)),
        exported
      });
      let methodsAdded = 0;
      for (const member of stmt.members) {
        if (methodsAdded >= 8) break;
        if (ts.isMethodDeclaration(member) && member.name) {
          const mMods = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
          const isPrivate = mMods?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword);
          if (isPrivate) continue;
          const mName = member.name.getText(sf);
          if (mName.startsWith("_")) continue;
          symbols.push({
            name: `${className}.${mName}`,
            kind: "method",
            signature: cleanSignature(`${className}.${nodeSlice(member, `${mName}()`)}`),
            line: getLine(member.getStart(sf)),
            exported
          });
          methodsAdded++;
        }
      }
    } else if (ts.isInterfaceDeclaration(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "interface",
        signature: nodeSlice(stmt, `interface ${stmt.name.text}`),
        line: getLine(stmt.getStart(sf)),
        exported
      });
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "type",
        signature: cleanSignature(stmt.getText(sf).replace(/^export\s+/, "")),
        line: getLine(stmt.getStart(sf)),
        exported
      });
    } else if (ts.isEnumDeclaration(stmt)) {
      symbols.push({
        name: stmt.name.text,
        kind: "enum",
        signature: `enum ${stmt.name.text}`,
        line: getLine(stmt.getStart(sf)),
        exported
      });
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          decl.initializer &&
          ts.isCallExpression(decl.initializer) &&
          ts.isIdentifier(decl.initializer.expression) &&
          decl.initializer.expression.text === "require" &&
          decl.initializer.arguments.length === 1 &&
          ts.isStringLiteral(decl.initializer.arguments[0]!)
        ) {
          rawImports.push(decl.initializer.arguments[0]!.text);
        }
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        const init = decl.initializer;
        const isFn = Boolean(init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)));
        if (exported || isFn) {
          const sig = isFn
            ? cleanSignature(`const ${name} = ${nodeSlice(init!, "() => ...")}`)
            : cleanSignature(`const ${name}${decl.type ? `: ${decl.type.getText(sf)}` : ""}`);
          symbols.push({
            name,
            kind: isFn ? "function" : "const",
            signature: sig,
            line: getLine(decl.getStart(sf)),
            exported
          });
        }
      }
    }
  }

  return { symbols, rawImports };
}

function extractTsJsFallback(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    const imp = trimmed.match(/^(?:import|export)\s+.*?from\s+["']([^"']+)["']/);
    if (imp?.[1]) rawImports.push(imp[1]);
    const req = trimmed.match(/require\(\s*["']([^"']+)["']\s*\)/);
    if (req?.[1]) rawImports.push(req[1]);

    const exp = /^export\s+/.test(trimmed);
    const fn = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*(\([^)]*\))/);
    if (fn) {
      symbols.push({ name: fn[1]!, kind: "function", signature: cleanSignature(`function ${fn[1]}${fn[2]}`), line: i + 1, exported: exp });
      continue;
    }
    const cls = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/);
    if (cls) {
      symbols.push({ name: cls[1]!, kind: "class", signature: `class ${cls[1]}`, line: i + 1, exported: exp });
      continue;
    }
    const iface = trimmed.match(/^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/);
    if (iface) {
      symbols.push({ name: iface[1]!, kind: "interface", signature: `interface ${iface[1]}`, line: i + 1, exported: exp });
      continue;
    }
    const typeAlias = trimmed.match(/^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*=/);
    if (typeAlias) {
      symbols.push({ name: typeAlias[1]!, kind: "type", signature: cleanSignature(trimmed.replace(/^export\s+/, "")), line: i + 1, exported: exp });
      continue;
    }
    const cnst = trimmed.match(/^export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/);
    if (cnst) {
      symbols.push({ name: cnst[1]!, kind: "const", signature: `const ${cnst[1]}`, line: i + 1, exported: true });
    }
  }
  return { symbols, rawImports };
}

function extractPython(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];
  const lines = content.split(/\r?\n/);
  let currentClass: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;

    const fromImp = trimmed.match(/^from\s+([\w.]+)\s+import\s+/);
    if (fromImp?.[1]) rawImports.push(fromImp[1]);
    const plainImp = trimmed.match(/^import\s+([\w.]+)/);
    if (plainImp?.[1]) rawImports.push(plainImp[1]);

    if (indent === 0) currentClass = null;
    const cls = trimmed.match(/^class\s+([A-Za-z_]\w*)\s*(\([^)]*\))?:/);
    if (cls && indent === 0) {
      currentClass = cls[1]!;
      symbols.push({
        name: cls[1]!,
        kind: "class",
        signature: cleanSignature(`class ${cls[1]}${cls[2] ?? ""}`),
        line: i + 1,
        exported: !cls[1]!.startsWith("_")
      });
      continue;
    }
    const fn = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*(\([^)]*\)(?:\s*->\s*[^:]+)?):/);
    if (fn) {
      const fnName = fn[1]!;
      if (indent === 0) {
        symbols.push({
          name: fnName,
          kind: "function",
          signature: cleanSignature(`def ${fnName}${fn[2]}`),
          line: i + 1,
          exported: !fnName.startsWith("_")
        });
      } else if (currentClass && !fnName.startsWith("_")) {
        symbols.push({
          name: `${currentClass}.${fnName}`,
          kind: "method",
          signature: cleanSignature(`${currentClass}.${fnName}${fn[2]}`),
          line: i + 1,
          exported: !currentClass.startsWith("_")
        });
      }
    }
  }
  return { symbols, rawImports };
}

function extractGo(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];
  const lines = content.split(/\r?\n/);
  let inImportBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed === "import (") {
      inImportBlock = true;
      continue;
    }
    if (inImportBlock) {
      if (trimmed === ")") {
        inImportBlock = false;
        continue;
      }
      const m = trimmed.match(/"([^"]+)"/);
      if (m?.[1]) rawImports.push(m[1]);
      continue;
    }
    const singleImp = trimmed.match(/^import\s+(?:[\w.]+\s+)?"([^"]+)"/);
    if (singleImp?.[1]) {
      rawImports.push(singleImp[1]);
      continue;
    }
    const typ = trimmed.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/);
    if (typ) {
      const name = typ[1]!;
      symbols.push({
        name,
        kind: typ[2] === "struct" ? "struct" : "interface",
        signature: `type ${name} ${typ[2]}`,
        line: i + 1,
        exported: /^[A-Z]/.test(name)
      });
      continue;
    }
    const fn = trimmed.match(/^func\s+(?:\(([^)]+)\)\s+)?([A-Za-z_]\w*)\s*(\([^)]*\)(?:\s*[^{]+)?)/);
    if (fn) {
      const recv = fn[1]?.trim();
      const name = fn[2]!;
      const sig = recv ? `func (${recv}) ${name}${fn[3]}` : `func ${name}${fn[3]}`;
      symbols.push({
        name: recv ? `${recv.split(/\s+/).at(-1)?.replace(/^\*/, "")}.${name}` : name,
        kind: recv ? "method" : "function",
        signature: cleanSignature(sig),
        line: i + 1,
        exported: /^[A-Z]/.test(name)
      });
    }
  }
  return { symbols, rawImports };
}

function extractRust(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const useStmt = trimmed.match(/^(?:pub\s+)?use\s+([\w:]+)/);
    if (useStmt?.[1]) rawImports.push(useStmt[1]);
    const modStmt = trimmed.match(/^(?:pub\s+)?mod\s+([A-Za-z_]\w*)\s*;/);
    if (modStmt?.[1]) rawImports.push(modStmt[1]);

    const m = trimmed.match(
      /^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(fn|struct|enum|trait|type)\s+([A-Za-z_]\w*)([^{;]*)/
    );
    if (m) {
      const exported = Boolean(m[1]);
      const kw = m[2]!;
      const name = m[3]!;
      const kind: RepoMapSymbolKind =
        kw === "fn"
          ? "function"
          : kw === "struct"
            ? "struct"
            : kw === "enum"
              ? "enum"
              : kw === "trait"
                ? "trait"
                : "type";
      symbols.push({
        name,
        kind,
        signature: cleanSignature(`${kw} ${name}${m[4] ?? ""}`),
        line: i + 1,
        exported
      });
    }
  }
  return { symbols, rawImports };
}

function extractJavaLike(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const imp = trimmed.match(/^(?:import|using)\s+([\w.]+)/);
    if (imp?.[1]) rawImports.push(imp[1]);

    const typ = trimmed.match(
      /^(?:public|protected|private|internal)?\s*(?:abstract\s+|final\s+|sealed\s+|static\s+|data\s+)?(class|interface|enum|record)\s+([A-Za-z_]\w*)/
    );
    if (typ) {
      const kind: RepoMapSymbolKind =
        typ[1] === "interface" ? "interface" : typ[1] === "enum" ? "enum" : "class";
      symbols.push({
        name: typ[2]!,
        kind,
        signature: cleanSignature(`${typ[1]} ${typ[2]}`),
        line: i + 1,
        exported: !trimmed.startsWith("private")
      });
    }
  }
  return { symbols, rawImports };
}

function extractC(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const rawImports: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    const inc = trimmed.match(/^#include\s+"([^"]+)"/);
    if (inc?.[1]) rawImports.push(inc[1]);
    const st = trimmed.match(/^(?:typedef\s+)?(struct|class|enum)\s+([A-Za-z_]\w*)/);
    if (st) {
      symbols.push({
        name: st[2]!,
        kind: st[1] === "enum" ? "enum" : st[1] === "class" ? "class" : "struct",
        signature: `${st[1]} ${st[2]}`,
        line: i + 1,
        exported: true
      });
      continue;
    }
    if (!raw.startsWith(" ") && !raw.startsWith("\t") && !trimmed.startsWith("#") && !trimmed.startsWith("//")) {
      const fn = trimmed.match(/^(?:[\w:*&<>]+\s+)+([A-Za-z_]\w*)\s*(\([^;{}]*\))\s*(?:const\s*)?\{?$/);
      if (fn && !["if", "for", "while", "switch", "catch"].includes(fn[1]!)) {
        symbols.push({
          name: fn[1]!,
          kind: "function",
          signature: cleanSignature(`${fn[1]}${fn[2]}`),
          line: i + 1,
          exported: !trimmed.startsWith("static ")
        });
      }
    }
  }
  return { symbols, rawImports };
}

function extractMarkdown(content: string): { symbols: RepoMapSymbolEntry[]; rawImports: string[] } {
  const symbols: RepoMapSymbolEntry[] = [];
  const lines = content.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      symbols.push({
        name: cleanSignature(h[2]!, 64),
        kind: "heading",
        signature: cleanSignature(`${h[1]} ${h[2]}`, 72),
        line: i + 1,
        exported: h[1]!.length <= 2
      });
    }
  }
  return { symbols, rawImports: [] };
}

function parseSourceFile(
  relPath: string,
  absPath: string,
  language: SupportedLanguage,
  content: string,
  mtimeMs: number,
  size: number,
  tsMod: TypeScriptApi | null
): ParsedFileRecord {
  let extracted: { symbols: RepoMapSymbolEntry[]; rawImports: string[] };
  if (language === "typescript" || language === "javascript") {
    extracted = tsMod ? extractTsJsWithAst(tsMod, relPath, content) : extractTsJsFallback(content);
  } else if (language === "python") {
    extracted = extractPython(content);
  } else if (language === "go") {
    extracted = extractGo(content);
  } else if (language === "rust") {
    extracted = extractRust(content);
  } else if (language === "java") {
    extracted = extractJavaLike(content);
  } else if (language === "c") {
    extracted = extractC(content);
  } else {
    extracted = extractMarkdown(content);
  }

  const lines = content.split(/\r?\n/);
  const termFreq = new Map<string, number>();
  let docLength = 0;
  const addTokens = (tokens: string[], weight = 1) => {
    for (const t of tokens) {
      termFreq.set(t, (termFreq.get(t) ?? 0) + weight);
      docLength += weight;
    }
  };
  addTokens(tokenizeSearchText(relPath), 3);
  for (const sym of extracted.symbols) {
    addTokens(tokenizeSearchText(sym.name), sym.exported ? 4 : 2);
  }
  addTokens(tokenizeSearchText(content), 1);

  return {
    relPath,
    absPath,
    language,
    mtimeMs,
    size,
    symbols: extracted.symbols,
    rawImports: extracted.rawImports,
    resolvedImports: [],
    termFreq,
    docLength,
    lines,
    rankScore: 1
  };
}

function resolveImportToIndexedFile(
  fromRelPath: string,
  rawSpec: string,
  allRelPaths: ReadonlySet<string>
): string | null {
  if (!rawSpec) return null;
  const fromDir = posix.dirname(fromRelPath);

  if (rawSpec.startsWith(".")) {
    const stripped = rawSpec.replace(/\.(js|jsx|mjs|cjs|ts|tsx|mts|cts)$/, "");
    const baseJoined = posix.normalize(posix.join(fromDir, stripped));
    const directJoined = posix.normalize(posix.join(fromDir, rawSpec));
    const candidates = [
      directJoined,
      baseJoined,
      `${baseJoined}.ts`,
      `${baseJoined}.tsx`,
      `${baseJoined}.mts`,
      `${baseJoined}.js`,
      `${baseJoined}.jsx`,
      `${baseJoined}.mjs`,
      `${baseJoined}.py`,
      `${baseJoined}/index.ts`,
      `${baseJoined}/index.tsx`,
      `${baseJoined}/index.js`,
      `${baseJoined}/__init__.py`
    ];
    for (const c of candidates) {
      if (allRelPaths.has(c)) return c;
    }
    return null;
  }

  // Python dotted module or Rust mod or C header basename match
  const slashPath = rawSpec.replace(/::/g, "/").replace(/\./g, "/");
  for (const ext of [".py", ".rs", ".ts", ".js", ".h", ".hpp"]) {
    const candidate = `${slashPath}${ext}`;
    if (allRelPaths.has(candidate)) return candidate;
  }
  const direct = posix.normalize(posix.join(fromDir, rawSpec));
  if (allRelPaths.has(direct)) return direct;
  return null;
}

interface WorkspaceRepoIndex {
  workspaceRoot: string;
  files: Map<string, ParsedFileRecord>;
  importers: Map<string, Set<string>>;
  docFreq: Map<string, number>;
  avgDocLength: number;
  gitHotspots: Map<string, number>;
  gitHotspotsAt: number;
  builtAt: number;
  buildDurationMs: number;
  lastUsedAt: number;
  truncated: boolean;
  watching: boolean;
  watcher?: FSWatcher;
  debounceTimer?: NodeJS.Timeout;
  dirtyRelPaths: Set<string>;
  needsFullScan: boolean;
  inflight?: Promise<void>;
}

function normalizeAuthorizedRoots(workspaceRoot: string, authorizedRoots?: readonly string[]): string[] {
  const roots = new Set<string>();
  const addRoot = (raw: string) => {
    try {
      roots.add(canonicalRealpath(raw));
    } catch {
      roots.add(resolve(raw));
    }
  };
  addRoot(workspaceRoot);
  if (authorizedRoots) {
    for (const r of authorizedRoots) {
      if (r) addRoot(r);
    }
  }
  return Array.from(roots);
}

function resolveConfinedPathFilter(
  workspaceRoot: string,
  authorizedRoots: readonly string[],
  rawPath?: string
): { prefix?: string; error?: string } {
  if (!rawPath || !rawPath.trim()) return {};
  const trimmed = rawPath.trim();
  const abs = isAbsolute(trimmed) ? resolve(trimmed) : resolve(workspaceRoot, trimmed);
  let target = abs;
  try {
    if (existsSync(abs)) {
      target = canonicalRealpath(abs);
    }
  } catch {
    return { error: `路径不可访问：${trimmed}` };
  }
  const wsCanon = canonicalRealpath(workspaceRoot);
  const insideAuthorized = authorizedRoots.some((r) => isPathInsideDir(r, target));
  if (!insideAuthorized) {
    return { error: `路径越出授权工作区范围：${trimmed}` };
  }
  if (!isPathInsideDir(wsCanon, target)) {
    return { error: `路径不在当前工作区目录内：${trimmed}` };
  }
  const rel = relative(wsCanon, target).split(sep).join("/").replace(/^\.\//, "").replace(/\/+$/, "");
  return { prefix: rel || undefined };
}

export class RepoMapIndexManager {
  private readonly caches = new Map<string, WorkspaceRepoIndex>();

  private canonicalRoot(workspaceRoot: string): string {
    try {
      return canonicalRealpath(workspaceRoot);
    } catch {
      return resolve(workspaceRoot);
    }
  }

  private evictIfNeeded(): void {
    if (this.caches.size < MAX_CACHED_WORKSPACES) return;
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [key, entry] of this.caches) {
      if (entry.lastUsedAt < oldestTs) {
        oldestTs = entry.lastUsedAt;
        oldestKey = key;
      }
    }
    if (oldestKey) {
      this.disposeWorkspace(oldestKey);
    }
  }

  private startWatcher(entry: WorkspaceRepoIndex): void {
    if (entry.watcher) return;
    try {
      const watcher = watch(entry.workspaceRoot, { recursive: true }, (_event, filename) => {
        if (!filename) {
          entry.needsFullScan = true;
        } else {
          const rel = filename.toString().split(sep).join("/").replace(/^\.\//, "");
          if (rel && !rel.split("/").some((part) => IGNORED_DIRS.has(part))) {
            entry.dirtyRelPaths.add(rel);
          }
        }
        if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
        entry.debounceTimer = setTimeout(() => {
          entry.debounceTimer = undefined;
          void this.refreshIncremental(entry).catch(() => {});
        }, WATCH_DEBOUNCE_MS);
        entry.debounceTimer.unref?.();
      });
      watcher.on("error", () => {
        entry.watching = false;
        try {
          watcher.close();
        } catch {
          // ignore
        }
        entry.watcher = undefined;
      });
      entry.watcher = watcher;
      entry.watching = true;
    } catch {
      entry.watching = false;
    }
  }

  private async fetchGitHotspots(workspaceRoot: string): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["log", "-n", "60", "--name-only", "--pretty=format:"],
        { cwd: workspaceRoot, timeout: 2_500, maxBuffer: 512 * 1024, windowsHide: true }
      );
      for (const rawLine of stdout.split(/\r?\n/)) {
        const rel = rawLine.trim().replace(/\\/g, "/");
        if (!rel) continue;
        map.set(rel, (map.get(rel) ?? 0) + 1);
      }
    } catch {
      // Not a git repo or git unavailable; hotspots remain empty.
    }
    return map;
  }

  private async parseSingleFile(
    workspaceRoot: string,
    relPath: string,
    tsMod: TypeScriptApi | null
  ): Promise<ParsedFileRecord | null> {
    const ext = extname(relPath).toLowerCase();
    const language = EXT_TO_LANGUAGE[ext];
    if (!language) return null;

    const absPath = join(workspaceRoot, ...relPath.split("/"));
    const baseLower = basename(absPath).toLowerCase();
    if (
      isBlockedSecretFile(absPath) ||
      baseLower === ".env" ||
      baseLower.startsWith(".env.") ||
      baseLower.endsWith(".pem") ||
      baseLower.endsWith(".key")
    ) {
      return null;
    }

    let st;
    try {
      st = await lstat(absPath);
    } catch {
      return null;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) return null;

    let canonicalAbs: string;
    try {
      canonicalAbs = realpathSync.native ? realpathSync.native(absPath) : realpathSync(absPath);
    } catch {
      return null;
    }
    if (!isPathInsideDir(workspaceRoot, canonicalAbs)) return null;

    let buf: Buffer;
    try {
      buf = await readFile(canonicalAbs);
    } catch {
      return null;
    }
    const probeLen = Math.min(buf.byteLength, 4096);
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) return null; // skip binary files
    }
    const content = buf.toString("utf8");
    return parseSourceFile(relPath, canonicalAbs, language, content, st.mtimeMs, st.size, tsMod);
  }

  private recomputeGraphAndBm25(entry: WorkspaceRepoIndex): void {
    const allRelPaths = new Set(entry.files.keys());
    const importers = new Map<string, Set<string>>();
    const docFreq = new Map<string, number>();
    let totalDocLen = 0;

    for (const [relPath, rec] of entry.files) {
      const resolved = new Set<string>();
      for (const spec of rec.rawImports) {
        const target = resolveImportToIndexedFile(relPath, spec, allRelPaths);
        if (target && target !== relPath) {
          resolved.add(target);
          let set = importers.get(target);
          if (!set) {
            set = new Set<string>();
            importers.set(target, set);
          }
          set.add(relPath);
        }
      }
      rec.resolvedImports = Array.from(resolved);
      totalDocLen += rec.docLength;
      for (const token of rec.termFreq.keys()) {
        docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
      }
    }

    // 2-iteration PageRank-lite over internal import graph + Git hotspot boost
    const ranks = new Map<string, number>();
    for (const relPath of allRelPaths) ranks.set(relPath, 1.0);

    for (let iter = 0; iter < 2; iter++) {
      const next = new Map<string, number>();
      for (const relPath of allRelPaths) {
        let incoming = 0;
        const callers = importers.get(relPath);
        if (callers) {
          for (const caller of callers) {
            const callerRec = entry.files.get(caller);
            const outDeg = Math.max(1, callerRec?.resolvedImports.length ?? 1);
            incoming += (ranks.get(caller) ?? 1) / outDeg;
          }
        }
        next.set(relPath, 0.15 + 0.85 * incoming);
      }
      for (const [k, v] of next) ranks.set(k, v);
    }

    for (const [relPath, rec] of entry.files) {
      const pr = ranks.get(relPath) ?? 1;
      const hotspot = entry.gitHotspots.get(relPath) ?? 0;
      const exportBonus = rec.symbols.filter((s) => s.exported).length > 0 ? 0.35 : 0;
      const testPenalty = /(?:^|\/)(?:test|tests|__tests__|fixtures)\/|\.(?:test|spec)\./i.test(relPath) ? 0.55 : 1;
      rec.rankScore = (pr + Math.log1p(hotspot) * 0.65 + exportBonus) * testPenalty;
    }

    entry.importers = importers;
    entry.docFreq = docFreq;
    entry.avgDocLength = entry.files.size > 0 ? totalDocLen / entry.files.size : 1;
  }

  private async fullScan(entry: WorkspaceRepoIndex): Promise<void> {
    const startedAt = performance.now();
    const tsMod = loadTypeScriptModule(entry.workspaceRoot);
    const nextFiles = new Map<string, ParsedFileRecord>();
    let truncated = false;

    const walk = async (absDir: string, relPrefix: string): Promise<void> => {
      if (nextFiles.size >= MAX_FILES_PER_WORKSPACE) {
        truncated = true;
        return;
      }
      let items;
      try {
        items = await readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (nextFiles.size >= MAX_FILES_PER_WORKSPACE) {
          truncated = true;
          return;
        }
        if (item.isSymbolicLink()) continue;
        if (IGNORED_DIRS.has(item.name)) continue;
        if (item.name.startsWith(".") && item.name !== ".pi") continue;

        const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name;
        const absPath = join(absDir, item.name);
        if (item.isDirectory()) {
          await walk(absPath, relPath);
        } else if (item.isFile()) {
          const ext = extname(item.name).toLowerCase();
          if (!EXT_TO_LANGUAGE[ext]) continue;
          const prev = entry.files.get(relPath);
          let st;
          try {
            st = await lstat(absPath);
          } catch {
            continue;
          }
          if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_FILE_BYTES) continue;
          if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
            nextFiles.set(relPath, prev);
            continue;
          }
          const rec = await this.parseSingleFile(entry.workspaceRoot, relPath, tsMod);
          if (rec) nextFiles.set(relPath, rec);
        }
      }
    };

    await walk(entry.workspaceRoot, "");

    if (Date.now() - entry.gitHotspotsAt > GIT_HOTSPOT_TTL_MS) {
      entry.gitHotspots = await this.fetchGitHotspots(entry.workspaceRoot);
      entry.gitHotspotsAt = Date.now();
    }

    entry.files = nextFiles;
    entry.truncated = truncated;
    entry.dirtyRelPaths.clear();
    entry.needsFullScan = false;
    this.recomputeGraphAndBm25(entry);
    entry.builtAt = Date.now();
    entry.buildDurationMs = Math.max(1, Math.round(performance.now() - startedAt));
  }

  private async refreshIncremental(entry: WorkspaceRepoIndex): Promise<void> {
    while (entry.inflight) {
      await entry.inflight;
      if (!entry.needsFullScan && entry.dirtyRelPaths.size === 0) return;
    }
    if (!entry.needsFullScan && entry.dirtyRelPaths.size === 0) return;

    const run = async () => {
      // Drain newly arrived dirty paths in a bounded loop so edits during an inflight pass are never dropped.
      let passes = 0;
      while ((entry.needsFullScan || entry.dirtyRelPaths.size > 0) && passes < 4) {
        passes++;
        if (entry.needsFullScan) {
          await this.fullScan(entry);
          continue;
        }
        const startedAt = performance.now();
        const tsMod = loadTypeScriptModule(entry.workspaceRoot);
        const batch = Array.from(entry.dirtyRelPaths);
        entry.dirtyRelPaths.clear();

        let triggeredFull = false;
        for (const relPath of batch) {
          const absPath = join(entry.workspaceRoot, ...relPath.split("/"));
          let st;
          try {
            st = await lstat(absPath);
          } catch {
            entry.files.delete(relPath);
            continue;
          }
          if (st.isDirectory()) {
            await this.fullScan(entry);
            triggeredFull = true;
            break;
          }
          const rec = await this.parseSingleFile(entry.workspaceRoot, relPath, tsMod);
          if (rec) {
            entry.files.set(relPath, rec);
          } else {
            entry.files.delete(relPath);
          }
        }
        if (!triggeredFull) {
          this.recomputeGraphAndBm25(entry);
          entry.builtAt = Date.now();
          entry.buildDurationMs = Math.max(1, Math.round(performance.now() - startedAt));
        }
      }
    };

    entry.inflight = run().finally(() => {
      entry.inflight = undefined;
    });
    await entry.inflight;
  }

  private async getOrBuildWorkspace(workspaceRoot: string, forceRebuild = false): Promise<WorkspaceRepoIndex> {
    const canon = this.canonicalRoot(workspaceRoot);
    let entry = this.caches.get(canon);
    if (!entry) {
      this.evictIfNeeded();
      entry = {
        workspaceRoot: canon,
        files: new Map(),
        importers: new Map(),
        docFreq: new Map(),
        avgDocLength: 1,
        gitHotspots: new Map(),
        gitHotspotsAt: 0,
        builtAt: 0,
        buildDurationMs: 0,
        lastUsedAt: Date.now(),
        truncated: false,
        watching: false,
        dirtyRelPaths: new Set(),
        needsFullScan: true
      };
      this.caches.set(canon, entry);
      this.startWatcher(entry);
    }

    entry.lastUsedAt = Date.now();
    if (forceRebuild) {
      entry.needsFullScan = true;
      entry.gitHotspotsAt = 0;
    } else if (!entry.watching && Date.now() - entry.builtAt > FALLBACK_FRESH_TTL_MS) {
      entry.needsFullScan = true;
    }

    await this.refreshIncremental(entry);
    return entry;
  }

  /**
   * Notifies the index that a specific workspace file was edited (e.g. from PostToolUse / edit),
   * ensuring sub-second freshness even before OS fs.watch debounce fires.
   */
  public markFileDirty(workspaceRoot: string, filePath: string): void {
    const canon = this.canonicalRoot(workspaceRoot);
    const entry = this.caches.get(canon);
    if (!entry) return;
    const abs = isAbsolute(filePath) ? resolve(filePath) : resolve(canon, filePath);
    const rel = relative(canon, abs).split(sep).join("/");
    if (!rel || rel.startsWith("..")) return;
    entry.dirtyRelPaths.add(rel);
  }

  public async getStatus(
    workspaceRoot: string,
    agentDirOverride?: string,
    forceRebuild = false
  ): Promise<RepoMapStatusPayload> {
    const settings = readCodebaseIntelSettings(agentDirOverride);
    const entry = await this.getOrBuildWorkspace(workspaceRoot, forceRebuild);
    const languages: Record<string, number> = {};
    let symbolCount = 0;
    let edgeCount = 0;
    for (const rec of entry.files.values()) {
      languages[rec.language] = (languages[rec.language] ?? 0) + 1;
      symbolCount += rec.symbols.length;
      edgeCount += rec.resolvedImports.length;
    }
    return {
      enabled: settings.enabled,
      workspaceRoot: entry.workspaceRoot,
      fileCount: entry.files.size,
      symbolCount,
      edgeCount,
      languages,
      builtAt: entry.builtAt,
      buildDurationMs: entry.buildDurationMs,
      truncated: entry.truncated,
      watching: entry.watching
    };
  }

  public async renderRepoMap(options: {
    workspaceRoot: string;
    authorizedRoots?: readonly string[];
    path?: string;
    focus?: string;
    maxTokens?: number;
    rebuild?: boolean;
    agentDirOverride?: string;
  }): Promise<RepoMapQueryResult> {
    const settings = readCodebaseIntelSettings(options.agentDirOverride);
    const roots = normalizeAuthorizedRoots(options.workspaceRoot, options.authorizedRoots);
    const filter = resolveConfinedPathFilter(options.workspaceRoot, roots, options.path);
    const requestedTokens =
      typeof options.maxTokens === "number" && Number.isFinite(options.maxTokens)
        ? Math.round(options.maxTokens)
        : settings.defaultMaxTokens;
    const maxTokens = Math.max(MIN_MAX_TOKENS, Math.min(MAX_MAX_TOKENS, requestedTokens));

    if (filter.error) {
      return {
        ok: false,
        workspaceRoot: this.canonicalRoot(options.workspaceRoot),
        tree: "",
        fileCount: 0,
        includedFiles: 0,
        symbolCount: 0,
        estimatedTokens: 0,
        maxTokens,
        truncated: false,
        builtAt: Date.now(),
        buildDurationMs: 0,
        error: filter.error
      };
    }

    const entry = await this.getOrBuildWorkspace(options.workspaceRoot, Boolean(options.rebuild));
    const prefix = filter.prefix;

    let candidates = Array.from(entry.files.values()).filter((rec) => {
      if (!prefix) return true;
      return rec.relPath === prefix || rec.relPath.startsWith(`${prefix}/`);
    });

    const focusRaw = typeof options.focus === "string" ? options.focus.trim().replace(/\\/g, "/") : "";
    const focusTokens = focusRaw ? tokenizeSearchText(focusRaw) : [];
    const focusPrimary = new Set<string>();

    const scored = candidates.map((rec) => {
      let score = rec.rankScore;
      if (focusRaw) {
        const lowerPath = rec.relPath.toLowerCase();
        const focusLower = focusRaw.toLowerCase();
        let boost = 0;
        if (lowerPath === focusLower || lowerPath.endsWith(`/${focusLower}`)) {
          boost += 12;
          focusPrimary.add(rec.relPath);
        } else if (lowerPath.includes(focusLower)) {
          boost += 6;
          focusPrimary.add(rec.relPath);
        }
        for (const t of focusTokens) {
          if (lowerPath.includes(t)) boost += 2.5;
          for (const sym of rec.symbols) {
            if (sym.name.toLowerCase().includes(t)) {
              boost += 3;
              focusPrimary.add(rec.relPath);
              break;
            }
          }
        }
        score += boost;
      }
      return { rec, score };
    });

    // 1-hop dependency neighborhood amplification around focused files
    if (focusPrimary.size > 0) {
      const neighbors = new Set<string>();
      for (const rel of focusPrimary) {
        const rec = entry.files.get(rel);
        if (rec) {
          for (const imp of rec.resolvedImports) neighbors.add(imp);
        }
        const callers = entry.importers.get(rel);
        if (callers) {
          for (const c of callers) neighbors.add(c);
        }
      }
      for (const item of scored) {
        if (!focusPrimary.has(item.rec.relPath) && neighbors.has(item.rec.relPath)) {
          item.score += 3.5;
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.rec.relPath.localeCompare(b.rec.relPath));

    const maxChars = Math.max(400, Math.floor(maxTokens * CHARS_PER_TOKEN));
    const headerLines = [
      `# Repo Map (${basename(entry.workspaceRoot)}${prefix ? `/${prefix}` : ""})`,
      `# Files: ${candidates.length} indexed${focusRaw ? ` · focus="${focusRaw}"` : ""}`
    ];
    let usedChars = headerLines.join("\n").length + 1;
    const outputBlocks: string[] = [...headerLines];
    let includedFiles = 0;
    let totalSymbols = 0;
    let truncated = false;

    for (const { rec } of scored) {
      const pickedSymbols = rec.symbols
        .filter((s) => s.exported !== false)
        .concat(rec.symbols.filter((s) => s.exported === false))
        .slice(0, focusPrimary.has(rec.relPath) ? 14 : 8);

      const blockLines: string[] = [];
      const importsNote =
        rec.resolvedImports.length > 0
          ? `  // imports: ${rec.resolvedImports.slice(0, 4).join(", ")}${rec.resolvedImports.length > 4 ? "…" : ""}`
          : "";
      blockLines.push(`${rec.relPath}:${importsNote}`);
      if (pickedSymbols.length > 0) {
        for (const sym of pickedSymbols) {
          blockLines.push(`  L${sym.line} ${sym.signature}`);
        }
      } else {
        blockLines.push(`  (${rec.language}, ${rec.lines.length} lines)`);
      }

      const blockText = blockLines.join("\n");
      if (usedChars + blockText.length + 1 > maxChars) {
        truncated = true;
        break;
      }
      outputBlocks.push(blockText);
      usedChars += blockText.length + 1;
      includedFiles++;
      totalSymbols += pickedSymbols.length;
    }

    if (truncated) {
      const remaining = candidates.length - includedFiles;
      const footer = `... (${remaining} more files omitted to fit maxTokens=${maxTokens}; pass path or focus to zoom in)`;
      if (usedChars + footer.length + 1 <= maxChars + 140) {
        outputBlocks.push(footer);
      }
    }

    const tree = outputBlocks.join("\n");
    return {
      ok: true,
      workspaceRoot: entry.workspaceRoot,
      tree,
      fileCount: candidates.length,
      includedFiles,
      symbolCount: totalSymbols,
      estimatedTokens: Math.ceil(tree.length / CHARS_PER_TOKEN),
      maxTokens,
      truncated,
      builtAt: entry.builtAt,
      buildDurationMs: entry.buildDurationMs
    };
  }

  public async searchCodebase(options: {
    workspaceRoot: string;
    authorizedRoots?: readonly string[];
    query: string;
    path?: string;
    kind?: "symbol" | "file" | "all";
    limit?: number;
  }): Promise<CodebaseSearchResult> {
    const query = typeof options.query === "string" ? options.query.trim() : "";
    if (!query) {
      return {
        ok: false,
        query: "",
        totalIndexedFiles: 0,
        hits: [],
        error: "查询词 query 不能为空"
      };
    }

    const roots = normalizeAuthorizedRoots(options.workspaceRoot, options.authorizedRoots);
    const filter = resolveConfinedPathFilter(options.workspaceRoot, roots, options.path);
    if (filter.error) {
      return {
        ok: false,
        query,
        totalIndexedFiles: 0,
        hits: [],
        error: filter.error
      };
    }

    const entry = await this.getOrBuildWorkspace(options.workspaceRoot);
    const prefix = filter.prefix;
    const kind = options.kind === "symbol" || options.kind === "file" ? options.kind : "all";
    const limit = Math.max(1, Math.min(30, Math.round(options.limit ?? 12)));

    const queryTokens = Array.from(new Set(tokenizeSearchText(query, true)));
    const queryLower = query.toLowerCase();
    const totalDocs = Math.max(1, entry.files.size);
    const k1 = 1.2;
    const b = 0.75;

    const hits: CodebaseSearchHit[] = [];

    for (const rec of entry.files.values()) {
      if (prefix && rec.relPath !== prefix && !rec.relPath.startsWith(`${prefix}/`)) continue;

      // 1. BM25 score over file tokens
      let bm25 = 0;
      for (const qTok of queryTokens) {
        const tf = rec.termFreq.get(qTok) ?? 0;
        if (tf === 0) continue;
        const df = entry.docFreq.get(qTok) ?? 1;
        const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
        bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (rec.docLength / Math.max(1, entry.avgDocLength)))));
      }

      // 2. Path match boost
      const pathLower = rec.relPath.toLowerCase();
      let pathBoost = 0;
      if (pathLower.includes(queryLower)) pathBoost += 8;
      else {
        for (const qTok of queryTokens) {
          if (pathLower.includes(qTok)) pathBoost += 2.2;
        }
      }

      // 3. Best symbol match
      let bestSymbol: RepoMapSymbolEntry | null = null;
      let bestSymbolScore = 0;
      for (const sym of rec.symbols) {
        const symLower = sym.name.toLowerCase();
        const sigLower = sym.signature.toLowerCase();
        let symScore = 0;
        if (symLower === queryLower) symScore += 28;
        else if (symLower.endsWith(`.${queryLower}`)) symScore += 24;
        else if (symLower.startsWith(queryLower)) symScore += 18;
        else if (symLower.includes(queryLower)) symScore += 12;
        else if (sigLower.includes(queryLower)) symScore += 7;
        else {
          let matchedParts = 0;
          for (const qTok of queryTokens) {
            if (symLower.includes(qTok)) matchedParts++;
          }
          if (matchedParts > 0) {
            symScore += (matchedParts / Math.max(1, queryTokens.length)) * 11;
          }
        }
        if (symScore > 0 && sym.exported) symScore *= 1.15;
        if (symScore > bestSymbolScore) {
          bestSymbolScore = symScore;
          bestSymbol = sym;
        }
      }

      if (kind === "symbol" && bestSymbolScore <= 0) continue;

      const graphBoost = Math.min(3.5, Math.log1p(rec.rankScore) * 1.4);
      const totalScore = bm25 + pathBoost + bestSymbolScore + (bm25 + pathBoost + bestSymbolScore > 0 ? graphBoost : 0);
      if (totalScore <= 0.1) continue;

      // Determine best line & compact snippet
      let hitLine = bestSymbol?.line ?? 1;
      if (!bestSymbol || kind === "file") {
        // Find first line containing query or highest token overlap
        let bestLineOverlap = 0;
        for (let i = 0; i < rec.lines.length; i++) {
          const lineLower = rec.lines[i]!.toLowerCase();
          if (lineLower.includes(queryLower)) {
            hitLine = i + 1;
            break;
          }
          let overlap = 0;
          for (const qTok of queryTokens) {
            if (lineLower.includes(qTok)) overlap++;
          }
          if (overlap > bestLineOverlap) {
            bestLineOverlap = overlap;
            hitLine = i + 1;
          }
        }
      }

      const startIdx = Math.max(0, hitLine - 2);
      const endIdx = Math.min(rec.lines.length, hitLine + 3);
      const snippet = rec.lines
        .slice(startIdx, endIdx)
        .map((l, offset) => `${startIdx + offset + 1}: ${l.slice(0, 140)}`)
        .join("\n");

      hits.push({
        path: rec.relPath,
        line: hitLine,
        ...(bestSymbol && kind !== "file" ? { symbol: bestSymbol.name, kind: bestSymbol.kind } : { kind: "file" }),
        score: Math.round(totalScore * 100) / 100,
        snippet
      });
    }

    hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return {
      ok: true,
      query,
      totalIndexedFiles: entry.files.size,
      hits: hits.slice(0, limit)
    };
  }

  public searchTools(options: {
    query: string;
    scope?: "all" | "mcp" | "skill";
    limit?: number;
    agentDirOverride?: string;
    projectCwd?: string;
    projectTrusted?: boolean;
  }): ToolSearchResult {
    const query = typeof options.query === "string" ? options.query.trim() : "";
    const scope = options.scope === "mcp" || options.scope === "skill" ? options.scope : "all";
    const limit = Math.max(1, Math.min(30, Math.round(options.limit ?? 10)));
    const queryLower = query.toLowerCase();
    const queryTokens = Array.from(new Set(tokenizeSearchText(query, true)));

    const mcpOverview = listMcpServersOverview(options.agentDirOverride, options.projectCwd);
    const skillsOverview = listSkillsOverview(options.agentDirOverride, options.projectCwd);
    const trusted = Boolean(options.projectTrusted);

    const matches: ToolSearchMatch[] = [];

    const scoreCandidate = (name: string, extraText: string): number => {
      if (!query) return 1;
      const nameLower = name.toLowerCase();
      const extraLower = extraText.toLowerCase();
      let score = 0;
      if (nameLower === queryLower) score += 30;
      else if (nameLower.startsWith(queryLower)) score += 20;
      else if (nameLower.includes(queryLower)) score += 14;
      if (extraLower.includes(queryLower)) score += 10;
      for (const tok of queryTokens) {
        if (nameLower.includes(tok)) score += 6;
        if (extraLower.includes(tok)) score += 3;
      }
      return score;
    };

    const mcpServers = mcpOverview.servers.filter((srv) => {
      if (!srv.enabled) return false;
      if (srv.scope === "project" && !trusted) return false;
      return true;
    });

    if (scope === "all" || scope === "mcp") {
      for (const srv of mcpServers) {
        const canonical = srv.canonicalName || mcpCanonicalName(srv.name);
        const cfg = (srv.config ?? {}) as Record<string, unknown>;
        const exposure = srv.exposure || (typeof cfg.exposure === "string" ? cfg.exposure : "tools");
        const toolList = Array.isArray(cfg.tools)
          ? cfg.tools.filter((x): x is string => typeof x === "string")
          : [];
        const includeTools = Array.isArray(cfg.includeTools)
          ? cfg.includeTools.filter((x): x is string => typeof x === "string")
          : [];
        const declaredTools = [...new Set([...toolList, ...includeTools])];
        const descParts = [
          `transport=${srv.transport}`,
          `exposure=${exposure}`,
          declaredTools.length > 0 ? `tools=[${declaredTools.join(", ")}]` : "",
          typeof cfg.description === "string" ? cfg.description : ""
        ].filter(Boolean);
        const desc = descParts.join(" · ");
        const score = scoreCandidate(srv.name, `${canonical} ${desc} ${declaredTools.join(" ")}`);
        if (score > 0) {
          matches.push({
            kind: "mcp",
            name: srv.name,
            source: srv.scope === "project" ? "project:.pi/mcp.json" : "global:mcp.json",
            description: desc,
            exposure,
            invocationHint:
              exposure === "codemode"
                ? `Deferred MCP server (exposure="codemode"): invoke via codemode script under tools.${canonical}_*`
                : `MCP server (${srv.transport}): invoke tools prefixed with ${canonical}_*`,
            score
          });
        }
      }
    }

    const activeSkills = skillsOverview.skills.filter((sk) => {
      if (sk.trustGated && !trusted) return false;
      return true;
    });

    if (scope === "all" || scope === "skill") {
      for (const sk of activeSkills) {
        const score = scoreCandidate(sk.name, `${sk.description} ${sk.source} ${sk.path}`);
        if (score > 0) {
          matches.push({
            kind: "skill",
            name: sk.name,
            source: sk.source,
            description: sk.description || "(no description)",
            invocationHint: `Read skill instructions at ${sk.path} (or /skill:${sk.name})`,
            score
          });
        }
      }
    }

    matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return {
      ok: true,
      query,
      scope,
      matches: matches.slice(0, limit),
      totalMcpServers: mcpServers.length,
      totalSkills: activeSkills.length
    };
  }

  public disposeWorkspace(workspaceRoot: string): void {
    const canon = this.canonicalRoot(workspaceRoot);
    const entry = this.caches.get(canon);
    if (!entry) return;
    if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
    if (entry.watcher) {
      try {
        entry.watcher.close();
      } catch {
        // ignore
      }
    }
    this.caches.delete(canon);
  }

  public disposeAll(): void {
    for (const key of Array.from(this.caches.keys())) {
      this.disposeWorkspace(key);
    }
  }
}
