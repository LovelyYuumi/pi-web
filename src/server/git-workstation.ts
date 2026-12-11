import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { isPathInsideDir } from "../platform/paths.js";
import type {
  GitCommitDiffResponse,
  GitCommitFilesResponse,
  GitCompareDiffResponse,
  GitCompareFileEntry,
  GitCompareFilesResponse,
  GitDeleteBranchResult,
  GitFetchResult,
  GitLogCommit,
  GitLogRefPill,
  GitLogResponse,
  GitPullMode,
  GitSyncActionResult
} from "../shared/types.js";
import { formatGitCommandError, inspectGitRepoContext, runWithRefsAndIndexLock } from "./git-ops.js";
import { computeUnifiedDiff } from "./turn-diff.js";
import { isBlockedSecretFile } from "./turn-file-store.js";
import { ForbiddenPathError, isRedactedConfigFile } from "./workspace-inspector.js";

const execFilePromise = promisify(execFile);

function execFileAsync(file: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding) {
  return execFilePromise(file, args, { ...options, windowsHide: true });
}

const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const WORKTREE_SENTINEL = "WORKTREE";
const MAX_DIFF_BYTES = 256 * 1024;
const MAX_UNTRACKED_COUNT_BYTES = 256 * 1024;
const MAX_UNTRACKED_LINE_COUNT_FILES = 60;
const MAX_GIT_BUFFER = 8 * 1024 * 1024;
const CONTROL_OR_SPACE_RE = /[\x00-\x1f\x7f\s]/;
const COMMIT_HASH_RE = /^[0-9a-fA-F]{4,40}$/;

function validateGitRef(raw: unknown, label: string): string {
  const ref = typeof raw === "string" ? raw.trim() : "";
  if (
    !ref ||
    ref.startsWith("-") ||
    ref.includes("..") ||
    ref.includes("@{") ||
    ref.includes("\\") ||
    CONTROL_OR_SPACE_RE.test(ref)
  ) {
    throw new Error(`无效的 ${label} 引用：${ref || "(空)"}`);
  }
  return ref;
}

function validateGitRelPath(raw: unknown): string {
  const p = typeof raw === "string" ? raw.trim().replace(/\\/g, "/") : "";
  if (
    !p ||
    p === "." ||
    p.startsWith("/") ||
    p.endsWith("/") ||
    p.includes("\0") ||
    p.split("/").some((seg) => !seg || seg === "." || seg === "..")
  ) {
    throw new ForbiddenPathError("无效的仓库相对路径");
  }
  return p;
}

function assertSensitiveGitPathAllowed(repoRoot: string, relPath: string): void {
  const absTarget = resolve(repoRoot, relPath);
  if (isPathInsideDir(repoRoot, absTarget) && (isBlockedSecretFile(absTarget) || isRedactedConfigFile(absTarget))) {
    throw new ForbiddenPathError("出于安全红线保护，禁止预览该敏感文件的差异内容");
  }
}

function assertSingleFileGitDiff(patch: string, expectedRel: string, repoRoot: string): void {
  if (!patch) return;
  const headers = patch.split(/\r?\n/).filter((line) => line.startsWith("diff --git "));
  if (headers.length === 0) return;
  if (headers.length !== 1) {
    throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
  }
  const header = headers[0]!;
  if (header === `diff --git a/${expectedRel} b/${expectedRel}`) {
    assertSensitiveGitPathAllowed(repoRoot, expectedRel);
    return;
  }
  const bSuffix = ` b/${expectedRel}`;
  if (header.startsWith("diff --git a/") && header.endsWith(bSuffix)) {
    const oldPath = header.slice("diff --git a/".length, header.length - bSuffix.length);
    if (oldPath && !oldPath.includes("\0")) {
      assertSensitiveGitPathAllowed(repoRoot, oldPath);
      assertSensitiveGitPathAllowed(repoRoot, expectedRel);
      return;
    }
  }
  const aPrefix = `diff --git a/${expectedRel} b/`;
  if (header.startsWith(aPrefix)) {
    const newPath = header.slice(aPrefix.length);
    if (newPath && !newPath.includes("\0")) {
      assertSensitiveGitPathAllowed(repoRoot, expectedRel);
      assertSensitiveGitPathAllowed(repoRoot, newPath);
      return;
    }
  }
  throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
}

