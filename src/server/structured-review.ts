import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { PiRpcProcess } from "../pi/rpc-process.js";
import { canonicalRealpath, isPathInsideDir } from "../platform/paths.js";
import { isSensitiveAttachmentPath } from "../shared/secret-file-guard.js";
import type {
  ReviewFinding,
  ReviewFindingCategory,
  ReviewFindingLens,
  ReviewFindingSeverity,
  ReviewFindingStatus,
  StructuredReviewResult
} from "../shared/types.js";
import type { ExecutionPolicy } from "./execution-policy.js";
import { inspectGitRepoContext } from "./git-ops.js";
import { isBlockedSecretFile } from "./turn-file-store.js";

const execFileAsync = promisify(execFile);

const MAX_REVIEW_DIFF_BYTES = 56 * 1024;
const SINGLE_REVIEW_TIMEOUT_MS = 75_000;
const LENS_TIMEOUT_MS = 65_000;
const MAX_STORED_REVIEWS = 48;

const SEVERITY_ORDER: Record<ReviewFindingSeverity, number> = {
  P0: 0,
  P1: 1,
  P2: 2
};

const VALID_CATEGORIES = new Set<ReviewFindingCategory>([
  "bug",
  "security",
  "performance",
  "test",
  "maintainability"
]);

function normalizeSeverity(raw: unknown): ReviewFindingSeverity {
  const s = String(raw ?? "").trim().toUpperCase();
  if (s === "P0" || s === "CRITICAL" || s === "BLOCKER" || s === "HIGH") return "P0";
  if (s === "P1" || s === "MEDIUM" || s === "WARNING" || s === "MAJOR") return "P1";
  return "P2";
}

function normalizeCategory(raw: unknown, fallbackLens?: ReviewFindingLens): ReviewFindingCategory {
  const s = String(raw ?? "").trim().toLowerCase();
  if (VALID_CATEGORIES.has(s as ReviewFindingCategory)) return s as ReviewFindingCategory;
  if (s.includes("sec") || s.includes("auth") || s.includes("inject") || s.includes("xss") || s.includes("ssrf")) {
    return "security";
  }
  if (s.includes("perf") || s.includes("leak") || s.includes("slow")) return "performance";
  if (s.includes("test") || s.includes("assert") || s.includes("regress")) return "test";
  if (s.includes("bug") || s.includes("race") || s.includes("null") || s.includes("edge") || s.includes("logic")) {
    return "bug";
  }
  if (fallbackLens === "security") return "security";
  if (fallbackLens === "test") return "test";
  if (fallbackLens === "bug") return "bug";
  return "maintainability";
}

