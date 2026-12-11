import { execFile, spawn, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { existsSync, lstatSync, readlinkSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { canonicalRealpath, isPathInsideDir, pathsEqual } from "../platform/paths.js";
import type {
  GitBranchesResponse,
  GitBranchInfo,
  GitCommitResult,
  GitDiscardFileItem
} from "../shared/types.js";
import {
  FileConflictError,
  ForbiddenPathError,
  computeGitIndexFingerprint
} from "./workspace-inspector.js";

const execFilePromise = promisify(execFile);

function execFileAsync(file: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding) {
  return execFilePromise(file, args, { ...options, windowsHide: true });
}

const MAX_BATCH_PATHS = 500;
const MTIME_TOLERANCE_MS = 2;

const gitLockQueues = new Map<string, Promise<unknown>>();

function runWithGitLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const prev = gitLockQueues.get(lockKey) ?? Promise.resolve();
  const next = prev.then(task, task);
  const tracked = next.then(
    () => undefined,
    () => undefined
  );
  gitLockQueues.set(lockKey, tracked);
  void tracked.finally(() => {
    if (gitLockQueues.get(lockKey) === tracked) {
      gitLockQueues.delete(lockKey);
    }
  });
  return next;
}

/**
 * Acquires the shared canonical `--git-common-dir` `refs` lock for a repository
 * (shared across the main repo and all linked Git worktrees).
 */
export async function runWithGitRepoRefsLock<T>(repoPath: string, task: () => Promise<T>): Promise<T> {
  let commonDirReal = resolve(repoPath);
  try {
    const res = await execFileAsync("git", ["rev-parse", "--git-common-dir"], {
      cwd: repoPath,
      timeout: 5000
    });
    const raw = res.stdout.trim();
    if (raw) {
      const joined = resolve(repoPath, raw);
      commonDirReal = existsSync(joined) ? canonicalRealpath(joined) : joined;
    }
  } catch {
    commonDirReal = existsSync(repoPath) ? canonicalRealpath(repoPath) : resolve(repoPath);
  }
  return runWithGitLock(`refs:${commonDirReal}`, task);
}

/**
 * Acquires the per-worktree canonical `--git-dir` `index` lock.
 * When acquiring both `refs` and `index` locks, ALWAYS acquire `refs` first to prevent deadlocks.
 */
export async function runWithGitRepoIndexLock<T>(repoPath: string, task: () => Promise<T>): Promise<T> {
  let gitDirReal = resolve(repoPath);
  try {
    const res = await execFileAsync("git", ["rev-parse", "--git-dir"], {
      cwd: repoPath,
      timeout: 5000
    });
    const raw = res.stdout.trim();
    if (raw) {
      const joined = resolve(repoPath, raw);
      gitDirReal = existsSync(joined) ? canonicalRealpath(joined) : joined;
    }
  } catch {
    gitDirReal = existsSync(repoPath) ? canonicalRealpath(repoPath) : resolve(repoPath);
  }
  return runWithGitLock(`index:${gitDirReal}`, task);
}

export interface RepoContext {
  repoRoot: string;
  toplevelName: string;
  repoRootAuthorized: boolean;
  gitDirReal: string;
  gitCommonDirReal: string;
  hasHead: boolean;
  headHash: string | null;
}

export async function inspectGitRepoContext(folderPath: string, requireAuthorizedRoot: boolean): Promise<RepoContext> {
  let stdout = "";
  try {
    const res = await execFileAsync(
      "git",
      ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-dir", "--git-common-dir"],
      { cwd: folderPath, timeout: 5000 }
    );
    stdout = res.stdout;
  } catch {
    throw new Error("当前目录不是 Git 仓库");
  }

  const lines = stdout.trim().split(/\r?\n/);
  if (lines[0]?.trim() !== "true" || !lines[1] || !lines[2] || !lines[3]) {
    throw new Error("当前目录不是 Git 仓库");
  }

  const folderReal = canonicalRealpath(folderPath);
  const toplevelReal = canonicalRealpath(lines[1].trim());
  const repoRootAuthorized = pathsEqual(folderReal, toplevelReal);
  const toplevelName = basename(toplevelReal);

  if (requireAuthorizedRoot && !repoRootAuthorized) {
    throw new ForbiddenPathError(
      `拒绝在仓库子目录执行 Git 写入操作：请在仓库根目录（${toplevelName}）中使用或将该根目录加入项目`
    );
  }

  const gitDirRaw = resolve(folderReal, lines[2].trim());
  const gitCommonDirRaw = resolve(folderReal, lines[3].trim());
  const gitDirReal = existsSync(gitDirRaw) ? canonicalRealpath(gitDirRaw) : gitDirRaw;
  const gitCommonDirReal = existsSync(gitCommonDirRaw) ? canonicalRealpath(gitCommonDirRaw) : gitCommonDirRaw;

  const headHash = await readHeadHash(toplevelReal);

  return {
    repoRoot: repoRootAuthorized ? folderReal : toplevelReal,
    toplevelName,
    repoRootAuthorized,
    gitDirReal,
    gitCommonDirReal,
    hasHead: headHash !== null,
    headHash
  };
}

async function readHeadHash(repoRoot: string): Promise<string | null> {
  try {
    const res = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
      cwd: repoRoot,
      timeout: 4000
    });
    return res.stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function runWithRefsAndIndexLock<T>(ctx: RepoContext, task: () => Promise<T>): Promise<T> {
  return runWithGitLock(`refs:${ctx.gitCommonDirReal}`, () =>
    runWithGitLock(`index:${ctx.gitDirReal}`, task)
  );
}

function assertNoEscapingLeafSymlink(repoRoot: string, relPosix: string): void {
  const joined = join(repoRoot, relPosix);
  if (!existsSync(joined)) {
    try {
      const st = lstatSync(joined);
      if (st.isSymbolicLink()) {
        const rawTarget = readlinkSync(joined);
        const resolved = resolve(dirname(joined), rawTarget);
        if (!isPathInsideDir(repoRoot, resolved)) {
          throw new ForbiddenPathError(`拒绝操作指向仓库外的符号链接：${relPosix}`);
        }
      }
    } catch (err) {
      if (err instanceof ForbiddenPathError) throw err;
    }
    return;
  }
  const st = lstatSync(joined);
  if (st.isSymbolicLink()) {
    const targetReal = canonicalRealpath(joined);
    if (!isPathInsideDir(repoRoot, targetReal)) {
      throw new ForbiddenPathError(`拒绝操作指向仓库外的符号链接：${relPosix}`);
    }
  }
}

function hasParentSymlinkSegment(rootReal: string, relPosix: string): boolean {
  const parts = relPosix.split("/").filter(Boolean);
  let cursor = rootReal;
  for (let i = 0; i < parts.length - 1; i++) {
    cursor = join(cursor, parts[i]!);
    if (!existsSync(cursor)) break;
    if (lstatSync(cursor).isSymbolicLink()) return true;
  }
  return false;
}

export function normalizeGitRelPath(repoRoot: string, rawPath: string): string {
  if (typeof rawPath !== "string") {
    throw new ForbiddenPathError("无效的 Git 文件路径");
  }
  const unified = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!unified || unified.includes("\0") || isAbsolute(rawPath)) {
    throw new ForbiddenPathError("无效的 Git 相对路径");
  }
  if (unified.startsWith("-")) {
    throw new ForbiddenPathError("拒绝包含选项前缀的文件路径");
  }
  const joined = resolve(repoRoot, unified);
  if (!isPathInsideDir(repoRoot, joined) || joined === repoRoot) {
    throw new ForbiddenPathError("拒绝访问：Git 路径越界");
  }
  const normalized = relative(repoRoot, joined).split(sep).join("/");
  if (!normalized || normalized === "." || normalized === ".git" || normalized.startsWith(".git/")) {
    throw new ForbiddenPathError("拒绝直接操作 .git 内部目录");
  }
  if (hasParentSymlinkSegment(repoRoot, normalized)) {
    throw new ForbiddenPathError("拒绝通过符号链接目录执行 Git 操作");
  }
  return normalized;
}

