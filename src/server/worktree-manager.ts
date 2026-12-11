import { execFile, spawn, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { canonicalRealpath, isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { killPidTree } from "../platform/process.js";
import { resolvePosixShell } from "../platform/shell.js";
import type {
  WorktreeBringBackResult,
  WorktreeCleanupCheck,
  WorktreeDiffSummary,
  WorktreeRecord,
  WorktreeSetupRunResult,
  WorktreeSetupScriptInfo
} from "../shared/types.js";
import { runWithGitRepoIndexLock, runWithGitRepoRefsLock } from "./git-ops.js";
import { FileConflictError, ForbiddenPathError, hasSymlinkSegment } from "./workspace-inspector.js";
import type { WorktreeStore } from "./worktree-store.js";

const execFilePromise = promisify(execFile);

function execFileAsync(file: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding) {
  return execFilePromise(file, args, { ...options, windowsHide: true });
}

const WORKTREE_SETUP_REL_PATH = ".pi/worktree-setup.sh";
const MAX_SETUP_PREVIEW_BYTES = 64 * 1024;
const MAX_SETUP_OUTPUT_BYTES = 128 * 1024;
const SETUP_TIMEOUT_MS = 60_000;

export const WORKTREE_FOLDER_PREFIX = "wt:";

export function worktreeFolderId(worktreeId: string): string {
  return `${WORKTREE_FOLDER_PREFIX}${worktreeId}`;
}

export function parseWorktreeFolderId(folderId?: string): string | null {
  if (!folderId || !folderId.startsWith(WORKTREE_FOLDER_PREFIX)) return null;
  const id = folderId.slice(WORKTREE_FOLDER_PREFIX.length).trim();
  return id || null;
}

function formatGitError(err: unknown, fallback: string): string {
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

function slugifyBranchSegment(raw?: string): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/\/+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-./]+|[-./]+$/g, "")
    .slice(0, 32);
  return cleaned || "task";
}

function parsePorcelainPaths(stdout: string): string[] {
  const out: string[] = [];
  const tokens = stdout.split("\0").filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]!;
    if (entry.length < 4) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    out.push(entry.slice(3));
    if (x === "R" || x === "C" || y === "R" || y === "C") i++;
  }
  return out;
}

function parseOnelineCommits(stdout: string): Array<{ hash: string; subject: string }> {
  const out: Array<{ hash: string; subject: string }> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sp = trimmed.indexOf(" ");
    if (sp < 0) {
      out.push({ hash: trimmed, subject: "" });
    } else {
      out.push({ hash: trimmed.slice(0, sp), subject: trimmed.slice(sp + 1).trim() });
    }
  }
  return out;
}

export function inspectWorktreeSetupScript(
  worktreePath: string,
  approvedHash?: string,
  ranAt?: number
): WorktreeSetupScriptInfo | null {
  if (!existsSync(worktreePath)) return null;
  const rootReal = canonicalRealpath(worktreePath);
  const scriptAbs = resolve(rootReal, WORKTREE_SETUP_REL_PATH);
  if (!isPathInsideDir(rootReal, scriptAbs)) return null;
  if (!existsSync(scriptAbs)) return null;
  if (hasSymlinkSegment(rootReal, WORKTREE_SETUP_REL_PATH)) {
    throw new ForbiddenPathError("拒绝读取或执行符号链接形式的 .pi/worktree-setup.sh 脚本");
  }
  const st = lstatSync(scriptAbs);
  if (!st.isFile() || st.isSymbolicLink()) return null;

  const rawBuf = readFileSync(scriptAbs);
  const sha256 = crypto.createHash("sha256").update(rawBuf).digest("hex");
  const truncated = rawBuf.byteLength > MAX_SETUP_PREVIEW_BYTES;
  const content = (truncated ? rawBuf.subarray(0, MAX_SETUP_PREVIEW_BYTES) : rawBuf).toString("utf8");

  return {
    relPath: WORKTREE_SETUP_REL_PATH,
    sha256,
    content,
    truncated,
    alreadyApproved: Boolean(approvedHash && approvedHash === sha256),
    ...(ranAt ? { ranAt } : {})
  };
}

