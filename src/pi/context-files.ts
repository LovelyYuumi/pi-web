import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, basename } from "node:path";
import { isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type { ContextFileContent, ContextFileEntry, ContextFilesPayload } from "../shared/types.js";
import { assertNoSymlinkEscape, isSymlinkPath } from "./path-guard.js";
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

function resolveAllowedContextFile(
  fileId: string,
  agentDirOverride?: string,
  projectCwd?: string
): ContextFileEntry {
  const entries = listContextFiles(agentDirOverride, projectCwd).files;
  const found = entries.find((e) => e.id === fileId);
  if (!found) {
    throw new Error("不允许访问该上下文或系统提示文件路径");
  }
  const agentDir = resolveAgentDir(agentDirOverride);
  if (found.scope === "global") {
    assertNoSymlinkEscape(found.path, agentDir);
    return found;
  }
  if (found.scope === "project") {
    if (!projectCwd) throw new Error("目标文件超出允许的作用域路径");
    assertNoSymlinkEscape(found.path, resolve(projectCwd));
    return found;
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
  return found;
}

/**
 * Enumerate Pi's effective context chain (AGENTS.override.md / AGENTS.md / CLAUDE.md
 * from agentDir and cwd ancestors) plus SYSTEM.md / APPEND_SYSTEM.md at global & project scope.
 */
export function listContextFiles(agentDirOverride?: string, projectCwd?: string): ContextFilesPayload {
  const agentDir = resolveAgentDir(agentDirOverride);
  const files: ContextFileEntry[] = [];

  // 1. Global agentDir AGENTS/CLAUDE (no trust gate).
  let globalWinnerPicked = false;
  for (const name of CONTEXT_FILENAMES) {
    const p = join(agentDir, name);
    const exists = existsSync(p);
    const st = exists ? statSync(p) : null;
    if (exists || name === "AGENTS.md") {
      const effective = exists && !globalWinnerPicked;
      if (effective) globalWinnerPicked = true;
      files.push({
        id: `global:${name}`,
        kind: "agents",
        scope: "global",
        name,
        path: p,
        exists,
        effective,
        sizeBytes: st?.isFile() ? st.size : 0,
        trustGated: false,
        note: name === "AGENTS.override.md" ? "存在时覆盖同级 AGENTS.md" : undefined
      });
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
        const st = exists ? statSync(p) : null;
        const effective = exists && !winnerPicked;
        if (effective) winnerPicked = true;
        files.push({
          id: isCwd ? `project:${name}` : `ancestor:${idx}:${name}`,
          kind: "agents",
          scope: isCwd ? "project" : "ancestor",
          name: isCwd ? name : `${name} (${dirname(dir) === dir ? dir : dir})`,
          path: p,
          exists,
          effective,
          sizeBytes: st?.isFile() ? st.size : 0,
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
    const gp = join(agentDir, name);
    const gExists = existsSync(gp);
    files.push({
      id: `global:${name}`,
      kind: "system",
      scope: "global",
      name,
      path: gp,
      exists: gExists,
      effective: gExists,
      sizeBytes: gExists && statSync(gp).isFile() ? statSync(gp).size : 0,
      trustGated: false,
      note: name === "SYSTEM.md" ? "替换 Pi 默认系统提示词（全局）" : "追加到 Pi 系统提示词末尾（全局）"
    });
    if (projectCwd) {
      const pp = join(canonicalPath(projectCwd), ".pi", name);
      const pExists = existsSync(pp);
      files.push({
        id: `project:${name}`,
        kind: "system",
        scope: "project",
        name: `.pi/${name}`,
        path: pp,
        exists: pExists,
        effective: pExists,
        sizeBytes: pExists && statSync(pp).isFile() ? statSync(pp).size : 0,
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
  const entry = resolveAllowedContextFile(fileId, agentDirOverride, projectCwd);
  if (!entry.exists) {
    return { entry, content: "" };
  }
  const st = statSync(entry.path);
  if (st.size > MAX_CONTEXT_BYTES) {
    throw new Error("上下文文件超过 512 KiB 在线编辑限制");
  }
  return { entry, content: readFileSync(entry.path, "utf8") };
}

export function writeContextFile(
  fileId: string,
  content: string,
  agentDirOverride?: string,
  projectCwd?: string
): ContextFileContent {
  const entry = resolveAllowedContextFile(fileId, agentDirOverride, projectCwd);
  if (Buffer.byteLength(content, "utf8") > MAX_CONTEXT_BYTES) {
    throw new Error("文件内容不能超过 512 KiB");
  }
  const parent = dirname(entry.path);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 });
  writeAtomicSecure(entry.path, content);
  return readContextFile(fileId, agentDirOverride, projectCwd);
}