function normalizeGitRelPaths(repoRoot: string, rawPaths: string[]): string[] {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
    throw new Error("请至少选择一个文件");
  }
  if (rawPaths.length > MAX_BATCH_PATHS) {
    throw new Error(`单次最多操作 ${MAX_BATCH_PATHS} 个文件`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of rawPaths) {
    const norm = normalizeGitRelPath(repoRoot, p);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export function formatGitCommandError(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const maybe = err as { stderr?: unknown; stdout?: unknown; message?: unknown };
    const stderr = typeof maybe.stderr === "string" ? maybe.stderr.trim() : "";
    const stdout = typeof maybe.stdout === "string" ? maybe.stdout.trim() : "";
    if (stderr) return stderr;
    if (stdout) return stdout;
    if (typeof maybe.message === "string" && maybe.message.trim()) return maybe.message.trim();
  }
  return fallback;
}

export async function getGitBranchesAndState(folderId: string, folderPath: string): Promise<GitBranchesResponse> {
  const ctx = await inspectGitRepoContext(folderPath, false);
  const workCwd = ctx.repoRootAuthorized ? ctx.repoRoot : folderPath;

  let current = "HEAD";
  let detached = false;
  try {
    const sym = await execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: workCwd,
      timeout: 4000
    });
    current = sym.stdout.trim() || "HEAD";
  } catch {
    const rev = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: workCwd,
      timeout: 4000
    }).catch(() => null);
    if (rev?.stdout.trim()) {
      current = `HEAD (${rev.stdout.trim()})`;
      detached = true;
    }
  }

  const [localRes, remoteRes] = await Promise.all([
    execFileAsync(
      "git",
      [
        "for-each-ref",
        "--sort=-HEAD",
        "--sort=-committerdate",
        "--format=%(HEAD)%09%(refname:short)%09%(upstream:short)%09%(upstream:track,nobracket)",
        "refs/heads"
      ],
      { cwd: workCwd, timeout: 5000, maxBuffer: 1024 * 1024 }
    ),
    execFileAsync(
      "git",
      [
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname:short)%09%(symref)",
        "refs/remotes"
      ],
      { cwd: workCwd, timeout: 5000, maxBuffer: 1024 * 1024 }
    ).catch(() => ({ stdout: "" }))
  ]);

  const branches: GitBranchInfo[] = [];
  for (const rawLine of localRes.stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const [headMark = "", name = "", upstream = "", track = ""] = rawLine.split("\t");
    if (!name) continue;
    branches.push({
      name,
      current: headMark.trim() === "*",
      kind: "local",
      ...(upstream ? { upstream } : {}),
      ...(track ? { track } : {})
    });
  }
  for (const rawLine of remoteRes.stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const [name = "", symref = ""] = rawLine.split("\t");
    if (!name || symref.trim() || !name.includes("/") || name.endsWith("/HEAD")) continue;
    const slashIdx = name.indexOf("/");
    const remote = slashIdx > 0 ? name.slice(0, slashIdx) : undefined;
    branches.push({
      name,
      current: false,
      kind: "remote",
      ...(remote ? { remote } : {})
    });
  }

  return {
    folderId,
    current,
    detached,
    hasHead: ctx.hasHead,
    repoRootAuthorized: ctx.repoRootAuthorized,
    branches
  };
}

