import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import {
  PERMISSION_LOCK_EVENT,
  getSharedExtensionBus,
  supportsProviderToolGuard
} from "./permission-guard.mjs";
import { bindWorkflowSkills } from "./multi-skill.mjs";

export const REVIEW_COMMAND = "/review";
export const REVIEW_STATUS_KEY = "pi-studio-review";
const MAX_REVIEW_DIFF_BYTES = 64 * 1024;
const SENSITIVE_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|auth\.json|mcp-auth\.json|models\.json|mcp\.json|id_rsa[^\\/]*|id_ed25519[^\\/]*|[^\\/]+\.(?:pem|key))$/i;

function isSafeGitRefToken(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("-")) return false;
  return !/[\0\r\n\s~^:?*[\]\\]/.test(trimmed);
}

function isSensitiveReviewPath(relPath) {
  return SENSITIVE_FILE_RE.test(String(relPath || "").trim());
}

function runGitReadOnly(cwd, args) {
  return execFileSync("git", args, {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    shell: false,
    timeout: 10_000,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"]
  });
}

function filterRedactedUnifiedDiff(diffText) {
  if (!diffText) return "";
  const lines = String(diffText).split("\n");
  const out = [];
  let skipCurrent = false;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const targetPath = match ? match[2] : "";
      if (isSensitiveReviewPath(targetPath)) {
        out.push(`${line}\n[已脱敏：包含凭据/密钥规则的配置文件变更不向模型明文发送]`);
        skipCurrent = true;
        continue;
      }
      skipCurrent = false;
    }
    if (!skipCurrent) out.push(line);
  }
  return out.join("\n").trim();
}

function boundReviewDiffText(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return { text: "", truncated: false };
  const bytes = Buffer.byteLength(clean, "utf8");
  if (bytes <= MAX_REVIEW_DIFF_BYTES) {
    return { text: clean, truncated: false };
  }
  const clipped = Buffer.from(clean, "utf8").subarray(0, MAX_REVIEW_DIFF_BYTES).toString("utf8");
  return {
    text: `${clipped}\n\n... [Diff 超出 64 KiB 上限已截断；请使用只读工具 read/grep 查看具体源码行]`,
    truncated: true
  };
}

/**
 * Parses `/review [--uncommitted | --base <branch> | --commit <sha> | --session] [--structured] [--focus <text>] [--bundle-file <path>] [extra...]`.
 */
export function parseReviewArgs(rawArgs) {
  const input = typeof rawArgs === "string" ? rawArgs.trim() : "";
  const result = {
    mode: "uncommitted",
    focus: ""
  };
  if (!input) return result;

  const tokens = input.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  const focusParts = [];

  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    const unquote = (v) => ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")) ? v.slice(1, -1) : v);

    if (raw === "--uncommitted") {
      result.mode = "uncommitted";
      continue;
    }
    if (raw === "--structured") {
      result.structured = true;
      continue;
    }
    if (raw === "--session") {
      result.mode = "session";
      continue;
    }
    if (raw === "--bundle-file" && tokens[i + 1]) {
      result.bundleFile = unquote(tokens[++i]);
      continue;
    }
    if (raw.startsWith("--bundle-file=")) {
      result.bundleFile = unquote(raw.slice("--bundle-file=".length));
      continue;
    }
    if (raw === "--base" && tokens[i + 1]) {
      const ref = unquote(tokens[++i]);
      if (!isSafeGitRefToken(ref)) {
        return { ...result, error: `非法的分支引用名：${ref}` };
      }
      result.mode = "base";
      result.baseBranch = ref;
      continue;
    }
    if (raw.startsWith("--base=")) {
      const ref = unquote(raw.slice("--base=".length));
      if (!isSafeGitRefToken(ref)) {
        return { ...result, error: `非法的分支引用名：${ref}` };
      }
      result.mode = "base";
      result.baseBranch = ref;
      continue;
    }
    if (raw === "--commit" && tokens[i + 1]) {
      const ref = unquote(tokens[++i]);
      if (!isSafeGitRefToken(ref)) {
        return { ...result, error: `非法的提交引用名：${ref}` };
      }
      result.mode = "commit";
      result.commitRef = ref;
      continue;
    }
    if (raw.startsWith("--commit=")) {
      const ref = unquote(raw.slice("--commit=".length));
      if (!isSafeGitRefToken(ref)) {
        return { ...result, error: `非法的提交引用名：${ref}` };
      }
      result.mode = "commit";
      result.commitRef = ref;
      continue;
    }
    if (raw === "--focus" && tokens[i + 1]) {
      focusParts.push(unquote(tokens[++i]));
      continue;
    }
    if (raw.startsWith("--focus=")) {
      focusParts.push(unquote(raw.slice("--focus=".length)));
      continue;
    }
    focusParts.push(unquote(raw));
  }

  result.focus = focusParts.join(" ").trim();
  return result;
}