function sanitizeConfinedFindingPath(rawPath: unknown, repoRoot: string): string | null {
  if (typeof rawPath !== "string") return null;
  let cleaned = rawPath.trim().replace(/^`+|`+$/g, "").replace(/^a\/|^b\//, "").replace(/\\/g, "/");
  // Strip trailing :line or :line:col if model embedded line inside path
  cleaned = cleaned.replace(/:\d+(?::\d+)?$/, "");
  if (!cleaned || cleaned.includes("\0") || cleaned.startsWith("-")) return null;

  const rootCanon = (() => {
    try {
      return canonicalRealpath(repoRoot);
    } catch {
      return resolve(repoRoot);
    }
  })();

  const abs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(rootCanon, cleaned);
  if (!isPathInsideDir(rootCanon, abs)) return null;

  // Reject symlink escape if file exists on disk
  try {
    if (existsSync(abs)) {
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) return null;
      const real = canonicalRealpath(abs);
      if (!isPathInsideDir(rootCanon, real)) return null;
    }
  } catch {
    return null;
  }

  if (isBlockedSecretFile(abs) || isSensitiveAttachmentPath(abs)) return null;
  const rel = relative(rootCanon, abs).split(sep).join("/").replace(/^\.\//, "");
  if (!rel || rel.startsWith("..")) return null;
  return rel;
}

function makeFindingId(path: string, line: number, title: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${path}:${line}:${title.toLowerCase().trim()}`)
    .digest("hex")
    .slice(0, 10);
  return `rf_${hash}`;
}

function extractJsonCandidates(rawText: string): unknown[] {
  const candidates: unknown[] = [];
  const text = String(rawText || "").trim();
  if (!text) return candidates;

  // 1. Fenced JSON blocks (```json ... ``` or ``` ... ```)
  const fenceRe = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(text)) !== null) {
    const inner = match[1]?.trim();
    if (!inner) continue;
    try {
      candidates.push(JSON.parse(inner));
    } catch {
      // ignore non-JSON fences
    }
  }
  if (candidates.length > 0) return candidates;

  // 2. Direct JSON object or array
  try {
    candidates.push(JSON.parse(text));
    return candidates;
  } catch {
    // try slicing outermost { ... } or [ ... ]
  }

  const firstObj = text.indexOf("{");
  const lastObj = text.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) {
    try {
      candidates.push(JSON.parse(text.slice(firstObj, lastObj + 1)));
      return candidates;
    } catch {
      // fallback to array
    }
  }
  const firstArr = text.indexOf("[");
  const lastArr = text.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) {
    try {
      candidates.push(JSON.parse(text.slice(firstArr, lastArr + 1)));
    } catch {
      // none
    }
  }
  return candidates;
}

/**
 * Extracts validated, workspace-confined `ReviewFinding[]` and optional summary from model output.
 * Drops out-of-bounds paths, secret paths, and empty/malformed entries.
 */
export function extractStructuredFindingsFromText(
  rawText: string,
  repoRoot: string,
  lens: ReviewFindingLens = "general"
): { summary: string; findings: ReviewFinding[] } {
  const parsedList = extractJsonCandidates(rawText);
  let summary = "";
  const rawItems: unknown[] = [];

  for (const parsed of parsedList) {
    if (Array.isArray(parsed)) {
      rawItems.push(...parsed);
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (!summary && typeof obj.summary === "string" && obj.summary.trim()) {
        summary = obj.summary.trim().slice(0, 600);
      }
      if (Array.isArray(obj.findings)) {
        rawItems.push(...obj.findings);
      }
    }
  }

  const findings: ReviewFinding[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const path = sanitizeConfinedFindingPath(rec.path ?? rec.file ?? rec.filePath, repoRoot);
    if (!path) continue;
    const title = String(rec.title ?? rec.message ?? "").trim().slice(0, 180);
    const detail = String(rec.detail ?? rec.description ?? rec.reason ?? title).trim().slice(0, 1200);
    if (!title && !detail) continue;

    // Optional confidence filter: drop explicit low-confidence speculative noise (< 0.5)
    if (typeof rec.confidence === "number" && Number.isFinite(rec.confidence) && rec.confidence < 0.5) {
      continue;
    }

    const lineNum = Number(rec.line ?? rec.startLine ?? 1);
    const line = Number.isFinite(lineNum) && lineNum >= 1 ? Math.floor(lineNum) : 1;
    const endLineRaw = Number(rec.endLine);
    const endLine =
      Number.isFinite(endLineRaw) && endLineRaw >= line ? Math.floor(endLineRaw) : undefined;
    const suggestion =
      typeof rec.suggestion === "string" && rec.suggestion.trim()
        ? rec.suggestion.trim().slice(0, 800)
        : undefined;

    const finalTitle = title || detail.slice(0, 100);
    findings.push({
      id: makeFindingId(path, line, finalTitle),
      path,
      line,
      ...(endLine ? { endLine } : {}),
      severity: normalizeSeverity(rec.severity),
      category: normalizeCategory(rec.category, lens),
      title: finalTitle,
      detail: detail || finalTitle,
      ...(suggestion ? { suggestion } : {}),
      lens,
      status: "open"
    });
  }

  return { summary, findings };
}

/**
 * Deduplicates findings across single or multi-lens passes (merging near-identical file:line or title hits),
 * preserves the highest severity, and sorts deterministically by P0 -> P1 -> P2, then path and line.
 */
export function mergeAndRankFindings(batches: readonly (readonly ReviewFinding[])[]): ReviewFinding[] {
  const merged: ReviewFinding[] = [];

  const titleKey = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
      .trim()
      .slice(0, 64);

  for (const batch of batches) {
    for (const f of batch) {
      const fTitle = titleKey(f.title);
      const existing = merged.find(
        (m) =>
          m.path === f.path &&
          (Math.abs(m.line - f.line) <= 2 && (m.category === f.category || titleKey(m.title) === fTitle))
      );
      if (existing) {
        if (SEVERITY_ORDER[f.severity] < SEVERITY_ORDER[existing.severity]) {
          existing.severity = f.severity;
        }
        if (f.detail.length > existing.detail.length && !existing.detail.includes(f.detail)) {
          existing.detail = `${existing.detail}\n${f.detail}`.slice(0, 1400);
        }
        if (!existing.suggestion && f.suggestion) {
          existing.suggestion = f.suggestion;
        }
        continue;
      }
      merged.push({ ...f });
    }
  }

  merged.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      a.title.localeCompare(b.title)
  );
  return merged;
}

export function buildFixPromptForFindings(
  findings: readonly ReviewFinding[],
  options?: { asGoal?: boolean }
): string {
  const open = findings.filter((f) => f.status === "open");
  const target = open.length > 0 ? open : findings;
  const header = options?.asGoal
    ? `/goal 修复以下 ${target.length} 条代码预审发现并跑通相关本地测试（仅在本地修复与验证，切勿自动执行 git push 或发送远端 PR 评论）：`
    : `请定位并修复以下 ${target.length} 条代码预审发现，修复后运行相关本地测试验证（请勿自动 git push）：`;

  const lines = [header, ""];
  target.slice(0, 12).forEach((f, idx) => {
    lines.push(
      `${idx + 1}. [${f.severity}][${f.category}] ${f.path}:${f.line} — ${f.title}`
    );
    lines.push(`   问题说明：${f.detail}`);
    if (f.suggestion) {
      lines.push(`   修复建议：${f.suggestion}`);
    }
  });
  return lines.join("\n");
}

function isSafeGitRef(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("-")) return false;
  return !/[\0\r\n\s~^:?*[\]\\]/.test(trimmed);
}

function redactDiffSecrets(diffText: string): string {
  const lines = diffText.split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const target = m?.[2] ?? "";
      if (isSensitiveAttachmentPath(target) || isBlockedSecretFile(target)) {
        out.push(`${line}\n[已脱敏：受保护凭据/密钥文件不发送给模型]`);
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n").trim();
}

export async function collectRepoDiffForStructuredReview(
  repoRoot: string,
  scope: "uncommitted" | "base" | "commit",
  baseRef?: string
): Promise<{ diffText: string; truncated: boolean }> {
  const runGit = async (args: string[]): Promise<string> => {
    const res = await execFileAsync("git", ["--no-optional-locks", ...args], {
      cwd: repoRoot,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true
    });
    return res.stdout;
  };

  const blocks: string[] = [];
  if (scope === "base" && baseRef) {
    if (!isSafeGitRef(baseRef)) throw new Error(`非法分支引用：${baseRef}`);
    const mb = (await runGit(["merge-base", "HEAD", baseRef])).trim();
    const patch = redactDiffSecrets(await runGit(["diff", "--no-ext-diff", `${mb}...HEAD`]));
    if (patch) blocks.push(patch);
  } else if (scope === "commit" && baseRef) {
    if (!isSafeGitRef(baseRef)) throw new Error(`非法提交引用：${baseRef}`);
    const patch = redactDiffSecrets(await runGit(["show", "--no-ext-diff", "--patch", baseRef]));
    if (patch) blocks.push(patch);
  } else {
    const staged = redactDiffSecrets(await runGit(["diff", "--no-ext-diff", "--cached"]).catch(() => ""));
    const unstaged = redactDiffSecrets(await runGit(["diff", "--no-ext-diff"]).catch(() => ""));
    if (staged) blocks.push(`### Staged\n${staged}`);
    if (unstaged) blocks.push(`### Unstaged\n${unstaged}`);
    const untrackedRaw = await runGit(["ls-files", "--others", "--exclude-standard", "-z"]).catch(() => "");
    for (const rel of untrackedRaw.split("\0").filter(Boolean).slice(0, 8)) {
      if (isSensitiveAttachmentPath(rel) || isBlockedSecretFile(rel)) continue;
      const abs = join(repoRoot, rel);
      try {
        const st = lstatSync(abs);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 24 * 1024) continue;
        if (!isPathInsideDir(canonicalRealpath(repoRoot), canonicalRealpath(abs))) continue;
        const txt = readFileSync(abs, "utf8");
        if (txt.includes("\0")) continue;
        blocks.push(`### Untracked New File: ${rel}\n${txt.trimEnd()}`);
      } catch {
        // skip
      }
    }
  }

  const combined = blocks.join("\n\n").trim();
  const bytes = Buffer.byteLength(combined, "utf8");
  if (bytes <= MAX_REVIEW_DIFF_BYTES) {
    return { diffText: combined, truncated: false };
  }
  const clipped = Buffer.from(combined, "utf8").subarray(0, MAX_REVIEW_DIFF_BYTES).toString("utf8");
  return {
    diffText: `${clipped}\n\n... [Diff truncated at 56 KiB]`,
    truncated: true
  };
}

