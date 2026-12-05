import crypto from "node:crypto";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { inspectProjectTrust, resolvePiSessionDir } from "../pi/discovery.js";
import { PiRpcProcess } from "../pi/rpc-process.js";
import { listProjectSessions, moveSessionFile, sessionLocationPath } from "../pi/session-store.js";
import { readSessionFileRawMarkdown } from "../pi/session-export.js";
import {
  sanitizeModelInfo,
  type ActiveSessionSummary,
  type HistoricalSessionMeta,
  type ProjectFolder,
  type RawPiModel,
  type RegisteredProject,
  type SafeModelInfo,
  type SessionLibrary,
  type SessionLibraryAction,
  type SessionLocation,
  type WsServerMessage
} from "../shared/types.js";
import { allowsStudioModel } from "../../extensions/antigravity-policy.mjs";
import { hashProjectId } from "./auth.js";
import { loadPersistedProjects, savePersistedProjects } from "./projects-store.js";
import { SessionLibraryWatcher, type SessionWatchTarget } from "./session-library-watcher.js";
import { SessionRuntime } from "./session-runtime.js";

export interface RuntimeManagerOptions {
  piBin: string;
  idleTimeoutMs: number;
  sessionDirOverride?: string;
  agentDirOverride?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  projectsFilePath?: string;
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
  private runtimes = new Map<string, SessionRuntime>();
  private sessionFileIndex = new Map<string, string>(); // `${projectId}:${filePath}` -> sessionKey
  private movingFiles = new Set<string>();
  private listeners = new Set<(msg: WsServerMessage) => void>();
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
  readonly options: RuntimeManagerOptions;

