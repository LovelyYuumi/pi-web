import { memo } from "preact/compat";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type {
  GitBranchInfo,
  GitCompareDiffResponse,
  GitCompareFilesResponse,
  GitFolderStatus
} from "@shared/types";
import {
  compareProjectGitRefs,
  fetchProjectGitBranches,
  fetchProjectGitCompareDiff
} from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";
import type { DiffCommentsState, ReviewComment } from "../DiffComments";
import { DiffViewer, readStoredDiffFullContext, writeStoredDiffFullContext } from "../diff/DiffViewer";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileCodeIcon,
  FolderTreeIcon,
  RefreshIcon
} from "../Icons";
import { Select, type SelectOption } from "../Select";
import { GitChangedFileTree } from "./GitChangedFileTree";
import { useSplitResize } from "./useSplitResize";

const WORKTREE_VALUE = "WORKTREE";
const DIFF_LRU_MAX = 24;

function putLru<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > DIFF_LRU_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function readReviewedSet(storageKey: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function writeReviewedSet(storageKey: string, set: ReadonlySet<string>): void {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(Array.from(set)));
  } catch {
    // Session storage optional.
  }
}

interface GitBranchCompareViewProps {
  projectId: string;
  folder: GitFolderStatus;
  initialBaseRef?: string | null;
  initialTargetRef?: string | null;
  revision?: number;
  review: DiffCommentsState;
  verifyComments: (notes: ReviewComment[]) => Promise<Map<string, "changed" | "unavailable">>;
  onAddToChat?: (text: string) => void;
  onOpenFile?: (folderId: string, relPath: string) => void;
}