interface LensSpec {
  id: ReviewFindingLens;
  label: string;
  focusDirective: string;
}

const MULTI_LENS_SPECS: readonly LensSpec[] = [
  {
    id: "bug",
    label: "逻辑 Bug 与边界",
    focusDirective:
      "Focus strictly on logic bugs, null/undefined dereferences, race conditions, off-by-one errors, broken error handling, and behavioral regressions."
  },
  {
    id: "security",
    label: "安全与权限边界",
    focusDirective:
      "Focus strictly on security vulnerabilities: command/SQL/HTML injection, path traversal, symlink escape, SSRF, secret leakage, broken auth/CSRF, or missing trust checks."
  },
  {
    id: "test",
    label: "测试缺口与回归",
    focusDirective:
      "Focus strictly on missing tests for new branches/edge cases, brittle assertions, skipped tests, and error paths lacking regression coverage."
  }
];

function buildLensPrompt(spec: LensSpec, diffText: string, extraFocus?: string, language: "zh-CN" | "en" = "zh-CN"): string {
  const langRule =
    language === "en"
      ? "Write summary, title, detail, and suggestion in concise English."
      : "使用简洁清晰的中文填写 summary、title、detail 与 suggestion 字段。";
  return [
    `You are performing a strict READ-ONLY structured code review (Lens: ${spec.id}).`,
    spec.focusDirective,
    ...(extraFocus ? [`Additional user focus: ${extraFocus}`] : []),
    langRule,
    "",
    "Output ONLY a valid JSON object matching this exact schema inside a ```json code block:",
    "```json",
    "{",
    '  "summary": "1-2 sentence overall assessment for this lens",',
    '  "findings": [',
    "    {",
    '      "path": "relative/path/to/file.ts",',
    '      "line": 42,',
    '      "endLine": 45,',
    '      "severity": "P0" | "P1" | "P2",',
    '      "category": "bug" | "security" | "performance" | "test" | "maintainability",',
    '      "title": "Short specific issue title",',
    '      "detail": "Concrete root cause and impact",',
    '      "suggestion": "Actionable fix",',
    '      "confidence": 0.9',
    "    }",
    "  ]",
    "}",
    "```",
    "Rules:",
    "- Report ONLY concrete, high-signal issues anchored to exact relative paths and 1-indexed new-file line numbers present in the diff.",
    "- If no real issues exist for this lens, return an empty `findings: []` array.",
    "- Never suggest cosmetic formatting nitpicks.",
    "",
    "Diff to review:",
    "```diff",
    diffText,
    "```"
  ].join("\n");
}

