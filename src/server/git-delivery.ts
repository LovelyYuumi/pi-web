import { execFile, spawn, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { PiRpcProcess } from "../pi/rpc-process.js";
import { isSensitiveAttachmentPath, sanitizeTextAttachment } from "../shared/secret-file-guard.js";
import type {
  GitAiCommitMessageResult,
  GitCreatePrResult,
  GitExistingPrInfo,
  GitPushResult,
  GitRemoteDeliveryStatus
} from "../shared/types.js";
import { buildSingleHunkPatch, parseUnifiedDiffHunks } from "./diff-hunks.js";
import {
  inspectGitRepoContext,
  normalizeGitRelPath,
  runWithGitRepoIndexLock,
  runWithGitRepoRefsLock
} from "./git-ops.js";
import { isBlockedSecretFile } from "./turn-file-store.js";
import {
  computeGitIndexFingerprint,
  FileConflictError,
  ForbiddenPathError,
  isRedactedConfigFile
} from "./workspace-inspector.js";

const execFilePromise = promisify(execFile);

function execFileAsync(file: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding) {
  return execFilePromise(file, args, { ...options, windowsHide: true });
}

const MAX_AI_STAGED_DIFF_CHARS = 20_000;
const AI_COMMIT_TIMEOUT_MS = 45_000;

function formatProcessErr(err: unknown, fallback: string): string {
  if (err && typeof err === "object") {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    const stderr = typeof e.stderr === "string" ? e.stderr.trim() : "";
    if (stderr) return stderr.split("\n").slice(0, 8).join("\n");
    const stdout = typeof e.stdout === "string" ? e.stdout.trim() : "";
    if (stdout) return stdout.split("\n").slice(0, 8).join("\n");
    if (typeof e.message === "string" && e.message.trim()) return e.message.trim();
  }
  return fallback;
}

function runProcessWithStdin(
  file: string,
  args: string[],
  cwd: string,
  stdinText: string,
  timeoutMs = 20_000
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(file, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      rejectPromise(new Error(`命令执行超时：${file} ${args[0] ?? ""}`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 64 * 1024) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        rejectPromise(new Error(stderr.trim() || stdout.trim() || `${file} 退出码 ${code ?? "unknown"}`));
        return;
      }
      resolvePromise({ stdout, stderr });
    });
    child.stdin.end(stdinText, "utf8");
  });
}

function validateRemoteOrBranchToken(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0~^:?*[\\]/.test(trimmed) || trimmed.includes("..")) {
    throw new Error(`${label}格式无效：${raw}`);
  }
  return trimmed;
}

/**
 * Applies a single server-issued hunk (`diffVersion` + `hunkId`) to the Git index
 * (`git apply --cached --recount` for stage, `--reverse` for unstage).
 */
