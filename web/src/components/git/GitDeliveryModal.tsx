import { useEffect, useState } from "preact/hooks";
import type { GitFolderStatus, GitRemoteDeliveryStatus } from "@shared/types";
import {
  createProjectGitPr,
  fetchProjectGitRemoteStatus,
  pushProjectGitBranch
} from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";
import { ExternalLinkIcon } from "../Icons";
import { Select } from "../Select";

interface GitDeliveryModalProps {
  projectId: string;
  folder: GitFolderStatus;
  onClose: () => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}

export function GitDeliveryModal({ projectId, folder, onClose, onNotify }: GitDeliveryModalProps) {
  const [status, setStatus] = useState<GitRemoteDeliveryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [pushing, setPushing] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);
  const [selectedRemote, setSelectedRemote] = useState("");
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prBase, setPrBase] = useState("");
  const [prDraft, setPrDraft] = useState(false);
  const [pushLog, setPushLog] = useState<string | null>(null);
  const [createdPrUrl, setCreatedPrUrl] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadStatus = (preserveError = false) => {
    setLoading(true);
    if (!preserveError) setErrorText(null);
    void fetchProjectGitRemoteStatus(projectId, folder.folderId)
      .then((res) => {
        setStatus(res);
        setSelectedRemote((prev) => (prev && res.remotes.includes(prev) ? prev : res.defaultRemote || ""));
        setPrBase((prev) => prev || res.defaultBaseBranch || "");
      })
      .catch((err) => {
        setErrorText(err instanceof Error ? serverText(err.message) : uiText("读取远端状态失败"));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadStatus();
  }, [projectId, folder.folderId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pushing && !creatingPr) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pushing, creatingPr]);

  const branchChanged = !!status && status.branch !== folder.branch;
  const conflicts = folder.conflictFiles ?? [];
  const reviewRequired = branchChanged || conflicts.length > 0 || !!folder.inProgressOp;

  const handlePush = async () => {
    if (reviewRequired || !status || status.detached || pushing || creatingPr) return;
    setPushing(true);
    setErrorText(null);
    setPushLog(null);
    try {
      const res = await pushProjectGitBranch(projectId, {
        folderId: folder.folderId,
        expectedBranch: status.branch,
        expectedHead: status.headHash ?? undefined,
        remote: selectedRemote || undefined
      });
      setStatus(res.remoteStatus);
      setPushLog(res.output || uiText("已推送到 {0}", res.upstream));
      onNotify?.(uiText("已成功推送分支 {0} 到 {1}", res.branch, res.remote), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("推送失败"));
      loadStatus(true);
    } finally {
      setPushing(false);
    }
  };

  const handleCreatePr = async () => {
    if (reviewRequired || !status || status.detached || creatingPr || pushing || !prTitle.trim()) return;
    setCreatingPr(true);
    setErrorText(null);
    try {
      const res = await createProjectGitPr(projectId, {
        folderId: folder.folderId,
        expectedBranch: status.branch,
        title: prTitle.trim(),
        body: prBody,
        base: prBase.trim() || undefined,
        draft: prDraft
      });
      setStatus(res.remoteStatus);
      setCreatedPrUrl(res.url);
      onNotify?.(uiText("已创建 Pull Request：{0}", res.title), "info");
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("创建 PR 失败"));
      loadStatus(true);
    } finally {
      setCreatingPr(false);
    }
  };

  const busy = pushing || creatingPr;
  const needsPush = Boolean(status && !status.detached && (!status.upstream || status.ahead > 0));
  const canCreatePr = Boolean(
    status &&
      !reviewRequired && !status.detached &&
      status.ghAvailable &&
      status.ghAuthenticated &&
      !status.existingPr &&
      status.upstream &&
      status.ahead === 0 &&
      prTitle.trim()
  );

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div class="git-modal-card git-delivery-card" role="dialog" aria-modal="true" aria-label={uiText("推送与 Pull Request")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("推送与 Pull Request 交付")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={busy} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在检测远端追踪分支与 GitHub CLI 状态…")}</div>
        ) : status ? (
          <>
            <div class="git-modal-meta">
              <span>{uiText("目录：{0}", folder.folderName)}</span>
              <span>{uiText("分支：{0}", status.branch)}</span>
              <span>
                {status.upstream
                  ? uiText("上游：{0}（领先 {1} / 落后 {2}）", status.upstream, status.ahead, status.behind)
                  : uiText("尚未设置上游分支")}
              </span>
            </div>

            {reviewRequired ? <div class="wt-modal-warn-box" role="alert">
              {branchChanged ? uiText("分支已变化，请关闭并重新核对工作区。") :
                conflicts.length ? uiText("有 {0} 个文件冲突，请先解决再交付。",conflicts.length) :
                uiText("请先完成或中止当前 Git 操作。")}
            </div> : folder.changes.length > 0 ? <div class="wt-modal-warn-box">
              {uiText("工作区还有 {0} 个文件未提交。推送只包含已有提交。", folder.changes.length)}
            </div> : null}
            {status.detached ? (
              <div class="wt-modal-warn-box">
                <span>{uiText("当前处于分离 HEAD 状态，请先切换到本地分支后再执行推送或创建 PR。")}</span>
              </div>
            ) : (
              <>
                <section class="git-delivery-section">
                  <div class="git-delivery-sec-head">
                    <strong>{uiText("1. 推送分支到远端（非强制）")}</strong>
                    {status.remotes.length > 1 ? (
                      <Select
                        id="git-delivery-remote"
                        label={uiText("推送远端")}
                        value={selectedRemote}
                        disabled={busy}
                        options={status.remotes.map((r) => ({ value: r, label: r }))}
                        onChange={setSelectedRemote}
                        className="studio-select-sm studio-select-mono"
                        align="end"
                      />
                    ) : null}
                  </div>
                  {status.remotes.length === 0 ? (
                    <div class="wb-empty-note">{uiText("未配置 git remote，无法推送。")}</div>
                  ) : (
                    <div class="git-delivery-push-row">
                      <span class="git-ai-hint">
                        {status.behind > 0 && !needsPush ? uiText("当前分支落后上游 {0} 个提交。",status.behind) : needsPush
                          ? status.upstream
                            ? uiText("有 {0} 个本地提交等待推送到 {1}", status.ahead, status.upstream)
                            : uiText("将首次推送并绑定上游 {0}/{1}", selectedRemote || "origin", status.branch)
                          : uiText("当前分支已与远端同步（无需推送）")}
                      </span>
                      <button
                        type="button"
                        class="btn-primary-sm"
                        disabled={busy || reviewRequired || !needsPush}
                        onClick={() => void handlePush()}
                      >
                        {pushing ? uiText("推送中…") : uiText("推送到远端")}
                      </button>
                    </div>
                  )}
                  {pushLog ? <pre class="wt-modal-code">{pushLog}</pre> : null}
                </section>

                <section class="git-delivery-section">
                  <div class="git-delivery-sec-head">
                    <strong>{uiText("2. 创建 GitHub Pull Request")}</strong>
                    {status.ghAuthenticated && status.ghUser ? (
                      <span class="git-ai-hint">gh · @{status.ghUser}</span>
                    ) : null}
                  </div>

                  {status.existingPr ? (
                    <div class="git-delivery-pr-exists">
                      <span>
                        {uiText("当前分支已存在打开的 PR #{0}：{1}", status.existingPr.number, status.existingPr.title)}
                      </span>
                      {/^https?:\/\//i.test(status.existingPr.url) ? (
                        <a
                          href={status.existingPr.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="btn-ghost-sm"
                        >
                          <ExternalLinkIcon size={12} />
                          <span>{uiText("打开 PR")}</span>
                        </a>
                      ) : null}
                    </div>
                  ) : createdPrUrl ? (
                    <div class="git-delivery-pr-exists">
                      <span>{uiText("Pull Request 已创建成功")}</span>
                      {/^https?:\/\//i.test(createdPrUrl) ? (
                        <a href={createdPrUrl} target="_blank" rel="noopener noreferrer" class="btn-primary-sm">
                          <ExternalLinkIcon size={12} />
                          <span>{uiText("打开 PR")}</span>
                        </a>
                      ) : null}
                    </div>
                  ) : !status.ghAvailable || !status.ghAuthenticated ? (
                    <div class="wb-empty-note">
                      {!status.ghAvailable
                        ? uiText("未检测到 GitHub CLI (`gh`)。安装并登录 `gh auth login` 后即可直接在此创建 PR。")
                        : uiText("GitHub CLI (`gh`) 尚未登录。请在终端运行 `gh auth login` 后刷新状态。")}
                    </div>
                  ) : (
                    <>
                      {needsPush ? (
                        <div class="wb-empty-note">{uiText("请先完成上方「推送到远端」，再创建 Pull Request。")}</div>
                      ) : null}
                      <label class="wt-modal-field">
                        <span>{uiText("PR 标题")}</span>
                        <input
                          type="text"
                          class="wt-modal-input"
                          value={prTitle}
                          disabled={busy}
                          placeholder={uiText("例如：feat: add hunk staging and PR delivery")}
                          onInput={(e) => setPrTitle((e.target as HTMLInputElement).value)}
                        />
                      </label>
                      <label class="wt-modal-field">
                        <span>{uiText("目标基线分支（可选）")}</span>
                        <input
                          type="text"
                          class="wt-modal-input"
                          value={prBase}
                          disabled={busy}
                          placeholder={status.defaultBaseBranch || "main"}
                          onInput={(e) => setPrBase((e.target as HTMLInputElement).value)}
                        />
                      </label>
                      <label class="wt-modal-field">
                        <span>{uiText("PR 说明（Markdown）")}</span>
                        <textarea
                          class="git-commit-textarea"
                          value={prBody}
                          disabled={busy}
                          placeholder={uiText("简要说明变更背景、核心改动与验证结果…")}
                          onInput={(e) => setPrBody((e.target as HTMLTextAreaElement).value)}
                        />
                      </label>
                      <label class="wt-modal-checkbox">
                        <input
                          type="checkbox"
                          checked={prDraft}
                          disabled={busy}
                          onChange={(e) => setPrDraft((e.target as HTMLInputElement).checked)}
                        />
                        <span>{uiText("创建为 Draft PR")}</span>
                      </label>
                    </>
                  )}
                </section>
              </>
            )}
          </>
        ) : null}

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={loading || busy} onClick={() => loadStatus()}>
            {uiText("刷新状态")}
          </button>
          <button type="button" class="btn-ghost-sm" disabled={busy} onClick={onClose}>
            {uiText("关闭")}
          </button>
          {status && !status.existingPr && !createdPrUrl && status.ghAuthenticated ? (
            <button
              type="button"
              class="btn-primary-sm"
              disabled={!canCreatePr || busy}
              onClick={() => void handleCreatePr()}
            >
              {creatingPr ? uiText("创建中…") : uiText("创建 PR")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