export async function createIsolatedWorktree(options: {
  store: WorktreeStore;
  worktreesBaseDir: string;
  projectId: string;
  sourceFolderId: string;
  sourceFolderPath: string;
  taskLabel?: string;
  baseBranch?: string;
}): Promise<{ worktree: WorktreeRecord; setupScript: WorktreeSetupScriptInfo | null }> {
  let toplevelRaw = "";
  try {
    const check = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree", "--show-toplevel"], {
      cwd: options.sourceFolderPath,
      timeout: 5000
    });
    const lines = check.stdout.trim().split(/\r?\n/);
    if (lines[0]?.trim() !== "true" || !lines[1]) {
      throw new Error("当前目录不是 Git 仓库，无法创建隔离 Worktree。");
    }
    toplevelRaw = lines[1].trim();
  } catch (err) {
    if (err instanceof Error && err.message.includes("无法创建隔离")) throw err;
    throw new Error("当前目录不是 Git 仓库，无法创建隔离 Worktree。");
  }

  const folderReal = canonicalRealpath(options.sourceFolderPath);
  const toplevelReal = canonicalRealpath(toplevelRaw);
  if (!pathsEqual(folderReal, toplevelReal)) {
    throw new ForbiddenPathError(
      `拒绝在仓库子目录创建 Worktree：请先将仓库根目录（${basename(toplevelReal)}）加入项目后再创建隔离会话。`
    );
  }

  let headCommit = "";
  try {
    const rev = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
      cwd: folderReal,
      timeout: 5000
    });
    headCommit = rev.stdout.trim();
  } catch {
    headCommit = "";
  }
  if (!headCommit) {
    throw new Error("当前 Git 仓库尚无初始提交（unborn HEAD），请先完成首次提交后再创建隔离 Worktree。");
  }

  let currentBranch = "";
  try {
    const sym = await execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: folderReal,
      timeout: 4000
    });
    currentBranch = sym.stdout.trim();
  } catch {
    currentBranch = "HEAD";
  }

  const baseBranch = options.baseBranch?.trim() || currentBranch || "HEAD";
  if (baseBranch.startsWith("-")) {
    throw new Error("无效的基线分支名。");
  }
  let baseCommit = headCommit;
  if (baseBranch !== "HEAD") {
    try {
      const refRev = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", baseBranch], {
        cwd: folderReal,
        timeout: 4000
      });
      baseCommit = refRev.stdout.trim() || headCommit;
    } catch {
      throw new Error(`找不到指定的基线分支：${baseBranch}`);
    }
  }

  const shortId = crypto.randomBytes(4).toString("hex");
  const worktreeId = `wt-${shortId}`;
  const slug = slugifyBranchSegment(options.taskLabel);
  const branchName = `pi/${slug}-${shortId}`;

  try {
    await execFileAsync("git", ["check-ref-format", "--branch", branchName], {
      cwd: folderReal,
      timeout: 4000
    });
  } catch {
    throw new Error(`生成的隔离分支名不合法：${branchName}`);
  }

  const projectWtRoot = join(options.worktreesBaseDir, options.projectId);
  mkdirSync(projectWtRoot, { recursive: true, mode: 0o700 });
  const targetPath = join(projectWtRoot, worktreeId);

  await runWithGitRepoRefsLock(folderReal, async () => {
    try {
      await execFileAsync("git", ["worktree", "add", "-b", branchName, targetPath, baseCommit], {
        cwd: folderReal,
        timeout: 30_000
      });
    } catch (err) {
      throw new Error(formatGitError(err, "创建 Git Worktree 失败"));
    }
  });

  const worktreeReal = canonicalRealpath(targetPath);
  const now = Date.now();
  const record = options.store.upsert({
    worktreeId,
    projectId: options.projectId,
    sourceFolderId: options.sourceFolderId,
    sourceRepoRoot: folderReal,
    worktreePath: worktreeReal,
    branchName,
    baseBranch,
    baseCommit,
    authorizedRoot: worktreeReal,
    ...(options.taskLabel?.trim() ? { taskLabel: options.taskLabel.trim() } : {}),
    status: "active",
    createdAt: now,
    updatedAt: now
  });

  const setupScript = inspectWorktreeSetupScript(worktreeReal);
  return { worktree: record, setupScript };
}

