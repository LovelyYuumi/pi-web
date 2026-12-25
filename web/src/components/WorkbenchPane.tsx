import { formatShortcutHint } from "../lib/shortcuts";
import { useDiffComments, type ReviewComment } from "./DiffComments";
import { DiffViewer, readStoredDiffFullContext } from "./diff/DiffViewer";
import { parseDiffLines } from "./diff/diff-parse";
import { serverText, uiText, useLanguage } from "../lib/i18n";
import {
  deriveSessionFileChanges,
  executeTurnFileRevert,
  fileTypeTag,
  formatTurnFileRevertResult,
  getTurnDisplayFileChanges,
  splitDisplayPath,
  summarizeChangeTotals,
  turnFileStatusBadge
} from "../lib/turn-file-ui";
import { TurnFileRevertBadge } from "./TurnFileRevertBadge";
import { SingleFileRevertConfirmation } from "./SingleFileRevertConfirmation";
import { GENERATED_IMAGE_DIRECTORY } from "@shared/generated-images";
import { supportsPiToolGuard } from "@shared/provider-capabilities";
import { toolPath, workspaceFile } from "@shared/workspace-path";
import { createPortal, flushSync, memo } from "preact/compat";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { subagentStatusLabel } from "./SubagentRuns";
import type {
  GitChangedFile,
  GitFileDiffResponse,
  GitFolderStatus,
  RegisteredProject,
  ReviewFinding,
  ReviewFindingStatus,
  SessionSnapshot,
  StructuredReviewResult,
  SubagentRunDetail,
  TurnFileChangeSummary,
  TurnFileDiffResponse,
  TurnRevertResponse,
  WorkspaceFilePreview,
  WorkspaceTreeEntry
} from "@shared/types";
import {
  ApiError,
  cancelSubagentRun,
  createExternalPreviewSession,
  createProjectPreviewSession,
  discardProjectGitFiles,
  fetchExternalFile,
  fetchProjectFile,
  fetchProjectFileSlice,
  fetchProjectGit,
  fetchProjectGitDiff,
  fetchProjectStructuredReview,
  fetchProjectTree,
  findProjectFiles,
  fetchSessionFileDiff,
  fetchSubagentDetail,
  fetchTurnFileDiff,
  messageSubagentRun,
  openFileInExternalEditor,
  pollExternalFile,
  pollProjectFile,
  revealExternalFile,
  revealProjectEntry,
  saveExternalFile,
  saveProjectFile,
  searchProjectFileIndex,
  stageProjectGitFiles,
  stageProjectGitHunk,
  unstageProjectGitFiles,
  unstageProjectGitHunk,
  updateProjectReviewFindingStatus
} from "../lib/api";
import { revealMenuLabel, useAvailableEditors, useFileManagerKind } from "../lib/platform";
import { SafeMarkdown } from "../lib/markdown";
import { renderSyntaxLine } from "../lib/syntax";
import type { LightboxImageItem } from "../lib/image-lightbox";
import {
  captureHistoricalTurn,
  getSessionWorkbenchTabs,
  migrateSessionWorkbenchState,
  resolveHistoricalTurn,
  resolveSessionWorkbenchKey,
  saveSessionWorkbenchTabs,
  type HistoricalTurnTarget
} from "../lib/session-workbench-state";
import { WorkbenchPagePreview } from "./WorkbenchPagePreview";
import { BgProcessBar } from "./BgProcessBar";
import { ActionMenu } from "./ActionMenu";
import { Select } from "./Select";
import { WorkbenchFileRow } from "./WorkbenchFileRow";
import { GitBranchCompareView } from "./git/GitBranchCompareView";
import { GitControlBar } from "./git/GitControlBar";
import { GitCommitModal } from "./git/GitCommitModal";
import { GitDeliveryModal } from "./git/GitDeliveryModal";
import { GitLogView } from "./git/GitLogView";
import { buildSingleFindingPrompt, GitReviewCiBar } from "./git/GitReviewCiBar";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileCodeIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GlobeIcon,
  MaximizePaneIcon,
  OverviewIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  RestorePaneIcon,
  SearchIcon,
  SidebarIcon,
  ShieldIcon,
  FolderTreeIcon,
  StarIcon,
  StopIcon,
  TargetIcon,
  TerminalIcon,
  UndoIcon,
  UsersIcon
} from "./Icons";

export interface TurnDiffTabTarget extends HistoricalTurnTarget {
  sessionKey: string;
  rawPath: string;
  folderId?: string;
  relPath?: string;
  external?: boolean;
}

export type WorkbenchOpenRequest =
  | { type: "file" | "diff"; projectId: string; folderId: string; relPath: string; line?: number; seq: number }
  | { type: "external-file"; absPath: string; line?: number; seq: number }
  | { type: "subagent"; runId: string; role: string; task: string; seq: number }
  | ({ type: "turn-diff"; projectId: string; seq: number } & TurnDiffTabTarget)
  | { type: "review"; projectId: string; sessionKey: string; turnTarget: HistoricalTurnTarget | null; focusPath?: string; seq: number }
  | { type: "page"; url: string; label: string; seq: number }
  | { type: "tasks"; boardId?: string; seq: number }
  | { type: "preview"; url?: string; seq: number }
  | { type: "overview" | "terminal" | "changes" | "files"; seq: number };

export interface WorkbenchTab {
  id: string;
  kind: "overview" | "files" | "changes" | "terminal" | "tasks" | "preview" | "launcher" | "file" | "external-file" | "diff" | "turn-diff" | "page" | "subagent";
  label: string;
  folderId?: string;
  relPath?: string;
  absPath?: string;
  runId?: string;
  subagentRole?: string;
  subagentTask?: string;
  turnDiff?: TurnDiffTabTarget;
  line?: number;
  url?: string;
}

const UNVERIFIED_TURN = "无法确认此历史轮次，请从当前分支重新打开审查。";

function isCurrentTurnDiffTarget(snapshot: SessionSnapshot, target: TurnDiffTabTarget): boolean {
  return target.sessionKey === snapshot.sessionKey && Boolean(resolveHistoricalTurn(snapshot.turns, target));
}

type FileTabTarget =
  | { kind: "project"; projectId: string; folderId: string; relPath: string }
  | { kind: "external"; absPath: string };

function getTabFileTarget(tab: WorkbenchTab | undefined, projectId?: string): FileTabTarget | null {
  if (!tab) return null;
  if (tab.kind === "external-file" && tab.absPath) {
    return { kind: "external", absPath: tab.absPath };
  }
  if (tab.kind === "file" && projectId && tab.folderId && tab.relPath) {
    return { kind: "project", projectId, folderId: tab.folderId, relPath: tab.relPath };
  }
  return null;
}

interface WorkbenchPaneProps {
  visible: boolean;
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  onError: (message: string) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  openRequest: WorkbenchOpenRequest | null;
  onRequestHandled: (seq: number) => void;
  workspaceRefreshSeq?: number;
  gitRefreshSeq?: number;
  taskBoardRefreshSeq?: number;
  subagentUpdateSeq?: number;
  cancellingSubagentId?: string | null;
  onCancelSubagent?: (runId: string) => void;
  onTurnFilesReverted?: () => void;
  terminalDockMode: "pinned" | "unpinned";
  terminalActive: boolean;
  onPinTerminal: () => void;
  onTerminalTabActiveChange: (active: boolean) => void;
  onTerminalSlotRectChange: (rect: { left: number; top: number; width: number; height: number } | null) => void;
  onManageProject?: (project: RegisteredProject) => void;
  onNewSessionInFolder: (projectId: string, folderId: string) => void;
  onAddToChat?: (referenceText: string, onApplied?: () => void) => void;
  onRunReview?: (command: string) => void;
  onRunTaskPrompt?: (prompt: string) => Promise<void> | void;
  onRelayTaskInNewSession?: (opts: {
    boardId: string;
    nodeId: string;
    title: string;
    prompt: string;
    folderId: string;
  }) => Promise<void> | void;
  reviewDisabled?: boolean;
  maximized?: boolean;
  canMaximize?: boolean;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onToggleMaximize?: () => void;
  onClosePane: () => void;
  onDirtyStateChange?: (dirty: boolean) => void;
  onActiveTabChange?: (state: { kind: WorkbenchTab["kind"]; folderId?: string; relPath?: string; absPath?: string }) => void;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
}

type BuiltinTabKind = "overview" | "files" | "changes" | "terminal" | "tasks" | "preview" | "launcher";

const BUILTIN_TABS: Record<BuiltinTabKind, WorkbenchTab> = {
  overview: { id: "overview", kind: "overview", label: "概览" },
  files: { id: "files", kind: "files", label: "打开文件" },
  changes: { id: "changes", kind: "changes", label: "变更" },
  terminal: { id: "terminal", kind: "terminal", label: "终端" },
  tasks: { id: "tasks", kind: "tasks", label: "任务" },
  preview: { id: "preview", kind: "preview", label: "预览" },
  launcher: { id: "launcher", kind: "launcher", label: "新标签页" }
};

const SHOW_HIDDEN_STORAGE_KEY = "pi-web-wb-show-hidden";
const TREE_RAIL_OPEN_KEY = "pi-studio-wb-tree-open";
const TREE_RAIL_WIDTH_KEY = "pi-studio-wb-tree-width";
const TREE_RAIL_MIN_W = 156;
const TREE_RAIL_MAX_W = 400;
const TREE_RAIL_DEFAULT_W = 204;
const WB_NARROW_THRESHOLD = 320;
const WB_FILE_PREVIEW_MIN_W = 160;

