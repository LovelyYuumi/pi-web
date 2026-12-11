import { memo } from "preact/compat";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type {
  GitBranchInfo,
  GitCommitDiffResponse,
  GitCommitFilesResponse,
  GitFolderStatus,
  GitLogCommit
} from "@shared/types";
import {
  fetchProjectGitBranches,
  fetchProjectGitCommitDiff,
  fetchProjectGitCommitFiles,
  fetchProjectGitLog
} from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";
import type { DiffCommentsState, ReviewComment } from "../DiffComments";
import { DiffViewer, readStoredDiffFullContext, writeStoredDiffFullContext } from "../diff/DiffViewer";
import { CheckIcon, CopyIcon, FileCodeIcon, RefreshIcon, SearchIcon } from "../Icons";
import { Select, type SelectOption } from "../Select";
import { GitChangedFileTree } from "./GitChangedFileTree";
import { useSplitResize } from "./useSplitResize";

const LANE_COLORS = [
  "#0f8a6c",
  "#2563eb",
  "#d97706",
  "#9333ea",
  "#dc2626",
  "#0891b2",
  "#65a30d"
] as const;

const LANE_STEP_X = 12;
const ROW_H = 38;
const MAX_VISUAL_LANES = 7;
const COMMIT_DIFF_LRU_MAX = 24;

function putCommitLru<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > COMMIT_DIFF_LRU_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

interface GraphEdge {
  fromCol: number;
  toCol: number;
  color: string;
}

interface GraphRow {
  col: number;
  color: string;
  topRails: Array<{ col: number; color: string }>;
  bottomEdges: GraphEdge[];
  maxCols: number;
}

function computeGraphRows(commits: readonly GitLogCommit[]): GraphRow[] {
  const lanes: Array<{ hash: string; colorIdx: number } | null> = [];
  let nextColor = 0;

  const allocColor = () => {
    const idx = nextColor % LANE_COLORS.length;
    nextColor += 1;
    return idx;
  };

  const rows: GraphRow[] = [];

  for (const commit of commits) {
    // Capture incoming rails from above.
    const topRails: Array<{ col: number; color: string }> = [];
    for (let i = 0; i < Math.min(lanes.length, MAX_VISUAL_LANES); i++) {
      const slot = lanes[i];
      if (slot) {
        topRails.push({ col: i, color: LANE_COLORS[slot.colorIdx]! });
      }
    }

    // Locate all lanes pointing to this commit.
    const matchingCols: number[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.hash === commit.hash) matchingCols.push(i);
    }

    let col: number;
    let colorIdx: number;
    if (matchingCols.length > 0) {
      col = matchingCols[0]!;
      colorIdx = lanes[col]!.colorIdx;
      // Collapse duplicate incoming lanes converging onto this commit.
      for (let k = 1; k < matchingCols.length; k++) {
        lanes[matchingCols[k]!] = null;
      }
    } else {
      const empty = lanes.findIndex((s) => s === null);
      col = empty >= 0 ? empty : lanes.length;
      colorIdx = allocColor();
      lanes[col] = { hash: commit.hash, colorIdx };
    }

    const bottomEdges: GraphEdge[] = [];
    const parents = commit.parents;

    // Pass-through rails for unrelated active lanes.
    for (let i = 0; i < Math.min(lanes.length, MAX_VISUAL_LANES); i++) {
      if (i === col) continue;
      const slot = lanes[i];
      if (slot) {
        bottomEdges.push({ fromCol: i, toCol: i, color: LANE_COLORS[slot.colorIdx]! });
      }
    }

    if (parents.length === 0) {
      lanes[col] = null;
    } else {
      // First parent continues on the same lane (or merges into an existing lane tracking that parent).
      const firstParent = parents[0]!;
      const existingFirst = lanes.findIndex((s, idx) => idx !== col && s?.hash === firstParent);
      if (existingFirst >= 0) {
        lanes[col] = null;
        if (col < MAX_VISUAL_LANES && existingFirst < MAX_VISUAL_LANES) {
          bottomEdges.push({ fromCol: col, toCol: existingFirst, color: LANE_COLORS[colorIdx]! });
        }
      } else {
        lanes[col] = { hash: firstParent, colorIdx };
        if (col < MAX_VISUAL_LANES) {
          bottomEdges.push({ fromCol: col, toCol: col, color: LANE_COLORS[colorIdx]! });
        }
      }

      // Additional parents (merge commits) spawn or join secondary lanes.
      for (let p = 1; p < parents.length; p++) {
        const parentHash = parents[p]!;
        let targetCol = lanes.findIndex((s) => s?.hash === parentHash);
        let edgeColorIdx: number;
        if (targetCol >= 0) {
          edgeColorIdx = lanes[targetCol]!.colorIdx;
        } else {
          const empty = lanes.findIndex((s) => s === null);
          targetCol = empty >= 0 ? empty : lanes.length;
          edgeColorIdx = allocColor();
          lanes[targetCol] = { hash: parentHash, colorIdx: edgeColorIdx };
        }
        if (col < MAX_VISUAL_LANES && targetCol < MAX_VISUAL_LANES) {
          bottomEdges.push({ fromCol: col, toCol: targetCol, color: LANE_COLORS[edgeColorIdx]! });
        }
      }
    }

    // Trim trailing null lanes to keep graph width compact.
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
    }

    const usedMax = Math.max(
      col + 1,
      ...topRails.map((r) => r.col + 1),
      ...bottomEdges.map((e) => Math.max(e.fromCol, e.toCol) + 1)
    );

    rows.push({
      col: Math.min(col, MAX_VISUAL_LANES - 1),
      color: LANE_COLORS[colorIdx]!,
      topRails,
      bottomEdges,
      maxCols: Math.min(MAX_VISUAL_LANES, Math.max(1, usedMax))
    });
  }

  return rows;
}

function formatRelativeDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return uiText("刚刚");
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return uiText("{0} 分钟前", mins);
  const hours = Math.floor(mins / 60);
  if (hours < 24) return uiText("{0} 小时前", hours);
  const days = Math.floor(hours / 24);
  if (days < 30) return uiText("{0} 天前", days);
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatFullDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

interface GitLogViewProps {
  projectId: string;
  folder: GitFolderStatus;
  revision?: number;
  review: DiffCommentsState;
  verifyComments: (notes: ReviewComment[]) => Promise<Map<string, "changed" | "unavailable">>;
  onAddToChat?: (text: string) => void;
  onOpenFile?: (folderId: string, relPath: string) => void;
  onOpenCompareRange?: (baseRef: string, targetRef: string) => void;
}

export const GitLogView = memo(function GitLogView({
  projectId,
  folder,
  revision = 0,
  review,
  verifyComments,
  onAddToChat,
  onOpenFile,
  onOpenCompareRange
}: GitLogViewProps) {
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [scope, setScope] = useState<string>("HEAD"); // "HEAD" | "--all" | branchName
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [commits, setCommits] = useState<GitLogCommit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingLog, setLoadingLog] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  const [anchorHash, setAnchorHash] = useState<string>("");
  const [rangeEndHash, setRangeEndHash] = useState<string>("");

  const [commitFiles, setCommitFiles] = useState<GitCommitFilesResponse | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  const [selectedPath, setSelectedPath] = useState("");
  const [activeDiff, setActiveDiff] = useState<GitCommitDiffResponse | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [fullDiffContext, setFullDiffContext] = useState<boolean>(readStoredDiffFullContext);
  const [copiedHash, setCopiedHash] = useState(false);
  const scopeSelectId = useId();

  const logAbortRef = useRef<AbortController | null>(null);
  const filesAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);
  const diffCacheRef = useRef<Map<string, GitCommitDiffResponse>>(new Map());
  const logBodyRef = useRef<HTMLDivElement>(null);
  const detailSplitRef = useRef<HTMLDivElement>(null);
  const listSplit = useSplitResize({
    storageKey: "piw:git-log-list-width",
    cssVar: "--git-log-list-w",
    defaultWidth: 360,
    minWidth: 240,
    maxWidth: 620,
    maxRatio: 0.52,
    containerRef: logBodyRef
  });
  const filesSplit = useSplitResize({
    storageKey: "piw:git-log-files-width",
    cssVar: "--git-log-files-w",
    defaultWidth: 236,
    minWidth: 180,
    maxWidth: 440,
    maxRatio: 0.45,
    containerRef: detailSplitRef
  });

  useEffect(() => {
    diffCacheRef.current.clear();
  }, [projectId, folder.folderId]);

  // Debounce search input.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 240);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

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

  const loadLog = useCallback(
    async (skip: number, append: boolean) => {
      if (!append) logAbortRef.current?.abort();
      const ctrl = new AbortController();
      if (!append) logAbortRef.current = ctrl;
      if (append) setLoadingMore(true);
      else {
        setLoadingLog(true);
        setLogError(null);
      }
      try {
        const res = await fetchProjectGitLog(
          projectId,
          {
            folderId: folder.folderId,
            ...(scope === "--all" ? { all: true } : scope !== "HEAD" ? { ref: scope } : {}),
            ...(debouncedQuery ? { q: debouncedQuery } : {}),
            limit: 80,
            skip
          },
          ctrl.signal
        );
        if (ctrl.signal.aborted) return;
        setHasMore(res.hasMore);
        setCommits((prev) => {
          const next = append ? [...prev, ...res.commits] : res.commits;
          if (!append) {
            const first = next[0]?.hash ?? "";
            setAnchorHash(first);
            setRangeEndHash("");
          }
          return next;
        });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        if (!append) {
          setCommits([]);
          setAnchorHash("");
          setRangeEndHash("");
          setLogError(err instanceof Error ? serverText(err.message) : uiText("读取提交日志失败"));
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoadingLog(false);
          setLoadingMore(false);
        }
      }
    },
    [projectId, folder.folderId, scope, debouncedQuery]
  );

  useEffect(() => {
    void loadLog(0, false);
    return () => {
      logAbortRef.current?.abort();
    };
  }, [loadLog, revision]);

  const graphRows = useMemo(() => computeGraphRows(commits), [commits]);
  const graphWidth = useMemo(() => {
    const maxCols = graphRows.reduce((m, r) => Math.max(m, r.maxCols), 1);
    return Math.max(24, maxCols * LANE_STEP_X + 10);
  }, [graphRows]);

  const selectedIndices = useMemo(() => {
    const set = new Set<number>();
    if (!anchorHash) return set;
    const aIdx = commits.findIndex((c) => c.hash === anchorHash);
    if (aIdx < 0) return set;
    if (!rangeEndHash || rangeEndHash === anchorHash) {
      set.add(aIdx);
      return set;
    }
    const bIdx = commits.findIndex((c) => c.hash === rangeEndHash);
    if (bIdx < 0) {
      set.add(aIdx);
      return set;
    }
    const start = Math.min(aIdx, bIdx);
    const end = Math.max(aIdx, bIdx);
    for (let i = start; i <= end; i++) set.add(i);
    return set;
  }, [commits, anchorHash, rangeEndHash]);

  const selectedRangeInfo = useMemo(() => {
    if (!anchorHash) return null;
    const aIdx = commits.findIndex((c) => c.hash === anchorHash);
    if (aIdx < 0) return null;
    if (!rangeEndHash || rangeEndHash === anchorHash) {
      return {
        isRange: false,
        count: 1,
        newer: commits[aIdx]!,
        older: null as GitLogCommit | null
      };
    }
    const bIdx = commits.findIndex((c) => c.hash === rangeEndHash);
    if (bIdx < 0) {
      return { isRange: false, count: 1, newer: commits[aIdx]!, older: null as GitLogCommit | null };
    }
    const topIdx = Math.min(aIdx, bIdx);
    const bottomIdx = Math.max(aIdx, bIdx);
    return {
      isRange: true,
      count: bottomIdx - topIdx + 1,
      newer: commits[topIdx]!,
      older: commits[bottomIdx]!
    };
  }, [commits, anchorHash, rangeEndHash]);

  // Fetch changed files whenever selected commit or range changes.
  useEffect(() => {
    filesAbortRef.current?.abort();
    if (!selectedRangeInfo) {
      setCommitFiles(null);
      setSelectedPath("");
      return;
    }
    const ctrl = new AbortController();
    filesAbortRef.current = ctrl;
    setLoadingFiles(true);
    setFilesError(null);
    fetchProjectGitCommitFiles(
      projectId,
      {
        folderId: folder.folderId,
        to: selectedRangeInfo.newer.hash,
        ...(selectedRangeInfo.older ? { from: selectedRangeInfo.older.hash } : {})
      },
      ctrl.signal
    )
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setCommitFiles(res);
        setSelectedPath((prev) => (prev && res.files.some((f) => f.path === prev) ? prev : res.files[0]?.path ?? ""));
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setCommitFiles(null);
        setSelectedPath("");
        setFilesError(err instanceof Error ? serverText(err.message) : uiText("读取提交变更文件失败"));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingFiles(false);
      });
    return () => ctrl.abort();
  }, [projectId, folder.folderId, selectedRangeInfo?.newer.hash, selectedRangeInfo?.older?.hash]);

  // Lazily fetch selected file diff inside the selected commit/range.
  useEffect(() => {
    diffAbortRef.current?.abort();
    if (!selectedRangeInfo || !selectedPath) {
      setActiveDiff(null);
      setDiffError(null);
      return;
    }
    const cacheKey = `${selectedRangeInfo.older?.hash ?? ""}\0${selectedRangeInfo.newer.hash}\0${selectedPath}\0${fullDiffContext ? "full" : "hunk"}`;
    const cached = diffCacheRef.current.get(cacheKey);
    if (cached) {
      putCommitLru(diffCacheRef.current, cacheKey, cached);
      setActiveDiff(cached);
      setDiffError(null);
      setLoadingDiff(false);
      return;
    }
    const ctrl = new AbortController();
    diffAbortRef.current = ctrl;
    setLoadingDiff(true);
    setDiffError(null);
    fetchProjectGitCommitDiff(
      projectId,
      {
        folderId: folder.folderId,
        to: selectedRangeInfo.newer.hash,
        ...(selectedRangeInfo.older ? { from: selectedRangeInfo.older.hash } : {}),
        path: selectedPath,
        ...(fullDiffContext ? { full: true } : {})
      },
      ctrl.signal
    )
      .then((res) => {
        if (!ctrl.signal.aborted) {
          putCommitLru(diffCacheRef.current, cacheKey, res);
          setActiveDiff(res);
        }
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) {
          setActiveDiff(null);
          setDiffError(err instanceof Error ? serverText(err.message) : uiText("读取提交差异失败"));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingDiff(false);
      });
    return () => ctrl.abort();
  }, [projectId, folder.folderId, selectedRangeInfo?.newer.hash, selectedRangeInfo?.older?.hash, selectedPath, fullDiffContext]);

  const handleRowClick = (commit: GitLogCommit, e: MouseEvent) => {
    if (e.shiftKey && anchorHash) {
      setRangeEndHash(commit.hash);
    } else {
      setAnchorHash(commit.hash);
      setRangeEndHash("");
    }
  };

  const handleCopyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 1400);
    } catch {
      // Clipboard optional.
    }
  };

  const localBranches = useMemo(() => branches.filter((b) => b.kind !== "remote"), [branches]);
  const remoteBranches = useMemo(() => branches.filter((b) => b.kind === "remote"), [branches]);
  const scopeOptions = useMemo<SelectOption<string>[]>(() => {
    const opts: SelectOption<string>[] = [
      { value: "HEAD", label: uiText("当前分支 ({0})", folder.branch || "HEAD") },
      { value: "--all", label: uiText("全部分支") }
    ];
    for (const b of localBranches) {
      opts.push({ value: b.name, label: b.name, group: uiText("本地分支") });
    }
    for (const b of remoteBranches) {
      opts.push({ value: b.name, label: b.name, group: uiText("远端分支") });
    }
    return opts;
  }, [folder.branch, localBranches, remoteBranches]);
  const selectedFileEntry = useMemo(
    () => commitFiles?.files.find((f) => f.path === selectedPath) ?? null,
    [commitFiles, selectedPath]
  );

  return (
    <div class="git-log-view">
      <div class="git-log-bar">
        <Select
          id={scopeSelectId}
          label={uiText("日志分支筛选")}
          value={scope}
          options={scopeOptions}
          onChange={setScope}
          className="studio-select-sm studio-select-mono git-compare-select"
        />

        <div class="git-log-search-wrap">
          <SearchIcon size={12} class="git-changed-tree-search-icon" />
          <input
            type="search"
            class="git-changed-tree-input"
            value={searchInput}
            placeholder={uiText("搜索提交信息、作者或哈希…")}
            aria-label={uiText("搜索提交信息、作者或哈希…")}
            onInput={(e) => setSearchInput((e.target as HTMLInputElement).value)}
          />
        </div>

        <span class="git-log-hint">{uiText("Shift + 点击可对比连续提交")}</span>

        <button
          type="button"
          class="btn-ghost btn-icon-xs"
          disabled={loadingLog}
          onClick={() => void loadLog(0, false)}
          aria-label={uiText("刷新提交日志")}
          data-tooltip={uiText("刷新提交日志")}
        >
          <RefreshIcon size={13} />
        </button>
      </div>

      {logError ? (
        <div class="turn-error-box" style={{ margin: "12px" }}>{logError}</div>
      ) : (
        <div
          ref={logBodyRef}
          class="git-log-body"
          style={{ "--git-log-list-w": `${listSplit.width}px` } as Record<string, string>}
        >
          <div class="git-log-list-pane" role="listbox" aria-label={uiText("提交历史列表")}>
            {loadingLog && commits.length === 0 ? (
              <div class="wb-empty-note" style={{ padding: "16px 12px" }}>{uiText("正在加载提交历史…")}</div>
            ) : commits.length === 0 ? (
              <div class="wb-empty-note" style={{ padding: "16px 12px" }}>
                {debouncedQuery ? uiText("没有匹配的提交记录。") : uiText("当前分支暂无提交记录。")}
              </div>
            ) : (
              <>
                {commits.map((commit, idx) => {
                  const row = graphRows[idx]!;
                  const isSelected = selectedIndices.has(idx);
                  const cx = 8 + row.col * LANE_STEP_X;
                  const cy = ROW_H / 2;

                  return (
                    <button
                      key={commit.hash}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      class={`git-log-row${isSelected ? " is-selected" : ""}`}
                      onClick={(e) => handleRowClick(commit, e)}
                    >
                      <svg
                        class="git-log-graph"
                        width={graphWidth}
                        height={ROW_H}
                        viewBox={`0 0 ${graphWidth} ${ROW_H}`}
                        aria-hidden="true"
                      >
                        {row.topRails.map((rail) => {
                          const x = 8 + rail.col * LANE_STEP_X;
                          return (
                            <line
                              key={`t:${rail.col}`}
                              x1={x}
                              y1={0}
                              x2={x}
                              y2={cy}
                              stroke={rail.color}
                              stroke-width="1.6"
                              stroke-opacity="0.8"
                            />
                          );
                        })}
                        {row.bottomEdges.map((edge, eIdx) => {
                          const x1 = 8 + edge.fromCol * LANE_STEP_X;
                          const x2 = 8 + edge.toCol * LANE_STEP_X;
                          if (x1 === x2) {
                            return (
                              <line
                                key={`b:${eIdx}`}
                                x1={x1}
                                y1={cy}
                                x2={x2}
                                y2={ROW_H}
                                stroke={edge.color}
                                stroke-width="1.6"
                                stroke-opacity="0.8"
                              />
                            );
                          }
                          const midY = cy + (ROW_H - cy) * 0.55;
                          return (
                            <path
                              key={`b:${eIdx}`}
                              d={`M ${x1} ${cy} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${ROW_H}`}
                              fill="none"
                              stroke={edge.color}
                              stroke-width="1.6"
                              stroke-opacity="0.85"
                            />
                          );
                        })}
                        <circle
                          cx={cx}
                          cy={cy}
                          r={commit.parents.length > 1 ? 4 : 3.4}
                          fill={commit.parents.length > 1 ? "var(--bg-surface)" : row.color}
                          stroke={row.color}
                          stroke-width="2"
                        />
                      </svg>

                      <div class="git-log-row-main">
                        <div class="git-log-row-top">
                          {commit.refs.slice(0, 3).map((r) => (
                            <span key={`${r.kind}:${r.name}`} class={`git-ref-pill is-${r.kind}`}>
                              {r.name}
                            </span>
                          ))}
                          <span class="git-log-subject">{commit.subject || uiText("(无提交说明)")}</span>
                        </div>
                        <div class="git-log-row-meta">
                          <span class="git-log-hash mono">{commit.shortHash}</span>
                          <span class="git-log-author">{commit.authorName}</span>
                          <span class="git-log-date">{formatRelativeDate(commit.date)}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
                {hasMore ? (
                  <div class="git-log-more-wrap">
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      disabled={loadingMore}
                      onClick={() => void loadLog(commits.length, true)}
                    >
                      {loadingMore ? uiText("正在加载…") : uiText("加载更多提交")}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>

          <div
            {...listSplit.handleProps}
            class={`git-split-resizer${listSplit.dragging ? " is-dragging" : ""}`}
            aria-label={uiText("调整提交列表宽度")}
            data-tooltip={uiText("拖拽调整侧栏宽度（双击恢复默认）")}
          />

          <div class="git-log-inspector">
            {selectedRangeInfo ? (
              <>
                <div class="git-commit-card">
                  {selectedRangeInfo.isRange && selectedRangeInfo.older ? (
                    <div class="git-commit-card-head">
                      <div class="git-commit-card-title">
                        {uiText("已选择 {0} 个连续提交的累计变更", selectedRangeInfo.count)}
                      </div>
                      <div class="git-commit-card-sub mono">
                        {selectedRangeInfo.older.shortHash} .. {selectedRangeInfo.newer.shortHash}
                      </div>
                      {onOpenCompareRange && selectedRangeInfo.older.parents[0] ? (
                        <button
                          type="button"
                          class="btn-ghost-xs"
                          onClick={() =>
                            onOpenCompareRange(selectedRangeInfo.older!.parents[0]!, selectedRangeInfo.newer.hash)
                          }
                        >
                          {uiText("在分支对比中全屏查看")}
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      <div class="git-commit-card-head">
                        <div class="git-commit-card-title">{selectedRangeInfo.newer.subject}</div>
                        <button
                          type="button"
                          class="git-hash-copy mono"
                          onClick={() => void handleCopyHash(selectedRangeInfo.newer.hash)}
                          data-tooltip={uiText("复制完整提交哈希")}
                        >
                          {copiedHash ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
                          <span>{selectedRangeInfo.newer.shortHash}</span>
                        </button>
                      </div>
                      <div class="git-commit-card-meta">
                        <span>{selectedRangeInfo.newer.authorName}</span>
                        <span>·</span>
                        <span>{formatFullDate(selectedRangeInfo.newer.date)}</span>
                        {selectedRangeInfo.newer.refs.map((r) => (
                          <span key={`d:${r.kind}:${r.name}`} class={`git-ref-pill is-${r.kind}`}>
                            {r.name}
                          </span>
                        ))}
                      </div>
                      {selectedRangeInfo.newer.body ? (
                        <pre class="git-commit-card-body">{selectedRangeInfo.newer.body}</pre>
                      ) : null}
                    </>
                  )}
                </div>

                {filesError ? (
                  <div class="turn-error-box" style={{ margin: "10px" }}>{filesError}</div>
                ) : (
                  <div
                    ref={detailSplitRef}
                    class="git-log-detail-split"
                    style={{ "--git-log-files-w": `${filesSplit.width}px` } as Record<string, string>}
                  >
                    <div class="git-log-files-pane">
                      {loadingFiles && !commitFiles ? (
                        <div class="wb-empty-note" style={{ padding: "14px 12px" }}>{uiText("正在读取改动文件…")}</div>
                      ) : (
                        <GitChangedFileTree
                          files={commitFiles?.files ?? []}
                          totalAdded={commitFiles?.totalAdded}
                          totalRemoved={commitFiles?.totalRemoved}
                          selectedPath={selectedPath}
                          onSelectPath={setSelectedPath}
                          emptyText={uiText("该提交没有文件改动")}
                        />
                      )}
                    </div>

                    <div
                      {...filesSplit.handleProps}
                      class={`git-split-resizer git-split-resizer-inner${filesSplit.dragging ? " is-dragging" : ""}`}
                      aria-label={uiText("调整文件列表宽度")}
                      data-tooltip={uiText("拖拽调整侧栏宽度（双击恢复默认）")}
                    />

                    <div class="git-log-diff-pane">
                      {selectedFileEntry ? (
                        <>
                          <div class="git-diff-file-head">
                            <div class="git-diff-file-meta">
                              <span class={`git-badge st-${selectedFileEntry.status}`}>{selectedFileEntry.status}</span>
                              <span class="git-diff-file-path mono" data-tooltip={selectedFileEntry.path}>
                                {selectedFileEntry.oldPath
                                  ? `${selectedFileEntry.oldPath} → ${selectedFileEntry.path}`
                                  : selectedFileEntry.path}
                              </span>
                            </div>
                            {onOpenFile && selectedFileEntry.status !== "D" ? (
                              <button
                                type="button"
                                class="btn-ghost btn-icon-xs"
                                onClick={() => onOpenFile(folder.folderId, selectedFileEntry.path)}
                                aria-label={uiText("打开源文件")}
                                data-tooltip={uiText("打开源文件")}
                              >
                                <FileCodeIcon size={14} />
                              </button>
                            ) : null}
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
                                path={selectedFileEntry.path}
                                source={`commit:${selectedRangeInfo.newer.shortHash}`}
                                review={review}
                                verify={verifyComments}
                                onAdd={onAddToChat}
                                diff={activeDiff}
                                fullContext={fullDiffContext}
                                onToggleFullContext={setFullDiffContext}
                                emptyMessage={uiText("该文件在此提交中无文本差异。")}
                              />
                            ) : null}
                          </div>
                        </>
                      ) : (
                        <div class="wb-empty-note" style={{ padding: "20px 14px" }}>
                          {loadingFiles ? uiText("正在读取改动文件…") : uiText("请选择文件查看差异。")}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div class="wb-empty-note" style={{ padding: "24px 16px" }}>
                {uiText("请从左侧选择一条提交记录查看详情。")}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
