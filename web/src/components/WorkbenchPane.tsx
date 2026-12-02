import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  GitChangedFile,
  GitFileDiffResponse,
  GitFolderStatus,
  RegisteredProject,
  SessionSnapshot,
  WorkspaceFilePreview,
  WorkspaceTreeEntry
} from "@shared/types";
import {
  fetchProjectFile,
  fetchProjectGit,
  fetchProjectGitDiff,
  fetchProjectTree
} from "../lib/api";
import { SafeMarkdown } from "../lib/markdown";
import { renderSyntaxLine } from "../lib/syntax";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  FileCodeIcon,
  FolderIcon,
  GitBranchIcon,
  OverviewIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  SettingsIcon,
  StarIcon,
  TerminalIcon
} from "./Icons";

export type WorkbenchOpenRequest =
  | { type: "file"; folderId: string; relPath: string; seq: number }
  | { type: "diff"; folderId: string; relPath: string; seq: number }
  | { type: "terminal"; seq: number };

export interface WorkbenchTab {
  id: string;
  kind: "overview" | "files" | "changes" | "terminal" | "file" | "diff";
  label: string;
  folderId?: string;
  relPath?: string;
}

interface WorkbenchPaneProps {
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  openRequest: WorkbenchOpenRequest | null;
  terminalDockMode: "pinned" | "unpinned";
  terminalActive: boolean;
  onPinTerminal: () => void;
  onTerminalTabActiveChange: (active: boolean) => void;
  onTerminalSlotRectChange: (rect: { left: number; top: number; width: number; height: number } | null) => void;
  onManageProject: (project: RegisteredProject) => void;
  onNewSessionInFolder: (projectId: string, folderId: string) => void;
  onClosePane: () => void;
}

const PINNED_TABS: WorkbenchTab[] = [
  { id: "overview", kind: "overview", label: "概览" },
  { id: "files", kind: "files", label: "文件" },
  { id: "changes", kind: "changes", label: "变更" },
  { id: "terminal", kind: "terminal", label: "终端" }
];

function splitFilenameExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function formatBytes(n?: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function WorkbenchPane({
  project,
  snapshot,
  openRequest,
  terminalDockMode,
  terminalActive,
  onPinTerminal,
  onTerminalTabActiveChange,
  onTerminalSlotRectChange,
  onManageProject,
  onNewSessionInFolder,
  onClosePane
}: WorkbenchPaneProps) {
  const [dynamicTabs, setDynamicTabs] = useState<WorkbenchTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>("overview");
  const terminalSlotRef = useRef<HTMLDivElement>(null);

  // File tree cache keyed by `${folderId}:${relPath}`
  const [treeCache, setTreeCache] = useState<Record<string, WorkspaceTreeEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treeFilter, setTreeFilter] = useState("");

  // Git state
  const [gitFolders, setGitFolders] = useState<GitFolderStatus[]>([]);
  const [gitLoading, setGitLoading] = useState(false);

  // Preview caches keyed by tabId
  const [filePreviews, setFilePreviews] = useState<Record<string, WorkspaceFilePreview>>({});
  const [diffPreviews, setDiffPreviews] = useState<Record<string, GitFileDiffResponse>>({});
  const [loadingTab, setLoadingTab] = useState<Record<string, boolean>>({});
  const [tabErrors, setTabErrors] = useState<Record<string, string>>({});
  const [mdSourceMode, setMdSourceMode] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState("");

  // Reset per-project cached views when switching project
  useEffect(() => {
    setDynamicTabs([]);
    setActiveTabId("overview");
    setTreeCache({});
    setFilePreviews({});
    setDiffPreviews({});
    setTabErrors({});
    if (project) {
      const initialExpanded: Record<string, boolean> = {};
      initialExpanded[`${project.defaultFolderId}:`] = true;
      setExpandedDirs(initialExpanded);
      void loadTreeNode(project.projectId, project.defaultFolderId, "");
      void refreshGit(project.projectId);
    }
  }, [project?.projectId]);

  const loadTreeNode = useCallback(async (projectId: string, folderId: string, relPath: string) => {
    const key = `${folderId}:${relPath}`;
    try {
      const res = await fetchProjectTree(projectId, folderId, relPath);
      setTreeCache((prev) => ({ ...prev, [key]: res.entries }));
    } catch {
      // ignore tree node read error
    }
  }, []);

  const refreshGit = useCallback(async (projectId: string) => {
    setGitLoading(true);
    try {
      const res = await fetchProjectGit(projectId);
      setGitFolders(res.folders);
    } catch {
      setGitFolders([]);
    } finally {
      setGitLoading(false);
    }
  }, []);

  // Auto-refresh git status when a turn finishes streaming
  useEffect(() => {
    if (!project || snapshot.isStreaming) return;
    void refreshGit(project.projectId);
  }, [project?.projectId, snapshot.isStreaming, snapshot.turns.length, refreshGit]);

  const openFileTab = useCallback(
    async (folderId: string, relPath: string) => {
      if (!project) return;
      const tabId = `file:${folderId}:${relPath}`;
      const label = relPath.split("/").pop() || relPath;
      setDynamicTabs((prev) =>
        prev.some((t) => t.id === tabId)
          ? prev
          : [...prev, { id: tabId, kind: "file" as const, label, folderId, relPath }].slice(-8)
      );
      setActiveTabId(tabId);
      setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
      setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
      try {
        const preview = await fetchProjectFile(project.projectId, folderId, relPath);
        setFilePreviews((prev) => ({ ...prev, [tabId]: preview }));
      } catch (err) {
        setTabErrors((prev) => ({
          ...prev,
          [tabId]: err instanceof Error ? err.message : "加载文件失败"
        }));
      } finally {
        setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
      }
    },
    [project]
  );

  const openDiffTab = useCallback(
    async (folderId: string, relPath: string) => {
      if (!project) return;
      const tabId = `diff:${folderId}:${relPath}`;
      const baseName = relPath.split("/").pop() || relPath;
      setDynamicTabs((prev) =>
        prev.some((t) => t.id === tabId)
          ? prev
          : [...prev, { id: tabId, kind: "diff" as const, label: `${baseName} (Diff)`, folderId, relPath }].slice(-8)
      );
      setActiveTabId(tabId);
      setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
      setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
      try {
        const res = await fetchProjectGitDiff(project.projectId, folderId, relPath);
        setDiffPreviews((prev) => ({ ...prev, [tabId]: res }));
      } catch (err) {
        setTabErrors((prev) => ({
          ...prev,
          [tabId]: err instanceof Error ? err.message : "加载 Diff 失败"
        }));
      } finally {
        setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
      }
    },
    [project]
  );

  // Handle external open requests (e.g. clicking file chip inside chat turns or Cmd+J terminal)
  useEffect(() => {
    if (!openRequest) return;
    if (openRequest.type === "terminal") {
      setActiveTabId("terminal");
      return;
    }
    if (openRequest.type === "file") {
      void openFileTab(openRequest.folderId, openRequest.relPath);
    } else {
      void openDiffTab(openRequest.folderId, openRequest.relPath);
    }
  }, [openRequest?.seq]);

  const closeDynamicTab = (tabId: string) => {
    setDynamicTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        const fallback = next[Math.min(idx, next.length - 1)]?.id || "files";
        setActiveTabId(fallback);
      }
      return next;
    });
  };

  // Extract unique file paths touched by tool calls in this session
  const touchedFiles = useMemo(() => {
    if (!project) return [];
    const seen = new Map<string, { folderId: string; folderName: string; relPath: string; toolName: string }>();
    const activeFolder =
      project.folders.find((f) => f.path === snapshot.cwd) || project.folders[0];

    for (const turn of snapshot.turns) {
      for (const tc of turn.toolCalls) {
        if (!tc.filePath) continue;
        let matchedFolder = activeFolder;
        let relPath = tc.filePath;
        if (tc.filePath.startsWith("/")) {
          const hit = project.folders.find(
            (f) => tc.filePath === f.path || tc.filePath!.startsWith(`${f.path}/`)
          );
          if (!hit) continue;
          matchedFolder = hit;
          relPath = tc.filePath.slice(hit.path.length).replace(/^\/+/, "");
        }
        if (!matchedFolder || !relPath || relPath.startsWith("..")) continue;
        const key = `${matchedFolder.folderId}:${relPath}`;
        seen.set(key, {
          folderId: matchedFolder.folderId,
          folderName: matchedFolder.name,
          relPath,
          toolName: tc.toolName
        });
      }
    }
    return Array.from(seen.values()).reverse().slice(0, 20);
  }, [project, snapshot.cwd, snapshot.turns]);

  const totalGitChanges = useMemo(
    () => gitFolders.reduce((acc, g) => acc + g.changes.length, 0),
    [gitFolders]
  );

  const toggleTreeDir = (folderId: string, relPath: string) => {
    if (!project) return;
    const key = `${folderId}:${relPath}`;
    const willOpen = !expandedDirs[key];
    setExpandedDirs((prev) => ({ ...prev, [key]: willOpen }));
    if (willOpen && !treeCache[key]) {
      void loadTreeNode(project.projectId, folderId, relPath);
    }
  };

  const renderTreeEntries = (folderId: string, relPath: string, depth: number) => {
    const key = `${folderId}:${relPath}`;
    const entries = treeCache[key] || [];
    const q = treeFilter.trim().toLowerCase();
    const visible = q
      ? entries.filter((e) => e.kind === "dir" || e.name.toLowerCase().includes(q) || e.relPath.toLowerCase().includes(q))
      : entries;

    return visible.map((entry) => {
      const dirKey = `${folderId}:${entry.relPath}`;
      const isDirOpen = Boolean(expandedDirs[dirKey]);
      const indent = { paddingLeft: `${12 + depth * 14}px` };

      if (entry.kind === "dir") {
        return (
          <div key={entry.relPath}>
            <button
              type="button"
              class="wb-tree-row"
              style={indent}
              onClick={() => toggleTreeDir(folderId, entry.relPath)}
            >
              {isDirOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
              <FolderIcon size={13} class="wb-dir-icon" />
              <span class="wb-tree-label">{entry.name}</span>
            </button>
            {isDirOpen ? renderTreeEntries(folderId, entry.relPath, depth + 1) : null}
          </div>
        );
      }

      const isActiveFile = activeTabId === `file:${folderId}:${entry.relPath}`;
      return (
        <button
          key={entry.relPath}
          type="button"
          class={`wb-tree-row ${isActiveFile ? "active" : ""}`}
          style={indent}
          onClick={() => void openFileTab(folderId, entry.relPath)}
          title={entry.relPath}
        >
          <span class="wb-tree-spacer" />
          <FileCodeIcon size={13} class="wb-file-icon" />
          <span class="wb-tree-label">{entry.name}</span>
          {entry.size !== undefined ? (
            <span class="wb-tree-size">{formatBytes(entry.size)}</span>
          ) : null}
        </button>
      );
    });
  };

  const openStripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const activeEl = openStripRef.current?.querySelector(".wb-dyn-tab-wrap.active");
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeTabId, dynamicTabs.length]);

  const activeTab =
    PINNED_TABS.find((t) => t.id === activeTabId) ||
    dynamicTabs.find((t) => t.id === activeTabId) ||
    PINNED_TABS[0]!;

  useEffect(() => {
    const isTerm = activeTab.kind === "terminal";
    onTerminalTabActiveChange(isTerm);
    if (!isTerm || terminalDockMode !== "pinned") {
      onTerminalSlotRectChange(null);
      return;
    }
    const measure = () => {
      const slot = terminalSlotRef.current;
      if (!slot) {
        onTerminalSlotRectChange(null);
        return;
      }
      const r = slot.getBoundingClientRect();
      if (r.width > 20 && r.height > 20) {
        onTerminalSlotRectChange({ left: r.left, top: r.top, width: r.width, height: r.height });
      }
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro && terminalSlotRef.current) ro.observe(terminalSlotRef.current);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [activeTab.kind, terminalDockMode, onTerminalTabActiveChange, onTerminalSlotRectChange]);

  const activeFile = activeTab.kind === "file" ? filePreviews[activeTab.id] : undefined;
  const activeDiff = activeTab.kind === "diff" ? diffPreviews[activeTab.id] : undefined;

  return (
    <aside class="workbench-pane" aria-label="右侧工作台与预览">
      <div class="wb-tab-bar" role="tablist">
        <div class="wb-tabs-scroll">
          {PINNED_TABS.map((tab) => {
            const isActive = activeTab.id === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                class={`wb-tab ${isActive ? "active" : ""}`}
                onClick={() => {
                  setActiveTabId(tab.id);
                  if (tab.id === "changes" && project) void refreshGit(project.projectId);
                }}
              >
                {tab.kind === "overview" ? (
                  <OverviewIcon size={13} />
                ) : tab.kind === "files" ? (
                  <FolderIcon size={13} />
                ) : tab.kind === "changes" ? (
                  <GitBranchIcon size={13} />
                ) : (
                  <TerminalIcon size={13} />
                )}
                <span>{tab.label}</span>
                {tab.kind === "changes" && totalGitChanges > 0 ? (
                  <span class="wb-tab-badge">{totalGitChanges}</span>
                ) : null}
                {tab.kind === "terminal" && terminalActive ? (
                  <span class="wb-tab-live-dot" aria-label="终端运行中" />
                ) : null}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          class="wb-pane-close"
          onClick={onClosePane}
          title="收起工作台 (⌥⌘B)"
          aria-label="收起工作台"
        >
          <CloseIcon size={14} />
        </button>
      </div>

      {dynamicTabs.length > 0 ? (
        <div ref={openStripRef} class="wb-open-tabs-strip" role="tablist" aria-label="已打开的预览标签">
          {dynamicTabs.map((tab) => {
            const isActive = activeTab.id === tab.id;
            const { stem, ext } = splitFilenameExt(tab.label);
            return (
              <div
                key={tab.id}
                class={`wb-dyn-tab-wrap ${isActive ? "active" : ""}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  class="wb-dyn-tab-btn"
                  onClick={() => setActiveTabId(tab.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeDynamicTab(tab.id);
                    }
                  }}
                  title={tab.relPath}
                >
                  <span class="wb-tab-filename">
                    <span class="wb-tab-stem">{stem}</span>
                    {ext ? <span class="wb-tab-ext">{ext}</span> : null}
                  </span>
                </button>
                <button
                  type="button"
                  class="wb-tab-close"
                  onClick={() => closeDynamicTab(tab.id)}
                  aria-label={`关闭 ${tab.label}`}
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      <div class="wb-body">
        {activeTab.kind === "overview" && project ? (
          <div class="wb-overview">
            <section class="wb-section">
              <div class="wb-section-head">
                <span class="wb-section-title">项目目录 ({project.folders.length})</span>
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => onManageProject(project)}
                >
                  <SettingsIcon size={12} /> 管理目录
                </button>
              </div>
              <div class="wb-folder-list">
                {project.folders.map((folder) => {
                  const isDefault = folder.folderId === project.defaultFolderId;
                  return (
                    <div key={folder.folderId} class="wb-folder-row">
                      <div class="wb-folder-top">
                        <span class="wb-folder-title">
                          <FolderIcon size={14} />
                          <span>{folder.name}</span>
                          {isDefault ? (
                            <span class="primary-badge">
                              <StarIcon size={10} filled /> 主目录
                            </span>
                          ) : null}
                        </span>
                        <div class="wb-folder-ops">
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() => {
                              setExpandedDirs((prev) => ({ ...prev, [`${folder.folderId}:`]: true }));
                              void loadTreeNode(project.projectId, folder.folderId, "");
                              setActiveTabId("files");
                            }}
                            title="在文件树中查看"
                          >
                            浏览
                          </button>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() => onNewSessionInFolder(project.projectId, folder.folderId)}
                            title={`以 ${folder.name} 作为 cwd 新建会话`}
                          >
                            <PlusIcon size={12} /> 新会话
                          </button>
                        </div>
                      </div>
                      <div class="wb-folder-path">{folder.path}</div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section class="wb-section">
              <div class="wb-section-head">
                <span class="wb-section-title">本会话触及的文件 ({touchedFiles.length})</span>
              </div>
              {touchedFiles.length === 0 ? (
                <div class="wb-empty-note">
                  当 Pi 在对话中读取或编辑文件后，这里会自动汇总相关文件方便一键预览。
                </div>
              ) : (
                <div class="wb-touched-list">
                  {touchedFiles.map((item) => (
                    <button
                      key={`${item.folderId}:${item.relPath}`}
                      type="button"
                      class="wb-touched-item"
                      onClick={() => void openFileTab(item.folderId, item.relPath)}
                    >
                      <span class="wb-touched-left">
                        <FileCodeIcon size={13} />
                        <span class="wb-touched-path">{item.relPath}</span>
                      </span>
                      <span class="wb-touched-tool">{item.toolName}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <div
              class="wb-readonly-foot"
              title="文件树、预览与 Git Diff 均为只读视图，不写项目文件；命令行与 Pi TUI 接管请在「终端」页签使用。"
            >
              仅只读预览 · 终端请见「终端」页签
            </div>
          </div>
        ) : null}

        {activeTab.kind === "terminal" ? (
          terminalDockMode === "pinned" ? (
            <div ref={terminalSlotRef} class="wb-terminal-slot" />
          ) : (
            <div class="wb-terminal-unpinned-note">
              <TerminalIcon size={22} />
              <p>终端当前已拖出为独立悬浮窗。</p>
              <button type="button" class="btn-secondary" onClick={onPinTerminal}>
                <PinIcon size={13} /> 吸附回工作台
              </button>
            </div>
          )
        ) : null}

        {activeTab.kind === "files" && project ? (
          <div class="wb-files-view">
            <div class="wb-subbar">
              <div class="modal-field-box wb-filter-box">
                <input
                  type="text"
                  class="clean-input modal-text-input"
                  placeholder="过滤已展开目录中的文件名…"
                  value={treeFilter}
                  onInput={(e) => setTreeFilter((e.target as HTMLInputElement).value)}
                />
              </div>
              <button
                type="button"
                class="btn-ghost btn-icon-xs"
                onClick={() => {
                  project.folders.forEach((f) => void loadTreeNode(project.projectId, f.folderId, ""));
                }}
                title="刷新目录树"
              >
                <RefreshIcon size={13} />
              </button>
            </div>

            <div class="wb-tree-scroll">
              {project.folders.map((folder) => {
                const rootKey = `${folder.folderId}:`;
                const isRootOpen = expandedDirs[rootKey] ?? folder.folderId === project.defaultFolderId;
                return (
                  <div key={folder.folderId} class="wb-tree-root">
                    <button
                      type="button"
                      class="wb-tree-root-btn"
                      onClick={() => toggleTreeDir(folder.folderId, "")}
                    >
                      {isRootOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
                      <FolderIcon size={14} class="wb-dir-icon" />
                      <span class="wb-tree-label">{folder.name}</span>
                      {folder.folderId === project.defaultFolderId ? (
                        <span class="primary-badge">主</span>
                      ) : null}
                    </button>
                    {isRootOpen ? renderTreeEntries(folder.folderId, "", 1) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {activeTab.kind === "changes" && project ? (
          <div class="wb-changes-view">
            <div class="wb-subbar">
              <span class="wb-subbar-label">Git 工作区状态 ({totalGitChanges} 项变更)</span>
              <button
                type="button"
                class="btn-ghost btn-icon-xs"
                disabled={gitLoading}
                onClick={() => void refreshGit(project.projectId)}
                title="刷新 Git 状态"
              >
                <RefreshIcon size={13} />
              </button>
            </div>

            <div class="wb-tree-scroll">
              {gitLoading && gitFolders.length === 0 ? (
                <div class="wb-empty-note" style={{ padding: "16px" }}>正在检查 Git 状态…</div>
              ) : (
                gitFolders.map((gf) => (
                  <div key={gf.folderId} class="wb-git-folder">
                    <div class="wb-git-folder-head">
                      <span class="wb-git-folder-name">{gf.folderName}</span>
                      {gf.isGitRepo ? (
                        <span class="wb-branch-pill">
                          <GitBranchIcon size={11} /> {gf.branch}
                        </span>
                      ) : (
                        <span class="wb-empty-tag">非 Git 仓库</span>
                      )}
                    </div>

                    {gf.isGitRepo && gf.changes.length === 0 ? (
                      <div class="wb-empty-note" style={{ padding: "6px 12px 12px" }}>工作区干净</div>
                    ) : null}

                    {gf.changes.map((chg: GitChangedFile) => (
                      <button
                        key={`${gf.folderId}:${chg.path}`}
                        type="button"
                        class="wb-git-row"
                        onClick={() => void openDiffTab(gf.folderId, chg.path)}
                        title={`查看 ${chg.path} 的 Diff`}
                      >
                        <span class={`git-badge st-${chg.status[0] || "M"}`}>{chg.status}</span>
                        <span class="wb-git-path">{chg.path}</span>
                      </button>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}

        {activeTab.kind === "file" ? (
          <div class="wb-preview-view">
            <div class="wb-preview-bar">
              <span class="wb-preview-path" title={activeTab.relPath}>
                {activeFile ? `${activeFile.folderName} / ${activeFile.relPath}` : activeTab.relPath}
              </span>
              <div class="wb-preview-actions">
                {activeFile?.kind === "markdown" ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() =>
                      setMdSourceMode((prev) => ({ ...prev, [activeTab.id]: !prev[activeTab.id] }))
                    }
                  >
                    {mdSourceMode[activeTab.id] ? "渲染预览" : "查看源码"}
                  </button>
                ) : null}
                {activeFile?.content !== undefined ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(activeFile.content || "").then(() => {
                        setCopiedId(activeTab.id);
                        setTimeout(() => setCopiedId(""), 1500);
                      });
                    }}
                  >
                    <CopyIcon size={12} /> {copiedId === activeTab.id ? "已复制" : "复制"}
                  </button>
                ) : null}
              </div>
            </div>

            {loadingTab[activeTab.id] ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>正在读取文件内容…</div>
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeFile ? (
              <div class="wb-preview-scroll">
                {activeFile.truncated ? (
                  <div class="wb-truncation-note">
                    文件较大（{formatBytes(activeFile.size)}），仅预览前 512 KB。
                  </div>
                ) : null}

                {activeFile.kind === "binary" ? (
                  <div class="wb-empty-note" style={{ padding: "20px" }}>
                    二进制或超大文件（{formatBytes(activeFile.size)}），无法在文本工作台预览。
                  </div>
                ) : activeFile.kind === "image" && activeFile.dataUrl ? (
                  <div class="wb-image-stage">
                    <img src={activeFile.dataUrl} alt={activeFile.name} />
                  </div>
                ) : activeFile.kind === "markdown" && !mdSourceMode[activeTab.id] ? (
                  <div class="wb-md-preview">
                    <SafeMarkdown text={activeFile.content || ""} />
                  </div>
                ) : (
                  <div class="wb-code-viewer" role="region" aria-label={activeFile.name}>
                    {(activeFile.content || "").split("\n").map((line, i) => (
                      <div key={i} class="wb-code-line">
                        <span class="wb-line-no">{i + 1}</span>
                        <span class="wb-line-code">{renderSyntaxLine(line, activeFile.language)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {activeTab.kind === "diff" ? (
          <div class="wb-preview-view">
            <div class="wb-preview-bar">
              <span class="wb-preview-path" title={activeTab.relPath}>
                {activeTab.relPath}
              </span>
              <div class="wb-preview-actions">
                {activeTab.folderId && activeTab.relPath ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openFileTab(activeTab.folderId!, activeTab.relPath!)}
                  >
                    打开源文件
                  </button>
                ) : null}
                {activeTab.folderId && activeTab.relPath ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openDiffTab(activeTab.folderId!, activeTab.relPath!)}
                  >
                    <RefreshIcon size={12} /> 刷新
                  </button>
                ) : null}
              </div>
            </div>

            {loadingTab[activeTab.id] ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>正在生成 Diff…</div>
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeDiff ? (
              <div class="wb-preview-scroll">
                {activeDiff.isBinary ? (
                  <div class="wb-empty-note" style={{ padding: "20px" }}>二进制文件变更，不支持文本 Diff。</div>
                ) : !activeDiff.diff.trim() ? (
                  <div class="wb-empty-note" style={{ padding: "20px" }}>当前文件没有未提交的文本差异。</div>
                ) : (
                  <div class="wb-diff-viewer">
                    {activeDiff.diff.split("\n").map((line, idx) => {
                      const cls =
                        line.startsWith("@@")
                          ? "diff-hunk"
                          : line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")
                            ? "diff-meta"
                            : line.startsWith("+")
                              ? "diff-add"
                              : line.startsWith("-")
                                ? "diff-del"
                                : "diff-ctx";
                      return (
                        <div key={idx} class={`wb-diff-line ${cls}`}>
                          <span class="wb-line-no">{idx + 1}</span>
                          <span class="wb-line-code">{line || "\u00A0"}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