async function execGitSingleFileDiff(
  rangeArgs: readonly string[],
  relPath: string,
  repoRoot: string,
  fullContext: boolean | undefined,
  execOpts: { cwd: string; timeout: number; maxBuffer: number; signal?: AbortSignal }
): Promise<{ stdout: string; maxBufferClipped: boolean }> {
  // Pre-verify via --name-only so a directory pathspec (even one deleted from the worktree)
  // can never expand into descendant files or secrets before generating a -U999999 patch.
  const nameOnlyRes = await execFileAsync(
    "git",
    ["--no-optional-locks", "-c", "core.quotepath=false", "--literal-pathspecs", "diff", "--name-only", "-z", ...rangeArgs, "--", relPath],
    execOpts
  );
  const touched = nameOnlyRes.stdout.split("\0").filter(Boolean);
  for (const file of touched) {
    assertSensitiveGitPathAllowed(repoRoot, file);
    if (file !== relPath) {
      throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
    }
  }

  const contextArg = fullContext ? "-U999999" : "-U3";
  const diffArgs = [
    "--no-optional-locks",
    "-c",
    "core.quotepath=false",
    "--literal-pathspecs",
    "diff",
    "--no-color",
    contextArg,
    ...rangeArgs,
    "--",
    relPath
  ];
  try {
    const diffRes = await execFileAsync("git", diffArgs, execOpts);
    assertSingleFileGitDiff(diffRes.stdout, relPath, repoRoot);
    return { stdout: diffRes.stdout, maxBufferClipped: false };
  } catch (error) {
    if (error instanceof ForbiddenPathError) throw error;
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
      "stdout" in error &&
      typeof error.stdout === "string"
    ) {
      assertSingleFileGitDiff(error.stdout, relPath, repoRoot);
      return { stdout: error.stdout, maxBufferClipped: true };
    }
    throw error;
  }
}

function normalizeStatusCode(raw: string): GitCompareFileEntry["status"] {
  const ch = raw.charAt(0).toUpperCase();
  if (ch === "A" || ch === "M" || ch === "D" || ch === "R" || ch === "C" || ch === "T" || ch === "U") {
    return ch;
  }
  return "M";
}

function parseNameStatusZ(stdout: string): Map<string, { status: GitCompareFileEntry["status"]; oldPath?: string }> {
  const map = new Map<string, { status: GitCompareFileEntry["status"]; oldPath?: string }>();
  const tokens = stdout.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++];
    if (!code) continue;
    const status = normalizeStatusCode(code);
    if (status === "R" || status === "C") {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (newPath) {
        map.set(newPath, { status, ...(oldPath ? { oldPath } : {}) });
      }
    } else {
      const filePath = tokens[i++];
      if (filePath) {
        map.set(filePath, { status });
      }
    }
  }
  return map;
}

function parseNumstatZ(
  stdout: string,
  nameStatusMap: Map<string, { status: GitCompareFileEntry["status"]; oldPath?: string }>
): GitCompareFileEntry[] {
  const entries: GitCompareFileEntry[] = [];
  const seen = new Set<string>();
  const tokens = stdout.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i++];
    if (!token) continue;
    const firstTab = token.indexOf("\t");
    const secondTab = firstTab === -1 ? -1 : token.indexOf("\t", firstTab + 1);
    if (firstTab === -1 || secondTab === -1) continue;
    const addRaw = token.slice(0, firstTab);
    const delRaw = token.slice(firstTab + 1, secondTab);
    const pathPart = token.slice(secondTab + 1);

    let filePath = pathPart;
    let oldPath: string | undefined;
    if (!pathPart) {
      // Rename/copy format in `git diff --numstat -z`: "<add>\t<del>\t\0<oldPath>\0<newPath>\0"
      oldPath = tokens[i++] || undefined;
      filePath = tokens[i++] || "";
    }
    if (!filePath) continue;

    const isBinary = addRaw === "-" || delRaw === "-";
    const added = isBinary ? null : Number.parseInt(addRaw, 10);
    const removed = isBinary ? null : Number.parseInt(delRaw, 10);
    const meta = nameStatusMap.get(filePath);
    seen.add(filePath);
    entries.push({
      path: filePath,
      ...(meta?.oldPath || oldPath ? { oldPath: meta?.oldPath || oldPath } : {}),
      status: meta?.status ?? "M",
      added: Number.isFinite(added) ? added : null,
      removed: Number.isFinite(removed) ? removed : null,
      isBinary
    });
  }

  for (const [filePath, meta] of nameStatusMap.entries()) {
    if (seen.has(filePath)) continue;
    entries.push({
      path: filePath,
      ...(meta.oldPath ? { oldPath: meta.oldPath } : {}),
      status: meta.status,
      added: null,
      removed: null,
      isBinary: false
    });
  }

  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

function bufferLooksBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function countBufferLines(buf: Buffer): number {
  if (buf.length === 0) return 0;
  let lines = 1;
  // Ignore a single trailing LF so line count matches `git diff --numstat`.
  const end = buf[buf.length - 1] === 0x0a ? buf.length - 1 : buf.length;
  if (end === 0) return 0;
  for (let i = 0; i < end; i++) {
    if (buf[i] === 0x0a) lines += 1;
  }
  return lines;
}

const MAX_FULL_DIFF_BYTES = 1024 * 1024;