export async function runWorktreeSetupScript(
  store: WorktreeStore,
  record: WorktreeRecord,
  expectedSha256: string
): Promise<WorktreeSetupRunResult> {
  const expected = expectedSha256.trim().toLowerCase();
  if (!expected) {
    throw new Error("请提供经过核对的脚本 SHA-256 哈希后再授权执行。");
  }
  const scriptInfo = inspectWorktreeSetupScript(
    record.worktreePath,
    record.setupScriptApprovedHash,
    record.setupScriptRanAt
  );
  if (!scriptInfo) {
    throw new Error("当前隔离工作区中不存在 .pi/worktree-setup.sh 脚本。");
  }
  if (scriptInfo.sha256.toLowerCase() !== expected) {
    throw new FileConflictError("初始化脚本内容已变化（SHA-256 不匹配），请重新查看脚本后再单次授权执行。");
  }

  const rootReal = canonicalRealpath(record.worktreePath);
  const shellBin = resolvePosixShell();

  const execRes = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolvePromise, rejectPromise) => {
    const child = spawn(shellBin, [WORKTREE_SETUP_REL_PATH], {
      cwd: rootReal,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      killPidTree(child.pid, { signal: "SIGTERM", killGroup: process.platform !== "win32" });
      rejectPromise(new Error("执行 .pi/worktree-setup.sh 超时（60s）"));
    }, SETUP_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      if (Buffer.byteLength(stdout, "utf8") < MAX_SETUP_OUTPUT_BYTES) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (Buffer.byteLength(stderr, "utf8") < MAX_SETUP_OUTPUT_BYTES) {
        stderr += chunk.toString("utf8");
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ exitCode: code ?? 1, stdout, stderr });
    });
  });

  const ranAt = Date.now();
  const latest = store.get(record.worktreeId) ?? record;
  const updated = store.upsert({
    ...latest,
    ...(execRes.exitCode === 0 ? { setupScriptApprovedHash: scriptInfo.sha256 } : {}),
    setupScriptRanAt: ranAt
  });

  return {
    ok: execRes.exitCode === 0,
    exitCode: execRes.exitCode,
    stdout: execRes.stdout.slice(0, MAX_SETUP_OUTPUT_BYTES),
    stderr: execRes.stderr.slice(0, MAX_SETUP_OUTPUT_BYTES),
    sha256: scriptInfo.sha256,
    ranAt,
    worktree: updated
  };
}

