import { serverText, uiText, useLanguage } from "../lib/i18n";
import {
  deriveSessionFileChanges,
  executeTurnFileRevert,
  fileTypeTag,
  getTurnDisplayFileChanges,
  splitDisplayPath,
  summarizeChangeTotals,
  turnFileStatusBadge
} from "../lib/turn-file-ui";
import { GENERATED_IMAGE_DIRECTORY } from "@shared/generated-images";
import { toolPath, workspaceFile } from "@shared/workspace-path";
import { memo } from "preact/compat";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  GitChangedFile,
  GitFileDiffResponse,
  GitFolderStatus,
  RegisteredProject,
  SessionSnapshot,
  TurnFileChangeSummary,
  TurnFileDiffResponse,
  WorkspaceFilePreview,
  WorkspaceTreeEntry
} from "@shared/types";
import {
  ApiError,
  createProjectPreviewSession,
  fetchProjectFile,
  fetchProjectGit,
  fetchProjectGitDiff,
  fetchProjectTree,
  fetchSessionFileDiff,
  fetchTurnFileDiff,
  revealProjectEntry
} from "../lib/api";
import { SafeMarkdown } from "../lib/markdown";
import { renderSyntaxLine } from "../lib/syntax";
import type { LightboxImageItem } from "../lib/image-lightbox";
import { WorkbenchPagePreview } from "./WorkbenchPagePreview";
import { WorkbenchFileRow } from "./WorkbenchFileRow";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GlobeIcon,
  MaximizePaneIcon,
  OverviewIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  RestorePaneIcon,
  ShieldIcon,
  FolderTreeIcon,
  StarIcon,
  TerminalIcon,
  UndoIcon
} from "./Icons";

export interface TurnDiffTabTarget {
  sessionKey: string;
  turnId: string;
  rawPath: string;
  folderId?: string;
  relPath?: string;
  external?: boolean;
}

export type WorkbenchOpenRequest =
  | { type: "file" | "diff"; projectId: string; folderId: string; relPath: string; line?: number; seq: number }
  | ({ type: "turn-diff"; projectId: string; seq: number } & TurnDiffTabTarget)
  | { type: "review"; projectId: string; sessionKey: string; scope: "turn" | "session"; turnId?: string; focusPath?: string; seq: number }
  | { type: "page"; url: string; label: string; seq: number }
  | { type: "terminal" | "changes" | "files"; seq: number };

export interface WorkbenchTab {
  id: string;
  kind: "overview" | "files" | "changes" | "terminal" | "file" | "diff" | "turn-diff" | "page";
  label: string;
  folderId?: string;
  relPath?: string;
  turnDiff?: TurnDiffTabTarget;
  line?: number;
  url?: string;
}