function truncateDiffText(raw: string, maxBytes = MAX_DIFF_BYTES): { diff: string; truncated: boolean } {
  if (Buffer.byteLength(raw, "utf8") <= maxBytes) {
    return { diff: raw, truncated: false };
  }
  let end = Math.min(raw.length, maxBytes);
  while (end > 0 && Buffer.byteLength(raw.slice(0, end), "utf8") > maxBytes) {
    end -= Math.max(1024, Math.floor((Buffer.byteLength(raw.slice(0, end), "utf8") - maxBytes) / 2));
  }
  const nl = raw.lastIndexOf("\n", end);
  return {
    diff: raw.slice(0, nl > 0 ? nl : end),
    truncated: true
  };
}

function diffTextIndicatesBinary(diffText: string): boolean {
  return /^(?:Binary files .+ differ|GIT binary patch)$/m.test(diffText);
}

async function listConflictedFiles(repoRoot: string): Promise<string[]> {
  try {
    const res = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=U", "-z"],
      { cwd: repoRoot, timeout: 6000, maxBuffer: 2 * 1024 * 1024 }
    );
    return res.stdout.split("\0").filter(Boolean);
  } catch {
    return [];
  }
}

function detectInProgressOp(gitDirReal: string): "merge" | "rebase" | "cherry-pick" | null {
  if (existsSync(resolve(gitDirReal, "rebase-merge")) || existsSync(resolve(gitDirReal, "rebase-apply"))) {
    return "rebase";
  }
  if (existsSync(resolve(gitDirReal, "MERGE_HEAD"))) {
    return "merge";
  }
  if (existsSync(resolve(gitDirReal, "CHERRY_PICK_HEAD"))) {
    return "cherry-pick";
  }
  return null;
}

async function resolveDefaultBaseRef(cwd: string): Promise<string> {
  // Resolve origin/HEAD + common default branches in a single git spawn (critical on Windows).
  try {
    const res = await execFileAsync(
      "git",
      [
        "--no-optional-locks",
        "for-each-ref",
        "--format=%(refname)%09%(symref:short)",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
        "refs/remotes/origin/master",
        "refs/heads/main",
        "refs/heads/master"
      ],
      { cwd, timeout: 4000 }
    );
    const present = new Set<string>();
    let originHeadTarget = "";
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [refname = "", symTarget = ""] = line.split("\t");
      if (refname === "refs/remotes/origin/HEAD" && symTarget.trim()) {
        originHeadTarget = symTarget.trim();
      } else if (refname) {
        present.add(refname);
      }
    }
    if (originHeadTarget) return originHeadTarget;
    if (present.has("refs/remotes/origin/main")) return "origin/main";
    if (present.has("refs/remotes/origin/master")) return "origin/master";
    if (present.has("refs/heads/main")) return "main";
    if (present.has("refs/heads/master")) return "master";
  } catch {
    // Fall through to HEAD.
  }
  return "HEAD";
}

async function verifyCommitRefExists(cwd: string, ref: string, label: string): Promise<string> {
  try {
    const res = await execFileAsync("git", ["--no-optional-locks", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd,
      timeout: 4000
    });
    const hash = res.stdout.trim();
    if (!hash) throw new Error();
    return hash;
  } catch {
    throw new Error(`找不到 ${label} 引用：${ref}`);
  }
}

export async function fetchGitRemote(folderId: string, folderPath: string): Promise<GitFetchResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  let summary = "";
  await runWithRefsAndIndexLock(ctx, async () => {
    try {
      const res = await execFileAsync("git", ["fetch", "--all", "--prune"], {
        cwd: ctx.repoRoot,
        timeout: 45_000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      });
      const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n").trim();
      summary = output || "已从远端拉取最新引用";
    } catch (err) {
      throw new Error(formatGitCommandError(err, "执行 git fetch 失败"));
    }
  });
  return { ok: true, folderId, summary, pruned: true };
}

export async function pullGitBranch(
  folderId: string,
  folderPath: string,
  options: { mode?: GitPullMode } = {}
): Promise<GitSyncActionResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const mode: GitPullMode = options.mode === "rebase" || options.mode === "ff-only" ? options.mode : "merge";

  return runWithRefsAndIndexLock(ctx, async () => {
    const args =
      mode === "rebase"
        ? ["pull", "--rebase"]
        : mode === "ff-only"
          ? ["pull", "--ff-only"]
          : ["pull", "--no-rebase"];

    try {
      const res = await execFileAsync("git", args, {
        cwd: ctx.repoRoot,
        timeout: 60_000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" }
      });
      const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n").trim();
      return {
        ok: true,
        folderId,
        action: "pull",
        summary: output || "已拉取远端最新更改"
      };
    } catch (err) {
      const conflictFiles = await listConflictedFiles(ctx.repoRoot);
      const inProgress = detectInProgressOp(ctx.gitDirReal);
      if (conflictFiles.length > 0 || inProgress) {
        return {
          ok: false,
          folderId,
          action: "pull",
          conflicted: true,
          conflictFiles,
          summary: formatGitCommandError(err, "拉取时发生合并冲突，请处理冲突或中止操作")
        };
      }
      throw new Error(formatGitCommandError(err, "执行 git pull 失败"));
    }
  });
}