async function runSingleReviewPass(options: {
  piBin: string;
  repoRoot: string;
  agentDirOverride?: string;
  offline?: boolean;
  preferredModel?: { provider: string; modelId: string };
  prompt: string;
  timeoutMs: number;
}): Promise<{ text: string; modelLabel?: string }> {
  const extraArgs = [
    "--no-session",
    "--tools",
    "read,grep,find,ls"
  ];
  if (options.preferredModel) {
    extraArgs.push("--model", `${options.preferredModel.provider}/${options.preferredModel.modelId}`);
  }
  const rpc = new PiRpcProcess({
    piBin: options.piBin,
    cwd: options.repoRoot,
    agentDir: options.agentDirOverride,
    offline: options.offline,
    extraArgs,
    ephemeralUsageSource: "review"
  });

  let output = "";
  let modelLabel: string | undefined;
  try {
    await rpc.start();
    const state = await rpc
      .sendCommand<{ model?: { provider?: string; id?: string } }>({ type: "get_state" }, 6_000)
      .catch(() => null);
    if (state?.model?.provider && state.model.id) {
      modelLabel = `${state.model.provider}/${state.model.id}`;
    }

    await new Promise<void>((resolveDone, rejectDone) => {
      const timer = setTimeout(() => {
        rejectDone(new Error("结构化代码预审超时"));
      }, options.timeoutMs);

      rpc.on("extension_ui_request", (req) => {
        if (req.id) {
          rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
        }
      });

      rpc.on("event", (event) => {
        const type = String(event.type || "");
        if (type === "message_update" && event.assistantMessageEvent && typeof event.assistantMessageEvent === "object") {
          const ame = event.assistantMessageEvent as Record<string, unknown>;
          if (ame.type === "text_delta" && typeof ame.delta === "string") {
            output += ame.delta;
          }
        }
        if (type === "agent_end") {
          clearTimeout(timer);
          resolveDone();
        }
      });

      rpc.on("exit", () => {
        clearTimeout(timer);
        resolveDone();
      });

      void rpc.sendCommand({ type: "prompt", message: options.prompt }).catch((err) => {
        clearTimeout(timer);
        rejectDone(err);
      });
    });

    if (!output.trim()) {
      const msgRes = await rpc
        .sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }, 6_000)
        .catch(() => null);
      const msgs = Array.isArray(msgRes?.messages) ? msgRes.messages : [];
      for (let i = msgs.length - 1; i >= 0; i--) {
        const msg = msgs[i];
        if (msg?.role !== "assistant") continue;
        const content = msg.content;
        if (typeof content === "string" && content.trim()) {
          output = content;
          break;
        }
        if (Array.isArray(content)) {
          const joined = content
            .map((p) => (p && typeof p === "object" && (p as Record<string, unknown>).type === "text" ? String((p as Record<string, unknown>).text ?? "") : ""))
            .join("");
          if (joined.trim()) {
            output = joined;
            break;
          }
        }
      }
    }

    return { text: output, modelLabel };
  } finally {
    await rpc.shutdown(1500).catch(() => {});
  }
}

