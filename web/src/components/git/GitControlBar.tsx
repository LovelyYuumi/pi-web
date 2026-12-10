import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { GitBranchInfo, GitFolderStatus, GitPullMode } from "@shared/types";
import { serverText, uiText } from "../../lib/i18n";
import {
  abortProjectGitOp,
  checkoutProjectGitBranch,
  deleteProjectGitBranch,
  fetchProjectGitBranches,
  fetchProjectGitRemote,
  mergeProjectGitBranch,
  pullProjectGitBranch,
  rebaseProjectGitBranch,
  stageProjectGitFiles,
  unstageProjectGitFiles
} from "../../lib/api";
import { CheckIcon, GitBranchIcon, RefreshIcon, SparklesIcon, WarningIcon } from "../Icons";

interface GitControlBarProps {
  projectId: string;
  folder: GitFolderStatus;
  busy: boolean;
  showStageActions?: boolean;
  hasIdea?: boolean;
  onBusyChange: (busy: boolean) => void;
  onFoldersUpdated: (folders: GitFolderStatus[]) => void;
  onOpenCommitModal: (folder: GitFolderStatus) => void;
  onOpenDeliveryModal?: (folder: GitFolderStatus) => void;
  onCompareBranch?: (folder: GitFolderStatus, baseRef: string) => void;
  onOpenFile?: (folderId: string, relPath: string) => void;
  onOpenInIdea?: (folder: GitFolderStatus) => void;
  onAskAiResolveConflicts?: (folder: GitFolderStatus) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onError: (message: string) => void;
}