export async function mergeGitBranch(
  folderId: string,
  folderPath: string,
  options: { sourceRef: string }
): Promise<GitSyncActionResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const sourceRef = validateGitRef(options.sourceRef, "合并源分支");
  await verifyCommitRefExists(ctx.repoRoot, sourceRef, "合并源分支");

  return runWithRefsAndIndexLock(ctx, async () => {
    try {
      const res = await execFileAsync("git", ["merge", "--no-edit", sourceRef], {
        cwd: ctx.repoRoot,
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" }
      });
      const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n").trim();
      return {
        ok: true,
        folderId,
        action: "merge",
        summary: output || `已将 ${sourceRef} 合并到当前分支`
      };
    } catch (err) {
      const conflictFiles = await listConflictedFiles(ctx.repoRoot);
      const inProgress = detectInProgressOp(ctx.gitDirReal);
      if (conflictFiles.length > 0 || inProgress === "merge") {
        return {
          ok: false,
          folderId,
          action: "merge",
          conflicted: true,
          conflictFiles,
          summary: formatGitCommandError(err, `合并 ${sourceRef} 时发生冲突`)
        };
      }
      throw new Error(formatGitCommandError(err, `合并 ${sourceRef} 失败`));
    }
  });
}

export async function rebaseGitBranch(
  folderId: string,
  folderPath: string,
  options: { ontoRef: string }
): Promise<GitSyncActionResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const ontoRef = validateGitRef(options.ontoRef, "变基目标分支");
  await verifyCommitRefExists(ctx.repoRoot, ontoRef, "变基目标分支");

  return runWithRefsAndIndexLock(ctx, async () => {
    try {
      const res = await execFileAsync("git", ["rebase", ontoRef], {
        cwd: ctx.repoRoot,
        timeout: 45_000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" }
      });
      const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n").trim();
      return {
        ok: true,
        folderId,
        action: "rebase",
        summary: output || `已将当前分支变基到 ${ontoRef}`
      };
    } catch (err) {
      const conflictFiles = await listConflictedFiles(ctx.repoRoot);
      const inProgress = detectInProgressOp(ctx.gitDirReal);
      if (conflictFiles.length > 0 || inProgress === "rebase") {
        return {
          ok: false,
          folderId,
          action: "rebase",
          conflicted: true,
          conflictFiles,
          summary: formatGitCommandError(err, `变基到 ${ontoRef} 时发生冲突`)
        };
      }
      throw new Error(formatGitCommandError(err, `变基到 ${ontoRef} 失败`));
    }
  });
}

export async function abortGitInProgressOp(folderId: string, folderPath: string): Promise<GitSyncActionResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  return runWithRefsAndIndexLock(ctx, async () => {
    const op = detectInProgressOp(ctx.gitDirReal);
    if (!op) {
      throw new Error("当前没有进行中的合并或变基操作");
    }
    const args =
      op === "rebase"
        ? ["rebase", "--abort"]
        : op === "cherry-pick"
          ? ["cherry-pick", "--abort"]
          : ["merge", "--abort"];
    try {
      await execFileAsync("git", args, {
        cwd: ctx.repoRoot,
        timeout: 20_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      });
      const label = op === "rebase" ? "变基" : op === "cherry-pick" ? "拣选" : "合并";
      return {
        ok: true,
        folderId,
        action: "abort",
        summary: `已中止进行中的${label}并恢复工作区`
      };
    } catch (err) {
      throw new Error(formatGitCommandError(err, "中止操作失败"));
    }
  });
}

export async function deleteGitBranch(
  folderId: string,
  folderPath: string,
  options: { branch: string; force?: boolean }
): Promise<GitDeleteBranchResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const branch = validateGitRef(options.branch, "分支名");
  const force = Boolean(options.force);

  await runWithRefsAndIndexLock(ctx, async () => {
    let current = "";
    try {
      const sym = await execFileAsync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], {
        cwd: ctx.repoRoot,
        timeout: 4000
      });
      current = sym.stdout.trim();
    } catch {
      current = "";
    }
    if (current && current === branch) {
      throw new Error(`不能删除当前检出的分支：${branch}`);
    }

    try {
      await execFileAsync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: ctx.repoRoot,
        timeout: 4000
      });
    } catch {
      throw new Error(`找不到本地分支：${branch}`);
    }

    try {
      await execFileAsync("git", ["branch", force ? "-D" : "-d", "--", branch], {
        cwd: ctx.repoRoot,
        timeout: 15_000
      });
    } catch (err) {
      const msg = formatGitCommandError(err, `删除分支 ${branch} 失败`);
      if (!force && /not fully merged/i.test(msg)) {
        throw new Error(`分支 ${branch} 尚有未合并的提交；如需强制删除，请再次确认强制删除。`);
      }
      throw new Error(msg);
    }
  });

  return { ok: true, folderId, branch, forced: force };
}

