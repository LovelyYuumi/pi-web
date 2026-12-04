import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, basename } from "node:path";
import { isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type { ContextFileContent, ContextFileEntry, ContextFilesPayload } from "../shared/types.js";
import { assertNoSymlinkEscape, isSymlinkPath, resolveAllowedGlobalContextSymlink } from "./path-guard.js";
import { resolveAgentDir } from "./discovery.js";

const MAX_CONTEXT_BYTES = 512 * 1024;
const CONTEXT_FILENAMES = ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"] as const;

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function safeFileStat(p: string): { exists: boolean; sizeBytes: number } {
  try {
    const st = statSync(p);
    return { exists: true, sizeBytes: st.isFile() ? st.size : 0 };
  } catch {
    return { exists: false, sizeBytes: 0 };
  }
}

function resolveAllowedContextFile(
  fileId: string,
  agentDirOverride?: string,
  projectCwd?: string
): { entry: ContextFileEntry; writePath: string } {
  const entries = listContextFiles(agentDirOverride, projectCwd).files;
  const found = entries.find((e) => e.id === fileId);
  if (!found) {
    throw new Error("不允许访问该上下文或系统提示文件路径");
  }
  const agentDir = resolveAgentDir(agentDirOverride);
  if (found.scope === "global") {
    const { realPath } = resolveAllowedGlobalContextSymlink(found.path, agentDir);
    return { entry: found, writePath: realPath };
  }
  if (found.scope === "project") {
    if (!projectCwd) throw new Error("目标文件超出允许的作用域路径");
    assertNoSymlinkEscape(found.path, resolve(projectCwd));
    return { entry: found, writePath: found.path };
  }
  // Ancestor AGENTS/CLAUDE file: never traverse symlinks and verify basename + containment.
  if (!projectCwd) throw new Error("目标文件超出允许的作用域路径");
  if (isSymlinkPath(found.path) || isSymlinkPath(dirname(found.path))) {
    throw new Error("拒绝访问或写入作用域目录之外的符号链接路径");
  }
  const canonicalTarget = canonicalPath(found.path);
  const canonicalCwd = canonicalPath(projectCwd);
  if (
    !isPathInsideDir(dirname(canonicalTarget), canonicalCwd) ||
    !CONTEXT_FILENAMES.includes(basename(canonicalTarget) as (typeof CONTEXT_FILENAMES)[number])
  ) {
    throw new Error("目标文件超出允许的作用域路径");
  }
  return { entry: found, writePath: found.path };
}

function buildGlobalContextEntry(options: {
  agentDir: string;
  name: string;
  kind: "agents" | "system";
  note?: string;
  winnerPicked?: boolean;
}): { entry: ContextFileEntry; pickedWinner: boolean } {
  const p = join(options.agentDir, options.name);
  const symlink = isSymlinkPath(p);
  let exists = false;
  let sizeBytes = 0;
  let symlinkTarget: string | undefined;
  let symlinkBlockedReason: string | undefined;

  if (symlink) {
    try {
      const resolved = resolveAllowedGlobalContextSymlink(p, options.agentDir);
      symlinkTarget = resolved.realPath;
      const st = safeFileStat(resolved.realPath);
      exists = st.exists;
      sizeBytes = st.sizeBytes;
    } catch (err) {
      symlinkBlockedReason = err instanceof Error ? err.message : "符号链接受限";
      exists = existsSync(p);
      sizeBytes = 0;
    }
  } else {
    const st = safeFileStat(p);
    exists = st.exists;
    sizeBytes = st.sizeBytes;
  }

  const effective =
    options.kind === "system"
      ? exists && !symlinkBlockedReason
      : exists && !symlinkBlockedReason && !options.winnerPicked;

  return {
    pickedWinner: Boolean(effective || (options.kind === "agents" && exists && !options.winnerPicked)),
    entry: {
      id: `global:${options.name}`,
      kind: options.kind,
      scope: "global",
      name: options.name,
      path: p,
      exists,
      effective,
      sizeBytes,
      trustGated: false,
      ...(symlink ? { isSymlink: true } : {}),
      ...(symlinkTarget ? { symlinkTarget } : {}),
      ...(symlinkBlockedReason ? { symlinkBlockedReason } : {}),
      note: options.note
    }
  };
}

/**
 * Enumerate Pi's effective context chain (AGENTS.override.md / AGENTS.md / CLAUDE.md
 * from agentDir and cwd ancestors) plus SYSTEM.md / APPEND_SYSTEM.md at global & project scope.
 */
export function listContextFiles(agentDirOverride?: string, projectCwd?: string): ContextFilesPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const files: ContextFileEntry[] = [];

  // 1. Global agentDir AGENTS/CLAUDE (no trust gate; supports safe global symlinks inside $HOME).
  let globalWinnerPicked = false;
  for (const name of CONTEXT_FILENAMES) {
    const built = buildGlobalContextEntry({
      agentDir,
      name,
      kind: "agents",
      note: name === "AGENTS.override.md" ? "存在时覆盖同级 AGENTS.md" : undefined,
      winnerPicked: globalWinnerPicked
    });
    if (built.entry.exists || built.entry.isSymlink || name === "AGENTS.md") {
      if (built.pickedWinner) globalWinnerPicked = true;
      files.push(built.entry);
    }
  }

  // 2. Ancestor chain up to git repo root (or parent chain to $HOME/root), closest last matching Pi load order.
  if (projectCwd) {
    const cwd = canonicalPath(projectCwd);
    const home = canonicalPath(homedir());
    const ancestors: string[] = [];
    let cur = cwd;
    while (true) {
      ancestors.push(cur);
      if (existsSync(join(cur, ".git")) || pathsEqual(cur, home)) break;
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    ancestors.reverse();

    for (let idx = 0; idx < ancestors.length; idx++) {
      const dir = ancestors[idx]!;
      const isCwd = pathsEqual(dir, cwd);
      let winnerPicked = false;
      for (const name of CONTEXT_FILENAMES) {
        const p = join(dir, name);
        const exists = existsSync(p);
        if (!exists && !(isCwd && name === "AGENTS.md")) continue;
        const st = safeFileStat(p);
        const effective = st.exists && !winnerPicked;
        if (effective) winnerPicked = true;
        files.push({
          id: isCwd ? `project:${name}` : `ancestor:${idx}:${name}`,
          kind: "agents",
          scope: isCwd ? "project" : "ancestor",
          name: isCwd ? name : `${name} (${dirname(dir) === dir ? dir : dir})`,
          path: p,
          exists,
          effective,
          sizeBytes: st.sizeBytes,
          trustGated: false,
          note: isCwd
            ? "当前项目上下文（无需 trust.json 即可加载）"
            : `祖先目录上下文（层 ${idx + 1}/${ancestors.length}）`
        });
      }
    }
  }

  // 3. SYSTEM.md & APPEND_SYSTEM.md (global + project .pi/; project .pi/SYSTEM*.md IS trust-gated).
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md"] as const) {
    files.push(
      buildGlobalContextEntry({
        agentDir,
        name,
        kind: "system",
        note: name === "SYSTEM.md" ? "替换 Pi 默认系统提示词（全局）" : "追加到 Pi 系统提示词末尾（全局）"
      }).entry
    );
    if (projectCwd) {
      const pp = join(canonicalPath(projectCwd), ".pi", name);
      const st = safeFileStat(pp);
      files.push({
        id: `project:${name}`,
        kind: "system",
        scope: "project",
        name: `.pi/${name}`,
        path: pp,
        exists: existsSync(pp),
        effective: st.exists,
        sizeBytes: st.sizeBytes,
        trustGated: true,
        note: name === "SYSTEM.md" ? "替换系统提示词（项目级，受 trust.json 门禁）" : "追加到系统提示词末尾（项目级，受 trust.json 门禁）"
      });
    }
  }

  return { agentDir, projectCwd, files };
}

export function readContextFile(
  fileId: string,
  agentDirOverride?: string,
  projectCwd?: string
): ContextFileContent {
  const { entry, writePath } = resolveAllowedContextFile(fileId, agentDirOverride, projectCwd);
  if (!entry.exists && !entry.isSymlink) {
    return { entry, content: "" };
  }
  const st = statSync(writePath);
  if (st.size > MAX_CONTEXT_BYTES) {
    throw new Error("上下文文件超过 512 KiB 在线编辑限制");
  }
  return { entry, content: readFileSync(writePath, "utf8") };
}

export function writeContextFile(
  fileId: string,
  content: string,
  agentDirOverride?: string,
  projectCwd?: string
): ContextFileContent {
  const { writePath } = resolveAllowedContextFile(fileId, agentDirOverride, projectCwd);
  if (Buffer.byteLength(content, "utf8") > MAX_CONTEXT_BYTES) {
    throw new Error("文件内容不能超过 512 KiB");
  }
  const existingMode = existsSync(writePath) ? (statSync(writePath).mode & 0o777) : 0o644;
  const parent = dirname(writePath);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 });
  writeAtomicSecure(writePath, content, { mode: existingMode });
  return readContextFile(fileId, agentDirOverride, projectCwd);
}