export async function stageOrUnstageGitHunk(
  _folderId: string,
  folderPath: string,
  options: {
    relPath: string;
    mode: "stage" | "unstage";
    diffVersion: string;
    hunkId: string;
  }
): Promise<{ applied: true; relPath: string; hunkId: string; mode: "stage" | "unstage" }> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const relPosix = normalizeGitRelPath(ctx.repoRoot, options.relPath);
  const fullPath = join(ctx.repoRoot, relPosix);
  if (isBlockedSecretFile(fullPath) || isRedactedConfigFile(fullPath)) {
    throw new ForbiddenPathError("受保护的凭据或配置文件不支持按 Hunk 局部暂存，请使用整文件操作。");
  }
  const diffVersion = options.diffVersion.trim();
  const hunkId = options.hunkId.trim();
  if (!diffVersion || !hunkId) {
    throw new Error("缺少 diffVersion 或 hunkId 参数。");
  }

  return runWithGitRepoIndexLock(ctx.repoRoot, async () => {
    const diffArgs = [
      "--no-optional-locks",
      "--literal-pathspecs",
      "diff",
      "--no-ext-diff",
      "--no-color",
      ...(options.mode === "unstage" ? ["--cached"] : []),
      "--",
      relPosix
    ];
    let rawDiff = "";
    try {
      const res = await execFileAsync("git", diffArgs, {
        cwd: ctx.repoRoot,
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024
      });
      rawDiff = res.stdout;
    } catch (err) {
      throw new Error(formatProcessErr(err, "读取当前文件差异失败"));
    }

    const parsed = parseUnifiedDiffHunks(rawDiff);
    if (parsed.diffVersion !== diffVersion) {
      throw new FileConflictError("当前文件差异自上次加载后已变化，请刷新 Diff 后再操作该 Hunk。");
    }
    const patchText = buildSingleHunkPatch(parsed, hunkId);
    if (!patchText) {
      throw new FileConflictError("目标 Hunk 已不存在，请刷新 Diff 后重试。");
    }

    const applyArgs = [
      "apply",
      "--cached",
      "--recount",
      "--whitespace=nowarn",
      ...(options.mode === "unstage" ? ["--reverse"] : [])
    ];
    try {
      await runProcessWithStdin("git", applyArgs, ctx.repoRoot, patchText, 12_000);
    } catch (err) {
      throw new Error(`应用 Hunk 补丁失败：${formatProcessErr(err, "git apply 失败")}`);
    }
    return { applied: true, relPath: relPosix, hunkId, mode: options.mode };
  });
}

function extractLastAssistantText(messages: Array<Record<string, unknown>>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant") continue;
    const content = msg.content;
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
      const chunks: string[] = [];
      for (const part of content) {
        if (part && typeof part === "object" && (part as Record<string, unknown>).type === "text") {
          const text = (part as Record<string, unknown>).text;
          if (typeof text === "string") chunks.push(text);
        }
      }
      if (chunks.length > 0) return chunks.join("\n").trim();
    }
  }
  return "";
}

function cleanCommitMessageOutput(raw: string): string {
  let text = raw.trim();
  const fenced = /^```(?:[a-zA-Z0-9_-]+)?\n([\s\S]*?)\n```$/.exec(text);
  if (fenced?.[1]) {
    text = fenced[1].trim();
  }
  return text.replace(/^\s*(?:commit message|提交说明)\s*[:：]\s*/i, "").trim();
}

/**
 * Generates a commit message strictly from the user's currently staged diff (`git diff --cached`)
 * after redacting sensitive values, explicitly returning the inference provider and model ID.
 * Never passes `--offline` so users are never misled into thinking cloud inference ran offline.
 */