export async function inspectWorktreeDiff(record: WorktreeRecord): Promise<WorktreeDiffSummary> {
  if (!existsSync(record.worktreePath)) {
    throw new Error("隔离工作区目录已不存在，可能为孤儿 Worktree。");
  }
  if (!record.sourceRepoRoot || !existsSync(record.sourceRepoRoot)) {
    throw new Error("源 Git 仓库目录不存在，无法对比差异。");
  }

  const compareBase = record.baseBranch && record.baseBranch !== "HEAD" ? record.baseBranch : record.baseCommit;
  const compareRange = `${compareBase}..${record.branchName}`;

  const [logRes, statRes, wtStatusRes, srcStatusRes, srcBranchRes, wtBranchRes] = await Promise.all([
    execFileAsync("git", ["log", "--oneline", compareRange], {
      cwd: record.sourceRepoRoot,
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024
    }),
    execFileAsync("git", ["diff", "--stat", compareRange], {
      cwd: record.sourceRepoRoot,
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024
    }),
    execFileAsync("git", ["status", "--porcelain=v1", "-z", "-uall"], {
      cwd: record.worktreePath,
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024
    }),
    execFileAsync("git", ["status", "--porcelain=v1", "-z", "-uall"], {
      cwd: record.sourceRepoRoot,
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024
    }),
    execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: record.sourceRepoRoot,
      timeout: 4000
    }).catch(() => ({ stdout: "HEAD" })),
    execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
      cwd: record.worktreePath,
      timeout: 4000
    }).catch(() => ({ stdout: "HEAD" }))
  ]);

  const aheadCommits = parseOnelineCommits(logRes.stdout);
  const uncommittedFiles = parsePorcelainPaths(wtStatusRes.stdout);
  const sourceDirtyFiles = parsePorcelainPaths(srcStatusRes.stdout);
  const sourceCurrentBranch = srcBranchRes.stdout.trim() || "HEAD";
  const wtCurrentBranch = wtBranchRes.stdout.trim() || "HEAD";
  const sourceClean = sourceDirtyFiles.length === 0;

  let blockedReason: string | undefined;
  if (uncommittedFiles.length > 0) {
    blockedReason = `隔离工作区还有 ${uncommittedFiles.length} 个未提交改动，请先在工作台 Git 面板提交后再回流。`;
  } else if (wtCurrentBranch !== record.branchName) {
    blockedReason = `隔离工作区当前不在预期的分支 ${record.branchName}（当前：${wtCurrentBranch}），已拒绝自动回流。`;
  } else if (aheadCommits.length === 0) {
    blockedReason = "当前隔离分支尚无领先于基线的新提交可回流。";
  } else if (!sourceClean) {
    blockedReason = `母项目工作区有 ${sourceDirtyFiles.length} 个未提交改动，为避免覆盖本地工作已禁止自动回流。`;
  } else if (!record.baseBranch || record.baseBranch === "HEAD" || sourceCurrentBranch === "HEAD") {
    blockedReason = "母项目处于游离 HEAD 状态，请先在母仓库切换到具名本地分支后再回流。";
  } else if (sourceCurrentBranch !== record.baseBranch) {
    blockedReason = `母项目当前处于分支 ${sourceCurrentBranch}（创建隔离时基线为 ${record.baseBranch}），请先切回目标分支再回流。`;
  }

  return {
    worktreeId: record.worktreeId,
    branchName: record.branchName,
    baseBranch: record.baseBranch,
    baseCommit: record.baseCommit,
    aheadCommits,
    diffStat: statRes.stdout.trim(),
    uncommittedFiles,
    sourceCurrentBranch,
    sourceClean,
    sourceDirtyFiles,
    canBringBack: !blockedReason,
    ...(blockedReason ? { blockedReason } : {})
  };
}

export async function bringBackWorktree(
  store: WorktreeStore,
  record: WorktreeRecord
): Promise<WorktreeBringBackResult> {
  if (!existsSync(record.worktreePath) || !record.sourceRepoRoot || !existsSync(record.sourceRepoRoot)) {
    throw new Error("隔离工作区或源仓库目录不存在，无法执行回流。");
  }

  return runWithGitRepoRefsLock(record.sourceRepoRoot, () =>
    runWithGitRepoIndexLock(record.sourceRepoRoot, async () => {
      const diff = await inspectWorktreeDiff(record);
      if (!diff.canBringBack) {
        throw new FileConflictError(diff.blockedReason || "当前状态不满足安全回流条件。");
      }

      try {
        await execFileAsync("git", ["merge", "--no-edit", record.branchName], {
          cwd: record.sourceRepoRoot,
          timeout: 20_000
        });
      } catch (err) {
        // Conservative guarantee: always abort failed merge so parent repo stays 100% clean.
        await execFileAsync("git", ["merge", "--abort"], {
          cwd: record.sourceRepoRoot,
          timeout: 8000
        }).catch(() => {});
        const detail = formatGitError(err, "合并冲突");
        throw new FileConflictError(
          `回流合入时发生冲突，已自动中止合并并保持母工作区干净；请在终端手动执行 git merge ${record.branchName} 解决冲突：\n${detail}`
        );
      }

      const logRes = await execFileAsync("git", ["log", "-1", "--format=%H%n%h%n%s"], {
        cwd: record.sourceRepoRoot,
        timeout: 5000
      });
      const [mergedCommit = "", shortHash = "", summary = `Merged ${record.branchName}`] = logRes.stdout
        .trimEnd()
        .split(/\r?\n/);

      const latest = store.get(record.worktreeId) ?? record;
      const updated = store.upsert({
        ...latest,
        status: "merged"
      });

      return {
        ok: true,
        mergedCommit,
        shortHash,
        summary,
        worktree: updated
      };
    })
  );
}

