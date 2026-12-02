import { existsSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { inspectProjectTrust, resolvePiSessionDir } from "../pi/discovery.js";
import { listProjectSessions, resolveAuthorizedSessionFile } from "../pi/session-store.js";
import type {
  ActiveSessionSummary,
  HistoricalSessionMeta,
  RegisteredProject,
  WsServerMessage
} from "../shared/types.js";
import { hashProjectId } from "./auth.js";
import { SessionRuntime } from "./session-runtime.js";

export interface RuntimeManagerOptions {
  piBin: string;
  idleTimeoutMs: number;
  sessionDirOverride?: string;
  agentDirOverride?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
}

interface InternalProjectRecord {
  project: RegisteredProject;
  sessionDir: string;
  isCustomSharedDir: boolean;
}

/**
 * Multi-project daemon runtime manager:
 * - Maps canonical project roots (`realpath`) to isolated `projectId` records
 * - Enforces single-writer per-session `SessionRuntime`
 * - Lazily spawns Pi only for active sessions (never for every historical session)
 * - Reclaims idle non-busy Pi subprocesses after `idleTimeoutMs`
 */
export class RuntimeManager {
  private projects = new Map<string, InternalProjectRecord>();
  private runtimes = new Map<string, SessionRuntime>();
  private sessionFileIndex = new Map<string, string>(); // `${projectId}:${filePath}` -> sessionKey
  private listeners = new Set<(msg: WsServerMessage) => void>();
  private idleTimer: NodeJS.Timeout | null = null;
  private draftCounter = 0;
  readonly options: RuntimeManagerOptions;

  constructor(options: RuntimeManagerOptions) {
    this.options = options;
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

  private emitBroadcast(msg: WsServerMessage): void {
    for (const listener of this.listeners) {
      listener(msg);
    }
  }

  registerProject(rawDir: string): RegisteredProject {
    const resolved = resolve(rawDir);
    if (!existsSync(resolved)) {
      throw new Error(`项目目录不存在：${resolved}`);
    }
    const canonical = realpathSync(resolved);
    const projectId = hashProjectId(canonical);
    const now = Date.now();
    const { sessionDir, isCustomSharedDir } = resolvePiSessionDir(canonical, {
      sessionDirOverride: this.options.sessionDirOverride,
      agentDir: this.options.agentDirOverride
    });
    const trustNotice = inspectProjectTrust(canonical, this.options.agentDirOverride);

    const existing = this.projects.get(projectId);
    if (existing) {
      existing.project.lastOpenedAt = now;
      existing.project.trustNotice = trustNotice;
      existing.sessionDir = sessionDir;
      existing.isCustomSharedDir = isCustomSharedDir;
      return existing.project;
    }

    const project: RegisteredProject = {
      projectId,
      cwd: canonical,
      name: basename(canonical) || canonical,
      addedAt: now,
      lastOpenedAt: now,
      trustNotice
    };
    this.projects.set(projectId, {
      project,
      sessionDir,
      isCustomSharedDir
    });
    return project;
  }

  getProjects(): RegisteredProject[] {
    return Array.from(this.projects.values())
      .map((r) => r.project)
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  }

  getProject(projectId: string): InternalProjectRecord | undefined {
    return this.projects.get(projectId);
  }

  listSessionsForProject(projectId: string): HistoricalSessionMeta[] {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const rawList = listProjectSessions(record.project.cwd, record.sessionDir, record.isCustomSharedDir);
    const activeByFile = new Map<string, SessionRuntime>();
    const activeById = new Map<string, SessionRuntime>();
    for (const rt of this.runtimes.values()) {
      if (rt.projectId !== projectId) continue;
      if (rt.currentSessionFile) activeByFile.set(resolve(rt.currentSessionFile), rt);
      if (rt.currentSessionId) activeById.set(rt.currentSessionId, rt);
    }

    return rawList.map((meta) => {
      const active = activeByFile.get(resolve(meta.filePath)) || activeById.get(meta.sessionId);
      const summary = active?.getSummary();
      return {
        ...meta,
        isActiveInWeb: Boolean(active && active.currentProcessState !== "reclaimed" && active.currentProcessState !== "stopped"),
        activeSessionKey: active?.sessionKey,
        activeStatus: summary
          ? summary.waitingInput
            ? "waiting_input"
            : summary.isBusy
              ? "running"
              : "idle"
          : undefined
      };
    });
  }

  /**
   * Smart landing when opening a project from CLI or switching projects:
   * - If the project already has a busy/waiting runtime, attach to it.
   * - Else if it has an active ready draft/resumed runtime, attach to it.
   * - Otherwise open a fresh draft session (which Pi doesn't persist until first message).
   */
  async openProjectDefaultSession(projectId: string): Promise<SessionRuntime> {
    const projectRuntimes = Array.from(this.runtimes.values()).filter(
      (rt) => rt.projectId === projectId && rt.currentProcessState !== "stopped"
    );

    const busy = projectRuntimes.find((rt) => rt.isBusy);
    if (busy) {
      await busy.ensureStarted();
      return busy;
    }

    const ready = projectRuntimes.sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0];
    if (ready && ready.currentProcessState !== "reclaimed") {
      await ready.ensureStarted();
      return ready;
    }

    return this.createDraftSession(projectId);
  }

  async createDraftSession(projectId: string): Promise<SessionRuntime> {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const sessionKey = `${projectId}:draft-${Date.now()}-${++this.draftCounter}`;
    const runtime = new SessionRuntime({
      sessionKey,
      projectId,
      cwd: record.project.cwd,
      projectName: record.project.name,
      piBin: this.options.piBin,
      sessionDir: this.options.sessionDirOverride ?? record.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode,
      trustNotice: record.project.trustNotice
    });
    runtime.on("broadcast", (msg) => this.emitBroadcast(msg));
    this.runtimes.set(sessionKey, runtime);
    await runtime.ensureStarted();
    if (runtime.currentSessionFile) {
      this.sessionFileIndex.set(`${projectId}:${resolve(runtime.currentSessionFile)}`, sessionKey);
    }
    return runtime;
  }

  /**
   * Resume an authorized native Pi session file for a project.
   * Single-writer guarantee: if already open, reuses the exact same `SessionRuntime`.
   */
  async resumeSession(projectId: string, sessionIdOrFile: string): Promise<SessionRuntime> {
    const record = this.projects.get(projectId);
    if (!record) {
      throw new Error(`未授权或不存在的项目：${projectId}`);
    }
    const meta = resolveAuthorizedSessionFile(
      record.project.cwd,
      record.sessionDir,
      sessionIdOrFile,
      record.isCustomSharedDir
    );
    if (!meta) {
      throw new Error(`在当前项目中找不到指定的会话：${sessionIdOrFile}`);
    }

    const fileKey = `${projectId}:${resolve(meta.filePath)}`;
    const existingKey = this.sessionFileIndex.get(fileKey);
    if (existingKey && this.runtimes.has(existingKey)) {
      const existing = this.runtimes.get(existingKey)!;
      await existing.ensureStarted();
      return existing;
    }

    const sessionKey = `${projectId}:${meta.sessionId}`;
    const runtime = new SessionRuntime({
      sessionKey,
      projectId,
      cwd: record.project.cwd,
      projectName: record.project.name,
      piBin: this.options.piBin,
      sessionFile: meta.filePath,
      sessionDir: this.options.sessionDirOverride ?? record.sessionDir,
      agentDir: this.options.agentDirOverride,
      offline: this.options.offline,
      approveMode: this.options.approveMode,
      trustNotice: record.project.trustNotice
    });
    runtime.on("broadcast", (msg) => this.emitBroadcast(msg));
    this.runtimes.set(sessionKey, runtime);
    this.sessionFileIndex.set(fileKey, sessionKey);
    await runtime.ensureStarted();
    return runtime;
  }

  getRuntime(sessionKey: string): SessionRuntime | undefined {
    return this.runtimes.get(sessionKey);
  }

  getActiveSummaries(): ActiveSessionSummary[] {
    return Array.from(this.runtimes.values())
      .filter((rt) => rt.currentProcessState !== "reclaimed" && rt.currentProcessState !== "stopped")
      .map((rt) => rt.getSummary());
  }

  getBusySummaries(): ActiveSessionSummary[] {
    return this.getActiveSummaries().filter((s) => s.isBusy || s.waitingInput);
  }

  async reclaimIdleRuntimes(now = Date.now()): Promise<string[]> {
    if (this.options.idleTimeoutMs <= 0) return [];
    const reclaimed: string[] = [];
    for (const [key, rt] of this.runtimes.entries()) {
      if (rt.currentProcessState !== "ready") continue;
      if (rt.isBusy || rt.waitingInput) continue;
      if (now - rt.lastActivityAt < this.options.idleTimeoutMs) continue;
      await rt.shutdown("reclaimed");
      reclaimed.push(key);
    }
    return reclaimed;
  }

  async shutdownAll(): Promise<void> {
    if (this.idleTimer) {
      clearInterval(this.idleTimer);
      this.idleTimer = null;
    }
    this.emitBroadcast({
      type: "service_stopping",
      reason: "本地 pi-web 服务正在停止"
    });
    await Promise.allSettled(
      Array.from(this.runtimes.values()).map((rt) => rt.shutdown("stopped"))
    );
    this.runtimes.clear();
    this.sessionFileIndex.clear();
  }
}
