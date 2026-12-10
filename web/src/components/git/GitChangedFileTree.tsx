import { memo } from "preact/compat";
import { useMemo, useState } from "preact/hooks";
import type { GitCompareFileEntry } from "@shared/types";
import { uiText } from "../../lib/i18n";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, SearchIcon } from "../Icons";

interface TreeDirNode {
  kind: "dir";
  id: string;
  label: string;
  dirs: TreeDirNode[];
  files: GitCompareFileEntry[];
  fileCount: number;
}

interface MutableDir {
  name: string;
  fullPath: string;
  dirs: Map<string, MutableDir>;
  files: GitCompareFileEntry[];
}

function compactDir(node: MutableDir): TreeDirNode {
  let curr = node;
  let label = curr.name;
  while (curr.files.length === 0 && curr.dirs.size === 1) {
    const onlyChild = curr.dirs.values().next().value!;
    label = `${label}/${onlyChild.name}`;
    curr = onlyChild;
  }
  const childDirs = Array.from(curr.dirs.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(compactDir);
  const files = [...curr.files].sort((a, b) => a.path.localeCompare(b.path));
  const fileCount = files.length + childDirs.reduce((acc, d) => acc + d.fileCount, 0);
  return {
    kind: "dir",
    id: curr.fullPath,
    label,
    dirs: childDirs,
    files,
    fileCount
  };
}

function buildCompactedTree(entries: readonly GitCompareFileEntry[]): { dirs: TreeDirNode[]; rootFiles: GitCompareFileEntry[] } {
  const root: MutableDir = { name: "", fullPath: "", dirs: new Map(), files: [] };
  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(entry);
      continue;
    }
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let next = cursor.dirs.get(seg);
      if (!next) {
        next = {
          name: seg,
          fullPath: cursor.fullPath ? `${cursor.fullPath}/${seg}` : seg,
          dirs: new Map(),
          files: []
        };
        cursor.dirs.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push(entry);
  }
  const dirs = Array.from(root.dirs.values())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(compactDir);
  const rootFiles = [...root.files].sort((a, b) => a.path.localeCompare(b.path));
  return { dirs, rootFiles };
}

function collectAllDirIds(dirs: readonly TreeDirNode[], out: string[] = []): string[] {
  for (const d of dirs) {
    out.push(d.id);
    collectAllDirIds(d.dirs, out);
  }
  return out;
}

function fileBasename(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? p : p.slice(idx + 1);
}

interface GitChangedFileTreeProps {
  files: readonly GitCompareFileEntry[];
  totalAdded?: number;
  totalRemoved?: number;
  selectedPath: string;
  onSelectPath: (path: string) => void;
  reviewedPaths?: ReadonlySet<string>;
  onToggleReviewed?: (path: string) => void;
  emptyText?: string;
}