export class StructuredReviewStore {
  private readonly store = new Map<string, StructuredReviewResult>();

  private key(projectId: string, folderId: string): string {
    return `${projectId}:${folderId}`;
  }

  public get(projectId: string, folderId: string): StructuredReviewResult | null {
    return this.store.get(this.key(projectId, folderId)) ?? null;
  }

  public set(projectId: string, folderId: string, result: StructuredReviewResult): void {
    const k = this.key(projectId, folderId);
    if (this.store.size >= MAX_STORED_REVIEWS && !this.store.has(k)) {
      const firstKey = this.store.keys().next().value;
      if (firstKey) this.store.delete(firstKey);
    }
    this.store.set(k, result);
  }

  public updateFindingStatus(
    projectId: string,
    folderId: string,
    findingId: string,
    status: ReviewFindingStatus
  ): StructuredReviewResult | null {
    const current = this.get(projectId, folderId);
    if (!current) return null;
    const nextFindings = current.findings.map((f) =>
      f.id === findingId ? { ...f, status } : f
    );
    const updated: StructuredReviewResult = { ...current, findings: nextFindings };
    this.set(projectId, folderId, updated);
    return updated;
  }

  public listOpenSummary(): Array<{
    projectId: string;
    folderId: string;
    openP0: number;
    openP1: number;
    openTotal: number;
    createdAt: number;
  }> {
    const out: Array<{
      projectId: string;
      folderId: string;
      openP0: number;
      openP1: number;
      openTotal: number;
      createdAt: number;
    }> = [];
    for (const [k, review] of this.store) {
      const sepIdx = k.indexOf(":");
      const projectId = sepIdx > 0 ? k.slice(0, sepIdx) : k;
      const folderId = sepIdx > 0 ? k.slice(sepIdx + 1) : "";
      let openP0 = 0;
      let openP1 = 0;
      let openTotal = 0;
      for (const f of review.findings) {
        if (f.status !== "open") continue;
        openTotal++;
        if (f.severity === "P0") openP0++;
        else if (f.severity === "P1") openP1++;
      }
      if (openTotal > 0) {
        out.push({ projectId, folderId, openP0, openP1, openTotal, createdAt: review.createdAt });
      }
    }
    return out;
  }
}