export async function generateAiCommitMessage(options: {
  execution?: import("./execution-policy.js").ExecutionPolicy;
  folderPath: string;
  piBin: string;
  agentDirOverride?: string;
  preferredModel?: { provider: string; modelId: string };
  language?: "zh-CN" | "en";
  expectedFingerprint?: string;
}): Promise<GitAiCommitMessageResult> {
  const ctx = await inspectGitRepoContext(options.folderPath, true);
  if (options.expectedFingerprint) {
    const liveFp = await computeGitIndexFingerprint(ctx.repoRoot, ctx.headHash);
    if (liveFp !== options.expectedFingerprint) {
      throw new FileConflictError("暂存区或 HEAD 自上次刷新后已变化，请刷新后再由 AI 起草提交说明。");
    }
  }
  const [statRes, namesRes, diffRes] = await Promise.all([
    execFileAsync("git", ["--no-optional-locks", "diff", "--cached", "--stat"], {
      cwd: ctx.repoRoot,
      timeout: 6000,
      maxBuffer: 512 * 1024
    }),
    execFileAsync("git", ["--no-optional-locks", "diff", "--cached", "--name-only", "-z"], {
      cwd: ctx.repoRoot,
      timeout: 6000,
      maxBuffer: 512 * 1024
    }),
    execFileAsync("git", ["--no-optional-locks", "diff", "--cached", "--no-ext-diff", "--no-color"], {
      cwd: ctx.repoRoot,
      timeout: 8000,
      maxBuffer: 2 * 1024 * 1024
    }).catch((err: unknown) => {
      if (err && typeof err === "object" && "stdout" in err && typeof (err as { stdout?: unknown }).stdout === "string") {
        return { stdout: (err as { stdout: string }).stdout, stderr: "" };
      }
      throw err;
    })
  ]);

  const stagedFiles = namesRes.stdout.split("\0").filter(Boolean);
  if (stagedFiles.length === 0 || (!statRes.stdout.trim() && !diffRes.stdout.trim())) {
    throw new Error("暂存区为空，请先暂存需要提交的文件后再生成提交说明。");
  }

  for (const rel of stagedFiles) {
    const full = join(ctx.repoRoot, rel);
    if (isBlockedSecretFile(full) || isRedactedConfigFile(full) || isSensitiveAttachmentPath(rel)) {
      throw new ForbiddenPathError(`暂存区包含受保护的敏感或配置文件（${rel}），出于安全考虑拒绝发送给 AI 生成提交说明。`);
    }
  }

  const sanitized = sanitizeTextAttachment(diffRes.stdout);
  let diffBody = sanitized.sanitized;
  let truncated = sanitized.truncated;
  if (diffBody.length > MAX_AI_STAGED_DIFF_CHARS) {
    diffBody = diffBody.slice(0, MAX_AI_STAGED_DIFF_CHARS);
    truncated = true;
  }

  const prompt = [
    options.language === "en"
      ? "Write a concise Git commit message in Conventional Commits format (`type(scope): summary`, plus 2-4 brief bullet points if helpful) summarizing ONLY the staged diff below."
      : "请仅基于下方已暂存（staged）的 Git Diff，生成一条简洁准确的 Conventional Commits 风格提交说明（首行 `type(scope): summary`，必要时附 2–4 条简短要点）。",
    "Output plain commit message text ONLY. Do not wrap in markdown code fences, do not add explanations or prefixes.",
    "",
    "### Staged Summary (`git diff --cached --stat`)",
    statRes.stdout.trim(),
    "",
    "### Staged Diff (`git diff --cached`, redacted)",
    diffBody || "(binary or metadata-only changes)"
  ].join("\n");

  const rpc = new PiRpcProcess({
    piBin: options.piBin,
    cwd: ctx.repoRoot,
    agentDir: options.agentDirOverride,
    extraArgs: ["--no-extensions", "--no-mcp", "--no-tools", "--no-session"],
    ephemeralUsageSource: "commit"
  });

  try {
    await rpc.start();
    if (options.preferredModel?.provider && options.preferredModel?.modelId) {
      await rpc
        .sendCommand(
          {
            type: "set_model",
            provider: options.preferredModel.provider,
            modelId: options.preferredModel.modelId
          },
          8000
        )
        .catch(() => { throw new Error("无法使用指定的提交说明模型。"); });
    }
    const preferred = options.preferredModel;
    await options.execution?.prepareAuxiliary(rpc, prompt, preferred && preferred.provider + "/" + preferred.modelId);
    const state = await rpc.sendCommand<{ model?: { provider?: string; id?: string } }>({ type: "get_state" }, 8000);
    if (preferred && (state?.model?.provider !== preferred.provider || state.model.id !== preferred.modelId)) throw new Error("提交说明模型与所选模型不匹配。");
    const provider = state?.model?.provider || "";
    const modelId = state?.model?.id || "";
    if (!provider || !modelId) {
      throw new Error("未检测到可用的 Pi 推理模型，请先在设置或会话中选择已认证的模型。");
    }

    const settled = new Promise<void>((resolveDone, rejectDone) => {
      const timer = setTimeout(() => {
        cleanup();
        rejectDone(new Error("AI 生成提交说明超时，请稍后重试或手动填写。"));
      }, AI_COMMIT_TIMEOUT_MS);

      const onEvent = (record: Record<string, unknown>) => {
        if (record.type === "agent_end") {
          cleanup();
          resolveDone();
        }
      };
      const onExit = () => {
        cleanup();
        rejectDone(new Error("推理子进程提前退出，未能生成提交说明。"));
      };
      const cleanup = () => {
        clearTimeout(timer);
        rpc.off("event", onEvent);
        rpc.off("exit", onExit);
      };
      rpc.on("event", onEvent);
      rpc.on("exit", onExit);
    });

    await rpc.sendCommand({ type: "prompt", message: prompt }, 15_000);
    await settled;

    const msgRes = await rpc.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }, 8000);
    const rawText = extractLastAssistantText(Array.isArray(msgRes?.messages) ? msgRes.messages : []);
    const message = cleanCommitMessageOutput(rawText);
    if (!message) {
      throw new Error("模型未返回有效的提交说明文本，请重试或手动输入。");
    }

    return {
      message,
      provider,
      modelId,
      redactedCount: sanitized.redactedCount,
      truncated
    };
  } finally {
    await rpc.shutdown(1500).catch(() => {});
  }
}