export const GitBranchCompareView = memo(function GitBranchCompareView({
  projectId,
  folder,
  initialBaseRef,
  initialTargetRef,
  revision = 0,
  review,
  verifyComments,
  onAddToChat,
  onOpenFile
}: GitBranchCompareViewProps) {
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [baseRef, setBaseRef] = useState<string>(initialBaseRef || "");
  const [targetRef, setTargetRef] = useState<string>(initialTargetRef || WORKTREE_VALUE);
  const [includeUntracked, setIncludeUntracked] = useState<boolean>(false);
  const [fullDiffContext, setFullDiffContext] = useState<boolean>(readStoredDiffFullContext);
  const [compareData, setCompareData] = useState<GitCompareFilesResponse | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  const [selectedPath, setSelectedPath] = useState<string>("");
  const [activeDiff, setActiveDiff] = useState<GitCompareDiffResponse | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(true);
  const selectUid = useId();

  const compareAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);
  const diffCacheRef = useRef<Map<string, GitCompareDiffResponse>>(new Map());
  const splitBodyRef = useRef<HTMLDivElement>(null);
  const treeSplit = useSplitResize({
    storageKey: "piw:git-compare-tree-width",
    cssVar: "--git-tree-w",
    defaultWidth: 272,
    minWidth: 200,
    maxWidth: 520,
    maxRatio: 0.48,
    containerRef: splitBodyRef
  });

  useEffect(() => {
    diffCacheRef.current.clear();
  }, [projectId, folder.folderId, revision]);

  // Sync external "Compare with Current" requests from Branches popover or Git Log.
  useEffect(() => {
    if (initialBaseRef) setBaseRef(initialBaseRef);
    if (initialTargetRef) setTargetRef(initialTargetRef);
  }, [initialBaseRef, initialTargetRef]);

  // Fetch branch list for ref dropdowns.
  useEffect(() => {
    let cancelled = false;
    fetchProjectGitBranches(projectId, folder.folderId)
      .then((res) => {
        if (!cancelled) setBranches(res.branches);
      })
      .catch(() => {
        if (!cancelled) setBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, folder.folderId, folder.branch, revision]);

  const loadComparison = useCallback(
    async (base: string, target: string, withUntracked: boolean) => {
      compareAbortRef.current?.abort();
      const ctrl = new AbortController();
      compareAbortRef.current = ctrl;
      setLoadingFiles(true);
      setFilesError(null);
      try {
        const res = await compareProjectGitRefs(
          projectId,
          {
            folderId: folder.folderId,
            ...(base ? { base } : {}),
            target,
            ...(withUntracked ? { includeUntracked: true } : {})
          },
          ctrl.signal
        );
        if (ctrl.signal.aborted) return;
        setCompareData(res);
        if (!base && res.baseRef) {
          setBaseRef(res.baseRef);
        }
        setSelectedPath((prev) => {
          if (prev && res.files.some((f) => f.path === prev)) return prev;
          return res.files[0]?.path ?? "";
        });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setCompareData(null);
        setSelectedPath("");
        setFilesError(err instanceof Error ? serverText(err.message) : uiText("对比分支差异失败"));
      } finally {
        if (!ctrl.signal.aborted) setLoadingFiles(false);
      }
    },
    [projectId, folder.folderId]
  );

  useEffect(() => {
    void loadComparison(baseRef, targetRef, includeUntracked);
    return () => {
      compareAbortRef.current?.abort();
    };
  }, [loadComparison, baseRef, targetRef, includeUntracked, revision]);

  // Load single-file diff lazily when selection or context mode changes.
  useEffect(() => {
    diffAbortRef.current?.abort();
    const resolvedBase = compareData?.baseRef || baseRef;
    const resolvedTarget = compareData?.targetRef || targetRef;
    if (!selectedPath || !resolvedBase) {
      setActiveDiff(null);
      setDiffError(null);
      return;
    }
    const cacheKey = `${resolvedBase}\0${resolvedTarget}\0${selectedPath}\0${fullDiffContext ? "full" : "hunk"}`;
    const cached = diffCacheRef.current.get(cacheKey);
    if (cached) {
      putLru(diffCacheRef.current, cacheKey, cached);
      setActiveDiff(cached);
      setDiffError(null);
      setLoadingDiff(false);
      return;
    }
    const ctrl = new AbortController();
    diffAbortRef.current = ctrl;
    setLoadingDiff(true);
    setDiffError(null);
    fetchProjectGitCompareDiff(
      projectId,
      {
        folderId: folder.folderId,
        base: resolvedBase,
        target: resolvedTarget,
        path: selectedPath,
        ...(fullDiffContext ? { full: true } : {})
      },
      ctrl.signal
    )
      .then((res) => {
        if (!ctrl.signal.aborted) {
          putLru(diffCacheRef.current, cacheKey, res);
          setActiveDiff(res);
        }
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) {
          setActiveDiff(null);
          setDiffError(err instanceof Error ? serverText(err.message) : uiText("读取文件 Diff 失败"));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingDiff(false);
      });
    return () => {
      ctrl.abort();
    };
  }, [projectId, folder.folderId, compareData?.baseRef, compareData?.targetRef, baseRef, targetRef, selectedPath, fullDiffContext, revision]);

  const effectiveBase = compareData?.baseRef || baseRef;
  const effectiveTarget = compareData?.targetRef || targetRef;
  const storageKey = `piw:git-reviewed:${projectId}:${folder.folderId}:${effectiveBase}:${effectiveTarget}`;
  const [reviewedPaths, setReviewedPaths] = useState<Set<string>>(() => readReviewedSet(storageKey));

  useEffect(() => {
    setReviewedPaths(readReviewedSet(storageKey));
  }, [storageKey]);

  const toggleReviewed = useCallback(
    (path: string) => {
      setReviewedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        writeReviewedSet(storageKey, next);
        return next;
      });
    },
    [storageKey]
  );

  const files = compareData?.files ?? [];
  const selectedIdx = useMemo(() => files.findIndex((f) => f.path === selectedPath), [files, selectedPath]);
  const selectedEntry = selectedIdx >= 0 ? files[selectedIdx]! : null;
  const reviewedCount = useMemo(
    () => files.reduce((acc, f) => acc + (reviewedPaths.has(f.path) ? 1 : 0), 0),
    [files, reviewedPaths]
  );

  const localBranches = useMemo(() => branches.filter((b) => b.kind !== "remote"), [branches]);
  const remoteBranches = useMemo(() => branches.filter((b) => b.kind === "remote"), [branches]);
  const branchNames = useMemo(() => new Set(branches.map((b) => b.name)), [branches]);

  const handleSwap = () => {
    if (!effectiveBase) return;
    if (effectiveTarget === WORKTREE_VALUE) {
      // Swap Working Tree compare to comparing current branch against selected base.
      const curr = folder.branch && !folder.detached ? folder.branch : "HEAD";
      setBaseRef(curr);
      setTargetRef(effectiveBase);
    } else {
      setBaseRef(effectiveTarget);
      setTargetRef(effectiveBase);
    }
  };

  const stepFile = (delta: -1 | 1) => {
    if (files.length === 0) return;
    const baseIdx = selectedIdx >= 0 ? selectedIdx : 0;
    const nextIdx = (baseIdx + delta + files.length) % files.length;
    setSelectedPath(files[nextIdx]!.path);
  };

  const buildRefOptions = useCallback(
    (currentVal: string, includeWorktree: boolean): SelectOption<string>[] => {
      const opts: SelectOption<string>[] = [];
      const seen = new Set<string>();
      const push = (value: string, label: string, group?: string) => {
        if (!value || seen.has(value)) return;
        seen.add(value);
        opts.push({ value, label, ...(group ? { group } : {}) });
      };
      if (includeWorktree) {
        push(WORKTREE_VALUE, uiText("当前工作区 (Working Tree)"));
      }
      if (currentVal && currentVal !== WORKTREE_VALUE && currentVal !== "HEAD" && !branchNames.has(currentVal)) {
        push(currentVal, currentVal);
      }
      for (const b of remoteBranches) {
        push(b.name, b.name, uiText("远端分支"));
      }
      for (const b of localBranches) {
        push(b.name, b.current ? `${b.name} (${uiText("当前")})` : b.name, uiText("本地分支"));
      }
      push("HEAD", "HEAD", uiText("其他引用"));
      return opts;
    },
    [branchNames, localBranches, remoteBranches]
  );

  const baseOptions = useMemo(() => buildRefOptions(effectiveBase, false), [buildRefOptions, effectiveBase]);
  const targetOptions = useMemo(() => buildRefOptions(effectiveTarget, true), [buildRefOptions, effectiveTarget]);

  return (
    <div class="git-compare-view">
      <div class="git-compare-bar">
        <div class="git-compare-refs">
          <div class="git-compare-ref-field">
            <span class="git-compare-ref-label">{uiText("基准")}</span>
            <Select
              id={`${selectUid}-base`}
              label={uiText("基准分支")}
              value={effectiveBase || "HEAD"}
              options={baseOptions}
              onChange={setBaseRef}
              className="studio-select-sm studio-select-mono git-compare-select"
            />
          </div>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={handleSwap}
            disabled={!effectiveBase || loadingFiles}
            aria-label={uiText("互换对比方向")}
            data-tooltip={uiText("互换对比方向")}
          >
            ⇄
          </button>
          <div class="git-compare-ref-field">
            <span class="git-compare-ref-label">{uiText("目标")}</span>
            <Select
              id={`${selectUid}-target`}
              label={uiText("目标分支或工作区")}
              value={effectiveTarget}
              options={targetOptions}
              onChange={setTargetRef}
              className="studio-select-sm studio-select-mono git-compare-select"
            />
          </div>
        </div>

        <div class="git-compare-actions">
          {files.length > 0 ? (
            <>
              <span
                class={`git-reviewed-pill mono${reviewedCount === files.length ? " is-complete" : ""}`}
                data-tooltip={uiText("已标记审阅 {0} / {1} 个文件", reviewedCount, files.length)}
              >
                <CheckIcon size={11} /> {reviewedCount}/{files.length}
              </span>
              <div class="wb-review-stepper">
                <button
                  type="button"
                  class="btn-ghost btn-icon-xs"
                  disabled={files.length <= 1}
                  onClick={() => stepFile(-1)}
                  aria-label={uiText("上一个文件")}
                  data-tooltip={uiText("上一个文件")}
                >
                  <ChevronLeftIcon size={13} />
                </button>
                <span class="wb-review-step-num mono">
                  {selectedIdx >= 0 ? selectedIdx + 1 : 0}/{files.length}
                </span>
                <button
                  type="button"
                  class="btn-ghost btn-icon-xs"
                  disabled={files.length <= 1}
                  onClick={() => stepFile(1)}
                  aria-label={uiText("下一个文件")}
                  data-tooltip={uiText("下一个文件")}
                >
                  <ChevronRightIcon size={13} />
                </button>
              </div>
            </>
          ) : null}
          {effectiveTarget === WORKTREE_VALUE ? (
            <button
              type="button"
              class={`btn-ghost-sm${includeUntracked ? " is-active" : ""}`}
              aria-pressed={includeUntracked}
              onClick={() => setIncludeUntracked((v) => !v)}
              data-tooltip={uiText("默认仅对比已 git add / 已追踪文件；开启后包含未追踪的新文件")}
            >
              {uiText("含未追踪")}
            </button>
          ) : null}
          <button
            type="button"
            class={`btn-ghost btn-icon-xs${treeOpen ? " is-active" : ""}`}
            onClick={() => setTreeOpen((v) => !v)}
            aria-label={treeOpen ? uiText("收起文件目录树") : uiText("展开文件目录树")}
            data-tooltip={treeOpen ? uiText("收起文件目录树") : uiText("展开文件目录树")}
          >
            <FolderTreeIcon size={14} />
          </button>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            disabled={loadingFiles}
            onClick={() => {
              diffCacheRef.current.clear();
              void loadComparison(effectiveBase, effectiveTarget, includeUntracked);
            }}
            aria-label={uiText("刷新对比")}
            data-tooltip={uiText("刷新对比")}
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </div>

      {filesError ? (
        <div class="turn-error-box" style={{ margin: "12px" }}>{filesError}</div>
      ) : (
        <div
          ref={splitBodyRef}
          class={`git-split-body${treeOpen ? "" : " is-tree-hidden"}`}
          style={treeOpen ? ({ "--git-tree-w": `${treeSplit.width}px` } as Record<string, string>) : undefined}
        >
          {treeOpen ? (
            <>
              <aside class="git-split-tree-pane" aria-label={uiText("分支差异文件树")}>
                {loadingFiles && !compareData ? (
                  <div class="wb-empty-note" style={{ padding: "16px 12px" }}>{uiText("正在计算分支差异…")}</div>
                ) : (
                  <GitChangedFileTree
                    files={files}
                    totalAdded={compareData?.totalAdded}
                    totalRemoved={compareData?.totalRemoved}
                    selectedPath={selectedPath}
                    onSelectPath={setSelectedPath}
                    reviewedPaths={reviewedPaths}
                    onToggleReviewed={toggleReviewed}
                    emptyText={uiText("{0} 与 {1} 之间没有差异。", effectiveBase || "HEAD", effectiveTarget === WORKTREE_VALUE ? uiText("当前工作区") : effectiveTarget)}
                  />
                )}
              </aside>
              <div
                {...treeSplit.handleProps}
                class={`git-split-resizer${treeSplit.dragging ? " is-dragging" : ""}`}
                aria-label={uiText("调整文件树宽度")}
                data-tooltip={uiText("拖拽调整侧栏宽度（双击恢复默认）")}
              />
            </>
          ) : null}

          <div class="git-split-diff-pane">
            {selectedEntry ? (
              <>
                <div class="git-diff-file-head">
                  <div class="git-diff-file-meta">
                    <span class={`git-badge st-${selectedEntry.untracked ? "U" : selectedEntry.status}`}>
                      {selectedEntry.untracked ? "U" : selectedEntry.status}
                    </span>
                    <span class="git-diff-file-path mono" data-tooltip={selectedEntry.path}>
                      {selectedEntry.oldPath ? `${selectedEntry.oldPath} → ${selectedEntry.path}` : selectedEntry.path}
                    </span>
                  </div>
                  <div class="git-diff-file-actions">
                    <button
                      type="button"
                      class={`git-reviewed-toggle${reviewedPaths.has(selectedEntry.path) ? " is-checked" : ""}`}
                      onClick={() => toggleReviewed(selectedEntry.path)}
                    >
                      <CheckIcon size={11} />
                      <span>{reviewedPaths.has(selectedEntry.path) ? uiText("已审阅") : uiText("标记已阅")}</span>
                    </button>
                    {onOpenFile && selectedEntry.status !== "D" ? (
                      <button
                        type="button"
                        class="btn-ghost btn-icon-xs"
                        onClick={() => onOpenFile(folder.folderId, selectedEntry.path)}
                        aria-label={uiText("打开源文件")}
                        data-tooltip={uiText("打开源文件")}
                      >
                        <FileCodeIcon size={14} />
                      </button>
                    ) : null}
                  </div>
                </div>
                <div class="git-diff-viewer-wrap">
                  {loadingDiff ? (
                    <div class="wb-empty-note" style={{ padding: "20px" }}>{uiText("正在加载差异…")}</div>
                  ) : diffError ? (
                    <div class="turn-error-box" style={{ margin: "12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
                      <span>{diffError}</span>
                      {fullDiffContext ? (
                        <button
                          type="button"
                          class="btn-secondary btn-xs"
                          onClick={() => {
                            writeStoredDiffFullContext(false);
                            setFullDiffContext(false);
                          }}
                        >
                          {uiText("切回分块视图")}
                        </button>
                      ) : null}
                    </div>
                  ) : activeDiff ? (
                    <DiffViewer
                      path={selectedEntry.path}
                      source={`compare:${effectiveBase}..${effectiveTarget}`}
                      review={review}
                      verify={verifyComments}
                      onAdd={onAddToChat}
                      diff={activeDiff}
                      fullContext={fullDiffContext}
                      onToggleFullContext={setFullDiffContext}
                      emptyMessage={uiText("该文件在此对比范围内无文本差异。")}
                    />
                  ) : null}
                </div>
              </>
            ) : (
              <div class="wb-empty-note" style={{ padding: "24px 16px" }}>
                {loadingFiles
                  ? uiText("正在计算分支差异…")
                  : files.length === 0
                    ? uiText("两个状态之间没有文件差异。")
                    : uiText("请从左侧选择要审查的文件。")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