function readStoredTreeRailOpen(): boolean {
  try {
    const raw = localStorage.getItem(TREE_RAIL_OPEN_KEY);
    if (raw === "0") return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

function readStoredTreeRailWidth(): number {
  try {
    const raw = Number(localStorage.getItem(TREE_RAIL_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= TREE_RAIL_MIN_W && raw <= TREE_RAIL_MAX_W) return Math.round(raw);
  } catch {
    // ignore storage errors
  }
  return TREE_RAIL_DEFAULT_W;
}

function readStoredShowHidden(): boolean {
  try {
    const raw = localStorage.getItem(SHOW_HIDDEN_STORAGE_KEY);
    if (raw === "0") return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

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

const SOURCE_CHUNK_LINES = 64;

function SourceLines({ file, line }: { file: WorkspaceFilePreview; line?: number }) {
  const viewer = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => (file.content ?? "").split("\n"), [file.content]);
  const chunks = useMemo(() => {
    const result: string[][] = [];
    for (let i = 0; i < lines.length; i += SOURCE_CHUNK_LINES) result.push(lines.slice(i, i + SOURCE_CHUNK_LINES));
    return result;
  }, [lines]);
  const wrap = file.kind === "markdown";
  const defer = !wrap && chunks.length > 6 && typeof IntersectionObserver !== "undefined";
  const [visible, setVisible] = useState(() => new Set([0]));
  const [expandAll, setExpandAll] = useState(false);
  useEffect(() => {
    setVisible(new Set([0]));
    setExpandAll(false);
  }, [file.folderId, file.absPath, file.relPath]);
  useEffect(() => {
    const el = viewer.current;
    if (!el || !defer || expandAll) return;
    const observer = new IntersectionObserver(changes => {
      setVisible(before => {
        const next = new Set(before);
        const selection = window.getSelection();
        for (const entry of changes) {
          const index = Number((entry.target as HTMLElement).dataset.chunk);
          if (selection?.rangeCount && !selection.isCollapsed && selection.containsNode(entry.target, true)) continue;
          if (entry.isIntersecting) next.add(index);
          else next.delete(index);
        }
        return next.size === before.size && [...next].every(id => before.has(id)) ? before : next;
      });
    }, { root: el.closest(".wb-preview-scroll"), rootMargin: "320px 0px" });
    for (const node of el.children) observer.observe(node);
    const revealAll = () => flushSync(() => setExpandAll(true));
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() === "f") revealAll();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("beforeprint", revealAll);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("beforeprint", revealAll);
    };
  }, [chunks, defer, expandAll]);
  useEffect(() => {
    target.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [file, line]);
  return <div ref={viewer} class={wrap ? "wb-code-viewer is-wrap" : "wb-code-viewer"} role="region" aria-label={file.name} data-line-count={lines.length}>
    {chunks.map((chunk, index) => {
      const first = index * SOURCE_CHUNK_LINES + 1;
      const detailed = !defer || expandAll || visible.has(index) || (line !== undefined && line >= first && line < first + chunk.length);
      return <div key={first} data-chunk={index}>{detailed ? chunk.map((text, offset) => {
        const number = first + offset;
        return <div key={number} ref={line === number ? target : undefined} class={line === number ? "wb-code-line is-reference-line" : "wb-code-line"}>
          <span class="wb-line-no">{number}</span><span class="wb-line-code">{renderSyntaxLine(text, file.language)}</span>
        </div>;
      }) : <div class="wb-code-line wb-source-plain">
        <span class="wb-line-no" aria-hidden="true">{chunk.map((_, n) => first + n).join("\n")}</span>
        <span class="wb-line-code">{chunk.map(l => (l === "" ? "\u00A0" : l)).join("\n")}</span>
      </div>}</div>;
    })}
  </div>;
}

const FilePreview = memo(function FilePreview({
  file,
  sourceMode,
  projectId,
  line,
  onPreviewImages
}: {
  file: WorkspaceFilePreview;
  sourceMode: boolean;
  projectId?: string;
  line?: number;
  onPreviewImages?: WorkbenchPaneProps["onPreviewImages"];
}) {
  useLanguage();
  return (
    <div class="wb-preview-scroll">
      {file.truncated ? (
        <div class="wb-truncation-note">{uiText("文件较大（")}{formatBytes(file.size)}{uiText("），仅预览前 512 KB。")}</div>
      ) : null}

      {file.kind === "binary" ? (
        <div class="wb-empty-note" style={{ padding: "20px" }}>{uiText("二进制或超大文件（")}{formatBytes(file.size)}{uiText("），无法在文本工作台预览。")}</div>
      ) : file.kind === "image" && file.dataUrl ? (
        <div class="wb-image-stage">
          {onPreviewImages ? (
            <button
              type="button"
              class="wb-image-preview-btn"
              onClick={() => onPreviewImages([{
                src: file.dataUrl!, alt: file.name, title: file.name,
                filename: file.name, workspacePath: file.relPath
              }], 0)}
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
          <SafeMarkdown
            text={file.content || ""}
            imageSource={projectId && !file.external ? { projectId, folderId: file.folderId, relPath: file.relPath } : undefined}
          />
        </div>
      ) : (
        <SourceLines key={`${file.folderId ?? "ext"}:${file.absPath ?? file.relPath}`} file={file} line={line} />
      )}
    </div>
  );
});

const EditorLineNumbers = memo(function EditorLineNumbers({
  lineCount, gutter
}: { lineCount: number; gutter: { current: HTMLDivElement | null } }) {
  return (
    <div ref={gutter} class="wb-editor-gutter" aria-hidden="true">
      {Array.from({ length: lineCount }, (_, i) => (
        <div key={i} class="wb-editor-gutter-line">{i + 1}</div>
      ))}
    </div>
  );
});

const FileSourceEditor = memo(function FileSourceEditor({
  fileName,
  value,
  focusLine,
  wrapLines = false,
  disabled,
  isDirty,
  onChange,
  onSave,
  onCancel
}: {
  fileName: string;
  value: string;
  focusLine?: number;
  wrapLines?: boolean;
  disabled?: boolean;
  isDirty: boolean;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  useLanguage();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (focusLine && focusLine > 1) {
      const lines = value.split("\n");
      const targetLine = Math.min(focusLine, lines.length);
      let charOffset = 0;
      for (let i = 0; i < targetLine - 1; i++) {
        charOffset += lines[i]!.length + 1;
      }
      el.setSelectionRange(charOffset, charOffset);
      const computedLine = Number.parseFloat(getComputedStyle(el).lineHeight || "20") || 20;
      el.scrollTop = Math.max(0, (targetLine - 4) * computedLine);
      if (gutterRef.current) gutterRef.current.scrollTop = el.scrollTop;
    }
  }, [focusLine]);

  const lineCount = useMemo(() => {
    let count = 1;
    for (let newline = value.indexOf("\n"); newline !== -1; newline = value.indexOf("\n", newline + 1)) {
      count++;
    }
    return count;
  }, [value]);

  const syncGutter = () => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  return (
    <div class="wb-editor-wrap">
      {!wrapLines ? <EditorLineNumbers lineCount={lineCount} gutter={gutterRef} /> : null}
      <textarea
        ref={textareaRef}
        class={wrapLines ? "wb-code-editor is-wrap" : "wb-code-editor"}
        aria-label={uiText("编辑 {0}", fileName)}
        value={value}
        spellcheck={false}
        disabled={disabled}
        onScroll={syncGutter}
        onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (isDirty && !disabled) onSave();
            return;
          }
          if (e.key === "Escape" && !e.isComposing && !isDirty && !disabled) {
            e.preventDefault();
            onCancel();
            return;
          }
          if (e.key === "Tab" && !e.shiftKey) {
            const el = e.currentTarget;
            e.preventDefault();
            const start = el.selectionStart ?? 0;
            const end = el.selectionEnd ?? start;
            const next = `${el.value.slice(0, start)}  ${el.value.slice(end)}`;
            onChange(next);
            requestAnimationFrame(() => {
              el.setSelectionRange(start + 2, start + 2);
            });
          }
        }}
      />
    </div>
  );
});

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
  onManageProject,
  onOpenExternal
}: {
  filePath: string;
  project?: RegisteredProject;
  onManageProject?: (project: RegisteredProject) => void;
  onOpenExternal?: () => void;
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
        {uiText("Pi Studio 仅对项目授权目录内的文件采集变更 Diff；但你可以直接在工作台标签页预览或编辑项目外文本、Markdown 与 HTML 文件。")}
      </p>
      <div class="wb-external-actions">
        {onOpenExternal ? (
          <button type="button" class="btn-primary btn-xs wb-external-action" onClick={onOpenExternal}>
            <ExternalLinkIcon size={13} />
            <span>{uiText("在标签页打开 / 编辑")}</span>
          </button>
        ) : null}
        {project && onManageProject ? (
          <button
            type="button"
            class="btn-secondary wb-external-action"
            onClick={() => onManageProject(project)}
          >
            <FolderPlusIcon size={13} />
            <span>{uiText("管理项目目录")}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function WorkbenchPane({
  visible,
  project,
  snapshot,
  onError,
  onNotify,
  openRequest,
  onRequestHandled,
  workspaceRefreshSeq = 0,
  gitRefreshSeq = 0,
  taskBoardRefreshSeq = 0,
  subagentUpdateSeq = 0,
  cancellingSubagentId,
  onCancelSubagent,
  onTurnFilesReverted,
  terminalDockMode,
  terminalActive,
  onPinTerminal,
  onTerminalTabActiveChange,
  onTerminalSlotRectChange,
  onManageProject,
  onNewSessionInFolder,
  onAddToChat,
  onRunReview,
  onRunTaskPrompt,
  onRelayTaskInNewSession,
  reviewDisabled = false,
  maximized = false,
  canMaximize = false,
  sidebarOpen = false,
  onToggleSidebar,
  onToggleMaximize,
  onClosePane,
  onDirtyStateChange,
  onActiveTabChange,
  onPreviewImages
}: WorkbenchPaneProps) {
  const latestSnapshot = useRef(snapshot);
  latestSnapshot.current = snapshot;
  const review = useDiffComments(snapshot.sessionKey);
  const verifyComments = async (notes: ReviewComment[]) => {
    const result = new Map<string, "changed" | "unavailable">();
    const sources = new Map<string, ReviewComment[]>();
    for (const note of notes) {
      const key = JSON.stringify([note.path, note.source]);
      const group = sources.get(key);
      if (group) group.push(note);
      else sources.set(key, [note]);
    }
    for (const group of sources.values()) {
      const { path, source } = group[0]!;
      if (source.startsWith("compare:") || source.startsWith("commit:")) {
        continue;
      }
      const target = project && workspaceFile(project, snapshot.cwd, path);
      const hint = target ? { folderId: target.folder.folderId, relPath: target.relPath } : undefined;
      const needsFullContext = group.some((note) => !note.code.startsWith("+") && !note.code.startsWith("-"));
      const diffHint = hint || needsFullContext ? { ...(hint ?? {}), ...(needsFullContext ? { full: true } : {}) } : undefined;
      try {
        const diff = source === "git"
          ? (project && hint ? await fetchProjectGitDiff(project.projectId, hint.folderId, hint.relPath, { full: needsFullContext }) : undefined)
          : source === "session"
            ? await fetchSessionFileDiff(snapshot.sessionKey, path, diffHint)
            : await fetchTurnFileDiff(snapshot.sessionKey, source, path, diffHint);
        if (!diff) throw new Error("missing diff");
        const incomplete = diff.truncated || diff.isBinary || ("tooLarge" in diff && diff.tooLarge);
        for (const note of group) {
          let targetDiffText = diff.diff;
          let targetFingerprint = "fingerprint" in diff ? diff.fingerprint : undefined;
          if ("layers" in diff && Array.isArray(diff.layers) && note.layer) {
            const matchedLayer = diff.layers.find((l) => l.layer === note.layer);
            if (!matchedLayer) {
              result.set(note.id, incomplete ? "unavailable" : "changed");
              continue;
            }
            targetDiffText = matchedLayer.diff;
            targetFingerprint = matchedLayer.fingerprint;
          }
          if (note.fingerprint && targetFingerprint && note.fingerprint !== targetFingerprint) {
            result.set(note.id, "changed");
            continue;
          }
          const rows = targetDiffText.trim() ? parseDiffLines(targetDiffText) : [];
          if (!rows.some(row => (note.side === "old" ? row.oldNo : row.newNo) === note.line && row.text === note.code)) {
            result.set(note.id, incomplete ? "unavailable" : "changed");
          }
        }
      } catch { for (const note of group) result.set(note.id, "unavailable"); }
    }
    return result;
  };
  const sessionWbKey = resolveSessionWorkbenchKey(snapshot);
  const prevSessionWbKeyRef = useRef(sessionWbKey);
  if (prevSessionWbKeyRef.current !== sessionWbKey) {
    migrateSessionWorkbenchState(prevSessionWbKeyRef.current, sessionWbKey);
    prevSessionWbKeyRef.current = sessionWbKey;
  }
  // The parent keys this pane by sessionKey; each mount restores that session's view.
  const initialSavedRef = useRef<ReturnType<typeof getSessionWorkbenchTabs> | null>(null);
  if (initialSavedRef.current === null) {
    initialSavedRef.current = getSessionWorkbenchTabs(sessionWbKey);
  }
  const initialSaved = initialSavedRef.current;

  const initialBuiltinKind: BuiltinTabKind =
    openRequest?.type === "terminal" ||
    openRequest?.type === "changes" ||
    openRequest?.type === "files" ||
    openRequest?.type === "overview" ||
    openRequest?.type === "tasks" ||
    openRequest?.type === "preview"
      ? openRequest.type
      : "files";
  const [preferredTaskBoardId, setPreferredTaskBoardId] = useState<string | undefined>(() =>
    openRequest?.type === "tasks" ? openRequest.boardId : undefined
  );
  const [preferredPreviewUrl, setPreferredPreviewUrl] = useState<string | undefined>(() =>
    openRequest?.type === "preview" ? openRequest.url : undefined
  );
  const [taskBoardModule, setTaskBoardModule] = useState<typeof import("./tasks/TaskBoardPanel") | null>(null);
  const [livePreviewModule, setLivePreviewModule] = useState<typeof import("./preview/LivePreviewPanel") | null>(null);
  const [dynamicTabs, setDynamicTabs] = useState<WorkbenchTab[]>(() =>
    initialSaved?.tabs.length ? initialSaved.tabs : [BUILTIN_TABS[initialBuiltinKind]]
  );
  const [structuredReviews, setStructuredReviews] = useState<Record<string, StructuredReviewResult | null>>({});

  const allAiFindings = useMemo(() => {
    const out: Array<{ folderId: string; finding: ReviewFinding }> = [];
    for (const [fid, rev] of Object.entries(structuredReviews)) {
      if (!rev) continue;
      for (const f of rev.findings) {
        out.push({ folderId: fid, finding: f });
      }
    }
    return out;
  }, [structuredReviews]);

  const handleDispatchReviewPrompt = useCallback(
    (prompt: string, runNow = false) => {
      if (runNow && onRunReview && !reviewDisabled) {
        onRunReview(prompt);
        return;
      }
      onAddToChat?.(prompt);
    },
    [onAddToChat, onRunReview, reviewDisabled]
  );

  const handleUpdateAiFinding = useCallback(
    async (folderId: string, findingId: string, status: ReviewFindingStatus) => {
      if (!project) return;
      try {
        const res = await updateProjectReviewFindingStatus(project.projectId, {
          folderId,
          findingId,
          status
        });
        setStructuredReviews((prev) => ({ ...prev, [folderId]: res.review }));
      } catch (err) {
        onError(err instanceof Error ? err.message : uiText("更新预审状态失败"));
      }
    },
    [project, onError]
  );
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    if (initialSaved?.tabs.length) {
      return initialSaved.tabs.some((t) => t.id === initialSaved.activeTabId)
        ? initialSaved.activeTabId
        : initialSaved.tabs[0]!.id;
    }
    return initialBuiltinKind;
  });
  const openBuiltinTab = useCallback((kind: BuiltinTabKind) => {
    const tab = BUILTIN_TABS[kind];
    setDynamicTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
    setActiveTabId(tab.id);
  }, []);
  const pendingInitialFileReqRef = useRef(openRequest?.type === "file" || openRequest?.type === "external-file");
  const rehydratedTabsRef = useRef<Set<string>>(new Set());
  const terminalSlotRef = useRef<HTMLDivElement>(null);
  const wbPaneRef = useRef<HTMLElement>(null);
  const fileSplitRef = useRef<HTMLDivElement>(null);

  // Collapsible right-side file tree rail state (persisted) + responsive narrow detection
  const [treeRailOpen, setTreeRailOpen] = useState<boolean>(() => readStoredTreeRailOpen());
  const [narrowTreeOpen, setNarrowTreeOpen] = useState(false);
  const [wbNarrow, setWbNarrow] = useState(false);
  const [treeRailWidth, setTreeRailWidth] = useState<number>(() => readStoredTreeRailWidth());
  const [treeScope, setTreeScope] = useState<"all" | "changed">(() => initialSaved?.treeScope ?? "all");
  const [launcherQuery, setLauncherQuery] = useState("");
  const [tabContextMenu, setTabContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const tabContextMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible) setTabContextMenu(null);
  }, [visible]);

  useEffect(() => {
    if (!visible || !tabContextMenu) return;
    const closeMenu = () => setTabContextMenu(null);
    const onPointerDown = (e: PointerEvent) => {
      if (tabContextMenuRef.current && !tabContextMenuRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeMenu();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", closeMenu);
    window.addEventListener("resize", closeMenu);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", closeMenu);
      window.removeEventListener("resize", closeMenu);
    };
  }, [visible, tabContextMenu]);
  const [launcherMatches, setLauncherMatches] = useState<Array<{ folderId: string; folderName: string; relPath: string; name: string }>>([]);
  const [launcherSearching, setLauncherSearching] = useState(false);

  const [wbPaneWidth, setWbPaneWidth] = useState(0);

  useEffect(() => {
    const el = wbPaneRef.current;
    if (!visible || !el || typeof ResizeObserver === "undefined") return;
    const check = (w: number) => {
      if (w <= 0) return;
      const rounded = Math.round(w);
      setWbPaneWidth((prev) => (Math.abs(prev - rounded) >= 2 ? rounded : prev));
      const next = w < WB_NARROW_THRESHOLD;
      setWbNarrow((prev) => (prev === next ? prev : next));
    };
    check(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        check(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!wbNarrow) setNarrowTreeOpen(false);
  }, [wbNarrow]);

  const computeTreeRailMaxWidth = useCallback(
    (containerWidth: number, isNarrow: boolean) => {
      if (!Number.isFinite(containerWidth) || containerWidth <= 0) return TREE_RAIL_MAX_W;
      const roomCap = isNarrow
        ? Math.floor(containerWidth * 0.78)
        : Math.floor(containerWidth - WB_FILE_PREVIEW_MIN_W);
      return Math.max(TREE_RAIL_MIN_W, Math.min(TREE_RAIL_MAX_W, roomCap));
    },
    []
  );

  const effectiveTreeRailMaxWidth = computeTreeRailMaxWidth(wbPaneWidth, wbNarrow);
  const effectiveTreeRailWidth = Math.max(
    TREE_RAIL_MIN_W,
    Math.min(effectiveTreeRailMaxWidth, treeRailWidth)
  );

  const commitTreeRailWidth = useCallback((nextW: number) => {
    const clamped = Math.max(TREE_RAIL_MIN_W, Math.min(TREE_RAIL_MAX_W, Math.round(nextW)));
    setTreeRailWidth(clamped);
    fileSplitRef.current?.style.setProperty("--wb-tree-w", `${clamped}px`);
    try {
      localStorage.setItem(TREE_RAIL_WIDTH_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }, []);

  const [fullDiffContext, setFullDiffContext] = useState<boolean>(readStoredDiffFullContext);
  const fullDiffContextRef = useRef(fullDiffContext);
  fullDiffContextRef.current = fullDiffContext;

  const toggleTreeRail = useCallback(() => {
    if (wbNarrow) {
      setNarrowTreeOpen((prev) => !prev);
      return;
    }
    setTreeRailOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(TREE_RAIL_OPEN_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, [wbNarrow]);

  const startTreeRailResize = useCallback(
    (e: PointerEvent) => {
      e.preventDefault();
      const splitEl = fileSplitRef.current;
      const containerW = splitEl?.getBoundingClientRect().width || wbPaneWidth;
      const maxW = computeTreeRailMaxWidth(containerW, wbNarrow);
      const startX = e.clientX;
      const startW = Math.max(TREE_RAIL_MIN_W, Math.min(maxW, effectiveTreeRailWidth));
      let latestW = startW;
      const onMove = (ev: PointerEvent) => {
        const dx = startX - ev.clientX;
        latestW = Math.max(TREE_RAIL_MIN_W, Math.min(maxW, Math.round(startW + dx)));
        splitEl?.style.setProperty("--wb-tree-w", `${latestW}px`);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        commitTreeRailWidth(latestW);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [wbNarrow, wbPaneWidth, effectiveTreeRailWidth, computeTreeRailMaxWidth, commitTreeRailWidth]
  );

  const handleTreeRailResizerKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        commitTreeRailWidth(Math.min(effectiveTreeRailMaxWidth, effectiveTreeRailWidth + 16));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        commitTreeRailWidth(Math.max(TREE_RAIL_MIN_W, effectiveTreeRailWidth - 16));
      } else if (e.key === "Home") {
        e.preventDefault();
        commitTreeRailWidth(TREE_RAIL_DEFAULT_W);
      }
    },
    [effectiveTreeRailMaxWidth, effectiveTreeRailWidth, commitTreeRailWidth]
  );

  // File tree cache keyed by `${folderId}:${relPath}`
  const [treeCache, setTreeCache] = useState<Record<string, WorkspaceTreeEntry[]>>({});
  const [treeTotals, setTreeTotals] = useState<Record<string, number>>({});
  const treeRevisions = useRef(new Map<string, string>());
  const treeReads = useRef(new Map<string, number>());
  const treeCacheRef = useRef(treeCache);
  treeCacheRef.current = treeCache;
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treeFilter, setTreeFilter] = useState("");
  const [showHidden, setShowHidden] = useState<boolean>(() => readStoredShowHidden());
  const [fileMatches, setFileMatches] = useState<{ key: string; entries: WorkspaceTreeEntry[]; truncated: boolean; error?: string } | null>(null);
  const fileQuery = treeFilter.trim();
  const fileSearchKey = JSON.stringify([project?.projectId, project?.folders.map(f => f.folderId), showHidden, fileQuery]);
  const isFileSplitActive = activeTabId === "files" || activeTabId.startsWith("file:") || activeTabId.startsWith("ext:");
  const treeRailVisible = Boolean(project) && isFileSplitActive && (wbNarrow ? narrowTreeOpen : treeRailOpen);
  useEffect(() => {
    if (!visible || !treeRailVisible || !fileQuery || !project) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const groups = await Promise.all(project.folders.map(f => findProjectFiles(project.projectId, f.folderId, fileQuery, showHidden, controller.signal)));
        if (!controller.signal.aborted) setFileMatches({ key: fileSearchKey, entries: groups.flatMap(g => g.entries), truncated: groups.some(g => g.truncated) });
      } catch (error) {
        if (!controller.signal.aborted) setFileMatches({ key: fileSearchKey, entries: [], truncated: false, error: error instanceof Error ? error.message : uiText("搜索失败") });
      }
    }, 160);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [visible, treeRailVisible, fileSearchKey, workspaceRefreshSeq]);

  useEffect(() => {
    if (!visible || activeTabId !== "launcher" || !project) return;
    const q = launcherQuery.trim();
    if (!q) {
      setLauncherMatches([]);
      setLauncherSearching(false);
      return;
    }
    const controller = new AbortController();
    setLauncherSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await searchProjectFileIndex(project.projectId, q, {
          limit: 12,
          showHidden,
          signal: controller.signal
        });
        if (!controller.signal.aborted) {
          const folderById = new Map(project.folders.map((f) => [f.folderId, f.name]));
          setLauncherMatches(
            res.entries.map((entry) => ({
              folderId: entry.folderId,
              folderName: folderById.get(entry.folderId) || "",
              relPath: entry.relPath,
              name: entry.name
            }))
          );
        }
      } catch {
        if (!controller.signal.aborted) setLauncherMatches([]);
      } finally {
        if (!controller.signal.aborted) setLauncherSearching(false);
      }
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [visible, activeTabId, launcherQuery, project, showHidden]);

  // Git state
  const [gitFolders, setGitFolders] = useState<GitFolderStatus[]>([]);
  useEffect(() => {
    if (!project || gitFolders.length === 0) return;
    const ac = new AbortController();
    for (const gf of gitFolders) {
      if (!gf.isGitRepo) continue;
      void fetchProjectStructuredReview(project.projectId, gf.folderId, ac.signal)
        .then((res) => {
          if (!ac.signal.aborted && res.review) {
            setStructuredReviews((prev) => ({ ...prev, [gf.folderId]: res.review }));
          }
        })
        .catch(() => {});
    }
    return () => ac.abort();
  }, [project?.projectId, gitFolders]);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitOpBusy, setGitOpBusy] = useState(false);
  const [commitFolderId, setCommitFolderId] = useState<string | null>(null);
  const [deliveryFolderId, setDeliveryFolderId] = useState<string | null>(null);
  const [pendingGitDiscard, setPendingGitDiscard] = useState<{
    folderId: string;
    folderName: string;
    file: GitChangedFile;
  } | null>(null);
  const gitRequest = useRef(0);

  // Preview caches keyed by tabId
  const [filePreviews, setFilePreviews] = useState<Record<string, WorkspaceFilePreview>>({});
  const [subagentDetails, setSubagentDetails] = useState<Record<string, SubagentRunDetail>>({});
  const [subagentFollowUpText, setSubagentFollowUpText] = useState("");
  const [subagentFollowUpBusy, setSubagentFollowUpBusy] = useState(false);
  const [diffPreviews, setDiffPreviews] = useState<Record<string, GitFileDiffResponse>>({});
  const [turnDiffPreviews, setTurnDiffPreviews] = useState<Record<string, TurnFileDiffResponse>>({});
  const fileManager = useFileManagerKind();
  const revealLabel = revealMenuLabel(fileManager);
  const [loadingTab, setLoadingTab] = useState<Record<string, boolean>>({});
  const [tabErrors, setTabErrors] = useState<Record<string, string>>({});
  const [tabExternalBlocked, setTabExternalBlocked] = useState<Record<string, boolean>>({});
  const [mdSourceMode, setMdSourceMode] = useState<Record<string, boolean>>(() => initialSaved?.mdSourceMode ?? {});
  const [htmlSourceMode, setHtmlSourceMode] = useState<Record<string, boolean>>(() => initialSaved?.htmlSourceMode ?? {});
  const [htmlPreviewUrls, setHtmlPreviewUrls] = useState<Record<string, string>>({});
  const [htmlPreviewRev, setHtmlPreviewRev] = useState<Record<string, number>>({});
  const [htmlPreviewErrors, setHtmlPreviewErrors] = useState<Record<string, string>>({});
  const [editingTabs, setEditingTabs] = useState<Record<string, boolean>>({});
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});
  const [savingTabs, setSavingTabs] = useState<Record<string, boolean>>({});
  const [editConflicts, setEditConflicts] = useState<Record<string, string>>({});
  const [externalUpdatedTabs, setExternalUpdatedTabs] = useState<Record<string, boolean>>({});
  const [refreshingTab, setRefreshingTab] = useState<Record<string, boolean>>({});
  const [pendingDiscard, setPendingDiscard] = useState<{
    tabId: string;
    action: "refresh" | "cancel" | "close";
  } | null>(null);
  const [revertingTabId, setRevertingTabId] = useState("");
  const [pendingFileRevert, setPendingFileRevert] = useState<{
    key: string;
    path: string;
    run: () => Promise<void>;
  } | null>(null);
  const [copiedId, setCopiedId] = useState("");
  const latestImage = snapshot.turns.at(-1)?.generatedImages?.at(-1);
  const lastTreeImage = useRef(latestImage);
  const projectIdRef = useRef(project?.projectId);
  projectIdRef.current = project?.projectId;
  const filePreviewsRef = useRef(filePreviews);
  filePreviewsRef.current = filePreviews;
  const editingTabsRef = useRef(editingTabs);
  editingTabsRef.current = editingTabs;
  const editDraftsRef = useRef(editDrafts);
  editDraftsRef.current = editDrafts;
  const editReturnViewRef = useRef<Record<string, { mdSource?: boolean; htmlSource?: boolean }>>({});
  const savingTabsRef = useRef<Record<string, boolean>>({});
  const refreshInFlightRef = useRef<Record<string, boolean>>({});

  // Continuous Review state inside the Changes tab
  const sessionChanges = useMemo(
    () => deriveSessionFileChanges(snapshot, project?.folders),
    [snapshot, project?.folders]
  );
  const [changesScope, setChangesScope] = useState<"session" | "git" | "compare" | "log">(() =>
    initialSaved?.changesScope ?? (sessionChanges.length > 0 ? "session" : "git")
  );
  const availableEditors = useAvailableEditors();
  const hasIdea = useMemo(() => availableEditors.some((ed) => ed.id === "idea"), [availableEditors]);
  const [gitWorkstationFolderId, setGitWorkstationFolderId] = useState<string>("");
  const [compareRequest, setCompareRequest] = useState<{ baseRef: string; targetRef: string; seq: number } | null>(null);
  const [gitSubViewRevision, setGitSubViewRevision] = useState(0);
  const [reviewTurn, setReviewTurn] = useState<HistoricalTurnTarget | null>(() => initialSaved?.reviewTurn ?? null);
  const historicalReviewTurn = reviewTurn ? resolveHistoricalTurn(snapshot.turns, reviewTurn) : undefined;
  const [reviewFilesOpen, setReviewFilesOpen] = useState(false);
  const [reviewFileFilter, setReviewFileFilter] = useState("");
  const reviewFilesId = useId();
  const reviewFilesTrigger = useRef<HTMLButtonElement>(null);
  const reviewFilesPanel = useRef<HTMLElement>(null);
  const reviewFilesSearch = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setReviewFilesOpen(false);
  }, [visible, snapshot.sessionKey, changesScope, reviewTurn]);
  useEffect(() => {
    if (reviewFilesOpen) reviewFilesSearch.current?.focus({ preventScroll: true });
    else setReviewFileFilter("");
  }, [reviewFilesOpen]);
  const closeReviewFiles = () => {
    setReviewFilesOpen(false);
    reviewFilesTrigger.current?.focus({ preventScroll: true });
  };
  const [selectedReviewPath, setSelectedReviewPath] = useState<string>(() => initialSaved?.selectedReviewPath ?? "");
  const [reviewDiffEntry, setReviewDiffEntry] = useState<{ key: string; diff: TurnFileDiffResponse } | null>(null);
  const [reviewExternalPreview, setReviewExternalPreview] = useState<{ key: string; path: string; preview: WorkspaceFilePreview } | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewExternalBlocked, setReviewExternalBlocked] = useState(false);
  const [reviewReverting, setReviewReverting] = useState(false);
  const [fileRevertResult, setFileRevertResult] = useState<{ key: string; result: TurnRevertResponse } | null>(null);
  const renderRevertNotice = (key: string) => {
    if (fileRevertResult?.key !== key) return null;
    const { result } = fileRevertResult;
    if (result.revertedPaths.length > 0) return null;
    return <div class="turn-error-box" style={{ margin: "8px 12px", overflowWrap: "anywhere" }}>
      {formatTurnFileRevertResult(result).message}
      {result.conflicts.length > 0 ? ` ${uiText("请先检查当前文件，再决定如何处理。")}` : null}
    </div>;
  };
  const reviewFetchSeqRef = useRef(0);
  const tabRefreshSeqRef = useRef<Record<string, number>>({});

  const reviewList = useMemo<Array<TurnFileChangeSummary & { latestTurnId?: string; turnCount?: number }>>(() => {
    if (reviewTurn) {
      return historicalReviewTurn ? getTurnDisplayFileChanges(historicalReviewTurn, snapshot.cwd, project?.folders) : [];
    }
    return sessionChanges;
  }, [reviewTurn, historicalReviewTurn, snapshot.cwd, project?.folders, sessionChanges]);

  const filteredReviewFiles = useMemo(() => {
    const query = reviewFileFilter.trim().toLowerCase();
    return query ? reviewList.filter(item => item.path.toLowerCase().includes(query)) : reviewList;
  }, [reviewFileFilter, reviewList]);

  const selectedReviewIdx = useMemo(() => {
    if (reviewList.length === 0) return -1;
    const idx = reviewList.findIndex((item) => item.path === selectedReviewPath);
    return idx >= 0 ? idx : 0;
  }, [reviewList, selectedReviewPath]);

  const selectedReviewItem = selectedReviewIdx >= 0 ? reviewList[selectedReviewIdx]! : null;
  const latestReviewFileTurn = selectedReviewItem?.latestTurnId
    ? snapshot.turns.find(turn => turn.id === selectedReviewItem.latestTurnId) : undefined;
  const currentReviewKey = selectedReviewItem
    ? JSON.stringify([snapshot.sessionKey, reviewTurn, selectedReviewItem.path, selectedReviewItem.folderId,
        selectedReviewItem.relPath, latestReviewFileTurn && [captureHistoricalTurn(latestReviewFileTurn), latestReviewFileTurn.startedAt]])
    : "";
  const currentReviewKeyRef = useRef(currentReviewKey);
  currentReviewKeyRef.current = currentReviewKey;
  const activeReviewDiff = reviewDiffEntry && reviewDiffEntry.key === currentReviewKey ? reviewDiffEntry.diff : null;
  const reviewTargetTurnId = reviewTurn?.turnId || activeReviewDiff?.turnId;
  const reviewIdentity = reviewTurn ?? (latestReviewFileTurn?.id === reviewTargetTurnId ? latestReviewFileTurn : undefined);
  const reviewRevertKey = JSON.stringify([currentReviewKey, reviewTargetTurnId ?? selectedReviewItem?.latestTurnId,
    selectedReviewItem?.revision]);
  const reviewTotals = useMemo(() => summarizeChangeTotals(reviewList), [reviewList]);

  const resolvedReviewRef = useMemo(() => {
    if (!project || !selectedReviewItem || selectedReviewItem.external || reviewExternalBlocked) return null;
    if (selectedReviewItem.folderId && selectedReviewItem.relPath) {
      return { folderId: selectedReviewItem.folderId, relPath: selectedReviewItem.relPath };
    }
    const wf = workspaceFile(project, snapshot.cwd, selectedReviewItem.path);
    return wf ? { folderId: wf.folder.folderId, relPath: wf.relPath } : null;
  }, [project, snapshot.cwd, selectedReviewItem, reviewExternalBlocked]);

  const loadReviewDiff = useCallback(
    async (item: TurnFileChangeSummary, target: HistoricalTurnTarget | null, reqKey: string) => {
      if (reqKey !== currentReviewKeyRef.current ||
          (target && !resolveHistoricalTurn(latestSnapshot.current.turns, target))) return;
      const seq = ++reviewFetchSeqRef.current;
      const isCurrent = () => seq === reviewFetchSeqRef.current && reqKey === currentReviewKeyRef.current;
      setReviewError("");
      setReviewExternalBlocked(false);
      setReviewDiffEntry(null);
      setReviewExternalPreview(null);
      if (item.external) {
        setReviewLoading(true);
        try {
          const preview = await fetchExternalFile(item.path);
          if (!isCurrent()) return;
          setReviewExternalPreview({ key: reqKey, path: item.path, preview });
        } catch (err) {
          if (!isCurrent()) return;
          if (err instanceof ApiError && err.status === 403) {
            setReviewExternalBlocked(true);
            setReviewError(serverText(err.message));
          } else {
            setReviewError(err instanceof Error ? serverText(err.message) : uiText("读取项目外文件失败"));
          }
        } finally {
          if (seq === reviewFetchSeqRef.current) {
            setReviewLoading(false);
          }
        }
        return;
      }
      setReviewLoading(true);
      const hint =
        item.folderId && item.relPath
          ? { folderId: item.folderId, relPath: item.relPath, ...(fullDiffContextRef.current ? { full: true } : {}) }
          : fullDiffContextRef.current
            ? { full: true }
            : undefined;
      try {
        const res = target
          ? await fetchTurnFileDiff(snapshot.sessionKey, target.turnId, item.path, hint)
          : await fetchSessionFileDiff(snapshot.sessionKey, item.path, hint);
        if (!isCurrent()) return;
        if (target && res.turnId !== target.turnId) {
          setReviewError(uiText(UNVERIFIED_TURN));
          return;
        }
        setReviewDiffEntry({ key: reqKey, diff: res });
      } catch (err) {
        if (!isCurrent()) return;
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
    if (!visible || activeTabId !== "changes" || changesScope !== "session" || !selectedReviewItem) {
      return;
    }
    void loadReviewDiff(selectedReviewItem, reviewTurn, currentReviewKey);
    return () => { ++reviewFetchSeqRef.current; };
  }, [
    visible, activeTabId,
    changesScope,
    currentReviewKey,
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
    fullDiffContext,
    selectedReviewItem?.revision,
    workspaceRefreshSeq,
    loadReviewDiff
  ]);

  const loadTreeNode = useCallback(async (
    projectId: string,
    folderId: string,
    relPath: string,
    includeHidden = showHidden, append = false
  ) => {
    const key = `${folderId}:${relPath}`;
    const read = (treeReads.current.get(key) ?? 0) + 1;
    treeReads.current.set(key, read);
    const previous = treeCacheRef.current[key] ?? [];
    try {
      const entries = append ? [...previous] : [];
      let total = entries.length;
      let wanted = previous.length;
      let revision = append ? treeRevisions.current.get(key) : undefined;
      let restarted = false;
      do {
        const page = await fetchProjectTree(projectId, folderId, relPath, includeHidden, entries.length, revision);
        if (treeReads.current.get(key) !== read) return;
        if (entries.length && page.offset === 0) {
          // Concurrent changes invalidate offsets. Start with the new first page.
          entries.length = 0;
          if (append) wanted = previous.length + page.entries.length;
          if (restarted) { entries.push(...page.entries); total = page.total ?? entries.length; revision = page.revision; break; }
          restarted = true;
        }
        revision = page.revision;
        entries.push(...page.entries);
        total = page.total ?? entries.length;
        if (!page.entries.length) break;
      } while ((!append || restarted) && entries.length < Math.min(wanted, total));
      if (revision) treeRevisions.current.set(key, revision);
      setTreeCache((prev) => ({ ...prev, [key]: Array.from(new Map(entries.map(e => [e.name, e])).values()) }));
      setTreeTotals((prev) => ({ ...prev, [key]: total }));
    } catch (err) {
      if (treeReads.current.get(key) !== read) return;
      if (err instanceof ApiError && err.status === 404 && relPath !== "") {
        setTreeCache((prev) => {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    }
  }, [showHidden]);

  const refreshLoadedTreeNodes = useCallback((includeHidden = showHidden) => {
    if (!project) return;
    const seen = new Set<string>();
    for (const { folderId } of project.folders) {
      seen.add(`${folderId}:`);
      void loadTreeNode(project.projectId, folderId, "", includeHidden);
    }
    for (const key of Object.keys(treeCacheRef.current)) {
      if (seen.has(key)) continue;
      const colon = key.indexOf(":");
      if (colon > 0) {
        void loadTreeNode(project.projectId, key.slice(0, colon), key.slice(colon + 1), includeHidden);
      }
    }
  }, [project, loadTreeNode, showHidden]);

  const toggleShowHidden = useCallback(() => {
    setShowHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SHOW_HIDDEN_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!project) return;
    setExpandedDirs(prev => ({ ...prev, [`${project.defaultFolderId}:`]: true }));
  }, [project?.projectId, project?.defaultFolderId]);

  // Refresh loaded tree directories automatically when the file tree rail is visible and files mutate.
  const activeFilesChangeCount = sessionChanges.length;
  const lastFilesRefreshKey = useRef("");
  useEffect(() => {
    if (!visible || !project || !treeRailVisible) return;
    const sig = `${project.projectId}:${showHidden}:${workspaceRefreshSeq}:${snapshot.isStreaming ? 1 : 0}:${activeFilesChangeCount}`;
    if (sig === lastFilesRefreshKey.current) return;
    lastFilesRefreshKey.current = sig;
    refreshLoadedTreeNodes(showHidden);
  }, [visible, project, treeRailVisible, workspaceRefreshSeq, snapshot.isStreaming, activeFilesChangeCount, refreshLoadedTreeNodes, showHidden]);

  useEffect(() => {
    if (!visible || !project || !latestImage || latestImage === lastTreeImage.current) return;
    lastTreeImage.current = latestImage;
    const target = workspaceFile(project, snapshot.cwd, latestImage);
    if (!target) return;
    const { folderId } = target.folder;
    void loadTreeNode(project.projectId, folderId, "");
    if (treeCache[`${folderId}:${GENERATED_IMAGE_DIRECTORY}`]) {
      void loadTreeNode(project.projectId, folderId, GENERATED_IMAGE_DIRECTORY);
    }
  }, [visible, project, latestImage, snapshot.cwd, treeCache, loadTreeNode]);

  const worktreeGitFolderId = snapshot.worktree?.folderId;
  const refreshGit = useCallback(async (projectId: string) => {
    const request = ++gitRequest.current;
    setGitLoading(true);
    try {
      const res = await fetchProjectGit(projectId, worktreeGitFolderId);
      if (request === gitRequest.current) setGitFolders(res.folders);
    } catch {
      if (request === gitRequest.current) setGitFolders([]);
    } finally {
      if (request === gitRequest.current) setGitLoading(false);
    }
  }, [worktreeGitFolderId]);

  // Fetch once on entry, then refresh the badge after a turn finishes.
  const lastGitProject = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!visible) return;
    const gitScopeKey = `${project?.projectId ?? ""}:${worktreeGitFolderId ?? ""}`;
    const projectChanged = lastGitProject.current !== gitScopeKey;
    lastGitProject.current = gitScopeKey;
    if (project && (projectChanged || !snapshot.isStreaming)) void refreshGit(project.projectId);
  }, [visible, project?.projectId, worktreeGitFolderId, snapshot.isStreaming, refreshGit]);

  useEffect(() => {
    if (!visible || !project || gitRefreshSeq === 0) return;
    void refreshGit(project.projectId);
  }, [visible, project?.projectId, gitRefreshSeq, refreshGit]);

  const handleGitStageFile = async (folderId: string, relPath: string) => {
    if (!project || gitOpBusy) return;
    setGitOpBusy(true);
    try {
      const res = await stageProjectGitFiles(project.projectId, folderId, [relPath]);
      setGitFolders(res.folders);
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("暂存文件失败"));
    } finally {
      setGitOpBusy(false);
    }
  };

  const handleGitUnstageFile = async (folderId: string, relPath: string) => {
    if (!project || gitOpBusy) return;
    setGitOpBusy(true);
    try {
      const res = await unstageProjectGitFiles(project.projectId, folderId, [relPath]);
      setGitFolders(res.folders);
    } catch (err) {
      onError(err instanceof Error ? serverText(err.message) : uiText("取消暂存失败"));
    } finally {
      setGitOpBusy(false);
    }
  };

  const confirmGitDiscardFile = async () => {
    if (!project || !pendingGitDiscard || gitOpBusy) return;
    const { folderId, file } = pendingGitDiscard;
    setGitOpBusy(true);
    try {
      const res = await discardProjectGitFiles(project.projectId, folderId, [
        {
          path: file.path,
          ...(file.mtimeMs !== undefined ? { mtimeMs: file.mtimeMs } : {}),
          ...(file.size !== undefined ? { size: file.size } : {})
        }
      ]);
      setGitFolders(res.folders);
      setPendingGitDiscard(null);
      onNotify?.(uiText("已放弃更改：{0}", file.path), "info");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        await refreshGit(project.projectId);
        setPendingGitDiscard(null);
      }
      onError(err instanceof Error ? serverText(err.message) : uiText("放弃更改失败"));
    } finally {
      setGitOpBusy(false);
    }
  };

  useEffect(() => {
    if (!pendingGitDiscard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !gitOpBusy) {
        setPendingGitDiscard(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingGitDiscard, gitOpBusy]);

  const activeCommitFolder = useMemo(
    () => (commitFolderId ? gitFolders.find((gf) => gf.folderId === commitFolderId) ?? null : null),
    [commitFolderId, gitFolders]
  );
  const activeDeliveryFolder = useMemo(
    () => (deliveryFolderId ? gitFolders.find((gf) => gf.folderId === deliveryFolderId) ?? null : null),
    [deliveryFolderId, gitFolders]
  );

  const isTabDirty = useCallback((tabId: string): boolean => {
    if (!editingTabsRef.current[tabId]) return false;
    const prev = filePreviewsRef.current[tabId];
    if (!prev) return false;
    const draft = editDraftsRef.current[tabId];
    return draft !== undefined && draft !== (prev.content ?? "");
  }, []);

  const hasAnyDirtyTab = useMemo(
    () =>
      dynamicTabs.some((tab) => {
        if ((tab.kind !== "file" && tab.kind !== "external-file") || !editingTabs[tab.id]) return false;
        const preview = filePreviews[tab.id];
        if (!preview) return false;
        const draft = editDrafts[tab.id];
        return draft !== undefined && draft !== (preview.content ?? "");
      }),
    [dynamicTabs, editingTabs, filePreviews, editDrafts]
  );

  useEffect(() => {
    onDirtyStateChange?.(hasAnyDirtyTab);
  }, [hasAnyDirtyTab, onDirtyStateChange]);

  useEffect(() => {
    return () => {
      onDirtyStateChange?.(false);
    };
  }, [onDirtyStateChange]);

  useEffect(() => {
    if (!hasAnyDirtyTab) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasAnyDirtyTab]);

  const appendDynamicTab = useCallback(
    (prev: WorkbenchTab[], nextTab: WorkbenchTab): WorkbenchTab[] => {
      if (prev.some((t) => t.id === nextTab.id)) return prev;
      if (prev.length < 8) return [...prev, nextTab];
      const evictIdx = prev.findIndex((t) => !isTabDirty(t.id));
      if (evictIdx < 0) return [...prev, nextTab];
      return [...prev.slice(0, evictIdx), ...prev.slice(evictIdx + 1), nextTab];
    },
    [isTabDirty]
  );

  const applyFetchedFilePreview = useCallback((tabId: string, preview: WorkspaceFilePreview) => {
    const prev = filePreviewsRef.current[tabId];
    const isEditing = Boolean(editingTabsRef.current[tabId]);
    const prevContent = prev?.content ?? "";
    const curDraft = editDraftsRef.current[tabId];
    const isDirty = isEditing && curDraft !== undefined && curDraft !== prevContent;

    if (isDirty) {
      if (
        prev &&
        (prev.mtimeMs !== preview.mtimeMs || prev.size !== preview.size || prev.content !== preview.content)
      ) {
        setExternalUpdatedTabs((m) => (m[tabId] ? m : { ...m, [tabId]: true }));
      }
      return;
    }

    setFilePreviews((m) => ({ ...m, [tabId]: preview }));
    setLoadingTab((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
    setTabErrors((m) => (m[tabId] ? { ...m, [tabId]: "" } : m));
    setExternalUpdatedTabs((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
    setEditConflicts((m) => (m[tabId] ? { ...m, [tabId]: "" } : m));
    if (isEditing && preview.content !== undefined && !preview.readOnlyReason) {
      editDraftsRef.current[tabId] = preview.content;
      setEditDrafts((m) => ({ ...m, [tabId]: preview.content! }));
    } else if (isEditing && preview.readOnlyReason) {
      editingTabsRef.current[tabId] = false;
      delete editDraftsRef.current[tabId];
      setEditingTabs((m) => ({ ...m, [tabId]: false }));
      setEditDrafts((m) => {
        if (!(tabId in m)) return m;
        const next = { ...m };
        delete next[tabId];
        return next;
      });
    }
    if (preview.kind === "html") {
      setHtmlPreviewRev((m) => ({ ...m, [tabId]: (m[tabId] ?? 0) + 1 }));
    }
  }, []);

  const refreshFileTab = useCallback(
    async (
      tabId: string,
      target: FileTabTarget,
      opts?: { silent?: boolean; onlyIfChanged?: boolean; discardDraft?: boolean }
    ) => {
      const capturedProjectId = target.kind === "project" ? target.projectId : project?.projectId;
      if (refreshInFlightRef.current[tabId] && opts?.silent) return;
      refreshInFlightRef.current[tabId] = true;
      const reqSeq = (tabRefreshSeqRef.current[tabId] = (tabRefreshSeqRef.current[tabId] ?? 0) + 1);
      if (!opts?.silent) {
        setRefreshingTab((m) => ({ ...m, [tabId]: true }));
      }
      try {
        const current = filePreviewsRef.current[tabId];
        const next =
          opts?.onlyIfChanged && current?.mtimeMs !== undefined && !opts?.discardDraft
            ? target.kind === "external"
              ? await pollExternalFile(target.absPath, current.mtimeMs, current.size)
              : await pollProjectFile(target.projectId, target.folderId, target.relPath, current.mtimeMs, current.size)
            : target.kind === "external"
              ? await fetchExternalFile(target.absPath)
              : await fetchProjectFile(target.projectId, target.folderId, target.relPath);
        if (
          tabRefreshSeqRef.current[tabId] !== reqSeq ||
          (target.kind === "project" && projectIdRef.current !== capturedProjectId) ||
          !next
        ) {
          return;
        }
        if (opts?.discardDraft) {
          editDraftsRef.current[tabId] = next.content ?? "";
          setFilePreviews((m) => ({ ...m, [tabId]: next }));
          setLoadingTab((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
          setTabErrors((m) => (m[tabId] ? { ...m, [tabId]: "" } : m));
          setEditDrafts((m) => ({ ...m, [tabId]: next.content ?? "" }));
          setEditConflicts((m) => ({ ...m, [tabId]: "" }));
          setExternalUpdatedTabs((m) => ({ ...m, [tabId]: false }));
          setPendingDiscard((cur) => (cur?.tabId === tabId ? null : cur));
          if (next.kind === "html") {
            setHtmlPreviewRev((m) => ({ ...m, [tabId]: (m[tabId] ?? 0) + 1 }));
          }
          return;
        }
        applyFetchedFilePreview(tabId, next);
      } catch (err) {
        if (tabRefreshSeqRef.current[tabId] !== reqSeq || (target.kind === "project" && projectIdRef.current !== capturedProjectId)) return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
          if (isTabDirty(tabId)) {
            setEditConflicts((m) => ({
              ...m,
              [tabId]: uiText("磁盘上的原文件已不存在或不可访问，已保留你的未保存修改。")
            }));
          } else {
            editingTabsRef.current[tabId] = false;
            delete editDraftsRef.current[tabId];
            setEditingTabs((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
            setEditDrafts((m) => {
              if (!(tabId in m)) return m;
              const next = { ...m };
              delete next[tabId];
              return next;
            });
            setFilePreviews((m) => {
              if (!(tabId in m)) return m;
              const next = { ...m };
              delete next[tabId];
              return next;
            });
            setTabErrors((m) => ({ ...m, [tabId]: serverText(err.message) }));
          }
        } else if (!opts?.silent) {
          setTabErrors((m) => ({
            ...m,
            [tabId]: err instanceof Error ? err.message : uiText("刷新文件失败")
          }));
        }
      } finally {
        refreshInFlightRef.current[tabId] = false;
        if (tabRefreshSeqRef.current[tabId] === reqSeq) {
          setLoadingTab((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
          if (!opts?.silent) {
            setRefreshingTab((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
          }
        }
      }
    },
    [project?.projectId, applyFetchedFilePreview, isTabDirty]
  );

  const exitEditMode = useCallback(
    (tabId: string, target: FileTabTarget | null) => {
      editingTabsRef.current[tabId] = false;
      delete editDraftsRef.current[tabId];
      setEditingTabs((m) => ({ ...m, [tabId]: false }));
      setEditDrafts((m) => {
        if (!(tabId in m)) return m;
        const next = { ...m };
        delete next[tabId];
        return next;
      });
      const prevView = editReturnViewRef.current[tabId];
      if (prevView) {
        delete editReturnViewRef.current[tabId];
        if (prevView.mdSource !== undefined) {
          setMdSourceMode((m) => ({ ...m, [tabId]: prevView.mdSource! }));
        }
        if (prevView.htmlSource !== undefined) {
          setHtmlSourceMode((m) => ({ ...m, [tabId]: prevView.htmlSource! }));
        }
      }
      setEditConflicts((m) => (m[tabId] ? { ...m, [tabId]: "" } : m));
      setExternalUpdatedTabs((m) => (m[tabId] ? { ...m, [tabId]: false } : m));
      setPendingDiscard((cur) => (cur?.tabId === tabId ? null : cur));
      if (target) {
        void refreshFileTab(tabId, target, {
          silent: true,
          onlyIfChanged: true
        });
      }
    },
    [refreshFileTab]
  );

  const openFileTabByTarget = useCallback(
    async (target: FileTabTarget, line?: number, options?: { edit?: boolean; preserveViewMode?: boolean }) => {
      const capturedProjectId = target.kind === "project" ? target.projectId : project?.projectId;
      const tabId = target.kind === "external" ? `ext:${target.absPath}` : `file:${target.folderId}:${target.relPath}`;
      const pathForName = target.kind === "external" ? target.absPath : target.relPath;
      const label = splitDisplayPath(pathForName).fileName || pathForName;
      const reqSeq = (tabRefreshSeqRef.current[tabId] = (tabRefreshSeqRef.current[tabId] ?? 0) + 1);
      const nextTab: WorkbenchTab =
        target.kind === "external"
          ? { id: tabId, kind: "external-file", label, absPath: target.absPath, relPath: target.absPath, line }
          : { id: tabId, kind: "file", label, folderId: target.folderId, relPath: target.relPath, line };

      setDynamicTabs((prev) => {
        if (prev.some((t) => t.id === tabId)) {
          return prev.map((t) => (t.id === tabId ? { ...t, line } : t));
        }
        // Replace empty "files" placeholder tab in-place so the single tab bar stays clean.
        const placeholderIdx = prev.findIndex((t) => t.id === "files");
        if (placeholderIdx >= 0) {
          const copy = [...prev];
          copy[placeholderIdx] = nextTab;
          return copy;
        }
        return appendDynamicTab(prev, nextTab);
      });
      setNarrowTreeOpen(false);
      if (options?.edit && !(tabId in editReturnViewRef.current)) {
        editReturnViewRef.current[tabId] = { mdSource: false, htmlSource: false };
      }
      if (!options?.preserveViewMode) {
        if ((line || options?.edit) && /\.mdx?$/i.test(pathForName)) setMdSourceMode((prev) => ({ ...prev, [tabId]: true }));
        if ((line || options?.edit) && /\.html?$/i.test(pathForName)) setHtmlSourceMode((prev) => ({ ...prev, [tabId]: true }));
      }
      setActiveTabId(tabId);
      setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
      setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
      try {
        const preview =
          target.kind === "external"
            ? await fetchExternalFile(target.absPath)
            : await fetchProjectFile(target.projectId, target.folderId, target.relPath);
        if (tabRefreshSeqRef.current[tabId] !== reqSeq) {
          return;
        }
        if (target.kind === "project" && projectIdRef.current !== capturedProjectId) {
          rehydratedTabsRef.current.delete(tabId);
          return;
        }
        applyFetchedFilePreview(tabId, preview);
        if (
          options?.edit &&
          (preview.kind === "text" || preview.kind === "markdown" || preview.kind === "html") &&
          !preview.truncated &&
          !preview.readOnlyReason
        ) {
          editingTabsRef.current[tabId] = true;
          if (editDraftsRef.current[tabId] === undefined) {
            editDraftsRef.current[tabId] = preview.content ?? "";
          }
          setEditingTabs((prev) => ({ ...prev, [tabId]: true }));
          setEditDrafts((prev) =>
            prev[tabId] !== undefined ? prev : { ...prev, [tabId]: preview.content ?? "" }
          );
          setEditConflicts((prev) => ({ ...prev, [tabId]: "" }));
        } else if (options?.edit && preview.readOnlyReason) {
          onNotify?.(serverText(preview.readOnlyReason), "warning");
        }
      } catch (err) {
        if (tabRefreshSeqRef.current[tabId] !== reqSeq) {
          return;
        }
        if (target.kind === "project" && projectIdRef.current !== capturedProjectId) {
          rehydratedTabsRef.current.delete(tabId);
          return;
        }
        setTabErrors((prev) => ({
          ...prev,
          [tabId]: err instanceof ApiError ? serverText(err.message) : err instanceof Error ? err.message : uiText("加载文件失败")
        }));
      } finally {
        if (tabRefreshSeqRef.current[tabId] === reqSeq) {
          setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
        }
      }
    },
    [project?.projectId, appendDynamicTab, applyFetchedFilePreview, onNotify]
  );

  const openFileTab = useCallback(
    async (folderId: string, relPath: string, line?: number, options?: { edit?: boolean; preserveViewMode?: boolean }) => {
      if (!project) return;
      await openFileTabByTarget({ kind: "project", projectId: project.projectId, folderId, relPath }, line, options);
    },
    [project, openFileTabByTarget]
  );

  const openExternalFileTab = useCallback(
    async (absPath: string, line?: number, options?: { edit?: boolean; preserveViewMode?: boolean }) => {
      await openFileTabByTarget({ kind: "external", absPath }, line, options);
    },
    [openFileTabByTarget]
  );

  const openSubagentTab = useCallback(
    async (runId: string, role: string, task: string) => {
      const tabId = `subagent:${runId}`;
      const label = `${role} · ${runId.slice(0, 6)}`;
      setDynamicTabs((prev) =>
        appendDynamicTab(prev, {
          id: tabId,
          kind: "subagent",
          label,
          runId,
          subagentRole: role,
          subagentTask: task
        })
      );
      setActiveTabId(tabId);
    },
    [appendDynamicTab]
  );

  const saveActiveFile = useCallback(
    async (tabId: string, target: FileTabTarget, force = false, options?: { exitAfterSave?: boolean }) => {
      if (savingTabsRef.current[tabId]) return;
      const capturedProjectId = target.kind === "project" ? target.projectId : project?.projectId;
      const current = filePreviewsRef.current[tabId];
      const draft = editDraftsRef.current[tabId];
      if (!current || draft === undefined) return;
      const savedDraft = draft;
      savingTabsRef.current[tabId] = true;
      tabRefreshSeqRef.current[tabId] = (tabRefreshSeqRef.current[tabId] ?? 0) + 1;
      setSavingTabs((m) => ({ ...m, [tabId]: true }));
      setEditConflicts((m) => ({ ...m, [tabId]: "" }));
      try {
        const updated =
          target.kind === "external"
            ? await saveExternalFile({
                path: target.absPath,
                content: savedDraft,
                expectedMtimeMs: current.mtimeMs,
                expectedSize: current.size,
                force
              })
            : await saveProjectFile(target.projectId, {
                folderId: target.folderId,
                relPath: target.relPath,
                content: savedDraft,
                expectedMtimeMs: current.mtimeMs,
                expectedSize: current.size,
                force
              });
        tabRefreshSeqRef.current[tabId] = (tabRefreshSeqRef.current[tabId] ?? 0) + 1;
        if (target.kind === "project" && projectIdRef.current !== capturedProjectId) return;
        setFilePreviews((m) => ({ ...m, [tabId]: updated }));
        const noNewerEdits = (editDraftsRef.current[tabId] ?? savedDraft) === savedDraft;
        if (options?.exitAfterSave && noNewerEdits) {
          editingTabsRef.current[tabId] = false;
          delete editDraftsRef.current[tabId];
          setEditingTabs((m) => ({ ...m, [tabId]: false }));
          setEditDrafts((m) => {
            if (!(tabId in m)) return m;
            const next = { ...m };
            delete next[tabId];
            return next;
          });
          const prevView = editReturnViewRef.current[tabId];
          delete editReturnViewRef.current[tabId];
          if (updated.kind === "markdown") {
            setMdSourceMode((m) => ({ ...m, [tabId]: Boolean(prevView?.mdSource) }));
          } else if (updated.kind === "html") {
            setHtmlSourceMode((m) => ({ ...m, [tabId]: Boolean(prevView?.htmlSource) }));
          }
        } else if (noNewerEdits) {
          const synced = updated.content ?? savedDraft;
          editDraftsRef.current[tabId] = synced;
          setEditDrafts((m) => ({ ...m, [tabId]: synced }));
        }
        setExternalUpdatedTabs((m) => ({ ...m, [tabId]: false }));
        setPendingDiscard((cur) => (cur?.tabId === tabId ? null : cur));
        if (updated.kind === "html") {
          setHtmlPreviewRev((m) => ({ ...m, [tabId]: (m[tabId] ?? 0) + 1 }));
        }
        if (capturedProjectId) void refreshGit(capturedProjectId);
        onNotify?.(uiText("已保存 {0}", updated.name), "info");
      } catch (err) {
        if (target.kind === "project" && projectIdRef.current !== capturedProjectId) return;
        if (err instanceof ApiError && err.status === 409) {
          setEditConflicts((m) => ({ ...m, [tabId]: serverText(err.message) }));
        } else {
          onError(err instanceof Error ? err.message : uiText("保存文件失败"));
        }
      } finally {
        savingTabsRef.current[tabId] = false;
        setSavingTabs((m) => ({ ...m, [tabId]: false }));
      }
    },
    [project?.projectId, refreshGit, onNotify, onError]
  );

  const openDiffTab = useCallback(
    async (folderId: string, relPath: string, oldLine?: number) => {
      if (!project) return;
      const tabId = `diff:${folderId}:${relPath}`;
      const baseName = relPath.split("/").pop() || relPath;
      setDynamicTabs((prev) =>
        prev.some(t => t.id === tabId) ? prev.map(t => t.id === tabId ? { ...t, line: oldLine } : t) :
        appendDynamicTab(prev, { id: tabId, kind: "diff" as const, label: `${baseName} (Diff)`, folderId, relPath, line: oldLine })
      );
      setActiveTabId(tabId);
      const reqSeq = (tabRefreshSeqRef.current[tabId] = (tabRefreshSeqRef.current[tabId] ?? 0) + 1);
      setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
      setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
      try {
        const res = await fetchProjectGitDiff(project.projectId, folderId, relPath, {
          full: fullDiffContextRef.current
        });
        if (tabRefreshSeqRef.current[tabId] !== reqSeq) return;
        setDiffPreviews((prev) => ({ ...prev, [tabId]: res }));
      } catch (err) {
        if (tabRefreshSeqRef.current[tabId] !== reqSeq) return;
        setTabErrors((prev) => ({
          ...prev,
          [tabId]: err instanceof Error ? err.message : uiText("加载 Diff 失败")
        }));
      } finally {
        if (tabRefreshSeqRef.current[tabId] === reqSeq) {
          setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
        }
      }
    },
    [project, appendDynamicTab]
  );

  const openTurnDiffTab = (target: TurnDiffTabTarget) => {
    if (!project) return;
    const tabId = `turn-diff:${JSON.stringify([target.sessionKey, target.turnId, target.userEntryId,
      target.assistantLeafEntryId, target.rawPath, target.folderId, target.relPath])}`;
    const baseName = splitDisplayPath(target.relPath || target.rawPath).fileName;
    setDynamicTabs((prev) => appendDynamicTab(prev, {
      id: tabId, kind: "turn-diff", label: `${baseName} (${uiText("变更")})`,
      folderId: target.folderId, relPath: target.relPath, turnDiff: target
    }));
    setActiveTabId(tabId);
  };

  const loadTurnDiffTab = useCallback(async (tabId: string, target: TurnDiffTabTarget) => {
    if (!isCurrentTurnDiffTarget(latestSnapshot.current, target)) return;
    const seq = (tabRefreshSeqRef.current[tabId] = (tabRefreshSeqRef.current[tabId] ?? 0) + 1);
    const isLatest = () => tabRefreshSeqRef.current[tabId] === seq;
    const isCurrent = () => isLatest() && isCurrentTurnDiffTarget(latestSnapshot.current, target);
    setTabErrors((prev) => ({ ...prev, [tabId]: "" }));
    setTabExternalBlocked((prev) => ({ ...prev, [tabId]: Boolean(target.external) }));
    if (target.external) return;
    setLoadingTab((prev) => ({ ...prev, [tabId]: true }));
    setTurnDiffPreviews((prev) => {
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    try {
      const res = await fetchTurnFileDiff(
        target.sessionKey, target.turnId, target.rawPath,
        {
          ...(target.folderId && target.relPath ? { folderId: target.folderId, relPath: target.relPath } : {}),
          ...(fullDiffContextRef.current ? { full: true } : {})
        }
      );
      if (!isCurrent()) return;
      if (res.turnId !== target.turnId) {
        setTabErrors((prev) => ({ ...prev, [tabId]: uiText(UNVERIFIED_TURN) }));
        return;
      }
      setTurnDiffPreviews((prev) => ({ ...prev, [tabId]: res }));
    } catch (err) {
      if (!isCurrent()) return;
      if (isOutsideAuthorizedDirError(err)) {
        setTabExternalBlocked((prev) => ({ ...prev, [tabId]: true }));
      } else {
        setTabErrors((prev) => ({ ...prev, [tabId]: err instanceof Error ? err.message : uiText("加载本轮 Diff 失败") }));
      }
    } finally {
      if (isLatest()) setLoadingTab((prev) => ({ ...prev, [tabId]: false }));
    }
  }, []);

  // Do not accept an in-flight preview after its saved target goes off-branch.
  useEffect(() => {
    for (const { id, turnDiff } of dynamicTabs) {
      if (turnDiff && loadingTab[id] && !isCurrentTurnDiffTarget(snapshot, turnDiff)) {
        tabRefreshSeqRef.current[id] = (tabRefreshSeqRef.current[id] ?? 0) + 1;
        setLoadingTab(prev => ({ ...prev, [id]: false }));
      }
    }
  }, [snapshot.turns, snapshot.sessionKey, dynamicTabs, loadingTab]);

  const handledWorkspaceRefresh = useRef(0);
  // Reconcile manual workspace refreshes once when the pane is visible.
  useEffect(() => {
    if (!visible || !project || handledWorkspaceRefresh.current === workspaceRefreshSeq) return;
    handledWorkspaceRefresh.current = workspaceRefreshSeq;
    void refreshGit(project.projectId);
    for (const key of treeRailVisible ? [] : Object.keys(treeCache)) {
      const colon = key.indexOf(":");
      if (colon > 0) {
        void loadTreeNode(project.projectId, key.slice(0, colon), key.slice(colon + 1));
      }
    }
    for (const tab of dynamicTabs) {
      const target = getTabFileTarget(tab, project.projectId);
      if (target && (filePreviews[tab.id] || tabErrors[tab.id])) {
        void refreshFileTab(tab.id, target, { silent: true });
      } else if (tab.kind === "diff" && tab.folderId && tab.relPath && diffPreviews[tab.id]) {
        const reqSeq = (tabRefreshSeqRef.current[tab.id] = (tabRefreshSeqRef.current[tab.id] ?? 0) + 1);
        void fetchProjectGitDiff(project.projectId, tab.folderId, tab.relPath, { full: fullDiffContextRef.current })
          .then((res) => {
            if (tabRefreshSeqRef.current[tab.id] === reqSeq) {
              setDiffPreviews((prev) => ({ ...prev, [tab.id]: res }));
            }
          })
          .catch(() => {})
          .finally(() => {
            if (tabRefreshSeqRef.current[tab.id] === reqSeq) {
              setLoadingTab((prev) => (prev[tab.id] ? { ...prev, [tab.id]: false } : prev));
            }
          });
      } else if (tab.kind === "turn-diff" && tab.turnDiff && turnDiffPreviews[tab.id]) {
        void loadTurnDiffTab(tab.id, tab.turnDiff);
      }
    }
  }, [visible, workspaceRefreshSeq]);

  // Handle external open requests (e.g. clicking file chip inside chat turns or Cmd+J terminal)
  useEffect(() => {
    if (!openRequest) return;
    onRequestHandled(openRequest.seq);
    if ("projectId" in openRequest && openRequest.projectId !== project?.projectId) return;
    if (openRequest.type === "overview" || openRequest.type === "terminal" || openRequest.type === "changes" || openRequest.type === "files" || openRequest.type === "tasks" || openRequest.type === "preview") {
      if (openRequest.type === "tasks" && openRequest.boardId) {
        setPreferredTaskBoardId(openRequest.boardId);
      }
      if (openRequest.type === "preview" && openRequest.url) {
        setPreferredPreviewUrl(openRequest.url);
      }
      openBuiltinTab(openRequest.type);
      if (openRequest.type === "changes") {
        if (project) void refreshGit(project.projectId);
        if (sessionChanges.length > 0) setChangesScope("session");
      }
      return;
    }
    if (openRequest.type === "review") {
      if (openRequest.sessionKey !== snapshot.sessionKey) return;
      openBuiltinTab("changes");
      setChangesScope("session");
      setReviewTurn(openRequest.turnTarget);
      setSelectedReviewPath(openRequest.focusPath || "");
      if (project) void refreshGit(project.projectId);
      return;
    }
    if (openRequest.type === "page") {
      const { url } = openRequest;
      const tabId = `page:${url}`;
      const label = openRequest.label.trim().slice(0, 120) || new URL(url).hostname;
      const next: WorkbenchTab = { id: tabId, kind: "page", label, url };
      setDynamicTabs((tabs) => appendDynamicTab(tabs, next));
      setActiveTabId(tabId);
    } else if (openRequest.type === "file") {
      void openFileTab(openRequest.folderId, openRequest.relPath, openRequest.line);
    } else if (openRequest.type === "external-file") {
      void openExternalFileTab(openRequest.absPath, openRequest.line);
    } else if (openRequest.type === "subagent") {
      void openSubagentTab(openRequest.runId, openRequest.role, openRequest.task);
    } else if (openRequest.type === "diff") {
      void openDiffTab(openRequest.folderId, openRequest.relPath, openRequest.line);
    } else if (openRequest.type === "turn-diff") {
      if (openRequest.sessionKey !== snapshot.sessionKey) return;
      openTurnDiffTab({
        sessionKey: openRequest.sessionKey,
        turnId: openRequest.turnId,
        userEntryId: openRequest.userEntryId,
        assistantLeafEntryId: openRequest.assistantLeafEntryId,
        rawPath: openRequest.rawPath,
        folderId: openRequest.folderId,
        relPath: openRequest.relPath,
        external: openRequest.external
      });
    }
  }, [openRequest?.seq]);

  // Persist per-session workbench tabs & view mode so switching sessions and coming back
  // restores the exact tabs, active preview, and review sub-tab.
  useEffect(() => {
    saveSessionWorkbenchTabs(sessionWbKey, {
      tabs: dynamicTabs,
      activeTabId,
      mdSourceMode,
      htmlSourceMode,
      changesScope,
      reviewTurn,
      selectedReviewPath,
      treeScope
    });
  }, [
    sessionWbKey,
    dynamicTabs,
    activeTabId,
    mdSourceMode,
    htmlSourceMode,
    changesScope,
    reviewTurn,
    selectedReviewPath,
    treeScope
  ]);

  // Auto-rehydrate the active tab's preview payload when returning to a session with restored tabs.
  useEffect(() => {
    if (!visible) return;
    const tab = dynamicTabs.find((t) => t.id === activeTabId);
    if (!tab) return;
    if (rehydratedTabsRef.current.has(tab.id)) return;
    if (loadingTab[tab.id] || tabErrors[tab.id]) return;
    if (tab.kind === "file" && project && tab.folderId && tab.relPath && !filePreviews[tab.id]) {
      rehydratedTabsRef.current.add(tab.id);
      void openFileTab(tab.folderId, tab.relPath, tab.line, { preserveViewMode: true });
    } else if (tab.kind === "external-file" && tab.absPath && !filePreviews[tab.id]) {
      rehydratedTabsRef.current.add(tab.id);
      void openExternalFileTab(tab.absPath, tab.line, { preserveViewMode: true });
    } else if (tab.kind === "diff" && project && tab.folderId && tab.relPath && !diffPreviews[tab.id]) {
      rehydratedTabsRef.current.add(tab.id);
      void openDiffTab(tab.folderId, tab.relPath, tab.line);
    } else if (tab.kind === "turn-diff" && tab.turnDiff && !turnDiffPreviews[tab.id] && !tabExternalBlocked[tab.id]) {
      void loadTurnDiffTab(tab.id, tab.turnDiff);
    }
  }, [
    visible,
    activeTabId,
    dynamicTabs,
    project,
    filePreviews,
    diffPreviews,
    turnDiffPreviews,
    loadingTab,
    tabErrors,
    tabExternalBlocked,
    openFileTab,
    openExternalFileTab,
    openDiffTab,
    loadTurnDiffTab,
    snapshot.turns,
    snapshot.sessionKey
  ]);

  const closeDynamicTab = (tabId: string, skipDirtyConfirm = false) => {
    if (!skipDirtyConfirm && isTabDirty(tabId)) {
      setActiveTabId(tabId);
      setPendingDiscard({ tabId, action: "close" });
      return;
    }
    editingTabsRef.current[tabId] = false;
    delete editDraftsRef.current[tabId];
    delete editReturnViewRef.current[tabId];
    delete refreshInFlightRef.current[tabId];
    delete tabRefreshSeqRef.current[tabId];
    setDynamicTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (next.length === 0) {
        setActiveTabId("files");
        return [BUILTIN_TABS.files];
      }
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
    for (const setter of [setEditingTabs, setEditDrafts, setSavingTabs, setEditConflicts, setExternalUpdatedTabs, setRefreshingTab] as const) {
      setter((prev: Record<string, any>) => {
        if (!(tabId in prev)) return prev;
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
    }
    setPendingDiscard((cur) => (cur?.tabId === tabId ? null : cur));
  };

  const closeManyDynamicTabs = (tabIds: readonly string[], preferredKeepId?: string) => {
    if (tabIds.length === 0) return;
    const uniqueIds = Array.from(new Set(tabIds));
    const dirtyIds = uniqueIds.filter((id) => isTabDirty(id));
    const cleanIds = uniqueIds.filter((id) => !isTabDirty(id));
    const cleanSet = new Set(cleanIds);

    if (cleanIds.length > 0) {
      for (const tabId of cleanIds) {
        editingTabsRef.current[tabId] = false;
        delete editDraftsRef.current[tabId];
        delete editReturnViewRef.current[tabId];
        delete refreshInFlightRef.current[tabId];
        delete tabRefreshSeqRef.current[tabId];
      }
      setDynamicTabs((prev) => {
        const next = prev.filter((t) => !cleanSet.has(t.id));
        if (next.length === 0) {
          setActiveTabId("files");
          return [BUILTIN_TABS.files];
        }
        if (dirtyIds.length > 0) {
          setActiveTabId(dirtyIds[0]!);
        } else if (cleanSet.has(activeTabId)) {
          const keepTarget =
            (preferredKeepId && next.some((t) => t.id === preferredKeepId) ? preferredKeepId : undefined) ??
            next[next.length - 1]!.id;
          setActiveTabId(keepTarget);
        }
        return next;
      });
      const pruneMap = <T,>(prev: Record<string, T>): Record<string, T> => {
        let changed = false;
        for (const id of cleanIds) {
          if (id in prev) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = { ...prev };
        for (const id of cleanIds) delete next[id];
        return next;
      };
      setHtmlSourceMode(pruneMap);
      setHtmlPreviewUrls(pruneMap);
      setHtmlPreviewRev(pruneMap);
      setHtmlPreviewErrors(pruneMap);
      setTabExternalBlocked(pruneMap);
      setEditingTabs(pruneMap);
      setEditDrafts(pruneMap);
      setSavingTabs(pruneMap);
      setEditConflicts(pruneMap);
      setExternalUpdatedTabs(pruneMap);
      setRefreshingTab(pruneMap);
      setPendingDiscard((cur) => (cur && cleanSet.has(cur.tabId) ? null : cur));
    }

    if (dirtyIds.length > 0) {
      setActiveTabId(dirtyIds[0]!);
      onNotify?.(uiText("有 {0} 个标签含未保存修改，已保留以便确认", dirtyIds.length), "warning");
    }
  };

  // The overview & launcher include tool reads and recorded changes, including Qoder writes.
  const touchedFiles = useMemo(() => {
    if (!project || (activeTabId !== "overview" && activeTabId !== "launcher")) return [];
    const seen = new Map<string, { folderId: string; folderName: string; relPath: string; toolName: string }>();
    const remember = (path: string, toolName: string) => {
      const target = workspaceFile(project, snapshot.cwd, path);
      if (!target?.relPath) return;
      const { folder, relPath } = target;
      const key = `${folder.folderId}:${relPath}`;
      seen.set(key, { folderId: folder.folderId, folderName: folder.name, relPath, toolName });
    };
    for (const turn of snapshot.turns) {
      for (const tc of turn.toolCalls) {
        if (tc.filePath) remember(tc.filePath, tc.toolName);
      }
      for (const change of turn.fileChanges ?? []) {
        remember(change.path, change.source);
      }
    }
    return Array.from(seen.values()).reverse().slice(0, 20);
  }, [project, snapshot.cwd, snapshot.turns, activeTabId]);

  const totalGitChanges = useMemo(
    () => gitFolders.reduce((acc, g) => acc + g.changes.length, 0),
    [gitFolders]
  );

  // Fast O(1) Git & session change lookup for right-side file tree badges and "仅变更" view.
  const { gitStatusByKey, changedDirKeys, changedTreeItems } = useMemo(() => {
    const statusMap = new Map<string, { code: string; tone: "add" | "mod" | "del" }>();
    const dirs = new Set<string>();
    const items: Array<{ folderId: string; folderName: string; relPath: string; name: string; code: string; tone: "add" | "mod" | "del" }> = [];
    const folderNameById = new Map((project?.folders ?? []).map((f) => [f.folderId, f.name]));

    const markAncestors = (folderId: string, relPath: string) => {
      dirs.add(`${folderId}:`);
      let slash = relPath.lastIndexOf("/");
      while (slash > 0) {
        dirs.add(`${folderId}:${relPath.slice(0, slash)}`);
        slash = relPath.lastIndexOf("/", slash - 1);
      }
    };

    for (const gf of gitFolders) {
      for (const chg of gf.changes) {
        const relPath = chg.path.replace(/^\/+/, "");
        const key = `${gf.folderId}:${relPath}`;
        const raw = chg.untracked ? "U" : (chg.status[1] && chg.status[1] !== " " ? chg.status[1] : chg.status[0]) || "M";
        const tone: "add" | "mod" | "del" =
          raw === "U" || raw === "A" || raw === "?" ? "add" : raw === "D" ? "del" : "mod";
        const code = raw === "?" ? "U" : raw;
        if (!statusMap.has(key)) {
          statusMap.set(key, { code, tone });
          markAncestors(gf.folderId, relPath);
          items.push({
            folderId: gf.folderId,
            folderName: gf.folderName || folderNameById.get(gf.folderId) || "",
            relPath,
            name: splitDisplayPath(relPath).fileName || relPath,
            code,
            tone
          });
        }
      }
    }

    if (project) {
      for (const sc of sessionChanges) {
        const target = workspaceFile(project, snapshot.cwd, sc.path);
        if (!target?.relPath) continue;
        const key = `${target.folder.folderId}:${target.relPath}`;
        if (statusMap.has(key)) continue;
        const code = sc.kind === "created" ? "A" : sc.kind === "deleted" ? "D" : "M";
        const tone: "add" | "mod" | "del" = sc.kind === "created" ? "add" : sc.kind === "deleted" ? "del" : "mod";
        statusMap.set(key, { code, tone });
        markAncestors(target.folder.folderId, target.relPath);
        items.push({
          folderId: target.folder.folderId,
          folderName: target.folder.name,
          relPath: target.relPath,
          name: splitDisplayPath(target.relPath).fileName || target.relPath,
          code,
          tone
        });
      }
    }
    return { gitStatusByKey: statusMap, changedDirKeys: dirs, changedTreeItems: items };
  }, [gitFolders, sessionChanges, project, snapshot.cwd]);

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

  const copyPath = useCallback(
    async (value: string, mode: "absolute" | "relative") => {
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(value);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!copied && typeof document !== "undefined") {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.left = "-9999px";
        textarea.style.top = "-9999px";
        document.body.appendChild(textarea);
        textarea.select();
        try {
          copied = document.execCommand("copy");
        } catch {
          copied = false;
        } finally {
          textarea.remove();
        }
      }
      if (copied) {
        onNotify?.(uiText(mode === "absolute" ? "已复制路径" : "已复制相对路径"), "info");
      } else {
        onError(uiText("无法复制到剪贴板，请检查浏览器权限。"));
      }
    },
    [onNotify, onError]
  );

  const addPathToChat = useCallback(
    (folderId: string, relPath: string) => {
      if (!project || !onAddToChat) return;
      const folder = project.folders.find((f) => f.folderId === folderId);
      if (!folder) return;
      const raw =
        folder.path === snapshot.cwd && relPath
          ? relPath
          : relPath
            ? toolPath(folder.path, relPath)
            : folder.path;
      const refText = /\s/.test(raw) ? JSON.stringify(raw) : raw;
      onAddToChat(refText);
    },
    [project, snapshot.cwd, onAddToChat]
  );

  const renderTreeEntries = (folderId: string, relPath: string, depth: number, matches?: WorkspaceTreeEntry[]) => {
    const key = `${folderId}:${relPath}`;
    const entries = matches ?? treeCache[key] ?? [];
    const folderObj = project?.folders.find((f) => f.folderId === folderId);
    return <>{entries.map((entry) => {
      const dirKey = `${folderId}:${entry.relPath}`;
      const isDirOpen = Boolean(expandedDirs[dirKey]);
      const indent = { paddingLeft: `${12 + depth * 14}px` };
      const fullPath = folderObj ? toolPath(folderObj.path, entry.relPath) : entry.relPath;

      if (entry.kind === "dir") {
        const isDot = entry.name.startsWith(".");
        const hasChanges = changedDirKeys.has(dirKey);
        return (
          <div key={entry.name}>
            <WorkbenchFileRow
              name={entry.name}
              kind="dir"
              absolutePath={fullPath}
              relPath={entry.relPath}
              onReveal={() => reveal(folderId, entry.relPath)}
              onCopyPath={copyPath}
              onAddToChat={onAddToChat ? () => addPathToChat(folderId, entry.relPath) : undefined}
            >
              <button
                type="button"
                class={`wb-tree-row ${isDot ? "is-hidden-entry" : ""}`}
                style={indent}
                onClick={() => toggleTreeDir(folderId, entry.relPath)}
                aria-expanded={isDirOpen}
              >
                {isDirOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                <FolderIcon size={13} class="wb-dir-icon" />
                <span class="wb-tree-label">{entry.name}</span>
                {hasChanges ? <span class="wb-tree-git-dot" aria-label={uiText("包含变更")} /> : null}
              </button>
            </WorkbenchFileRow>
            {isDirOpen ? renderTreeEntries(folderId, entry.relPath, depth + 1) : null}
          </div>
        );
      }

      const isActiveFile = activeTabId === `file:${folderId}:${entry.relPath}`;
      const isDot = entry.name.startsWith(".");
      const gitStatus = gitStatusByKey.get(`${folderId}:${entry.relPath}`);
      const rawMention = folderObj?.path === snapshot.cwd && entry.relPath ? entry.relPath : fullPath;
      const chatMention = /\s/.test(rawMention) ? JSON.stringify(rawMention) : rawMention;
      return (
        <WorkbenchFileRow
          key={matches ? entry.relPath : entry.name}
          name={entry.name}
          kind="file"
          absolutePath={fullPath}
          relPath={entry.relPath}
          chatMention={chatMention}
          onReveal={() => reveal(folderId, entry.relPath)}
          onCopyPath={copyPath}
          onAddToChat={onAddToChat ? () => addPathToChat(folderId, entry.relPath) : undefined}
          onEditFile={() => void openFileTab(folderId, entry.relPath, undefined, { edit: true })}
        >
          <button
            type="button"
            class={`wb-tree-row ${isActiveFile ? "active" : ""} ${isDot ? "is-hidden-entry" : ""} ${gitStatus ? `has-git-${gitStatus.tone}` : ""}`}
            style={indent}
            onClick={() => void openFileTab(folderId, entry.relPath)}
            data-tooltip={entry.relPath}
          >
            <span class="wb-tree-spacer" />
            <FileCodeIcon size={13} class="wb-file-icon" />
            <span class="wb-tree-label">{matches ? entry.relPath : entry.name}</span>
            {gitStatus ? (
              <span class={`wb-tree-git-badge is-${gitStatus.tone}`}>{gitStatus.code}</span>
            ) : entry.size !== undefined ? (
              <span class="wb-tree-size">{formatBytes(entry.size)}</span>
            ) : null}
          </button>
        </WorkbenchFileRow>
      );
    })}{!matches && project && entries.length < (treeTotals[key] ?? 0) && (
      <button type="button" class="btn-ghost-sm" onClick={() => void loadTreeNode(project.projectId, folderId, relPath, showHidden, true)}>
        {uiText("加载更多文件（{0}/{1}）", entries.length, treeTotals[key])}
      </button>
    )}</>;
  };

  const openStripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const activeEl = openStripRef.current?.querySelector(".wb-dyn-tab-wrap.active");
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeTabId, dynamicTabs.length]);

  const activeTab =
    dynamicTabs.find((t) => t.id === activeTabId) ||
    dynamicTabs[0] ||
    BUILTIN_TABS.files;

  useEffect(() => {
    if (!visible || activeTab.kind !== "tasks" || taskBoardModule) return;
    let active = true;
    void import("./tasks/TaskBoardPanel").then((mod) => {
      if (active) setTaskBoardModule(mod);
    });
    return () => {
      active = false;
    };
  }, [visible, activeTab.kind, taskBoardModule]);

  useEffect(() => {
    if (!visible || activeTab.kind !== "preview" || livePreviewModule) return;
    let active = true;
    void import("./preview/LivePreviewPanel").then((mod) => {
      if (active) setLivePreviewModule(mod);
    });
    return () => {
      active = false;
    };
  }, [visible, activeTab.kind, livePreviewModule]);

  useEffect(() => {
    if (!visible) return;
    if (pendingInitialFileReqRef.current) {
      if (activeTab.kind !== "file" && activeTab.kind !== "external-file") return;
      pendingInitialFileReqRef.current = false;
    }
    onActiveTabChange?.({
      kind: activeTab.kind,
      folderId: activeTab.folderId,
      relPath: activeTab.relPath,
      absPath: activeTab.absPath
    });
  }, [visible, activeTab.kind, activeTab.folderId, activeTab.relPath, activeTab.absPath, onActiveTabChange]);

  useEffect(() => {
    const isTerm = activeTab.kind === "terminal";
    onTerminalTabActiveChange(isTerm);
    if (!visible || !isTerm || terminalDockMode !== "pinned") {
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
    const raf = requestAnimationFrame(measure);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro && terminalSlotRef.current) ro.observe(terminalSlotRef.current);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [visible, activeTab.kind, terminalDockMode, onTerminalTabActiveChange, onTerminalSlotRectChange]);

  const isFileKindTab = activeTab.kind === "file" || activeTab.kind === "external-file";
  const activeFileTarget = getTabFileTarget(activeTab, project?.projectId);
  const activeFile = isFileKindTab ? filePreviews[activeTab.id] : undefined;
  const activeHtmlSource = activeFile?.kind === "html" && Boolean(htmlSourceMode[activeTab.id]);
  const activeHtmlUrl = activeFile?.kind === "html" ? htmlPreviewUrls[activeTab.id] : undefined;
  const activeHtmlRev = activeFile?.kind === "html" ? htmlPreviewRev[activeTab.id] ?? 0 : 0;
  const activeHtmlFrameSrc = activeHtmlUrl
    ? activeHtmlRev > 0
      ? `${activeHtmlUrl}?_rev=${activeHtmlRev}`
      : activeHtmlUrl
    : undefined;
  const activeHtmlError = activeFile?.kind === "html" ? htmlPreviewErrors[activeTab.id] : undefined;
  const fileFolder = activeFile && !activeFile.external ? project?.folders.find(folder => folder.folderId === activeFile.folderId) : undefined;
  const absoluteImagePath =
    activeFile?.kind === "image"
      ? (activeFile.external ? activeFile.absPath : fileFolder ? toolPath(fileFolder.path, activeFile.relPath) : undefined)
      : undefined;
  const isEditingActiveFile = Boolean(isFileKindTab && editingTabs[activeTab.id] && activeFile);
  const activeEditDraft = isEditingActiveFile ? (editDrafts[activeTab.id] ?? activeFile?.content ?? "") : "";
  const isDirtyActiveFile = Boolean(isEditingActiveFile && activeEditDraft !== (activeFile?.content ?? ""));
  const canEditActiveFile = Boolean(
    activeFile &&
      (activeFile.kind === "text" || activeFile.kind === "markdown" || activeFile.kind === "html") &&
      !activeFile.truncated &&
      !activeFile.readOnlyReason
  );
  const copyableFileValue = absoluteImagePath ?? (isEditingActiveFile ? activeEditDraft : activeFile?.content);
  const activeDiff = activeTab.kind === "diff" ? diffPreviews[activeTab.id] : undefined;
  const activeTurnDiffTarget = activeTab.kind === "turn-diff" && activeTab.turnDiff &&
    isCurrentTurnDiffTarget(snapshot, activeTab.turnDiff) ? activeTab.turnDiff : undefined;
  const activeTurnDiff = activeTurnDiffTarget ? turnDiffPreviews[activeTab.id] : undefined;
  const canRevertReviewFile = Boolean(reviewTargetTurnId && !reviewLoading && activeReviewDiff?.revertible &&
    !activeReviewDiff.reverted && !reviewReverting && !revertingTabId);
  const canRevertTurnFile = Boolean(activeTurnDiff?.revertible && !activeTurnDiff.reverted && !revertingTabId && !reviewReverting);
  const currentFileRevertKey = !visible ? "" :
    activeTab.kind === "changes" && changesScope === "session" && canRevertReviewFile ? reviewRevertKey :
    canRevertTurnFile ? JSON.stringify([activeTab.id, activeTurnDiffTarget, activeTurnDiff?.fingerprint]) : "";
  const currentFileRevertKeyRef = useRef(currentFileRevertKey);
  currentFileRevertKeyRef.current = currentFileRevertKey;
  useEffect(() => {
    setPendingFileRevert(pending => pending?.key === currentFileRevertKey ? pending : null);
  }, [currentFileRevertKey]);
  const renderFileRevertConfirmation = () => pendingFileRevert && pendingFileRevert.key === currentFileRevertKey ? (
    <SingleFileRevertConfirmation key={pendingFileRevert.key} path={pendingFileRevert.path}
      onCancel={() => setPendingFileRevert(null)} onConfirm={() => {
        if (pendingFileRevert.key !== currentFileRevertKeyRef.current) return;
        setPendingFileRevert(null);
        void pendingFileRevert.run();
      }} />
  ) : null;
  const activeSubagentDetail = activeTab.kind === "subagent" && activeTab.runId ? subagentDetails[activeTab.runId] : undefined;
  const activeSessionChangesSig = useMemo(
    () =>
      sessionChanges
        .map((c) => `${c.path}:${c.added}:${c.removed}:${c.revision ?? 0}:${c.reverted ? 1 : 0}`)
        .join("|"),
    [sessionChanges]
  );

  // Keep open Subagent detail tab synced with live subagent updates
  useEffect(() => {
    if (!visible || activeTab.kind !== "subagent" || !activeTab.runId) return;
    let cancelled = false;
    const tabId = activeTab.id;
    setLoadingTab(prev => ({ ...prev, [tabId]: true }));
    void fetchSubagentDetail(snapshot.sessionKey, activeTab.runId)
      .then((res) => {
        if (!cancelled) {
          setTabErrors(prev => ({ ...prev, [tabId]: "" }));
          setSubagentDetails((prev) => ({ ...prev, [activeTab.runId!]: res.run }));
        }
      })
      .catch(err => { if (!cancelled) setTabErrors(prev => ({ ...prev, [tabId]: err instanceof Error ? err.message : uiText("读取子 Agent 运行详情失败") })); })
      .finally(() => { if (!cancelled) setLoadingTab(prev => ({ ...prev, [tabId]: false })); });
    return () => {
      cancelled = true;
    };
  }, [visible, snapshot.sessionKey, activeTab.kind, activeTab.runId, subagentUpdateSeq]);

  const paneWasVisible = useRef(visible);
  // Timely auto-refresh for the open file tab: poll every 3.5s only while visible and focused,
  // plus immediate check on focus/visibility restore.
  useEffect(() => {
    const returning = visible && !paneWasVisible.current;
    paneWasVisible.current = visible;
    if (!visible || !activeFileTarget || loadingTab[activeTab.id]) return;
    const tabId = activeTab.id;
    const poll = () => {
      if (typeof document !== "undefined" && (document.visibilityState === "hidden" || !document.hasFocus())) return;
      void refreshFileTab(tabId, activeFileTarget, { silent: true, onlyIfChanged: true });
    };
    if (returning) poll();
    const timer = window.setInterval(poll, 3500);
    const onFocusOrVisible = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void refreshFileTab(tabId, activeFileTarget, { silent: true, onlyIfChanged: true });
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [visible, activeTab.id, activeTab.kind, activeTab.folderId, activeTab.relPath, activeTab.absPath, project?.projectId, loadingTab[activeTab.id], refreshFileTab]);

  // Trigger an immediate refresh whenever streaming completes or session file changes update.
  const prevStreamingRef = useRef(snapshot.isStreaming);
  const prevChangesSigRef = useRef(activeSessionChangesSig);
  useEffect(() => {
    const settled = prevStreamingRef.current && !snapshot.isStreaming;
    const changesUpdated = prevChangesSigRef.current !== activeSessionChangesSig;
    prevStreamingRef.current = snapshot.isStreaming;
    prevChangesSigRef.current = activeSessionChangesSig;
    if (!visible || (!settled && !changesUpdated)) return;
    if (!activeFileTarget) return;
    void refreshFileTab(activeTab.id, activeFileTarget, {
      silent: true,
      onlyIfChanged: true
    });
  }, [snapshot.isStreaming, activeSessionChangesSig, activeTab.id, project?.projectId, activeTab.kind, activeTab.folderId, activeTab.relPath, activeTab.absPath, refreshFileTab]);

  const ensureHtmlPreviewUrl = useCallback(
    async (tabId: string, target: FileTabTarget): Promise<string | undefined> => {
      if (htmlPreviewUrls[tabId]) return htmlPreviewUrls[tabId];
      try {
        setHtmlPreviewErrors((prev) => (prev[tabId] ? { ...prev, [tabId]: "" } : prev));
        const res =
          target.kind === "external"
            ? await createExternalPreviewSession(target.absPath)
            : await createProjectPreviewSession(target.projectId, target.folderId, target.relPath);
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
    [htmlPreviewUrls]
  );

  useEffect(() => {
    if (!activeFileTarget || !activeFile || activeFile.kind !== "html" || activeHtmlSource || activeHtmlUrl || activeHtmlError) return;
    void ensureHtmlPreviewUrl(activeTab.id, activeFileTarget);
  }, [activeFileTarget, activeTab.id, activeFile, activeHtmlSource, activeHtmlUrl, activeHtmlError, ensureHtmlPreviewUrl]);

  const totalChangesBadge = sessionChanges.length > 0 ? sessionChanges.length : totalGitChanges;

  const renderTreeToggleButton = () =>
    project ? (
      <button
        type="button"
        class={`wb-tree-toggle-btn ${treeRailVisible ? "is-active" : ""}`}
        onClick={toggleTreeRail}
        aria-pressed={treeRailVisible}
        aria-label={treeRailVisible ? uiText("收起文件目录") : uiText("展开文件目录")}
        data-tooltip={treeRailVisible ? uiText("收起文件目录") : uiText("展开文件目录")}
      >
        <FolderTreeIcon size={14} />
      </button>
    ) : null;

  const renderFileTreeRail = () => {
    if (!project || !treeRailVisible) return null;
    const filteredChanged = fileQuery
      ? changedTreeItems.filter((item) => item.relPath.toLowerCase().includes(fileQuery.toLowerCase()))
      : changedTreeItems;

    const resizerHandle = (
      <div
        class={`wb-tree-resizer ${wbNarrow ? "is-overlay-edge" : ""}`}
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={uiText("调整目录树宽度")}
        aria-valuemin={TREE_RAIL_MIN_W}
        aria-valuemax={effectiveTreeRailMaxWidth}
        aria-valuenow={effectiveTreeRailWidth}
        title={uiText("拖动调整目录树宽度（双击恢复默认）")}
        onPointerDown={startTreeRailResize}
        onDblClick={() => commitTreeRailWidth(TREE_RAIL_DEFAULT_W)}
        onKeyDown={handleTreeRailResizerKeyDown}
      />
    );

    return (
      <>
        {wbNarrow ? (
          <div
            class="wb-tree-overlay-scrim"
            aria-hidden="true"
            onClick={() => setNarrowTreeOpen(false)}
          />
        ) : (
          resizerHandle
        )}
        <aside
          class={`wb-tree-rail ${wbNarrow ? "is-overlay" : ""}`}
          aria-label={uiText("工作区文件目录")}
        >
          {wbNarrow ? resizerHandle : null}
          <div class="wb-tree-rail-head">
            <span class="wb-tree-rail-title">
              <FolderIcon size={13} />
              <span>{project.name}</span>
            </span>
            <div class="wb-tree-rail-actions">
              <button
                type="button"
                class={`btn-ghost btn-icon-xs ${showHidden ? "is-active" : ""}`}
                aria-pressed={showHidden}
                onClick={toggleShowHidden}
                aria-label={showHidden ? uiText("隐藏以 . 开头的文件和目录") : uiText("显示以 . 开头的文件和目录")}
                data-tooltip={showHidden ? uiText("隐藏以 . 开头的文件和目录") : uiText("显示以 . 开头的文件和目录")}
              >
                {showHidden ? <EyeIcon size={13} /> : <EyeOffIcon size={13} />}
              </button>
              <button
                type="button"
                class="btn-ghost btn-icon-xs"
                onClick={() => {
                  refreshLoadedTreeNodes(showHidden);
                  void refreshGit(project.projectId);
                }}
                aria-label={uiText("刷新目录树")}
                data-tooltip={uiText("刷新目录树")}
              >
                <RefreshIcon size={13} />
              </button>
              {wbNarrow ? (
                <button
                  type="button"
                  class="btn-ghost btn-icon-xs"
                  onClick={() => setNarrowTreeOpen(false)}
                  aria-label={uiText("收起文件目录")}
                >
                  <CloseIcon size={13} />
                </button>
              ) : null}
            </div>
          </div>

          <div class="wb-tree-rail-controls">
            <div class="wb-tree-search-wrap">
              <SearchIcon size={12} class="wb-tree-search-icon" />
              <input
                type="text"
                class="wb-tree-search-input"
                placeholder={uiText("筛选文件…")}
                value={treeFilter}
                onInput={(e) => setTreeFilter((e.target as HTMLInputElement).value)}
              />
              {treeFilter ? (
                <button
                  type="button"
                  class="wb-tree-search-clear"
                  aria-label={uiText("清空筛选")}
                  onClick={() => setTreeFilter("")}
                >
                  <CloseIcon size={11} />
                </button>
              ) : null}
            </div>

            {changedTreeItems.length > 0 ? (
              <div class="wb-tree-scope-tabs" role="tablist" aria-label={uiText("目录筛选范围")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={treeScope === "all"}
                  class={`wb-tree-scope-btn ${treeScope === "all" ? "is-active" : ""}`}
                  onClick={() => setTreeScope("all")}
                >
                  {uiText("全部")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={treeScope === "changed"}
                  class={`wb-tree-scope-btn ${treeScope === "changed" ? "is-active" : ""}`}
                  onClick={() => setTreeScope("changed")}
                >
                  <span>{uiText("仅变更")}</span>
                  <span class="wb-tree-scope-count mono">{changedTreeItems.length}</span>
                </button>
              </div>
            ) : null}
          </div>

          <div class="wb-tree-scroll">
            {treeScope === "changed" && changedTreeItems.length > 0 ? (
              filteredChanged.length > 0 ? (
                <div class="wb-tree-changed-list">
                  {filteredChanged.map((item) => {
                    const isActiveFile = activeTabId === `file:${item.folderId}:${item.relPath}`;
                    const dirPart = splitDisplayPath(item.relPath).dirPath;
                    return (
                      <button
                        key={`${item.folderId}:${item.relPath}`}
                        type="button"
                        class={`wb-tree-row wb-tree-changed-row ${isActiveFile ? "active" : ""} has-git-${item.tone}`}
                        onClick={() => void openFileTab(item.folderId, item.relPath)}
                        data-tooltip={item.relPath}
                      >
                        <FileCodeIcon size={13} class="wb-file-icon" />
                        <span class="wb-tree-changed-info">
                          <span class="wb-tree-label">{item.name}</span>
                          {dirPart ? <span class="wb-tree-changed-dir">{dirPart}</span> : null}
                        </span>
                        <span class={`wb-tree-git-badge is-${item.tone}`}>{item.code}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div class="wb-empty-note">{uiText("没有匹配的变更文件")}</div>
              )
            ) : (
              <>
                {fileQuery ? (
                  <div class="wb-empty-note" role="status">
                    {fileMatches?.key !== fileSearchKey
                      ? uiText("正在搜索…")
                      : fileMatches.error ||
                        (fileMatches.truncated
                          ? uiText("每个目录最多显示 100 个匹配，请细化关键词。")
                          : uiText("找到 {0} 个文件", fileMatches.entries.length))}
                  </div>
                ) : null}
                {project.folders.map((folder) => {
                  if (fileQuery) {
                    const matches =
                      fileMatches?.key === fileSearchKey
                        ? fileMatches.entries.filter((e) => e.folderId === folder.folderId)
                        : [];
                    return matches.length ? (
                      <div key={folder.folderId}>
                        {project.folders.length > 1 ? (
                          <div class="wb-search-folder-head">
                            <FolderIcon size={13} class="wb-dir-icon" />
                            <strong class="wb-tree-label">{folder.name}</strong>
                          </div>
                        ) : null}
                        {renderTreeEntries(folder.folderId, "", 0, matches)}
                      </div>
                    ) : null;
                  }
                  const rootKey = `${folder.folderId}:`;
                  const isRootOpen = expandedDirs[rootKey] ?? folder.folderId === project.defaultFolderId;
                  const showRootHeader = project.folders.length > 1;
                  return (
                    <div key={folder.folderId} class="wb-tree-root">
                      {showRootHeader ? (
                        <WorkbenchFileRow
                          name={folder.name}
                          kind="dir"
                          absolutePath={folder.path}
                          relPath=""
                          onReveal={() => reveal(folder.folderId, "")}
                          onCopyPath={copyPath}
                          onAddToChat={onAddToChat ? () => addPathToChat(folder.folderId, "") : undefined}
                        >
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
                      ) : null}
                      {!showRootHeader || isRootOpen ? renderTreeEntries(folder.folderId, "", showRootHeader ? 1 : 0) : null}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </aside>
      </>
    );
  };

  return (
    <aside ref={wbPaneRef} id="workspace-workbench" class="workbench-pane" aria-label={uiText("右侧工作台与预览")}>
      <div class="wb-tab-bar">
        {onToggleSidebar ? (
          <button type="button" class="wb-pane-action" onClick={onToggleSidebar}
            aria-controls="workspace-navigation" aria-expanded={sidebarOpen}
            aria-label={uiText(sidebarOpen ? "收起项目与会话栏" : "展开项目与会话栏")}
            data-tooltip={uiText(sidebarOpen ? "收起项目与会话栏" : "展开项目与会话栏")}>
            <SidebarIcon size={16} />
          </button>
        ) : null}

        <div ref={openStripRef} class="wb-tabs-scroll wb-unified-tabs" role="tablist" aria-label={uiText("工作台")}>
          {dynamicTabs.map((tab) => {
            const isActive = activeTab.id === tab.id;
            const isBuiltin = tab.kind === "overview" || tab.kind === "files" || tab.kind === "changes" || tab.kind === "terminal" || tab.kind === "tasks" || tab.kind === "preview" || tab.kind === "launcher";
            const { stem, ext } = isBuiltin || tab.kind === "page" ? { stem: isBuiltin ? uiText(tab.label) : tab.label, ext: "" } : splitFilenameExt(tab.label);
            const isDirty =
              (tab.kind === "file" || tab.kind === "external-file") &&
              editingTabs[tab.id] &&
              filePreviews[tab.id] &&
              (editDrafts[tab.id] ?? filePreviews[tab.id]!.content ?? "") !== (filePreviews[tab.id]!.content ?? "");
            const canClose = dynamicTabs.length > 1 || tab.kind !== "files";
            return (
              <div
                key={tab.id}
                class={`wb-dyn-tab-wrap ${isActive ? "active" : ""}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const menuW = 188;
                  const menuH = 204;
                  const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
                  const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));
                  setTabContextMenu({ tabId: tab.id, x, y });
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-label={isBuiltin ? uiText(tab.label) : tab.label}
                  aria-selected={isActive}
                  class="wb-dyn-tab-btn"
                  tabIndex={isActive ? 0 : -1}
                  onKeyDown={event => {
                    if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
                    const tabs = Array.from(openStripRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
                    const current = tabs.indexOf(event.currentTarget);
                    if (current < 0) return;
                    event.preventDefault();
                    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                      : (current + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length;
                    tabs[next]?.focus();
                    tabs[next]?.click();
                  }}
                  onClick={() => {
                    setActiveTabId(tab.id);
                    if (tab.kind === "changes" && project) void refreshGit(project.projectId);
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1 && canClose) {
                      e.preventDefault();
                      closeDynamicTab(tab.id);
                    }
                  }}
                  data-tooltip={tab.absPath ?? tab.relPath ?? (isBuiltin ? uiText(tab.label) : tab.label)}
                >
                  {tab.kind === "overview" ? (
                    <OverviewIcon size={12} />
                  ) : tab.kind === "files" ? (
                    <FolderIcon size={12} />
                  ) : tab.kind === "changes" ? (
                    <GitBranchIcon size={12} />
                  ) : tab.kind === "terminal" ? (
                    <TerminalIcon size={12} />
                  ) : tab.kind === "tasks" ? (
                    <TargetIcon size={12} />
                  ) : tab.kind === "preview" ? (
                    <GlobeIcon size={12} />
                  ) : tab.kind === "launcher" ? (
                    <PlusIcon size={12} />
                  ) : tab.kind === "page" ? (
                    <GlobeIcon size={12} />
                  ) : tab.kind === "subagent" ? (
                    <UsersIcon size={12} />
                  ) : (
                    <FileCodeIcon size={12} />
                  )}
                  {tab.kind === "external-file" ? (
                    <span class="wb-external-badge">{uiText("项目外")}</span>
                  ) : null}
                  <span class="wb-tab-filename">
                    <span class="wb-tab-stem">{stem}</span>
                    {ext ? <span class="wb-tab-ext">{ext}</span> : null}
                  </span>
                  {tab.kind === "changes" && totalChangesBadge > 0 ? (
                    <span class="wb-tab-badge">{totalChangesBadge}</span>
                  ) : null}
                  {tab.kind === "terminal" && terminalActive ? (
                    <span class="wb-tab-live-dot" aria-label={uiText("终端运行中")} />
                  ) : null}
                  {isDirty ? <span class="wb-tab-dirty-dot" aria-label={uiText("有未保存修改")} /> : null}
                </button>
                {canClose ? (
                  <button
                    type="button"
                    class="wb-tab-close"
                    onClick={() => closeDynamicTab(tab.id)}
                    aria-label={uiText("关闭 {0}", isBuiltin ? uiText(tab.label) : tab.label)}
                  >
                    <CloseIcon size={11} />
                  </button>
                ) : null}
              </div>
            );
          })}
          <button
            type="button"
            class={`wb-add-tab-btn ${activeTab.kind === "launcher" ? "is-active" : ""}`}
            onClick={() => {
              setLauncherQuery("");
              openBuiltinTab("launcher");
            }}
            aria-label={uiText("新建标签页")}
            data-tooltip={uiText("新建标签页（打开文件 / 变更 / 终端 / 概览）")}
          >
            <PlusIcon size={14} />
          </button>
        </div>

        <div class="wb-pane-controls">
          <button
            type="button"
            class={`wb-pane-action wb-pane-quick-btn ${activeTab.kind === "preview" ? "is-active" : ""}`}
            onClick={() => openBuiltinTab("preview")}
            aria-label={uiText("预览")}
            data-tooltip={uiText("打开实时网页预览与 DOM 元素拾取器")}
          >
            <GlobeIcon size={14} />
          </button>
          <button
            type="button"
            class={`wb-pane-action wb-pane-quick-btn ${activeTab.kind === "tasks" ? "is-active" : ""}`}
            onClick={() => openBuiltinTab("tasks")}
            aria-label={uiText("任务")}
            data-tooltip={uiText("查看与管理持久化任务板 (.pi/tasks/)")}
          >
            <TargetIcon size={14} />
          </button>
          <button
            type="button"
            class={`wb-pane-action wb-pane-quick-btn ${activeTab.kind === "changes" ? "is-active" : ""}`}
            onClick={() => {
              openBuiltinTab("changes");
              if (project) void refreshGit(project.projectId);
            }}
            aria-label={uiText("变更")}
            data-tooltip={uiText("查看代码变更与 Git 差异")}
          >
            <GitBranchIcon size={14} />
            {totalChangesBadge > 0 ? <span class="wb-quick-count">{totalChangesBadge}</span> : null}
          </button>
          <button
            type="button"
            class={`wb-pane-action wb-pane-quick-btn ${activeTab.kind === "terminal" ? "is-active" : ""}`}
            onClick={() => openBuiltinTab("terminal")}
            aria-label={uiText("终端")}
            data-tooltip={uiText("打开交互终端")}
          >
            <TerminalIcon size={14} />
            {terminalActive ? <span class="wb-tab-live-dot" aria-label={uiText("终端运行中")} /> : null}
          </button>
          <span class="wb-controls-sep" aria-hidden="true" />
          {canMaximize && onToggleMaximize ? (
            <button
              type="button"
              class={`wb-pane-action ${maximized ? "is-active" : ""}`}
              onClick={onToggleMaximize}
              aria-pressed={maximized}
              data-tooltip={(maximized ? uiText("还原工作台分栏") : uiText("最大化工作台")) + " (" + formatShortcutHint("maximize_workbench") + ")"}
              aria-label={maximized ? uiText("还原工作台分栏") : uiText("最大化工作台")}
            >
              {maximized ? <RestorePaneIcon size={14} /> : <MaximizePaneIcon size={14} />}
            </button>
          ) : null}
          <button
            type="button"
            class="wb-pane-close"
            onClick={onClosePane}
            data-escape-closes-panel=""
            data-tooltip={uiText("收起工作台") + " (" + formatShortcutHint("toggle_workbench") + ")"}
            aria-label={uiText("收起工作台")}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      {snapshot.bgProcesses && snapshot.bgProcesses.length > 0 ? (
        <BgProcessBar
          sessionKey={snapshot.sessionKey}
          processes={snapshot.bgProcesses}
          onOpenPreviewPort={(port) => {
            setPreferredPreviewUrl(`http://127.0.0.1:${port}/`);
            openBuiltinTab("preview");
          }}
        />
      ) : null}

      <div class="wb-body">
        {dynamicTabs.map((tab) => tab.kind === "page" && tab.url ? (
          <WorkbenchPagePreview key={tab.id} url={tab.url} active={activeTabId === tab.id} />
        ) : null)}

        {activeTab.kind === "launcher" ? (
          <div class="wb-launcher">
            <div class="wb-launcher-inner">
              {project ? (
                <div class="wb-launcher-search-box">
                  <SearchIcon size={15} class="wb-launcher-search-icon" />
                  <input
                    type="text"
                    class="wb-launcher-search-input"
                    value={launcherQuery}
                    placeholder={uiText("搜索项目文件…")}
                    onInput={(e) => setLauncherQuery((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && launcherMatches[0]) {
                        e.preventDefault();
                        void openFileTab(launcherMatches[0].folderId, launcherMatches[0].relPath);
                      }
                    }}
                  />
                  {launcherQuery ? (
                    <button
                      type="button"
                      class="wb-tree-search-clear"
                      aria-label={uiText("清空搜索")}
                      onClick={() => setLauncherQuery("")}
                    >
                      <CloseIcon size={12} />
                    </button>
                  ) : null}
                </div>
              ) : null}

              {launcherQuery.trim() ? (
                <div class="wb-launcher-results">
                  {launcherSearching ? (
                    <div class="wb-empty-note">{uiText("正在搜索…")}</div>
                  ) : launcherMatches.length > 0 ? (
                    launcherMatches.map((m) => (
                      <button
                        key={`${m.folderId}:${m.relPath}`}
                        type="button"
                        class="wb-launcher-file-row"
                        onClick={() => void openFileTab(m.folderId, m.relPath)}
                      >
                        <FileCodeIcon size={14} />
                        <span class="wb-launcher-file-name">{m.name}</span>
                        <span class="wb-launcher-file-path mono">{m.relPath}</span>
                      </button>
                    ))
                  ) : (
                    <div class="wb-empty-note">{uiText("没有找到匹配的文件")}</div>
                  )}
                </div>
              ) : (
                <>
                  <div class="wb-launcher-section-label">{uiText("打开")}</div>
                  <div class="wb-launcher-grid">
                    <button
                      type="button"
                      class="wb-launcher-card"
                      onClick={() => openBuiltinTab("files")}
                    >
                      <FolderIcon size={18} />
                      <span class="wb-launcher-card-title">{uiText("文件")}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-launcher-card"
                      onClick={() => {
                        openBuiltinTab("changes");
                        if (project) void refreshGit(project.projectId);
                      }}
                    >
                      <span class="wb-launcher-card-icon-wrap">
                        <GitBranchIcon size={18} />
                        {totalChangesBadge > 0 ? <span class="wb-tab-badge">{totalChangesBadge}</span> : null}
                      </span>
                      <span class="wb-launcher-card-title">{uiText("变更")}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-launcher-card"
                      onClick={() => openBuiltinTab("terminal")}
                    >
                      <span class="wb-launcher-card-icon-wrap">
                        <TerminalIcon size={18} />
                        {terminalActive ? <span class="wb-tab-live-dot" /> : null}
                      </span>
                      <span class="wb-launcher-card-title">{uiText("终端")}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-launcher-card"
                      onClick={() => openBuiltinTab("tasks")}
                    >
                      <TargetIcon size={18} />
                      <span class="wb-launcher-card-title">{uiText("任务")}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-launcher-card"
                      onClick={() => openBuiltinTab("preview")}
                    >
                      <GlobeIcon size={18} />
                      <span class="wb-launcher-card-title">{uiText("预览")}</span>
                    </button>
                    <button
                      type="button"
                      class="wb-launcher-card"
                      onClick={() => openBuiltinTab("overview")}
                    >
                      <OverviewIcon size={18} />
                      <span class="wb-launcher-card-title">{uiText("概览")}</span>
                    </button>
                  </div>

                  {touchedFiles.length > 0 ? (
                    <div class="wb-launcher-recent">
                      <div class="wb-launcher-section-label">{uiText("本会话触及的文件")}</div>
                      <div class="wb-launcher-results">
                        {touchedFiles.slice(0, 8).map((item) => (
                          <button
                            key={`${item.folderId}:${item.relPath}`}
                            type="button"
                            class="wb-launcher-file-row"
                            onClick={() => void openFileTab(item.folderId, item.relPath)}
                          >
                            <FileCodeIcon size={14} />
                            <span class="wb-launcher-file-path mono">{item.relPath}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}
        {activeTab.kind === "preview" ? (
          livePreviewModule ? (
            <livePreviewModule.LivePreviewPanel
              project={project}
              activeFolderId={
                project?.folders.find((f) => f.path === snapshot.cwd)?.folderId || project?.defaultFolderId
              }
              initialUrl={preferredPreviewUrl}
              bgProcesses={snapshot.bgProcesses}
              busy={reviewDisabled}
              onOpenFile={(fid, relPath, line) => void openFileTab(fid, relPath, line)}
              onInsertToComposer={(text) => onAddToChat?.(text)}
              onSendPrompt={onRunTaskPrompt}
              onNotify={onNotify}
              onError={onError}
            />
          ) : (
            <div class="wb-empty-note">{uiText("正在加载实时预览…")}</div>
          )
        ) : null}
        {activeTab.kind === "tasks" ? (
          taskBoardModule ? (
            <taskBoardModule.TaskBoardPanel
              project={project}
              activeFolderId={
                project?.folders.find((f) => f.path === snapshot.cwd)?.folderId || project?.defaultFolderId
              }
              preferredBoardId={preferredTaskBoardId}
              refreshSeq={taskBoardRefreshSeq}
              busy={reviewDisabled}
              onOpenFile={(fid, relPath) => void openFileTab(fid, relPath)}
              onRunInCurrentSession={onRunTaskPrompt}
              onRelayInNewSession={onRelayTaskInNewSession}
              onNotify={onNotify}
              onError={onError}
            />
          ) : (
            <div class="wb-empty-note">{uiText("正在加载任务板…")}</div>
          )
        ) : null}
        {activeTab.kind === "overview" && project ? (
          <div class="wb-overview">
            <section class="wb-section">
              <div class="wb-section-head">
                <span class="wb-section-title">{onManageProject ? `${uiText("项目目录 (")}${project.folders.length})` : uiText("会话工作目录")}</span>
                {onManageProject ? <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => onManageProject(project)}
                >
                  <FolderTreeIcon size={15} />{uiText(" 管理目录")}</button> : null}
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
                              openBuiltinTab("files");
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
              data-tooltip={uiText("可在工作台查看并编辑文本源码，命令行与 Pi TUI 接管请在「终端」页签使用。")}
            >{uiText("支持文件源码编辑与预览 · 终端请见「终端」页签")}</div>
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

        {activeTab.kind === "files" ? (
          <div class="wb-file-workspace">
            <div class="wb-preview-bar wb-file-topbar">
              <span class="wb-preview-path mono">{project ? `${project.name} /` : "/"}</span>
              <div class="wb-preview-actions">
                {renderTreeToggleButton()}
              </div>
            </div>
            <div
              ref={fileSplitRef}
              class={`wb-file-split ${treeRailVisible && !wbNarrow ? "has-tree" : ""}`}
              style={{ "--wb-tree-w": `${effectiveTreeRailWidth}px` } as Record<string, string>}
            >
              <div class="wb-file-main">
                <div class="wb-file-empty">
                  <div class="wb-file-empty-icon">
                    <FolderIcon size={24} />
                  </div>
                  <p class="wb-file-empty-title">{uiText("打开文件")}</p>
                  <p class="wb-file-empty-desc">
                    {project
                      ? treeRailVisible
                        ? uiText("从右侧目录树中选择文件查看或编辑")
                        : uiText("点击右上角目录图标展开文件树，或按 ⌘K 快速搜索文件")
                      : uiText("当前会话未绑定本地项目目录")}
                  </p>
                  {project && !treeRailVisible ? (
                    <button type="button" class="btn-secondary" onClick={toggleTreeRail}>
                      <FolderTreeIcon size={14} />
                      <span>{uiText("展开文件目录")}</span>
                    </button>
                  ) : null}
                </div>
              </div>
              {renderFileTreeRail()}
            </div>
          </div>
        ) : null}

        {activeTab.kind === "changes" && project ? (() => {
          const gitRepoFolders = gitFolders.filter((gf) => gf.isGitRepo);
          const activeGitFolder =
            gitRepoFolders.find((gf) => gf.folderId === gitWorkstationFolderId) ?? gitRepoFolders[0] ?? null;
          const handleOpenFolderInIdea = (target: GitFolderStatus) => {
            void openFileInExternalEditor({
              editorId: "idea",
              projectId: project.projectId,
              folderId: target.folderId,
              folderOnly: true
            })
              .then(() => {
                onNotify?.(uiText("已在 IntelliJ IDEA 中打开 {0}", target.folderName), "info");
              })
              .catch((err) => {
                onError(err instanceof Error ? serverText(err.message) : uiText("无法在 IntelliJ IDEA 中打开目录"));
              });
          };
          const handleCompareBranch = (target: GitFolderStatus, baseRef: string) => {
            setGitWorkstationFolderId(target.folderId);
            setCompareRequest({ baseRef, targetRef: "WORKTREE", seq: Date.now() });
            setChangesScope("compare");
          };
          const handleAskAiResolveConflicts = (target: GitFolderStatus) => {
            if (!onAddToChat) return;
            const opName =
              target.inProgressOp === "rebase"
                ? "git rebase"
                : target.inProgressOp === "cherry-pick"
                  ? "git cherry-pick"
                  : "git merge";
            const fileList = (target.conflictFiles ?? []).map((f) => `- \`${f}\``).join("\n");
            const msg = [
              uiText("当前仓库 `{0}`（分支 `{1}`）在执行 `{2}` 时遇到冲突。", target.folderName, target.branch, opName),
              fileList ? `${uiText("冲突文件列表：")}\n${fileList}` : "",
              uiText("请先检查这些文件中的冲突标记（`<<<<<<<` / `=======` / `>>>>>>>`），结合上下文分析双方修改意图，给出解决建议并在我确认后完成修复。")
            ]
              .filter(Boolean)
              .join("\n\n");
            onAddToChat(msg);
          };
          const handleWorkstationFoldersUpdated = (nextFolders: GitFolderStatus[]) => {
            setGitFolders(nextFolders);
            setGitSubViewRevision((n) => n + 1);
          };

          return (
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
                  <span>{uiText("工作区")}</span>
                  <span class="wb-scope-count mono">{totalGitChanges}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={changesScope === "compare"}
                  class={`wb-scope-btn ${changesScope === "compare" ? "is-active" : ""}`}
                  onClick={() => {
                    setChangesScope("compare");
                    if (gitFolders.length === 0) void refreshGit(project.projectId);
                  }}
                >
                  <span>{uiText("分支对比")}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={changesScope === "log"}
                  class={`wb-scope-btn ${changesScope === "log" ? "is-active" : ""}`}
                  onClick={() => {
                    setChangesScope("log");
                    if (gitFolders.length === 0) void refreshGit(project.projectId);
                  }}
                >
                  <span>{uiText("提交日志")}</span>
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "4px", flexShrink: 0 }}>
                {(changesScope === "compare" || changesScope === "log") && gitRepoFolders.length > 1 && activeGitFolder ? (
                  <Select
                    id="wb-git-folder-picker"
                    label={uiText("选择 Git 仓库")}
                    value={activeGitFolder.folderId}
                    options={gitRepoFolders.map((gf) => ({ value: gf.folderId, label: gf.folderName }))}
                    onChange={setGitWorkstationFolderId}
                    className="studio-select-sm studio-select-mono git-folder-picker"
                  />
                ) : null}
                {onRunReview && (changesScope === "git" ? totalGitChanges > 0 : changesScope === "session" ? reviewList.length > 0 : false) ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={reviewDisabled}
                    data-tooltip={
                      !supportsPiToolGuard(snapshot.model?.provider)
                        ? uiText("当前模型供应商不支持 Pi 只读守卫，请切换原生 Pi 模型后再运行 AI 审查")
                        : uiText(changesScope === "git" ? "启动只读 /review 审查当前 Git 工作区变更" : "启动只读 /review 审查本会话净改动")
                    }
                    onClick={() => {
                      onRunReview(changesScope === "git" ? "/review --uncommitted" : "/review --session");
                    }}
                  >
                    <ShieldIcon size={12} /> {uiText("AI 审查")}
                  </button>
                ) : null}
                {canMaximize && onToggleMaximize && (changesScope === "compare" || changesScope === "log") ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={onToggleMaximize}
                    data-tooltip={maximized ? uiText("退出全屏审查") : uiText("全屏沉浸审查（最大化工作台）")}
                  >
                    {maximized ? <RestorePaneIcon size={12} /> : <MaximizePaneIcon size={12} />}
                    <span>{maximized ? uiText("退出全屏") : uiText("全屏审查")}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  class="btn-ghost btn-icon-xs"
                  disabled={changesScope === "session" ? !selectedReviewItem || reviewLoading : gitLoading}
                  onClick={() => {
                    if (changesScope === "session") {
                      if (selectedReviewItem) void loadReviewDiff(selectedReviewItem, reviewTurn, currentReviewKey);
                    } else {
                      void refreshGit(project.projectId);
                      setGitSubViewRevision((n) => n + 1);
                    }
                  }}
                  aria-label={changesScope === "session" ? uiText("刷新当前 Diff") : uiText("刷新 Git 状态")}
                  data-tooltip={changesScope === "session" ? uiText("刷新当前 Diff") : uiText("刷新 Git 状态")}
                >
                  <RefreshIcon size={13} />
                </button>
              </div>
            </div>

            {changesScope === "session" ? (
              reviewList.length === 0 ? (
                <div class="wb-review-empty">
                  <div class="wb-empty-note" role="status">{uiText(reviewTurn && !historicalReviewTurn
                    ? UNVERIFIED_TURN : "当前会话还没有文件改动记录。")}</div>
                  {reviewTurn ? (
                    <button
                      type="button"
                      class="btn-secondary"
                      onClick={() => {
                        setReviewTurn(null);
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

                        <button
                          type="button"
                          ref={reviewFilesTrigger}
                          class="wb-review-file-trigger btn-ghost-sm"
                          aria-expanded={reviewFilesOpen}
                          aria-controls={reviewFilesId}
                          aria-label={uiText("选择变更文件：{0}", selectedReviewItem.path)}
                          data-tooltip={selectedReviewItem.path}
                          onClick={() => setReviewFilesOpen(open => !open)}
                          onKeyDown={event => {
                            if (reviewFilesOpen && event.key === "Escape") {
                              event.stopPropagation();
                              closeReviewFiles();
                            }
                          }}
                        >
                          <span>{splitDisplayPath(selectedReviewItem.path).fileName}</span>
                          <ChevronDownIcon size={12} />
                        </button>

                        <button
                          type="button"
                          class="btn-ghost btn-icon-xs wb-review-files-toggle"
                          aria-expanded={reviewFilesOpen}
                          aria-controls={reviewFilesId}
                          aria-label={uiText(reviewFilesOpen ? "隐藏变更文件" : "显示变更文件")}
                          data-tooltip={uiText(reviewFilesOpen ? "隐藏变更文件" : "显示变更文件")}
                          onClick={() => reviewFilesOpen ? closeReviewFiles() : setReviewFilesOpen(true)}
                        ><FolderTreeIcon size={15} /></button>

                        {resolvedReviewRef && !(activeReviewDiff?.kind === "deleted" && !activeReviewDiff.reverted) ? (
                          <button
                            type="button"
                            class="btn-ghost btn-icon-xs"
                            aria-label={uiText("打开源文件")}
                            data-tooltip={uiText("打开源文件")}
                            onClick={() => void openFileTab(resolvedReviewRef.folderId, resolvedReviewRef.relPath)}
                          ><FileCodeIcon size={15} /></button>
                        ) : null}
                        {activeReviewDiff || selectedReviewItem.external ? (
                          <TurnFileRevertBadge item={activeReviewDiff ?? selectedReviewItem} />
                        ) : null}
                        {reviewTurn || (activeReviewDiff?.isGitRepo && resolvedReviewRef) ||
                            (!resolvedReviewRef && selectedReviewItem.external && !reviewExternalBlocked) || activeReviewDiff?.revertible ? (
                          <ActionMenu label={uiText("文件操作")} triggerClass="btn-ghost btn-icon-xs" entries={() => {
                            const items: Array<{ label: string; onSelect: () => void | Promise<void>; danger?: boolean }> = [];
                            if (reviewTurn) items.push({ label: uiText("查看全会话"), onSelect: () => {
                              setReviewTurn(null);
                              setSelectedReviewPath("");
                            } });
                            if (activeReviewDiff?.isGitRepo && resolvedReviewRef) items.push({ label: uiText("查看 Git 工作区差异"),
                              onSelect: () => openDiffTab(resolvedReviewRef.folderId, resolvedReviewRef.relPath) });
                            if (!resolvedReviewRef && selectedReviewItem.external && !reviewExternalBlocked) items.push({
                              label: uiText("打开 / 编辑"), onSelect: () => openExternalFileTab(selectedReviewItem.path)
                            });
                            if (reviewTargetTurnId && canRevertReviewFile) {
                              items.push({
                                label: uiText(!reviewTurn && (selectedReviewItem.turnCount ?? 1) > 1 ? "仅撤销此文件的最近一轮修改" : "撤销此文件"),
                                danger: true,
                                onSelect: () => setPendingFileRevert({
                                  key: reviewRevertKey, path: selectedReviewItem.path,
                                  run: async () => {
                                    setReviewReverting(true);
                                    setFileRevertResult(null);
                                    try {
                                      const result = await executeTurnFileRevert({
                                        sessionKey: snapshot.sessionKey,
                                        turnId: reviewTargetTurnId,
                                        expectedEntryId: reviewIdentity?.assistantLeafEntryId ?? reviewIdentity?.userEntryId,
                                        path: selectedReviewItem.path,
                                        folderId: selectedReviewItem.folderId,
                                        relPath: selectedReviewItem.relPath,
                                        onReverted: () => onTurnFilesReverted?.(),
                                        onNotify
                                      });
                                      if (currentReviewKeyRef.current === currentReviewKey) {
                                        if (result) setFileRevertResult({ key: reviewRevertKey, result });
                                        if (!result || result.revertedPaths.length === 0) {
                                          void loadReviewDiff(selectedReviewItem, reviewTurn, currentReviewKey);
                                        }
                                      }
                                    } finally {
                                      setReviewReverting(false);
                                    }
                                  }
                                })
                              });
                            }
                            return items;
                          }} />
                        ) : null}
                      </div>

                      <div class={`wb-review-body${reviewFilesOpen ? " has-file-list" : ""}`}>
                      <aside id={reviewFilesId} ref={reviewFilesPanel} class="wb-review-file-panel"
                        aria-label={uiText("已改动文件列表")} hidden={!reviewFilesOpen} onKeyDown={event => {
                          if (event.key !== "Escape") return;
                          event.preventDefault();
                          event.stopPropagation();
                          closeReviewFiles();
                        }}>
                        {reviewFilesOpen ? <>
                          <div class="wb-review-scope-head">
                            <span class="wb-review-scope-title">
                              {uiText(reviewTurn ? "本轮审查 · {0} 个文件" : "本会话改动 · {0} 个文件", reviewList.length)}
                            </span>
                            {reviewTotals.hasStats ? <span class="file-totals">
                              <b>+{reviewTotals.totalAdded}</b> <i>-{reviewTotals.totalRemoved}</i>
                            </span> : null}
                          </div>
                          <input
                            ref={reviewFilesSearch}
                            class="wb-review-file-filter"
                            type="search"
                            value={reviewFileFilter}
                            placeholder={uiText("筛选变更文件…")}
                            aria-label={uiText("筛选变更文件…")}
                            onInput={event => setReviewFileFilter(event.currentTarget.value)}
                          />
                          <div class="wb-review-filelist">
                            {filteredReviewFiles.map(item => {
                              const { fileName, dirPath } = splitDisplayPath(item.path);
                              const tag = fileTypeTag(item.path);
                              const isActive = item.path === selectedReviewItem.path;
                              const status = item.reverted || item.kind !== "edited" ? turnFileStatusBadge(item.kind, item.reverted) : null;
                              return <button
                                key={item.path}
                                type="button"
                                aria-current={isActive ? "true" : undefined}
                                class={`wb-review-file-row${isActive ? " is-active" : ""}${item.reverted ? " is-reverted" : ""}`}
                                aria-label={item.path}
                                data-tooltip={item.path}
                                onClick={() => {
                                  setSelectedReviewPath(item.path);
                                  if (reviewFilesPanel.current && getComputedStyle(reviewFilesPanel.current).getPropertyValue("--review-list-docked").trim() !== "1") {
                                    closeReviewFiles();
                                  }
                                }}
                              >
                                <span class={`tf-type-badge ${tag.tone}`}>{tag.label}</span>
                                <span class="wb-review-file-name">{fileName}</span>
                                {dirPath ? <span class="wb-review-file-dir">{dirPath}</span> : null}
                                {item.external ? <span class="file-badge is-external">{uiText("项目外")}</span> : null}
                                {status ? <span class={`file-badge ${status.cls}`}>{uiText(status.label)}</span> : null}
                                {!item.statsUnavailable && !item.isBinary && !item.tooLarge ? (
                                  <span class="file-totals"><b>+{item.added}</b> <i>-{item.removed}</i></span>
                                ) : null}
                              </button>;
                            })}
                            {filteredReviewFiles.length === 0
                              ? <div class="wb-empty-note wb-review-filter-empty" role="status">{uiText("没有匹配的文件")}</div> : null}
                          </div>
                        </> : null}
                      </aside>

                      <div class="wb-review-content">
                      {renderFileRevertConfirmation()}
                      {renderRevertNotice(reviewRevertKey)}
                      {reviewLoading ? (
                        <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在生成 Diff…")}</div>
                      ) : reviewExternalBlocked && selectedReviewItem ? (
                        <div class="wb-external-notice" role="status">
                          <div class="wb-external-notice-head">
                            <ShieldIcon size={15} />
                            <strong>{uiText("出于安全红线保护，禁止预览该敏感文件")}</strong>
                          </div>
                          <div class="wb-external-path mono">{selectedReviewItem.path}</div>
                          {reviewError ? <p class="wb-external-desc">{reviewError}</p> : null}
                        </div>
                      ) : reviewError ? (
                        <div class="turn-error-box" style={{ margin: "12px" }}>{reviewError}</div>
                      ) : reviewExternalPreview && reviewExternalPreview.key === currentReviewKey ? (
                        <FilePreview
                          file={reviewExternalPreview.preview}
                          sourceMode={false}
                          onPreviewImages={onPreviewImages}
                        />
                      ) : activeReviewDiff ? (
                        <DiffViewer
                          path={selectedReviewItem?.path ?? activeReviewDiff.path} source={reviewTurn?.turnId ?? "session"} review={review} verify={verifyComments} onAdd={onAddToChat}
                          diff={activeReviewDiff}
                          fullContext={fullDiffContext}
                          onToggleFullContext={setFullDiffContext}
                          note={activeReviewDiff.note ? serverText(activeReviewDiff.note) : undefined}
                          emptyMessage={uiText("前后文件内容无文本差异。")}
                          aiFindings={allAiFindings
                            .filter(({ finding }) => {
                              const p = (selectedReviewItem?.path ?? activeReviewDiff.path).replace(/\\/g, "/");
                              return p === finding.path || p.endsWith(`/${finding.path}`);
                            })
                            .map(({ finding }) => finding)}
                          onFixAiFinding={(f) => handleDispatchReviewPrompt(buildSingleFindingPrompt(f), false)}
                          onUpdateAiFindingStatus={(findingId, status) => {
                            const hit = allAiFindings.find((x) => x.finding.id === findingId);
                            if (hit) void handleUpdateAiFinding(hit.folderId, findingId, status);
                          }}
                        />
                      ) : null}
                      </div>
                      </div>
                    </>
                  ) : null}
                </div>
              )
            ) : changesScope === "compare" ? (
              <div class="git-workstation-shell">
                {gitLoading && !activeGitFolder ? (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在检查 Git 仓库…")}</div>
                ) : !activeGitFolder ? (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("当前项目目录下未检测到 Git 仓库。")}</div>
                ) : (
                  <>
                    <GitControlBar
                      projectId={project.projectId}
                      folder={activeGitFolder}
                      busy={gitOpBusy}
                      showStageActions={false}
                      hasIdea={hasIdea}
                      onBusyChange={setGitOpBusy}
                      onFoldersUpdated={handleWorkstationFoldersUpdated}
                      onOpenCommitModal={(target) => setCommitFolderId(target.folderId)}
                      onOpenDeliveryModal={(target) => setDeliveryFolderId(target.folderId)}
                      onCompareBranch={handleCompareBranch}
                      onOpenFile={(fid, relPath) => void openFileTab(fid, relPath)}
                      onOpenInIdea={handleOpenFolderInIdea}
                      onAskAiResolveConflicts={onAddToChat ? handleAskAiResolveConflicts : undefined}
                      onNotify={onNotify}
                      onError={onError}
                    />
                    <GitBranchCompareView
                      projectId={project.projectId}
                      folder={activeGitFolder}
                      initialBaseRef={compareRequest?.baseRef ?? null}
                      initialTargetRef={compareRequest?.targetRef ?? null}
                      revision={gitSubViewRevision}
                      review={review}
                      verifyComments={verifyComments}
                      onAddToChat={onAddToChat}
                      onOpenFile={(fid, relPath) => void openFileTab(fid, relPath)}
                    />
                  </>
                )}
              </div>
            ) : changesScope === "log" ? (
              <div class="git-workstation-shell">
                {gitLoading && !activeGitFolder ? (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在检查 Git 仓库…")}</div>
                ) : !activeGitFolder ? (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("当前项目目录下未检测到 Git 仓库。")}</div>
                ) : (
                  <>
                    <GitControlBar
                      projectId={project.projectId}
                      folder={activeGitFolder}
                      busy={gitOpBusy}
                      showStageActions={false}
                      hasIdea={hasIdea}
                      onBusyChange={setGitOpBusy}
                      onFoldersUpdated={handleWorkstationFoldersUpdated}
                      onOpenCommitModal={(target) => setCommitFolderId(target.folderId)}
                      onOpenDeliveryModal={(target) => setDeliveryFolderId(target.folderId)}
                      onCompareBranch={handleCompareBranch}
                      onOpenFile={(fid, relPath) => void openFileTab(fid, relPath)}
                      onOpenInIdea={handleOpenFolderInIdea}
                      onAskAiResolveConflicts={onAddToChat ? handleAskAiResolveConflicts : undefined}
                      onNotify={onNotify}
                      onError={onError}
                    />
                    <GitLogView
                      projectId={project.projectId}
                      folder={activeGitFolder}
                      revision={gitSubViewRevision}
                      review={review}
                      verifyComments={verifyComments}
                      onAddToChat={onAddToChat}
                      onOpenFile={(fid, relPath) => void openFileTab(fid, relPath)}
                      onOpenCompareRange={(baseRef, targetRef) => {
                        setCompareRequest({ baseRef, targetRef, seq: Date.now() });
                        setChangesScope("compare");
                      }}
                    />
                  </>
                )}
              </div>
            ) : (
              <div class="wb-tree-scroll">
                {gitLoading && gitFolders.length === 0 ? (
                  <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在检查 Git 状态…")}</div>
                ) : (
                  gitFolders.map((gf) => {
                    const authorized = gf.repoRootAuthorized !== false;
                    const stagedFiles = gf.changes.filter((c) => c.staged);
                    const unstagedFiles = gf.changes.filter((c) => c.unstaged || c.untracked);
                    return (
                      <div key={gf.folderId} class="wb-git-folder">
                        <GitControlBar
                          projectId={project.projectId}
                          folder={gf}
                          busy={gitOpBusy}
                          hasIdea={hasIdea}
                          onBusyChange={setGitOpBusy}
                          onFoldersUpdated={handleWorkstationFoldersUpdated}
                          onOpenCommitModal={(target) => setCommitFolderId(target.folderId)}
                          onOpenDeliveryModal={(target) => setDeliveryFolderId(target.folderId)}
                          onCompareBranch={handleCompareBranch}
                          onOpenFile={(fid, relPath) => void openFileTab(fid, relPath)}
                          onOpenInIdea={handleOpenFolderInIdea}
                          onAskAiResolveConflicts={onAddToChat ? handleAskAiResolveConflicts : undefined}
                          onNotify={onNotify}
                          onError={onError}
                        />
                        {gf.isGitRepo ? (
                          <GitReviewCiBar
                            projectId={project.projectId}
                            folder={gf}
                            review={structuredReviews[gf.folderId] ?? null}
                            modelProvider={snapshot.model?.provider}
                            modelId={snapshot.model?.id}
                            onReviewChange={(rev) =>
                              setStructuredReviews((prev) => ({ ...prev, [gf.folderId]: rev }))
                            }
                            onJumpToFinding={(fid, relPath, line) => {
                              void openDiffTab(fid, relPath, line);
                            }}
                            onFixPrompt={handleDispatchReviewPrompt}
                            onNotify={onNotify}
                            onError={onError}
                          />
                        ) : null}

                        {gf.isGitRepo && !authorized ? (
                          <div class="wb-git-subroot-warn">
                            {uiText("当前目录位于 Git 仓库子目录（仓库根：{0}），仅授权目录为仓库根目录时支持暂存、放弃与提交。", gf.toplevelName || "")}
                          </div>
                        ) : null}

                        {gf.isGitRepo && gf.changes.length === 0 ? (
                          <div class="wb-empty-note" style={{ padding: "6px 12px 12px" }}>{uiText("工作区干净")}</div>
                        ) : null}

                        {stagedFiles.length > 0 ? (
                          <div class="wb-git-group">
                            <div class="wb-git-group-head">
                              <span>{uiText("已暂存更改")}</span>
                              <span class="wb-git-group-count">{stagedFiles.length}</span>
                            </div>
                            {stagedFiles.map((chg: GitChangedFile) => (
                              <div key={`${gf.folderId}:staged:${chg.path}`} class="wb-git-item-row">
                                <button
                                  type="button"
                                  class="wb-git-row"
                                  onClick={() => void openDiffTab(gf.folderId, chg.path)}
                                  data-tooltip={uiText("查看 {0} 的 Diff", chg.path)}
                                >
                                  <span class={`git-badge st-${chg.status[0] || "M"}`}>{chg.status[0] || "M"}</span>
                                  <span class="wb-git-path">{chg.path}</span>
                                </button>
                                <div class="wb-git-row-actions">
                                  <button
                                    type="button"
                                    class="wb-git-icon-btn"
                                    disabled={!authorized || gitOpBusy}
                                    onClick={() => void handleGitUnstageFile(gf.folderId, chg.path)}
                                    aria-label={uiText("取消暂存 {0}", chg.path)}
                                    data-tooltip={uiText("取消暂存")}
                                  >
                                    −
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {unstagedFiles.length > 0 ? (
                          <div class="wb-git-group">
                            <div class="wb-git-group-head">
                              <span>{uiText("未暂存更改")}</span>
                              <span class="wb-git-group-count">{unstagedFiles.length}</span>
                            </div>
                            {unstagedFiles.map((chg: GitChangedFile) => (
                              <div key={`${gf.folderId}:unstaged:${chg.path}`} class="wb-git-item-row">
                                <button
                                  type="button"
                                  class="wb-git-row"
                                  onClick={() => void openDiffTab(gf.folderId, chg.path)}
                                  data-tooltip={uiText("查看 {0} 的 Diff", chg.path)}
                                >
                                  <span class={`git-badge st-${chg.untracked ? "U" : chg.status[1] || chg.status[0] || "M"}`}>
                                    {chg.untracked ? "U" : chg.status}
                                  </span>
                                  <span class="wb-git-path">{chg.path}</span>
                                </button>
                                <div class="wb-git-row-actions">
                                  <button
                                    type="button"
                                    class="wb-git-icon-btn danger"
                                    disabled={!authorized || gitOpBusy}
                                    onClick={() =>
                                      setPendingGitDiscard({
                                        folderId: gf.folderId,
                                        folderName: gf.folderName,
                                        file: chg
                                      })
                                    }
                                    aria-label={uiText("放弃 {0} 的更改", chg.path)}
                                    data-tooltip={chg.untracked ? uiText("删除未跟踪文件") : uiText("放弃工作区修改")}
                                  >
                                    <UndoIcon size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    class="wb-git-icon-btn"
                                    disabled={!authorized || gitOpBusy}
                                    onClick={() => void handleGitStageFile(gf.folderId, chg.path)}
                                    aria-label={uiText("暂存 {0}", chg.path)}
                                    data-tooltip={uiText("暂存")}
                                  >
                                    +
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
          );
        })() : null}

        {isFileKindTab && activeFileTarget ? (
          <div class="wb-file-workspace">
            <div class="wb-preview-bar wb-file-topbar">
              {activeTab.kind === "external-file" ? (
                <span class="wb-external-badge">{uiText("项目外")}</span>
              ) : null}
              <span class="wb-preview-path" data-tooltip={absoluteImagePath ?? activeTab.absPath ?? activeTab.relPath}>
                {activeFile
                  ? activeFile.external
                    ? (activeFile.absPath || activeTab.absPath || activeFile.name)
                    : `${activeFile.folderName} / ${activeFile.relPath}`
                  : (activeTab.absPath || activeTab.relPath)}
                {activeTab.line && !isEditingActiveFile ? ` · ${uiText("第 {0} 行", activeTab.line)}` : ""}
              </span>
              {isDirtyActiveFile ? (
                <span class="wb-dirty-badge">{uiText("未保存")}</span>
              ) : null}
              <div class="wb-preview-actions">
                {activeFile?.kind === "markdown" && !isEditingActiveFile ? (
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
                {activeFile?.kind === "html" && !isEditingActiveFile ? (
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
                          void ensureHtmlPreviewUrl(activeTab.id, activeFileTarget).then((url) => {
                            if (url) window.open(url, "_blank", "noopener,noreferrer");
                          });
                        }}
                      >
                        <ExternalLinkIcon size={12} /> <span>{uiText("在浏览器中打开")}</span>
                      </button>
                    )}
                  </>
                ) : null}
                {isEditingActiveFile ? (
                  <>
                    <button
                      type="button"
                      class="btn-primary btn-xs"
                      disabled={!isDirtyActiveFile || Boolean(savingTabs[activeTab.id])}
                      data-tooltip="⌘S / Ctrl+S"
                      onClick={() => void saveActiveFile(activeTab.id, activeFileTarget, false, { exitAfterSave: true })}
                    >
                      <CheckIcon size={12} /> {savingTabs[activeTab.id] ? uiText("保存中…") : uiText("保存")}
                    </button>
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      disabled={Boolean(savingTabs[activeTab.id])}
                      onClick={() => {
                        if (isDirtyActiveFile) {
                          setPendingDiscard((cur) =>
                            cur?.tabId === activeTab.id && cur.action === "cancel"
                              ? null
                              : { tabId: activeTab.id, action: "cancel" }
                          );
                          return;
                        }
                        exitEditMode(activeTab.id, activeFileTarget);
                      }}
                    >
                      {isDirtyActiveFile ? uiText("取消") : uiText("退出编辑")}
                    </button>
                  </>
                ) : canEditActiveFile && activeFile ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => {
                      const tabId = activeTab.id;
                      editReturnViewRef.current[tabId] = {
                        mdSource: Boolean(mdSourceMode[tabId]),
                        htmlSource: Boolean(htmlSourceMode[tabId])
                      };
                      if (activeFile.kind === "markdown") {
                        setMdSourceMode((prev) => ({ ...prev, [tabId]: true }));
                      } else if (activeFile.kind === "html") {
                        setHtmlSourceMode((prev) => ({ ...prev, [tabId]: true }));
                      }
                      editingTabsRef.current[tabId] = true;
                      editDraftsRef.current[tabId] = activeFile.content ?? "";
                      setEditingTabs((prev) => ({ ...prev, [tabId]: true }));
                      setEditDrafts((prev) => ({ ...prev, [tabId]: activeFile.content ?? "" }));
                      setEditConflicts((prev) => ({ ...prev, [tabId]: "" }));
                      setExternalUpdatedTabs((prev) => ({ ...prev, [tabId]: false }));
                    }}
                  >
                    <PencilIcon size={12} /> {uiText("编辑")}
                  </button>
                ) : activeFile && (activeFile.readOnlyReason || activeFile.truncated) && (activeFile.kind === "text" || activeFile.kind === "markdown" || activeFile.kind === "html") ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled
                    data-tooltip={
                      activeFile.readOnlyReason
                        ? serverText(activeFile.readOnlyReason)
                        : uiText("文件超过 512 KB，暂不支持在线编辑")
                    }
                  >
                    <PencilIcon size={12} /> {uiText("编辑")}
                  </button>
                ) : null}
                <button
                  type="button"
                  class="btn-ghost-sm"
                  disabled={Boolean(refreshingTab[activeTab.id])}
                  aria-label={uiText("刷新文件内容")}
                  data-tooltip={uiText("刷新文件内容")}
                  onClick={() => {
                    if (isDirtyActiveFile) {
                      setPendingDiscard((cur) =>
                        cur?.tabId === activeTab.id && cur.action === "refresh"
                          ? null
                          : { tabId: activeTab.id, action: "refresh" }
                      );
                      return;
                    }
                    void refreshFileTab(activeTab.id, activeFileTarget);
                  }}
                >
                  <RefreshIcon size={12} />
                </button>
                {copyableFileValue !== undefined && !(activeFileTarget.kind === "external" && absoluteImagePath) ? (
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
                    <CopyIcon size={12} /> <span class="wb-topbar-label">{copiedId === activeTab.id ? uiText("已复制") : uiText(absoluteImagePath ? "复制完整路径" : "复制")}</span>
                  </button>
                ) : null}
                {activeFileTarget.kind === "project" && project ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void reveal(activeFileTarget.folderId, activeFileTarget.relPath)}
                    data-tooltip={revealLabel}
                  >
                    <FolderIcon size={12} /> <span class="wb-topbar-label">{revealLabel}</span>
                  </button>
                ) : null}
                {activeFileTarget.kind === "external" && activeFile?.external && activeFile.absPath ? (
                  <ActionMenu label={uiText("文件操作")} triggerClass="btn-ghost-sm" entries={() => {
                    const path = activeFile.absPath!;
                    return [
                      { label: revealLabel, onSelect: async () => {
                        try { await revealExternalFile(path); }
                        catch (error) { onError(error instanceof Error ? error.message : uiText("无法在文件管理器中打开此文件。")); }
                      } },
                      { label: uiText("复制完整路径"), onSelect: () => copyPath(path, "absolute") }
                    ];
                  }} />
                ) : null}
                {project ? <span class="wb-controls-sep" aria-hidden="true" /> : null}
                {renderTreeToggleButton()}
              </div>
            </div>

            <div
              ref={fileSplitRef}
              class={`wb-file-split ${treeRailVisible && !wbNarrow ? "has-tree" : ""}`}
              style={{ "--wb-tree-w": `${effectiveTreeRailWidth}px` } as Record<string, string>}
            >
            <div class="wb-preview-view wb-file-main">

            {editConflicts[activeTab.id] ? (
              <div class="wb-edit-banner is-warn" role="status">
                <span>{editConflicts[activeTab.id]}</span>
                <div class="wb-edit-banner-actions">
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() =>
                      void refreshFileTab(activeTab.id, activeFileTarget, {
                        discardDraft: true
                      })
                    }
                  >
                    {uiText("重新加载")}
                  </button>
                  <button
                    type="button"
                    class="btn-primary btn-xs"
                    disabled={Boolean(savingTabs[activeTab.id])}
                    onClick={() =>
                      void saveActiveFile(activeTab.id, activeFileTarget, true, { exitAfterSave: true })
                    }
                  >
                    {uiText("覆盖保存")}
                  </button>
                </div>
              </div>
            ) : externalUpdatedTabs[activeTab.id] ? (
              <div class="wb-edit-banner is-info" role="status">
                <span>{uiText("磁盘上的文件内容已更新，保留你的未保存修改。")}</span>
                <div class="wb-edit-banner-actions">
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() =>
                      void refreshFileTab(activeTab.id, activeFileTarget, {
                        discardDraft: true
                      })
                    }
                  >
                    {uiText("重新加载")}
                  </button>
                </div>
              </div>
            ) : pendingDiscard?.tabId === activeTab.id ? (
              <div class="wb-edit-banner is-warn" role="status">
                <span>
                  {pendingDiscard.action === "refresh"
                    ? uiText("当前有未保存修改，确定放弃修改并重新加载吗？")
                    : pendingDiscard.action === "cancel"
                      ? uiText("当前有未保存修改，确定放弃修改并退出编辑吗？")
                      : uiText("当前有未保存修改，确定放弃修改并关闭标签页吗？")}
                </span>
                <div class="wb-edit-banner-actions">
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => setPendingDiscard(null)}
                  >
                    {uiText("保留编辑")}
                  </button>
                  <button
                    type="button"
                    class="btn-primary btn-xs"
                    onClick={() => {
                      if (pendingDiscard.action === "refresh") {
                        void refreshFileTab(activeTab.id, activeFileTarget, {
                          discardDraft: true
                        });
                      } else if (pendingDiscard.action === "cancel") {
                        exitEditMode(activeTab.id, activeFileTarget);
                      } else {
                        closeDynamicTab(activeTab.id, true);
                      }
                    }}
                  >
                    {pendingDiscard.action === "refresh"
                      ? uiText("放弃并刷新")
                      : pendingDiscard.action === "cancel"
                        ? uiText("放弃修改")
                        : uiText("放弃并关闭")}
                  </button>
                </div>
              </div>
            ) : null}

            {loadingTab[activeTab.id] && !activeFile ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在读取文件内容…")}</div>
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : isEditingActiveFile && activeFile ? (
              <FileSourceEditor
                fileName={activeFile.name}
                value={activeEditDraft}
                focusLine={activeTab.line}
                wrapLines={activeFile.kind === "markdown"}
                disabled={Boolean(savingTabs[activeTab.id])}
                isDirty={isDirtyActiveFile}
                onChange={(nextVal) => {
                  editDraftsRef.current[activeTab.id] = nextVal;
                  setEditDrafts((prev) => ({ ...prev, [activeTab.id]: nextVal }));
                }}
                onSave={() =>
                  void saveActiveFile(activeTab.id, activeFileTarget, false, { exitAfterSave: false })
                }
                onCancel={() =>
                  exitEditMode(activeTab.id, activeFileTarget)
                }
              />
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
                projectId={activeFileTarget.kind === "project" ? activeFileTarget.projectId : undefined}
                line={activeTab.line}
                onPreviewImages={onPreviewImages}
              />
            ) : null}
          </div>
          {renderFileTreeRail()}
          </div>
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
                {project && activeTab.folderId && activeTab.relPath ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void reveal(activeTab.folderId!, activeTab.relPath!)}
                    data-tooltip={revealLabel}
                  >
                    <FolderIcon size={12} /> {revealLabel}
                  </button>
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
              <DiffViewer
                diff={activeDiff}
                oldLine={activeTab.line}
                path={toolPath(project?.folders.find(f => f.folderId === activeDiff.folderId)?.path ?? snapshot.cwd, activeDiff.relPath)}
                source="git"
                review={review}
                verify={verifyComments}
                onAdd={onAddToChat}
                aiFindings={(structuredReviews[activeDiff.folderId]?.findings ?? []).filter(
                  (f) => f.path === activeDiff.relPath.replace(/\\/g, "/")
                )}
                onFixAiFinding={(f) => handleDispatchReviewPrompt(buildSingleFindingPrompt(f), false)}
                onUpdateAiFindingStatus={(findingId, status) =>
                  void handleUpdateAiFinding(activeDiff.folderId, findingId, status)
                }
                fullContext={fullDiffContext}
                onToggleFullContext={(next) => {
                  fullDiffContextRef.current = next;
                  setFullDiffContext(next);
                  if (activeTab.folderId && activeTab.relPath) {
                    void openDiffTab(activeTab.folderId, activeTab.relPath, activeTab.line);
                  }
                }}
                onLoadContextSlice={
                  project
                    ? (sLine, eLine) =>
                        fetchProjectFileSlice(project.projectId, activeDiff.folderId, activeDiff.relPath, sLine, eLine)
                          .then((res) => res.lines)
                          .catch(() => null)
                    : undefined
                }
                hunkBusy={gitOpBusy}
                onHunkAction={
                  project && gitFolders.find((f) => f.folderId === activeDiff.folderId)?.repoRootAuthorized !== false
                    ? async (layer, diffVersion, hunkId) => {
                        setGitOpBusy(true);
                        try {
                          const fn = layer === "git-staged" ? unstageProjectGitHunk : stageProjectGitHunk;
                          const res = await fn(project.projectId, {
                            folderId: activeDiff.folderId,
                            relPath: activeDiff.relPath,
                            diffVersion,
                            hunkId
                          });
                          setGitFolders(res.folders);
                          await openDiffTab(activeDiff.folderId, activeDiff.relPath);
                          onNotify?.(
                            layer === "git-staged" ? uiText("已取消暂存该 Hunk") : uiText("已暂存该 Hunk"),
                            "info"
                          );
                        } catch (err) {
                          onError(err instanceof Error ? serverText(err.message) : uiText("Hunk 暂存操作失败"));
                          await openDiffTab(activeDiff.folderId, activeDiff.relPath);
                        } finally {
                          setGitOpBusy(false);
                        }
                      }
                    : undefined
                }
              />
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
                {activeTurnDiff ? <TurnFileRevertBadge item={activeTurnDiff} /> : null}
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
                {activeTurnDiffTarget && activeTab.folderId && activeTab.relPath && !(activeTurnDiff?.kind === "deleted" && !activeTurnDiff.reverted) ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openFileTab(activeTab.folderId!, activeTab.relPath!)}
                  >
                    {uiText("打开源文件")}
                  </button>
                ) : activeTurnDiffTarget?.external ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => void openExternalFileTab(activeTab.turnDiff!.rawPath)}
                  >
                    {uiText("打开 / 编辑")}
                  </button>
                ) : null}
                {activeTurnDiffTarget && activeTurnDiff?.revertible && !activeTurnDiff.reverted ? (
                  <button
                    type="button"
                    class="btn-ghost-sm wb-revert-btn"
                    disabled={!canRevertTurnFile}
                    onClick={() => {
                      const td = activeTurnDiffTarget;
                      const tabId = activeTab.id;
                      setPendingFileRevert({
                        key: currentFileRevertKey, path: td.rawPath,
                        run: async () => {
                          if (!isCurrentTurnDiffTarget(latestSnapshot.current, td)) return;
                          setRevertingTabId(tabId);
                          setFileRevertResult(null);
                          try {
                            const result = await executeTurnFileRevert({
                              sessionKey: td.sessionKey,
                              turnId: td.turnId,
                              expectedEntryId: td.assistantLeafEntryId ?? td.userEntryId,
                              path: td.rawPath,
                              folderId: td.folderId,
                              relPath: td.relPath,
                              onReverted: () => onTurnFilesReverted?.(),
                              onNotify
                            });
                            if (result) setFileRevertResult({ key: tabId, result });
                            await loadTurnDiffTab(tabId, td);
                          } finally {
                            setRevertingTabId("");
                          }
                        }
                      });
                    }}
                  >
                    <UndoIcon size={12} /> {revertingTabId === activeTab.id ? uiText("撤销中…") : uiText("撤销此文件")}
                  </button>
                ) : null}
                {activeTurnDiffTarget ? <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() => void loadTurnDiffTab(activeTab.id, activeTurnDiffTarget)}
                >
                  <RefreshIcon size={12} /> {uiText("刷新")}
                </button> : null}
              </div>
            </div>

            {renderFileRevertConfirmation()}
            {activeTurnDiffTarget ? renderRevertNotice(activeTab.id) : null}
            {!activeTurnDiffTarget ? (
              <div class="wb-empty-note" role="status" style={{ padding: "16px" }}>{uiText(UNVERIFIED_TURN)}</div>
            ) : loadingTab[activeTab.id] ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在生成 Diff…")}</div>
            ) : tabExternalBlocked[activeTab.id] ? (
              <ExternalBoundaryNotice
                filePath={activeTab.turnDiff.rawPath}
                project={project}
                onManageProject={onManageProject}
                onOpenExternal={() => void openExternalFileTab(activeTab.turnDiff!.rawPath)}
              />
            ) : tabErrors[activeTab.id] ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeTurnDiff ? (
              <DiffViewer
                path={activeTurnDiff.path} source={activeTab.turnDiff.turnId} review={review} verify={verifyComments} onAdd={onAddToChat}
                diff={activeTurnDiff}
                fullContext={fullDiffContext}
                onToggleFullContext={(next) => {
                  fullDiffContextRef.current = next;
                  setFullDiffContext(next);
                  if (activeTab.turnDiff) {
                    void loadTurnDiffTab(activeTab.id, activeTab.turnDiff);
                  }
                }}
                note={activeTurnDiff.note ? serverText(activeTurnDiff.note) : undefined}
                emptyMessage={uiText("本轮前后文件内容无文本差异。")}
              />
            ) : null}
          </div>
        ) : null}
        {activeTab.kind === "subagent" && activeTab.runId ? (
          <div class="wb-preview-view wb-subagent-pane">
            <div class="wb-preview-bar">
              <UsersIcon size={13} />
              <span class="subagent-role-badge">{activeSubagentDetail?.role || activeTab.subagentRole || "subagent"}</span>
              {activeSubagentDetail?.model ? <span class="subagent-model-chip">{activeSubagentDetail.model}</span> : null}
              <span class="wb-preview-path" data-tooltip={activeSubagentDetail?.task || activeTab.subagentTask}>
                {activeSubagentDetail?.task || activeTab.subagentTask || activeTab.runId}
              </span>
              <div class="wb-preview-actions">
                {activeSubagentDetail && (activeSubagentDetail.status === "queued" || activeSubagentDetail.status === "running") ? (
                  <button
                    type="button"
                    class="btn-ghost-sm danger"
                    disabled={cancellingSubagentId === activeTab.runId}
                    onClick={() => {
                      if (onCancelSubagent) {
                        onCancelSubagent(activeTab.runId!);
                      } else {
                        void cancelSubagentRun(snapshot.sessionKey, activeTab.runId!);
                      }
                    }}
                  >
                    <StopIcon size={12} /> {uiText("取消执行")}
                  </button>
                ) : null}
                <button
                  type="button"
                  class="btn-ghost-sm"
                  onClick={() =>
                    void fetchSubagentDetail(snapshot.sessionKey, activeTab.runId!)
                      .then((res) => setSubagentDetails((prev) => ({ ...prev, [activeTab.runId!]: res.run })))
                      .catch((err) => setTabErrors((prev) => ({ ...prev, [activeTab.id]: err instanceof Error ? err.message : uiText("刷新失败") })))
                  }
                >
                  <RefreshIcon size={12} /> {uiText("刷新")}
                </button>
              </div>
            </div>

            {loadingTab[activeTab.id] && !activeSubagentDetail ? (
              <div class="wb-empty-note" style={{ padding: "16px" }}>{uiText("正在加载子 Agent 运行详情…")}</div>
            ) : tabErrors[activeTab.id] && !activeSubagentDetail ? (
              <div class="turn-error-box" style={{ margin: "12px" }}>{tabErrors[activeTab.id]}</div>
            ) : activeSubagentDetail ? (
              <div class="wb-preview-scroll wb-subagent-scroll">
                <div class="wb-subagent-summary">
                  <div class="wb-subagent-meta-row">
                    <span class={`subagent-status-pill is-${activeSubagentDetail.status}`}>
                      {subagentStatusLabel(activeSubagentDetail.status)}
                    </span>
                    {activeSubagentDetail.worktreeBranch ? (
                      <span class="mini-tag" title={activeSubagentDetail.worktreePath || activeSubagentDetail.worktreeBranch}>
                        <GitBranchIcon size={11} /> {activeSubagentDetail.worktreeBranch}
                      </span>
                    ) : null}
                    {activeSubagentDetail.resumable ? (
                      <span class="mini-tag">
                        {uiText("可续跑 · 第 {0} 轮", activeSubagentDetail.turnCount ?? 1)}
                      </span>
                    ) : null}
                    {activeSubagentDetail.thinking ? (
                      <span class="mini-tag">thinking: {activeSubagentDetail.thinking}</span>
                    ) : null}
                    {activeSubagentDetail.tools.map((tool) => (
                      <code key={tool} class="cfg-tool-chip">{tool}</code>
                    ))}
                  </div>
                  <div class="wb-subagent-task-box">{activeSubagentDetail.task}</div>
                </div>

                {activeSubagentDetail.summaryOnly && <p class="wb-empty-note">{uiText("历史记录仅保存任务摘要和输出预览。")}</p>}
                {activeSubagentDetail.errorMessage ? (
                  <div class="turn-error-box" style={{ margin: "10px 0" }}>{activeSubagentDetail.errorMessage}</div>
                ) : null}

                {activeSubagentDetail.toolCalls.length > 0 ? (
                  <details class="wb-subagent-tools" open={activeSubagentDetail.status === "running"}>
                    <summary>{uiText("工具调用记录 ({0})", activeSubagentDetail.toolCalls.length)}</summary>
                    <div class="wb-subagent-tool-list">
                      {activeSubagentDetail.toolCalls.map((tc) => (
                        <div key={tc.outputKey || tc.toolCallId} class={`wb-subagent-tool-row is-${tc.status}`}>
                          <code>{tc.toolName}</code>
                          <span class="wb-subagent-tool-summary" title={tc.argsPreview}>{tc.argsPreview}</span>
                          <span class="mini-tag">{tc.status}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}

                {activeSubagentDetail.thinkingText?.trim() ? (
                  <details class="wb-subagent-thinking">
                    <summary>{uiText("思考过程")}</summary>
                    <pre class="wb-subagent-thinking-pre">{activeSubagentDetail.thinkingText}</pre>
                  </details>
                ) : null}

                <div class="wb-md-preview wb-subagent-output">
                  {activeSubagentDetail.outputText.trim() ? (
                    <SafeMarkdown
                      text={activeSubagentDetail.outputText}
                      streaming={activeSubagentDetail.status === "running"}
                    />
                  ) : (
                    <div class="wb-empty-note">
                      {activeSubagentDetail.status === "running" || activeSubagentDetail.status === "queued"
                        ? uiText("子 Agent 正在思考与执行工具…")
                        : uiText("无文本输出")}
                    </div>
                  )}
                </div>

                {activeSubagentDetail.resumable &&
                !activeSubagentDetail.summaryOnly &&
                activeSubagentDetail.status !== "running" &&
                activeSubagentDetail.status !== "queued" ? (
                  <div class="wb-subagent-followup">
                    <input
                      type="text"
                      class="ui-input"
                      value={subagentFollowUpText}
                      disabled={subagentFollowUpBusy}
                      placeholder={uiText("向该子 Agent 发送纠偏或续跑指令…")}
                      onInput={(e) => setSubagentFollowUpText((e.target as HTMLInputElement).value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.isComposing && subagentFollowUpText.trim() && !subagentFollowUpBusy) {
                          e.preventDefault();
                          const msg = subagentFollowUpText.trim();
                          const targetRunId = activeSubagentDetail.runId;
                          setSubagentFollowUpBusy(true);
                          setSubagentFollowUpText("");
                          void messageSubagentRun(snapshot.sessionKey, targetRunId, msg)
                            .then(() => fetchSubagentDetail(snapshot.sessionKey, targetRunId))
                            .then(({ run }) => setSubagentDetails((prev) => ({ ...prev, [targetRunId]: run })))
                            .catch((err) => onError(err instanceof Error ? err.message : uiText("发送子 Agent 续跑指令失败")))
                            .finally(() => setSubagentFollowUpBusy(false));
                        }
                      }}
                    />
                    <button
                      type="button"
                      class="btn-primary-sm"
                      disabled={!subagentFollowUpText.trim() || subagentFollowUpBusy}
                      onClick={() => {
                        const msg = subagentFollowUpText.trim();
                        if (!msg || subagentFollowUpBusy) return;
                        const targetRunId = activeSubagentDetail.runId;
                        setSubagentFollowUpBusy(true);
                        setSubagentFollowUpText("");
                        void messageSubagentRun(snapshot.sessionKey, targetRunId, msg)
                          .then(() => fetchSubagentDetail(snapshot.sessionKey, targetRunId))
                          .then(({ run }) => setSubagentDetails((prev) => ({ ...prev, [targetRunId]: run })))
                          .catch((err) => onError(err instanceof Error ? err.message : uiText("发送子 Agent 续跑指令失败")))
                          .finally(() => setSubagentFollowUpBusy(false));
                      }}
                    >
                      {subagentFollowUpBusy ? uiText("执行中…") : uiText("继续指令")}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {project && activeCommitFolder ? (
        <GitCommitModal
          projectId={project.projectId}
          folder={activeCommitFolder}
          preferredModel={
            snapshot.model
              ? { provider: snapshot.model.provider, modelId: snapshot.model.id }
              : undefined
          }
          onClose={() => setCommitFolderId(null)}
          onFoldersRefreshed={setGitFolders}
          onCommitted={(folders, summary, shortHash) => {
            setGitFolders(folders);
            setCommitFolderId(null);
            onNotify?.(uiText("已提交 {0}：{1}", shortHash, summary), "info");
          }}
        />
      ) : null}

      {project && activeDeliveryFolder ? (
        <GitDeliveryModal
          projectId={project.projectId}
          folder={activeDeliveryFolder}
          onClose={() => setDeliveryFolderId(null)}
          onNotify={onNotify}
        />
      ) : null}

      {pendingGitDiscard ? (
        <div
          class="git-modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !gitOpBusy) setPendingGitDiscard(null);
          }}
        >
          <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("确认放弃工作区更改")}>
            <div class="git-modal-head">
              <h3 class="git-modal-title">
                {pendingGitDiscard.file.untracked ? uiText("确认删除未跟踪文件？") : uiText("确认放弃工作区修改？")}
              </h3>
            </div>
            <div class="git-modal-meta">
              <span>{uiText("目录：{0}", pendingGitDiscard.folderName)}</span>
            </div>
            <div class="git-commit-files">
              <div class="git-commit-file-line">
                <span class={`git-badge st-${pendingGitDiscard.file.untracked ? "U" : pendingGitDiscard.file.status[0] || "M"}`}>
                  {pendingGitDiscard.file.untracked ? "U" : pendingGitDiscard.file.status}
                </span>
                <span>{pendingGitDiscard.file.path}</span>
              </div>
            </div>
            <div class="wb-empty-note" style={{ margin: 0, lineHeight: 1.5 }}>
              {pendingGitDiscard.file.untracked
                ? uiText("该文件尚未被 Git 跟踪，此操作将永久删除磁盘上的文件且无法恢复。")
                : uiText("此操作将丢弃该文件尚未暂存的本地改动，并恢复为暂存区 / HEAD 的内容。")}
            </div>
            <div class="git-modal-footer">
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={gitOpBusy}
                onClick={() => setPendingGitDiscard(null)}
              >
                {uiText("取消")}
              </button>
              <button
                type="button"
                class="btn-danger-sm"
                disabled={gitOpBusy}
                onClick={() => void confirmGitDiscardFile()}
              >
                {gitOpBusy
                  ? uiText("处理中…")
                  : pendingGitDiscard.file.untracked
                    ? uiText("确认永久删除")
                    : uiText("确认放弃修改")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {tabContextMenu ? (() => {
        const targetIdx = dynamicTabs.findIndex((t) => t.id === tabContextMenu.tabId);
        if (targetIdx < 0) return null;
        const targetTab = dynamicTabs[targetIdx]!;
        const canCloseTarget = dynamicTabs.length > 1 || targetTab.kind !== "files";
        const otherIds = dynamicTabs.filter((t) => t.id !== targetTab.id).map((t) => t.id);
        const leftIds = dynamicTabs.slice(0, targetIdx).map((t) => t.id);
        const rightIds = dynamicTabs.slice(targetIdx + 1).map((t) => t.id);
        const allIds = dynamicTabs.map((t) => t.id);
        const canCloseAll = dynamicTabs.length > 1 || dynamicTabs[0]?.kind !== "files";

        return visible && typeof document !== "undefined" ? createPortal(
          <div
            ref={tabContextMenuRef}
            class="wb-tab-context-menu"
            role="menu"
            aria-label={uiText("标签页操作菜单")}
            style={{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }}
          >
            <button
              type="button"
              role="menuitem"
              class="wb-tab-ctx-item"
              disabled={!canCloseTarget}
              onClick={() => {
                setTabContextMenu(null);
                closeDynamicTab(targetTab.id);
              }}
            >
              <span>{uiText("关闭当前标签")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              class="wb-tab-ctx-item"
              disabled={otherIds.length === 0}
              onClick={() => {
                setTabContextMenu(null);
                closeManyDynamicTabs(otherIds, targetTab.id);
              }}
            >
              <span>{uiText("关闭其他标签")}</span>
              {otherIds.length > 0 ? <span class="wb-tab-ctx-count mono">{otherIds.length}</span> : null}
            </button>
            <button
              type="button"
              role="menuitem"
              class="wb-tab-ctx-item"
              disabled={leftIds.length === 0}
              onClick={() => {
                setTabContextMenu(null);
                closeManyDynamicTabs(leftIds, targetTab.id);
              }}
            >
              <span>{uiText("关闭左侧标签")}</span>
              {leftIds.length > 0 ? <span class="wb-tab-ctx-count mono">{leftIds.length}</span> : null}
            </button>
            <button
              type="button"
              role="menuitem"
              class="wb-tab-ctx-item"
              disabled={rightIds.length === 0}
              onClick={() => {
                setTabContextMenu(null);
                closeManyDynamicTabs(rightIds, targetTab.id);
              }}
            >
              <span>{uiText("关闭右侧标签")}</span>
              {rightIds.length > 0 ? <span class="wb-tab-ctx-count mono">{rightIds.length}</span> : null}
            </button>
            <div class="wb-tab-ctx-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="wb-tab-ctx-item is-danger"
              disabled={!canCloseAll}
              onClick={() => {
                setTabContextMenu(null);
                closeManyDynamicTabs(allIds);
              }}
            >
              <span>{uiText("关闭全部标签")}</span>
            </button>
          </div>,
          document.body
        ) : null;
      })() : null}
    </aside>
  );
}