  constructor(options: RuntimeManagerOptions) {
    this.options = options;
    if (options.projectsFilePath) {
      const persisted = loadPersistedProjects(options.projectsFilePath);
      this.removedProjectFolders = new Set(persisted.removedProjectFolders);
      for (const [key, ownerId] of Object.entries(persisted.sessionOwners)) {
        this.sessionOwners.set(key, ownerId);
      }
      for (const item of persisted.projects) {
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
    this.syncProjectWatches();

    if (options.idleTimeoutMs > 0) {
      const interval = Math.min(30_000, Math.max(1000, Math.floor(options.idleTimeoutMs / 3)));
      this.idleTimer = setInterval(() => {
        void this.reclaimIdleRuntimes();
      }, interval);
      this.idleTimer.unref();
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

  private observeRuntime(runtime: SessionRuntime): void {
    let previous = "";
    runtime.on("broadcast", (msg) => {
      this.emitBroadcast(msg);
      if (msg.type !== "snapshot" && msg.type !== "state_patch" && msg.type !== "turn_upsert"
        && msg.type !== "dialog_request" && msg.type !== "dialog_resolved" && msg.type !== "queue_update") return;
      const sessionId = runtime.currentSessionId;
      const sessionFile = runtime.currentSessionFile && resolve(runtime.currentSessionFile);
      const status = runtime.libraryStatus;
      const signature = `${sessionId}:${sessionFile}:${status.isActiveInWeb}:${status.isLoaded}:${status.canUnload}:${status.activeStatus}`;
      if (sessionFile) {
        this.sessionFileIndex.set(`${runtime.projectId}:${sessionFile}`, runtime.sessionKey);
        this.recordSessionOwner(runtime.projectId, sessionId, sessionFile);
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
        this.sessionOwners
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

  private validateDirectory(rawDir: string): string {
    const resolved = resolve(rawDir);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new Error(`项目目录不存在或不是文件夹：${resolved}`);
    }
    return realpathSync(resolved);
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

  registerProject(rawDir: string): RegisteredProject;
  registerProject(rawDir: string, implicit: boolean): RegisteredProject | null;
  registerProject(rawDir: string, implicit = false): RegisteredProject | null {
    const canonical = this.validateDirectory(rawDir);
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

    const projectId = hashProjectId(canonical);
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

    let projectId = hashProjectId(defaultPath);
    if (this.projects.has(projectId)) {
      do {
        projectId = crypto.randomBytes(6).toString("hex");
      } while (this.projects.has(projectId));
    }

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
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    if (typeof patch.name === "string") {
      const trimmed = patch.name.trim();
      if (!trimmed) {
        throw new Error("项目名称不能为空。");
      }
      record.project.name = trimmed;
    }
    if (typeof patch.defaultFolderId === "string" && patch.defaultFolderId) {
      if (!record.folderRecords.has(patch.defaultFolderId)) {
        throw new Error(`指定的默认目录不在该项目中：${patch.defaultFolderId}`);
      }
      if (patch.defaultFolderId !== record.project.defaultFolderId) {
        this.claimUnownedSessionsForFolders(record.project.folders.map((f) => f.path));
      }
      record.project.defaultFolderId = patch.defaultFolderId;
    }
    record.project.lastOpenedAt = Date.now();
    this.syncProjectPrimaryFolder(record);
    this.persistProjects();
    return record.project;
  }

  addFolderToProject(projectId: string, rawDir: string, makeDefault = false): RegisteredProject {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const canonical = this.validateDirectory(rawDir);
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

    this.claimUnownedSessionsForFolders([canonical]);
    const fr = this.buildFolderRecord(canonical, Date.now());
    record.folderRecords.set(fr.folder.folderId, fr);
    this.removedProjectFolders.delete(canonical);
    if (makeDefault) {
      record.project.defaultFolderId = fr.folder.folderId;
    }
    record.project.lastOpenedAt = Date.now();
    this.syncProjectPrimaryFolder(record);
    this.syncProjectWatches();
    this.persistProjects();
    for (const rt of this.runtimes.values()) {
      if (rt.projectId === projectId) rt.syncAuthorizedRoots();
    }
    return record.project;
  }

  removeFolderFromProject(projectId: string, folderId: string): RegisteredProject {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    if (record.folderRecords.size <= 1) {
      throw new Error("项目至少需要保留一个目录，无法移除最后一个目录。");
    }
    if (!record.folderRecords.has(folderId)) {
      throw new Error(`目录不存在于当前项目中：${folderId}`);
    }
    this.claimUnownedSessionsForFolders([record.folderRecords.get(folderId)!.folder.path]);
    record.folderRecords.delete(folderId);
    if (record.project.defaultFolderId === folderId) {
      this.claimUnownedSessionsForFolders(
        Array.from(record.folderRecords.values()).map((r) => r.folder.path)
      );
      const nextPrimary = record.folderRecords.values().next().value!;
      record.project.defaultFolderId = nextPrimary.folder.folderId;
    }
    this.syncProjectPrimaryFolder(record);
    this.syncProjectWatches();
    this.persistProjects();
    for (const rt of this.runtimes.values()) {
      if (rt.projectId === projectId) rt.syncAuthorizedRoots();
    }
    return record.project;
  }

  async removeProject(projectId: string): Promise<void> {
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
        savePersistedProjects(this.options.projectsFilePath, remaining, removedProjectFolders, nextSessionOwners);
      } catch {
        throw new Error("无法保存项目移除状态，请检查 Pi Studio 数据目录的写入权限。");
      }
    }
    this.removedProjectFolders = removedProjectFolders;
    this.sessionOwners = nextSessionOwners;
    this.projects.delete(projectId);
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
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  }

  getProject(projectId: string): { project: RegisteredProject } | undefined {
    const rec = this.projects.get(projectId);
    return rec ? { project: rec.project } : undefined;
  }

  getProjectFolder(projectId: string, folderId?: string): InternalFolderRecord | undefined {
    const rec = this.projects.get(projectId);
    if (!rec) return undefined;
    if (folderId) {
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

    return Array.from(dedup.values()).sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  }

  getSessionLibrary(projectId: string): SessionLibrary {
    return {
      archive: this.listSessionsForProject(projectId, "archive"),
      trash: this.listSessionsForProject(projectId, "trash")
    };
  }

  async manageSession(
    projectId: string, folderId: string, sessionId: string, from: SessionLocation, action: SessionLibraryAction, fileName?: string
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
        if (this.sessionOwners.delete(sessionOwnerKey(meta))) {
          this.persistProjects();
        }
      }
    } finally {
      this.movingFiles.delete(file);
      for (const runtime of runtimes) {
        this.emitBroadcast({ type: "session_closed", sessionKey: runtime.sessionKey });
      }
    }
    this.emitBroadcast({ type: "sessions_changed", projectId });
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
      await previous.ensureStarted();
      if (previous.isUnusedDraft) {
        previous.touch();
        return previous;
      }
    }

    const sessionKey = `${projectId}:draft-${Date.now()}-${++this.draftCounter}`;
    const runtime = new SessionRuntime({
      sessionKey,
      projectId,
      cwd: targetFolder.folder.path,
      projectName: record.project.name,
      piBin: this.options.piBin,
      sessionDir: this.options.sessionDirOverride ?? targetFolder.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode,
      extraSystemPrompt: this.buildExtraSystemPrompt(record.project, targetFolder.folder.path),
      trustNotice: targetFolder.folder.trustNotice,
      getProject: () => this.projects.get(projectId)?.project
    });
    this.observeRuntime(runtime);
    this.runtimes.set(sessionKey, runtime);
    await runtime.ensureStarted();
    if (runtime.currentSessionFile) {
      this.sessionFileIndex.set(`${projectId}:${resolve(runtime.currentSessionFile)}`, sessionKey);
      this.recordSessionOwner(projectId, runtime.currentSessionId, runtime.currentSessionFile);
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
  } {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }

    let matchedMeta: Omit<HistoricalSessionMeta, "isActiveInWeb"> | null = null;
    let ownerFolder: InternalFolderRecord | undefined;
    const folders = selection?.folderId
      ? [record.folderRecords.get(selection.folderId)]
      : record.folderRecords.values();
    for (const fr of folders) {
      if (!fr) continue;
      const candidate = this.resolveAuthorizedSessionForProject(
        projectId,
        fr,
        sessionIdOrFile,
        "active",
        selection?.fileName
      );
      if (candidate) {
        matchedMeta = candidate;
        ownerFolder = fr;
        break;
      }
    }

    if (!matchedMeta || !ownerFolder) {
      throw new Error(`在当前项目中找不到指定的会话：${sessionIdOrFile}`);
    }
    return { record, matchedMeta, ownerFolder };
  }

  /**
   * Resume an authorized native Pi session file across any folder of the project.
   * Single-writer guarantee: if already open, reuses the exact same `SessionRuntime`.
   */
  async resumeSession(projectId: string, sessionIdOrFile: string, selection?: { folderId: string; fileName: string }): Promise<SessionRuntime> {
    const { record, matchedMeta, ownerFolder } = this.resolveSessionAcrossFolders(projectId, sessionIdOrFile, selection);

    const file = resolve(matchedMeta.filePath);
    if (this.movingFiles.has(realpathSync(file))) throw new Error("会话正在移动，请稍后重试。");
    const fileKey = `${projectId}:${file}`;
    const indexedKey = this.sessionFileIndex.get(fileKey);
    // A draft may receive its native file after the first prompt, after registration.
    const existing = (indexedKey && this.runtimes.get(indexedKey)) || Array.from(this.runtimes.values()).find(rt =>
      rt.projectId === projectId && (rt.currentSessionFile ? resolve(rt.currentSessionFile) === file
        : rt.cwd === ownerFolder.folder.path && rt.currentSessionId === matchedMeta.sessionId));
    if (existing) {
      this.sessionFileIndex.set(fileKey, existing.sessionKey);
      await existing.attachViewer();
      return existing;
    }

    const baseKey = `${projectId}:${matchedMeta.sessionId}`;
    const sessionKey = this.runtimes.has(baseKey)
      ? `${baseKey}:${crypto.createHash("sha256").update(file).digest("hex").slice(0, 16)}`
      : baseKey;
    const runtime = new SessionRuntime({
      sessionKey,
      projectId,
      cwd: ownerFolder.folder.path,
      projectName: record.project.name,
      piBin: this.options.piBin,
      sessionFile: matchedMeta.filePath,
      sessionDir: this.options.sessionDirOverride ?? ownerFolder.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode,
      extraSystemPrompt: this.buildExtraSystemPrompt(record.project, ownerFolder.folder.path),
      trustNotice: ownerFolder.folder.trustNotice,
      getProject: () => this.projects.get(projectId)?.project
    });
    this.observeRuntime(runtime);
    this.runtimes.set(sessionKey, runtime);
    this.sessionFileIndex.set(fileKey, sessionKey);
    await runtime.ensureStarted();
    return runtime;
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

  async refreshAfterAuthOrModelsChange(): Promise<{ reloaded: number; deferred: number }> {
    for (const record of this.projects.values()) {
      for (const fr of record.folderRecords.values()) {
        fr.folder.trustNotice = inspectProjectTrust(fr.folder.path, this.options.agentDirOverride);
      }
      this.syncProjectPrimaryFolder(record);
    }
    let reloaded = 0;
    let deferred = 0;
    const tasks = Array.from(this.runtimes.values()).map(async (rt) => {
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
      if (!forceRefresh && !activeRt.hasStaleConfigSignature()) {
        return activeRt.getSnapshot().availableModels;
      }
      if (activeRt.canMoveSession) {
        const outcome = await activeRt.reloadForConfigChange().catch(() => "skipped" as const);
        if (outcome === "reloaded") {
          return activeRt.getSnapshot().availableModels;
        }
      }
    }

    const firstProj = this.getProjects()[0];
    const probeCwd = firstProj?.cwd || process.cwd();
    const rpc = new PiRpcProcess({
      piBin: this.options.piBin,
      cwd: probeCwd,
      sessionDir: this.options.sessionDirOverride,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode
    });
    try {
      await rpc.start();
      const res = await rpc.sendCommand<{ models?: RawPiModel[] }>({ type: "get_available_models" }, 8000);
      return Array.isArray(res?.models)
        ? res.models.filter(allowsStudioModel).map((m) => sanitizeModelInfo(m)).filter((m): m is SafeModelInfo => Boolean(m))
        : [];
    } catch {
      return [];
    } finally {
      await rpc.shutdown(1000).catch(() => {});
    }
  }

  async reclaimIdleRuntimes(now = Date.now()): Promise<string[]> {
    if (this.options.idleTimeoutMs <= 0) return [];
    const reclaimed: string[] = [];
    for (const [key, rt] of this.runtimes.entries()) {
      if (rt.currentProcessState !== "ready") continue;
      if (!rt.canMoveSession) continue;
      if (now - rt.lastActivityAt < this.options.idleTimeoutMs) continue;
      await rt.shutdown("reclaimed");
      reclaimed.push(key);
    }
    return reclaimed;
  }

  async shutdownAll(): Promise<void> {
    this.sessionLibraryWatcher.close();
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    this.emitBroadcast({
      type: "service_stopping",
      reason: "本地 Pi Studio 服务正在停止"
    });
    await Promise.allSettled(
      Array.from(this.runtimes.values()).map((rt) => rt.shutdown("stopped"))
    );
    this.runtimes.clear();
    this.sessionFileIndex.clear();
  }
}
