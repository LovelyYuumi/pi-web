import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import type {
  GhCiCheckItem,
  GhCiFailedLogPayload,
  GhCiPrOverviewPayload,
  GhPrReviewComment,
  GitFolderStatus,
  ReviewFinding,
  ReviewFindingSeverity,
  ReviewFindingStatus,
  StructuredReviewResult
} from "@shared/types";
import {
  fetchProjectGitHubCiLog,
  fetchProjectGitHubCiPr,
  replyToProjectPrComment,
  runProjectStructuredReview,
  updateProjectReviewFindingStatus
} from "../../lib/api";
import { uiText, useLanguage } from "../../lib/i18n";
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  RefreshIcon,
  ShieldIcon,
  SparklesIcon,
  WarningIcon
} from "../Icons";
import { Dialog } from "../ui/Dialog";

interface GitReviewCiBarProps {
  projectId: string;
  folder: GitFolderStatus;
  review: StructuredReviewResult | null;
  modelProvider?: string;
  modelId?: string;
  onReviewChange: (review: StructuredReviewResult | null) => void;
  onJumpToFinding: (folderId: string, relPath: string, line: number) => void;
  onFixPrompt: (prompt: string, runNow?: boolean) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onError: (message: string) => void;
}

export function buildSingleFindingPrompt(f: ReviewFinding): string {
  return [
    `请修复代码预审发现 [${f.severity}][${f.category}] ${f.path}:${f.line} — ${f.title}`,
    `问题说明：${f.detail}`,
    ...(f.suggestion ? [`修复建议：${f.suggestion}`] : []),
    "请在本地修改并运行相关测试验证，完成后等待我核对 Diff（切勿自动 git push）。"
  ].join("\n");
}

function buildBatchGoalPrompt(findings: readonly ReviewFinding[]): string {
  const lines = [
    `/goal 修复以下 ${findings.length} 条 P0/P1 代码预审发现并跑通相关本地测试（仅在本地修复并验证，完成后停下待我审阅，切勿自动执行 git push 或发送 PR 评论）：`,
    ""
  ];
  findings.slice(0, 12).forEach((f, idx) => {
    lines.push(`${idx + 1}. [${f.severity}][${f.category}] ${f.path}:${f.line} — ${f.title}`);
    lines.push(`   ${f.detail}`);
    if (f.suggestion) lines.push(`   建议：${f.suggestion}`);
  });
  return lines.join("\n");
}

function buildCiGoalPrompt(log: GhCiFailedLogPayload, branch?: string | null): string {
  return [
    `/goal 诊断并修复 GitHub Actions CI 失败（Run #${log.runId}${log.workflowName ? ` · ${log.workflowName}` : ""}${branch ? ` · 分支 ${branch}` : ""}），并在本地跑通对应测试。严格遵守半自动确认边界：仅本地修复与验证，完成后等待人工确认后再手动推送，绝不自动 git push。`,
    "",
    "### CI 失败日志（已脱敏）：",
    "```text",
    log.logExcerpt,
    "```"
  ].join("\n");
}

function buildPrCommentsGoalPrompt(
  pr: { number: number; title: string },
  comments: readonly GhPrReviewComment[]
): string {
  const lines = [
    `/goal 逐条处理 PR #${pr.number}（${pr.title}）的以下 ${comments.length} 条评审评论：在本地定位修改代码、跑通相关测试，并在总结里为每条评论草拟一句简洁专业的技术回复（供我确认后手动发送）。绝不自动 git push 或对外发送评论。`,
    ""
  ];
  comments.slice(0, 12).forEach((c, idx) => {
    lines.push(`${idx + 1}. [Comment #${c.id}] ${c.path}:${c.line} (@${c.author})`);
    lines.push(`   ${c.body.replace(/\n+/g, "\n   ")}`);
  });
  return lines.join("\n");
}