export async function compareGitRefs(
  folderId: string,
  folderPath: string,
  options: { baseRef?: string; targetRef?: string; includeUntracked?: boolean; signal?: AbortSignal } = {}
): Promise<GitCompareFilesResponse> {
  const ctx = await inspectGitRepoContext(folderPath, false);
  const workCwd = ctx.repoRootAuthorized ? ctx.repoRoot : folderPath;

  const explicitBase = options.baseRef?.trim();
  const defaultBaseRef = explicitBase ? undefined : await resolveDefaultBaseRef(workCwd);
  const baseRef = explicitBase ? validateGitRef(explicitBase, "基准分支") : defaultBaseRef!;
  const rawTarget = options.targetRef?.trim() || WORKTREE_SENTINEL;
  const isWorktree = rawTarget === WORKTREE_SENTINEL;
  const includeUntracked = isWorktree && options.includeUntracked === true;
  const targetRef = isWorktree ? WORKTREE_SENTINEL : validateGitRef(rawTarget, "目标分支");

  await Promise.all([
    verifyCommitRefExists(workCwd, baseRef, "基准分支"),
    isWorktree ? Promise.resolve("") : verifyCommitRefExists(workCwd, targetRef, "目标分支")
  ]);

  const diffRange = isWorktree ? [baseRef] : [baseRef, targetRef];
  const execOpts = {
    cwd: workCwd,
    timeout: 15_000,
    maxBuffer: MAX_GIT_BUFFER,
    ...(options.signal ? { signal: options.signal } : {})
  };

  const [numstatRes, nameStatusRes, untrackedRes] = await Promise.all([
    execFileAsync("git", ["--no-optional-locks", "-c", "core.quotepath=false", "diff", "--numstat", "-z", ...diffRange], execOpts),
    execFileAsync("git", ["--no-optional-locks", "-c", "core.quotepath=false", "diff", "--name-status", "-z", ...diffRange], execOpts),
    includeUntracked
      ? execFileAsync(
          "git",
          ["--no-optional-locks", "-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard", "-z"],
          execOpts
        ).catch(() => ({ stdout: "" }))
      : Promise.resolve({ stdout: "" })
  ]);

  const nameStatusMap = parseNameStatusZ(nameStatusRes.stdout);
  const files = parseNumstatZ(numstatRes.stdout, nameStatusMap);
  const existingPaths = new Set(files.map((f) => f.path));

  if (includeUntracked && untrackedRes.stdout) {
    let countedUntracked = 0;
    for (const relPath of untrackedRes.stdout.split("\0")) {
      if (!relPath || existingPaths.has(relPath)) continue;
      let added: number | null = null;
      let isBinary = false;
      if (countedUntracked < MAX_UNTRACKED_LINE_COUNT_FILES) {
        const fullPath = resolve(ctx.repoRoot, relPath);
        if (isPathInsideDir(ctx.repoRoot, fullPath)) {
          try {
            const st = lstatSync(fullPath);
            if (st.isFile() && st.size <= MAX_UNTRACKED_COUNT_BYTES) {
              if (!isBlockedSecretFile(fullPath) && !isRedactedConfigFile(fullPath)) {
                countedUntracked += 1;
                const buf = readFileSync(fullPath);
                if (bufferLooksBinary(buf)) {
                  isBinary = true;
                } else {
                  added = countBufferLines(buf);
                }
              }
            }
          } catch {
            // Unreadable or deleted concurrently.
          }
        }
      }
      files.push({
        path: relPath,
        status: "U",
        added,
        removed: 0,
        isBinary,
        untracked: true
      });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
  }

  let totalAdded = 0;
  let totalRemoved = 0;
  for (const f of files) {
    if (typeof f.added === "number") totalAdded += f.added;
    if (typeof f.removed === "number") totalRemoved += f.removed;
  }

  return {
    folderId,
    baseRef,
    targetRef,
    defaultBaseRef,
    totalAdded,
    totalRemoved,
    files
  };
}

export async function getCompareFileDiff(
  folderId: string,
  folderPath: string,
  options: { baseRef: string; targetRef?: string; relPath: string; fullContext?: boolean; signal?: AbortSignal }
): Promise<GitCompareDiffResponse> {
  const ctx = await inspectGitRepoContext(folderPath, false);
  const workCwd = ctx.repoRootAuthorized ? ctx.repoRoot : folderPath;

  const baseRef = validateGitRef(options.baseRef, "基准分支");
  const rawTarget = options.targetRef?.trim() || WORKTREE_SENTINEL;
  const isWorktree = rawTarget === WORKTREE_SENTINEL;
  const targetRef = isWorktree ? WORKTREE_SENTINEL : validateGitRef(rawTarget, "目标分支");
  const relPath = validateGitRelPath(options.relPath);
  assertSensitiveGitPathAllowed(ctx.repoRoot, relPath);
  const absTarget = resolve(ctx.repoRoot, relPath);
  if (isPathInsideDir(ctx.repoRoot, absTarget) && existsSync(absTarget) && lstatSync(absTarget).isDirectory()) {
    throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
  }

  await Promise.all([
    verifyCommitRefExists(workCwd, baseRef, "基准分支"),
    isWorktree ? Promise.resolve("") : verifyCommitRefExists(workCwd, targetRef, "目标分支")
  ]);

  const execOpts = {
    cwd: workCwd,
    timeout: 15_000,
    maxBuffer: MAX_GIT_BUFFER,
    ...(options.signal ? { signal: options.signal } : {})
  };

  const rangeArgs = isWorktree ? [baseRef] : [baseRef, targetRef];
  const diffRes = await execGitSingleFileDiff(rangeArgs, relPath, ctx.repoRoot, options.fullContext, execOpts);
  let diffText = diffRes.stdout;
  let forceTruncated = diffRes.maxBufferClipped;
  let isUntracked = false;

  if (!diffText.trim() && isWorktree && isPathInsideDir(ctx.repoRoot, absTarget) && existsSync(absTarget)) {
    const lsCheck = await execFileAsync(
      "git",
      ["-c", "core.quotepath=false", "--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", relPath],
      execOpts
    ).catch(() => ({ stdout: "" }));
    if (lsCheck.stdout === `${relPath}\0`) {
      isUntracked = true;
      const st = lstatSync(absTarget);
      if (st.isFile() && !st.isSymbolicLink()) {
        if (st.size > MAX_DIFF_BYTES * 2) {
          return {
            folderId,
            baseRef,
            targetRef,
            relPath,
            diff: "",
            truncated: true,
            isBinary: false,
            isUntracked: true
          };
        }
        const buf = readFileSync(absTarget);
        if (bufferLooksBinary(buf)) {
          return {
            folderId,
            baseRef,
            targetRef,
            relPath,
            diff: "",
            truncated: false,
            isBinary: true,
            isUntracked: true
          };
        }
        const computed = computeUnifiedDiff({
          displayPath: relPath,
          beforeText: null,
          afterText: buf.toString("utf8"),
          ...(options.fullContext ? { maxOutputBytes: MAX_FULL_DIFF_BYTES } : {})
        });
        diffText = computed.diff;
        forceTruncated ||= computed.truncated;
      }
    }
  }

  if (diffTextIndicatesBinary(diffText)) {
    return {
      folderId,
      baseRef,
      targetRef,
      relPath,
      diff: "",
      truncated: false,
      isBinary: true,
      ...(isUntracked ? { isUntracked } : {})
    };
  }

  const { diff, truncated } = truncateDiffText(diffText, options.fullContext ? MAX_FULL_DIFF_BYTES : MAX_DIFF_BYTES);
  return {
    folderId,
    baseRef,
    targetRef,
    relPath,
    diff,
    truncated: truncated || forceTruncated,
    isBinary: false,
    ...(isUntracked ? { isUntracked } : {})
  };
}

function parseDecorateRefs(raw: string): GitLogRefPill[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const pills: GitLogRefPill[] = [];
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;
    if (token.startsWith("HEAD -> ")) {
      const branch = token.slice("HEAD -> ".length).trim();
      if (branch) pills.push({ name: branch, kind: "head" });
      continue;
    }
    if (token === "HEAD") {
      pills.push({ name: "HEAD", kind: "head" });
      continue;
    }
    if (token.startsWith("tag: ")) {
      const tag = token.slice("tag: ".length).trim();
      if (tag) pills.push({ name: tag, kind: "tag" });
      continue;
    }
    if (token.endsWith("/HEAD")) continue;
    if (token.includes("/")) {
      pills.push({ name: token, kind: "remote" });
    } else {
      pills.push({ name: token, kind: "local" });
    }
  }
  return pills;
}