/**
 * Resolves a fixed merge-base commit SHA for `--base <branch>` review runs so branch updates
 * mid-review cannot drift the diff baseline.
 */
export function resolveFixedMergeBase(cwd, baseBranch) {
  if (!cwd || !isSafeGitRefToken(baseBranch)) return null;
  try {
    const sha = execFileSync("git", ["merge-base", "HEAD", baseBranch], {
      windowsHide: true,
      cwd,
      encoding: "utf8",
      shell: false,
      timeout: 4000,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return sha && /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

function readBundleFileSafe(bundleFile) {
  if (!bundleFile || typeof bundleFile !== "string" || !isAbsolute(bundleFile)) return "";
  if (!basename(bundleFile).startsWith("review-bundle-")) return "";
  const allowedDir = resolve(process.env.PI_STUDIO_TURN_SNAPSHOT_DIR || tmpdir());
  const resolved = resolve(bundleFile);
  if (dirname(resolved) !== allowedDir) return "";
  try {
    const st = lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) return "";
    const text = readFileSync(resolved, "utf8");
    try { unlinkSync(resolved); } catch {}
    return text.trim();
  } catch {
    return "";
  }
}

/**
 * Collects a bounded, secret-redacted Git diff directly in the host extension process so read-only
 * `/review` has real diff evidence without needing blocked shell commands.
 */
export function collectGitReviewDiff(cwd, parsed, mergeBaseSha) {
  if (!cwd) {
    throw new Error("缺少项目工作目录，无法采集代码变更进行审查。");
  }
  const blocks = [];

  if (parsed.mode === "base") {
    if (!mergeBaseSha) {
      throw new Error(`无法解析分支「${parsed.baseBranch || ""}」与当前 HEAD 的共同祖先 (git merge-base 失败)，请确认分支名存在。`);
    }
    const stat = runGitReadOnly(cwd, ["diff", "--stat", `${mergeBaseSha}...HEAD`]).trim();
    const patch = filterRedactedUnifiedDiff(
      runGitReadOnly(cwd, ["diff", "--no-ext-diff", `${mergeBaseSha}...HEAD`])
    );
    if (stat) blocks.push(`### Diff Stat (${mergeBaseSha.slice(0, 12)}...HEAD)\n\`\`\`\n${stat}\n\`\`\``);
    if (patch) blocks.push(`### Patch (${mergeBaseSha.slice(0, 12)}...HEAD)\n\`\`\`diff\n${patch}\n\`\`\``);
  } else if (parsed.mode === "commit") {
    if (!parsed.commitRef) {
      throw new Error("缺少有效的提交 SHA 或引用名。");
    }
    let verified = "";
    try {
      verified = runGitReadOnly(cwd, ["rev-parse", "--verify", `${parsed.commitRef}^{commit}`]).trim();
    } catch {
      throw new Error(`找不到提交「${parsed.commitRef}」。`);
    }
    const patch = filterRedactedUnifiedDiff(
      runGitReadOnly(cwd, ["show", "--no-ext-diff", "--stat", "--patch", verified])
    );
    if (patch) blocks.push(`### Commit ${verified.slice(0, 12)}\n\`\`\`diff\n${patch}\n\`\`\``);
  } else {
    const status = runGitReadOnly(cwd, ["status", "--short"]).trim();
    const staged = filterRedactedUnifiedDiff(runGitReadOnly(cwd, ["diff", "--no-ext-diff", "--cached"]));
    const unstaged = filterRedactedUnifiedDiff(runGitReadOnly(cwd, ["diff", "--no-ext-diff"]));
    if (status) blocks.push(`### git status --short\n\`\`\`\n${status}\n\`\`\``);
    if (staged) blocks.push(`### Staged Changes (git-staged)\n\`\`\`diff\n${staged}\n\`\`\``);
    if (unstaged) blocks.push(`### Unstaged Changes (git-unstaged)\n\`\`\`diff\n${unstaged}\n\`\`\``);

    const untrackedRaw = runGitReadOnly(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
    const untrackedPaths = untrackedRaw.split("\0").filter(Boolean).slice(0, 10);
    for (const rel of untrackedPaths) {
      if (isSensitiveReviewPath(rel)) {
        blocks.push(`### Untracked: ${rel}\n[已脱敏：受保护配置文件内容不展示]`);
        continue;
      }
      try {
        const abs = resolve(cwd, rel);
        const st = statSync(abs);
        if (!st.isFile() || st.size > 32 * 1024) continue;
        const text = readFileSync(abs, "utf8");
        if (text.includes("\0")) continue;
        blocks.push(`### Untracked New File: ${rel}\n\`\`\`\n${text.trimEnd()}\n\`\`\``);
      } catch {
        // skip unreadable untracked entries
      }
    }
  }

  return boundReviewDiffText(blocks.join("\n\n"));
}

export function buildReviewSystemDirective(parsed, extraContext = {}) {
  const scopeDesc =
    parsed.mode === "base"
      ? extraContext.mergeBaseSha
        ? `Fixed commit range \`${extraContext.mergeBaseSha}...HEAD\` (against branch \`${parsed.baseBranch}\`)`
        : `Compare branch \`${parsed.baseBranch}...HEAD\``
      : parsed.mode === "commit"
        ? `Commit \`${parsed.commitRef}\``
        : parsed.mode === "session"
          ? "Current session net tracked modifications"
          : "Current uncommitted workspace changes (staged, unstaged, and untracked files)";

  const diffSection = extraContext.diffBundle
    ? ["", "## Collected Diff / Change Context", extraContext.diffBundle]
    : [];

  return [
    "[Pi Studio · Read-Only Code Review (/review)]",
    `Target Scope: ${scopeDesc}`,
    ...(parsed.focus ? [`Review Focus: ${parsed.focus}`] : []),
    "",
    "Mandatory review discipline:",
    "1. You are in STRICT READ-ONLY review mode. Shell/write tools are disabled — rely ONLY on the embedded diff below plus read-only inspection tools (`read`, `grep`, `find`, `ls`).",
    "2. Verify surrounding callers, types, error paths, and tests via read-only tools before reporting issues.",
    "3. Prioritize concrete bugs, regressions, race conditions, security flaws, missing error handling, and missing tests; avoid cosmetic nitpicks.",
    "4. Organize findings by severity (`[P0]` Blocking, `[P1]` High Risk, `[P2]` Suggestion), citing clickable `relative/path:line` anchors for each issue.",
    ...(parsed.structured
      ? [
          "4b. Because `--structured` was requested, also emit a ```json block containing `{ \"summary\": string, \"findings\": [{ \"path\", \"line\", \"severity\": \"P0\"|\"P1\"|\"P2\", \"category\": \"bug\"|\"security\"|\"performance\"|\"test\"|\"maintainability\", \"title\", \"detail\", \"suggestion\" }] }`."
        ]
      : []),
    "5. If no real defects exist, state clearly what scope was verified and any untestable/truncated gaps.",
    ...diffSection
  ].join("\n");
}

export default function (pi) {
  let activeReview = null;
  let pendingReview = null;
  const bus = getSharedExtensionBus(pi);

  const syncLock = (active, ctx) => {
    bus?.emit?.(PERMISSION_LOCK_EVENT, {
      owner: "review",
      active: Boolean(active),
      ctx
    });
  };

  const publishStatus = (ctx) => {
    ctx?.ui?.setStatus?.(
      REVIEW_STATUS_KEY,
      activeReview ? JSON.stringify(activeReview) : undefined
    );
  };

  const resetReview = (ctx) => {
    activeReview = null;
    pendingReview = null;
    syncLock(false, ctx);
    publishStatus(ctx);
  };

  pi.on("session_start", (_event, ctx) => resetReview(ctx));
  pi.on("session_switch", (_event, ctx) => resetReview(ctx));
  pi.on("session_tree", (_event, ctx) => resetReview(ctx));

  pi.registerCommand("review", {
    description: "一键只读代码审查：支持 --uncommitted / --base <branch> / --commit <sha> / --session",
    async handler(args, ctx) {
      const provider = ctx?.model?.provider;
      if (!supportsProviderToolGuard(provider)) {
        ctx?.ui?.notify?.(
          `当前模型供应商「${provider}」使用独立工具通道，不支持 Pi 只读审查守卫；请切换原生 Pi 模型后再运行 /review。`,
          "error"
        );
        return;
      }

      const parsed = parseReviewArgs(args);
      if (parsed.error) {
        ctx?.ui?.notify?.(parsed.error, "warning");
        return;
      }

      let mergeBaseSha = null;
      let diffBundle = "";
      if (parsed.mode === "session") {
        const loaded = readBundleFileSafe(parsed.bundleFile);
        diffBundle = loaded ? boundReviewDiffText(loaded).text : "";
      } else {
        try {
          if (parsed.mode === "base" && parsed.baseBranch) {
            mergeBaseSha = resolveFixedMergeBase(ctx?.cwd, parsed.baseBranch);
          }
          diffBundle = collectGitReviewDiff(ctx?.cwd, parsed, mergeBaseSha).text;
          if (!diffBundle) {
            ctx?.ui?.notify?.("当前指定范围内没有可审查的代码变更。", "info");
            return;
          }
        } catch (err) {
          ctx?.ui?.notify?.(err instanceof Error ? err.message : "采集审查差异失败。", "error");
          return;
        }
      }

      const reviewMeta = {
        active: true,
        mode: parsed.mode,
        ...(parsed.baseBranch ? { baseBranch: parsed.baseBranch } : {}),
        ...(mergeBaseSha ? { mergeBaseSha } : {}),
        ...(parsed.commitRef ? { commitRef: parsed.commitRef } : {}),
        ...(parsed.focus ? { focus: parsed.focus } : {}),
        parsed,
        diffBundle
      };

      const isBusy = Boolean(ctx?.isIdle && !ctx.isIdle());
      const cleanArgs = [
        parsed.mode === "base" && parsed.baseBranch ? `--base ${parsed.baseBranch}` : "",
        parsed.mode === "commit" && parsed.commitRef ? `--commit ${parsed.commitRef}` : "",
        parsed.mode === "session" ? "--session" : "",
        parsed.mode === "uncommitted" ? "--uncommitted" : "",
        parsed.focus ? parsed.focus : ""
      ]
        .filter(Boolean)
        .join(" ")
        .trim();
      const userPrompt = `${REVIEW_COMMAND}${cleanArgs ? ` ${cleanArgs}` : ""}`;

      if (isBusy) {
        pendingReview = reviewMeta;
        bindWorkflowSkills(pi, userPrompt);
        void pi.sendUserMessage(userPrompt, { deliverAs: "followUp" });
        return;
      }

      activeReview = reviewMeta;
      pendingReview = null;
      syncLock(true, ctx);
      publishStatus(ctx);
      bindWorkflowSkills(pi, userPrompt);
      void pi.sendUserMessage(userPrompt);
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    if (pendingReview && /^\s*\/review(?=\s|$)/i.test(promptText)) {
      activeReview = pendingReview;
      pendingReview = null;
      syncLock(true, ctx);
      publishStatus(ctx);
    }
    if (!activeReview) return undefined;
    syncLock(true, ctx);
    publishStatus(ctx);
    const directive = buildReviewSystemDirective(activeReview.parsed, {
      mergeBaseSha: activeReview.mergeBaseSha,
      diffBundle: activeReview.diffBundle
    });
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    return {
      systemPrompt: current ? `${current}\n\n${directive}` : directive
    };
  });

  pi.on("agent_end", (event, ctx) => {
    if (!activeReview || event?.willRetry === true) return;
    activeReview = null;
    syncLock(false, ctx);
    publishStatus(ctx);
  });
}