export function GitReviewCiBar({
  projectId,
  folder,
  review,
  modelProvider,
  modelId,
  onReviewChange,
  onJumpToFinding,
  onFixPrompt,
  onNotify,
  onError
}: GitReviewCiBarProps) {
  const language = useLanguage();
  const [reviewRunning, setReviewRunning] = useState<null | "single" | "multi-lens">(null);
  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<"all" | ReviewFindingSeverity>("all");
  const [cursorIdx, setCursorIdx] = useState(0);

  const [ciData, setCiData] = useState<GhCiPrOverviewPayload | null>(null);
  const [ciLoading, setCiLoading] = useState(false);
  const [ciDrawerOpen, setCiDrawerOpen] = useState(false);
  const [selectedCommentIds, setSelectedCommentIds] = useState<Record<string, boolean>>({});

  const [logModal, setLogModal] = useState<GhCiFailedLogPayload | null>(null);
  const [loadingLogRunId, setLoadingLogRunId] = useState<string | null>(null);

  const [replyModal, setReplyModal] = useState<{
    prNumber: number;
    comment: GhPrReviewComment;
    draft: string;
    submitting: boolean;
  } | null>(null);

  const loadCiPr = useCallback(async (signal?: AbortSignal) => {
    if (!folder.isGitRepo) return;
    setCiLoading(true);
    try {
      const data = await fetchProjectGitHubCiPr(projectId, folder.folderId, signal);
      if (!signal?.aborted) setCiData(data);
    } catch {
      // Non-fatal: gh might be absent or repo has no remote
    } finally {
      if (!signal?.aborted) setCiLoading(false);
    }
  }, [projectId, folder.folderId, folder.isGitRepo]);

  useEffect(() => {
    setCiData(null);
    setSelectedCommentIds({});
    setCursorIdx(0);
    if (!folder.isGitRepo) return;
    const ac = new AbortController();
    void loadCiPr(ac.signal);
    return () => ac.abort();
  }, [loadCiPr, folder.isGitRepo]);

  const handleRunReview = async (mode: "single" | "multi-lens") => {
    if (reviewRunning) return;
    setReviewRunning(mode);
    try {
      const res = await runProjectStructuredReview(projectId, {
        folderId: folder.folderId,
        mode,
        scope: "uncommitted",
        ...(modelProvider && modelId ? { provider: modelProvider, modelId } : {}),
        language
      });
      onReviewChange(res.review);
      setReviewDrawerOpen(true);
      setCursorIdx(0);
      if (res.review.findings.length > 0) {
        onNotify?.(
          uiText("AI 预审完成：发现 {0} 条需关注问题", res.review.findings.length),
          "info"
        );
      } else {
        onNotify?.(uiText("AI 预审完成：未发现高置信度缺陷"), "info");
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("AI 预审执行失败"));
    } finally {
      setReviewRunning(null);
    }
  };

  const handleStatusChange = async (findingId: string, status: ReviewFindingStatus) => {
    try {
      const res = await updateProjectReviewFindingStatus(projectId, {
        folderId: folder.folderId,
        findingId,
        status
      });
      onReviewChange(res.review);
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("更新预审状态失败"));
    }
  };

  const openFindings = useMemo(
    () => (review?.findings ?? []).filter((f) => f.status === "open"),
    [review]
  );

  const visibleFindings = useMemo(() => {
    const base = (review?.findings ?? []).filter((f) => f.status !== "dismissed");
    if (severityFilter === "all") return base;
    return base.filter((f) => f.severity === severityFilter);
  }, [review, severityFilter]);

  const p0Count = openFindings.filter((f) => f.severity === "P0").length;
  const p1Count = openFindings.filter((f) => f.severity === "P1").length;
  const p2Count = openFindings.filter((f) => f.severity === "P2").length;
  const urgentFindings = openFindings.filter((f) => f.severity === "P0" || f.severity === "P1");

  const failedChecks = (ciData?.checks ?? []).filter((c) => c.conclusion === "failure");
  const pendingChecks = (ciData?.checks ?? []).filter((c) => c.conclusion === "pending" || c.status === "in_progress" || c.status === "queued");
  const prComments = ciData?.prComments ?? [];
  const selectedComments = prComments.filter((c) => selectedCommentIds[c.id]);

  const handleInspectFailedLog = async (check: GhCiCheckItem, launchGoal: boolean) => {
    if (!check.runId) {
      onError(uiText("该检查项缺少 GitHub Actions Run ID，请直接点击外链查看。"));
      return;
    }
    setLoadingLogRunId(check.runId);
    try {
      const log = await fetchProjectGitHubCiLog(projectId, check.runId, folder.folderId);
      if (launchGoal) {
        onFixPrompt(buildCiGoalPrompt(log, ciData?.branch), true);
        onNotify?.(uiText("已拉取脱敏 CI 失败日志并启动本地 /goal 诊断修复（绝不自动推送）"), "info");
      } else {
        setLogModal(log);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("拉取 CI 失败日志失败"));
    } finally {
      setLoadingLogRunId(null);
    }
  };

  const handleSendConfirmedReply = async () => {
    if (!replyModal || replyModal.submitting) return;
    const body = replyModal.draft.trim();
    if (!body) return;
    setReplyModal((prev) => (prev ? { ...prev, submitting: true } : null));
    try {
      await replyToProjectPrComment(projectId, {
        folderId: folder.folderId,
        prNumber: replyModal.prNumber,
        commentId: replyModal.comment.id,
        body,
        confirmedByUser: true
      });
      onNotify?.(uiText("已向 PR #{0} 发送人工确认回复", replyModal.prNumber), "info");
      setReplyModal(null);
      void loadCiPr();
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("发送 PR 回复失败"));
      setReplyModal((prev) => (prev ? { ...prev, submitting: false } : null));
    }
  };

  if (!folder.isGitRepo) return null;

  return (
    <div class="git-review-ci-shell">
      <div class="git-review-ci-strip">
        <div class="git-review-ci-group">
          <button
            type="button"
            class="btn-secondary btn-xs"
            disabled={Boolean(reviewRunning)}
            onClick={() => void handleRunReview("single")}
          >
            <SparklesIcon size={12} />
            {reviewRunning === "single" ? uiText("预审中…") : uiText("AI 预审")}
          </button>
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={Boolean(reviewRunning)}
            data-tooltip={uiText("并行运行逻辑 Bug、安全边界、测试缺口三路只读审查并去重合并")}
            onClick={() => void handleRunReview("multi-lens")}
          >
            <ShieldIcon size={12} />
            {reviewRunning === "multi-lens" ? uiText("多视角并行中…") : uiText("多视角预审")}
          </button>
          {review ? (
            <button
              type="button"
              class={`git-rc-pill${p0Count > 0 ? " is-danger" : p1Count > 0 ? " is-warn" : " is-ok"}`}
              aria-expanded={reviewDrawerOpen}
              onClick={() => setReviewDrawerOpen((o) => !o)}
            >
              {reviewDrawerOpen ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
              <span>
                {openFindings.length > 0
                  ? uiText("预审 {0} 项", openFindings.length)
                  : uiText("预审无阻塞")}
              </span>
              {p0Count > 0 ? <strong class="num">P0:{p0Count}</strong> : null}
              {p1Count > 0 ? <strong class="num">P1:{p1Count}</strong> : null}
            </button>
          ) : null}
          {urgentFindings.length > 0 ? (
            <button
              type="button"
              class="btn-primary btn-xs"
              onClick={() => onFixPrompt(buildBatchGoalPrompt(urgentFindings), true)}
            >
              {uiText("批量修复 P0/P1")}
            </button>
          ) : null}
        </div>

        <div class="git-review-ci-group">
          <button
            type="button"
            class={`git-rc-pill${failedChecks.length > 0 ? " is-danger" : prComments.length > 0 ? " is-warn" : ciData?.checks.length ? " is-ok" : ""}`}
            aria-expanded={ciDrawerOpen}
            onClick={() => setCiDrawerOpen((o) => !o)}
          >
            {failedChecks.length > 0 ? (
              <AlertIcon size={11} />
            ) : pendingChecks.length > 0 ? (
              <ClockIcon size={11} />
            ) : (
              <CheckIcon size={11} />
            )}
            <span>
              {failedChecks.length > 0
                ? uiText("CI 失败 {0}", failedChecks.length)
                : pendingChecks.length > 0
                  ? uiText("CI 运行中 {0}", pendingChecks.length)
                  : ciData?.checks.length
                    ? uiText("CI 通过 {0}", ciData.checks.length)
                    : uiText("CI / PR")}
            </span>
            {prComments.length > 0 ? (
              <span class="git-rc-comment-count num">{uiText("{0} 条评论", prComments.length)}</span>
            ) : null}
          </button>
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={ciLoading}
            aria-label={uiText("刷新 GitHub CI 与 PR 状态")}
            onClick={() => void loadCiPr()}
          >
            <RefreshIcon size={11} />
          </button>
        </div>
      </div>

      {review && reviewDrawerOpen ? (
        <div class="git-rc-drawer">
          <div class="git-rc-drawer-head">
            <div class="git-rc-filter-row" role="group" aria-label={uiText("按严重度筛选预审问题")}>
              {(["all", "P0", "P1", "P2"] as const).map((sev) => (
                <button
                  key={sev}
                  type="button"
                  class={`git-rc-filter-btn${severityFilter === sev ? " is-active" : ""}`}
                  aria-pressed={severityFilter === sev}
                  onClick={() => {
                    setSeverityFilter(sev);
                    setCursorIdx(0);
                  }}
                >
                  {sev === "all"
                    ? uiText("全部 ({0})", openFindings.length)
                    : sev === "P0"
                      ? `P0 (${p0Count})`
                      : sev === "P1"
                        ? `P1 (${p1Count})`
                        : `P2 (${p2Count})`}
                </button>
              ))}
            </div>
            {visibleFindings.length > 0 ? (
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() => {
                  const next = visibleFindings[cursorIdx % visibleFindings.length]!;
                  setCursorIdx((i) => (i + 1) % visibleFindings.length);
                  onJumpToFinding(folder.folderId, next.path, next.line);
                }}
              >
                {uiText("下一条问题")}
              </button>
            ) : null}
          </div>

          {review.summary ? <p class="git-rc-summary">{review.summary}</p> : null}

          {visibleFindings.length === 0 ? (
            <p class="git-rc-empty">{uiText("当前筛选条件下没有未处理的预审问题。")}</p>
          ) : (
            <div class="git-rc-finding-list">
              {visibleFindings.map((f) => (
                <div key={f.id} class={`git-rc-finding-item is-${f.severity.toLowerCase()}`}>
                  <button
                    type="button"
                    class="git-rc-finding-main"
                    onClick={() => onJumpToFinding(folder.folderId, f.path, f.line)}
                  >
                    <span class={`wb-ai-finding-sev is-${f.severity.toLowerCase()}`}>{f.severity}</span>
                    <span class="git-rc-finding-path num">{f.path}:{f.line}</span>
                    <span class="git-rc-finding-title">{f.title}</span>
                  </button>
                  <div class="git-rc-finding-btns">
                    <button
                      type="button"
                      class="btn-secondary btn-xs"
                      onClick={() => onFixPrompt(buildSingleFindingPrompt(f), false)}
                    >
                      {uiText("交给 Agent 修复")}
                    </button>
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      onClick={() => void handleStatusChange(f.id, "dismissed")}
                    >
                      {uiText("忽略")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {ciDrawerOpen ? (
        <div class="git-rc-drawer">
          <div class="git-rc-drawer-head">
            <div class="git-rc-ci-title">
              <strong>{uiText("GitHub CI & PR 闭环")}</strong>
              {ciData?.pr ? (
                <a class="git-rc-pr-link num" href={ciData.pr.url} target="_blank" rel="noreferrer">
                  PR #{ciData.pr.number} · {ciData.pr.title}
                  <ExternalLinkIcon size={11} />
                </a>
              ) : ciData?.branch ? (
                <span class="git-rc-branch-tag num">{ciData.branch}</span>
              ) : null}
            </div>
            <span class="git-rc-safe-note">
              <ShieldIcon size={11} />
              {uiText("半自动模式：绝不未经确认自动 Push 或发评")}
            </span>
          </div>

          {!ciData ? (
            <p class="git-rc-empty">{ciLoading ? uiText("正在查询本机 gh CLI…") : uiText("暂无 GitHub CI 状态。")}</p>
          ) : !ciData.ghAvailable ? (
            <p class="git-rc-empty">{uiText("本机未安装 GitHub CLI（gh），安装并执行 `gh auth login` 后可自动同步 CI 与 PR 评论。")}</p>
          ) : !ciData.ghAuthenticated ? (
            <p class="git-rc-empty">{uiText("GitHub CLI（gh）尚未登录，请在终端运行 `gh auth login` 后点击刷新。")}</p>
          ) : (
            <>
              <div class="git-rc-subsection">
                <div class="git-rc-subhead">{uiText("Actions 检查 ({0})", ciData.checks.length)}</div>
                {ciData.checks.length === 0 ? (
                  <p class="git-rc-empty">{uiText("当前分支暂无 GitHub Actions 检查记录。")}</p>
                ) : (
                  <div class="git-rc-check-list">
                    {ciData.checks.map((chk, idx) => (
                      <div key={`${chk.name}-${idx}`} class={`git-rc-check-row is-${chk.conclusion}`}>
                        <span class="git-rc-check-badge">
                          {chk.conclusion === "failure"
                            ? uiText("失败")
                            : chk.conclusion === "success"
                              ? uiText("通过")
                              : uiText("进行中")}
                        </span>
                        <span class="git-rc-check-name">{chk.workflow ? `${chk.workflow} / ${chk.name}` : chk.name}</span>
                        <div class="git-rc-check-actions">
                          {chk.conclusion === "failure" && chk.runId ? (
                            <>
                              <button
                                type="button"
                                class="btn-ghost-sm"
                                disabled={loadingLogRunId === chk.runId}
                                onClick={() => void handleInspectFailedLog(chk, false)}
                              >
                                {loadingLogRunId === chk.runId ? uiText("拉取中…") : uiText("失败日志")}
                              </button>
                              <button
                                type="button"
                                class="btn-primary btn-xs"
                                disabled={loadingLogRunId === chk.runId}
                                onClick={() => void handleInspectFailedLog(chk, true)}
                              >
                                {uiText("/goal 诊断修复")}
                              </button>
                            </>
                          ) : null}
                          {chk.link ? (
                            <a class="btn-ghost-sm" href={chk.link} target="_blank" rel="noreferrer">
                              <ExternalLinkIcon size={11} />
                            </a>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div class="git-rc-subsection">
                <div class="git-rc-subhead">
                  <span>{uiText("PR 行内评审评论收件箱 ({0})", prComments.length)}</span>
                  {selectedComments.length > 0 && ciData.pr ? (
                    <button
                      type="button"
                      class="btn-primary btn-xs"
                      onClick={() => {
                        onFixPrompt(buildPrCommentsGoalPrompt(ciData.pr!, selectedComments), true);
                        onNotify?.(
                          uiText("已将 {0} 条 PR 评论转入本地 /goal 修复并草拟回复", selectedComments.length),
                          "info"
                        );
                      }}
                    >
                      {uiText("一键 /goal 修复所选 ({0})", selectedComments.length)}
                    </button>
                  ) : null}
                </div>
                {prComments.length === 0 ? (
                  <p class="git-rc-empty">{uiText("当前 PR 没有待处理的行内评审评论。")}</p>
                ) : (
                  <div class="git-rc-pr-comments">
                    {prComments.map((c) => (
                      <div key={c.id} class="git-rc-pr-comment-row">
                        <label class="git-rc-pr-comment-check">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedCommentIds[c.id])}
                            onChange={(e) =>
                              setSelectedCommentIds((prev) => ({
                                ...prev,
                                [c.id]: (e.target as HTMLInputElement).checked
                              }))
                            }
                          />
                          <div class="git-rc-pr-comment-body">
                            <div class="git-rc-pr-comment-meta">
                              <button
                                type="button"
                                class="git-rc-link-btn num"
                                onClick={() => onJumpToFinding(folder.folderId, c.path, c.line)}
                              >
                                {c.path}:{c.line}
                              </button>
                              <span class="git-rc-author">@{c.author}</span>
                            </div>
                            <p>{c.body}</p>
                          </div>
                        </label>
                        {ciData.pr ? (
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() =>
                              setReplyModal({
                                prNumber: ciData.pr!.number,
                                comment: c,
                                draft: "",
                                submitting: false
                              })
                            }
                          >
                            {uiText("回复到 PR")}
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}

      <Dialog
        open={Boolean(logModal)}
        onClose={() => setLogModal(null)}
        size="l"
        title={logModal ? uiText("CI 失败日志 · Run #{0}", logModal.runId) : ""}
        description={uiText("已通过本机 gh CLI 拉取并自动脱敏，最大保留尾部 24 KiB 关键错误栈。")}
        footer={
          logModal ? (
            <div class="repo-map-dialog-footer">
              <button
                type="button"
                class="btn-primary btn-sm"
                onClick={() => {
                  onFixPrompt(buildCiGoalPrompt(logModal, ciData?.branch), true);
                  setLogModal(null);
                  onNotify?.(uiText("已启动本地 /goal 诊断修复（绝不自动推送）"), "info");
                }}
              >
                {uiText("一键 /goal 诊断修复")}
              </button>
              <button type="button" class="btn-secondary btn-sm" onClick={() => setLogModal(null)}>
                {uiText("关闭")}
              </button>
            </div>
          ) : undefined
        }
      >
        <pre class="repo-map-preview-pre">{logModal?.logExcerpt ?? ""}</pre>
      </Dialog>

      <Dialog
        open={Boolean(replyModal)}
        onClose={() => setReplyModal(null)}
        size="m"
        title={replyModal ? uiText("确认发送回复到 PR #{0}", replyModal.prNumber) : ""}
        description={
          replyModal
            ? uiText("目标位置：{0}:{1}（@{2}）", replyModal.comment.path, replyModal.comment.line, replyModal.comment.author)
            : undefined
        }
        footer={
          replyModal ? (
            <div class="repo-map-dialog-footer">
              <button type="button" class="btn-secondary btn-sm" disabled={replyModal.submitting} onClick={() => setReplyModal(null)}>
                {uiText("取消")}
              </button>
              <button
                type="button"
                class="btn-primary btn-sm"
                disabled={replyModal.submitting || !replyModal.draft.trim()}
                onClick={() => void handleSendConfirmedReply()}
              >
                {replyModal.submitting ? uiText("发送中…") : uiText("确认发送到 PR")}
              </button>
            </div>
          ) : undefined
        }
      >
        {replyModal ? (
          <div class="git-rc-reply-dialog">
            <div class="git-rc-reply-warn" role="status">
              <WarningIcon size={14} />
              <span>{uiText("二次确认：点击「确认发送到 PR」后才会调用本机 gh CLI 向远端 GitHub PR 写入该条回复。")}</span>
            </div>
            <blockquote class="git-rc-reply-quote">{replyModal.comment.body}</blockquote>
            <textarea
              class="ui-input git-rc-reply-textarea"
              rows={4}
              value={replyModal.draft}
              placeholder={uiText("输入或粘贴本地修复后草拟的技术回复…")}
              onInput={(e) =>
                setReplyModal((prev) =>
                  prev ? { ...prev, draft: (e.target as HTMLTextAreaElement).value } : null
                )
              }
            />
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
