import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { GitBranchInfo, GitFolderStatus } from "@shared/types";
import { serverText, uiText } from "../../lib/i18n";
import {
  checkoutProjectGitBranch,
  fetchProjectGitBranches,
  stageProjectGitFiles,
  unstageProjectGitFiles
} from "../../lib/api";
import { CheckIcon, GitBranchIcon } from "../Icons";

interface GitControlBarProps {
  projectId: string;
  folder: GitFolderStatus;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onFoldersUpdated: (folders: GitFolderStatus[]) => void;
  onOpenCommitModal: (folder: GitFolderStatus) => void;
  onOpenDeliveryModal?: (folder: GitFolderStatus) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onError: (message: string) => void;
}

export function GitControlBar({
  projectId,
  folder,
  busy,
  onBusyChange,
  onFoldersUpdated,
  onOpenCommitModal,
  onOpenDeliveryModal,
  onNotify,
  onError
}: GitControlBarProps) {
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [newBranchName, setNewBranchName] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    if (!branchMenuOpen) return;
    const handleDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBranchMenuOpen(false);
    };
    document.addEventListener("mousedown", handleDocClick);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleDocClick);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [branchMenuOpen]);

  const openBranchMenu = async () => {
    if (!authorized || busy) return;
    const next = !branchMenuOpen;
    setBranchMenuOpen(next);
    if (!next) return;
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

  const handleCheckout = async (branchName: string, create = false) => {
    const trimmed = branchName.trim();
    if (!trimmed || busy) return;
    onBusyChange(true);
    try {
      const res = await checkoutProjectGitBranch(projectId, {
        folderId: folder.folderId,
        branch: trimmed,
        create
      });
      onFoldersUpdated(res.folders);
      setBranchMenuOpen(false);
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

  const filteredBranches = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return branches;
    return branches.filter((b) => b.name.toLowerCase().includes(q));
  }, [branches, filterText]);

  return (
    <div class="wb-git-folder-head">
      <div class="wb-git-head-left">
        <span class="wb-git-folder-name">{folder.folderName}</span>
        {folder.isGitRepo ? (
          <div class="wb-branch-wrap" ref={wrapRef}>
            <button
              type="button"
              class="wb-branch-btn"
              disabled={!authorized || busy}
              onClick={() => void openBranchMenu()}
              data-tooltip={
                authorized
                  ? uiText("切换或新建分支（当前：{0}）", folder.branch)
                  : uiText("当前目录非仓库根目录（{0}），暂不支持写操作", folder.toplevelName || "")
              }
            >
              <GitBranchIcon size={11} />
              <span class="wb-branch-btn-label">{folder.branch}</span>
              <span aria-hidden="true">▾</span>
            </button>
            {branchMenuOpen ? (
              <div class="wb-branch-popover" role="dialog" aria-label={uiText("切换 Git 分支")}>
                <input
                  type="text"
                  class="wb-branch-search"
                  placeholder={uiText("筛选本地分支…")}
                  value={filterText}
                  onInput={(e) => setFilterText((e.target as HTMLInputElement).value)}
                />
                <div class="wb-branch-list">
                  {loadingBranches ? (
                    <div class="wb-empty-note" style={{ padding: "8px" }}>{uiText("加载分支列表…")}</div>
                  ) : filteredBranches.length === 0 ? (
                    <div class="wb-empty-note" style={{ padding: "8px" }}>{uiText("无匹配分支")}</div>
                  ) : (
                    filteredBranches.map((br) => (
                      <button
                        key={br.name}
                        type="button"
                        class={`wb-branch-item ${br.current ? "active" : ""}`}
                        disabled={busy || br.current}
                        onClick={() => void handleCheckout(br.name, false)}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {br.name}
                        </span>
                        <span class="wb-branch-track">
                          {br.current ? <CheckIcon size={12} /> : br.track || ""}
                        </span>
                      </button>
                    ))
                  )}
                </div>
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
              </div>
            ) : null}
          </div>
        ) : (
          <span class="wb-empty-tag">{uiText("非 Git 仓库")}</span>
        )}
      </div>

      {folder.isGitRepo ? (
        <div class="wb-git-head-actions">
          {unstagedPaths.length > 0 ? (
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
          {stagedPaths.length > 0 ? (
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
              class="btn-ghost-sm"
              disabled={!authorized || busy}
              onClick={() => onOpenDeliveryModal(folder)}
              data-tooltip={uiText("推送分支到远端或创建 GitHub Pull Request")}
            >
              {uiText("推送 / PR")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