export const GitChangedFileTree = memo(function GitChangedFileTree({
  files,
  totalAdded,
  totalRemoved,
  selectedPath,
  onSelectPath,
  reviewedPaths,
  onToggleReviewed,
  emptyText
}: GitChangedFileTreeProps) {
  const [filterText, setFilterText] = useState("");
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());

  const filteredFiles = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) => f.path.toLowerCase().includes(q) || (f.oldPath ? f.oldPath.toLowerCase().includes(q) : false)
    );
  }, [files, filterText]);

  const tree = useMemo(() => buildCompactedTree(filteredFiles), [filteredFiles]);
  const allDirIds = useMemo(() => collectAllDirIds(tree.dirs), [tree.dirs]);
  const allCollapsed = allDirIds.length > 0 && collapsedDirs.size >= allDirIds.length;

  const toggleDir = (id: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllDirs = () => {
    if (allCollapsed) {
      setCollapsedDirs(new Set());
    } else {
      setCollapsedDirs(new Set(allDirIds));
    }
  };

  const renderFileRow = (entry: GitCompareFileEntry, depth: number) => {
    const isSelected = entry.path === selectedPath;
    const isReviewed = reviewedPaths?.has(entry.path) ?? false;
    const name = fileBasename(entry.path);
    const statusCls = `st-${entry.untracked ? "U" : entry.status}`;
    const tooltip = entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path;

    return (
      <div
        key={entry.path}
        class={`git-tree-file-row${isSelected ? " is-active" : ""}${isReviewed ? " is-reviewed" : ""}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        {onToggleReviewed ? (
          <button
            type="button"
            class={`git-tree-check${isReviewed ? " is-checked" : ""}`}
            aria-label={isReviewed ? uiText("取消已阅：{0}", name) : uiText("标记已阅：{0}", name)}
            aria-pressed={isReviewed}
            data-tooltip={isReviewed ? uiText("已审阅（点击取消）") : uiText("标记为已审阅")}
            onClick={(e) => {
              e.stopPropagation();
              onToggleReviewed(entry.path);
            }}
          >
            {isReviewed ? <CheckIcon size={10} /> : null}
          </button>
        ) : null}
        <button
          type="button"
          class="git-tree-file-btn"
          aria-current={isSelected ? "true" : undefined}
          data-tooltip={tooltip}
          onClick={() => onSelectPath(entry.path)}
        >
          <span class={`git-badge ${statusCls}`}>{entry.untracked ? "U" : entry.status}</span>
          <span class="git-tree-file-name">{name}</span>
          <span class="git-tree-file-stats mono">
            {entry.isBinary ? (
              <span class="git-tree-bin">BIN</span>
            ) : (
              <>
                {typeof entry.added === "number" && entry.added > 0 ? (
                  <span class="git-stat-add">+{entry.added}</span>
                ) : null}
                {typeof entry.removed === "number" && entry.removed > 0 ? (
                  <span class="git-stat-del">−{entry.removed}</span>
                ) : null}
              </>
            )}
          </span>
        </button>
      </div>
    );
  };

  const renderDir = (dir: TreeDirNode, depth: number) => {
    const isCollapsed = !filterText.trim() && collapsedDirs.has(dir.id);
    return (
      <div key={dir.id} class="git-tree-dir-group">
        <button
          type="button"
          class="git-tree-dir-row"
          style={{ paddingLeft: `${6 + depth * 14}px` }}
          aria-expanded={!isCollapsed}
          onClick={() => toggleDir(dir.id)}
          data-tooltip={dir.id}
        >
          <span class="git-tree-chevron">
            {isCollapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
          </span>
          <FolderIcon size={13} class="git-tree-folder-icon" />
          <span class="git-tree-dir-name">{dir.label}</span>
          <span class="git-tree-dir-count mono">{dir.fileCount}</span>
        </button>
        {!isCollapsed ? (
          <>
            {dir.dirs.map((sub) => renderDir(sub, depth + 1))}
            {dir.files.map((file) => renderFileRow(file, depth + 1))}
          </>
        ) : null}
      </div>
    );
  };

  return (
    <div class="git-changed-tree">
      <div class="git-changed-tree-head">
        <div class="git-changed-tree-summary">
          <span class="git-changed-tree-count">{uiText("{0} 个文件", files.length)}</span>
          {typeof totalAdded === "number" || typeof totalRemoved === "number" ? (
            <span class="git-changed-tree-totals mono">
              <span class="git-stat-add">+{totalAdded ?? 0}</span>
              <span class="git-stat-del">−{totalRemoved ?? 0}</span>
            </span>
          ) : null}
        </div>
        {allDirIds.length > 0 ? (
          <button
            type="button"
            class="btn-ghost-xs"
            onClick={toggleAllDirs}
            data-tooltip={allCollapsed ? uiText("展开所有目录") : uiText("折叠所有目录")}
          >
            {allCollapsed ? uiText("展开") : uiText("折叠")}
          </button>
        ) : null}
      </div>

      {files.length > 4 ? (
        <div class="git-changed-tree-search">
          <SearchIcon size={12} class="git-changed-tree-search-icon" />
          <input
            type="search"
            class="git-changed-tree-input"
            value={filterText}
            placeholder={uiText("筛选变更文件…")}
            aria-label={uiText("筛选变更文件…")}
            onInput={(e) => setFilterText((e.target as HTMLInputElement).value)}
          />
        </div>
      ) : null}

      <div class="git-changed-tree-body">
        {filteredFiles.length === 0 ? (
          <div class="wb-empty-note" style={{ padding: "16px 12px" }}>
            {files.length === 0 ? emptyText || uiText("没有文件差异") : uiText("没有匹配的文件")}
          </div>
        ) : (
          <>
            {tree.dirs.map((dir) => renderDir(dir, 0))}
            {tree.rootFiles.map((file) => renderFileRow(file, 0))}
          </>
        )}
      </div>
    </div>
  );
});
