import crypto from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { inspectProjectTrust, resolveAgentDir, resolvePiSessionDir } from "../pi/discovery.js";
import { PiRpcProcess } from "../pi/rpc-process.js";
import { ExecutionPolicy } from "./execution-policy.js";
import { perfStart } from "./perf-log.js";
import { applyGlobalDefaultContextWindowToModels } from "../pi/settings-store.js";
import { listProjectSessions, moveSessionFile, sessionLocationPath } from "../pi/session-store.js";
import { readSessionFileRawMarkdown } from "../pi/session-export.js";
import {
  sanitizeModelInfo,
  sessionUiStateId,
  STANDALONE_SCOPE_ID,
  type ActiveSessionSummary,
  type BatchManageSessionFailure,
  type BatchManageSessionItem,
  type BatchManageSessionsResult,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type HistoricalSessionMeta,
  type ProjectFolder,
  type RawPiModel,
  type RegisteredProject,
  type SafeModelInfo,
  type SessionLibrary,
  type SessionLibraryAction,
  type SessionLocation,
  type SessionPermissionMode,
  type SessionUiStatePatchRequest,
  type SessionUiStateSnapshot,
  type SessionWorktreeContext,
  type WorktreeBringBackResult,
  type WorktreeCleanupCheck,
  type WorktreeDiffSummary,
  type WorktreeRecord,
  type WorktreeSetupRunResult,
  type WorktreeSetupScriptInfo,
  type WsServerMessage
} from "../shared/types.js";
import { extractDisplayedUserText, extractImagesContent } from "./turn-aggregator.js";
import { hashProjectId } from "./auth.js";
import { loadPersistedProjects, savePersistedProjects, type DetachedSession } from "./projects-store.js";
import { SessionLibraryWatcher, type SessionWatchTarget } from "./session-library-watcher.js";
import { SessionUiStateStore } from "./session-ui-state.js";
import { SessionRuntime } from "./session-runtime.js";
import { RepoMapIndexManager } from "./repo-map-index.js";
import { TaskBoardStore } from "./task-board-store.js";
import { StructuredReviewStore } from "./structured-review.js";
import { purgeSavedChatImages } from "./markdown-image-preview.js";
import { reconcileInterruptedCheckpointJournals } from "./turn-file-store.js";
import { runWorktreeCreateHooks } from "./hooks-engine.js";
import { LspManager } from "./lsp-manager.js";
import { BgProcessManager } from "./bg-process-manager.js";
import { OsSandboxManager } from "./os-sandbox.js";
import {
  bringBackWorktree,
  createIsolatedWorktree,
  inspectWorktreeCleanup,
  inspectWorktreeDiff,
  inspectWorktreeSetupScript,
  parseWorktreeFolderId,
  removeIsolatedWorktree,
  runWorktreeSetupScript,
  worktreeFolderId
} from "./worktree-manager.js";
import { WorktreeStore } from "./worktree-store.js";

export interface RuntimeManagerOptions {
  piBin: string;
  piVersion?: string;
  idleTimeoutMs: number;
  /** Max unwatched idle `ready` runtimes kept warm via LRU (defaults to 3 when idleTimeoutMs > 0; 0 disables). */
  maxIdleRuntimes?: number;
  /** Shorter idle TTL for unwatched empty drafts (defaults to min(idleTimeoutMs, 60s) when idleTimeoutMs > 0). */
  unusedDraftIdleTimeoutMs?: number;
  sessionDirOverride?: string;
  agentDirOverride?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  projectsFilePath?: string;
  sessionUiStateFilePath?: string;
  worktreesFilePath?: string;
  worktreesDir?: string;
  standaloneWorkspaceDir?: string;
}

interface InternalFolderRecord {
  folder: ProjectFolder;
  sessionDir: string;
  isCustomSharedDir: boolean;
}

interface InternalProjectRecord {
  project: RegisteredProject;
  folderRecords: Map<string, InternalFolderRecord>;
}

const DEFAULT_MAX_IDLE_RUNTIMES = 3;
const DEFAULT_UNUSED_DRAFT_IDLE_MS = 60_000;
const MAX_UNWATCHED_UNUSED_DRAFTS = 1;
const VIEWER_DISCONNECT_EVICT_DELAY_MS = 5_000;

function sessionOwnerKey(meta: { sessionId: string; fileName: string }): string {
  return `${meta.sessionId}:${meta.fileName}`;
}

/**
 * Multi-project daemon runtime manager:
 * - Supports multi-folder Projects with an explicit default/primary folder (`cwd`)
 * - Persists projects to `projects.json` when configured
 * - Enforces single-writer per-session `SessionRuntime`
 * - Lazily spawns Pi only for active sessions (never for every historical session)
 * - Passes sibling folders to Pi via `--append-system-prompt`
 * - Reclaims idle non-busy Pi subprocesses after `idleTimeoutMs`
 */
export class RuntimeManager {
  private readonly projectFolderListeners = new Set<(projects: RegisteredProject[]) => void>();
  private projects = new Map<string, InternalProjectRecord>();
  private removedProjectFolders = new Set<string>();
  private sessionOwners = new Map<string, string>(); // `${sessionId}:${fileName}` -> owner projectId
  private detachedSessions = new Map<string, DetachedSession[]>();
  private runtimes = new Map<string, SessionRuntime>();
  private viewerCounts = new Map<string, number>();
  private sessionFileIndex = new Map<string, string>(); // `${projectId}:${filePath}` -> sessionKey
  private movingFiles = new Set<string>();
  private listeners = new Set<(msg: WsServerMessage) => void>();
  private viewerEvictTimer: NodeJS.Timeout | null = null;
  private evictionInFlight: Promise<string[]> | null = null;
  private evictionQueued = false;
  private evictionQueuedExclude?: string;
  private shuttingDown = false;
  private readonly maxIdleRuntimes: number;
  private readonly unusedDraftIdleTimeoutMs: number;
  private readonly sessionLibraryWatcher = new SessionLibraryWatcher(
    (projectId, locations) => {
      if (this.projects.has(projectId)) this.emitBroadcast({ type: "sessions_changed", projectId, locations });
    },
    (file) => {
      for (const runtime of this.runtimes.values()) {
        if (runtime.isBusy && runtime.currentSessionFile && resolve(runtime.currentSessionFile) === file) return true;
      }
      return false;
    }
  );
  private idleTimer: NodeJS.Timeout | null = null;
  private draftCounter = 0;
  private modelsSnapshotCache: { sig: string; models: SafeModelInfo[]; cachedAt: number } | null = null;
  private modelsProbeInFlight: Promise<SafeModelInfo[]> | null = null;
  private readonly sessionUiState: SessionUiStateStore;
  readonly worktreeStore: WorktreeStore;
  readonly execution: ExecutionPolicy;
  readonly lspManager: LspManager;
  readonly repoMapIndex: RepoMapIndexManager;
  readonly taskBoards: TaskBoardStore;
  readonly structuredReviews: StructuredReviewStore;
  readonly osSandbox: OsSandboxManager;
  readonly bgProcesses: BgProcessManager;
  readonly verifyArtifactsDir: string;
  readonly subagentSessionsDir: string;
  private daemonPort?: number;

  setDaemonPort(port: number): void {
    this.daemonPort = port;
  }

  getDaemonPort(): number | undefined {
    return this.daemonPort;
  }

  notifyTaskBoardUpdated(projectId: string, folderId?: string, boardId?: string): void {
    this.emitBroadcast({
      type: "task_board_updated",
      projectId,
      ...(folderId ? { folderId } : {}),
      ...(boardId ? { boardId } : {})
    });
  }

  publishExecutionSettings() {
    for (const runtime of this.runtimes.values()) runtime.emitExecution();
  }
  readonly worktreesBaseDir: string;
  readonly options: RuntimeManagerOptions;

  constructor(options: RuntimeManagerOptions) {
    this.options = options;
    const stateDirFromProjects = options.projectsFilePath ? dirname(options.projectsFilePath) : undefined;
    this.execution = new ExecutionPolicy(stateDirFromProjects);
    this.lspManager = new LspManager({ agentDirOverride: options.agentDirOverride });
    this.repoMapIndex = new RepoMapIndexManager();
    this.taskBoards = new TaskBoardStore();
    this.structuredReviews = new StructuredReviewStore();
    this.osSandbox = new OsSandboxManager({ agentDirOverride: options.agentDirOverride });
    this.bgProcesses = new BgProcessManager({ osSandbox: this.osSandbox });
    this.verifyArtifactsDir = stateDirFromProjects
      ? join(stateDirFromProjects, "verification-artifacts")
      : join(tmpdir(), "pi-web-verify-artifacts");
    this.subagentSessionsDir = stateDirFromProjects
      ? join(stateDirFromProjects, "subagent-sessions")
      : join(tmpdir(), "pi-web-subagent-sessions");
    const uiStatePath =
      options.sessionUiStateFilePath ??
      (stateDirFromProjects ? join(stateDirFromProjects, "session-ui-state.json") : undefined);
    this.sessionUiState = new SessionUiStateStore(uiStatePath);
    const worktreesFilePath =
      options.worktreesFilePath ??
      (stateDirFromProjects ? join(stateDirFromProjects, "worktrees.json") : undefined);
    this.worktreesBaseDir =
      options.worktreesDir ??
      (stateDirFromProjects ? join(stateDirFromProjects, "worktrees") : join(tmpdir(), "pi-web-worktrees"));
    this.worktreeStore = new WorktreeStore(worktreesFilePath);
    this.worktreeStore.scanOrphans(this.worktreesBaseDir);
    if (options.projectsFilePath) {
      const persisted = loadPersistedProjects(options.projectsFilePath);
      this.removedProjectFolders = new Set(persisted.removedProjectFolders);
      for (const [key, ownerId] of Object.entries(persisted.sessionOwners)) {
        this.sessionOwners.set(key, ownerId);
      }
      for (const item of persisted.projects) {
        if (item.detachedSessions) this.detachedSessions.set(item.projectId, item.detachedSessions);
        const folderRecords = new Map<string, InternalFolderRecord>();
        const hydratedFolders: ProjectFolder[] = [];
        for (const f of item.folders) {
          const fr = this.buildFolderRecord(f.path, f.addedAt, f.folderId, f.name);
          folderRecords.set(fr.folder.folderId, fr);
          hydratedFolders.push(fr.folder);
        }
        if (hydratedFolders.length === 0) continue;
        const defaultFr = folderRecords.get(item.defaultFolderId) ?? folderRecords.values().next().value!;
        const project: RegisteredProject = {
          projectId: item.projectId,
          name: item.name,
          cwd: defaultFr.folder.path,
          defaultFolderId: defaultFr.folder.folderId,
          folders: hydratedFolders,
          addedAt: item.addedAt,
          lastOpenedAt: item.lastOpenedAt,
          trustNotice: defaultFr.folder.trustNotice
        };
        this.projects.set(project.projectId, { project, folderRecords });
      }
    }
    if (options.standaloneWorkspaceDir) this.configureStandaloneWorkspace(options.standaloneWorkspaceDir);
    this.syncProjectWatches();

    // Startup crash recovery for any interrupted §7.2 Checkpoint journals
    if (stateDirFromProjects) {
      const authorizedRoots: string[] = [];
      for (const rec of this.projects.values()) {
        for (const f of rec.project.folders) authorizedRoots.push(f.path);
      }
      for (const wt of this.worktreeStore.list()) {
        if (wt.worktreePath) authorizedRoots.push(wt.worktreePath);
      }
      reconcileInterruptedCheckpointJournals(join(stateDirFromProjects, "checkpoint-journal"), authorizedRoots);
    }

    this.maxIdleRuntimes =
      options.maxIdleRuntimes !== undefined
        ? Math.max(0, Math.floor(options.maxIdleRuntimes))
        : options.idleTimeoutMs > 0
          ? DEFAULT_MAX_IDLE_RUNTIMES
          : 0;
    this.unusedDraftIdleTimeoutMs =
      options.unusedDraftIdleTimeoutMs !== undefined
        ? Math.max(0, Math.floor(options.unusedDraftIdleTimeoutMs))
        : options.idleTimeoutMs > 0
          ? Math.min(options.idleTimeoutMs, DEFAULT_UNUSED_DRAFT_IDLE_MS)
          : 0;

    if (options.idleTimeoutMs > 0) {
      const interval = Math.min(30_000, Math.max(1000, Math.floor(options.idleTimeoutMs / 3)));
      this.idleTimer = setInterval(() => {
        void this.reclaimIdleRuntimes();
      }, interval);
      this.idleTimer.unref();
    }
  }