export function GitControlBar({
  projectId,
  folder,
  busy,
  showStageActions = true,
  hasIdea = false,
  onBusyChange,
  onFoldersUpdated,
  onOpenCommitModal,
  onOpenDeliveryModal,
  onCompareBranch,
  onOpenFile,
  onOpenInIdea,
  onAskAiResolveConflicts,
  onNotify,
  onError
}: GitControlBarProps) {
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [pullMenuOpen, setPullMenuOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [newBranchName, setNewBranchName] = useState("");
  const [expandedBranch, setExpandedBranch] = useState<string | null>(null);
  const [pendingForceDelete, setPendingForceDelete] = useState<string | null>(null);

  const branchWrapRef = useRef<HTMLDivElement>(null);
  const pullWrapRef = useRef<HTMLDivElement>(null);

  const authorized = folder.repoRootAuthorized !== false;
  const stagedPaths = useMemo(
    () => folder.changes.filter((c) => c.staged).map((c) => c.path),
    [folder.changes]
  );
  const unstagedPaths = useMemo(
    () => folder.changes.filter((c) => c.unstaged || c.untracked).map((c) => c.path),
    [folder.changes]
  );
  const stagedCount = folder.stagedCount ?? stagedPaths.length;
  const conflictFiles = folder.conflictFiles ?? [];
  const hasConflictState = Boolean(folder.inProgressOp) || conflictFiles.length > 0;

  useEffect(() => {
    if (!branchMenuOpen && !pullMenuOpen) return;
    const handleDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (branchMenuOpen && branchWrapRef.current && !branchWrapRef.current.contains(target)) {
        setBranchMenuOpen(false);
        setExpandedBranch(null);
        setPendingForceDelete(null);
      }
      if (pullMenuOpen && pullWrapRef.current && !pullWrapRef.current.contains(target)) {
        setPullMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBranchMenuOpen(false);
        setPullMenuOpen(false);
        setExpandedBranch(null);
        setPendingForceDelete(null);
      }
    };
    document.addEventListener("mousedown", handleDocClick);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleDocClick);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [branchMenuOpen, pullMenuOpen]);

  const reloadBranches = async () => {
    setLoadingBranches(true);
    try {
      const res = await fetchProjectGitBranches(projectId, folder.folderId);
      setBranches(res.branches);
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("读取分支列表失败"));
      setBranchMenuOpen(false);
    } finally {
      setLoadingBranches(false);
    }
  };

  const openBranchMenu = async () => {
    if (!folder.isGitRepo || busy) return;
    const next = !branchMenuOpen;
    setBranchMenuOpen(next);
    setPullMenuOpen(false);
    setExpandedBranch(null);
    setPendingForceDelete(null);
    if (!next) return;
    await reloadBranches();
  };

  const handleCheckout = async (branchName: string, create = false) => {
    const trimmed = branchName.trim();
    if (!trimmed || busy || !authorized) return;
    onBusyChange(true);
    try {
      const res = await checkoutProjectGitBranch(projectId, {
        folderId: folder.folderId,
        branch: trimmed,
        create
      });
      onFoldersUpdated(res.folders);
      setBranchMenuOpen(false);
      setExpandedBranch(null);
      setNewBranchName("");
      setFilterText("");
      onNotify?.(
        create ? uiText("已创建并切换到分支 {0}", res.branch) : uiText("已切换到分支 {0}", res.branch),
        "info"
      );
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("切换分支失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handleFetch = async () => {
    if (!authorized || busy) return;
    onBusyChange(true);
    try {
      const res = await fetchProjectGitRemote(projectId, folder.folderId);
      onFoldersUpdated(res.folders);
      onNotify?.(uiText("Fetch 完成，已同步远端分支引用"), "info");
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("执行 Fetch 失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handlePull = async (mode: GitPullMode) => {
    if (!authorized || busy) return;
    setPullMenuOpen(false);
    onBusyChange(true);
    try {
      const res = await pullProjectGitBranch(projectId, { folderId: folder.folderId, mode });
      onFoldersUpdated(res.folders);
      if (res.conflicted) {
        onNotify?.(uiText("拉取时发生冲突（{0} 个文件），请处理冲突或中止操作", res.conflictFiles?.length ?? 0), "warning");
      } else {
        onNotify?.(
          mode === "rebase" ? uiText("已通过 Rebase 拉取远端更新") : uiText("已拉取远端最新更改"),
          "info"
        );
      }
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("执行 Pull 失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handleMerge = async (sourceRef: string) => {
    if (!authorized || busy) return;
    onBusyChange(true);
    try {
      const res = await mergeProjectGitBranch(projectId, { folderId: folder.folderId, sourceRef });
      onFoldersUpdated(res.folders);
      setBranchMenuOpen(false);
      setExpandedBranch(null);
      if (res.conflicted) {
        onNotify?.(uiText("合并 {0} 时发生冲突，请处理冲突或中止合并", sourceRef), "warning");
      } else {
        onNotify?.(uiText("已将 {0} 合并到当前分支", sourceRef), "info");
      }
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("合并分支失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handleRebase = async (ontoRef: string) => {
    if (!authorized || busy) return;
    onBusyChange(true);
    try {
      const res = await rebaseProjectGitBranch(projectId, { folderId: folder.folderId, ontoRef });
      onFoldersUpdated(res.folders);
      setBranchMenuOpen(false);
      setExpandedBranch(null);
      if (res.conflicted) {
        onNotify?.(uiText("变基到 {0} 时发生冲突，请处理冲突或中止变基", ontoRef), "warning");
      } else {
        onNotify?.(uiText("已将当前分支变基到 {0}", ontoRef), "info");
      }
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("变基操作失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handleDeleteBranch = async (branchName: string, force: boolean) => {
    if (!authorized || busy) return;
    onBusyChange(true);
    try {
      const res = await deleteProjectGitBranch(projectId, {
        folderId: folder.folderId,
        branch: branchName,
        force
      });
      onFoldersUpdated(res.folders);
      setPendingForceDelete(null);
      setExpandedBranch(null);
      onNotify?.(uiText("已删除本地分支 {0}", branchName), "info");
      await reloadBranches();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!force && /未合并|not fully merged/i.test(msg)) {
        setPendingForceDelete(branchName);
        onNotify?.(uiText("分支 {0} 存在未合并提交，请再次点击「强制删除」确认", branchName), "warning");
      } else {
        onError(err instanceof Error ? serverText(err.message) : uiText("删除分支失败"));
      }
    } finally {
      onBusyChange(false);
    }
  };

  const handleAbort = async () => {
    if (!authorized || busy) return;
    onBusyChange(true);
    try {
      const res = await abortProjectGitOp(projectId, folder.folderId);
      onFoldersUpdated(res.folders);
      onNotify?.(serverText(res.summary), "info");
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("中止操作失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handleStageAll = async () => {
    if (!authorized || busy || unstagedPaths.length === 0) return;
    onBusyChange(true);
    try {
      const res = await stageProjectGitFiles(projectId, folder.folderId, unstagedPaths);
      onFoldersUpdated(res.folders);
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("暂存全部更改失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const handleUnstageAll = async () => {
    if (!authorized || busy || stagedPaths.length === 0) return;
    onBusyChange(true);
    try {
      const res = await unstageProjectGitFiles(projectId, folder.folderId, stagedPaths);
      onFoldersUpdated(res.folders);
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("取消全部暂存失败"));
    } finally {
      onBusyChange(false);
    }
  };

  const { localBranches, remoteBranches } = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const matched = q ? branches.filter((b) => b.name.toLowerCase().includes(q)) : branches;
    return {
      localBranches: matched.filter((b) => b.kind !== "remote"),
      remoteBranches: matched.filter((b) => b.kind === "remote")
    };
  }, [branches, filterText]);

  const renderBranchRow = (br: GitBranchInfo) => {
    const isExpanded = expandedBranch === br.name;
    const isRemote = br.kind === "remote";
    return (
      <div key={`${br.kind || "local"}:${br.name}`} class={`wb-branch-row-wrap${isExpanded ? " is-expanded" : ""}`}>
        <button
          type="button"
          class={`wb-branch-item ${br.current ? "active" : ""}`}
          disabled={busy}
          onClick={() => {
            setExpandedBranch((prev) => (prev === br.name ? null : br.name));
            setPendingForceDelete(null);
          }}
        >
          <span class="wb-branch-item-name" data-tooltip={br.name}>
            {br.name}
          </span>
          <span class="wb-branch-track">
            {br.current ? <CheckIcon size={12} /> : br.track || ""}
          </span>
        </button>

        {isExpanded ? (
          <div class="wb-branch-actions-drawer">
            {!br.current && authorized ? (
              <button
                type="button"
                class="wb-branch-act-btn is-primary"
                disabled={busy}
                onClick={() => void handleCheckout(br.name, false)}
              >
                {isRemote ? uiText("检出本地") : uiText("切换")}
              </button>
            ) : null}
            {onCompareBranch ? (
              <button
                type="button"
                class="wb-branch-act-btn"
                disabled={busy}
                onClick={() => {
                  setBranchMenuOpen(false);
                  setExpandedBranch(null);
                  onCompareBranch(folder, br.name);
                }}
              >
                {uiText("对比差异")}
              </button>
            ) : null}
            {!br.current && authorized ? (
              <>
                <button
                  type="button"
                  class="wb-branch-act-btn"
                  disabled={busy}
                  onClick={() => void handleMerge(br.name)}
                >
                  {uiText("合并到当前")}
                </button>
                <button
                  type="button"
                  class="wb-branch-act-btn"
                  disabled={busy}
                  onClick={() => void handleRebase(br.name)}
                >
                  {uiText("变基到此")}
                </button>
              </>
            ) : null}
            {!isRemote && !br.current && authorized ? (
              pendingForceDelete === br.name ? (
                <button
                  type="button"
                  class="wb-branch-act-btn is-danger"
                  disabled={busy}
                  onClick={() => void handleDeleteBranch(br.name, true)}
                >
                  {uiText("确认强制删除")}
                </button>
              ) : (
                <button
                  type="button"
                  class="wb-branch-act-btn is-danger"
                  disabled={busy}
                  onClick={() => void handleDeleteBranch(br.name, false)}
                >
                  {uiText("删除")}
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const opLabel =
    folder.inProgressOp === "rebase"
      ? uiText("变基")
      : folder.inProgressOp === "cherry-pick"
        ? uiText("拣选")
        : uiText("合并");

  return (
    <div class="wb-git-bar-block">
      <div class="wb-git-folder-head">
        <div class="wb-git-head-left">
          <span class="wb-git-folder-name">{folder.folderName}</span>
          {folder.isGitRepo ? (
            <div class="wb-branch-wrap" ref={branchWrapRef}>
              <button
                type="button"
                class="wb-branch-btn"
                disabled={busy}
                onClick={() => void openBranchMenu()}
                data-tooltip={
                  authorized
                    ? uiText("分支管理：切换 / 对比差异 / 合并 / 变基 / 新建（当前：{0}）", folder.branch)
                    : uiText("当前目录非仓库根目录（{0}），仅支持只读分支对比", folder.toplevelName || "")
                }
              >
                <GitBranchIcon size={11} />
                <span class="wb-branch-btn-label">{folder.branch}</span>
                {typeof folder.ahead === "number" && folder.ahead > 0 ? (
                  <span class="wb-branch-ab mono" data-tooltip={uiText("领先远端 {0} 个提交", folder.ahead)}>
                    ↑{folder.ahead}
                  </span>
                ) : null}
                {typeof folder.behind === "number" && folder.behind > 0 ? (
                  <span class="wb-branch-ab is-behind mono" data-tooltip={uiText("落后远端 {0} 个提交", folder.behind)}>
                    ↓{folder.behind}
                  </span>
                ) : null}
                <span aria-hidden="true">▾</span>
              </button>
              {branchMenuOpen ? (
                <div class="wb-branch-popover wb-branch-popover-rich" role="dialog" aria-label={uiText("Git 分支管理")}>
                  <input
                    type="text"
                    class="wb-branch-search"
                    placeholder={uiText("筛选本地或远端分支…")}
                    value={filterText}
                    onInput={(e) => setFilterText((e.target as HTMLInputElement).value)}
                  />
                  <div class="wb-branch-list">
                    {loadingBranches ? (
                      <div class="wb-empty-note" style={{ padding: "8px" }}>{uiText("加载分支列表…")}</div>
                    ) : localBranches.length === 0 && remoteBranches.length === 0 ? (
                      <div class="wb-empty-note" style={{ padding: "8px" }}>{uiText("无匹配分支")}</div>
                    ) : (
                      <>
                        {localBranches.length > 0 ? (
                          <>
                            <div class="wb-branch-sec-title">{uiText("本地分支")}</div>
                            {localBranches.map(renderBranchRow)}
                          </>
                        ) : null}
                        {remoteBranches.length > 0 ? (
                          <>
                            <div class="wb-branch-sec-title">{uiText("远端分支")}</div>
                            {remoteBranches.map(renderBranchRow)}
                          </>
                        ) : null}
                      </>
                    )}
                  </div>
                  {authorized ? (
                    <form
                      class="wb-branch-create"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleCheckout(newBranchName, true);
                      }}
                    >
                      <input
                        type="text"
                        class="wb-branch-create-input"
                        placeholder={uiText("新建分支名…")}
                        value={newBranchName}
                        onInput={(e) => setNewBranchName((e.target as HTMLInputElement).value)}
                      />
                      <button
                        type="submit"
                        class="btn-ghost-sm"
                        disabled={busy || !newBranchName.trim()}
                      >
                        {uiText("新建")}
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <span class="wb-empty-tag">{uiText("非 Git 仓库")}</span>
          )}
        </div>

        {folder.isGitRepo ? (
          <div class="wb-git-head-actions">
            <button
              type="button"
              class="btn-ghost-sm"
              disabled={!authorized || busy}
              onClick={() => void handleFetch()}
              data-tooltip={uiText("从远端拉取最新分支引用（git fetch --all --prune）")}
            >
              <RefreshIcon size={11} />
              <span>Fetch</span>
            </button>

            <div class="wb-pull-wrap" ref={pullWrapRef}>
              <button
                type="button"
                class={`btn-ghost-sm${(folder.behind ?? 0) > 0 ? " is-accent-tint" : ""}`}
                disabled={!authorized || busy}
                onClick={() => {
                  setPullMenuOpen((v) => !v);
                  setBranchMenuOpen(false);
                }}
                data-tooltip={uiText("从远端拉取并更新当前分支")}
              >
                <span>Pull</span>
                {(folder.behind ?? 0) > 0 ? <span class="mono">↓{folder.behind}</span> : null}
                <span aria-hidden="true">▾</span>
              </button>
              {pullMenuOpen ? (
                <div class="wb-pull-popover" role="menu">
                  <button type="button" role="menuitem" class="wb-pull-item" onClick={() => void handlePull("merge")}>
                    <strong>Pull (Merge)</strong>
                    <span>{uiText("拉取并合并远端提交")}</span>
                  </button>
                  <button type="button" role="menuitem" class="wb-pull-item" onClick={() => void handlePull("rebase")}>
                    <strong>Pull --rebase</strong>
                    <span>{uiText("拉取并将本地提交变基到最新远端")}</span>
                  </button>
                  <button type="button" role="menuitem" class="wb-pull-item" onClick={() => void handlePull("ff-only")}>
                    <strong>Pull --ff-only</strong>
                    <span>{uiText("仅在可快进时更新，绝不产生合并提交")}</span>
                  </button>
                </div>
              ) : null}
            </div>

            {showStageActions && unstagedPaths.length > 0 ? (
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={!authorized || busy}
                onClick={() => void handleStageAll()}
                data-tooltip={uiText("暂存所有未暂存文件")}
              >
                {uiText("全部暂存")}
              </button>
            ) : null}
            {showStageActions && stagedPaths.length > 0 ? (
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={!authorized || busy}
                onClick={() => void handleUnstageAll()}
                data-tooltip={uiText("取消全部已暂存文件")}
              >
                {uiText("取消暂存")}
              </button>
            ) : null}
            <button
              type="button"
              class="wb-git-commit-trigger"
              disabled={!authorized || busy || stagedCount === 0}
              onClick={() => onOpenCommitModal(folder)}
              data-tooltip={
                stagedCount > 0
                  ? uiText("提交已暂存的 {0} 个文件", stagedCount)
                  : uiText("请先暂存要提交的文件")
              }
            >
              {uiText("提交 ({0})", stagedCount)}
            </button>
            {onOpenDeliveryModal ? (
              <button
                type="button"
                class={`btn-ghost-sm${(folder.ahead ?? 0) > 0 ? " is-accent-tint" : ""}`}
                disabled={!authorized || busy}
                onClick={() => onOpenDeliveryModal(folder)}
                data-tooltip={uiText("推送分支到远端或创建 GitHub Pull Request")}
              >
                <span>{uiText("推送 / PR")}</span>
                {(folder.ahead ?? 0) > 0 ? <span class="mono">↑{folder.ahead}</span> : null}
              </button>
            ) : null}
            {hasIdea && onOpenInIdea ? (
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={busy}
                onClick={() => onOpenInIdea(folder)}
                data-tooltip={uiText("在 IntelliJ IDEA 中打开此仓库目录")}
              >
                IDEA
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {folder.isGitRepo && hasConflictState ? (
        <div class="git-conflict-banner" role="alert">
          <div class="git-conflict-head">
            <div class="git-conflict-title">
              <WarningIcon size={14} />
              <span>
                {conflictFiles.length > 0
                  ? uiText("{0}冲突（{1} 个文件待处理）", opLabel, conflictFiles.length)
                  : uiText("当前存在进行中的{0}操作", opLabel)}
              </span>
            </div>
            <div class="git-conflict-actions">
              {onAskAiResolveConflicts ? (
                <button
                  type="button"
                  class="git-conflict-ai-btn"
                  disabled={busy}
                  onClick={() => onAskAiResolveConflicts(folder)}
                >
                  <SparklesIcon size={12} />
                  <span>{uiText("让 AI 协助解决冲突")}</span>
                </button>
              ) : null}
              {authorized && folder.inProgressOp ? (
                <button
                  type="button"
                  class="btn-ghost-sm git-conflict-abort-btn"
                  disabled={busy}
                  onClick={() => void handleAbort()}
                >
                  {uiText("中止{0}", opLabel)}
                </button>
              ) : null}
              {hasIdea && onOpenInIdea ? (
                <button
                  type="button"
                  class="btn-ghost-sm"
                  disabled={busy}
                  onClick={() => onOpenInIdea(folder)}
                >
                  {uiText("在 IDEA 中打开")}
                </button>
              ) : null}
            </div>
          </div>
          {conflictFiles.length > 0 ? (
            <div class="git-conflict-files">
              {conflictFiles.map((relPath) => (
                <button
                  key={relPath}
                  type="button"
                  class="git-conflict-chip mono"
                  onClick={() => onOpenFile?.(folder.folderId, relPath)}
                  data-tooltip={uiText("点击打开冲突文件：{0}", relPath)}
                >
                  {relPath}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