export async function getGitLog(
  folderId: string,
  folderPath: string,
  options: {
    ref?: string;
    all?: boolean;
    query?: string;
    limit?: number;
    skip?: number;
    signal?: AbortSignal;
  } = {}
): Promise<GitLogResponse> {
  const ctx = await inspectGitRepoContext(folderPath, false);
  const workCwd = ctx.repoRootAuthorized ? ctx.repoRoot : folderPath;

  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 80)));
  const skip = Math.max(0, Math.floor(options.skip ?? 0));
  const useAll = Boolean(options.all);
  const query = typeof options.query === "string" ? options.query.trim() : "";

  if (!ctx.hasHead) {
    return { folderId, ref: useAll ? "--all" : "HEAD", commits: [], hasMore: false };
  }

  let refLabel = "HEAD";
  const revArgs: string[] = [];
  if (useAll) {
    refLabel = "--all";
    revArgs.push("--all");
  } else if (options.ref?.trim()) {
    const safeRef = validateGitRef(options.ref, "日志分支");
    await verifyCommitRefExists(workCwd, safeRef, "日志分支");
    refLabel = safeRef;
    revArgs.push(safeRef);
  } else {
    revArgs.push("HEAD");
  }

  const format = "%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1f%D%x1e";
  const execOpts = {
    cwd: workCwd,
    timeout: 15_000,
    maxBuffer: MAX_GIT_BUFFER,
    ...(options.signal ? { signal: options.signal } : {})
  };

  const runLog = async (extraArgs: string[]): Promise<GitLogCommit[]> => {
    const res = await execFileAsync(
      "git",
      [
        "--no-optional-locks",
        "-c",
        "core.quotepath=false",
        "log",
        "--topo-order",
        `--max-count=${limit + 1}`,
        `--skip=${skip}`,
        `--format=${format}`,
        ...extraArgs,
        ...revArgs
      ],
      execOpts
    );
    const records = res.stdout.split("\x1e");
    const parsed: GitLogCommit[] = [];
    for (const rec of records) {
      const cleaned = rec.replace(/^\r?\n/, "");
      if (!cleaned) continue;
      const fields = cleaned.split("\x1f");
      if (fields.length < 9) continue;
      const [hash, shortHash, parentsRaw, authorName, authorEmail, date, subject, bodyRaw, decorateRaw] = fields;
      if (!hash || !shortHash) continue;
      const body = bodyRaw?.trim();
      parsed.push({
        hash: hash.trim(),
        shortHash: shortHash.trim(),
        parents: parentsRaw ? parentsRaw.trim().split(/\s+/).filter(Boolean) : [],
        authorName: authorName ?? "",
        authorEmail: authorEmail ?? "",
        date: date ?? "",
        subject: subject ?? "",
        ...(body ? { body } : {}),
        refs: parseDecorateRefs(decorateRaw ?? "")
      });
    }
    return parsed;
  };

  let commits: GitLogCommit[] = [];
  if (query) {
    // Support direct commit hash lookup first when query looks like a hex SHA prefix.
    if (COMMIT_HASH_RE.test(query) && skip === 0) {
      const exactHash = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `${query}^{commit}`], execOpts)
        .then((r) => r.stdout.trim())
        .catch(() => "");
      if (exactHash) {
        const directRes = await execFileAsync(
          "git",
          ["-c", "core.quotepath=false", "log", "-n", "1", `--format=${format}`, exactHash],
          execOpts
        ).catch(() => null);
        if (directRes?.stdout) {
          const rec = directRes.stdout.split("\x1e")[0]?.replace(/^\r?\n/, "") ?? "";
          const fields = rec.split("\x1f");
          if (fields.length >= 9 && fields[0] && fields[1]) {
            const body = fields[7]?.trim();
            commits = [
              {
                hash: fields[0].trim(),
                shortHash: fields[1].trim(),
                parents: fields[2] ? fields[2].trim().split(/\s+/).filter(Boolean) : [],
                authorName: fields[3] ?? "",
                authorEmail: fields[4] ?? "",
                date: fields[5] ?? "",
                subject: fields[6] ?? "",
                ...(body ? { body } : {}),
                refs: parseDecorateRefs(fields[8] ?? "")
              }
            ];
            return { folderId, ref: refLabel, commits, hasMore: false };
          }
        }
      }
    }

    commits = await runLog(["--regexp-ignore-case", "--fixed-strings", `--grep=${query}`]);
    if (commits.length === 0) {
      commits = await runLog(["--regexp-ignore-case", "--fixed-strings", `--author=${query}`]);
    }
  } else {
    commits = await runLog([]);
  }

  const hasMore = commits.length > limit;
  if (hasMore) commits = commits.slice(0, limit);

  return {
    folderId,
    ref: refLabel,
    commits,
    hasMore
  };
}