async function inspectCurrentBranch(repoRoot: string): Promise<{ branch: string; detached: boolean }> {
  try {
    const sym = await execFileAsync("git", ["--no-optional-locks", "symbolic-ref", "--short", "HEAD"], {
      cwd: repoRoot,
      timeout: 4000
    });
    const branch = sym.stdout.trim();
    if (branch) return { branch, detached: false };
  } catch {
    // Detached HEAD or unborn
  }
  const rev = await execFileAsync("git", ["--no-optional-locks", "rev-parse", "--short", "HEAD"], {
    cwd: repoRoot,
    timeout: 4000
  }).catch(() => null);
  return {
    branch: rev?.stdout.trim() ? `HEAD (${rev.stdout.trim()})` : "HEAD",
    detached: true
  };
}

async function findExistingOpenPr(
  repoRoot: string,
  branch: string,
  strict = false
): Promise<GitExistingPrInfo | null> {
  try {
    const res = await execFileAsync(
      "gh",
      ["pr", "list", "--head", branch, "--state", "open", "--json", "number,url,title,isDraft", "--limit", "1"],
      { cwd: repoRoot, timeout: 8000 }
    );
    const parsed = JSON.parse(res.stdout) as Array<{
      number?: number;
      url?: string;
      title?: string;
      isDraft?: boolean;
    }>;
    const first = Array.isArray(parsed) ? parsed[0] : undefined;
    if (first && typeof first.number === "number" && typeof first.url === "string" && /^https?:\/\//i.test(first.url)) {
      return {
        number: first.number,
        url: first.url,
        title: typeof first.title === "string" ? first.title : `#${first.number}`,
        isDraft: Boolean(first.isDraft)
      };
    }
  } catch (err) {
    if (strict) {
      throw new Error(`检查分支已有 PR 失败（已阻止重复创建）：${formatProcessErr(err, "gh pr list 失败")}`);
    }
  }
  return null;
}