export async function checkoutOrCreateBranch(
  folderId: string,
  folderPath: string,
  options: { branch: string; create?: boolean }
): Promise<{ ok: true; folderId: string; branch: string }> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const branch = typeof options.branch === "string" ? options.branch.trim() : "";
  if (!branch || branch.startsWith("-") || branch.includes("\0") || branch === "HEAD") {
    throw new Error("无效的分支名称");
  }

  try {
    await execFileAsync("git", ["check-ref-format", "--branch", branch], {
      cwd: ctx.repoRoot,
      timeout: 4000
    });
  } catch {
    throw new Error(`分支名不合法：${branch}`);
  }

  await runWithRefsAndIndexLock(ctx, async () => {
    if (options.create) {
      let exists = false;
      try {
        await execFileAsync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
          cwd: ctx.repoRoot,
          timeout: 4000
        });
        exists = true;
      } catch {
        exists = false;
      }
      if (exists) {
        throw new Error(`分支已存在：${branch}`);
      }
      try {
        await execFileAsync("git", ["checkout", "-b", branch], {
          cwd: ctx.repoRoot,
          timeout: 15000
        });
      } catch (err) {
        throw new Error(formatGitCommandError(err, `创建并切换到分支 ${branch} 失败`));
      }
      return;
    }

    let localBranchExists = false;
    try {
      await execFileAsync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: ctx.repoRoot,
        timeout: 4000
      });
      localBranchExists = true;
    } catch {
      localBranchExists = false;
    }
    if (localBranchExists) {
      try {
        await execFileAsync("git", ["checkout", branch, "--"], {
          cwd: ctx.repoRoot,
          timeout: 15000
        });
      } catch (err) {
        throw new Error(formatGitCommandError(err, `切换到分支 ${branch} 失败`));
      }
      return;
    }

    // Support checking out a remote-tracking branch (e.g. origin/feat) like IntelliJ IDEA.
    let remoteBranchExists = false;
    try {
      await execFileAsync("git", ["show-ref", "--verify", "--quiet", `refs/remotes/${branch}`], {
        cwd: ctx.repoRoot,
        timeout: 4000
      });
      remoteBranchExists = true;
    } catch {
      remoteBranchExists = false;
    }
    if (!remoteBranchExists) {
      throw new Error(`找不到本地分支：${branch}`);
    }
    const slashIdx = branch.indexOf("/");
    const localShort = slashIdx > 0 ? branch.slice(slashIdx + 1) : branch;
    let shortExists = false;
    try {
      await execFileAsync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${localShort}`], {
        cwd: ctx.repoRoot,
        timeout: 4000
      });
      shortExists = true;
    } catch {
      shortExists = false;
    }
    try {
      if (shortExists) {
        await execFileAsync("git", ["checkout", localShort, "--"], {
          cwd: ctx.repoRoot,
          timeout: 15000
        });
      } else {
        await execFileAsync("git", ["checkout", "--track", `refs/remotes/${branch}`], {
          cwd: ctx.repoRoot,
          timeout: 15000
        });
      }
    } catch (err) {
      throw new Error(formatGitCommandError(err, `检出远端分支 ${branch} 失败`));
    }
  });

  return { ok: true, folderId, branch };
}

export async function stageGitFiles(
  folderId: string,
  folderPath: string,
  paths: string[]
): Promise<{ ok: true; folderId: string; staged: string[] }> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const normalizedPaths = normalizeGitRelPaths(ctx.repoRoot, paths);
  for (const rel of normalizedPaths) {
    assertNoEscapingLeafSymlink(ctx.repoRoot, rel);
  }

  await runWithGitLock(`index:${ctx.gitDirReal}`, async () => {
    try {
      await execFileAsync("git", ["--literal-pathspecs", "add", "-A", "--", ...normalizedPaths], {
        cwd: ctx.repoRoot,
        timeout: 15000
      });
    } catch (err) {
      throw new Error(formatGitCommandError(err, "暂存文件失败"));
    }
  });

  return { ok: true, folderId, staged: normalizedPaths };
}

export async function unstageGitFiles(
  folderId: string,
  folderPath: string,
  paths: string[]
): Promise<{ ok: true; folderId: string; unstaged: string[] }> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const normalizedPaths = normalizeGitRelPaths(ctx.repoRoot, paths);

  await runWithGitLock(`index:${ctx.gitDirReal}`, async () => {
    const headHash = await readHeadHash(ctx.repoRoot);
    try {
      if (headHash) {
        await execFileAsync("git", ["--literal-pathspecs", "reset", "-q", "HEAD", "--", ...normalizedPaths], {
          cwd: ctx.repoRoot,
          timeout: 15000
        });
      } else {
        await execFileAsync(
          "git",
          ["--literal-pathspecs", "rm", "--cached", "-q", "-r", "--force", "--ignore-unmatch", "--", ...normalizedPaths],
          {
            cwd: ctx.repoRoot,
            timeout: 15000
          }
        );
      }
    } catch (err) {
      throw new Error(formatGitCommandError(err, "取消暂存失败"));
    }
  });

  return { ok: true, folderId, unstaged: normalizedPaths };
}

export async function discardGitFiles(
  folderId: string,
  folderPath: string,
  items: GitDiscardFileItem[]
): Promise<{ ok: true; folderId: string; discarded: string[] }> {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("请至少选择一个要放弃更改的文件");
  }
  if (items.length > MAX_BATCH_PATHS) {
    throw new Error(`单次最多放弃 ${MAX_BATCH_PATHS} 个文件的更改`);
  }

  const ctx = await inspectGitRepoContext(folderPath, true);
  const normalizedItems = new Map<string, GitDiscardFileItem>();
  for (const item of items) {
    if (!item || typeof item !== "object") {
      throw new Error("无效的放弃文件参数");
    }
    const norm = normalizeGitRelPath(ctx.repoRoot, item.path);
    assertNoEscapingLeafSymlink(ctx.repoRoot, norm);
    if (!normalizedItems.has(norm)) {
      normalizedItems.set(norm, {
        path: norm,
        ...(typeof item.mtimeMs === "number" ? { mtimeMs: item.mtimeMs } : {}),
        ...(typeof item.size === "number" ? { size: item.size } : {})
      });
    }
  }

  const targetPaths = [...normalizedItems.keys()];

  await runWithGitLock(`index:${ctx.gitDirReal}`, async () => {
    const statusRes = await execFileAsync(
      "git",
      ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "-uall", "--", ...targetPaths],
      {
        cwd: ctx.repoRoot,
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024
      }
    );

    const liveStatus = new Map<string, { x: string; y: string }>();
    const tokens = statusRes.stdout.split("\0").filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i]!;
      if (entry.length < 4) continue;
      const x = entry[0]!;
      const y = entry[1]!;
      const filePath = entry.slice(3);
      if (x === "R" || x === "C" || y === "R" || y === "C") {
        i++;
      }
      liveStatus.set(filePath, { x, y });
    }

    const untrackedToRemove: string[] = [];
    const trackedToRestore: string[] = [];

    for (const [normPath, spec] of normalizedItems) {
      const absPath = join(ctx.repoRoot, normPath);
      let lstatInfo: ReturnType<typeof lstatSync> | null = null;
      try {
        lstatInfo = lstatSync(absPath);
      } catch {
        lstatInfo = null;
      }

      if (lstatInfo) {
        if (spec.mtimeMs === undefined || spec.size === undefined) {
          throw new FileConflictError(`缺少文件 ${normPath} 的最新磁盘状态校验信息，请刷新 Git 状态后再操作`);
        }
        if (Math.abs(lstatInfo.mtimeMs - spec.mtimeMs) >= MTIME_TOLERANCE_MS) {
          throw new FileConflictError(`文件 ${normPath} 在工作区已被外部修改，请刷新 Git 状态后再操作`);
        }
        if (lstatInfo.size !== spec.size) {
          throw new FileConflictError(`文件 ${normPath} 大小已变化，请刷新 Git 状态后再操作`);
        }
      } else if (spec.mtimeMs !== undefined || spec.size !== undefined) {
        throw new FileConflictError(`文件 ${normPath} 已被移除，请刷新 Git 状态后再操作`);
      }

      const stEntry = liveStatus.get(normPath);
      if (!stEntry) continue;

      if (stEntry.x === "?" && stEntry.y === "?") {
        if (lstatInfo) {
          if (lstatInfo.isDirectory()) {
            throw new ForbiddenPathError(`拒绝删除目录：${normPath}`);
          }
          untrackedToRemove.push(absPath);
        }
      } else if (stEntry.y !== " ") {
        trackedToRestore.push(normPath);
      }
    }

    for (const absPath of untrackedToRemove) {
      unlinkSync(absPath);
    }

    if (trackedToRestore.length > 0) {
      try {
        await execFileAsync("git", ["--literal-pathspecs", "checkout", "--", ...trackedToRestore], {
          cwd: ctx.repoRoot,
          timeout: 15000
        });
      } catch (err) {
        throw new Error(formatGitCommandError(err, "放弃工作区更改失败"));
      }
    }
  });

  return { ok: true, folderId, discarded: targetPaths };
}

function runGitCommitStdin(repoRoot: string, message: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("git", ["commit", "-F", "-"], {
      cwd: repoRoot,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {}
      rejectPromise(new Error("Git commit 执行超时（可能被交互式 hook 阻塞）"));
    }, 30_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise();
        return;
      }
      const detail = stderr.trim() || stdout.trim() || `git commit 退出码 ${code}`;
      rejectPromise(new Error(detail));
    });

    child.stdin.write(message, "utf8");
    child.stdin.end();
  });
}

export async function commitStagedChanges(
  folderId: string,
  folderPath: string,
  message: string,
  expectedFingerprint: string
): Promise<GitCommitResult> {
  const trimmed = typeof message === "string" ? message.trim() : "";
  if (!trimmed) {
    throw new Error("请填写 Commit 说明");
  }
  const fp = typeof expectedFingerprint === "string" ? expectedFingerprint.trim() : "";
  if (!fp) {
    throw new Error("缺少暂存区指纹，请先刷新 Git 状态");
  }

  const ctx = await inspectGitRepoContext(folderPath, true);

  return runWithRefsAndIndexLock(ctx, async () => {
    const headHash = await readHeadHash(ctx.repoRoot);
    const liveFingerprint = await computeGitIndexFingerprint(ctx.repoRoot, headHash);
    if (liveFingerprint !== fp) {
      throw new FileConflictError("暂存区或 HEAD 自预览以来已变化，请刷新后再提交。");
    }

    const stagedCheck = headHash
      ? await execFileAsync("git", ["diff", "--cached", "--name-only", "-z"], {
          cwd: ctx.repoRoot,
          timeout: 5000
        })
      : await execFileAsync("git", ["ls-files", "--stage", "-z"], {
          cwd: ctx.repoRoot,
          timeout: 5000
        });
    if (!stagedCheck.stdout.trim()) {
      throw new Error("暂存区为空，请先暂存至少一个文件后再提交");
    }

    await runGitCommitStdin(ctx.repoRoot, `${trimmed}\n`);

    const logRes = await execFileAsync("git", ["log", "-1", "--format=%H%n%h%n%s"], {
      cwd: ctx.repoRoot,
      timeout: 5000
    });
    const [commitHash = "", shortHash = "", summary = trimmed.split(/\r?\n/)[0] || ""] = logRes.stdout
      .trimEnd()
      .split(/\r?\n/);

    return {
      ok: true,
      commitHash,
      shortHash,
      summary,
      folderId
    };
  });
}