  private configureStandaloneWorkspace(path: string): void {
    try {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      if (!lstatSync(path).isDirectory()) throw new Error("无项目会话的工作目录不可用。");
      const record = this.buildFolderRecord(realpathSync(path), Date.now(), STANDALONE_SCOPE_ID, "无项目会话");
      this.projects.set(STANDALONE_SCOPE_ID, {
        project: {
          projectId: STANDALONE_SCOPE_ID,
          cwd: record.folder.path,
          name: record.folder.name,
          defaultFolderId: record.folder.folderId,
          folders: [record.folder],
          addedAt: record.folder.addedAt,
          lastOpenedAt: 0,
          trustNotice: record.folder.trustNotice
        },
        folderRecords: new Map([[record.folder.folderId, record]])
      });
    } catch (error) {
      console.warn("[pi-web] 无法初始化无项目会话的工作目录", error);
    }
  }

  onBroadcast(listener: (msg: WsServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onProjectFoldersChanged(listener: (projects: RegisteredProject[]) => void): () => void {
    this.projectFolderListeners.add(listener);
    return () => this.projectFolderListeners.delete(listener);
  }

  private emitBroadcast(msg: WsServerMessage): void {
    for (const listener of this.listeners) {
      listener(msg);
    }
  }

  private syncProjectWatches(): void {
    const targets: SessionWatchTarget[] = [];
    for (const [projectId, record] of this.projects) {
      const roots = new Set(Array.from(record.folderRecords.values(), (folder) => folder.sessionDir));
      for (const wt of this.worktreeStore.list(projectId)) {
        if (wt.status === "orphan" || !existsSync(wt.worktreePath)) continue;
        roots.add(this.buildWorktreeFolderRecord(wt).sessionDir);
      }
      for (const root of roots) {
        for (const location of ["active", "archive", "trash"] as const) {
          targets.push({ directory: sessionLocationPath(root, location), projectId, location });
        }
      }
    }
    this.sessionLibraryWatcher.sync(targets);
    if (this.projectFolderListeners.size) {
      const projects = this.getProjects();
      for (const listener of this.projectFolderListeners) listener(projects);
    }
  }

  private recordSessionOwner(
    projectId: string,
    sessionId?: string | null,
    sessionFile?: string | null
  ): void {
    if (!sessionId || !sessionFile) return;
    const ownerKey = sessionOwnerKey({ sessionId, fileName: basename(sessionFile) });
    if (this.sessionOwners.get(ownerKey) === projectId) return;
    this.sessionOwners.set(ownerKey, projectId);
    this.persistProjects();
  }

  getSessionUiState(): SessionUiStateSnapshot {
    return this.sessionUiState.getSnapshot();
  }

  patchSessionUiState(patch: SessionUiStatePatchRequest): SessionUiStateSnapshot {
    const next = this.sessionUiState.applyPatch(patch);
    this.emitBroadcast({ type: "session_ui_state_updated", state: next });
    return next;
  }

  private observeRuntime(runtime: SessionRuntime): void {
    let previous = "";
    runtime.on("broadcast", (msg) => {
      this.emitBroadcast(msg);
      if (msg.type === "task_finished" || msg.type === "dialog_request") {
        const resolvedFile = runtime.currentSessionFile && resolve(runtime.currentSessionFile);
        const uiId = sessionUiStateId(runtime.projectId, resolvedFile, runtime.currentSessionId);
        if (uiId) {
          const reason =
            msg.type === "dialog_request"
              ? "waiting_input"
              : msg.outcome === "error"
                ? "error"
                : "completed";
          const nextUi = this.sessionUiState.recordActivity(uiId, reason);
          this.emitBroadcast({ type: "session_ui_state_updated", state: nextUi });
        }
      }
      if (msg.type !== "snapshot" && msg.type !== "state_patch" && msg.type !== "turn_upsert"
        && msg.type !== "dialog_request" && msg.type !== "dialog_resolved" && msg.type !== "queue_update") return;
      const sessionId = runtime.currentSessionId;
      const sessionFile = runtime.currentSessionFile && resolve(runtime.currentSessionFile);
      const status = runtime.libraryStatus;
      const signature = `${sessionId}:${sessionFile}:${status.isActiveInWeb}:${status.isLoaded}:${status.canUnload}:${status.activeStatus}`;
      if (sessionFile) {
        this.sessionFileIndex.set(`${runtime.projectId}:${sessionFile}`, runtime.sessionKey);
        this.recordSessionOwner(runtime.projectId, sessionId, sessionFile);
        const boundWt = this.worktreeStore.findByWorktreePath(runtime.cwd);
        if (
          boundWt &&
          boundWt.projectId === runtime.projectId &&
          (boundWt.nativeSessionFile !== sessionFile || (sessionId && boundWt.sessionId !== sessionId))
        ) {
          this.worktreeStore.upsert({
            ...boundWt,
            nativeSessionFile: sessionFile,
            ...(sessionId ? { sessionId } : {})
          });
        }
      }
      if (!sessionId || previous === signature) return;
      previous = signature;
      this.emitBroadcast({ type: "session_status", sessionKey: runtime.sessionKey, projectId: runtime.projectId,
        sessionId, sessionFile, ...status });
    });
  }

  private persistProjects(): void {
    if (!this.options.projectsFilePath) return;
    try {
      savePersistedProjects(
        this.options.projectsFilePath,
        this.getProjects(),
        this.removedProjectFolders,
        this.sessionOwners,
        this.detachedSessions
      );
    } catch {
      // Do not fail runtime operations on non-fatal persistence errors
    }
  }

  private findProjectsWithFolder(
    folderPath: string
  ): Array<{ record: InternalProjectRecord; folderRecord: InternalFolderRecord }> {
    const matches: Array<{ record: InternalProjectRecord; folderRecord: InternalFolderRecord }> = [];
    for (const record of this.projects.values()) {
      for (const folderRecord of record.folderRecords.values()) {
        if (folderRecord.folder.path === folderPath) {
          matches.push({ record, folderRecord });
          break;
        }
      }
    }
    return matches;
  }

  private pickFallbackOwnerProjectId(
    folderPath: string,
    candidates: InternalProjectRecord[]
  ): string | undefined {
    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0]!.project.projectId;
    const sorted = [...candidates].sort((a, b) => {
      const aPrimary = a.project.cwd === folderPath ? 0 : 1;
      const bPrimary = b.project.cwd === folderPath ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      if (a.project.addedAt !== b.project.addedAt) return a.project.addedAt - b.project.addedAt;
      return a.project.projectId.localeCompare(b.project.projectId);
    });
    return sorted[0]?.project.projectId;
  }

  private isSessionOwnedByProject(
    projectId: string,
    folderPath: string,
    meta: Pick<HistoricalSessionMeta, "sessionId" | "fileName" | "projectId">
  ): boolean {
    if (meta.projectId) {
      return meta.projectId === projectId;
    }
    const recordedOwner = this.sessionOwners.get(sessionOwnerKey(meta));
    if (recordedOwner) {
      return recordedOwner === projectId;
    }
    const sharingProjects = this.findProjectsWithFolder(folderPath).map((m) => m.record);
    return this.pickFallbackOwnerProjectId(folderPath, sharingProjects) === projectId;
  }

  private claimUnownedSessionsForFolders(folderPaths: string[]): void {
    for (const folderPath of folderPaths) {
      const matching = this.findProjectsWithFolder(folderPath);
      if (matching.length === 0) continue;
      const ownerProjectId = this.pickFallbackOwnerProjectId(
        folderPath,
        matching.map((m) => m.record)
      );
      const ownerFolder = matching.find((m) => m.record.project.projectId === ownerProjectId)?.folderRecord;
      if (!ownerProjectId || !ownerFolder) continue;

      for (const location of ["active", "archive", "trash"] as const) {
        const list = listProjectSessions(
          folderPath,
          ownerFolder.sessionDir,
          ownerFolder.isCustomSharedDir,
          location
        );
        for (const meta of list) {
          if (meta.projectId) continue;
          const key = sessionOwnerKey(meta);
          if (!this.sessionOwners.has(key)) {
            this.sessionOwners.set(key, ownerProjectId);
          }
        }
      }
    }
  }

  private resolveAuthorizedSessionForProject(
    projectId: string,
    folder: InternalFolderRecord,
    sessionIdOrFile: string,
    location: SessionLocation,
    fileName?: string
  ): Omit<HistoricalSessionMeta, "isActiveInWeb"> | null {
    if (
      !sessionIdOrFile ||
      sessionIdOrFile.includes("/") ||
      sessionIdOrFile.includes("\\") ||
      sessionIdOrFile.includes("..")
    ) {
      return null;
    }
    const owned = listProjectSessions(
      folder.folder.path,
      folder.sessionDir,
      folder.isCustomSharedDir,
      location
    ).filter((s) => this.isSessionOwnedByProject(projectId, folder.folder.path, s));
    return (
      owned.find(
        fileName === undefined
          ? (s) => s.sessionId === sessionIdOrFile || s.fileName === sessionIdOrFile
          : (s) => s.sessionId === sessionIdOrFile && s.fileName === fileName
      ) ?? null
    );
  }

  private standaloneScopeForDirectory(path: string): RegisteredProject | undefined {
    const scope = this.getStandaloneScope();
    if (!scope) return undefined;
    const child = relative(scope.cwd, path);
    if (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child)) return scope;
    return undefined;
  }