export async function getGitRemoteDeliveryStatus(
  folderId: string,
  folderPath: string
): Promise<GitRemoteDeliveryStatus> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const { branch, detached } = await inspectCurrentBranch(ctx.repoRoot);

  const remotesRes = await execFileAsync("git", ["--no-optional-locks", "remote"], {
    cwd: ctx.repoRoot,
    timeout: 4000
  }).catch(() => ({ stdout: "" }));
  const remotes = remotesRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const defaultRemote = remotes.includes("origin") ? "origin" : remotes[0] ?? null;

  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  if (!detached) {
    const upRes = await execFileAsync(
      "git",
      ["--no-optional-locks", "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
      { cwd: ctx.repoRoot, timeout: 4000 }
    ).catch(() => null);
    upstream = upRes?.stdout.trim() || null;

    if (upstream) {
      const countsRes = await execFileAsync(
        "git",
        ["--no-optional-locks", "rev-list", "--left-right", "--count", `${upstream}...HEAD`],
        { cwd: ctx.repoRoot, timeout: 4000 }
      ).catch(() => null);
      const parts = countsRes?.stdout.trim().split(/\s+/) ?? [];
      behind = Number.parseInt(parts[0] || "0", 10) || 0;
      ahead = Number.parseInt(parts[1] || "0", 10) || 0;
    } else if (ctx.hasHead) {
      const countRes = await execFileAsync("git", ["--no-optional-locks", "rev-list", "--count", "HEAD"], {
        cwd: ctx.repoRoot,
        timeout: 4000
      }).catch(() => null);
      ahead = Number.parseInt(countRes?.stdout.trim() || "0", 10) || 0;
    }
  }

  let defaultBaseBranch: string | undefined;
  if (defaultRemote) {
    const symHead = await execFileAsync(
      "git",
      ["--no-optional-locks", "symbolic-ref", "--short", `refs/remotes/${defaultRemote}/HEAD`],
      { cwd: ctx.repoRoot, timeout: 4000 }
    ).catch(() => null);
    const ref = symHead?.stdout.trim();
    if (ref && ref.startsWith(`${defaultRemote}/`)) {
      defaultBaseBranch = ref.slice(defaultRemote.length + 1);
    }
  }

  let ghAvailable = false;
  let ghAuthenticated = false;
  let ghUser: string | undefined;
  let existingPr: GitExistingPrInfo | null = null;

  try {
    await execFileAsync("gh", ["--version"], { cwd: ctx.repoRoot, timeout: 4000 });
    ghAvailable = true;
    const authRes = await execFileAsync("gh", ["auth", "status"], { cwd: ctx.repoRoot, timeout: 6000 }).catch(
      () => null
    );
    if (authRes) {
      ghAuthenticated = true;
      const userMatch = /account\s+([^\s(]+)/i.exec(`${authRes.stdout}\n${authRes.stderr}`);
      if (userMatch?.[1]) ghUser = userMatch[1];
      if (!detached && branch) {
        existingPr = await findExistingOpenPr(ctx.repoRoot, branch);
      }
    }
  } catch {
    ghAvailable = false;
  }

  return {
    folderId,
    branch,
    detached,
    headHash: ctx.headHash,
    remotes,
    defaultRemote,
    upstream,
    ahead,
    behind,
    ghAvailable,
    ghAuthenticated,
    ...(ghUser ? { ghUser } : {}),
    existingPr,
    ...(defaultBaseBranch ? { defaultBaseBranch } : {})
  };
}

export async function pushGitBranch(
  _folderId: string,
  folderPath: string,
  options: { expectedBranch: string; expectedHead?: string; remote?: string }
): Promise<GitPushResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  if (!ctx.hasHead) {
    throw new Error("当前仓库尚未有任何提交，无法推送。");
  }
  const expectedBranch = validateRemoteOrBranchToken(options.expectedBranch, "分支名");

  return runWithGitRepoRefsLock(ctx.repoRoot, async () => {
    const { branch, detached } = await inspectCurrentBranch(ctx.repoRoot);
    if (detached) {
      throw new FileConflictError("当前处于分离 HEAD 状态，请先切换到本地分支后再推送。");
    }
    if (branch !== expectedBranch) {
      throw new FileConflictError(`当前分支已变为「${branch}」（预期「${expectedBranch}」），请刷新后再推送。`);
    }
    if (options.expectedHead) {
      const headRes = await execFileAsync("git", ["--no-optional-locks", "rev-parse", "--verify", "HEAD"], {
        cwd: ctx.repoRoot,
        timeout: 4000
      }).catch(() => null);
      const liveHead = headRes?.stdout.trim() || null;
      if (liveHead && liveHead !== options.expectedHead) {
        throw new FileConflictError("本地 HEAD 提交自上次刷新后已变化，请刷新确认后再推送。");
      }
    }

    const remotesRes = await execFileAsync("git", ["--no-optional-locks", "remote"], {
      cwd: ctx.repoRoot,
      timeout: 4000
    });
    const remotes = remotesRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (remotes.length === 0) {
      throw new Error("当前仓库尚未配置任何远程地址（git remote），无法推送。");
    }

    const remote = options.remote
      ? validateRemoteOrBranchToken(options.remote, "远端名")
      : remotes.includes("origin")
        ? "origin"
        : remotes[0]!;
    if (!remotes.includes(remote)) {
      throw new Error(`找不到指定的远端仓库：${remote}`);
    }

    const upRes = await execFileAsync(
      "git",
      ["--no-optional-locks", "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
      { cwd: ctx.repoRoot, timeout: 4000 }
    ).catch(() => null);
    const existingUpstream = upRes?.stdout.trim() || null;

    const pushArgs = existingUpstream
      ? ["push", remote, expectedBranch]
      : ["push", "--set-upstream", remote, expectedBranch];

    let output = "";
    try {
      const res = await execFileAsync("git", pushArgs, {
        cwd: ctx.repoRoot,
        timeout: 45_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      });
      output = `${res.stdout}\n${res.stderr}`.trim();
    } catch (err) {
      throw new Error(`推送到 ${remote}/${expectedBranch} 失败：${formatProcessErr(err, "git push 失败")}`);
    }

    return {
      ok: true,
      branch: expectedBranch,
      remote,
      upstream: `${remote}/${expectedBranch}`,
      output
    };
  });
}

export async function createGitPullRequest(
  _folderId: string,
  folderPath: string,
  options: {
    expectedBranch: string;
    title: string;
    body?: string;
    base?: string;
    draft?: boolean;
  }
): Promise<GitCreatePrResult> {
  const ctx = await inspectGitRepoContext(folderPath, true);
  const expectedBranch = validateRemoteOrBranchToken(options.expectedBranch, "分支名");
  const title = options.title.trim();
  if (!title) {
    throw new Error("PR 标题不能为空。");
  }
  const base = options.base?.trim() ? validateRemoteOrBranchToken(options.base, "目标基线分支") : undefined;

  return runWithGitRepoRefsLock(ctx.repoRoot, async () => {
    const status = await getGitRemoteDeliveryStatus(_folderId, ctx.repoRoot);
    if (status.detached) {
      throw new FileConflictError("当前处于分离 HEAD 状态，无法创建 Pull Request。");
    }
    if (status.branch !== expectedBranch) {
      throw new FileConflictError(`当前分支已变为「${status.branch}」（预期「${expectedBranch}」），请刷新后重试。`);
    }
    if (!status.ghAvailable) {
      throw new Error("本机未检测到 GitHub CLI (`gh`)，请先安装并执行 `gh auth login`。");
    }
    if (!status.ghAuthenticated) {
      throw new Error("GitHub CLI (`gh`) 尚未登录认证，请先在终端运行 `gh auth login`。");
    }
    // Fail closed: strictly verify no open PR exists before creating a new one
    const strictExistingPr = await findExistingOpenPr(ctx.repoRoot, expectedBranch, true);
    if (strictExistingPr) {
      throw new FileConflictError(
        `分支「${expectedBranch}」已存在未关闭的 PR #${strictExistingPr.number}（${strictExistingPr.url}），已阻止重复创建。`
      );
    }
    if (!status.upstream || status.ahead > 0) {
      throw new FileConflictError("当前分支尚有未推送到远端的提交，请先执行「推送到远端（Push）」后再创建 PR。");
    }

    const args = ["pr", "create", "--head", expectedBranch, "--title", title, "--body-file", "-"];
    if (base) {
      args.push("--base", base);
    }
    if (options.draft) {
      args.push("--draft");
    }

    try {
      const res = await runProcessWithStdin("gh", args, ctx.repoRoot, options.body ?? "", 30_000);
      const urlMatch = /https?:\/\/[^\s]+/.exec(`${res.stdout}\n${res.stderr}`);
      const url = urlMatch?.[0] || res.stdout.trim();
      return {
        ok: true,
        url,
        title,
        draft: Boolean(options.draft)
      };
    } catch (err) {
      throw new Error(`创建 Pull Request 失败：${formatProcessErr(err, "gh pr create 失败")}`);
    }
  });
}