export async function inspectWorktreeCleanup(
  record: WorktreeRecord,
  runtimeState: { hasActiveSession: boolean; isBusy: boolean }
): Promise<WorktreeCleanupCheck> {
  const warnings: string[] = [];
  let uncommittedFiles: string[] = [];
  let ignoredFiles: string[] = [];
  let unmergedCommits: Array<{ hash: string; subject: string }> = [];

  if (runtimeState.isBusy) {
    warnings.push("隔离会话正在运行或等待确认，请先停止任务后再清理。");
  }

  let inspectionFailed = false;

  if (existsSync(record.worktreePath)) {
    try {
      const [statusRes, ignoredRes] = await Promise.all([
        execFileAsync("git", ["status", "--porcelain=v1", "-z", "-uall"], {
          cwd: record.worktreePath,
          timeout: 8000,
          maxBuffer: 4 * 1024 * 1024
        }),
        execFileAsync("git", ["status", "--porcelain=v1", "-z", "--ignored=matching", "-uall"], {
          cwd: record.worktreePath,
          timeout: 8000,
          maxBuffer: 4 * 1024 * 1024
        }).catch(() => ({ stdout: "" }))
      ]);
      uncommittedFiles = parsePorcelainPaths(statusRes.stdout);
      ignoredFiles = ignoredRes.stdout
        .split("\0")
        .filter((entry) => entry.startsWith("!! "))
        .map((entry) => entry.slice(3));

      if (uncommittedFiles.length > 0) {
        warnings.push(`存在 ${uncommittedFiles.length} 个未提交/未跟踪文件，清理将永久丢失这些改动。`);
      }
      if (ignoredFiles.length > 0) {
        warnings.push(`存在 ${ignoredFiles.length} 个被 .gitignore 忽略的本地文件（如构建产物或本地配置）。`);
      }
    } catch {
      inspectionFailed = true;
      warnings.push("无法读取隔离工作区 Git 状态（可能仓库已损坏或变更过大），为防丢失改动已要求显式强制确认。");
    }
  }

  if (record.sourceRepoRoot && existsSync(record.sourceRepoRoot) && record.branchName && !record.branchName.startsWith("orphan/")) {
    const baseRef = record.baseBranch && record.baseBranch !== "HEAD" ? record.baseBranch : record.baseCommit;
    if (baseRef) {
      try {
        const unmergedRes = await execFileAsync(
          "git",
          ["log", "--oneline", `${baseRef}..${record.branchName}`],
          { cwd: record.sourceRepoRoot, timeout: 6000, maxBuffer: 4 * 1024 * 1024 }
        );
        unmergedCommits = parseOnelineCommits(unmergedRes.stdout);
        if (unmergedCommits.length > 0) {
          warnings.push(`分支 ${record.branchName} 仍有 ${unmergedCommits.length} 个尚未合入 ${baseRef} 的提交。`);
        }
      } catch {
        inspectionFailed = true;
        warnings.push(`无法核对分支 ${record.branchName} 相对于基线 ${baseRef} 的未合入提交，请确认后再强制清理。`);
      }
    }
  }

  const safeToRemove = !runtimeState.isBusy && !inspectionFailed && uncommittedFiles.length === 0 && unmergedCommits.length === 0;
  return {
    worktreeId: record.worktreeId,
    hasActiveSession: runtimeState.hasActiveSession,
    isBusy: runtimeState.isBusy,
    uncommittedFiles,
    ignoredFiles,
    unmergedCommits,
    safeToRemove,
    warnings
  };
}