  private validateDirectory(rawDir: string, allowManagedDirectory = false): string {
    const resolved = resolve(rawDir);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`项目目录不存在或不是文件夹：${resolved}`);
    }
    const canonical = realpathSync(resolved);
    if (!allowManagedDirectory && this.standaloneScopeForDirectory(canonical)) {
      throw new Error("无项目会话的工作目录由 Pi Studio 管理，不能添加到项目。");
    }
    return canonical;
  }

  private buildFolderRecord(
    canonicalPath: string,
    addedAt = Date.now(),
    forcedFolderId?: string,
    forcedName?: string
  ): InternalFolderRecord {
    const { sessionDir, isCustomSharedDir } = resolvePiSessionDir(canonicalPath, {
      sessionDirOverride: this.options.sessionDirOverride,
      agentDir: this.options.agentDirOverride
    });
    const trustNotice = inspectProjectTrust(canonicalPath, this.options.agentDirOverride);
    const folderId = forcedFolderId || hashProjectId(canonicalPath);
    return {
      folder: {
        folderId,
        path: canonicalPath,
        name: forcedName || basename(canonicalPath) || canonicalPath,
        addedAt,
        trustNotice
      },
      sessionDir,
      isCustomSharedDir
    };
  }

  private syncProjectPrimaryFolder(record: InternalProjectRecord): void {
    const primary =
      record.folderRecords.get(record.project.defaultFolderId) ??
      record.folderRecords.values().next().value;
    if (!primary) return;
    record.project.defaultFolderId = primary.folder.folderId;
    record.project.cwd = primary.folder.path;
    record.project.trustNotice = primary.folder.trustNotice;
    // Keep the default primary folder pinned first while preserving relative order of the rest.
    const rest = Array.from(record.folderRecords.values()).filter(
      (r) => r.folder.folderId !== primary.folder.folderId
    );
    record.folderRecords.clear();
    record.folderRecords.set(primary.folder.folderId, primary);
    for (const r of rest) {
      record.folderRecords.set(r.folder.folderId, r);
    }
    record.project.folders = Array.from(record.folderRecords.values()).map((r) => r.folder);
  }

  private buildExtraSystemPrompt(project: RegisteredProject, activeFolderPath: string): string | undefined {
    const siblings = project.folders.filter((f) => f.path !== activeFolderPath);
    if (siblings.length === 0) return undefined;
    const lines = [
      `Workspace project "${project.name}" includes multiple local directories.`,
      `Primary working directory (cwd): ${activeFolderPath}`,
      `Additional project directories:`,
      ...siblings.map((f) => `- ${f.name}: ${f.path}`),
      `You may inspect or work across these directories when relevant to the user's request.`
    ];
    return lines.join("\n");
  }

  private allocateProjectId(path: string): string {
    // The original folder can be detached while its project keeps its identity.
    let id = hashProjectId(path);
    while (this.projects.has(id)) id = crypto.randomBytes(6).toString("hex");
    return id;
  }

  registerProject(rawDir: string): RegisteredProject;
  registerProject(rawDir: string, implicit: boolean): RegisteredProject | null;
  registerProject(rawDir: string, implicit = false): RegisteredProject | null {
    const canonical = this.validateDirectory(rawDir, implicit);
    const scope = this.standaloneScopeForDirectory(canonical);
    if (scope) return scope;
    const now = Date.now();

    // If any existing project already contains this folder, reuse and refresh it
    for (const existing of this.projects.values()) {
      for (const fr of existing.folderRecords.values()) {
        if (fr.folder.path === canonical) {
          const refreshed = this.buildFolderRecord(canonical, fr.folder.addedAt, fr.folder.folderId, fr.folder.name);
          existing.folderRecords.set(fr.folder.folderId, refreshed);
          existing.project.lastOpenedAt = now;
          this.syncProjectPrimaryFolder(existing);
          if (refreshed.sessionDir !== fr.sessionDir) this.syncProjectWatches();
          this.persistProjects();
          return existing.project;
        }
      }
    }

    if (implicit && this.removedProjectFolders.has(canonical)) return null;

    const projectId = this.allocateProjectId(canonical);
    const folderRecord = this.buildFolderRecord(canonical, now, hashProjectId(canonical));
    const folderRecords = new Map<string, InternalFolderRecord>([[folderRecord.folder.folderId, folderRecord]]);
    const project: RegisteredProject = {
      projectId,
      name: folderRecord.folder.name,
      cwd: canonical,
      defaultFolderId: folderRecord.folder.folderId,
      folders: [folderRecord.folder],
      addedAt: now,
      lastOpenedAt: now,
      trustNotice: folderRecord.folder.trustNotice
    };
    this.projects.set(projectId, { project, folderRecords });
    this.syncProjectWatches();
    this.removedProjectFolders.delete(canonical);
    this.persistProjects();
    return project;
  }

  createProject(input: { name?: string; folders: string[]; defaultFolderPath?: string }): RegisteredProject {
    if (!Array.isArray(input.folders) || input.folders.length === 0) {
      throw new Error("请至少添加一个本地目录。");
    }
    const now = Date.now();
    const canonicalList: string[] = [];
    const seen = new Set<string>();
    for (const raw of input.folders) {
      if (typeof raw !== "string" || !raw.trim()) continue;
      const canonical = this.validateDirectory(raw.trim());
      if (!seen.has(canonical)) {
        seen.add(canonical);
        canonicalList.push(canonical);
      }
    }
    if (canonicalList.length === 0) {
      throw new Error("请至少添加一个有效的本地目录。");
    }

    let defaultPath = canonicalList[0]!;
    if (input.defaultFolderPath?.trim()) {
      const requestedDefault = this.validateDirectory(input.defaultFolderPath.trim());
      if (seen.has(requestedDefault)) {
        defaultPath = requestedDefault;
      }
    }

    const projectId = this.allocateProjectId(defaultPath);

    const folderRecords = new Map<string, InternalFolderRecord>();
    const folders: ProjectFolder[] = [];
    for (const path of canonicalList) {
      const fr = this.buildFolderRecord(path, now);
      folderRecords.set(fr.folder.folderId, fr);
      folders.push(fr.folder);
    }

    const defaultFr = Array.from(folderRecords.values()).find((r) => r.folder.path === defaultPath) ?? folderRecords.values().next().value!;
    const trimmedName = input.name?.trim();
    const project: RegisteredProject = {
      projectId,
      name: trimmedName || defaultFr.folder.name,
      cwd: defaultFr.folder.path,
      defaultFolderId: defaultFr.folder.folderId,
      folders,
      addedAt: now,
      lastOpenedAt: now,
      trustNotice: defaultFr.folder.trustNotice
    };

    const record: InternalProjectRecord = { project, folderRecords };
    this.syncProjectPrimaryFolder(record);
    this.claimUnownedSessionsForFolders(canonicalList);
    this.projects.set(projectId, record);
    this.syncProjectWatches();
    for (const folder of record.project.folders) this.removedProjectFolders.delete(folder.path);
    this.persistProjects();
    return record.project;
  }

  updateProject(projectId: string, patch: { name?: string; defaultFolderId?: string }): RegisteredProject {
    this.requireRegisteredProject(projectId);
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const name = patch.name?.trim();
    if (name === "") throw new Error("项目名称不能为空。");
    if (typeof patch.defaultFolderId === "string" && patch.defaultFolderId) {
      if (!record.folderRecords.has(patch.defaultFolderId)) {
        throw new Error(`指定的默认目录不在该项目中：${patch.defaultFolderId}`);
      }
      if (patch.defaultFolderId !== record.project.defaultFolderId) {
        this.claimUnownedSessionsForFolders(record.project.folders.map((f) => f.path));
      }
      record.project.defaultFolderId = patch.defaultFolderId;
    }
    if (name) record.project.name = name;
    record.project.lastOpenedAt = Date.now();
    this.syncProjectPrimaryFolder(record);
    this.persistProjects();
    return record.project;
  }

  addFolderToProject(projectId: string, rawDir: string, makeDefault = false, reconnect = false): RegisteredProject {
    this.requireRegisteredProject(projectId);
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const canonical = this.validateDirectory(rawDir);
    if (reconnect && (canonical !== rawDir || makeDefault || !this.detachedSessions.get(projectId)?.some(s => s.cwd === rawDir))) {
      throw new Error("原目录已变化，请在管理项目目录中核对后重新添加。");
    }
    const existing = Array.from(record.folderRecords.values()).find((fr) => fr.folder.path === canonical);
    if (existing) {
      if (makeDefault && existing.folder.folderId !== record.project.defaultFolderId) {
        this.claimUnownedSessionsForFolders(record.project.folders.map((f) => f.path));
        record.project.defaultFolderId = existing.folder.folderId;
      }
      this.syncProjectPrimaryFolder(record);
      this.persistProjects();
      return record.project;
    }

    this.claimUnownedSessionsForFolders(makeDefault ? [...record.project.folders.map(f => f.path), canonical] : [canonical]);
    const fr = this.buildFolderRecord(canonical, Date.now());
    const previousLinks = this.detachedSessions.get(projectId);
    if (reconnect && previousLinks?.some(s => s.cwd === canonical &&
        dirname(s.filePath) !== sessionLocationPath(fr.sessionDir, s.location))) {
      throw new Error("会话存储位置已变化，请先核对 Pi 的会话目录设置。");
    }
    const retained = previousLinks?.filter(s => s.cwd !== canonical) ?? [];
    const next = { project: { ...record.project, lastOpenedAt: Date.now() }, folderRecords: new Map(record.folderRecords) };
    next.folderRecords.set(fr.folder.folderId, fr);
    if (makeDefault) next.project.defaultFolderId = fr.folder.folderId;
    const removed = new Set(this.removedProjectFolders);
    removed.delete(canonical);
    this.commitFolderChange(record, next, retained, removed);
    this.syncProjectWatches();
    for (const rt of this.runtimes.values()) {
      if (rt.projectId === projectId) rt.syncAuthorizedRoots();
    }
    if (previousLinks?.some(s => s.cwd === canonical)) this.emitBroadcast({ type: "sessions_changed" });
    return record.project;
  }

  private commitFolderChange(
    record: InternalProjectRecord,
    next: InternalProjectRecord,
    links: DetachedSession[],
    removed: Set<string>
  ): void {
    const { projectId } = record.project;
    this.syncProjectPrimaryFolder(next);
    const detached = new Map(this.detachedSessions);
    if (links.length) detached.set(projectId, links);
    else detached.delete(projectId);
    if (this.options.projectsFilePath) {
      const projects = this.getProjects().map(p => p.projectId === projectId ? next.project : p);
      try {
        savePersistedProjects(this.options.projectsFilePath, projects, removed, this.sessionOwners, detached);
      } catch {
        throw new Error("无法保存项目目录和会话记录，目录设置未更改。");
      }
    }
    this.detachedSessions = detached;
    this.removedProjectFolders = removed;
    record.folderRecords = next.folderRecords;
    Object.assign(record.project, next.project);
  }

  async removeFolderFromProject(projectId: string, folderId: string): Promise<RegisteredProject> {
    this.requireRegisteredProject(projectId);
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    if (record.folderRecords.size <= 1) {
      throw new Error("项目至少需要保留一个目录，无法移除最后一个目录。");
    }
    const removed = record.folderRecords.get(folderId);
    if (!removed) {
      throw new Error(`目录不存在于当前项目中：${folderId}`);
    }
    const cwd = removed.folder.path;
    const closing = [...this.runtimes.values()].filter(rt => rt.projectId === projectId && rt.cwd === cwd);
    if (closing.some(rt => !rt.canMoveSession || rt.waitingInput || rt.currentTuiTerminalId)) {
      throw new Error("请等此目录中的任务结束并关闭会话的 Pi 终端后再移除目录。");
    }
    this.claimUnownedSessionsForFolders(record.project.folders.map(f => f.path));
    const links = [...(this.detachedSessions.get(projectId) ?? [])];
    for (const location of ["active", "archive", "trash"] as const) {
      for (const meta of listProjectSessions(cwd, removed.sessionDir, removed.isCustomSharedDir, location)) {
        if (!this.isSessionOwnedByProject(projectId, cwd, meta)) continue;
        if (this.movingFiles.size && this.movingFiles.has(realpathSync(meta.filePath))) throw new Error("会话正在移动，请稍后重试。");
        const { sessionId, filePath, name, createdAt, modifiedAt, messageCount } = meta;
        links.push({ cwd, location, sessionId, filePath, name, createdAt, modifiedAt, messageCount });
      }
    }
    // Commit the directory change and its history links together before closing runtimes.
    const next = { project: { ...record.project }, folderRecords: new Map(record.folderRecords) };
    next.folderRecords.delete(folderId);
    this.commitFolderChange(record, next, links, this.removedProjectFolders);
    for (const rt of closing) this.runtimes.delete(rt.sessionKey);
    for (const [file, key] of this.sessionFileIndex) {
      if (!this.runtimes.has(key)) this.sessionFileIndex.delete(file);
    }
    this.syncProjectWatches();
    for (const rt of this.runtimes.values()) {
      if (rt.projectId === projectId) rt.syncAuthorizedRoots();
    }
    await Promise.all(closing.map(rt => rt.shutdown("stopped")));
    for (const rt of closing) this.emitBroadcast({ type: "session_closed", sessionKey: rt.sessionKey });
    this.emitBroadcast({ type: "sessions_changed" });
    return record.project;
  }

  async removeProject(projectId: string): Promise<void> {
    this.requireRegisteredProject(projectId);
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const busy = Array.from(this.runtimes.values()).filter(
      (rt) => rt.projectId === projectId && (rt.isBusy || rt.waitingInput)
    );
    if (busy.length > 0) {
      throw new Error("该项目仍有运行中或等待确认的会话，请先停止生成后再移除项目。");
    }
    const removedProjectFolders = new Set(this.removedProjectFolders);
    for (const folder of record.project.folders) removedProjectFolders.add(folder.path);
    const remainingFolderPaths = new Set<string>();
    for (const [id, other] of this.projects) {
      if (id === projectId) continue;
      for (const fr of other.folderRecords.values()) {
        remainingFolderPaths.add(fr.folder.path);
      }
    }
    const sessionKeysToKeep = new Set<string>();
    if (remainingFolderPaths.size > 0) {
      for (const fr of record.folderRecords.values()) {
        if (!remainingFolderPaths.has(fr.folder.path)) continue;
        for (const location of ["active", "archive", "trash"] as const) {
          const list = listProjectSessions(
            fr.folder.path,
            fr.sessionDir,
            fr.isCustomSharedDir,
            location
          );
          for (const meta of list) {
            sessionKeysToKeep.add(sessionOwnerKey(meta));
          }
        }
      }
    }
    const nextSessionOwners = new Map(this.sessionOwners);
    for (const [key, ownerId] of nextSessionOwners) {
      if (ownerId === projectId && !sessionKeysToKeep.has(key)) nextSessionOwners.delete(key);
    }
    if (this.options.projectsFilePath) {
      const remaining = this.getProjects().filter((project) => project.projectId !== projectId);
      try {
        savePersistedProjects(this.options.projectsFilePath, remaining, removedProjectFolders, nextSessionOwners, this.detachedSessions);
      } catch {
        throw new Error("无法保存项目移除状态，请检查 Pi Studio 数据目录的写入权限。");
      }
    }
    this.removedProjectFolders = removedProjectFolders;
    this.sessionOwners = nextSessionOwners;
    this.projects.delete(projectId);
    this.detachedSessions.delete(projectId);
    this.syncProjectWatches();

    const toClose = Array.from(this.runtimes.values()).filter((rt) => rt.projectId === projectId);
    for (const rt of toClose) this.runtimes.delete(rt.sessionKey);
    for (const key of Array.from(this.sessionFileIndex.keys())) {
      if (key.startsWith(`${projectId}:`)) {
        this.sessionFileIndex.delete(key);
      }
    }
    await Promise.all(toClose.map((rt) => rt.shutdown("stopped")));
  }

  getProjects(): RegisteredProject[] {
    return Array.from(this.projects.values())
      .map((r) => r.project)
      .filter(project => project.projectId !== STANDALONE_SCOPE_ID)
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  }

  getStandaloneScope(): RegisteredProject | undefined {
    return this.projects.get(STANDALONE_SCOPE_ID)?.project;
  }

  private requireRegisteredProject(projectId: string): void {
    if (projectId === STANDALONE_SCOPE_ID) throw new Error("此操作需要一个已登记的项目。");
  }

  getProject(projectId: string): { project: RegisteredProject } | undefined {
    const rec = this.projects.get(projectId);
    return rec ? { project: rec.project } : undefined;
  }

  private buildWorktreeFolderRecord(wt: WorktreeRecord): InternalFolderRecord {
    return this.buildFolderRecord(
      wt.worktreePath,
      wt.createdAt,
      worktreeFolderId(wt.worktreeId),
      `Worktree · ${wt.branchName}`
    );
  }

  private buildWorktreeContext(wt: WorktreeRecord): SessionWorktreeContext {
    let setupScriptPending = false;
    try {
      const script = inspectWorktreeSetupScript(wt.worktreePath, wt.setupScriptApprovedHash, wt.setupScriptRanAt);
      setupScriptPending = Boolean(script && !script.alreadyApproved);
    } catch {
      setupScriptPending = false;
    }
    return {
      worktreeId: wt.worktreeId,
      folderId: worktreeFolderId(wt.worktreeId),
      worktreePath: wt.worktreePath,
      branchName: wt.branchName,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      sourceFolderId: wt.sourceFolderId,
      sourceRepoRoot: wt.sourceRepoRoot,
      status: wt.status,
      ...(wt.taskLabel ? { taskLabel: wt.taskLabel } : {}),
      setupScriptPending
    };
  }

  private buildIsolatedWorktreeProjectGetter(
    projectId: string,
    wt: WorktreeRecord,
    wtFolder: ProjectFolder
  ): () => RegisteredProject | undefined {
    return () => {
      const base = this.projects.get(projectId)?.project;
      if (!base) return undefined;
      return {
        ...base,
        cwd: wt.worktreePath,
        defaultFolderId: wtFolder.folderId,
        folders: [wtFolder]
      };
    };
  }

  getProjectFolder(projectId: string, folderId?: string): InternalFolderRecord | undefined {
    const rec = this.projects.get(projectId);
    if (!rec) return undefined;
    if (folderId) {
      const wtId = parseWorktreeFolderId(folderId);
      if (wtId) {
        const wt = this.worktreeStore.get(wtId);
        if (wt && wt.projectId === projectId && existsSync(wt.worktreePath)) {
          return this.buildWorktreeFolderRecord(wt);
        }
        return undefined;
      }
      return rec.folderRecords.get(folderId);
    }
    return rec.folderRecords.get(rec.project.defaultFolderId) ?? rec.folderRecords.values().next().value;
  }

  listSessionsForProject(projectId: string, location: SessionLocation = "active"): HistoricalSessionMeta[] {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }

    const activeByFile = new Map<string, SessionRuntime>();
    const activeById = new Map<string, SessionRuntime>();
    for (const rt of this.runtimes.values()) {
      if (rt.projectId !== projectId) continue;
      if (rt.currentSessionFile) activeByFile.set(resolve(rt.currentSessionFile), rt);
      if (rt.currentSessionId) activeById.set(rt.currentSessionId, rt);
    }

    const dedup = new Map<string, HistoricalSessionMeta>();
    for (const fr of record.folderRecords.values()) {
      const rawList = listProjectSessions(fr.folder.path, fr.sessionDir, fr.isCustomSharedDir, location);
      for (const meta of rawList) {
        if (
          activeById.get(meta.sessionId)?.projectId === projectId &&
          !this.sessionOwners.has(sessionOwnerKey(meta))
        ) {
          this.recordSessionOwner(projectId, meta.sessionId, meta.filePath);
        }
        if (!this.isSessionOwnedByProject(projectId, fr.folder.path, meta)) continue;
        const canonicalFile = resolve(meta.filePath);
        if (dedup.has(canonicalFile)) continue;
        const active = location === "active" ? activeByFile.get(canonicalFile) : undefined;
        const status = active?.libraryStatus ?? { isActiveInWeb: false, isLoaded: false, canUnload: false };
        dedup.set(canonicalFile, {
          ...meta,
          folderId: fr.folder.folderId,
          folderName: fr.folder.name,
          ...status,
          activeSessionKey: active?.sessionKey
        });
      }
    }

    for (const wt of this.worktreeStore.list(projectId)) {
      if (wt.status === "orphan" || !existsSync(wt.worktreePath)) continue;
      const fr = this.buildWorktreeFolderRecord(wt);
      const rawList = listProjectSessions(fr.folder.path, fr.sessionDir, fr.isCustomSharedDir, location);
      for (const meta of rawList) {
        const canonicalFile = resolve(meta.filePath);
        if (dedup.has(canonicalFile)) continue;
        const active = location === "active" ? activeByFile.get(canonicalFile) : undefined;
        const status = active?.libraryStatus ?? { isActiveInWeb: false, isLoaded: false, canUnload: false };
        dedup.set(canonicalFile, {
          ...meta,
          folderId: fr.folder.folderId,
          folderName: fr.folder.name,
          ...status,
          activeSessionKey: active?.sessionKey,
          worktreeId: wt.worktreeId,
          worktreeBranch: wt.branchName,
          worktreeStatus: wt.status
        });
      }
    }

    for (const link of this.detachedSessions.get(projectId) ?? []) {
      if (link.location !== location || dedup.has(link.filePath)) continue;
      const { location: _, ...meta } = link;
      dedup.set(link.filePath, {
        ...meta, projectId, detached: true, fileName: basename(link.filePath), firstMessage: "",
        folderId: hashProjectId(link.cwd), folderName: basename(link.cwd),
        isActiveInWeb: false, isLoaded: false, canUnload: false
      });
    }
    return Array.from(dedup.values()).sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  }

  getSessionLibrary(projectId: string): SessionLibrary {
    return {
      archive: this.listSessionsForProject(projectId, "archive"),
      trash: this.listSessionsForProject(projectId, "trash")
    };
  }

  async manageSession(
    projectId: string,
    folderId: string,
    sessionId: string,
    from: SessionLocation,
    action: SessionLibraryAction,
    fileName?: string,
    emitChanged = true
  ): Promise<void> {
    const destination = action === "archive" && from === "active" ? "archive"
      : action === "trash" && from !== "trash" ? "trash"
      : action === "restore" && from !== "active" ? "active"
      : (action === "purge" && from === "trash") || (action === "delete" && fileName) ? "purge"
      : undefined;
    if (!destination) throw new Error("此位置不支持该会话操作。");
    const folder = this.getProjectFolder(projectId, folderId);
    const meta =
      folder &&
      this.resolveAuthorizedSessionForProject(
        projectId,
        folder,
        sessionId,
        from,
        fileName
      );
    if (!folder || !meta) throw new Error("在当前项目中找不到指定的会话。");

    const file = realpathSync(meta.filePath);
    const original = destination === "purge" ? lstatSync(meta.filePath, { bigint: true }) : undefined;
    if (this.movingFiles.has(file)) throw new Error("会话正在移动，请稍后重试。");
    const runtimes = [...this.runtimes.values()].filter((runtime) => runtime.currentSessionFile
      && (runtime.currentSessionFile === meta.filePath || (existsSync(runtime.currentSessionFile)
        && realpathSync(runtime.currentSessionFile) === file)));
    if (runtimes.some((runtime) => !runtime.canMoveSession)) {
      throw new Error("请等当前任务结束并关闭会话的 Pi 终端后再操作。");
    }
    this.movingFiles.add(file);
    try {
      await Promise.all(runtimes.map(async (runtime) => {
        this.runtimes.delete(runtime.sessionKey);
        for (const [index, key] of this.sessionFileIndex) {
          if (key === runtime.sessionKey) this.sessionFileIndex.delete(index);
        }
        await runtime.shutdown();
      }));
      if (original) {
        const current = lstatSync(meta.filePath, { bigint: true });
        if (!original.isFile() || current.dev !== original.dev || current.ino !== original.ino) {
          throw new Error("会话文件已变化，请刷新后重试。");
        }
      }
      moveSessionFile(folder.sessionDir, meta.fileName, from, destination);
      if (destination === "purge") {
        const stateDir = this.options.projectsFilePath ? dirname(this.options.projectsFilePath)
          : join(resolveAgentDir(this.options.agentDirOverride), ".pi-studio-state");
        await purgeSavedChatImages(stateDir, { projectId, sessionId: meta.sessionId, cwd: folder.folder.path })
          .catch(() => { /* The native session has already been deleted. */ });
        if (this.sessionOwners.delete(sessionOwnerKey(meta))) {
          this.persistProjects();
        }
        const uiId = sessionUiStateId(projectId, meta.filePath, meta.sessionId);
        if (uiId) {
          const nextUi = this.sessionUiState.pruneDeleted(uiId);
          this.emitBroadcast({ type: "session_ui_state_updated", state: nextUi });
        }
      }
    } finally {
      this.movingFiles.delete(file);
      for (const runtime of runtimes) {
        this.emitBroadcast({ type: "session_closed", sessionKey: runtime.sessionKey });
      }
    }
    if (emitChanged) {
      this.emitBroadcast({ type: "sessions_changed", projectId });
    }
  }

  async manageSessionsBatch(
    projectId: string,
    items: BatchManageSessionItem[],
    from: SessionLocation,
    action: SessionLibraryAction
  ): Promise<BatchManageSessionsResult> {
    const succeeded: BatchManageSessionItem[] = [];
    const failed: BatchManageSessionFailure[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const dedupKey = `${item.folderId}\0${item.sessionId}\0${item.fileName}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      try {
        await this.manageSession(projectId, item.folderId, item.sessionId, from, action, item.fileName, false);
        succeeded.push(item);
      } catch (error) {
        failed.push({
          ...item,
          error: error instanceof Error ? error.message : "会话操作失败。"
        });
      }
    }
    if (succeeded.length > 0) {
      this.emitBroadcast({ type: "sessions_changed", projectId });
    }
    return {
      succeeded,
      failed,
      library: this.getSessionLibrary(projectId)
    };
  }

  async cloneSession(projectId: string, folderId: string, sessionId: string, fileName?: string): Promise<SessionRuntime> {
    const folder = this.getProjectFolder(projectId, folderId);
    const source =
      folder &&
      this.resolveAuthorizedSessionForProject(
        projectId,
        folder,
        sessionId,
        "active",
        fileName
      );
    if (!folder || !source) throw new Error("在当前项目中找不到指定的会话。");
    const file = realpathSync(source.filePath);
    if (this.movingFiles.has(file)) throw new Error("会话正在移动，请稍后重试。");
    this.movingFiles.add(file);
    const rpc = new PiRpcProcess({
      piBin: this.options.piBin,
      cwd: folder.folder.path, sessionFile: source.filePath, sessionDir: folder.sessionDir,
      agentDir: this.options.agentDirOverride, offline: true,
      extraArgs: ["--no-extensions", "--no-mcp"]
    });
    let clonedId: string | undefined;
    try {
      await rpc.start();
      const cloned = await rpc.sendCommand<{ cancelled: boolean }>({ type: "clone" });
      if (cloned.cancelled) throw new Error("Pi 已取消创建会话副本。");
      const state = await rpc.sendCommand<{ sessionId?: string; sessionFile?: string }>({ type: "get_state" });
      if (!state.sessionId || state.sessionId === source.sessionId) throw new Error("Pi 未返回新的会话。");
      clonedId = state.sessionId;
      const clonedFileName = state.sessionFile
        ? basename(state.sessionFile)
        : listProjectSessions(folder.folder.path, folder.sessionDir, folder.isCustomSharedDir, "active")
            .find((s) => s.sessionId === clonedId)?.fileName;
      if (clonedFileName) {
        this.sessionOwners.set(sessionOwnerKey({ sessionId: clonedId, fileName: clonedFileName }), projectId);
        this.persistProjects();
      }
    } finally {
      await rpc.shutdown();
      this.movingFiles.delete(file);
    }
    return this.resumeSession(projectId, clonedId);
  }

  /**
   * Forks an existing session at `req.entryId` inside a short-lived isolated `--no-extensions --no-mcp` RPC
   * process so other tabs observing the original `SessionRuntime` remain completely unaffected.
   */
  async forkSession(sessionKey: string, req: ForkSessionRequest): Promise<ForkSessionResponse> {
    const runtime = this.runtimes.get(sessionKey);
    if (!runtime) {
      throw new Error("找不到源会话运行时。");
    }
    const sourceFile = runtime.currentSessionFile;
    if (!sourceFile || !existsSync(sourceFile)) {
      throw new Error("当前会话尚未写入历史文件，无法执行原生分叉；请直接编辑发送。");
    }
    const rec = this.projects.get(runtime.projectId);
    if (!rec) {
      throw new Error("找不到会话所属项目。");
    }
    const boundWt = this.worktreeStore.findByWorktreePath(runtime.cwd);
    const ownerFolder =
      (boundWt && boundWt.projectId === runtime.projectId && existsSync(boundWt.worktreePath)
        ? this.buildWorktreeFolderRecord(boundWt)
        : undefined) ??
      Array.from(rec.folderRecords.values()).find((f) => f.folder.path === runtime.cwd) ??
      this.getProjectFolder(runtime.projectId);
    if (!ownerFolder) {
      throw new Error("找不到会话对应的工作目录。");
    }

    const entryId = typeof req.entryId === "string" ? req.entryId.trim() : "";
    if (!entryId) {
      throw new Error("请提供要分叉的消息节点 ID。");
    }

    const fileReal = realpathSync(sourceFile);
    if (this.movingFiles.has(fileReal)) {
      throw new Error("会话正在变更，请稍后重试。");
    }
    this.movingFiles.add(fileReal);

    const rpc = new PiRpcProcess({
      piBin: this.options.piBin,
      cwd: ownerFolder.folder.path,
      sessionFile: sourceFile,
      sessionDir: ownerFolder.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: true,
      extraArgs: ["--no-extensions", "--no-mcp"]
    });

    let forkedId: string | undefined;
    let forkedFile: string | undefined;
    let selectedText = "";
    let selectedImages: ForkSessionResponse["images"];
    let hadParent = false;
    let draftFallback = false;

    try {
      await rpc.start();
      const entriesRes = await rpc.sendCommand<{ entries?: Array<Record<string, unknown>> }>({ type: "get_entries" });
      const entries = Array.isArray(entriesRes?.entries) ? entriesRes.entries : [];
      const selected = entries.find((e) => e && e.id === entryId);
      if (!selected || selected.type !== "message") {
        throw new Error("找不到可分叉的用户消息节点。");
      }
      const msg = selected.message as Record<string, unknown> | undefined;
      if (!msg || msg.role !== "user") {
        throw new Error("仅支持从用户消息节点分叉。");
      }
      selectedText = extractDisplayedUserText(msg.content);
      if (req.keepImages !== false) {
        selectedImages = extractImagesContent(msg.content);
      }
      hadParent = Boolean(selected.parentId);

      const forkRes = await rpc.sendCommand<{ text?: string; cancelled?: boolean }>({
        type: "fork",
        entryId
      });
      if (forkRes?.cancelled) {
        throw new Error("Pi 已取消分叉操作。");
      }

      const state = await rpc.sendCommand<{ sessionId?: string; sessionFile?: string }>({ type: "get_state" });
      forkedId = state?.sessionId;
      forkedFile = state?.sessionFile;
      if (!hadParent || !forkedFile || !existsSync(forkedFile) || !forkedId || forkedId === runtime.currentSessionId) {
        draftFallback = true;
      }
    } finally {
      await rpc.shutdown();
      this.movingFiles.delete(fileReal);
    }

    const finalText = typeof req.editedText === "string" ? req.editedText : selectedText;
    if (draftFallback || !forkedId || !forkedFile) {
      const draft = await this.createDraftSession(runtime.projectId, ownerFolder.folder.folderId);
      return {
        kind: "draft",
        sessionKey: draft.sessionKey,
        text: finalText,
        ...(selectedImages?.length ? { images: selectedImages } : {}),
        snapshot: draft.getSnapshot()
      };
    }

    const forkedFileName = basename(forkedFile);
    this.sessionOwners.set(sessionOwnerKey({ sessionId: forkedId, fileName: forkedFileName }), runtime.projectId);
    this.persistProjects();
    this.emitBroadcast({ type: "sessions_changed", projectId: runtime.projectId });

    const resumed = await this.resumeSession(runtime.projectId, forkedId, {
      folderId: ownerFolder.folder.folderId,
      fileName: forkedFileName
    });
    return {
      kind: "session",
      sessionKey: resumed.sessionKey,
      sessionId: forkedId,
      sessionFile: forkedFile,
      text: finalText,
      ...(selectedImages?.length ? { images: selectedImages } : {}),
      snapshot: resumed.getSnapshot()
    };
  }

  /**
   * Smart landing when opening a project from CLI or switching projects:
   * - If the project already has a busy/waiting runtime, attach to it.
   * - Else if it has an active ready draft/resumed runtime, attach to it.
   * - Otherwise open a fresh draft session in the project's primary folder.
   */
  async openProjectDefaultSession(projectId: string, draftKeys?: ReadonlyMap<string, string>): Promise<SessionRuntime> {
    const record = this.projects.get(projectId);
    if (record) {
      record.project.lastOpenedAt = Date.now();
      this.persistProjects();
    }

    const projectRuntimes = Array.from(this.runtimes.values()).filter(
      (rt) => rt.projectId === projectId && (rt.currentProcessState !== "stopped" || rt.currentTuiTerminalId)
    );

    const busy = projectRuntimes.find((rt) => rt.isBusy);
    if (busy) {
      await busy.attachViewer();
      return busy;
    }

    const ready = projectRuntimes.sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
    if (ready && ready.currentProcessState !== "reclaimed" && !ready.isUnusedDraft) {
      await ready.attachViewer();
      return ready;
    }

    const folderId = ready?.isUnusedDraft
      ? record?.project.folders.find(folder => folder.path === ready.cwd)?.folderId
      : record?.project.defaultFolderId;
    const previous = folderId && draftKeys?.get(folderId);
    const fallback = ready?.isUnusedDraft && ready.currentProcessState !== "reclaimed" ? ready.sessionKey : undefined;
    return this.createDraftSession(projectId, folderId, previous || fallback);
  }

  async createDraftSession(projectId: string, folderId?: string, previousDraftKey?: string): Promise<SessionRuntime> {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const targetFolder = this.getProjectFolder(projectId, folderId);
    if (!targetFolder) {
      throw new Error(`指定的目录不在当前项目中：${folderId}`);
    }

    const previous = previousDraftKey ? this.runtimes.get(previousDraftKey) : undefined;
    if (previous?.projectId === projectId && previous.cwd === targetFolder.folder.path && previous.isUnusedDraft) {
      const wasReclaimed = previous.currentProcessState === "reclaimed";
      await previous.ensureStarted();
      if (previous.isUnusedDraft) {
        await previous.syncToConfiguredDefaultModel().catch(() => {});
        previous.touch();
        if (wasReclaimed && this.maxIdleRuntimes > 0) {
          void this.enforceIdleRuntimeLimit(previous.sessionKey);
        }
        return previous;
      }
    }

    const wtId = parseWorktreeFolderId(folderId);
    const worktree = wtId ? this.worktreeStore.get(wtId) : undefined;
    const sessionKey = `${projectId}:${worktree ? `wt-${worktree.worktreeId}` : "draft"}-${Date.now()}-${++this.draftCounter}`;
    const runtime = new SessionRuntime({
      execution: this.execution,
      sessionKey,
      projectId,
      cwd: targetFolder.folder.path,
      projectName: record.project.name,
      piBin: this.options.piBin,
      piVersion: this.options.piVersion,
      sessionDir: this.options.sessionDirOverride ?? targetFolder.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode,
      extraSystemPrompt: worktree ? undefined : this.buildExtraSystemPrompt(record.project, targetFolder.folder.path),
      trustNotice: targetFolder.folder.trustNotice,
      getProject: worktree
        ? this.buildIsolatedWorktreeProjectGetter(projectId, worktree, targetFolder.folder)
        : () => this.projects.get(projectId)?.project,
      getWorktreeContext: worktree
        ? () => {
            const latest = this.worktreeStore.get(worktree.worktreeId);
            return latest ? this.buildWorktreeContext(latest) : undefined;
          }
        : undefined,
      getExternalTurnOverlap: (windowStartMs, windowEndMs) =>
        this.collectExternalTurnOverlap(sessionKey, windowStartMs, windowEndMs),
      checkpointJournalDir: this.options.projectsFilePath
        ? join(dirname(this.options.projectsFilePath), "checkpoint-journal")
        : undefined,
      memoryDir: this.options.projectsFilePath
        ? join(dirname(this.options.projectsFilePath), "memories")
        : undefined,
      lspManager: this.lspManager,
      repoMapIndex: this.repoMapIndex,
      taskBoards: this.taskBoards,
      bgProcesses: this.bgProcesses,
      osSandbox: this.osSandbox,
      verifyArtifactsDir: this.verifyArtifactsDir,
      subagentSessionsDir: this.subagentSessionsDir,
      createSubagentWorktree: async ({ role, taskLabel }) =>
        this.createSubagentWorktreeForProject(projectId, targetFolder.folder.folderId, targetFolder.folder.path, role, taskLabel),
      getDaemonPort: () => this.daemonPort
    });
    this.observeRuntime(runtime);
    this.runtimes.set(sessionKey, runtime);
    await runtime.ensureStarted();
    if (runtime.currentSessionFile) {
      this.sessionFileIndex.set(`${projectId}:${resolve(runtime.currentSessionFile)}`, sessionKey);
      this.recordSessionOwner(projectId, runtime.currentSessionId, runtime.currentSessionFile);
      if (worktree) {
        this.worktreeStore.upsert({
          ...worktree,
          nativeSessionFile: resolve(runtime.currentSessionFile),
          ...(runtime.currentSessionId ? { sessionId: runtime.currentSessionId } : {})
        });
      }
    }
    if (this.maxIdleRuntimes > 0) {
      void this.enforceIdleRuntimeLimit(sessionKey);
    }
    return runtime;
  }

  private resolveSessionAcrossFolders(
    projectId: string,
    sessionIdOrFile: string,
    selection?: { folderId?: string; fileName?: string }
  ): {
    record: InternalProjectRecord;
    matchedMeta: Omit<HistoricalSessionMeta, "isActiveInWeb">;
    ownerFolder: InternalFolderRecord;
    worktree?: WorktreeRecord;
  } {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }

    let matchedMeta: Omit<HistoricalSessionMeta, "isActiveInWeb"> | null = null;
    let ownerFolder: InternalFolderRecord | undefined;
    let matchedWorktree: WorktreeRecord | undefined;

    const candidates: Array<{ fr: InternalFolderRecord; wt?: WorktreeRecord }> = [];
    if (selection?.folderId) {
      const wtId = parseWorktreeFolderId(selection.folderId);
      if (wtId) {
        const wt = this.worktreeStore.get(wtId);
        if (wt && wt.projectId === projectId && existsSync(wt.worktreePath)) {
          candidates.push({ fr: this.buildWorktreeFolderRecord(wt), wt });
        }
      } else {
        const fr = record.folderRecords.get(selection.folderId);
        if (fr) candidates.push({ fr });
      }
    } else {
      for (const fr of record.folderRecords.values()) {
        candidates.push({ fr });
      }
      for (const wt of this.worktreeStore.list(projectId)) {
        if (wt.status === "orphan" || !existsSync(wt.worktreePath)) continue;
        candidates.push({ fr: this.buildWorktreeFolderRecord(wt), wt });
      }
    }

    for (const { fr, wt } of candidates) {
      const candidate = wt
        ? listProjectSessions(fr.folder.path, fr.sessionDir, fr.isCustomSharedDir, "active").find((item) => {
            if (selection?.fileName && item.fileName !== selection.fileName) return false;
            return (
              item.sessionId === sessionIdOrFile ||
              item.fileName === sessionIdOrFile ||
              resolve(item.filePath) === resolve(sessionIdOrFile)
            );
          }) ?? null
        : this.resolveAuthorizedSessionForProject(projectId, fr, sessionIdOrFile, "active", selection?.fileName);
      if (candidate) {
        matchedMeta = candidate;
        ownerFolder = fr;
        matchedWorktree = wt;
        break;
      }
    }

    if (!matchedMeta || !ownerFolder) {
      throw new Error(`在当前项目中找不到指定的会话：${sessionIdOrFile}`);
    }
    return { record, matchedMeta, ownerFolder, worktree: matchedWorktree };
  }

  /**
   * Resume an authorized native Pi session file across any folder of the project.
   * Single-writer guarantee: if already open, reuses the exact same `SessionRuntime`.
   */
  async resumeSession(projectId: string, sessionIdOrFile: string, selection?: { folderId: string; fileName: string }): Promise<SessionRuntime> {
    const { record, matchedMeta, ownerFolder, worktree } = this.resolveSessionAcrossFolders(
      projectId,
      sessionIdOrFile,
      selection
    );

    const file = resolve(matchedMeta.filePath);
    if (this.movingFiles.has(realpathSync(file))) throw new Error("会话正在移动，请稍后重试。");
    const fileKey = `${projectId}:${file}`;
    const indexedKey = this.sessionFileIndex.get(fileKey);
    // A draft may receive its native file after the first prompt, after registration.
    const existing = (indexedKey && this.runtimes.get(indexedKey)) || Array.from(this.runtimes.values()).find(rt =>
      rt.projectId === projectId && (rt.currentSessionFile ? resolve(rt.currentSessionFile) === file
        : rt.cwd === ownerFolder.folder.path && rt.currentSessionId === matchedMeta.sessionId));
    if (existing) {
      const wasReclaimed = existing.currentProcessState === "reclaimed";
      this.sessionFileIndex.set(fileKey, existing.sessionKey);
      await existing.attachViewer();
      if (wasReclaimed && this.maxIdleRuntimes > 0) {
        void this.enforceIdleRuntimeLimit(existing.sessionKey);
      }
      return existing;
    }

    const baseKey = `${projectId}:${matchedMeta.sessionId}`;
    const sessionKey = this.runtimes.has(baseKey)
      ? `${baseKey}:${crypto.createHash("sha256").update(file).digest("hex").slice(0, 16)}`
      : baseKey;
    const runtime = new SessionRuntime({
      execution: this.execution,
      sessionKey,
      projectId,
      cwd: ownerFolder.folder.path,
      projectName: record.project.name,
      piBin: this.options.piBin,
      piVersion: this.options.piVersion,
      sessionFile: matchedMeta.filePath,
      sessionDir: this.options.sessionDirOverride ?? ownerFolder.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode,
      extraSystemPrompt: worktree ? undefined : this.buildExtraSystemPrompt(record.project, ownerFolder.folder.path),
      trustNotice: ownerFolder.folder.trustNotice,
      getProject: worktree
        ? this.buildIsolatedWorktreeProjectGetter(projectId, worktree, ownerFolder.folder)
        : () => this.projects.get(projectId)?.project,
      getWorktreeContext: worktree
        ? () => {
            const latest = this.worktreeStore.get(worktree.worktreeId);
            return latest ? this.buildWorktreeContext(latest) : undefined;
          }
        : undefined,
      getExternalTurnOverlap: (windowStartMs, windowEndMs) =>
        this.collectExternalTurnOverlap(sessionKey, windowStartMs, windowEndMs),
      checkpointJournalDir: this.options.projectsFilePath
        ? join(dirname(this.options.projectsFilePath), "checkpoint-journal")
        : undefined,
      memoryDir: this.options.projectsFilePath
        ? join(dirname(this.options.projectsFilePath), "memories")
        : undefined,
      lspManager: this.lspManager,
      repoMapIndex: this.repoMapIndex,
      taskBoards: this.taskBoards,
      bgProcesses: this.bgProcesses,
      osSandbox: this.osSandbox,
      verifyArtifactsDir: this.verifyArtifactsDir,
      subagentSessionsDir: this.subagentSessionsDir,
      createSubagentWorktree: async ({ role, taskLabel }) =>
        this.createSubagentWorktreeForProject(projectId, ownerFolder.folder.folderId, ownerFolder.folder.path, role, taskLabel),
      getDaemonPort: () => this.daemonPort
    });
    this.observeRuntime(runtime);
    this.runtimes.set(sessionKey, runtime);
    this.sessionFileIndex.set(fileKey, sessionKey);
    await runtime.ensureStarted();
    if (this.maxIdleRuntimes > 0) {
      void this.enforceIdleRuntimeLimit(sessionKey);
    }
    return runtime;
  }

  private collectExternalTurnOverlap(
    excludeSessionKey: string,
    windowStartMs: number,
    windowEndMs: number
  ): { claimedFileKeys: Set<string>; activePrimaryRoots: string[] } {
    const claimedFileKeys = new Set<string>();
    const activePrimaryRoots: string[] = [];
    for (const other of this.runtimes.values()) {
      if (other.sessionKey === excludeSessionKey) continue;
      if (!other.hasActivityOverlapping(windowStartMs, windowEndMs)) continue;
      activePrimaryRoots.push(other.cwd);
      for (const key of other.getDirectClaimedFileKeys(windowStartMs, windowEndMs)) {
        claimedFileKeys.add(key);
      }
    }
    return { claimedFileKeys, activePrimaryRoots };
  }

  private getWorktreeRuntimeState(wt: WorktreeRecord): {
    runtimes: SessionRuntime[];
    hasActiveSession: boolean;
    isBusy: boolean;
  } {
    const matched = Array.from(this.runtimes.values()).filter(
      (rt) => rt.projectId === wt.projectId && resolve(rt.cwd) === resolve(wt.worktreePath)
    );
    return {
      runtimes: matched,
      hasActiveSession: matched.some((rt) => rt.isActiveInWeb),
      isBusy: matched.some((rt) => rt.isBusy || rt.waitingInput || Boolean(rt.currentTuiTerminalId))
    };
  }

  private requireProjectWorktree(projectId: string, worktreeId: string): WorktreeRecord {
    const wt = this.worktreeStore.get(worktreeId);
    if (!wt || wt.projectId !== projectId) {
      throw new Error(`找不到隔离工作区：${worktreeId}`);
    }
    return wt;
  }

  listWorktrees(projectId: string): {
    worktrees: Array<WorktreeRecord & { folderId: string; hasActiveSession: boolean; isBusy: boolean; setupScriptPending: boolean }>;
  } {
    if (!this.projects.has(projectId)) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const items = this.worktreeStore.list(projectId).map((wt) => {
      const state = this.getWorktreeRuntimeState(wt);
      const ctx = this.buildWorktreeContext(wt);
      return {
        ...wt,
        folderId: ctx.folderId,
        hasActiveSession: state.hasActiveSession,
        isBusy: state.isBusy,
        setupScriptPending: Boolean(ctx.setupScriptPending)
      };
    });
    return { worktrees: items };
  }

  async createWorktreeSession(
    projectId: string,
    opts?: { folderId?: string; taskLabel?: string; baseBranch?: string }
  ): Promise<{
    worktree: WorktreeRecord;
    setupScript: WorktreeSetupScriptInfo | null;
    snapshot: ReturnType<SessionRuntime["getSnapshot"]>;
  }> {
    this.requireRegisteredProject(projectId);
    const folderRec = this.getProjectFolder(projectId, opts?.folderId);
    if (!folderRec) {
      throw new Error("未找到指定的项目或源目录。");
    }
    if (parseWorktreeFolderId(folderRec.folder.folderId)) {
      throw new Error("不支持从已有隔离 Worktree 嵌套创建新的 Worktree。");
    }

    const { worktree, setupScript } = await createIsolatedWorktree({
      store: this.worktreeStore,
      worktreesBaseDir: this.worktreesBaseDir,
      projectId,
      sourceFolderId: folderRec.folder.folderId,
      sourceFolderPath: folderRec.folder.path,
      taskLabel: opts?.taskLabel,
      baseBranch: opts?.baseBranch
    });

    // Run deterministic WorktreeCreate lifecycle hooks (global + trusted-project only).
    await runWorktreeCreateHooks({
      agentDirOverride: this.options.agentDirOverride,
      sourceRepoPath: folderRec.folder.path,
      worktreePath: worktree.worktreePath,
      branchName: worktree.branchName
    }).catch(() => {});

    this.syncProjectWatches();
    const runtime = await this.createDraftSession(projectId, worktreeFolderId(worktree.worktreeId));
    this.emitBroadcast({ type: "worktree_updated", projectId, worktreeId: worktree.worktreeId });
    this.emitBroadcast({ type: "sessions_changed", projectId });
    return {
      worktree: this.worktreeStore.get(worktree.worktreeId) ?? worktree,
      setupScript,
      snapshot: runtime.getSnapshot()
    };
  }

  getWorktreeSetupScript(projectId: string, worktreeId: string): WorktreeSetupScriptInfo | null {
    const wt = this.requireProjectWorktree(projectId, worktreeId);
    return inspectWorktreeSetupScript(wt.worktreePath, wt.setupScriptApprovedHash, wt.setupScriptRanAt);
  }

  async approveAndRunWorktreeSetup(
    projectId: string,
    worktreeId: string,
    expectedSha256: string
  ): Promise<WorktreeSetupRunResult> {
    const wt = this.requireProjectWorktree(projectId, worktreeId);
    const result = await runWorktreeSetupScript(this.worktreeStore, wt, expectedSha256);
    this.emitBroadcast({ type: "worktree_updated", projectId, worktreeId });
    return result;
  }

  async getWorktreeDiff(projectId: string, worktreeId: string): Promise<WorktreeDiffSummary> {
    const wt = this.requireProjectWorktree(projectId, worktreeId);
    return inspectWorktreeDiff(wt);
  }

  async bringBackProjectWorktree(projectId: string, worktreeId: string): Promise<WorktreeBringBackResult> {
    const wt = this.requireProjectWorktree(projectId, worktreeId);
    const result = await bringBackWorktree(this.worktreeStore, wt);
    this.emitBroadcast({ type: "worktree_updated", projectId, worktreeId });
    this.emitBroadcast({ type: "git_status_updated", projectId, folderId: wt.sourceFolderId });
    return result;
  }

  async getWorktreeCleanupCheck(projectId: string, worktreeId: string): Promise<WorktreeCleanupCheck> {
    const wt = this.requireProjectWorktree(projectId, worktreeId);
    const state = this.getWorktreeRuntimeState(wt);
    return inspectWorktreeCleanup(wt, {
      hasActiveSession: state.hasActiveSession,
      isBusy: state.isBusy
    });
  }

  async deleteProjectWorktree(
    projectId: string,
    worktreeId: string,
    opts?: { force?: boolean; deleteBranch?: boolean }
  ): Promise<{ ok: true; worktreeId: string; removedBranch: boolean }> {
    const wt = this.requireProjectWorktree(projectId, worktreeId);
    const state = this.getWorktreeRuntimeState(wt);
    const res = await removeIsolatedWorktree({
      store: this.worktreeStore,
      worktreesBaseDir: this.worktreesBaseDir,
      record: wt,
      force: opts?.force,
      deleteBranch: opts?.deleteBranch,
      hasActiveSession: state.hasActiveSession,
      isBusy: state.isBusy,
      stopIdleSession: async () => {
        for (const rt of state.runtimes) {
          await rt.shutdown("stopped");
          this.runtimes.delete(rt.sessionKey);
          this.emitBroadcast({ type: "session_closed", sessionKey: rt.sessionKey });
        }
      }
    });
    this.syncProjectWatches();
    this.emitBroadcast({ type: "worktree_updated", projectId, worktreeId });
    this.emitBroadcast({ type: "sessions_changed", projectId });
    return res;
  }

  /**
   * Exports raw redacted Markdown for any authorized historical session of `projectId`
   * without starting a Pi RPC child process.
   */
  exportHistoricalSessionRaw(
    projectId: string,
    sessionIdOrFile: string,
    selection?: { folderId?: string; fileName?: string }
  ): { filename: string; markdown: string } {
    const { record, matchedMeta, ownerFolder } = this.resolveSessionAcrossFolders(projectId, sessionIdOrFile, selection);

    return readSessionFileRawMarkdown({
      filePath: matchedMeta.filePath,
      projectName: record.project.name,
      cwd: ownerFolder.folder.path,
      sessionId: matchedMeta.sessionId,
      sessionName: matchedMeta.name
    });
  }

  getRuntime(sessionKey: string): SessionRuntime | undefined {
    return this.runtimes.get(sessionKey);
  }

  getActiveSummaries(): ActiveSessionSummary[] {
    return Array.from(this.runtimes.values())
      .filter(rt => rt.isActiveInWeb)
      .map((rt) => rt.getSummary());
  }

  getBusySummaries(): ActiveSessionSummary[] {
    return this.getActiveSummaries().filter((s) => s.isBusy || s.waitingInput);
  }

  async unloadSession(runtime: SessionRuntime): Promise<void> {
    if (!runtime.canMoveSession) throw new Error("会话正在运行、等待输入或由 Pi TUI 接管，暂时无法卸载。");
    if (runtime.currentProcessState === "reclaimed") return;
    await runtime.shutdown("reclaimed");
  }

  broadcastModelSettings(enabledModels: string[]): void {
    for (const rt of this.runtimes.values()) {
      if (rt.currentProcessState === "stopped" || rt.currentProcessState === "reclaimed") continue;
      rt.applyEnabledModels(enabledModels);
    }
  }

  /** Syncs all live unused draft sessions to the latest defaultProvider/defaultModel/defaultThinkingLevel. */
  async syncUnusedDraftsToDefaultModel(): Promise<void> {
    const tasks: Array<Promise<boolean>> = [];
    for (const rt of this.runtimes.values()) {
      if (rt.isUnusedDraft && rt.currentProcessState === "ready") {
        tasks.push(rt.syncToConfiguredDefaultModel());
      }
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  /** Updates the displayed default everywhere and the live mode only on inheriting drafts. */
  async syncDefaultPermissionMode(mode: SessionPermissionMode): Promise<void> {
    await Promise.allSettled(Array.from(this.runtimes.values(), (rt) => rt.syncDefaultPermissionMode(mode)));
  }

  /**
   * Apply live Pi RPC settings (steeringMode, followUpMode, autoCompaction, autoRetry)
   * directly to ready runtimes without restarting any Pi subprocess.
   */
  async applyLiveSettingsPatch(patch: {
    steeringMode?: "all" | "one-at-a-time";
    followUpMode?: "all" | "one-at-a-time";
    autoCompaction?: boolean;
    autoRetry?: boolean;
  }): Promise<void> {
    const tasks: Array<Promise<void>> = [];
    for (const rt of this.runtimes.values()) {
      if (rt.currentProcessState === "ready") {
        tasks.push(rt.applyLiveSettingsPatch(patch));
      }
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  /** Re-apply updated global defaultContextWindow to cached snapshots without restarting Pi. */
  refreshCachedContextWindow(): void {
    this.invalidateModelsSnapshotCache();
    for (const rt of this.runtimes.values()) {
      if (rt.currentProcessState === "stopped" || rt.currentProcessState === "reclaimed") continue;
      rt.refreshCachedContextWindow(this.options.agentDirOverride);
    }
  }

  invalidateModelsSnapshotCache(): void {
    this.modelsSnapshotCache = null;
  }

  private computeModelsDiskSignature(): string {
    const agentDir = resolveAgentDir(this.options.agentDirOverride);
    return [
      join(agentDir, "models.json"),
      join(agentDir, "auth.json"),
      join(agentDir, "pi-studio", "context-window.json")
    ]
      .map((p) => {
        try {
          const st = statSync(p);
          return `${st.mtimeMs}:${st.size}`;
        } catch {
          return "0";
        }
      })
      .join("|");
  }

  async refreshAfterAuthOrModelsChange(options?: {
    mode?: "lazy" | "active-only" | "eager";
    invalidateModels?: boolean;
  }): Promise<{ reloaded: number; deferred: number }> {
    const mode = options?.mode ?? "active-only";
    if (options?.invalidateModels !== false) {
      this.invalidateModelsSnapshotCache();
    }
    for (const record of this.projects.values()) {
      for (const fr of record.folderRecords.values()) {
        fr.folder.trustNotice = inspectProjectTrust(fr.folder.path, this.options.agentDirOverride);
      }
      this.syncProjectPrimaryFolder(record);
    }
    let reloaded = 0;
    let deferred = 0;
    const allRuntimes = Array.from(this.runtimes.values());
    if (allRuntimes.length === 0) return { reloaded: 0, deferred: 0 };

    if (mode === "lazy") {
      for (const rt of allRuntimes) {
        const outcome = rt.markConfigReloadNeeded();
        if (outcome === "deferred") deferred++;
      }
      return { reloaded, deferred };
    }

    if (mode === "active-only") {
      const mostRecentReady = allRuntimes
        .filter((rt) => rt.currentProcessState === "ready")
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
      const tasks: Array<Promise<void>> = [];
      for (const rt of allRuntimes) {
        if (mostRecentReady && rt === mostRecentReady) {
          tasks.push(
            rt
              .reloadForConfigChange()
              .catch(() => "skipped" as const)
              .then((outcome) => {
                if (outcome === "reloaded") reloaded++;
                else if (outcome === "deferred") deferred++;
              })
          );
        } else {
          const outcome = rt.markConfigReloadNeeded();
          if (outcome === "deferred") deferred++;
        }
      }
      await Promise.allSettled(tasks);
      return { reloaded, deferred };
    }

    const tasks = allRuntimes.map(async (rt) => {
      const outcome = await rt.reloadForConfigChange().catch(() => "skipped" as const);
      if (outcome === "reloaded") reloaded++;
      else if (outcome === "deferred") deferred++;
    });
    await Promise.allSettled(tasks);
    return { reloaded, deferred };
  }

  async getAvailableModelsSnapshot(options?: { forceRefresh?: boolean }): Promise<SafeModelInfo[]> {
    const forceRefresh = Boolean(options?.forceRefresh);
    const activeRt = Array.from(this.runtimes.values())
      .filter((rt) => rt.currentProcessState === "ready")
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];

    if (activeRt) {
      if (!forceRefresh && !activeRt.hasStaleModelsSignature()) {
        return activeRt.getModelCatalog();
      }
      if (activeRt.canMoveSession) {
        const outcome = await activeRt.reloadForConfigChange().catch(() => "skipped" as const);
        if (outcome === "reloaded") {
          const models = activeRt.getModelCatalog();
          this.modelsSnapshotCache = {
            sig: this.computeModelsDiskSignature(),
            models,
            cachedAt: Date.now()
          };
          return models;
        }
      }
    }

    const sig = this.computeModelsDiskSignature();
    if (
      !forceRefresh &&
      this.modelsSnapshotCache &&
      this.modelsSnapshotCache.sig === sig &&
      Date.now() - this.modelsSnapshotCache.cachedAt < 60_000
    ) {
      return this.modelsSnapshotCache.models;
    }

    if (!forceRefresh && this.modelsProbeInFlight) {
      return this.modelsProbeInFlight;
    }

    const probeTask = (async (): Promise<SafeModelInfo[]> => {
      const endPerf = perfStart("runtime-manager", "probeAvailableModels");
      const firstProj = this.getProjects()[0];
      const probeCwd = firstProj?.cwd || process.cwd();
      const rpc = new PiRpcProcess({
        piBin: this.options.piBin,
        cwd: probeCwd,
        sessionDir: this.options.sessionDirOverride,
        agentDir: this.options.agentDirOverride,
        extraArgs: ["--no-session", "--no-mcp", "--no-skills", "--no-prompt-templates"],
        offline: this.options.offline,
        approveMode: this.options.approveMode
      });
      try {
        await rpc.start();
        const res = await rpc.sendCommand<{ models?: RawPiModel[] }>({ type: "get_available_models" }, 8000);
        const models = Array.isArray(res?.models)
          ? res.models.map((m) => sanitizeModelInfo(m)).filter((m): m is SafeModelInfo => Boolean(m))
          : [];
        const withContext = applyGlobalDefaultContextWindowToModels(models, this.options.agentDirOverride);
        this.modelsSnapshotCache = {
          sig: this.computeModelsDiskSignature(),
          models: withContext,
          cachedAt: Date.now()
        };
        endPerf(`count=${withContext.length}`);
        return withContext;
      } catch {
        endPerf("failed");
        return [];
      } finally {
        await rpc.shutdown(1000).catch(() => {});
      }
    })().finally(() => {
      if (this.modelsProbeInFlight === probeTask) {
        this.modelsProbeInFlight = null;
      }
    });

    this.modelsProbeInFlight = probeTask;
    return probeTask;
  }

  private async createSubagentWorktreeForProject(
    projectId: string,
    sourceFolderId: string,
    sourceFolderPath: string,
    role: string,
    taskLabel: string
  ): Promise<{ worktreeId: string; worktreePath: string; branch: string }> {
    const { worktree } = await createIsolatedWorktree({
      store: this.worktreeStore,
      worktreesBaseDir: this.worktreesBaseDir,
      projectId,
      sourceFolderId,
      sourceFolderPath,
      taskLabel: taskLabel.startsWith(`${role}-`) ? `sub-${taskLabel}` : `sub-${role}-${taskLabel}`
    });
    await runWorktreeCreateHooks({
      sourceRepoPath: sourceFolderPath,
      worktreePath: worktree.worktreePath,
      branchName: worktree.branchName,
      agentDirOverride: this.options.agentDirOverride
    }).catch(() => {});
    return {
      worktreeId: worktree.worktreeId,
      worktreePath: worktree.worktreePath,
      branch: worktree.branchName
    };
  }

  getMissionControlSnapshot(
    recentAutomations: import("../shared/types.js").AutomationRunRecord[],
    pendingLessonDrafts: number
  ): import("../shared/types.js").MissionControlPayload {
    const sessions: import("../shared/types.js").MissionControlSessionItem[] = [];
    const subagents: import("../shared/types.js").MissionControlSubagentItem[] = [];

    for (const rt of this.runtimes.values()) {
      if (rt.currentProcessState === "stopped" && !rt.isActiveInWeb) continue;
      const summary = rt.getSummary();
      const snap = rt.getSnapshot();
      const runs = rt.listSubagentRuns();
      const activeSubagentCount = runs.filter((r) => r.status === "running" || r.status === "queued").length;
      const bgList = this.bgProcesses.list(rt.sessionKey);
      const activeBgProcessCount = bgList.filter((p) => p.status === "running" || p.status === "starting").length;
      const derivedTitle =
        summary.sessionName ||
        snap.turns[0]?.userMessage?.text?.replace(/\s+/g, " ").trim().slice(0, 80) ||
        undefined;
      const item: import("../shared/types.js").MissionControlSessionItem = {
        sessionKey: rt.sessionKey,
        projectId: rt.projectId,
        projectName: rt.projectName,
        sessionId: summary.sessionId,
        ...(derivedTitle ? { sessionName: derivedTitle } : {}),
        status: summary.status,
        statusLabel: snap.statusLabel,
        waitingDialogCount: snap.pendingDialogs.length,
        ...(snap.pendingDialogs[0]?.title ? { waitingDialogTitle: snap.pendingDialogs[0].title } : {}),
        activeSubagentCount,
        activeBgProcessCount,
        ...(snap.worktree?.branchName ? { worktreeBranch: snap.worktree.branchName } : {}),
        ...(snap.browserVerifications?.[0] ? { latestVerifyPassed: snap.browserVerifications[0].passed } : {}),
        lastActivityAt: summary.lastActivityAt
      };
      sessions.push(item);

      for (const run of runs) {
        subagents.push({
          sessionKey: rt.sessionKey,
          projectId: rt.projectId,
          projectName: rt.projectName,
          run
        });
      }
    }

    sessions.sort((a, b) => {
      const rank = (s: typeof a) => (s.status === "waiting_input" ? 0 : s.status === "running" ? 1 : 2);
      const diff = rank(a) - rank(b);
      return diff !== 0 ? diff : b.lastActivityAt - a.lastActivityAt;
    });
    subagents.sort((a, b) => b.run.startedAt - a.run.startedAt);

    const waitingApprovals = sessions.filter((s) => s.waitingDialogCount > 0 || s.status === "waiting_input");
    const worktrees: import("../shared/types.js").MissionControlWorktreeItem[] = this.worktreeStore
      .list()
      .map((wt) => {
        const proj = this.projects.get(wt.projectId)?.project;
        return {
          worktreeId: wt.worktreeId,
          projectId: wt.projectId,
          projectName: proj?.name || wt.projectId,
          branch: wt.branchName,
          baseBranch: wt.baseBranch,
          worktreePath: wt.worktreePath,
          ...(wt.taskLabel ? { taskLabel: wt.taskLabel } : {}),
          createdAt: wt.createdAt,
          ...(wt.sessionId ? { sessionId: wt.sessionId } : {}),
          ...(wt.nativeSessionFile ? { nativeSessionFile: wt.nativeSessionFile } : {})
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);

    const taskBoards: import("../shared/types.js").ProjectTaskBoardsOverviewItem[] = [];
    for (const rec of this.projects.values()) {
      const folderRec = this.getProjectFolder(rec.project.projectId);
      if (!folderRec) continue;
      try {
        const boards = this.taskBoards
          .listBoards(folderRec.folder.path, [folderRec.folder.path])
          .filter((b) => b.status === "active" || b.stats.requiredRemaining > 0);
        if (boards.length > 0) {
          taskBoards.push({
            projectId: rec.project.projectId,
            projectName: rec.project.name,
            folderId: folderRec.folder.folderId,
            boards
          });
        }
      } catch {
        // Ignore unreadable project roots during Mission Control snapshot.
      }
    }

    return {
      generatedAt: Date.now(),
      sessions,
      waitingApprovals,
      subagents: subagents.slice(0, 30),
      bgProcesses: this.bgProcesses.listAll(),
      worktrees,
      taskBoards,
      recentAutomations: recentAutomations.slice(0, 12),
      pendingLessonDrafts
    };
  }

  registerViewer(sessionKey: string): void {
    if (!sessionKey || sessionKey === "__global__") return;
    this.viewerCounts.set(sessionKey, (this.viewerCounts.get(sessionKey) ?? 0) + 1);
  }

  unregisterViewer(sessionKey: string): void {
    if (!sessionKey || sessionKey === "__global__") return;
    const next = (this.viewerCounts.get(sessionKey) ?? 0) - 1;
    if (next <= 0) this.viewerCounts.delete(sessionKey);
    else this.viewerCounts.set(sessionKey, next);
    if (!this.shuttingDown && this.maxIdleRuntimes > 0) {
      this.scheduleViewerEviction();
    }
  }

  getViewerCount(sessionKey: string): number {
    return this.viewerCounts.get(sessionKey) ?? 0;
  }

  private scheduleViewerEviction(): void {
    if (this.viewerEvictTimer) clearTimeout(this.viewerEvictTimer);
    this.viewerEvictTimer = setTimeout(() => {
      this.viewerEvictTimer = null;
      void this.enforceIdleRuntimeLimit();
    }, VIEWER_DISCONNECT_EVICT_DELAY_MS);
    this.viewerEvictTimer.unref();
  }

  private hasActiveBgProcesses(sessionKey: string): boolean {
    return this.bgProcesses
      .list(sessionKey)
      .some((proc) => proc.status === "running" || proc.status === "starting");
  }

  private canReclaimRuntime(key: string, rt: SessionRuntime): boolean {
    return rt.currentProcessState === "ready" && rt.canMoveSession && !this.hasActiveBgProcesses(key);
  }

  private async reclaimSingleRuntime(key: string, rt: SessionRuntime, pruneUnusedDraft: boolean): Promise<boolean> {
    if (!this.canReclaimRuntime(key, rt)) return false;
    const isEmptyDraft = rt.isUnusedDraft && !rt.currentSessionFile;
    await rt.shutdown("reclaimed");
    if (pruneUnusedDraft && isEmptyDraft && this.getViewerCount(key) === 0 && this.runtimes.get(key) === rt) {
      this.runtimes.delete(key);
    }
    return true;
  }

  /**
   * Enforces the unwatched idle runtime LRU cap (`maxIdleRuntimes`) and caps abandoned
   * empty drafts so clicking through many sessions never piles up dozens of idle Pi+MCP trees.
   */
  async enforceIdleRuntimeLimit(excludeSessionKey?: string): Promise<string[]> {
    if (this.shuttingDown || this.maxIdleRuntimes <= 0) return [];
    if (this.evictionInFlight) {
      this.evictionQueued = true;
      this.evictionQueuedExclude = excludeSessionKey;
      return this.evictionInFlight;
    }
    const task = (async (): Promise<string[]> => {
      const candidates: Array<{ key: string; rt: SessionRuntime; unusedDraft: boolean }> = [];
      for (const [key, rt] of this.runtimes.entries()) {
        if (key === excludeSessionKey) continue;
        if (this.getViewerCount(key) > 0) continue;
        if (!this.canReclaimRuntime(key, rt)) continue;
        candidates.push({ key, rt, unusedDraft: rt.isUnusedDraft && !rt.currentSessionFile });
      }
      if (candidates.length === 0) return [];

      // Evict oldest unused drafts first, then oldest historical sessions beyond `maxIdleRuntimes`.
      const toEvict: Array<{ key: string; rt: SessionRuntime }> = [];
      const evictedKeys = new Set<string>();
      const unusedDrafts = candidates
        .filter((c) => c.unusedDraft)
        .sort((a, b) => a.rt.lastActivityAt - b.rt.lastActivityAt);
      if (unusedDrafts.length > MAX_UNWATCHED_UNUSED_DRAFTS) {
        for (const item of unusedDrafts.slice(0, unusedDrafts.length - MAX_UNWATCHED_UNUSED_DRAFTS)) {
          toEvict.push({ key: item.key, rt: item.rt });
          evictedKeys.add(item.key);
        }
      }

      const remaining = candidates
        .filter((c) => !evictedKeys.has(c.key))
        .sort((a, b) => {
          if (a.unusedDraft !== b.unusedDraft) return a.unusedDraft ? -1 : 1;
          return a.rt.lastActivityAt - b.rt.lastActivityAt;
        });
      if (remaining.length > this.maxIdleRuntimes) {
        for (const item of remaining.slice(0, remaining.length - this.maxIdleRuntimes)) {
          toEvict.push({ key: item.key, rt: item.rt });
          evictedKeys.add(item.key);
        }
      }

      const reclaimed: string[] = [];
      for (const { key, rt } of toEvict) {
        if (this.getViewerCount(key) > 0) continue;
        if (await this.reclaimSingleRuntime(key, rt, true)) {
          reclaimed.push(key);
        }
      }
      return reclaimed;
    })().finally(() => {
      if (this.evictionInFlight === task) {
        this.evictionInFlight = null;
        if (this.evictionQueued) {
          this.evictionQueued = false;
          const nextExclude = this.evictionQueuedExclude;
          this.evictionQueuedExclude = undefined;
          void this.enforceIdleRuntimeLimit(nextExclude);
        }
      }
    });
    this.evictionInFlight = task;
    return task;
  }

  async reclaimIdleRuntimes(now = Date.now()): Promise<string[]> {
    if (this.options.idleTimeoutMs <= 0 && this.maxIdleRuntimes <= 0) return [];
    const reclaimed: string[] = [];
    for (const [key, rt] of Array.from(this.runtimes.entries())) {
      if (!this.canReclaimRuntime(key, rt)) continue;
      const elapsed = now - rt.lastActivityAt;
      const isUnwatchedEmptyDraft = rt.isUnusedDraft && !rt.currentSessionFile && this.getViewerCount(key) === 0;
      const expiredByMainIdle = this.options.idleTimeoutMs > 0 && elapsed >= this.options.idleTimeoutMs;
      const expiredEmptyDraft = isUnwatchedEmptyDraft && this.unusedDraftIdleTimeoutMs > 0 && elapsed >= this.unusedDraftIdleTimeoutMs;
      if (!expiredByMainIdle && !expiredEmptyDraft) continue;
      if (await this.reclaimSingleRuntime(key, rt, isUnwatchedEmptyDraft)) {
        reclaimed.push(key);
      }
    }
    if (this.maxIdleRuntimes > 0) {
      const lruReclaimed = await this.enforceIdleRuntimeLimit();
      for (const key of lruReclaimed) {
        if (!reclaimed.includes(key)) reclaimed.push(key);
      }
    }
    return reclaimed;
  }

  broadcastOsSandboxState(): void {
    for (const rt of this.runtimes.values()) {
      rt.emitOsSandboxState();
    }
  }

  async shutdownAll(options?: { restarting?: boolean }): Promise<void> {
    this.shuttingDown = true;
    this.sessionLibraryWatcher.close();
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.viewerEvictTimer) {
      clearTimeout(this.viewerEvictTimer);
      this.viewerEvictTimer = null;
    }
    this.evictionQueued = false;
    this.evictionQueuedExclude = undefined;
    this.viewerCounts.clear();
    const restarting = Boolean(options?.restarting);
    this.emitBroadcast({
      type: "service_stopping",
      reason: restarting ? "本地 Pi Studio 服务正在重启" : "本地 Pi Studio 服务正在停止",
      ...(restarting ? { restarting: true } : {})
    });
    await Promise.allSettled([
      ...Array.from(this.runtimes.values()).map((rt) => rt.shutdown("stopped")),
      this.lspManager.shutdownAll(),
      this.bgProcesses.shutdownAll(),
      this.osSandbox.shutdownAll()
    ]);
    this.repoMapIndex.disposeAll();
    this.runtimes.clear();
    this.sessionFileIndex.clear();
  }
}