interface WorkbenchPaneProps {
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  onError: (message: string) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  openRequest: WorkbenchOpenRequest | null;
  onRequestHandled: (seq: number) => void;
  workspaceRefreshSeq?: number;
  onTurnFilesReverted?: () => void;
  terminalDockMode: "pinned" | "unpinned";
  terminalActive: boolean;
  onPinTerminal: () => void;
  onTerminalTabActiveChange: (active: boolean) => void;
  onTerminalSlotRectChange: (rect: { left: number; top: number; width: number; height: number } | null) => void;
  onManageProject: (project: RegisteredProject) => void;
  onNewSessionInFolder: (projectId: string, folderId: string) => void;
  maximized?: boolean;
  canMaximize?: boolean;
  onToggleMaximize?: () => void;
  onClosePane: () => void;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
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

const FilePreview = memo(function FilePreview({
  file,
  sourceMode,
  line,
  onPreviewImage
}: {
  file: WorkspaceFilePreview;
  sourceMode: boolean;
  line?: number;
  onPreviewImage?: (file: WorkspaceFilePreview) => void;
}) {
  useLanguage();
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    target.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [file, line, sourceMode]);
  return (
    <div class="wb-preview-scroll">
      {file.truncated ? (
        <div class="wb-truncation-note">{uiText("文件较大（")}{formatBytes(file.size)}{uiText("），仅预览前 512 KB。")}</div>
      ) : null}

      {file.kind === "binary" ? (
        <div class="wb-empty-note" style={{ padding: "20px" }}>{uiText("二进制或超大文件（")}{formatBytes(file.size)}{uiText("），无法在文本工作台预览。")}</div>
      ) : file.kind === "image" && file.dataUrl ? (
        <div class="wb-image-stage">
          {onPreviewImage ? (
            <button
              type="button"
              class="wb-image-preview-btn"
              onClick={() => onPreviewImage(file)}
              aria-label={uiText("放大查看 {0}", file.name)}
              data-tooltip={uiText("点击放大查看")}
            >
              <img src={file.dataUrl} alt={file.name} />
              <span class="img-zoom-cue" aria-hidden="true"><ExpandIcon size={13} /></span>
            </button>
          ) : (
            <img src={file.dataUrl} alt={file.name} />
          )}
        </div>
      ) : file.kind === "markdown" && !sourceMode ? (
        <div class="wb-md-preview">
          <SafeMarkdown text={file.content || ""} />
        </div>
      ) : (
        <div class="wb-code-viewer" role="region" aria-label={file.name}>
          {(file.content || "").split("\n").map((text, i) => (
            <div key={i} ref={line === i + 1 ? target : undefined} class={`wb-code-line${line === i + 1 ? " is-reference-line" : ""}`}>
              <span class="wb-line-no">{i + 1}</span>
              <span class="wb-line-code">{renderSyntaxLine(text, file.language)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

interface ParsedDiffLine {
  cls: "diff-hunk" | "diff-meta" | "diff-add" | "diff-del" | "diff-ctx";
  oldNo: string;
  newNo: string;
  text: string;
}

function parseDiffLines(diffText: string): ParsedDiffLine[] {
  const rawLines = diffText.split("\n");
  const out: ParsedDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let oldRem = 0;
  let newRem = 0;
  let inHunk = false;

  for (const line of rawLines) {
    const hunkMatch = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(line);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      oldRem = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      newLine = Number(hunkMatch[3]);
      newRem = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      inHunk = true;
      out.push({ cls: "diff-hunk", oldNo: "··", newNo: "··", text: line });
      if (oldRem === 0 && newRem === 0) inHunk = false;
      continue;
    }

    if (inHunk && (oldRem > 0 || newRem > 0)) {
      if (line === "\\ No newline at end of file") {
        out.push({ cls: "diff-meta", oldNo: "", newNo: "", text: line });
        continue;
      }
      if (line.startsWith("+")) {
        out.push({ cls: "diff-add", oldNo: "", newNo: String(newLine++), text: line });
        if (newRem > 0) newRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      if (line.startsWith("-")) {
        out.push({ cls: "diff-del", oldNo: String(oldLine++), newNo: "", text: line });
        if (oldRem > 0) oldRem--;
        if (oldRem === 0 && newRem === 0) inHunk = false;
        continue;
      }
      out.push({ cls: "diff-ctx", oldNo: String(oldLine++), newNo: String(newLine++), text: line });
      if (oldRem > 0) oldRem--;
      if (newRem > 0) newRem--;
      if (oldRem === 0 && newRem === 0) inHunk = false;
      continue;
    }

    inHunk = false;
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("new file ") ||
      line.startsWith("deleted file ")
    ) {
      out.push({ cls: "diff-meta", oldNo: "", newNo: "", text: line });
      continue;
    }

    // Pi display-style recorded edit lines (`+12 code` / `-12 code` / ` 12 ctx`)
    const piLine = /^([+-])\s*(\d+)\s(.*)$/.exec(line);
    if (piLine) {
      out.push({
        cls: piLine[1] === "+" ? "diff-add" : "diff-del",
        oldNo: piLine[1] === "-" ? piLine[2]! : "",
        newNo: piLine[1] === "+" ? piLine[2]! : "",
        text: line
      });
      continue;
    }
    out.push({ cls: line === "..." ? "diff-hunk" : "diff-ctx", oldNo: "", newNo: "", text: line });
  }
  return out;
}

function isCredentialBlockedError(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 403) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes("auth.json") ||
    msg.includes("mcp-auth.json") ||
    msg.includes("凭据") ||
    msg.includes("credential")
  );
}

function isOutsideAuthorizedDirError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403 && !isCredentialBlockedError(err);
}

function ExternalBoundaryNotice({
  filePath,
  project,
  onManageProject
}: {
  filePath: string;
  project?: RegisteredProject;
  onManageProject: (project: RegisteredProject) => void;
}) {
  useLanguage();
  return (
    <div class="wb-external-notice" role="status">
      <div class="wb-external-notice-head">
        <ShieldIcon size={15} />
        <strong>{uiText("该文件位于当前项目授权目录之外")}</strong>
      </div>
      <div class="wb-external-path mono">{filePath}</div>
      <p class="wb-external-desc">
        {uiText("出于安全边界保护，工作台仅允许预览当前项目已授权目录内的文件内容与 Diff，不直接读取项目外路径（如 ~/.agents、~/.npmrc 或指向项目外的符号链接）。")}
      </p>
      {project ? (
        <div class="wb-external-actions">
          <p class="wb-external-hint">
            {uiText("如需在工作台中查看此文件的 Diff 或源码，请点击下方按钮将其所在目录添加到当前项目授权目录中。")}
          </p>
          <button
            type="button"
            class="btn-secondary wb-external-action"
            onClick={() => onManageProject(project)}
          >
            <FolderPlusIcon size={13} />
            <span>{uiText("管理项目目录")}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

const DiffPreview = memo(function DiffPreview({
  diff,
  note,
  emptyMessage
}: {
  diff: { diff: string; isBinary: boolean; truncated?: boolean };
  note?: string;
  emptyMessage?: string;
}) {
  useLanguage();
  const lines = useMemo(() => (diff.diff.trim() ? parseDiffLines(diff.diff) : []), [diff.diff]);
  return (
    <div class="wb-preview-scroll">
      {note ? <div class="wb-truncation-note">{note}</div> : null}
      {diff.truncated ? (
        <div class="wb-truncation-note">{uiText("差异文本较长，仅预览前 256 KB。")}</div>
      ) : null}
      {diff.isBinary ? (
        <div class="wb-empty-note" style={{ padding: "20px" }}>{uiText("二进制文件变更，不支持文本 Diff。")}</div>
      ) : lines.length === 0 ? (
        <div class="wb-empty-note" style={{ padding: "20px" }}>
          {emptyMessage || uiText("当前文件没有未提交的文本差异。")}
        </div>
      ) : (
        <div class="wb-diff-viewer">
          {lines.map((row, idx) => (
            <div key={idx} class={`wb-diff-line ${row.cls}`}>
              <span class="wb-line-no wb-diff-old-no">{row.oldNo}</span>
              <span class="wb-line-no wb-diff-new-no">{row.newNo}</span>
              <span class="wb-line-code">{row.text || "\u00A0"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export function WorkbenchPane({
  project,
  snapshot,
  onError,
  onNotify,
  openRequest,
  onRequestHandled,
  workspaceRefreshSeq = 0,
  onTurnFilesReverted,
  terminalDockMode,
  terminalActive,
  onPinTerminal,
  onTerminalTabActiveChange,
  onTerminalSlotRectChange,
  onManageProject,
  onNewSessionInFolder,
  maximized = false,
  canMaximize = false,
  onToggleMaximize,
  onClosePane,
  onPreviewImages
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
  const gitRequest = useRef(0);

  // Preview caches keyed by tabId
  const [filePreviews, setFilePreviews] = useState<Record<string, WorkspaceFilePreview>>({});
  const [diffPreviews, setDiffPreviews] = useState<Record<string, GitFileDiffResponse>>({});
  const [turnDiffPreviews, setTurnDiffPreviews] = useState<Record<string, TurnFileDiffResponse>>({});
  const [loadingTab, setLoadingTab] = useState<Record<string, boolean>>({});
  const [tabErrors, setTabErrors] = useState<Record<string, string>>({});
  const [tabExternalBlocked, setTabExternalBlocked] = useState<Record<string, boolean>>({});
  const [mdSourceMode, setMdSourceMode] = useState<Record<string, boolean>>({});
  const [htmlSourceMode, setHtmlSourceMode] = useState<Record<string, boolean>>({});
  const [htmlPreviewUrls, setHtmlPreviewUrls] = useState<Record<string, string>>({});
  const [htmlPreviewRev, setHtmlPreviewRev] = useState<Record<string, number>>({});
  const [htmlPreviewErrors, setHtmlPreviewErrors] = useState<Record<string, string>>({});
  const [revertingTabId, setRevertingTabId] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const latestImage = snapshot.turns.at(-1)?.generatedImages?.at(-1);
  const lastTreeImage = useRef(latestImage);

  // Continuous Review state inside the Changes tab
  const sessionChanges = useMemo(
    () => deriveSessionFileChanges(snapshot, project?.folders),
    [snapshot, project?.folders]
  );
  const [changesScope, setChangesScope] = useState<"session" | "git">(() =>
    sessionChanges.length > 0 ? "session" : "git"
  );
  const [reviewTurnId, setReviewTurnId] = useState<string | null>(null);
  const [selectedReviewPath, setSelectedReviewPath] = useState<string>("");
  const [reviewDiffEntry, setReviewDiffEntry] = useState<{ key: string; diff: TurnFileDiffResponse } | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewExternalBlocked, setReviewExternalBlocked] = useState(false);
  const [reviewReverting, setReviewReverting] = useState(false);
  const reviewFetchSeqRef = useRef(0);
  const tabRefreshSeqRef = useRef<Record<string, number>>({});

  const reviewList = useMemo<Array<TurnFileChangeSummary & { latestTurnId?: string; turnCount?: number }>>(() => {
    if (reviewTurnId) {
      const turn = snapshot.turns.find((t) => t.id === reviewTurnId);
      return turn ? getTurnDisplayFileChanges(turn, snapshot.cwd, project?.folders) : [];
    }
    return sessionChanges;
  }, [reviewTurnId, snapshot.turns, snapshot.cwd, project?.folders, sessionChanges]);

  const selectedReviewIdx = useMemo(() => {
    if (reviewList.length === 0) return -1;
    const idx = reviewList.findIndex((item) => item.path === selectedReviewPath);
    return idx >= 0 ? idx : 0;
  }, [reviewList, selectedReviewPath]);

  const selectedReviewItem = selectedReviewIdx >= 0 ? reviewList[selectedReviewIdx]! : null;
  const selectedReviewKey = selectedReviewItem
    ? (selectedReviewItem.folderId && selectedReviewItem.relPath
        ? `${selectedReviewItem.folderId}:${selectedReviewItem.relPath}`
        : selectedReviewItem.path)
    : "";
  const currentReviewKey = selectedReviewItem
    ? `${snapshot.sessionKey}::${reviewTurnId || "session"}::${selectedReviewKey}`
    : "";
  const currentReviewKeyRef = useRef(currentReviewKey);
  currentReviewKeyRef.current = currentReviewKey;
  const activeReviewDiff = reviewDiffEntry && reviewDiffEntry.key === currentReviewKey ? reviewDiffEntry.diff : null;
  const reviewTotals = useMemo(() => summarizeChangeTotals(reviewList), [reviewList]);

  useEffect(() => {
    reviewFetchSeqRef.current++;
    setReviewTurnId(null);
    setSelectedReviewPath("");
    setReviewDiffEntry(null);
    setReviewError("");
    setReviewExternalBlocked(false);
    setReviewLoading(false);
    setReviewReverting(false);
    setChangesScope(sessionChanges.length > 0 ? "session" : "git");
  }, [snapshot.sessionKey]);

  const resolvedReviewRef = useMemo(() => {
    if (!project || !selectedReviewItem || selectedReviewItem.external || reviewExternalBlocked) return null;
    if (selectedReviewItem.folderId && selectedReviewItem.relPath) {
      return { folderId: selectedReviewItem.folderId, relPath: selectedReviewItem.relPath };
    }
    const wf = workspaceFile(project, snapshot.cwd, selectedReviewItem.path);
    return wf ? { folderId: wf.folder.folderId, relPath: wf.relPath } : null;
  }, [project, snapshot.cwd, selectedReviewItem, reviewExternalBlocked]);

  const loadReviewDiff = useCallback(
    async (item: TurnFileChangeSummary, turnId: string | null) => {
      const seq = ++reviewFetchSeqRef.current;
      const itemKey = item.folderId && item.relPath ? `${item.folderId}:${item.relPath}` : item.path;
      const reqKey = `${snapshot.sessionKey}::${turnId || "session"}::${itemKey}`;
      setReviewError("");
      setReviewExternalBlocked(false);
      if (item.external) {
        setReviewLoading(false);
        setReviewDiffEntry(null);
        setReviewExternalBlocked(true);
        return;
      }
      setReviewDiffEntry(null);
      setReviewLoading(true);
      const hint =
        item.folderId && item.relPath
          ? { folderId: item.folderId, relPath: item.relPath }
          : undefined;
      try {
        const res = turnId
          ? await fetchTurnFileDiff(snapshot.sessionKey, turnId, item.path, hint)
          : await fetchSessionFileDiff(snapshot.sessionKey, item.path, hint);
        if (seq !== reviewFetchSeqRef.current) return;
        setReviewDiffEntry({ key: reqKey, diff: res });
      } catch (err) {
        if (seq !== reviewFetchSeqRef.current) return;
        setReviewDiffEntry(null);
        if (isOutsideAuthorizedDirError(err)) {
          setReviewExternalBlocked(true);
        } else {
          setReviewError(err instanceof Error ? err.message : uiText("加载 Diff 失败"));
        }
      } finally {
        if (seq === reviewFetchSeqRef.current) {
          setReviewLoading(false);
        }
      }
    },
    [snapshot.sessionKey]
  );

  useEffect(() => {
    if (activeTabId !== "changes" || changesScope !== "session" || !selectedReviewItem) {
      return;
    }
    void loadReviewDiff(selectedReviewItem, reviewTurnId);
  }, [
    activeTabId,
    changesScope,
    reviewTurnId,
    selectedReviewItem?.path,
    selectedReviewItem?.folderId,
    selectedReviewItem?.relPath,
    selectedReviewItem?.external,
    selectedReviewItem?.kind,
    selectedReviewItem?.added,
    selectedReviewItem?.removed,
    selectedReviewItem?.reverted,
    selectedReviewItem?.latestTurnId,
    selectedReviewItem?.turnCount,
    selectedReviewItem?.revision,
    workspaceRefreshSeq,
    loadReviewDiff
  ]);

  const loadTreeNode = useCallback(async (projectId: string, folderId: string, relPath: string) => {
    const key = `${folderId}:${relPath}`;
    try {
      const res = await fetchProjectTree(projectId, folderId, relPath);
      setTreeCache((prev) => ({ ...prev, [key]: res.entries }));
    } catch {
      // ignore tree node read error
    }
  }, []);

  useEffect(() => {
    if (!project) return;
    setExpandedDirs(prev => ({ ...prev, [`${project.defaultFolderId}:`]: true }));
    void loadTreeNode(project.projectId, project.defaultFolderId, "");
  }, [project?.projectId, project?.defaultFolderId, loadTreeNode]);

  useEffect(() => {
    if (!project || !latestImage || latestImage === lastTreeImage.current) return;
    lastTreeImage.current = latestImage;
    const target = workspaceFile(project, snapshot.cwd, latestImage);
    if (!target) return;
    const { folderId } = target.folder;
    void loadTreeNode(project.projectId, folderId, "");
    if (treeCache[`${folderId}:${GENERATED_IMAGE_DIRECTORY}`]) {
      void loadTreeNode(project.projectId, folderId, GENERATED_IMAGE_DIRECTORY);
    }
  }, [project, latestImage, snapshot.cwd, treeCache, loadTreeNode]);

  const refreshGit = useCallback(async (projectId: string) => {
    const request = ++gitRequest.current;
    setGitLoading(true);
    try {
      const res = await fetchProjectGit(projectId);
      if (request === gitRequest.current) setGitFolders(res.folders);
    } catch {
      if (request === gitRequest.current) setGitFolders([]);
    } finally {
      if (request === gitRequest.current) setGitLoading(false);
    }
  }, []);

  // Fetch once on entry, then refresh the badge after a turn finishes.
  const lastGitProject = useRef<string | undefined>(undefined);
  useEffect(() => {
    const projectChanged = lastGitProject.current !== project?.projectId;
    lastGitProject.current = project?.projectId;
    if (project && (projectChanged || !snapshot.isStreaming)) void refreshGit(project.projectId);
  }, [project?.projectId, snapshot.isStreaming, refreshGit]);

  const openFileTab = useCallback(
    async (folderId: string, relPath: string, line?: number) => {
      if (!project) return;
      const tabId = `file:${folderId}:${relPath}`;
      const label = relPath.split("/").pop() || relPath;
      setDynamicTabs((prev) =>
        prev.some((t) => t.id === tabId)
          ? prev.map((t) => t.id === tabId ? { ...t, line } : t)
          : [...prev, { id: tabId, kind: "file" as const, label, folderId, relPath, line }].slice(-8)
      );
      if (line && /\.mdx?$/i.test(relPath)) setMdSourceMode((prev) => ({ ...prev, [tabId]: true }));
      if (line && /\.html?$/i.test(relPath)) setHtmlSourceMode((prev) => ({ ...prev, [tabId]: true }));
      setActiveTabId(tabId);
      setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
      setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
      try {
        const preview = await fetchProjectFile(project.projectId, folderId, relPath);
        setFilePreviews((prev) => ({ ...prev, [tabId]: preview }));
      } catch (err) {
        setTabErrors((prev) => ({
          ...prev,
          [tabId]: err instanceof Error ? err.message : uiText("加载文件失败")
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
          [tabId]: err instanceof Error ? err.message : uiText("加载 Diff 失败")
        }));
      } finally {
        setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
      }
    },
    [project]
  );

  const openTurnDiffTab = useCallback(
    async (target: TurnDiffTabTarget) => {
      if (!project) return;
      const tabId = `turn-diff:${target.sessionKey}:${target.turnId}:${target.rawPath}`;
      const baseName = (target.relPath || target.rawPath).split("/").pop() || target.rawPath;
      setDynamicTabs((prev) =>
        prev.some((t) => t.id === tabId)
          ? prev
          : [
              ...prev,
              {
                id: tabId,
                kind: "turn-diff" as const,
                label: `${baseName} (${uiText("变更")})`,
                folderId: target.folderId,
                relPath: target.relPath,
                turnDiff: target
              }
            ].slice(-8)
      );
      setActiveTabId(tabId);
      setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
      setTabExternalBlocked((prev) => ({ ...prev, [tabId]: false }));
      if (target.external) {
        setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
        setTabExternalBlocked((prev) => ({ ...prev, [tabId]: true }));
        return;
      }
      setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
      try {
        const res = await fetchTurnFileDiff(
          target.sessionKey,
          target.turnId,
          target.rawPath,
          target.folderId && target.relPath ? { folderId: target.folderId, relPath: target.relPath } : undefined
        );
        setTurnDiffPreviews((prev) => ({ ...prev, [tabId]: res }));
      } catch (err) {
        if (isOutsideAuthorizedDirError(err)) {
          setTabExternalBlocked((prev) => ({ ...prev, [tabId]: true }));
        } else {
          setTabErrors((prev) => ({
            ...prev,
            [tabId]: err instanceof Error ? err.message : uiText("加载本轮 Diff 失败")
          }));
        }
      } finally {
        setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
      }
    },
    [project]
  );

  // Refresh Git badge, loaded tree nodes, and cached previews silently without stealing tab focus.
  useEffect(() => {
    if (!workspaceRefreshSeq || !project) return;
    void refreshGit(project.projectId);
    for (const key of Object.keys(treeCache)) {
      const colon = key.indexOf(":");
      if (colon > 0) {
        void loadTreeNode(project.projectId, key.slice(0, colon), key.slice(colon + 1));
      }
    }
    for (const tab of dynamicTabs) {
      if (tab.kind === "file" && tab.folderId && tab.relPath && (filePreviews[tab.id] || tabErrors[tab.id])) {
        const reqSeq = (tabRefreshSeqRef.current[tab.id] = (tabRefreshSeqRef.current[tab.id] ?? 0) + 1);
        void fetchProjectFile(project.projectId, tab.folderId, tab.relPath)
          .then((preview) => {
            if (tabRefreshSeqRef.current[tab.id] !== reqSeq) return;
            setFilePreviews((prev) => ({ ...prev, [tab.id]: preview }));
            setTabErrors((prev) => (prev[tab.id] ? { ...prev, [tab.id]: "" } : prev));
            if (preview.kind === "html") {
              setHtmlPreviewRev((prev) => ({ ...prev, [tab.id]: (prev[tab.id] ?? 0) + 1 }));
            }
          })
          .catch((err) => {
            if (tabRefreshSeqRef.current[tab.id] !== reqSeq) return;
            setFilePreviews((prev) => {
              if (!prev[tab.id]) return prev;
              const next = { ...prev };
              delete next[tab.id];
              return next;
            });
            setTabErrors((prev) => ({
              ...prev,
              [tab.id]: err instanceof Error ? err.message : uiText("文件已删除或不可读取")
            }));
          });
      } else if (tab.kind === "diff" && tab.folderId && tab.relPath && diffPreviews[tab.id]) {
        const reqSeq = (tabRefreshSeqRef.current[tab.id] = (tabRefreshSeqRef.current[tab.id] ?? 0) + 1);
        void fetchProjectGitDiff(project.projectId, tab.folderId, tab.relPath)
          .then((res) => {
            if (tabRefreshSeqRef.current[tab.id] === reqSeq) {
              setDiffPreviews((prev) => ({ ...prev, [tab.id]: res }));
            }
          })
          .catch(() => {});
      } else if (tab.kind === "turn-diff" && tab.turnDiff && turnDiffPreviews[tab.id]) {
        const reqSeq = (tabRefreshSeqRef.current[tab.id] = (tabRefreshSeqRef.current[tab.id] ?? 0) + 1);
        const td = tab.turnDiff;
        void fetchTurnFileDiff(
          td.sessionKey,
          td.turnId,
          td.rawPath,
          td.folderId && td.relPath ? { folderId: td.folderId, relPath: td.relPath } : undefined
        )
          .then((res) => {
            if (tabRefreshSeqRef.current[tab.id] === reqSeq) {
              setTurnDiffPreviews((prev) => ({ ...prev, [tab.id]: res }));
            }
          })
          .catch(() => {});
      }
    }
  }, [workspaceRefreshSeq]);

  // Handle external open requests (e.g. clicking file chip inside chat turns or Cmd+J terminal)
  useEffect(() => {
    if (!openRequest) return;
    onRequestHandled(openRequest.seq);
    if ("projectId" in openRequest && openRequest.projectId !== project?.projectId) return;
    if (openRequest.type === "terminal" || openRequest.type === "changes" || openRequest.type === "files") {
      setActiveTabId(openRequest.type);
      if (openRequest.type === "changes") {
        if (project) void refreshGit(project.projectId);
        if (sessionChanges.length > 0) setChangesScope("session");
      }
      return;
    }
    if (openRequest.type === "review") {
      setActiveTabId("changes");
      setChangesScope("session");
      setReviewTurnId(openRequest.scope === "turn" ? (openRequest.turnId || null) : null);
      setSelectedReviewPath(openRequest.focusPath || "");
      if (project) void refreshGit(project.projectId);
      return;
    }
    if (openRequest.type === "page") {
      const { url } = openRequest;
      const tabId = `page:${url}`;
      const label = openRequest.label.trim().slice(0, 120) || new URL(url).hostname;
      const next: WorkbenchTab = { id: tabId, kind: "page", label, url };
      setDynamicTabs((tabs) => tabs.some((tab) => tab.id === tabId) ? tabs : [...tabs, next].slice(-8));
      setActiveTabId(tabId);
    } else if (openRequest.type === "file") {
      void openFileTab(openRequest.folderId, openRequest.relPath, openRequest.line);
    } else if (openRequest.type === "diff") {
      void openDiffTab(openRequest.folderId, openRequest.relPath);
    } else if (openRequest.type === "turn-diff") {
      void openTurnDiffTab({
        sessionKey: openRequest.sessionKey,
        turnId: openRequest.turnId,
        rawPath: openRequest.rawPath,
        folderId: openRequest.folderId,
        relPath: openRequest.relPath
      });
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
    setHtmlSourceMode((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setHtmlPreviewUrls((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setHtmlPreviewRev((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setHtmlPreviewErrors((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setTabExternalBlocked((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
  };

  // Extract unique file paths touched by tool calls in this session
  const touchedFiles = useMemo(() => {
    if (!project) return [];
    const seen = new Map<string, { folderId: string; folderName: string; relPath: string; toolName: string }>();
    for (const turn of snapshot.turns) {
      for (const tc of turn.toolCalls) {
        if (!tc.filePath) continue;
        const target = workspaceFile(project, snapshot.cwd, tc.filePath);
        if (!target?.relPath) continue;
        const { folder, relPath } = target;
        const key = `${folder.folderId}:${relPath}`;
        seen.set(key, { folderId: folder.folderId, folderName: folder.name, relPath, toolName: tc.toolName });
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

  const reveal = async (folderId: string, relPath: string) => {
    if (!project) return;
    try {
      await revealProjectEntry(project.projectId, folderId, relPath);
    } catch (error) {
      onError(error instanceof Error ? error.message : uiText("无法在文件管理器中打开此项目文件。"));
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
            <WorkbenchFileRow name={entry.name} onReveal={() => reveal(folderId, entry.relPath)}>
              <button
                type="button"
                class="wb-tree-row"
                style={indent}
                onClick={() => toggleTreeDir(folderId, entry.relPath)}
                aria-expanded={isDirOpen}
              >
                {isDirOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                <FolderIcon size={13} class="wb-dir-icon" />
                <span class="wb-tree-label">{entry.name}</span>
              </button>
            </WorkbenchFileRow>
            {isDirOpen ? renderTreeEntries(folderId, entry.relPath, depth + 1) : null}
          </div>
        );
      }

      const isActiveFile = activeTabId === `file:${folderId}:${entry.relPath}`;
      return (
        <WorkbenchFileRow key={entry.relPath} name={entry.name} onReveal={() => reveal(folderId, entry.relPath)}>
          <button
            type="button"
            class={`wb-tree-row ${isActiveFile ? "active" : ""}`}
            style={indent}
            onClick={() => void openFileTab(folderId, entry.relPath)}
            data-tooltip={entry.relPath}
          >
            <span class="wb-tree-spacer" />
            <FileCodeIcon size={13} class="wb-file-icon" />
            <span class="wb-tree-label">{entry.name}</span>
            {entry.size !== undefined ? (
              <span class="wb-tree-size">{formatBytes(entry.size)}</span>
            ) : null}
          </button>
        </WorkbenchFileRow>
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
  const activeHtmlSource = activeFile?.kind === "html" && Boolean(htmlSourceMode[activeTab.id]);
  const activeHtmlUrl = activeFile?.kind === "html" ? htmlPreviewUrls[activeTab.id] : undefined;
  const activeHtmlRev = activeFile?.kind === "html" ? htmlPreviewRev[activeTab.id] ?? 0 : 0;
  const activeHtmlFrameSrc = activeHtmlUrl
    ? activeHtmlRev > 0
      ? `${activeHtmlUrl}?_rev=${activeHtmlRev}`
      : activeHtmlUrl
    : undefined;
  const activeHtmlError = activeFile?.kind === "html" ? htmlPreviewErrors[activeTab.id] : undefined;
  const fileFolder = activeFile ? project?.folders.find(folder => folder.folderId === activeFile.folderId) : undefined;
  const absoluteImagePath = activeFile?.kind === "image" && fileFolder ? toolPath(fileFolder.path, activeFile.relPath) : undefined;
  const copyableFileValue = absoluteImagePath ?? activeFile?.content;
  const activeDiff = activeTab.kind === "diff" ? diffPreviews[activeTab.id] : undefined;
  const activeTurnDiff = activeTab.kind === "turn-diff" ? turnDiffPreviews[activeTab.id] : undefined;

  const ensureHtmlPreviewUrl = useCallback(
    async (tabId: string, folderId: string, relPath: string): Promise<string | undefined> => {
      if (!project) return undefined;
      if (htmlPreviewUrls[tabId]) return htmlPreviewUrls[tabId];
      try {
        setHtmlPreviewErrors((prev) => (prev[tabId] ? { ...prev, [tabId]: "" } : prev));
        const res = await createProjectPreviewSession(project.projectId, folderId, relPath);
        setHtmlPreviewUrls((prev) => ({ ...prev, [tabId]: res.url }));
        return res.url;
      } catch (err) {
        setHtmlPreviewErrors((prev) => ({
          ...prev,
          [tabId]: err instanceof Error ? err.message : uiText("无法创建 HTML 预览会话")
        }));
        return undefined;
      }
    },
    [project, htmlPreviewUrls]
  );

  useEffect(() => {
    if (!project || !activeFile || activeFile.kind !== "html" || activeHtmlSource || activeHtmlUrl || activeHtmlError) return;
    void ensureHtmlPreviewUrl(activeTab.id, activeFile.folderId, activeFile.relPath);
  }, [project, activeTab.id, activeFile, activeHtmlSource, activeHtmlUrl, activeHtmlError, ensureHtmlPreviewUrl]);

  return (
    <aside id="workspace-workbench" class="workbench-pane" aria-label={uiText("右侧工作台与预览")}>
      <div class="wb-tab-bar" role="tablist">
        <div class="wb-tabs-scroll">
          {PINNED_TABS.map((tab) => {
            const isActive = activeTab.id === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-label={uiText(tab.label)}
                data-tooltip={uiText(tab.label)}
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
                <span class="wb-tab-label">{uiText(tab.label)}</span>
                {tab.kind === "changes" && (sessionChanges.length > 0 || totalGitChanges > 0) ? (
                  <span class="wb-tab-badge">{sessionChanges.length > 0 ? sessionChanges.length : totalGitChanges}</span>
                ) : null}
                {tab.kind === "terminal" && terminalActive ? (
                  <span class="wb-tab-live-dot" aria-label={uiText("终端运行中")} />
                ) : null}
              </button>
            );
          })}
        </div>

        <div class="wb-pane-controls">
          {canMaximize && onToggleMaximize ? (
            <button
              type="button"
              class={`wb-pane-action ${maximized ? "is-active" : ""}`}
              onClick={onToggleMaximize}
              aria-pressed={maximized}
              data-tooltip={maximized ? uiText("还原工作台分栏 (⌥⌘M)") : uiText("最大化工作台 (⌥⌘M)")}
              aria-label={maximized ? uiText("还原工作台分栏") : uiText("最大化工作台")}
            >
              {maximized ? <RestorePaneIcon size={14} /> : <MaximizePaneIcon size={14} />}
            </button>
          ) : null}
          <button
            type="button"
            class="wb-pane-close"
            onClick={onClosePane}
            data-tooltip={uiText("收起工作台 (⌥⌘B)")}
            aria-label={uiText("收起工作台")}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      {dynamicTabs.length > 0 ? (
        <div ref={openStripRef} class="wb-open-tabs-strip" role="tablist" aria-label={uiText("已打开的预览标签")}>
          {dynamicTabs.map((tab) => {
            const isActive = activeTab.id === tab.id;
            const { stem, ext } = tab.kind === "page" ? { stem: tab.label, ext: "" } : splitFilenameExt(tab.label);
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
                  data-tooltip={tab.relPath ?? tab.label}
                >
                  {tab.kind === "page" ? <GlobeIcon size={12} /> : null}
                  <span class="wb-tab-filename">
                    <span class="wb-tab-stem">{stem}</span>
                    {ext ? <span class="wb-tab-ext">{ext}</span> : null}
                  </span>
                </button>
                <button
                  type="button"
                  class="wb-tab-close"
                  onClick={() => closeDynamicTab(tab.id)}
                  aria-label={uiText("关闭 {0}", tab.label)}
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      <div class="wb-body">
        {dynamicTabs.map((tab) => tab.kind === "page" && tab.url ? (
          <WorkbenchPagePreview key={tab.id} url={tab.url} active={activeTabId === tab.id} />
        ) : null)}
        {activeTab.kind === "overview" && project ? (
          <div class="wb-overview">
            <section class="wb-section">
              <div class="wb-section-head">
                <span class="wb-section-title">{uiText("项目目录 (")}{project.folders.length})</span>
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => onManageProject(project)}
                >
                  <FolderTreeIcon size={15} />{uiText(" 管理目录")}</button>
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
                              <StarIcon size={10} filled />{uiText(" 主目录")}</span>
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
                            data-tooltip={uiText("在文件树中查看")}
                          >{uiText("浏览")}</button>
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() => onNewSessionInFolder(project.projectId, folder.folderId)}
                            data-tooltip={uiText("以 {0} 作为 cwd 新建会话", folder.name)}
                          >
                            <PlusIcon size={12} />{uiText(" 新会话")}</button>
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
                <span class="wb-section-title">{uiText("本会话触及的文件 (")}{touchedFiles.length})</span>
              </div>
              {touchedFiles.length === 0 ? (
                <div class="wb-empty-note">{uiText("当 Pi 在对话中读取或编辑文件后，这里会自动汇总相关文件方便一键预览。")}</div>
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
              data-tooltip={uiText("文件树、预览与 Git Diff 均为只读视图，不写项目文件；命令行与 Pi TUI 接管请在「终端」页签使用。")}
            >{uiText("仅只读预览 · 终端请见「终端」页签")}</div>
          </div>
        ) : null}

        {activeTab.kind === "terminal" ? (
          terminalDockMode === "pinned" ? (
            <div ref={terminalSlotRef} class="wb-terminal-slot" />
          ) : (
            <div class="wb-terminal-unpinned-note">
              <TerminalIcon size={22} />
              <p>{uiText("终端当前已拖出为独立悬浮窗。")}</p>
              <button type="button" class="btn-secondary" onClick={onPinTerminal}>
                <PinIcon size={13} />{uiText(" 吸附回工作台")}</button>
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
                  placeholder={uiText("过滤已展开目录中的文件名…")}
                  value={treeFilter}
                  onInput={(e) => setTreeFilter((e.target as HTMLInputElement).value)}
                />
              </div>
              <button
                type="button"
                class="btn-ghost btn-icon-xs"
                onClick={() => {
                  for (const { folderId } of project.folders) {
                    void loadTreeNode(project.projectId, folderId, "");
                    if (treeCache[`${folderId}:${GENERATED_IMAGE_DIRECTORY}`]) {
                      void loadTreeNode(project.projectId, folderId, GENERATED_IMAGE_DIRECTORY);
                    }
                  }
                }}
                aria-label={uiText("刷新目录树")}
                data-tooltip={uiText("刷新目录树")}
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
                    <WorkbenchFileRow name={folder.name} onReveal={() => reveal(folder.folderId, "")}>
                      <button
                        type="button"
                        class="wb-tree-root-btn"
                        onClick={() => toggleTreeDir(folder.folderId, "")}
                        aria-expanded={isRootOpen}
                      >
                        {isRootOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
                        <FolderIcon size={14} class="wb-dir-icon" />
                        <span class="wb-tree-label">{folder.name}</span>
                        {folder.folderId === project.defaultFolderId ? (
                          <span class="primary-badge">{uiText("主")}</span>
                        ) : null}
                      </button>
                    </WorkbenchFileRow>
                    {isRootOpen ? renderTreeEntries(folder.folderId, "", 1) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {activeTab.kind === "changes" && project ? (
          <div class="wb-changes-view">
            <div class="wb-subbar wb-changes-subbar">
              <div class="wb-scope-seg" role="tablist" aria-label={uiText("变更视图范围")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={changesScope === "session"}
                  class={`wb-scope-btn ${changesScope === "session" ? "is-active" : ""}`}
                  onClick={() => setChangesScope("session")}
                >
                  <span>{uiText("本会话")}</span>
                  <span class="wb-scope-count mono">{sessionChanges.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={changesScope === "git"}
                  class={`wb-scope-btn ${changesScope === "git" ? "is-active" : ""}`}
                  onClick={() => {
                    setChangesScope("git");
                    void refreshGit(project.projectId);
                  }}
                >
                  <span>{uiText("Git 工作区")}</span>
                  <span class="wb-scope-count mono">{totalGitChanges}</span>
                </button>
              </div>
              <button
                type="button"
                class="btn-ghost btn-icon-xs"
                disabled={changesScope === "git" ? gitLoading : reviewLoading}
                onClick={() => {
                  if (changesScope === "git") void refreshGit(project.projectId);
                  else if (selectedReviewItem) void loadReviewDiff(selectedReviewItem, reviewTurnId);
                }}
                aria-label={changesScope === "git" ? uiText("刷新 Git 状态") : uiText("刷新当前 Diff")}
                data-tooltip={changesScope === "git" ? uiText("刷新 Git 状态") : uiText("刷新当前 Diff")}
              >
                <RefreshIcon size={13} />
              </button>
            </div>

            {changesScope === "session" ? (
              reviewList.length === 0 ? (
                <div class="wb-review-empty">
                  <div class="wb-empty-note">{uiText("当前会话还没有文件改动记录。")}</div>
                  {reviewTurnId ? (
                    <button
                      type="button"
                      class="btn-secondary"
                      onClick={() => {
                        setReviewTurnId(null);
                        setSelectedReviewPath("");
                      }}
                    >
                      {uiText("查看全会话")}
                    </button>
                  ) : totalGitChanges > 0 ? (
                    <button
                      type="button"
                      class="btn-secondary"
                      onClick={() => setChangesScope("git")}
                    >
                      {uiText("查看 Git 工作区改动 ({0})", totalGitChanges)}
                    </button>
                  ) : null}
                </div>
              ) : (
                <div class="wb-review-wrap">
                  <div class="wb-review-scope-head">
                    <span class="wb-review-scope-title">
                      {reviewTurnId
                        ? uiText("本轮审查 · {0} 个文件", reviewList.length)
                        : uiText("本会话改动 · {0} 个文件", reviewList.length)}
                    </span>
                    {reviewTotals.hasStats ? (
                      <span class="file-totals">
                        <b>+{reviewTotals.totalAdded}</b> <i>-{reviewTotals.totalRemoved}</i>
                      </span>
                    ) : null}
                    {reviewTurnId ? (
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        onClick={() => {
                          setReviewTurnId(null);
                          setSelectedReviewPath("");
                        }}
                      >
                        {uiText("查看全会话")}
                      </button>
                    ) : null}
                  </div>

                  <div class="wb-review-filelist" role="listbox" aria-label={uiText("已改动文件列表")}>
                    {reviewList.map((item, idx) => {
                      const { fileName, dirPath } = splitDisplayPath(item.path);
                      const tag = fileTypeTag(item.path);
                      const isActive = idx === selectedReviewIdx;
                      const showStats = !item.statsUnavailable && !item.isBinary && !item.tooLarge;
                      return (
                        <button
                          key={item.path}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          class={`wb-review-file-row ${isActive ? "is-active" : ""} ${item.reverted ? "is-reverted" : ""}`}
                          onClick={() => setSelectedReviewPath(item.path)}
                          data-tooltip={item.path}
                        >
                          <span class={`tf-type-badge ${tag.tone}`}>{tag.label}</span>
                          <span class="wb-review-file-name">{fileName}</span>
                          {dirPath ? <span class="wb-review-file-dir">{dirPath}</span> : null}
                          {item.external ? <span class="file-badge is-external">{uiText("项目外")}</span> : null}
                          {item.reverted || item.kind !== "edited" ? (() => {
                            const b = turnFileStatusBadge(item.kind, item.reverted);
                            return <span class={`file-badge ${b.cls}`}>{uiText(b.label)}</span>;
                          })() : null}
                          {showStats ? (
                            <span class="file-totals">
                              <b>+{item.added}</b> <i>-{item.removed}</i>
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  {selectedReviewItem ? (
                    <>
                      <div class="wb-preview-bar wb-review-diff-bar">
                        <div class="wb-review-stepper">
                          <button
                            type="button"
                            class="btn-ghost btn-icon-xs"
                            disabled={reviewList.length <= 1}
                            aria-label={uiText("上一个文件")}
                            data-tooltip={uiText("上一个文件")}
                            onClick={() => {
                              const prevIdx = (selectedReviewIdx - 1 + reviewList.length) % reviewList.length;
                              setSelectedReviewPath(reviewList[prevIdx]!.path);
                            }}
                          >
                            <ChevronLeftIcon size={13} />
                          </button>
                          <span class="wb-review-step-num mono">
                            {selectedReviewIdx + 1}/{reviewList.length}
                          </span>
                          <button
                            type="button"
                            class="btn-ghost btn-icon-xs"
                            disabled={reviewList.length <= 1}
                            aria-label={uiText("下一个文件")}
                            data-tooltip={uiText("下一个文件")}
                            onClick={() => {
                              const nextIdx = (selectedReviewIdx + 1) % reviewList.length;
                              setSelectedReviewPath(reviewList[nextIdx]!.path);
                            }}
                          >
                            <ChevronRightIcon size={13} />
                          </button>
                        </div>

                        <span class="wb-preview-path" data-tooltip={selectedReviewItem.path}>
                          {splitDisplayPath(selectedReviewItem.path).fileName}
                        </span>

                        <div class="wb-preview-actions">
                          {activeReviewDiff?.isGitRepo && resolvedReviewRef ? (
                            <button
                              type="button"
                              class="btn-ghost-sm"
                              onClick={() => void openDiffTab(resolvedReviewRef.folderId, resolvedReviewRef.relPath)}
                              data-tooltip={uiText("查看 Git 工作区差异")}
                            >
                              <GitBranchIcon size={12} /> {uiText("Git 差异")}
                            </button>
                          ) : null}
                          {resolvedReviewRef && !(activeReviewDiff?.kind === "deleted" && !activeReviewDiff.reverted) ? (
                            <button
                              type="button"
                              class="btn-ghost-sm"
                              onClick={() => void openFileTab(resolvedReviewRef.folderId, resolvedReviewRef.relPath)}
                            >
                              {uiText("打开源文件")}
                            </button>
                          ) : null}
                          {!reviewLoading && activeReviewDiff?.revertible && !activeReviewDiff.reverted ? (
                            (() => {
                              const isMultiTurnSessionRevert = !reviewTurnId && (selectedReviewItem.turnCount ?? 1) > 1;
                              return (
                                <button
                                  type="button"
                                  class="btn-ghost-sm wb-revert-btn"
                                  disabled={reviewReverting}
                                  data-tooltip={
                                    isMultiTurnSessionRevert
                                      ? uiText("当前预览为整次会话累计差异；此按钮仅撤销最近一轮改动")
                                      : undefined
                                  }
                                  onClick={() => {
                                    const targetTurnId = reviewTurnId || activeReviewDiff.turnId;
                                    if (!targetTurnId) return;
                                    const capturedItem = selectedReviewItem;
                                    const capturedTurnId = reviewTurnId;
                                    const clickKey = currentReviewKey;
                                    setReviewReverting(true);
                                    void executeTurnFileRevert({
                                      sessionKey: snapshot.sessionKey,
                                      turnId: targetTurnId,
                                      path: capturedItem.path,
                                      folderId: capturedItem.folderId,
                                      relPath: capturedItem.relPath,
                                      onReverted: () => onTurnFilesReverted?.(),
                                      onNotify
                                    })
                                      .then((res) => {
                                        if (currentReviewKeyRef.current === clickKey && (!res || res.revertedPaths.length === 0)) {
                                          void loadReviewDiff(capturedItem, capturedTurnId);
                                        }
                                      })
                                      .finally(() => setReviewReverting(false));
                                  }}
                                >
                                  <UndoIcon size={12} />{" "}
                                  {reviewReverting
                                    ? uiText("撤销中…")
                                    : isMultiTurnSessionRevert
                                      ? uiText("撤销最近一轮")
                                      : uiText("撤销")}
                                </button>
                              );
                            })()
                          ) : null}
                        </div>
                      </div>

                      {reviewLoading ? (
                        <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在生成 Diff…")}</div>
                      ) : reviewExternalBlocked && selectedReviewItem ? (
                        <ExternalBoundaryNotice
                          filePath={selectedReviewItem.path}
                          project={project}
                          onManageProject={onManageProject}
                        />
                      ) : reviewError ? (
                        <div class="turn-error-box" style={{ margin: "12px" }}>{reviewError}</div>
                      ) : activeReviewDiff ? (
                        <DiffPreview
                          diff={activeReviewDiff}
                          note={activeReviewDiff.note ? serverText(activeReviewDiff.note) : undefined}
                          emptyMessage={uiText("前后文件内容无文本差异。")}
                        />
                      ) : null}
                    </>
                  ) : null}
                </div>
              )
            ) : (
              <div class="wb-tree-scroll">
                {gitLoading && gitFolders.length === 0 ? (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在检查 Git 状态…")}</div>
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
                          <span class="wb-empty-tag">{uiText("非 Git 仓库")}</span>
                        )}
                      </div>

                      {gf.isGitRepo && gf.changes.length === 0 ? (
                        <div class="wb-empty-note" style={{ padding: "6px 12px 12px" }}>{uiText("工作区干净")}</div>
                      ) : null}

                      {gf.changes.map((chg: GitChangedFile) => (
                        <button
                          key={`${gf.folderId}:${chg.path}`}
                          type="button"
                          class="wb-git-row"
                          onClick={() => void openDiffTab(gf.folderId, chg.path)}
                          data-tooltip={uiText("查看 {0} 的 Diff", chg.path)}
                        >
                          <span class={`git-badge st-${chg.status[0] || "M"}`}>{chg.status}</span>
                          <span class="wb-git-path">{chg.path}</span>
                        </button>
                      ))}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        ) : null}

        {activeTab.kind === "file" ? (
          <div class="wb-preview-view">
            <div class="wb-preview-bar">
              <span class="wb-preview-path" data-tooltip={absoluteImagePath ?? activeTab.relPath}>
                {activeFile ? `${activeFile.folderName} / ${activeFile.relPath}` : activeTab.relPath}
                {activeTab.line ? ` · ${uiText("第 {0} 行", activeTab.line)}` : ""}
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
                    {mdSourceMode[activeTab.id] ? uiText("渲染预览") : uiText("查看源码")}
                  </button>
                ) : null}
                {activeFile?.kind === "html" ? (
                  <>
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      onClick={() =>
                        setHtmlSourceMode((prev) => ({ ...prev, [activeTab.id]: !prev[activeTab.id] }))
                      }
                    >
                      {activeHtmlSource ? uiText("渲染预览") : uiText("查看源码")}
                    </button>
                    {!activeHtmlSource && activeHtmlUrl ? (
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        aria-label={uiText("刷新页面预览")}
                        data-tooltip={uiText("刷新页面预览")}
                        onClick={() =>
                          setHtmlPreviewRev((prev) => ({ ...prev, [activeTab.id]: (prev[activeTab.id] ?? 0) + 1 }))
                        }
                      >
                        <RefreshIcon size={12} />
                      </button>
                    ) : null}
                    {activeHtmlUrl ? (
                      <a
                        class="btn-ghost-sm"
                        href={activeHtmlFrameSrc}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLinkIcon size={12} /> <span>{uiText("在浏览器中打开")}</span>
                      </a>
                    ) : (
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        onClick={() => {
                          void ensureHtmlPreviewUrl(activeTab.id, activeFile.folderId, activeFile.relPath).then((url) => {
                            if (url) window.open(url, "_blank", "noopener,noreferrer");
                          });
                        }}
                      >
                        <ExternalLinkIcon size={12} /> <span>{uiText("在浏览器中打开")}</span>
                      </button>
                    )}
                  </>
                ) : null}
                {copyableFileValue !== undefined ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(copyableFileValue).then(() => {
                        setCopiedId(activeTab.id);
                        setTimeout(() => setCopiedId(current => current === activeTab.id ? "" : current), 1500);
                      }).catch(() => { /* Clipboard access is optional. */ });
                    }}
                  >
                    <CopyIcon size={12} /> {copiedId === activeTab.id ? uiText("已复制") : uiText(absoluteImagePath ? "复制完整路径" : "复制")}
                  </button>
                ) : null}
              </div>
            </div>

            {loadingTab[activeTab.id] ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在读取文件内容…")}</div>
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeFile?.kind === "html" && !activeHtmlSource ? (
              <div class="wb-html-preview-stage">
                {activeHtmlError ? (
                  <div class="turn-error-box" style={{ margin: "12px" }}>{activeHtmlError}</div>
                ) : activeHtmlFrameSrc ? (
                  <iframe
                    key={`${activeTab.id}:${activeHtmlRev}`}
                    class="wb-html-iframe"
                    src={activeHtmlFrameSrc}
                    sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox"
                    referrerPolicy="no-referrer"
                    title={activeFile.name}
                  />
                ) : (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在准备安全沙箱预览…")}</div>
                )}
              </div>
            ) : activeFile ? (
              <FilePreview
                file={activeFile}
                sourceMode={activeFile.kind === "html" ? true : Boolean(mdSourceMode[activeTab.id])}
                line={activeTab.line}
                onPreviewImage={
                  onPreviewImages
                    ? (previewFile) => {
                        if (!previewFile.dataUrl) return;
                        onPreviewImages(
                          [
                            {
                              src: previewFile.dataUrl,
                              alt: previewFile.name,
                              title: previewFile.name,
                              filename: previewFile.name,
                              workspacePath: previewFile.relPath
                            }
                          ],
                          0
                        );
                      }
                    : undefined
                }
              />
            ) : null}
          </div>
        ) : null}

        {activeTab.kind === "diff" ? (
          <div class="wb-preview-view">
            <div class="wb-preview-bar">
              <span class="wb-preview-path" data-tooltip={activeTab.relPath}>
                {activeTab.relPath}
              </span>
              <div class="wb-preview-actions">
                {activeTab.folderId && activeTab.relPath ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openFileTab(activeTab.folderId!, activeTab.relPath!)}
                  >{uiText("打开源文件")}</button>
                ) : null}
                {activeTab.folderId && activeTab.relPath ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openDiffTab(activeTab.folderId!, activeTab.relPath!)}
                  >
                    <RefreshIcon size={12} />{uiText(" 刷新")}</button>
                ) : null}
              </div>
            </div>

            {loadingTab[activeTab.id] ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在生成 Diff…")}</div>
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeDiff ? (
              <DiffPreview diff={activeDiff} />
            ) : null}
          </div>
        ) : null}

        {activeTab.kind === "turn-diff" && activeTab.turnDiff ? (
          <div class="wb-preview-view">
            <div class="wb-preview-bar">
              <span class="wb-preview-path" data-tooltip={activeTurnDiff?.path || activeTab.turnDiff.rawPath}>
                {activeTurnDiff?.path || activeTab.relPath || activeTab.turnDiff.rawPath}
              </span>
              <div class="wb-preview-actions">
                {activeTurnDiff ? (() => {
                  const badge = turnFileStatusBadge(activeTurnDiff.kind, activeTurnDiff.reverted);
                  return <span class={`file-badge ${badge.cls}`}>{uiText(badge.label)}</span>;
                })() : null}
                {activeTurnDiff && !activeTurnDiff.isBinary && !activeTurnDiff.tooLarge ? (
                  <span class="file-totals">
                    <b>+{activeTurnDiff.added}</b> <i>−{activeTurnDiff.removed}</i>
                  </span>
                ) : null}
                {activeTurnDiff?.isGitRepo && activeTab.folderId && activeTab.relPath ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openDiffTab(activeTab.folderId!, activeTab.relPath!)}
                  >
                    <GitBranchIcon size={12} /> {uiText("查看 Git 工作区差异")}
                  </button>
                ) : null}
                {activeTab.folderId && activeTab.relPath && !(activeTurnDiff?.kind === "deleted" && !activeTurnDiff.reverted) ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openFileTab(activeTab.folderId!, activeTab.relPath!)}
                  >
                    {uiText("打开源文件")}
                  </button>
                ) : null}
                {activeTurnDiff?.revertible && !activeTurnDiff.reverted ? (
                  <button
                    type="button"
                    class="btn-ghost-sm wb-revert-btn"
                    disabled={revertingTabId === activeTab.id}
                    onClick={() => {
                      const td = activeTab.turnDiff!;
                      setRevertingTabId(activeTab.id);
                      void executeTurnFileRevert({
                        sessionKey: td.sessionKey,
                        turnId: td.turnId,
                        path: td.rawPath,
                        folderId: td.folderId,
                        relPath: td.relPath,
                        onReverted: () => onTurnFilesReverted?.(),
                        onNotify
                      })
                        .then(() =>
                          fetchTurnFileDiff(
                            td.sessionKey,
                            td.turnId,
                            td.rawPath,
                            td.folderId && td.relPath ? { folderId: td.folderId, relPath: td.relPath } : undefined
                          )
                            .then((nextDiff) => setTurnDiffPreviews((prev) => ({ ...prev, [activeTab.id]: nextDiff })))
                            .catch(() => {})
                        )
                        .finally(() => setRevertingTabId(""));
                    }}
                  >
                    <UndoIcon size={12} /> {revertingTabId === activeTab.id ? uiText("撤销中…") : uiText("撤销此文件")}
                  </button>
                ) : null}
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => void openTurnDiffTab(activeTab.turnDiff!)}
                >
                  <RefreshIcon size={12} /> {uiText("刷新")}
                </button>
              </div>
            </div>

            {loadingTab[activeTab.id] ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在生成 Diff…")}</div>
            ) : tabExternalBlocked[activeTab.id] ? (
              <ExternalBoundaryNotice
                filePath={activeTab.turnDiff.rawPath}
                project={project}
                onManageProject={onManageProject}
              />
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeTurnDiff ? (
              <DiffPreview
                diff={activeTurnDiff}
                note={activeTurnDiff.note ? serverText(activeTurnDiff.note) : undefined}
                emptyMessage={uiText("本轮前后文件内容无文本差异。")}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </aside>
  );
}