async function resolveCommitRangeBounds(
  workCwd: string,
  fromHashRaw: string | undefined,
  toHashRaw: string
): Promise<{ baseTreeOrCommit: string; newerHash: string; olderHash?: string }> {
  const toRef = validateGitRef(toHashRaw, "提交哈希");
  if (!fromHashRaw?.trim() || fromHashRaw.trim() === toHashRaw.trim()) {
    const toHash = await verifyCommitRefExists(workCwd, toRef, "提交哈希");
    const parent = await execFileAsync("git", ["--no-optional-locks", "rev-parse", "--verify", "--quiet", `${toHash}^`], {
      cwd: workCwd,
      timeout: 4000
    })
      .then((r) => r.stdout.trim())
      .catch(() => "");
    return {
      baseTreeOrCommit: parent || EMPTY_TREE_HASH,
      newerHash: toHash
    };
  }

  const fromRef = validateGitRef(fromHashRaw, "起始提交哈希");
  const [fromHash, toHash] = await Promise.all([
    verifyCommitRefExists(workCwd, fromRef, "起始提交哈希"),
    verifyCommitRefExists(workCwd, toRef, "提交哈希")
  ]);
  if (fromHash === toHash) {
    const parent = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `${toHash}^`], {
      cwd: workCwd,
      timeout: 4000
    })
      .then((r) => r.stdout.trim())
      .catch(() => "");
    return { baseTreeOrCommit: parent || EMPTY_TREE_HASH, newerHash: toHash };
  }

  // Normalize chronological direction so Shift-clicking top-down or bottom-up both work.
  let older = fromHash;
  let newer = toHash;
  const isFromAncestor = await execFileAsync("git", ["merge-base", "--is-ancestor", fromHash, toHash], {
    cwd: workCwd,
    timeout: 4000
  })
    .then(() => true)
    .catch(() => false);
  if (!isFromAncestor) {
    const isToAncestor = await execFileAsync("git", ["merge-base", "--is-ancestor", toHash, fromHash], {
      cwd: workCwd,
      timeout: 4000
    })
      .then(() => true)
      .catch(() => false);
    if (isToAncestor) {
      older = toHash;
      newer = fromHash;
    }
  }

  const olderParent = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `${older}^`], {
    cwd: workCwd,
    timeout: 4000
  })
    .then((r) => r.stdout.trim())
    .catch(() => "");

  return {
    baseTreeOrCommit: olderParent || EMPTY_TREE_HASH,
    newerHash: newer,
    olderHash: older
  };
}