export async function runStructuredCodeReview(options: {
  folderPath: string;
  piBin: string;
  agentDirOverride?: string;
  offline?: boolean;
  execution?: ExecutionPolicy;
  preferredModel?: { provider: string; modelId: string };
  mode?: "single" | "multi-lens";
  scope?: "uncommitted" | "base" | "commit";
  baseRef?: string;
  focus?: string;
  language?: "zh-CN" | "en";
}): Promise<StructuredReviewResult> {
  const ctx = await inspectGitRepoContext(options.folderPath, true);
  const scope = options.scope ?? "uncommitted";
  const mode = options.mode === "multi-lens" ? "multi-lens" : "single";
  const language = options.language === "en" ? "en" : "zh-CN";

  const { diffText, truncated } = await collectRepoDiffForStructuredReview(
    ctx.repoRoot,
    scope,
    options.baseRef
  );

  if (!diffText) {
    return {
      reviewId: `rev_${crypto.randomBytes(6).toString("hex")}`,
      mode,
      scope,
      ...(options.baseRef ? { baseRef: options.baseRef } : {}),
      createdAt: Date.now(),
      summary: language === "en" ? "No uncommitted changes to review." : "当前范围内没有可预审的代码差异。",
      findings: [],
      truncatedDiff: false,
      lensesRun: []
    };
  }

  const lenses: readonly LensSpec[] =
    mode === "multi-lens"
      ? MULTI_LENS_SPECS
      : [
          {
            id: "general",
            label: "综合预审",
            focusDirective:
              "Review for concrete bugs, edge cases, security/permission flaws, and missing test coverage."
          }
        ];

  const settled = await Promise.allSettled(
    lenses.map(async (lens) => {
      const prompt = buildLensPrompt(lens, diffText, options.focus, language);
      const pass = await runSingleReviewPass({
        piBin: options.piBin,
        repoRoot: ctx.repoRoot,
        agentDirOverride: options.agentDirOverride,
        offline: options.offline,
        preferredModel: options.preferredModel,
        prompt,
        timeoutMs: mode === "multi-lens" ? LENS_TIMEOUT_MS : SINGLE_REVIEW_TIMEOUT_MS
      });
      const extracted = extractStructuredFindingsFromText(pass.text, ctx.repoRoot, lens.id);
      return {
        lens,
        summary: extracted.summary,
        findings: extracted.findings,
        modelLabel: pass.modelLabel
      };
    })
  );

  const batches: ReviewFinding[][] = [];
  const summaries: string[] = [];
  const lensesRun: string[] = [];
  let modelLabel: string | undefined;

  for (const res of settled) {
    if (res.status === "fulfilled") {
      lensesRun.push(res.value.lens.id);
      batches.push(res.value.findings);
      if (res.value.summary) {
        summaries.push(
          mode === "multi-lens" ? `[${res.value.lens.label}] ${res.value.summary}` : res.value.summary
        );
      }
      if (!modelLabel && res.value.modelLabel) modelLabel = res.value.modelLabel;
    }
  }

  if (lensesRun.length === 0) {
    const firstErr = settled.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
    throw new Error(firstErr instanceof Error ? firstErr.message : "结构化预审执行失败");
  }

  const findings = mergeAndRankFindings(batches);
  const summary =
    summaries.join(" ") ||
    (findings.length > 0
      ? language === "en"
        ? `Found ${findings.length} structured finding(s).`
        : `共发现 ${findings.length} 条需关注的预审问题。`
      : language === "en"
        ? "No high-signal issues found in the reviewed diff."
        : "当前差异未发现高置信度逻辑、安全或测试缺陷。");

  return {
    reviewId: `rev_${crypto.randomBytes(6).toString("hex")}`,
    mode,
    scope,
    ...(options.baseRef ? { baseRef: options.baseRef } : {}),
    createdAt: Date.now(),
    summary,
    findings,
    truncatedDiff: truncated,
    ...(modelLabel ? { modelLabel } : {}),
    lensesRun
  };
}