export async function removeIsolatedWorktree(options: {
  store: WorktreeStore;
  worktreesBaseDir: string;
  record: WorktreeRecord;
  force?: boolean;
  deleteBranch?: boolean;
  hasActiveSession: boolean;
  isBusy: boolean;
  stopIdleSession: () => Promise<void>;
}): Promise<{ ok: true; worktreeId: string; removedBranch: boolean }> {
  if (options.isBusy) {
    throw new FileConflictError("隔离会话正在运行或等待输入，禁止删除；请先停止或等待任务结束。");
  }

  const check = await inspectWorktreeCleanup(options.record, {
    hasActiveSession: options.hasActiveSession,
    isBusy: options.isBusy
  });

  if (!options.force && !check.safeToRemove) {
    throw new FileConflictError(
      `隔离工作区不满足安全移除条件（未提交：${check.uncommittedFiles.length}，未合入提交：${check.unmergedCommits.length}）；请先核对或确认强制清理。`
    );
  }

  await options.stopIdleSession();

  const lockRoot =
    options.record.sourceRepoRoot && existsSync(options.record.sourceRepoRoot)
      ? options.record.sourceRepoRoot
      : options.worktreesBaseDir;

  let removedBranch = false;

  await runWithGitRepoRefsLock(lockRoot, async () => {
    const wtExists = existsSync(options.record.worktreePath);
    const hasSource = Boolean(options.record.sourceRepoRoot && existsSync(options.record.sourceRepoRoot));

    if (wtExists && hasSource) {
      try {
        const args = options.force
          ? ["worktree", "remove", "--force", options.record.worktreePath]
          : ["worktree", "remove", options.record.worktreePath];
        await execFileAsync("git", args, {
          cwd: options.record.sourceRepoRoot,
          timeout: 20_000
        });
      } catch (err) {
        if (options.record.status === "orphan" || options.force) {
          const baseReal = existsSync(options.worktreesBaseDir)
            ? canonicalRealpath(options.worktreesBaseDir)
            : resolve(options.worktreesBaseDir);
          const wtResolved = existsSync(options.record.worktreePath)
            ? canonicalRealpath(options.record.worktreePath)
            : resolve(options.record.worktreePath);
          if (isPathInsideDir(baseReal, wtResolved)) {
            rmSync(wtResolved, { recursive: true, force: true });
          }
          await execFileAsync("git", ["worktree", "prune"], {
            cwd: options.record.sourceRepoRoot,
            timeout: 10_000
          }).catch(() => {});
        } else {
          throw new Error(formatGitError(err, "移除 Git Worktree 失败"));
        }
      }
    } else if (wtExists) {
      const baseReal = existsSync(options.worktreesBaseDir)
        ? canonicalRealpath(options.worktreesBaseDir)
        : resolve(options.worktreesBaseDir);
      const wtResolved = existsSync(options.record.worktreePath)
        ? canonicalRealpath(options.record.worktreePath)
        : resolve(options.record.worktreePath);
      if (isPathInsideDir(baseReal, wtResolved)) {
        rmSync(wtResolved, { recursive: true, force: true });
      }
    } else if (hasSource) {
      await execFileAsync("git", ["worktree", "prune"], {
        cwd: options.record.sourceRepoRoot,
        timeout: 10_000
      }).catch(() => {});
    }

    if (options.deleteBranch && hasSource && options.record.branchName && !options.record.branchName.startsWith("orphan/")) {
      try {
        await execFileAsync("git", ["branch", options.force ? "-D" : "-d", options.record.branchName], {
          cwd: options.record.sourceRepoRoot,
          timeout: 8000
        });
        removedBranch = true;
      } catch {
        removedBranch = false;
      }
    }
  });

  options.store.remove(options.record.worktreeId);
  return { ok: true, worktreeId: options.record.worktreeId, removedBranch };
}