export async function getGitCommitFiles(
  folderId: string,
  folderPath: string,
  options: { fromHash?: string; toHash: string; signal?: AbortSignal }
): Promise<GitCommitFilesResponse> {
  const ctx = await inspectGitRepoContext(folderPath, false);
  const workCwd = ctx.repoRootAuthorized ? ctx.repoRoot : folderPath;

  const bounds = await resolveCommitRangeBounds(workCwd, options.fromHash, options.toHash);
  const execOpts = {
    cwd: workCwd,
    timeout: 15_000,
    maxBuffer: MAX_GIT_BUFFER,
    ...(options.signal ? { signal: options.signal } : {})
  };

  const [numstatRes, nameStatusRes] = await Promise.all([
    execFileAsync(
      "git",
      ["--no-optional-locks", "-c", "core.quotepath=false", "diff", "--numstat", "-z", bounds.baseTreeOrCommit, bounds.newerHash],
      execOpts
    ),
    execFileAsync(
      "git",
      ["--no-optional-locks", "-c", "core.quotepath=false", "diff", "--name-status", "-z", bounds.baseTreeOrCommit, bounds.newerHash],
      execOpts
    )
  ]);

  const nameStatusMap = parseNameStatusZ(nameStatusRes.stdout);
  const files = parseNumstatZ(numstatRes.stdout, nameStatusMap);
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const f of files) {
    if (typeof f.added === "number") totalAdded += f.added;
    if (typeof f.removed === "number") totalRemoved += f.removed;
  }

  return {
    folderId,
    ...(bounds.olderHash ? { fromHash: bounds.olderHash } : {}),
    toHash: bounds.newerHash,
    totalAdded,
    totalRemoved,
    files
  };
}

export async function getGitCommitFileDiff(
  folderId: string,
  folderPath: string,
  options: { fromHash?: string; toHash: string; relPath: string; fullContext?: boolean; signal?: AbortSignal }
): Promise<GitCommitDiffResponse> {
  const ctx = await inspectGitRepoContext(folderPath, false);
  const workCwd = ctx.repoRootAuthorized ? ctx.repoRoot : folderPath;

  const relPath = validateGitRelPath(options.relPath);
  assertSensitiveGitPathAllowed(ctx.repoRoot, relPath);
  const absTarget = resolve(ctx.repoRoot, relPath);
  if (isPathInsideDir(ctx.repoRoot, absTarget) && existsSync(absTarget) && lstatSync(absTarget).isDirectory()) {
    throw new ForbiddenPathError("拒绝访问：仅支持查看单个文件的 Git 差异");
  }

  const bounds = await resolveCommitRangeBounds(workCwd, options.fromHash, options.toHash);
  const diffRes = await execGitSingleFileDiff(
    [bounds.baseTreeOrCommit, bounds.newerHash],
    relPath,
    ctx.repoRoot,
    options.fullContext,
    {
      cwd: workCwd,
      timeout: 15_000,
      maxBuffer: MAX_GIT_BUFFER,
      ...(options.signal ? { signal: options.signal } : {})
    }
  );

  if (diffTextIndicatesBinary(diffRes.stdout)) {
    return {
      folderId,
      ...(bounds.olderHash ? { fromHash: bounds.olderHash } : {}),
      toHash: bounds.newerHash,
      relPath,
      diff: "",
      truncated: false,
      isBinary: true
    };
  }

  const { diff, truncated } = truncateDiffText(diffRes.stdout, options.fullContext ? MAX_FULL_DIFF_BYTES : MAX_DIFF_BYTES);
  return {
    folderId,
    ...(bounds.olderHash ? { fromHash: bounds.olderHash } : {}),
    toHash: bounds.newerHash,
    relPath,
    diff,
    truncated: truncated || diffRes.maxBufferClipped,
    isBinary: false
  };
}
