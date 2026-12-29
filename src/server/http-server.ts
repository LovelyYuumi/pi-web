import { DEFER_HISTORY_AT, RECENT_TURN_COUNT } from "../shared/types.js";
import { readPackageVersion } from "../cli/update.js";
import { projectBrief } from "../pi/project-brief.js";
import { currentCheckBase } from "../../extensions/turn-file-tracker.mjs";
import { reviewRequest } from "../shared/local-review.js";
import { runLocalReview } from "./local-review.js";
import { readVerifyArtifactFile } from "./browser-verify.js";
import { searchSessionText } from "../pi/session-search.js";
import { workspaceFile } from "../shared/workspace-path.js";
import crypto from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { access, constants, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { pipeline } from "node:stream/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ConfigScope,
  CustomProviderUpsertInput,
  DaemonStatusPayload,
  DriverRevealResult,
  ExtensionDialogResponsePayload,
  HistoricalSessionMeta,
  SessionSnapshot,
  ImageContent,
  ThinkingLevel
} from "../shared/types.js";
import { filterModelsByEnabledPatterns } from "../shared/model-scope.js";
import { isGeneratedImagePath } from "../shared/generated-images.js";
import { absoluteChatImagePath, normalizeWorkspaceImageRelPath, relativeMarkdownImagePath } from "../shared/markdown-image.js";
import {
  isSensitiveAttachmentPath,
  MAX_TEXT_ATTACHMENT_BYTES,
  sanitizeTextAttachment
} from "../shared/secret-file-guard.js";
import { ProviderAuthManager } from "../pi/provider-auth.js";
import { COMPACTION_TIMEOUT_MS } from "../pi/rpc-process.js";
import { isPiVersionBelowReference, REFERENCE_PI_VERSION, resolveAgentDir } from "../pi/discovery.js";
import { canInstallManagedPi, exposeManagedPiOnPath, getManagedPiBinaryPath, installManagedPiBinary } from "../pi/install.js";
import { ProviderQuotaManager } from "../pi/provider-quota.js";
import { UsageQueries } from "../pi/usage-queries.js";
import { normalizeUsageRange } from "../pi/usage-analytics.js";
import {
  disconnectMagpieFromPi,
  inspectMagpieStatus,
  runMagpieAction,
  syncMagpieToPi,
  uninstallMagpieFromHost
} from "../pi/magpie.js";
import { isThirdPartyAgentId, ThirdPartyAgentManager } from "../pi/third-party-agents.js";
import { normalizeAcpPermissionMode, normalizeAcpProviderId } from "../../extensions/acp-permissions.mjs";
import { normalizeQoderPermissionMode } from "../../extensions/qoder/settings.mjs";
import { desktopDriver } from "../../extensions/desktop-runtime.mjs";
import { computerControlsStatus, prepareBrowser, prepareDesktop, probeBrowserConnection, probeDesktopPermissions } from "../pi/computer-controls.js";
import { WebToolsManager } from "../pi/web-tools.js";
import { MemoryManager } from "../pi/memory-manager.js";
import {
  askSideQuestion,
  generateProjectAgentsDraft,
  generateSessionRecap,
  runStatelessPiPrompt,
  writeProjectAgentsMd
} from "../pi/quick-actions.js";
import { isBlockedSecretFile, TurnBusyError } from "./turn-file-store.js";
import { perfStart } from "./perf-log.js";
import { ImageGenerationManager } from "../pi/image-generation.js";
import { readMacAppearance } from "./macos-appearance.js";
import {
  deleteCustomProvider,
  readCustomProvidersSafe,
  readDefaultPermissionMode,
  readPiModelSettings,
  setModelContextWindowOverride,
  upsertCustomProvider,
  writeDefaultPermissionMode,
  writePiModelSettings
} from "../pi/settings-store.js";
import { McpAuthFlowManager } from "../pi/mcp-manager.js";
import { parseCookieHeader, type AuthManager, type BrowserSession } from "./auth.js";
import { handleConfigRoute } from "./config-routes.js";
import { handleGitRoute } from "./git-routes.js";
import { handleLivePreviewRoute } from "./live-preview-routes.js";
import { LivePreviewProxyManager } from "./live-preview-proxy.js";
import { handleTaskBoardRoute } from "./task-board-routes.js";
import { handleWorktreeRoute } from "./worktree-routes.js";
import { ConfigWatcher, type ConfigWatchEvent } from "./config-watcher.js";
import { computeServerBuildId } from "./build-fingerprint.js";
import { StudioUpdate, type StudioUpdateOptions } from "./studio-update.js";
import { isExternalEditorId, openDirectoryInEditor, openFileInEditor, resolveEditorBinary } from "../platform/editor-ui.js";
import { getPlatformCapabilities } from "../platform/index.js";
import { isPathInsideDir, pathsEqual } from "../platform/paths.js";
import { browseLocalDirectories, pickNativeDirectory, revealInFileManager } from "./fs-browse.js";
import { importTemporaryChatImage, readMarkdownImage, readSavedChatImage, readWorkspaceChatImage } from "./markdown-image-preview.js";
import type { RuntimeManager } from "./runtime-manager.js";
import { TerminalManager } from "./terminal-manager.js";
import { readWebPagePreview } from "./web-page-preview.js";
import {
  FileConflictError,
  FileNotFoundError,
  ForbiddenPathError,
  assertPreviewAssetAllowed,
  recordedEditTarget,
  getFolderGitDiff,
  getProjectGitStatus,
  hasExternalSymlinkSegment,
  hasSymlinkSegment,
  isBlockedExternalSecretFile,
  isRedactedConfigFile,
  listFolderTreePage,
  readExternalFilePreview,
  readFolderFilePreview,
  readFolderFileSlice,
  resolveConfinedPath,
  resolveExternalFilePath,
  statExternalFileMeta,
  statFolderFileMeta,
  writeExternalFile,
  writeFolderFile
} from "./workspace-inspector.js";
import { AutomationScheduler } from "./automation-scheduler.js";
import { handleAutomationRoute } from "./automation-routes.js";
import { WorkspaceFileIndex } from "./workspace-file-index.js";
import { isAllowedHost, isAllowedOrigin, PiWebWsServer } from "./ws-server.js";

const MAX_JSON_BODY_BYTES = 12 * 1024 * 1024; // Allow base64 image attachments up to ~8MB
const UPDATE_IN_PROGRESS = "Pi Studio 正在安装更新。";
const MAX_PREVIEW_ASSET_BYTES = 32 * 1024 * 1024;
const PREVIEW_SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_PREVIEW_SESSIONS = 64;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wasm": "application/wasm",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

export interface HttpServerOptions {
  host?: string;
  preferredPort: number;
  strictPort?: boolean;
  instanceId: string;
  startedAt: string;
  buildId?: string;
  getCurrentBuildId?: () => string;
  updateOverrides?: Pick<StudioUpdateOptions, "check" | "install">;
  piBin: string;
  piVersion: string;
  piWarning?: string;
  stateDir?: string;
  offline?: boolean;
  auth: AuthManager;
  runtimes: RuntimeManager;
  providerAuth?: ProviderAuthManager;
  providerQuota?: ProviderQuotaManager;
  usageQueries?: UsageQueries;
  terminals?: TerminalManager;
  webDistDir?: string;
  launchedBy?: "cli" | "desktop";
  onRequestStop: (opts?: { restarting?: boolean; revokeSessions?: boolean }) => Promise<void>;
  onRequestRestart?: (opts: { handoffCode: string; projectId?: string; piBin?: string }) => Promise<void>;
}

function openingSnapshot(req: IncomingMessage, snapshot: SessionSnapshot): SessionSnapshot {
  if (req.headers["x-pi-web-history"] !== "recent" || snapshot.turns.length < DEFER_HISTORY_AT) return snapshot;
  // Match the eagerly rendered turns. Keep the entire current turn,
  // dialogs, queue and branch state while the live socket attaches.
  return { ...snapshot, pendingHistory: snapshot.turns.length - RECENT_TURN_COUNT, turns: snapshot.turns.slice(-RECENT_TURN_COUNT) };
}

function jsonHeaders(res: ServerResponse, status: number, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  jsonHeaders(res,status,extraHeaders);
  res.end(payload);
}

async function sendHistory(res: ServerResponse, snapshot: SessionSnapshot, prefix?: string) {
  const {turns,...metadata} = snapshot;
  if (turns.length < DEFER_HISTORY_AT) return sendJson(res,200,{snapshot});

  // Bind the prefix to the session and branch. Hash the exact JSON we already
  // encode, including tool evidence, edits and reverts, not just the turn IDs.
  const count = turns.length - RECENT_TURN_COUNT;
  const hash = prefix && !snapshot.pendingHistory ? crypto.createHash("sha256")
    .update(JSON.stringify([snapshot.sessionKey, snapshot.sessionId, snapshot.activeLeafId, count])) : null;
  let historyPrefix: string | undefined;

  // Freeze a single revision before yielding. Encoding smaller strings avoids
  // a second snapshot-sized UTF-8 allocation and respects socket backpressure.
  const chunks = [];
  let chunk = '{"snapshot":' + JSON.stringify(metadata).slice(0,-1) + ',"turns":[';
  for (let i=0;i<turns.length;i++) {
    if (i) chunk += ",";
    const encoded = JSON.stringify(turns[i]);
    chunk += encoded;
    if (hash && i < count) {
      hash.update(encoded).update("\n");
      if (i + 1 === count) {
        historyPrefix = count + "." + hash.digest("hex");
        if (prefix === historyPrefix) {
          return sendJson(res, 200, {
            snapshot: { ...metadata, turns: turns.slice(count) },
            historyPrefix, reusedPrefix: count
          });
        }
      }
    }
    if (chunk.length >= 256 * 1024) {
      chunks.push(chunk);
      chunk = "";
    }
  }
  chunk += historyPrefix ? `]},"historyPrefix":"${historyPrefix}"}` : "]}}";
  if (!chunks.length) {
    jsonHeaders(res,200);
    res.end(chunk);
    return;
  }
  chunks.push(chunk);
  jsonHeaders(res,200);
  // pipeline closes the response on a disconnect, including a tab switch.
  await pipeline(chunks,res).catch(() => res.destroy());
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error("请求体过大");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("请求体必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function defaultWebDistDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Compiled: dist/server/http-server.js -> dist/web
  const compiledCandidate = resolve(here, "..", "web");
  if (existsSync(join(compiledCandidate, "index.html"))) {
    return compiledCandidate;
  }
  // Source fallback (e.g., vitest running TS directly from src/server/)
  return resolve(here, "..", "..", "dist", "web");
}

export class PiWebHttpServer {
  private server: http.Server;
  private wsServer: PiWebWsServer;
  private options: HttpServerOptions;
  private boundPort = 0;
  private readonly webDistDir: string;
  private readonly providerAuth: ProviderAuthManager;
  private readonly providerQuota: ProviderQuotaManager;
  private quotaSampleStartupTimer: ReturnType<typeof setTimeout> | null = null;
  private quotaSampleInterval: ReturnType<typeof setInterval> | null = null;
  private readonly agents: ThirdPartyAgentManager;
  private readonly webTools: WebToolsManager;
  private readonly memories: MemoryManager;
  private readonly images: ImageGenerationManager;
  private readonly terminals: TerminalManager;
  private readonly mcpAuthFlows: McpAuthFlowManager;
  private readonly configWatcher: ConfigWatcher;
  private readonly fileIndex: WorkspaceFileIndex;
  private readonly automations: AutomationScheduler;
  private readonly livePreview = new LivePreviewProxyManager();
  private pendingMutations = 0;
  private reviewRunning = false;
  private restartPending = false;
  private shuttingDown = false;

  private isStopping(): boolean {
    return this.restartPending || this.shuttingDown;
  }

  markStopping(): void {
    this.shuttingDown = true;
  }
  private readonly unsubscribeProjectFolders: () => void;
  private configRevision = 0;
  private readonly previewSessions = new Map<
    string,
    | { kind: "project"; projectId: string; folderId: string; expiresAt: number }
    | { kind: "external"; baseDir: string; expiresAt: number }
  >();
  private readonly startupBuildId: string;
  private readonly studioUpdate: StudioUpdate;
  private readonly usageAnalytics: UsageQueries;
  private readonly staticAssetCache = new Map<
    string,
    { mtimeMs: number; size: number; raw: Buffer; gzip?: Buffer }
  >();
  private staticAssetCacheBytes = 0;
  private configWriteQueue: Promise<unknown> = Promise.resolve();

  private enqueueConfigWrite<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.configWriteQueue.then(fn, fn);
    this.configWriteQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  constructor(options: HttpServerOptions) {
    this.options = options;
    this.webDistDir = options.webDistDir || defaultWebDistDir();
    this.startupBuildId = options.buildId || computeServerBuildId();
    this.studioUpdate = new StudioUpdate({
      offline: Boolean(options.offline), canRestart: Boolean(options.onRequestRestart), ...options.updateOverrides
    });
    this.providerAuth =
      options.providerAuth ??
      new ProviderAuthManager({
        piBin: options.piBin,
        agentDirOverride: options.runtimes.options.agentDirOverride
      });
    this.usageAnalytics = options.usageQueries ?? new UsageQueries(options.runtimes.options.agentDirOverride);
    this.providerQuota =
      options.providerQuota ??
      new ProviderQuotaManager({
        scanLocalUsage: () => this.usageAnalytics.local(),
        piBin: options.piBin,
        agentDirOverride: options.runtimes.options.agentDirOverride,
        stateDir: options.stateDir,
        offline: options.runtimes.options.offline,
        providerAuth: this.providerAuth
      });

    this.agents = new ThirdPartyAgentManager({
      piBin: options.piBin,
      agentDirOverride: options.runtimes.options.agentDirOverride,
      offline: options.runtimes.options.offline,
      onReady: () => {
        this.providerAuth.invalidateCache();
        return options.runtimes.refreshAfterAuthOrModelsChange();
      }
    });
    if (!options.runtimes.options.offline) {
      try {
        if (this.agents.needsQoderExtensionUpdate()) {
          this.agents.updateInstalledQoder();
          this.agents.refreshQoderModelsSilently();
        }
      } catch {
        console.warn("无法更新 Pi Studio 管理的 Qoder 扩展，可在第三方 Agent 设置中重试。");
      }
    }
    this.webTools = new WebToolsManager({
      piBin: options.piBin,
      agentDirOverride: options.runtimes.options.agentDirOverride,
      offline: options.runtimes.options.offline,
      qoderNeedsUpdate: () => this.agents.needsQoderExtensionUpdate(),
      prepareQoder: () => this.agents.updateInstalledQoder(),
      refreshRuntimes: () => options.runtimes.refreshAfterAuthOrModelsChange()
    });
    this.memories = new MemoryManager({
      execution: options.runtimes.execution,
      stateDir: options.stateDir || join(resolveAgentDir(options.runtimes.options.agentDirOverride), ".pi-studio-state"),
      piBin: options.piBin,
      agentDirOverride: options.runtimes.options.agentDirOverride,
      sessionDirOverride: options.runtimes.options.sessionDirOverride,
      offline: options.runtimes.options.offline,
      canRunBackground: () => !this.isStopping() && this.getAllBusySummaries().length === 0
    });
    this.terminals = options.terminals ?? new TerminalManager();
    this.images = new ImageGenerationManager(options.piBin, options.runtimes.options.agentDirOverride, options.runtimes.options.offline);
    this.mcpAuthFlows = new McpAuthFlowManager({
      piBin: options.piBin,
      agentDirOverride: options.runtimes.options.agentDirOverride
    });
    this.wsServer = new PiWebWsServer(
      options.auth,
      options.runtimes,
      () => this.boundPort,
      this.terminals
    );
    this.configWatcher = new ConfigWatcher({
      agentDir: resolveAgentDir(options.runtimes.options.agentDirOverride),
      projects: options.runtimes.getProjects(),
      onChange: (event) => {
        void this.handleExternalConfigChange(event);
      }
    });
    this.fileIndex = new WorkspaceFileIndex();
    this.automations = new AutomationScheduler({
      filePath: options.stateDir ? join(options.stateDir, "automations.json") : undefined,
      runtimes: options.runtimes,
      canStartRun: () => !this.isStopping(),
      onChanged: () => {
        this.wsServer.broadcast({ type: "automations_updated" });
      }
    });
    this.automations.start();
    this.unsubscribeProjectFolders = options.runtimes.onProjectFoldersChanged((projects) => {
      this.configWatcher.syncProjects(projects);
      this.fileIndex.invalidateAll();
    });
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.on("upgrade", (req, socket, head) => {
      this.wsServer.handleUpgrade(req, socket, head);
    });
  }

  private getProviderAuth(): ProviderAuthManager {
    return this.providerAuth;
  }

  get port(): number {
    return this.boundPort;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  ensureDefaultWebSearch(): boolean {
    return this.webTools.ensureDefaultSearchEnabled();
  }

  startMemoryScheduler(): void {
    this.memories.startBackgroundScheduler();
  }

  private invalidateProviderQuota(): void {
    this.providerQuota.invalidateCache();
    this.options.runtimes.execution.observeQuotas();
  }

  private async readProviderQuota(models: Parameters<ProviderQuotaManager["getQuotas"]>[0], force: boolean) {
    const quotas = await this.providerQuota.getQuotas(models, force);
    // A custom endpoint can reuse a built-in provider ID without sharing its subscription.
    const custom = new Set(readCustomProvidersSafe(this.options.runtimes.options.agentDirOverride).map(p => p.providerId));
    this.options.runtimes.execution.observeQuotas({ ...quotas, live: quotas.live.filter(q => !custom.has(q.providerId)) });
    return quotas;
  }

  startQuotaHistorySampler(): void {
    if (this.options.offline) return;
    if (this.quotaSampleStartupTimer || this.quotaSampleInterval) return;
    const sampleOnce = () => {
      void this.options.runtimes
        .getAvailableModelsSnapshot({ forceRefresh: false })
        .then((models) => this.readProviderQuota(models, false))
        .catch(() => {
          // Background quota sampling is strictly best-effort.
        });
    };
    this.quotaSampleStartupTimer = setTimeout(() => {
      this.quotaSampleStartupTimer = null;
      sampleOnce();
    }, 8_000);
    this.quotaSampleStartupTimer.unref();
    this.quotaSampleInterval = setInterval(sampleOnce, 15 * 60_000);
    this.quotaSampleInterval.unref();
  }

  async listen(): Promise<number> {
    const host = "127.0.0.1";
    const tryListen = (port: number): Promise<number> =>
      new Promise((resolvePort, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          this.server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          this.server.off("error", onError);
          const addr = this.server.address();
          resolvePort(typeof addr === "object" && addr ? addr.port : port);
        };
        this.server.once("error", onError);
        this.server.once("listening", onListening);
        this.server.listen(port, host);
      });

    if (this.options.strictPort) {
      this.boundPort = await tryListen(this.options.preferredPort);
      await this.livePreview.start();
      return this.boundPort;
    }

    const startPort = this.options.preferredPort;
    for (let offset = 0; offset < 20; offset++) {
      try {
        this.boundPort = await tryListen(startPort + offset);
        await this.livePreview.start();
        return this.boundPort;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") {
          throw err;
        }
      }
    }
    this.boundPort = await tryListen(0);
    await this.livePreview.start();
    return this.boundPort;
  }

  async close(): Promise<void> {
    this.unsubscribeProjectFolders();
    this.configWatcher.close();
    this.fileIndex.dispose();
    this.usageAnalytics.close();
    await this.automations.stop();
    this.agents.cancel();
    this.webTools.cancel();
    this.memories.stop();
    if (this.quotaSampleStartupTimer) {
      clearTimeout(this.quotaSampleStartupTimer);
      this.quotaSampleStartupTimer = null;
    }
    if (this.quotaSampleInterval) {
      clearInterval(this.quotaSampleInterval);
      this.quotaSampleInterval = null;
    }
    this.images.cancel();
    this.mcpAuthFlows.cancelAll();
    this.previewSessions.clear();
    await this.livePreview.close();
    this.wsServer.closeAll();
    const s = this.server as http.Server & {
      closeIdleConnections?: () => void;
      closeAllConnections?: () => void;
    };
    await new Promise<void>((resolveClose) => {
      const forceTimer = setTimeout(() => {
        s.closeAllConnections?.();
      }, 150);
      forceTimer.unref();
      s.close(() => {
        clearTimeout(forceTimer);
        resolveClose();
      });
      s.closeIdleConnections?.();
    });
  }

  private getCspHeader(): string {
    const port = this.boundPort;
    const previewFrames = this.livePreview.getCspFrameSources();
    const frameSrc = ["'self'", ...previewFrames].join(" ");
    return [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "img-src 'self' data: blob:",
      `frame-src ${frameSrc}`,
      `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
  }

  private checkBuildStatus(): { buildId: string; currentBuildId: string; staleBuild: boolean } {
    const currentBuildId = this.options.getCurrentBuildId
      ? this.options.getCurrentBuildId()
      : computeServerBuildId();
    const staleBuild =
      this.startupBuildId !== "unknown" &&
      currentBuildId !== "unknown" &&
      this.startupBuildId !== currentBuildId;
    return {
      buildId: this.startupBuildId,
      currentBuildId,
      staleBuild
    };
  }

  private getAllBusySummaries() {
    return [...this.options.runtimes.getBusySummaries(), ...this.automations.getActiveBusySummaries()];
  }

  private reserveRestart(res: ServerResponse, projectId?: string, piBin?: string, force = false): string | undefined {
    const restart = this.options.onRequestRestart;
    if (!restart || this.isStopping() ||
      (!force && (this.pendingMutations > 1 || this.getAllBusySummaries().length))) return undefined;
    // Prevent work admission between the final idle check and flushing the handoff.
    this.restartPending = true;
    const handoffCode = crypto.randomBytes(24).toString("base64url");
    res.once("finish", () => {
      void restart({ handoffCode, projectId, ...(piBin ? { piBin } : {}) })
        .catch(() => {})
        .finally(() => { this.restartPending = false; });
    });
    res.once("close", () => {
      if (!res.writableFinished) this.restartPending = false;
    });
    return handoffCode;
  }

  private getStatusPayload(): DaemonStatusPayload {
    const build = this.checkBuildStatus();
    const managedPath = this.options.stateDir ? getManagedPiBinaryPath(this.options.stateDir) : undefined;
    const piManagedInstalled = Boolean(managedPath && existsSync(managedPath));
    const piUsingManaged = Boolean(
      piManagedInstalled && managedPath && pathsEqual(resolve(this.options.piBin), resolve(managedPath))
    );
    const piWarning =
      this.options.piWarning ??
      (isPiVersionBelowReference(this.options.piVersion)
        ? `检测到 Pi ${this.options.piVersion}（参考版本为 ${REFERENCE_PI_VERSION}），建议升级 Pi 或切换到托管版 Pi v${REFERENCE_PI_VERSION}。`
        : undefined);
    return {
      running: true,
      version: readPackageVersion(),
      launchedBy: this.options.launchedBy ?? (process.env.PI_STUDIO_DESKTOP === "1" ? "desktop" : "cli"),
      connectedClients: this.wsServer.getClientCount(),
      platform: getPlatformCapabilities(this.options.piVersion),
      pid: process.pid,
      port: this.boundPort,
      url: this.baseUrl,
      piBin: this.options.piBin,
      piVersion: this.options.piVersion,
      piReferenceVersion: REFERENCE_PI_VERSION,
      ...(piWarning ? { piWarning } : {}),
      piManagedInstalled,
      piUsingManaged,
      canInstallManagedPi: Boolean(this.options.stateDir && canInstallManagedPi()),
      startedAt: this.options.startedAt,
      idleTimeoutMs: this.options.runtimes.options.idleTimeoutMs,
      buildId: build.buildId,
      currentBuildId: build.currentBuildId,
      staleBuild: build.staleBuild,
      canRestart: Boolean(this.options.onRequestRestart),
      projects: this.options.runtimes.getProjects(),
      activeSessions: this.options.runtimes.getActiveSummaries(),
      busySessions: this.getAllBusySummaries(),
      activeAutomationRuns: this.automations.getActiveRunCount()
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let countedMutation = false;
    try {
      const hostHeader = req.headers.host;
      if (!isAllowedHost(hostHeader, this.boundPort)) {
        sendJson(res, 403, { error: "Forbidden host" });
        return;
      }

      const url = new URL(req.url || "/", this.baseUrl);
      const path = url.pathname;
      const method = (req.method || "GET").toUpperCase();
      const endPerf = path.startsWith("/api/") ? perfStart("http", `${method} ${path}`) : null;
      if (endPerf) {
        res.once("finish", () => endPerf(`status=${res.statusCode}`));
      }
      if ((path.startsWith("/api/") || path.startsWith("/internal/")) && method !== "GET" && method !== "HEAD") {
        if (this.isStopping()) {
          sendJson(res, 503, { error: "后台服务正在重启，请稍后重试。" });
          return;
        }
        countedMutation = true;
        this.pendingMutations++;
      }

      if (path.startsWith("/internal/")) {
        await this.handleInternal(req, res, path, method);
        return;
      }

      if (path.startsWith("/api/")) {
        await this.handleApi(req, res, url, path, method);
        return;
      }

      if (path.startsWith("/preview/")) {
        this.handleProjectPreview(res, path, method);
        return;
      }

      this.serveStatic(req, res, path, method);
    } catch (err) {
      if (err instanceof ForbiddenPathError) {
        sendJson(res, 403, { error: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : "服务器内部错误";
      sendJson(res, 500, { error: msg });
    } finally {
      if (countedMutation) this.pendingMutations--;
    }
  }

  private async handleInternal(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    method: string
  ): Promise<void> {
    // Internal CLI endpoints must never be callable from a browser context
    if (req.headers.origin) {
      sendJson(res, 403, { error: "Origin forbidden on internal endpoints" });
      return;
    }

    const tokenHeader = req.headers["x-pi-web-control"];
    const token = typeof tokenHeader === "string" ? tokenHeader : undefined;
    if (!this.options.auth.verifyControlToken(token)) {
      sendJson(res, 401, { error: "Unauthorized control token" });
      return;
    }

    if (method === "GET" && path === "/internal/health") {
      sendJson(res, 200, {
        ok: true,
        instanceId: this.options.instanceId,
        version: readPackageVersion(),
        launchedBy: this.options.launchedBy ?? (process.env.PI_STUDIO_DESKTOP === "1" ? "desktop" : "cli"),
        buildId: this.startupBuildId,
        pid: process.pid,
        port: this.boundPort,
        livePreviewPort: this.livePreview.getPort(),
        piBin: this.options.piBin,
        piVersion: this.options.piVersion
      });
      return;
    }

    if (method === "GET" && path === "/internal/status") {
      sendJson(res, 200, this.getStatusPayload());
      return;
    }

    if (method === "POST" && path === "/internal/handoff") {
      const body = await readJsonBody(req);
      const projectId = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : undefined;
      const handoff = this.options.auth.mintHandoff(projectId);
      sendJson(res, 200, {
        handoffCode: handoff.handoffCode,
        pairingCode: handoff.pairingCode,
        expiresAt: handoff.expiresAt,
        url: this.baseUrl
      });
      return;
    }

    if (method === "POST" && path === "/internal/open-project") {
      const body = await readJsonBody(req);
      const cwd = typeof body.cwd === "string" ? body.cwd : "";
      if (!cwd) {
        sendJson(res, 400, { error: "缺少 cwd" });
        return;
      }
      const project = this.options.runtimes.registerProject(cwd, body.implicit === true);
      const handoff = this.options.auth.mintHandoff(project?.projectId);
      sendJson(res, 200, {
        project,
        handoffCode: handoff.handoffCode,
        pairingCode: handoff.pairingCode,
        expiresAt: handoff.expiresAt,
        url: this.baseUrl
      });
      return;
    }

    if (method === "POST" && path === "/internal/shutdown") {
      const body = await readJsonBody(req);
      if (this.studioUpdate.installing) {
        sendJson(res, 409, { error: UPDATE_IN_PROGRESS });
        return;
      }
      const force = Boolean(body.force);
      const restarting = Boolean(body.restarting);
      const revokeSessions = Boolean(body.revokeSessions);
      const busy = this.getAllBusySummaries();
      if (busy.length > 0 && !force) {
        sendJson(res, 409, {
          error: "仍有运行中或等待确认的任务，请确认后传入 force 停止。",
          busySessions: busy
        });
        return;
      }
      this.shuttingDown = true;
      sendJson(res, 200, { stopping: true, restarting, revokeSessions, busySessions: busy });
      setImmediate(() => {
        void this.options.onRequestStop({ restarting, revokeSessions });
      });
      return;
    }

    sendJson(res, 404, { error: "Internal endpoint not found" });
  }

  private authenticateBrowser(req: IncomingMessage, method: string): { session: BrowserSession } | { status: number; error: string } {
    if (method !== "GET" && method !== "HEAD") {
      if (!isAllowedOrigin(req.headers.origin, this.boundPort)) {
        return { status: 403, error: "不允许的请求来源 (Origin)" };
      }
    } else if (req.headers.origin && !isAllowedOrigin(req.headers.origin, this.boundPort)) {
      return { status: 403, error: "不允许的请求来源 (Origin)" };
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const session = this.options.auth.getBrowserSession(cookies.pi_web_sid);
    if (!session) {
      return { status: 401, error: "未授权访问，请通过本机终端运行 piw 或输入一次性配对码。" };
    }

    if (method !== "GET" && method !== "HEAD") {
      const csrf = typeof req.headers["x-pi-web-csrf"] === "string" ? req.headers["x-pi-web-csrf"] : undefined;
      if (!this.options.auth.verifyCsrf(session, csrf)) {
        return { status: 403, error: "CSRF 校验失败" };
      }
    }

    return { session };
  }

  private async handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    path: string,
    method: string
  ): Promise<void> {
    if (path === "/api/auth/exchange" && method === "POST") {
      if (!isAllowedOrigin(req.headers.origin, this.boundPort)) {
        sendJson(res, 403, { error: "不允许的请求来源 (Origin)" });
        return;
      }
      const body = await readJsonBody(req);
      const code = typeof body.code === "string" ? body.code : "";
      const exchanged = this.options.auth.exchangeCode(code);
      if (!exchanged) {
        sendJson(res, 401, { error: "授权码无效或已过期，请在终端重新运行 piw 获取新链接或配对码。" });
        return;
      }
      const cookie = `pi_web_sid=${encodeURIComponent(exchanged.session.sessionId)}; HttpOnly; SameSite=Strict; Path=/`;
      sendJson(
        res,
        200,
        {
          authenticated: true,
          csrfToken: exchanged.session.csrfToken,
          projectId: exchanged.projectId
        },
        { "Set-Cookie": cookie }
      );
      return;
    }

    if (path === "/api/auth/session" && method === "GET") {
      if (req.headers.origin && !isAllowedOrigin(req.headers.origin, this.boundPort)) {
        sendJson(res, 403, { error: "不允许的请求来源 (Origin)" });
        return;
      }
      const cookies = parseCookieHeader(req.headers.cookie);
      const session = this.options.auth.getBrowserSession(cookies.pi_web_sid);
      const build = this.checkBuildStatus();
      const buildMeta = {
        instanceId: this.options.instanceId,
        stopping: this.isStopping(),
        buildId: build.buildId,
        staleBuild: build.staleBuild,
        canRestart: Boolean(this.options.onRequestRestart)
      };
      if (!session) {
        sendJson(res, 200, { authenticated: false, ...buildMeta });
        return;
      }
      sendJson(res, 200, { authenticated: true, csrfToken: session.csrfToken, ...buildMeta });
      return;
    }

    const authResult = this.authenticateBrowser(req, method);
    if ("error" in authResult) {
      sendJson(res, authResult.status, { error: authResult.error });
      return;
    }

    if (path === "/api/service/project-access" && method === "GET") {
      const cwd = this.options.runtimes.getProject(url.searchParams.get("projectId") ?? "")?.project.cwd;
      if (!cwd) { sendJson(res, 404, { error: "找不到项目。" }); return; }
      try {
        if (!(await stat(cwd)).isDirectory()) { sendJson(res, 200, { result: "missing" }); return; }
        await access(cwd, constants.R_OK | constants.W_OK | constants.X_OK);
        sendJson(res, 200, { result: "accessible" });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const result = code === "ENOENT" || code === "ENOTDIR" ? "missing"
          : code === "EACCES" || code === "EPERM" || code === "EROFS" ? "restricted" : "unknown";
        sendJson(res, 200, { result });
      }
      return;
    }

    if (path === "/api/service/status" && method === "GET") {
      sendJson(res, 200, this.getStatusPayload());
      return;
    }

    if (path === "/api/service/update" && method === "GET") {
      sendJson(res, 200, await this.studioUpdate.status(url.searchParams.get("refresh") === "1"));
      return;
    }

    if (path === "/api/service/update" && method === "POST") {
      const body = await readJsonBody(req);
      const { version, installedVersion } = this.studioUpdate.installationOffer();
      if (this.studioUpdate.installing) {
        sendJson(res, 409, { error: UPDATE_IN_PROGRESS });
        return;
      }
      if (installedVersion) {
        sendJson(res, 409, { error: "新版已安装，请在当前页面重启并应用。" });
        return;
      }
      if (!version) {
        sendJson(res, 409, { error: "此版本当前无法在网页安装，请重新检查更新。" });
        return;
      }
      if (body.version !== version) {
        sendJson(res, 409, { error: "可用更新已变化，请核对最新版本后重试。" });
        return;
      }
      if (this.getAllBusySummaries().length) {
        sendJson(res, 409, { error: "请等运行中或等待确认的任务结束后，再安装更新。" });
        return;
      }
      this.studioUpdate.installing = true;
      try {
        if (!await this.studioUpdate.apply(version)) {
          sendJson(res, 502, { error: "安装 Pi Studio 更新失败。可在终端运行 piw update 查看详情。" });
          return;
        }
        const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : undefined;
        const handoffCode = this.reserveRestart(res, projectId);
        sendJson(res, 200, { installedVersion: version, handoffCode });
      } finally {
        this.studioUpdate.installing = false;
      }
      return;
    }

    if (path === "/api/platform/capabilities" && method === "GET") {
      sendJson(res, 200, getPlatformCapabilities(this.options.piVersion));
      return;
    }

    if (path === "/api/platform/appearance" && method === "GET") {
      sendJson(res, 200, await readMacAppearance());
      return;
    }

    if (path === "/api/sessions/ui-state" && method === "GET") {
      sendJson(res, 200, this.options.runtimes.getSessionUiState());
      return;
    }

    if (path === "/api/sessions/ui-state" && method === "PATCH") {
      const body = await readJsonBody(req);
      const action = body.action;
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id || (action !== "pin" && action !== "unpin" && action !== "mark_read")) {
        sendJson(res, 400, { error: "无效的会话状态更新参数。" });
        return;
      }
      const readSeq =
        typeof body.readSeq === "number" && Number.isFinite(body.readSeq) && body.readSeq >= 0
          ? Math.trunc(body.readSeq)
          : undefined;
      const nextState = this.options.runtimes.patchSessionUiState(
        action === "mark_read" ? { action, id, ...(readSeq !== undefined ? { readSeq } : {}) } : { action, id }
      );
      sendJson(res, 200, nextState);
      return;
    }

    if (path === "/api/open-in-editor" && method === "POST") {
      const body = await readJsonBody(req);
      const requestedEditor = body.editorId;
      if (requestedEditor !== undefined && !isExternalEditorId(requestedEditor)) {
        sendJson(res, 400, { error: "不支持的外部编辑器类型。" });
        return;
      }
      const targetEditor = requestedEditor
        ? (resolveEditorBinary(requestedEditor) ? requestedEditor : undefined)
        : getPlatformCapabilities(this.options.piVersion).availableEditors?.[0]?.id;
      if (!targetEditor) {
        sendJson(res, 400, { error: "未检测到受支持的本地编辑器（VS Code / Cursor / Zed / Antigravity / IntelliJ IDEA）。" });
        return;
      }

      if (body.folderOnly === true && typeof body.projectId === "string" && typeof body.folderId === "string") {
        const folder = this.options.runtimes.getProjectFolder(body.projectId, body.folderId)?.folder;
        if (!folder) {
          sendJson(res, 404, { error: "未找到指定的项目或目录" });
          return;
        }
        try {
          await openDirectoryInEditor(targetEditor, folder.path);
          sendJson(res, 200, { ok: true, editorId: targetEditor });
        } catch (err) {
          sendJson(res, 502, { error: err instanceof Error ? err.message : "无法在外部编辑器中打开项目目录。" });
        }
        return;
      }

      const line =
        typeof body.line === "number" && Number.isInteger(body.line) && body.line > 0 ? body.line : undefined;
      const column =
        typeof body.column === "number" && Number.isInteger(body.column) && body.column > 0 ? body.column : undefined;

      let resolvedTarget: string | null = null;
      let isSymlinkTarget = false;
      if (typeof body.projectId === "string" && typeof body.folderId === "string" && typeof body.relPath === "string") {
        const folder = this.options.runtimes.getProjectFolder(body.projectId, body.folderId)?.folder;
        if (!folder) {
          sendJson(res, 404, { error: "未找到指定的项目或目录" });
          return;
        }
        try {
          const { rootReal, targetReal } = resolveConfinedPath(folder.path, body.relPath);
          if (!pathsEqual(rootReal, folder.path)) {
            throw new ForbiddenPathError("项目目录已改变");
          }
          isSymlinkTarget = hasSymlinkSegment(rootReal, body.relPath);
          resolvedTarget = targetReal;
        } catch (err) {
          if (err instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: err.message });
            return;
          }
          sendJson(res, 404, { error: "目标文件不存在。" });
          return;
        }
      } else if (typeof body.absPath === "string" && body.absPath.trim()) {
        try {
          const { absPath, targetReal } = resolveExternalFilePath(body.absPath);
          isSymlinkTarget = hasExternalSymlinkSegment(absPath);
          resolvedTarget = targetReal;
        } catch (err) {
          if (err instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: err.message });
            return;
          }
          if (err instanceof FileNotFoundError) {
            sendJson(res, 404, { error: err.message });
            return;
          }
          sendJson(res, 400, { error: "无效的文件路径。" });
          return;
        }
      } else {
        sendJson(res, 400, { error: "请提供项目文件或外部文件路径。" });
        return;
      }

      if (isBlockedExternalSecretFile(resolvedTarget) || isRedactedConfigFile(resolvedTarget)) {
        sendJson(res, 403, { error: "出于安全红线保护，禁止在外部编辑器中快捷打开敏感凭据或配置密钥文件。" });
        return;
      }
      if (isSymlinkTarget) {
        sendJson(res, 400, { error: "仅支持在外部编辑器中打开普通文件。" });
        return;
      }
      try {
        const lst = lstatSync(resolvedTarget);
        if (lst.isSymbolicLink() || !statSync(resolvedTarget).isFile()) {
          sendJson(res, 400, { error: "仅支持在外部编辑器中打开普通文件。" });
          return;
        }
      } catch {
        sendJson(res, 404, { error: "目标文件不存在。" });
        return;
      }
      try {
        await openFileInEditor(targetEditor, resolvedTarget, line, column);
        sendJson(res, 200, { ok: true, editorId: targetEditor });
      } catch (err) {
        sendJson(res, 502, { error: err instanceof Error ? err.message : "无法在外部编辑器中打开文件。" });
      }
      return;
    }

    if (path === "/api/service/stop" && method === "POST") {
      const body = await readJsonBody(req);
      if (this.studioUpdate.installing) {
        sendJson(res, 409, { error: UPDATE_IN_PROGRESS });
        return;
      }
      const confirmStop = Boolean(body.confirm);
      const busy = this.getAllBusySummaries();
      if (!confirmStop) {
        sendJson(res, 400, { error: "停止服务需要明确确认", busySessions: busy });
        return;
      }
      if (busy.length > 0 && !body.force) {
        sendJson(res, 409, {
          error: "当前仍有运行中或等待确认的会话任务",
          busySessions: busy
        });
        return;
      }
      this.shuttingDown = true;
      sendJson(res, 200, { stopping: true });
      setImmediate(() => {
        void this.options.onRequestStop();
      });
      return;
    }

    if (path === "/api/service/restart" && method === "POST") {
      const body = await readJsonBody(req);
      if (this.studioUpdate.installing) {
        sendJson(res, 409, { error: UPDATE_IN_PROGRESS });
        return;
      }
      const confirmRestart = Boolean(body.confirm);
      const busy = this.getAllBusySummaries();
      if (!confirmRestart) {
        sendJson(res, 400, { error: "重启服务需要明确确认", busySessions: busy });
        return;
      }
      if (!this.options.onRequestRestart) {
        sendJson(res, 409, {
          error: "当前运行模式不支持页面内重启，请在终端运行 piw restart。"
        });
        return;
      }
      if (busy.length > 0 && !body.force) {
        sendJson(res, 409, {
          error: "当前仍有运行中或等待确认的会话任务",
          busySessions: busy
        });
        return;
      }
      const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : undefined;
      const handoffCode = this.reserveRestart(res, projectId, undefined, Boolean(body.force));
      if (!handoffCode) {
        sendJson(res, 409, { error: "当前仍有运行中或等待确认的会话任务", busySessions: busy });
        return;
      }
      sendJson(res, 200, { restarting: true, handoffCode, url: this.baseUrl });
      return;
    }

    if (path === "/api/service/install-managed-pi" && method === "POST") {
      const body = await readJsonBody(req);
      const wantsRestart = body.restart !== false;
      const force = Boolean(body.force);
      const stateDir = this.options.stateDir;
      if (!stateDir || !canInstallManagedPi()) {
        sendJson(res, 409, {
          error: "当前运行模式或平台不支持页面内安装托管版 Pi CLI，请在终端运行 piw setup --managed。"
        });
        return;
      }
      if (this.options.offline && !existsSync(getManagedPiBinaryPath(stateDir))) {
        sendJson(res, 409, { error: "离线模式下无法下载托管版 Pi CLI。" });
        return;
      }
      const busy = this.getAllBusySummaries();
      if (wantsRestart && busy.length > 0 && !force) {
        sendJson(res, 409, {
          error: "当前仍有运行中或等待确认的会话任务",
          busySessions: busy
        });
        return;
      }

      const installed = await installManagedPiBinary(stateDir, { offline: this.options.offline });
      exposeManagedPiOnPath(installed.path, stateDir);
      if (wantsRestart && this.options.onRequestRestart) {
        const projectId = typeof body.projectId === "string" && body.projectId ? body.projectId : undefined;
        const handoffCode = this.reserveRestart(res, projectId, installed.path, force);
        if (handoffCode) {
          sendJson(res, 200, {
            installed: true, piVersion: installed.version, piBin: installed.path,
            restarting: true, handoffCode, url: this.baseUrl
          });
          return;
        }
      }
      sendJson(res, 200, {
        installed: true,
        piVersion: installed.version,
        piBin: installed.path,
        restarting: false
      });
      return;
    }

    if (path === "/api/models/config" && method === "GET") {
      const forceRefresh = url.searchParams.get("refresh") === "1";
      const agentDir = this.options.runtimes.options.agentDirOverride;
      if (forceRefresh) {
        this.getProviderAuth().invalidateCache();
      }
      const settings = readPiModelSettings(agentDir);
      const availableModels = await this.options.runtimes.getAvailableModelsSnapshot({ forceRefresh });
      const scopedModels = filterModelsByEnabledPatterns(availableModels, settings.enabledModels);
      sendJson(res, 200, { settings, availableModels, scopedModels });
      return;
    }

    if (path === "/api/settings/default-permission" && method === "GET") {
      const agentDir = this.options.runtimes.options.agentDirOverride;
      sendJson(res, 200, { defaultMode: readDefaultPermissionMode(agentDir) });
      return;
    }

    if (path === "/api/settings/default-permission" && method === "PUT") {
      const agentDir = this.options.runtimes.options.agentDirOverride;
      const body = await readJsonBody(req);
      const raw = typeof body.defaultMode === "string" ? body.defaultMode.trim() : "";
      if (raw !== "read-only" && raw !== "ask-risky" && raw !== "auto" && raw !== "standard") {
        sendJson(res, 400, { error: "无效的默认权限模式，可选：read-only / ask-risky / auto / standard" });
        return;
      }
      try {
        const defaultMode = await this.enqueueConfigWrite(async () => {
          const saved = writeDefaultPermissionMode(raw, agentDir);
          await this.options.runtimes.syncDefaultPermissionMode(saved);
          return saved;
        });
        sendJson(res, 200, { defaultMode });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "保存默认权限模式失败" });
      }
      return;
    }

    if (path === "/api/models/config" && method === "PUT") {
      const agentDir = this.options.runtimes.options.agentDirOverride;
      const body = await readJsonBody(req);
      const patch: {
        enabledModels?: string[];
        defaultProvider?: string | null;
        defaultModel?: string | null;
        defaultThinkingLevel?: ThinkingLevel | null;
        defaultContextWindow?: number | null;
      } = {};
      if (Array.isArray(body.enabledModels)) {
        patch.enabledModels = body.enabledModels.filter((x): x is string => typeof x === "string");
      }
      if ("defaultProvider" in body) {
        patch.defaultProvider = typeof body.defaultProvider === "string" ? body.defaultProvider : null;
      }
      if ("defaultModel" in body) {
        patch.defaultModel = typeof body.defaultModel === "string" ? body.defaultModel : null;
      }
      if ("defaultThinkingLevel" in body) {
        patch.defaultThinkingLevel =
          typeof body.defaultThinkingLevel === "string"
            ? (body.defaultThinkingLevel as ThinkingLevel)
            : null;
      }
      if ("defaultContextWindow" in body) {
        const rawCw = body.defaultContextWindow;
        if (rawCw === null || rawCw === "") {
          patch.defaultContextWindow = null;
        } else {
          const parsedCw = typeof rawCw === "number" ? rawCw : Number(rawCw);
          if (!Number.isFinite(parsedCw) || parsedCw < 4096 || parsedCw > 10_000_000) {
            sendJson(res, 400, { error: "上下文窗口大小需在 4K ~ 10M token 之间（4096 ~ 10000000）" });
            return;
          }
          patch.defaultContextWindow = Math.round(parsedCw);
        }
      }
      try {
        const result = await this.enqueueConfigWrite(async () => {
          const prevSettings = readPiModelSettings(agentDir);
          const prevDefaultCw = prevSettings.defaultContextWindow;
          this.configWatcher.markInternalWrite("settings");
          const settings = writePiModelSettings(patch, agentDir);
          const cwChanged =
            patch.defaultContextWindow !== undefined && prevDefaultCw !== settings.defaultContextWindow;
          const defaultsChanged =
            (patch.defaultProvider !== undefined && prevSettings.defaultProvider !== settings.defaultProvider) ||
            (patch.defaultModel !== undefined && prevSettings.defaultModel !== settings.defaultModel) ||
            (patch.defaultThinkingLevel !== undefined &&
              prevSettings.defaultThinkingLevel !== settings.defaultThinkingLevel);
          this.options.runtimes.broadcastModelSettings(settings.enabledModels);
          if (defaultsChanged) {
            await this.options.runtimes.syncUnusedDraftsToDefaultModel();
          }
          let reloadStats = { reloaded: 0, deferred: 0 };
          if (cwChanged) {
            this.options.runtimes.refreshCachedContextWindow();
            reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange({
              mode: "lazy",
              invalidateModels: false
            });
          }
          const availableModels = await this.options.runtimes.getAvailableModelsSnapshot({
            forceRefresh: false
          });
          const scopedModels = filterModelsByEnabledPatterns(availableModels, settings.enabledModels);
          this.broadcastConfigUpdated(
            "global",
            cwChanged ? "models" : "settings",
            "ui",
            reloadStats.reloaded,
            reloadStats.deferred
          );
          return { settings, availableModels, scopedModels };
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "保存模型设置失败" });
      }
      return;
    }

    if (path === "/api/models/context-window" && method === "PUT") {
      const agentDir = this.options.runtimes.options.agentDirOverride;
      const body = await readJsonBody(req);
      const provider = typeof body.provider === "string" ? body.provider : "";
      const modelId = typeof body.modelId === "string" ? body.modelId : "";
      const rawCw = body.contextWindow;
      const contextWindow = rawCw === null ? null : typeof rawCw === "number" ? rawCw : Number(rawCw);
      const sessionKey = typeof body.sessionKey === "string" ? body.sessionKey : undefined;

      if (contextWindow !== null && (!Number.isFinite(contextWindow) || contextWindow <= 0)) {
        sendJson(res, 400, { error: "请提供合法的上下文窗口大小或 null（恢复默认）" });
        return;
      }

      try {
        const payload = await this.enqueueConfigWrite(async () => {
          this.configWatcher.markInternalWrite("models");
          const result = setModelContextWindowOverride(provider, modelId, contextWindow, agentDir);
          this.getProviderAuth().invalidateCache();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
          const rt = sessionKey ? this.options.runtimes.getRuntime(sessionKey) : undefined;
          const availableModels = await this.options.runtimes.getAvailableModelsSnapshot({ forceRefresh: true });
          const settings = readPiModelSettings(agentDir);
          return {
            ok: true,
            ...result,
            ...reloadStats,
            settings,
            availableModels,
            snapshot: rt?.getSnapshot()
          };
        });
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "设置上下文窗口失败" });
      }
      return;
    }

    if (path === "/api/agents" && method === "GET") {
      sendJson(res, 200, {
        agents: this.agents.list(),
        acpPermissions: this.agents.getAcpPermissions(),
        legacyAntigravity: this.agents.getLegacyAntigravityStatus()
      });
      return;
    }

    if (path === "/api/agents/acp-permissions" && method === "PUT") {
      const body = await readJsonBody(req);
      const hasDefault = body.defaultMode !== undefined;
      const hasProvider = body.providerId !== undefined;
      if (!hasDefault && !hasProvider) {
        sendJson(res, 400, { error: "请提供要更新的 ACP 权限配置。" });
        return;
      }
      const update: { defaultMode?: ReturnType<typeof normalizeAcpPermissionMode>; providerId?: string; mode?: ReturnType<typeof normalizeAcpPermissionMode> | "inherit" | null } = {};
      if (hasDefault) {
        const parsedDefault = normalizeAcpPermissionMode(body.defaultMode);
        if (!parsedDefault) {
          sendJson(res, 400, { error: "无效的 ACP 权限模式。" });
          return;
        }
        update.defaultMode = parsedDefault;
      }
      if (hasProvider) {
        const providerId = normalizeAcpProviderId(body.providerId);
        if (!providerId) {
          sendJson(res, 400, { error: "无效的 ACP Provider 标识。" });
          return;
        }
        update.providerId = providerId;
        if (body.mode === null || body.mode === "inherit") {
          update.mode = "inherit";
        } else {
          const parsedMode = normalizeAcpPermissionMode(body.mode);
          if (!parsedMode) {
            sendJson(res, 400, { error: "无效的 ACP 权限模式。" });
            return;
          }
          update.mode = parsedMode;
        }
      }
      try {
        sendJson(res, 200, this.agents.updateAcpPermissions(update));
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : "保存 ACP 权限设置失败。" });
      }
      return;
    }

    if (path === "/api/agents/qoder/settings" && method === "PUT") {
      const body = await readJsonBody(req);
      const permissionMode = normalizeQoderPermissionMode(body.permissionMode);
      if (!permissionMode) {
        sendJson(res, 400, { error: "无效的 Qoder 权限模式。" });
        return;
      }
      try {
        sendJson(res, 200, {
          agents: this.agents.setQoderPermissionMode(permissionMode),
          acpPermissions: this.agents.getAcpPermissions()
        });
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : "保存 Qoder 权限设置失败。" });
      }
      return;
    }

    if (path === "/api/agents/antigravity/uninstall" && method === "POST") {
      try {
        this.configWatcher.markInternalWrite("auth");
        this.configWatcher.markInternalWrite("settings");
        await this.agents.uninstallLegacyAntigravity();
        this.getProviderAuth().invalidateCache();
        this.invalidateProviderQuota();
        this.images.invalidateCache();
        const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
        this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
        sendJson(res, 200, {
          agents: this.agents.list(),
          acpPermissions: this.agents.getAcpPermissions(),
          legacyAntigravity: this.agents.getLegacyAntigravityStatus(),
          ...reloadStats
        });
      } catch (error) {
        sendJson(res, 409, { error: error instanceof Error ? error.message : "卸载旧版 Antigravity 扩展失败。" });
      }
      return;
    }

    const agentAction = /^\/api\/agents\/([^/]+)\/(connect|check|cancel|uninstall)$/.exec(path);
    if (agentAction && method === "POST") {
      const [, id, action] = agentAction;
      if (!isThirdPartyAgentId(id)) {
        sendJson(res, 404, { error: "未知的第三方 Agent" });
        return;
      }
      if (action === "uninstall") {
        try {
          this.configWatcher.markInternalWrite("auth");
          this.configWatcher.markInternalWrite("settings");
          const agents = await this.agents.uninstall(id);
          this.getProviderAuth().invalidateCache();
          this.invalidateProviderQuota();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
          sendJson(res, 200, {
            agents,
            acpPermissions: this.agents.getAcpPermissions(),
            ...reloadStats
          });
        } catch (error) {
          sendJson(res, 409, { error: error instanceof Error ? error.message : "卸载 ACP Agent 失败。" });
        }
        return;
      }
      if (action === "cancel") {
        this.agents.cancel(id);
      } else if (!this.agents.start(id, action === "connect" ? "connect" : "check")) {
        sendJson(res, 409, { error: "已有一个 Agent 接入流程在运行" });
        return;
      }
      sendJson(res, 202, { agents: this.agents.list() });
      return;
    }

    if (path === "/api/computer-controls/browser-test" && method === "POST") {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const dir = resolveAgentDir(this.options.runtimes.options.agentDirOverride);
        const connection = await probeBrowserConnection(dir, AbortSignal.any([controller.signal, AbortSignal.timeout(80000)]));
        if (!res.destroyed) sendJson(res, 200, { connection });
      } catch {
        if (!res.destroyed) sendJson(res, 409, { error: computerControlsStatus(this.options.runtimes.options.agentDirOverride).browserChannel === "opencli"
          ? "未能连接 OpenCLI。请在常用浏览器启用 Browser Bridge。多个资料在线时，请先用 opencli profile use 选择资料。"
          : "未能连接。请确认所选浏览器已安装扩展，并在连接提示中点「允许」。" });
      }
      return;
    }
    if (path === "/api/computer-controls/reveal-driver" && method === "POST") {
      let target: string;
      try { target = desktopDriver().revealTarget; }
      catch {
        sendJson(res, 409, { error: "找不到当前平台的桌面驱动。请重新安装 Pi Studio 并包含可选依赖。" });
        return;
      }
      let outcome: DriverRevealResult["outcome"];
      try { outcome = await revealInFileManager(target, process.platform, "select"); }
      catch { outcome = "manager-unavailable"; }
      sendJson(res, 200, { ok: outcome === "selection-requested" || outcome === "folder-opened", outcome, path: target });
      return;
    }
    if (path === "/api/computer-controls/permissions" && method === "POST") {
      const status = computerControlsStatus(this.options.runtimes.options.agentDirOverride);
      if (!status.desktopEnabled || !status.driverInstalled) {
        sendJson(res, 409, { error: "请先启用桌面控制并安装平台驱动。" });
        return;
      }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const permission = await probeDesktopPermissions(AbortSignal.any([controller.signal, AbortSignal.timeout(24000)]));
        if (!res.destroyed) sendJson(res, 200, { permission });
      } catch {
        if (!res.destroyed) sendJson(res, 503, { error: "无法连接桌面驱动。请检查图形会话与系统权限。" });
      }
      return;
    }

    if (path === "/api/computer-controls" && (method === "GET" || method === "PUT")) {
      const dir = resolveAgentDir(this.options.runtimes.options.agentDirOverride);
      if (method === "PUT") {
        const { capability, enabled, channel, approval } = await readJsonBody(req);
        const browserChange = capability === "browser" && typeof enabled === "boolean" && approval === undefined &&
          (channel === undefined || channel === "opencli" || channel === "chrome" || channel === "msedge");
        const desktopChange = capability === "desktop" && channel === undefined &&
          (enabled === undefined || typeof enabled === "boolean") &&
          (approval === undefined || approval === "ask" || approval === "standard") &&
          (enabled !== undefined || approval !== undefined);
        if (!browserChange && !desktopChange) {
          sendJson(res, 400, { error: "Invalid computer control preference" });
          return;
        }
        try {
          if (browserChange) {
            this.configWatcher.markInternalWrite("mcp");
            prepareBrowser(dir, enabled, channel);
          }
          else if (desktopChange) prepareDesktop(dir, enabled, approval);
        } catch {
          sendJson(res, 409, { error: "无法保存。请检查当前 Pi 配置的冲突或写入权限。" });
          return;
        }
        if (enabled !== undefined) {
          await this.options.runtimes.refreshAfterAuthOrModelsChange({
            mode: "lazy",
            invalidateModels: false
          });
        }
      }
      sendJson(res, 200, computerControlsStatus(dir));
      return;
    }

    if (path === "/api/web-tools" && method === "GET") {
      sendJson(res, 200, this.webTools.status());
      return;
    }

    if (path === "/api/images/settings" && (method === "GET" || method === "PUT")) {
      if (method === "GET") {
        sendJson(res, 200, await this.images.settings(url.searchParams.get("refresh") === "1"));
      } else {
        const { model } = await readJsonBody(req);
        if (typeof model !== "string" || model.length > 260) {
          sendJson(res, 400, { error: "无效的生图模型。" });
          return;
        }
        try {
          sendJson(res, 200, await this.images.select(model));
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : "保存生图设置失败。" });
        }
      }
      return;
    }

    if (path === "/api/workbench/local-review" && method === "POST") {
      const target = reviewRequest(await readJsonBody(req),this.boundPort);
      if (!target) { sendJson(res,400,{error:"请选择本地站点和窗口宽度。"}); return; }
      if (this.reviewRunning) { sendJson(res,409,{error:"已有本地验收正在运行。"}); return; }
      this.reviewRunning = true;
      const abort = new AbortController();
      res.once("close",() => abort.abort());
      const signal = AbortSignal.any([abort.signal,AbortSignal.timeout(45000)]);
      try {
        const results = await runLocalReview(target.origin,target.widths,signal);
        if (!res.destroyed) sendJson(res,200,{results});
      } catch {
        if (!res.destroyed) sendJson(res,503,{error:signal.aborted ? "本地验收超时，请减少窗口数量后重试。" : "无法启动隔离浏览器，请检查本机的 Chrome 或 Edge。"});
      } finally { this.reviewRunning = false; }
      return;
    }

    if (path === "/api/workbench/page-preview" && method === "POST") {
      if (this.options.runtimes.options.offline) {
        sendJson(res, 200, { status: "offline" });
        return;
      }
      const body = await readJsonBody(req);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      res.once("close", cancel);
      try {
        const result = await readWebPagePreview(body.url, controller.signal);
        if (!res.destroyed) sendJson(res, 200, result);
      } finally {
        res.off("close", cancel);
      }
      return;
    }

    if (method === "POST" && (path === "/api/web-tools/enable" || path === "/api/web-tools/disable")) {
      const { browserMode, searchOnly } = await readJsonBody(req);
      if (browserMode !== undefined && browserMode !== "chrome") {
        sendJson(res, 400, { error: "无效的浏览器模式。" });
        return;
      }
      if (!this.webTools.start(path.endsWith("/enable"), browserMode, searchOnly === true)) {
        sendJson(res, 409, { error: "网页工具正在更新，请稍后重试。" });
      } else {
        sendJson(res, 202, this.webTools.status());
      }
      return;
    }

    if (path === "/api/providers" && method === "GET") {
      const force = url.searchParams.get("refresh") === "1";
      const agentDir = this.options.runtimes.options.agentDirOverride;
      const availableModels = await this.options.runtimes.getAvailableModelsSnapshot({ forceRefresh: force });
      const providers = await this.getProviderAuth().listProviders(availableModels, force);
      const customProviders = readCustomProvidersSafe(agentDir);
      sendJson(res, 200, { providers, customProviders });
      return;
    }

    if (path === "/api/providers/quotas" && method === "GET") {
      const force = url.searchParams.get("refresh") === "1";
      const availableModels = await this.options.runtimes.getAvailableModelsSnapshot({ forceRefresh: force });
      const quotas = await this.readProviderQuota(availableModels, force);
      sendJson(res, 200, quotas);
      return;
    }

    if (path === "/api/usage/analytics" && method === "GET") {
      const range = normalizeUsageRange(url.searchParams.get("range"));
      const data = await this.usageAnalytics.query(range);
      sendJson(res, 200, data);
      return;
    }

    if (path === "/api/usage/quota-history" && method === "GET") {
      const rawDays = Number.parseInt(url.searchParams.get("days") || "7", 10);
      const days: 7 | 30 = rawDays === 30 ? 30 : 7;
      const force = url.searchParams.get("refresh") === "1";
      if (!this.options.offline && (force || !this.providerQuota.hasQuotaHistory())) {
        try {
          const availableModels = await this.options.runtimes.getAvailableModelsSnapshot({ forceRefresh: force });
          await this.readProviderQuota(availableModels, force);
        } catch {
          // Fall back to whatever history already exists locally.
        }
      }
      sendJson(res, 200, this.providerQuota.getQuotaHistory(days));
      return;
    }

    if (path === "/api/memories" && method === "GET") {
      sendJson(res, 200, this.memories.getOverview());
      return;
    }

    if (path === "/api/memories/settings" && method === "PUT") {
      const body = await readJsonBody(req);
      const patch: Record<string, unknown> = {};
      if (typeof body.useMemories === "boolean") patch.useMemories = body.useMemories;
      if (typeof body.generateMemories === "boolean") patch.generateMemories = body.generateMemories;
      if (typeof body.allowToolSessions === "boolean") patch.allowToolSessions = body.allowToolSessions;
      if (typeof body.model === "string") patch.model = body.model;
      if (typeof body.maxSummaries === "number") patch.maxSummaries = body.maxSummaries;
      if (typeof body.maxUnusedDays === "number") patch.maxUnusedDays = body.maxUnusedDays;
      this.memories.updateSettings(patch);
      sendJson(res, 200, this.memories.getOverview());
      return;
    }

    if (path === "/api/memories/summary" && method === "PUT") {
      const body = await readJsonBody(req);
      const markdown = typeof body.markdown === "string" ? body.markdown : "";
      sendJson(res, 200, this.memories.updateSummary(markdown));
      return;
    }

    if (path === "/api/memories/notes" && method === "POST") {
      const body = await readJsonBody(req);
      const noteText = typeof body.note === "string" ? body.note : "";
      const slug = typeof body.slug === "string" ? body.slug : undefined;
      try {
        const note = this.memories.addNote(noteText, slug);
        sendJson(res, 201, { note, overview: this.memories.getOverview() });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "添加记忆笔记失败" });
      }
      return;
    }

    if (path.startsWith("/api/memories/notes/") && method === "DELETE") {
      const filename = decodeURIComponent(path.slice("/api/memories/notes/".length));
      try {
        const removed = this.memories.deleteNote(filename);
        if (!removed) {
          sendJson(res, 404, { error: "找不到指定的记忆笔记" });
          return;
        }
        sendJson(res, 200, this.memories.getOverview());
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "删除记忆笔记失败" });
      }
      return;
    }

    if (path === "/api/memories/file" && method === "GET") {
      const relPath = url.searchParams.get("path") || "";
      try {
        const file = this.memories.readFile(relPath);
        sendJson(res, 200, file);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "读取记忆文件失败" });
      }
      return;
    }

    if (path === "/api/memories/consolidate" && method === "POST") {
      try {
        const overview = await this.memories.runPipeline({ manual: true });
        sendJson(res, 200, overview);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "整理记忆失败" });
      }
      return;
    }

    if (path === "/api/memories/reset" && method === "POST") {
      const overview = this.memories.resetAll();
      sendJson(res, 200, overview);
      return;
    }

    if (path === "/api/memories/lessons/extract" && method === "POST") {
      const body = await readJsonBody(req);
      const proj =
        typeof body.projectId === "string" && body.projectId.trim()
          ? this.options.runtimes.getProjects().find((p) => p.projectId === body.projectId)
          : undefined;
      try {
        const result = this.memories.extractLessonDrafts(
          proj ? { projectId: proj.projectId, projectName: proj.name, cwd: proj.cwd } : undefined
        );
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "提炼规则草案失败" });
      }
      return;
    }

    const lessonRouteMatch = /^\/api\/memories\/lessons\/([^/]+)\/(preview|adopt|dismiss)$/.exec(path);
    if (lessonRouteMatch) {
      const draftId = decodeURIComponent(lessonRouteMatch[1]!);
      const lessonAction = lessonRouteMatch[2]!;
      if (lessonAction === "preview" && method === "GET") {
        const projectId = url.searchParams.get("projectId") || "";
        const proj = this.options.runtimes.getProjects().find((p) => p.projectId === projectId)
          ?? this.options.runtimes.getProjects()[0];
        if (!proj) {
          sendJson(res, 400, { error: "请先打开或选择一个项目，再预览规则草案 Diff。" });
          return;
        }
        try {
          const targetParam = url.searchParams.get("target");
          const target = targetParam === "project-skill" ? "project-skill" : targetParam === "agents-md" ? "agents-md" : undefined;
          const skillName = url.searchParams.get("skillName") || undefined;
          sendJson(res, 200, this.memories.previewLessonDraft(draftId, proj.cwd, { target, skillName }));
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "预览规则草案失败" });
        }
        return;
      }
      if (lessonAction === "adopt" && method === "POST") {
        const body = await readJsonBody(req);
        const projectId = typeof body.projectId === "string" ? body.projectId : "";
        const proj = this.options.runtimes.getProjects().find((p) => p.projectId === projectId)
          ?? this.options.runtimes.getProjects()[0];
        if (!proj) {
          sendJson(res, 400, { error: "请先打开或选择一个项目，再采纳规则草案。" });
          return;
        }
        try {
          const target = body.target === "project-skill" ? "project-skill" : body.target === "agents-md" ? "agents-md" : undefined;
          const skillName = typeof body.skillName === "string" ? body.skillName : undefined;
          const content = typeof body.content === "string" ? body.content : undefined;
          const adopted = this.memories.adoptLessonDraft(draftId, proj.cwd, { target, skillName, content });
          this.broadcastConfigUpdated("project", adopted.draft.target === "project-skill" ? "skills" : "context", "ui", 0, 0);
          sendJson(res, 200, adopted);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "采纳规则草案失败" });
        }
        return;
      }
      if (lessonAction === "dismiss" && method === "POST") {
        try {
          sendJson(res, 200, this.memories.dismissLessonDraft(draftId));
        } catch (err) {
          sendJson(res, 404, { error: err instanceof Error ? err.message : "忽略规则草案失败" });
        }
        return;
      }
    }

    if (path === "/api/mission-control" && method === "GET") {
      const recentAutomations = this.automations.getOverview().runs.slice(0, 12);
      const pendingLessonDrafts = this.memories.pendingLessonDraftCount();
      sendJson(res, 200, this.options.runtimes.getMissionControlSnapshot(recentAutomations, pendingLessonDrafts));
      return;
    }

    if (path === "/api/providers/refresh-catalog" && method === "POST") {
      try {
        const result = await this.getProviderAuth().refreshModelCatalog();
        this.images.invalidateCache();
        const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
        this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
        sendJson(res, 200, { ok: true, message: result.message, ...reloadStats });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : "刷新模型目录失败" });
      }
      return;
    }

    if (path === "/api/magpie/status" && method === "GET") {
      const gatewayUrl = url.searchParams.get("gatewayUrl") || undefined;
      try {
        const status = await inspectMagpieStatus(this.options.runtimes.options.agentDirOverride, gatewayUrl);
        sendJson(res, 200, { status });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "检测 Magpie 状态失败" });
      }
      return;
    }

    if (path === "/api/magpie/sync" && method === "POST") {
      const body = await readJsonBody(req);
      const gatewayUrl = typeof body.gatewayUrl === "string" ? body.gatewayUrl : undefined;
      const modelIds = Array.isArray(body.modelIds)
        ? body.modelIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : undefined;
      const addToEnabledModels = body.addToEnabledModels !== false;
      const agentDir = this.options.runtimes.options.agentDirOverride;
      try {
        this.configWatcher.markInternalWrite("models");
        this.configWatcher.markInternalWrite("settings");
        const result = await syncMagpieToPi(agentDir, gatewayUrl, modelIds, addToEnabledModels);
        this.getProviderAuth().invalidateCache();
        this.invalidateProviderQuota();
        this.images.invalidateCache();
        const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
        this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
        sendJson(res, 200, {
          status: result.status,
          syncedModels: result.syncedModels,
          addedToEnabledModels: result.addedToEnabledModels,
          skippedBecauseExtension: result.skippedBecauseExtension,
          ...reloadStats
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "同步 Magpie 模型失败" });
      }
      return;
    }

    if (path === "/api/magpie/connection" && method === "DELETE") {
      const agentDir = this.options.runtimes.options.agentDirOverride;
      try {
        this.configWatcher.markInternalWrite("models");
        this.configWatcher.markInternalWrite("settings");
        disconnectMagpieFromPi(agentDir);
        this.getProviderAuth().invalidateCache();
        this.invalidateProviderQuota();
        this.images.invalidateCache();
        const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
        this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
        const status = await inspectMagpieStatus(agentDir);
        sendJson(res, 200, { status, ...reloadStats });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "断开 Magpie 连接失败" });
      }
      return;
    }

    if (path === "/api/magpie/action" && method === "POST") {
      const body = await readJsonBody(req);
      const action =
        body.action === "install_magpie" ||
        body.action === "cancel_magpie_install" ||
        body.action === "uninstall_magpie" ||
        body.action === "launch" ||
        body.action === "prepare_qoder_plugin" ||
        body.action === "install_qoder_plugin" ||
        body.action === "login_qoder" ||
        body.action === "cancel_qoder_login"
          ? body.action
          : null;
      const gatewayUrl = typeof body.gatewayUrl === "string" ? body.gatewayUrl : undefined;
      if (!action) {
        sendJson(res, 400, { error: "无效的 Magpie 操作" });
        return;
      }
      if (
        (action === "install_magpie" ||
          action === "prepare_qoder_plugin" ||
          action === "install_qoder_plugin" ||
          action === "login_qoder") &&
        this.options.offline
      ) {
        sendJson(res, 400, { error: "离线模式（--offline）下无法下载、安装或登录，请联网启动后重试。" });
        return;
      }
      try {
        if (action === "uninstall_magpie") {
          const agentDir = this.options.runtimes.options.agentDirOverride;
          this.configWatcher.markInternalWrite("models");
          this.configWatcher.markInternalWrite("settings");
          const result = await uninstallMagpieFromHost(agentDir, gatewayUrl);
          this.getProviderAuth().invalidateCache();
          this.invalidateProviderQuota();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
          sendJson(res, 200, {
            ok: true,
            message: result.message,
            status: result.status,
            ...reloadStats
          });
          return;
        }
        const site = body.site === "qoder-cn" ? "qoder-cn" : "qoder";
        const background = body.background === true;
        const out = await runMagpieAction(action, gatewayUrl, { site, background });
        const status = await inspectMagpieStatus(this.options.runtimes.options.agentDirOverride, gatewayUrl);
        sendJson(res, 200, { ok: true, message: out.message, status });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "执行 Magpie 操作失败" });
      }
      return;
    }

    if (path === "/api/providers/custom" && method === "GET") {
      const customProviders = readCustomProvidersSafe(this.options.runtimes.options.agentDirOverride);
      sendJson(res, 200, { customProviders });
      return;
    }

    const customProviderMatch = /^\/api\/providers\/custom\/([^/]+)$/.exec(path);
    if (customProviderMatch) {
      const providerId = decodeURIComponent(customProviderMatch[1]!);
      const agentDir = this.options.runtimes.options.agentDirOverride;
      if (method === "PUT") {
        const body = await readJsonBody(req);
        try {
          const input: CustomProviderUpsertInput = {
            name: typeof body.name === "string" ? body.name : undefined,
            baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : "",
            api: typeof body.api === "string" ? body.api : undefined,
            apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
            clearApiKey: Boolean(body.clearApiKey),
            authHeader: typeof body.authHeader === "boolean" ? body.authHeader : undefined,
            models: Array.isArray(body.models) ? (body.models as CustomProviderUpsertInput["models"]) : []
          };
          this.configWatcher.markInternalWrite("models");
          const customProviders = upsertCustomProvider(providerId, input, agentDir);
          this.getProviderAuth().invalidateCache();
          this.invalidateProviderQuota();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
          sendJson(res, 200, { customProviders, ...reloadStats });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "保存自定义端点失败" });
        }
        return;
      }
      if (method === "DELETE") {
        try {
          this.configWatcher.markInternalWrite("models");
          const customProviders = deleteCustomProvider(providerId, agentDir);
          this.getProviderAuth().invalidateCache();
          this.invalidateProviderQuota();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "models", "ui", reloadStats.reloaded, reloadStats.deferred);
          sendJson(res, 200, { customProviders, ...reloadStats });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "删除自定义端点失败" });
        }
        return;
      }
    }

    const loginFlowMatch = /^\/api\/providers\/login\/([^/]+)(?:\/(input|cancel))?$/.exec(path);
    if (loginFlowMatch) {
      const flowId = decodeURIComponent(loginFlowMatch[1]!);
      const subAction = loginFlowMatch[2];
      const mgr = this.getProviderAuth();
      if (!subAction && method === "GET") {
        const flow = mgr.getFlow(flowId);
        if (!flow) {
          sendJson(res, 404, { error: "登录流程不存在或已过期" });
          return;
        }
        sendJson(res, 200, { flow });
        return;
      }
      if (subAction === "input" && method === "POST") {
        const body = await readJsonBody(req);
        const value = typeof body.value === "string" ? body.value : "";
        try {
          const flow = mgr.submitFlowInput(flowId, value);
          sendJson(res, 200, { flow });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "提交失败" });
        }
        return;
      }
      if (subAction === "cancel" && method === "POST") {
        mgr.cancelFlow(flowId);
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    const providerActionMatch = /^\/api\/providers\/([^/]+)\/(api-key|login|logout)$/.exec(path);
    if (providerActionMatch && method === "POST") {
      const providerId = decodeURIComponent(providerActionMatch[1]!);
      const action = providerActionMatch[2]!;
      const mgr = this.getProviderAuth();

      if (action === "api-key") {
        const body = await readJsonBody(req);
        const apiKey = typeof body.apiKey === "string" ? body.apiKey : "";
        try {
          this.configWatcher.markInternalWrite("auth");
          const result = await mgr.saveProviderApiKey(providerId, apiKey);
          this.invalidateProviderQuota();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "auth", "ui", reloadStats.reloaded, reloadStats.deferred);
          sendJson(res, 200, { ...result, ...reloadStats });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "保存 API Key 失败" });
        }
        return;
      }

      if (action === "login") {
        try {
          const remote = req.socket.remoteAddress || "";
          const loopback = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
          const flow = mgr.startAccountLoginFlow(providerId, async () => {
            this.configWatcher.markInternalWrite("auth");
            this.invalidateProviderQuota();
            this.images.invalidateCache();
            const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
            this.broadcastConfigUpdated("global", "auth", "ui", reloadStats.reloaded, reloadStats.deferred);
          }, { autoOpenBrowser: loopback });
          sendJson(res, 200, { flow });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "启动登录流程失败" });
        }
        return;
      }

      if (action === "logout") {
        try {
          this.configWatcher.markInternalWrite("auth");
          const result = await mgr.logoutProvider(providerId);
          this.invalidateProviderQuota();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "auth", "ui", reloadStats.reloaded, reloadStats.deferred);
          sendJson(res, 200, { ok: true, message: result.message, ...reloadStats });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "登出失败" });
        }
        return;
      }
    }

    if (path === "/api/fs/browse" && method === "GET") {
      const targetPath = url.searchParams.get("path") || undefined;
      const showHidden = url.searchParams.get("showHidden") === "1";
      try {
        const result = browseLocalDirectories(targetPath, showHidden);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "无法读取目录" });
      }
      return;
    }

    if (path === "/api/fs/pick-directory" && method === "POST") {
      const result = await pickNativeDirectory();
      sendJson(res, 200, result);
      return;
    }

    if (path === "/api/projects" && method === "GET") {
      const projects = this.options.runtimes.getProjects();
      const standalone = this.options.runtimes.getStandaloneScope();
      if (url.searchParams.get("includeSessions") === "0") {
        sendJson(res, 200, { projects, standalone });
        return;
      }
      const sessionsByProject: Record<string, HistoricalSessionMeta[]> = {};
      const first = url.searchParams.get("firstProject");
      const scopes = standalone ? [...projects, standalone] : projects;
      const initial = scopes.find(p => p.projectId === first) ?? scopes[0];
      for (const p of first && initial ? [initial] : scopes) {
        try {
          sessionsByProject[p.projectId] = this.options.runtimes.listSessionsForProject(p.projectId);
        } catch {
          sessionsByProject[p.projectId] = [];
        }
      }
      sendJson(res, 200, {
        projects,
        standalone,
        activeSessions: this.options.runtimes.getActiveSummaries(),
        sessionsByProject
      });
      return;
    }

    if (path === "/api/projects" && method === "POST") {
      const body = await readJsonBody(req);
      const name = typeof body.name === "string" ? body.name : undefined;
      const folders = Array.isArray(body.folders)
        ? body.folders.filter((x): x is string => typeof x === "string")
        : [];
      const defaultFolderPath =
        typeof body.defaultFolderPath === "string" ? body.defaultFolderPath : undefined;
      try {
        const project = this.options.runtimes.createProject({ name, folders, defaultFolderPath });
        sendJson(res, 201, { project });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "创建项目失败" });
      }
      return;
    }

    const projectIdOnlyMatch = /^\/api\/projects\/([a-f0-9]+)$/.exec(path);
    if (projectIdOnlyMatch && method === "PATCH") {
      const projectId = projectIdOnlyMatch[1]!;
      const body = await readJsonBody(req);
      try {
        const project = this.options.runtimes.updateProject(projectId, {
          name: typeof body.name === "string" ? body.name : undefined,
          defaultFolderId: typeof body.defaultFolderId === "string" ? body.defaultFolderId : undefined
        });
        sendJson(res, 200, { project });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "更新项目失败";
        sendJson(res, msg.includes("不存在") ? 404 : 400, { error: msg });
      }
      return;
    }

    if (projectIdOnlyMatch && method === "DELETE") {
      const projectId = projectIdOnlyMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      try {
        await this.options.runtimes.removeProject(projectId);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 409, { error: err instanceof Error ? err.message : "移除项目失败" });
      }
      return;
    }

    const projectFoldersMatch = /^\/api\/projects\/([a-f0-9]+)\/folders$/.exec(path);
    if (projectFoldersMatch && method === "POST") {
      const projectId = projectFoldersMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const body = await readJsonBody(req);
      const folderPath = typeof body.path === "string" ? body.path : "";
      const makeDefault = Boolean(body.makeDefault);
      try {
        const project = this.options.runtimes.addFolderToProject(projectId, folderPath, makeDefault, body.reconnect === true);
        sendJson(res, 200, { project });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "添加目录失败" });
      }
      return;
    }

    const projectFolderDeleteMatch = /^\/api\/projects\/([a-f0-9]+)\/folders\/([a-f0-9]+)$/.exec(path);
    if (projectFolderDeleteMatch && method === "DELETE") {
      const projectId = projectFolderDeleteMatch[1]!;
      const folderId = projectFolderDeleteMatch[2]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      try {
        const project = await this.options.runtimes.removeFolderFromProject(projectId, folderId);
        sendJson(res, 200, { project });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "移除目录失败" });
      }
      return;
    }

    const projectFileIndexMatch = /^\/api\/projects\/([a-f0-9]+)\/files\/index$/.exec(path);
    if (projectFileIndexMatch && method === "GET") {
      const projectId = projectFileIndexMatch[1]!;
      const projectRec = this.options.runtimes.getProject(projectId);
      if (!projectRec) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const folderId = url.searchParams.get("folderId") || undefined;
      const query = url.searchParams.get("q") || "";
      const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get("limit") || "40", 10) || 40));
      const showHidden = url.searchParams.get("showHidden") !== "0";
      const targetFolders = folderId
        ? (() => {
            const rec = this.options.runtimes.getProjectFolder(projectId, folderId);
            return rec ? [rec.folder] : null;
          })()
        : projectRec.project.folders;
      if (!targetFolders || targetFolders.length === 0) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const result = await this.fileIndex.search(targetFolders, query, {
          limit,
          showHidden,
          signal: controller.signal
        });
        if (!res.destroyed) sendJson(res, 200, result);
      } catch (err) {
        if (res.destroyed) return;
        if (err instanceof ForbiddenPathError) throw err;
        sendJson(res, 400, { error: err instanceof Error ? err.message : "检索项目文件索引失败" });
      }
      return;
    }

    const projectTreeMatch = /^\/api\/projects\/([a-f0-9]+)\/tree$/.exec(path);
    if (projectTreeMatch && method === "GET") {
      const projectId = projectTreeMatch[1]!;
      const folderId = url.searchParams.get("folderId") || undefined;
      const relPath = url.searchParams.get("relPath") || "";
      const showHidden = url.searchParams.get("showHidden") === "1";
      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      try {
        const query = url.searchParams.get("q")?.trim();
        if (query) {
          const controller = new AbortController();
          res.once("close", () => controller.abort());
          const indexed = await this.fileIndex.search([folderRec.folder], query, {
            limit: 100,
            showHidden,
            signal: controller.signal
          });
          const matches = {
            entries: indexed.entries.map((entry) => ({
              name: entry.name,
              relPath: entry.relPath,
              folderId: entry.folderId,
              kind: "file" as const,
              ...(entry.ext ? { ext: entry.ext } : {})
            })),
            truncated: indexed.truncated
          };
          if (!res.destroyed) sendJson(res, 200, matches);
          return;
        }
        const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0);
        const page = await listFolderTreePage(
          folderRec.folder.folderId,
          folderRec.folder.path,
          relPath,
          showHidden,
          offset,
          url.searchParams.get("revision"),
          { enforcePinnedRoot: true }
        );
        sendJson(res, 200, { folderId: folderRec.folder.folderId, relPath, ...page });
      } catch (err) {
        if (res.destroyed) return;
        if (err instanceof ForbiddenPathError) throw err;
        sendJson(res, 400, { error: err instanceof Error ? err.message : "读取目录树失败" });
      }
      return;
    }

    const projectRevealMatch = /^\/api\/projects\/([a-f0-9]+)\/reveal$/.exec(path);
    if (projectRevealMatch && method === "POST") {
      const { folderId, relPath } = await readJsonBody(req);
      if (typeof folderId !== "string" || !folderId || typeof relPath !== "string") {
        sendJson(res, 400, { error: "无效的文件位置。" });
        return;
      }
      const folder = this.options.runtimes.getProjectFolder(projectRevealMatch[1]!, folderId)?.folder;
      if (!folder) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      let target: string;
      try {
        const { rootReal, targetReal } = resolveConfinedPath(folder.path, relPath);
        if (!pathsEqual(rootReal, folder.path)) throw new ForbiddenPathError("项目目录已改变");
        target = targetReal;
      } catch (error) {
        if (error instanceof ForbiddenPathError) throw error;
        sendJson(res, 404, { error: "文件或目录已不存在。" });
        return;
      }
      try {
        await revealInFileManager(target);
        sendJson(res, 200, { ok: true });
      } catch {
        sendJson(res, 502, { error: "无法在文件管理器中打开此项目文件。" });
      }
      return;
    }

    const projectFileMatch = /^\/api\/projects\/([a-f0-9]+)\/file$/.exec(path);
    if (projectFileMatch && method === "GET") {
      const projectId = projectFileMatch[1]!;
      const folderId = url.searchParams.get("folderId") || undefined;
      const relPath = url.searchParams.get("relPath") || "";
      const sinceRaw = url.searchParams.get("sinceMtimeMs");
      const sinceSizeRaw = url.searchParams.get("sinceSize");
      const sinceSize =
        sinceSizeRaw !== null && sinceSizeRaw !== "" && Number.isFinite(Number(sinceSizeRaw))
          ? Number(sinceSizeRaw)
          : undefined;
      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      try {
        if (sinceRaw !== null && sinceRaw !== "") {
          const sinceMtimeMs = Number(sinceRaw);
          if (Number.isFinite(sinceMtimeMs)) {
            const meta = statFolderFileMeta(folderRec.folder.path, relPath, { enforcePinnedRoot: true });
            if (
              Math.abs(meta.mtimeMs - sinceMtimeMs) <= 1 &&
              (sinceSize === undefined || meta.size === sinceSize)
            ) {
              sendJson(res, 200, { unchanged: true, mtimeMs: meta.mtimeMs, size: meta.size });
              return;
            }
          }
        }
        const preview = readFolderFilePreview(
          folderRec.folder.folderId,
          folderRec.folder.name,
          folderRec.folder.path,
          relPath,
          { enforcePinnedRoot: true }
        );
        sendJson(res, 200, preview);
      } catch (err) {
        if (err instanceof ForbiddenPathError) throw err;
        sendJson(res, 404, { error: err instanceof Error ? err.message : "读取文件失败" });
      }
      return;
    }

    if (projectFileMatch && method === "PUT") {
      const projectId = projectFileMatch[1]!;
      const body = await readJsonBody(req);
      const folderId = typeof body.folderId === "string" ? body.folderId : undefined;
      const relPath = typeof body.relPath === "string" ? body.relPath : "";
      const content = typeof body.content === "string" ? body.content : null;
      const expectedMtimeMs = typeof body.expectedMtimeMs === "number" ? body.expectedMtimeMs : undefined;
      const expectedSize = typeof body.expectedSize === "number" ? body.expectedSize : undefined;
      const force = body.force === true;
      if (!relPath.trim() || content === null) {
        sendJson(res, 400, { error: "请提供有效的文件路径与文本内容。" });
        return;
      }
      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      try {
        const updated = writeFolderFile(
          folderRec.folder.folderId,
          folderRec.folder.name,
          folderRec.folder.path,
          relPath,
          content,
          { expectedMtimeMs, expectedSize, force, enforcePinnedRoot: true }
        );
        this.fileIndex.invalidateFolder(folderRec.folder.path);
        sendJson(res, 200, updated);
      } catch (err) {
        if (err instanceof ForbiddenPathError) {
          sendJson(res, 403, { error: err.message });
        } else if (err instanceof FileConflictError) {
          sendJson(res, 409, { error: err.message });
        } else if (err instanceof FileNotFoundError) {
          sendJson(res, 404, { error: err.message });
        } else {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "保存文件失败" });
        }
      }
      return;
    }

    const markdownImageMatch = /^\/api\/projects\/([a-f0-9]+)\/markdown-image$/.exec(path);
    if (markdownImageMatch && method === "GET") {
      // An image request from a different origin may carry no Origin header.
      const fetchSite = req.headers["sec-fetch-site"];
      if (fetchSite === "cross-site" || fetchSite === "same-site") {
        sendJson(res, 403, { error: "Markdown image access forbidden" });
        return;
      }
      const folderId = url.searchParams.get("folderId");
      const relPath = url.searchParams.get("relPath");
      const imagePath = relativeMarkdownImagePath(url.searchParams.get("href") || "");
      if (!folderId || !relPath || relPath.startsWith("/") || /[\\:\u0000-\u001f]/.test(relPath) || !imagePath) {
        sendJson(res, 400, { error: "Invalid Markdown image reference" });
        return;
      }
      const folder = this.options.runtimes.getProjectFolder(markdownImageMatch[1]!, folderId)?.folder;
      if (folder) {
        try {
          const image = await readMarkdownImage(folder.path, relPath, imagePath);
          if (image) {
            res.writeHead(200, {
              "Content-Type": image.mime,
              "Content-Length": String(image.bytes.length),
              "X-Content-Type-Options": "nosniff",
              "Cache-Control": "no-store",
              "Cross-Origin-Resource-Policy": "same-origin"
            });
            res.end(image.bytes);
            return;
          }
        } catch (error) {
          if (error instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: "Markdown image access forbidden" });
            return;
          }
          // Do not disclose local filesystem paths in lookup or read errors.
        }
      }
      sendJson(res, 404, { error: "Markdown image unavailable" });
      return;
    }

    const previewSessionMatch = /^\/api\/projects\/([a-f0-9]+)\/preview-session$/.exec(path);
    if (previewSessionMatch && method === "POST") {
      const projectId = previewSessionMatch[1]!;
      const body = await readJsonBody(req);
      const folderId = typeof body.folderId === "string" ? body.folderId : "";
      const relPath = typeof body.relPath === "string" ? body.relPath : "";
      if (!folderId || !relPath) {
        sendJson(res, 400, { error: "无效的文件位置。" });
        return;
      }
      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      const { rootReal, targetReal, normalizedRel } = resolveConfinedPath(folderRec.folder.path, relPath);
      if (!pathsEqual(rootReal, folderRec.folder.path)) {
        throw new ForbiddenPathError("项目目录已改变");
      }
      assertPreviewAssetAllowed(rootReal, relPath, targetReal);
      const st = statSync(targetReal);
      if (!st.isFile()) {
        sendJson(res, 400, { error: "只能预览常规 HTML 文件" });
        return;
      }
      const ext = extname(targetReal).toLowerCase();
      if (ext !== ".html" && ext !== ".htm") {
        sendJson(res, 400, { error: "当前仅支持预览 HTML 页面文件" });
        return;
      }
      const token = this.issuePreviewToken(projectId, folderRec.folder.folderId);
      const encodedRel = normalizedRel.split("/").map((seg) => encodeURIComponent(seg)).join("/");
      sendJson(res, 200, { url: `/preview/${token}/${encodedRel}` });
      return;
    }

    if (path === "/api/external-file/reveal" && method === "POST") {
      const body = await readJsonBody(req);
      const targetPath = typeof body.path === "string" ? body.path : "";
      try {
        const { targetReal } = resolveExternalFilePath(targetPath);
        if (!statSync(targetReal).isFile()) {
          sendJson(res, 400, { error: "只能定位常规文件。" });
          return;
        }
        const outcome = await revealInFileManager(targetReal, process.platform, "select");
        if (outcome === "selection-requested" || outcome === "folder-opened") {
          sendJson(res, 200, { ok: true });
          return;
        }
        sendJson(res, 502, { error: "无法在文件管理器中打开此文件。" });
      } catch (err) {
        if (err instanceof ForbiddenPathError) throw err;
        if (err instanceof FileNotFoundError) {
          sendJson(res, 404, { error: err.message });
        } else {
          sendJson(res, 502, { error: "无法在文件管理器中打开此文件。" });
        }
      }
      return;
    }

    if (path === "/api/external-file" && method === "GET") {
      const targetPath = url.searchParams.get("path") || "";
      const sinceMtimeRaw = url.searchParams.get("sinceMtimeMs");
      const sinceSizeRaw = url.searchParams.get("sinceSize");
      const sinceMtimeMs = sinceMtimeRaw !== null ? Number(sinceMtimeRaw) : undefined;
      const sinceSize = sinceSizeRaw !== null ? Number(sinceSizeRaw) : undefined;
      if (!targetPath.trim()) {
        sendJson(res, 400, { error: "请提供外部文件路径" });
        return;
      }
      try {
        if (sinceMtimeMs !== undefined && Number.isFinite(sinceMtimeMs)) {
          const meta = statExternalFileMeta(targetPath);
          const sameSize = sinceSize === undefined || !Number.isFinite(sinceSize) || meta.size === sinceSize;
          if (Math.abs(meta.mtimeMs - sinceMtimeMs) <= 1 && sameSize) {
            sendJson(res, 200, { unchanged: true, mtimeMs: meta.mtimeMs, size: meta.size });
            return;
          }
        }
        sendJson(res, 200, readExternalFilePreview(targetPath));
      } catch (err) {
        if (err instanceof ForbiddenPathError) {
          sendJson(res, 403, { error: err.message });
        } else if (err instanceof FileNotFoundError) {
          sendJson(res, 404, { error: err.message });
        } else {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "读取外部文件失败" });
        }
      }
      return;
    }

    if (path === "/api/external-file" && method === "PUT") {
      const body = await readJsonBody(req);
      const targetPath = typeof body.path === "string" ? body.path : "";
      const content = typeof body.content === "string" ? body.content : null;
      const expectedMtimeMs = typeof body.expectedMtimeMs === "number" ? body.expectedMtimeMs : undefined;
      const expectedSize = typeof body.expectedSize === "number" ? body.expectedSize : undefined;
      const force = body.force === true;
      if (!targetPath.trim() || content === null) {
        sendJson(res, 400, { error: "请提供有效的外部文件路径与文本内容。" });
        return;
      }
      try {
        const updated = writeExternalFile(targetPath, content, { expectedMtimeMs, expectedSize, force });
        const agentDir = resolveAgentDir(this.options.runtimes.options.agentDirOverride);
        if (updated.absPath && isPathInsideDir(agentDir, updated.absPath)) {
          this.invalidateProviderQuota();
          this.getProviderAuth().invalidateCache();
          this.images.invalidateCache();
          const reloadStats = await this.options.runtimes.refreshAfterAuthOrModelsChange();
          this.broadcastConfigUpdated("global", "context", "ui", reloadStats.reloaded, reloadStats.deferred);
        }
        sendJson(res, 200, updated);
      } catch (err) {
        if (err instanceof ForbiddenPathError) {
          sendJson(res, 403, { error: err.message });
        } else if (err instanceof FileConflictError) {
          sendJson(res, 409, { error: err.message });
        } else if (err instanceof FileNotFoundError) {
          sendJson(res, 404, { error: err.message });
        } else {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "保存外部文件失败" });
        }
      }
      return;
    }

    if (path === "/api/external-preview-session" && method === "POST") {
      const body = await readJsonBody(req);
      const targetPath = typeof body.path === "string" ? body.path : "";
      if (!targetPath.trim()) {
        sendJson(res, 400, { error: "请提供有效的 HTML 文件路径。" });
        return;
      }
      try {
        const { targetReal } = resolveExternalFilePath(targetPath);
        const st = statSync(targetReal);
        if (!st.isFile()) {
          sendJson(res, 400, { error: "只能预览常规 HTML 文件" });
          return;
        }
        const ext = extname(targetReal).toLowerCase();
        if (ext !== ".html" && ext !== ".htm") {
          sendJson(res, 400, { error: "当前仅支持预览 HTML 页面文件" });
          return;
        }
        const token = this.issueExternalPreviewToken(dirname(targetReal));
        sendJson(res, 200, { url: `/preview/${token}/${encodeURIComponent(basename(targetReal))}` });
      } catch (err) {
        if (err instanceof ForbiddenPathError) {
          sendJson(res, 403, { error: err.message });
        } else if (err instanceof FileNotFoundError) {
          sendJson(res, 404, { error: err.message });
        } else {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "创建外部预览会话失败" });
        }
      }
      return;
    }

    const projectFileSliceMatch = /^\/api\/projects\/([a-f0-9]+)\/file-slice$/.exec(path);
    if (projectFileSliceMatch && method === "GET") {
      const projectId = projectFileSliceMatch[1]!;
      const folderId = url.searchParams.get("folderId") || undefined;
      const relPath = url.searchParams.get("relPath") || "";
      const startLine = Number(url.searchParams.get("startLine") || "1");
      const endLine = Number(url.searchParams.get("endLine") || String(startLine + 19));
      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      if (!Number.isFinite(startLine) || !Number.isFinite(endLine) || startLine < 1 || endLine < startLine) {
        sendJson(res, 400, { error: "无效的行号范围。" });
        return;
      }
      try {
        const slice = readFolderFileSlice(folderRec.folder.path, relPath, startLine, endLine, { enforcePinnedRoot: true });
        sendJson(res, 200, slice);
      } catch (err) {
        if (err instanceof ForbiddenPathError) throw err;
        if (err instanceof FileNotFoundError) {
          sendJson(res, 404, { error: err.message });
          return;
        }
        sendJson(res, 400, { error: err instanceof Error ? err.message : "读取文件切片失败" });
      }
      return;
    }

    const projectGitMatch = /^\/api\/projects\/([a-f0-9]+)\/git$/.exec(path);
    if (projectGitMatch && method === "GET") {
      const projectId = projectGitMatch[1]!;
      const projectRec = this.options.runtimes.getProject(projectId);
      if (!projectRec) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const folderId = url.searchParams.get("folderId") || undefined;
      if (folderId) {
        const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
        if (!folderRec) {
          sendJson(res, 404, { error: "未找到指定的项目或目录" });
          return;
        }
        const folders = await getProjectGitStatus([folderRec.folder]);
        sendJson(res, 200, { folders });
        return;
      }
      const folders = await getProjectGitStatus(projectRec.project.folders);
      sendJson(res, 200, { folders });
      return;
    }

    const projectGitDiffMatch = /^\/api\/projects\/([a-f0-9]+)\/git\/diff$/.exec(path);
    if (projectGitDiffMatch && method === "GET") {
      const projectId = projectGitDiffMatch[1]!;
      const folderId = url.searchParams.get("folderId") || undefined;
      const relPath = url.searchParams.get("relPath") || "";
      const fullContext = url.searchParams.get("full") === "1" || url.searchParams.get("full") === "true";
      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或目录" });
        return;
      }
      try {
        const diff = await getFolderGitDiff(folderRec.folder.folderId, folderRec.folder.path, relPath, {
          enforcePinnedRoot: true,
          fullContext
        });
        sendJson(res, 200, diff);
      } catch (err) {
        if (err instanceof ForbiddenPathError) throw err;
        sendJson(res, 400, { error: err instanceof Error ? err.message : "获取 Diff 失败" });
      }
      return;
    }

    if (
      await handleAutomationRoute(
        {
          scheduler: this.automations,
          readJsonBody,
          sendJson
        },
        req,
        res,
        path,
        method
      )
    ) {
      return;
    }

    if (
      await handleGitRoute(
        {
          runtimes: this.options.runtimes,
          wsServer: this.wsServer,
          readJsonBody,
          sendJson
        },
        req,
        res,
        url,
        path,
        method
      )
    ) {
      return;
    }

    if (
      await handleWorktreeRoute(
        {
          runtimes: this.options.runtimes,
          readJsonBody,
          sendJson
        },
        req,
        res,
        url,
        path,
        method
      )
    ) {
      return;
    }

    if (
      await handleTaskBoardRoute(
        {
          runtimes: this.options.runtimes,
          readJsonBody,
          sendJson
        },
        req,
        res,
        url,
        path,
        method
      )
    ) {
      return;
    }

    if (
      await handleLivePreviewRoute(
        {
          runtimes: this.options.runtimes,
          livePreview: this.livePreview,
          daemonPort: this.boundPort,
          readJsonBody,
          sendJson
        },
        req,
        res,
        url,
        path,
        method
      )
    ) {
      return;
    }

    const searchSessionsMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions\/search$/.exec(path);
    if (searchSessionsMatch && method === "GET") {
      const projectId = searchSessionsMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) { sendJson(res, 404, { error: "找不到项目。" }); return; }
      const query = url.searchParams.get("q")?.trim() ?? "";
      if (!query || query.length > 512) { sendJson(res, 400, { error: "搜索词应为 1–512 个字符" }); return; }
      const location = url.searchParams.get("location") === "archive" ? "archive" : "active";
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const library = location === "archive" ? this.options.runtimes.getSessionLibrary(projectId) : undefined;
        const sessions = library ? [...library.archive, ...library.trash] : this.options.runtimes.listSessionsForProject(projectId);
        const result = await searchSessionText(sessions.filter(s => !s.detached), query, controller.signal);
        if (!res.destroyed) sendJson(res, 200, result);
      } catch (error) { if (!controller.signal.aborted) throw error; }
      return;
    }

    const projectSessionsMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions$/.exec(path);
    if (projectSessionsMatch && method === "GET") {
      const projectId = projectSessionsMatch[1]!;
      const project = this.options.runtimes.getProject(projectId);
      if (!project) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const sessions = this.options.runtimes.listSessionsForProject(projectId);
      sendJson(res, 200, { project: project.project, sessions });
      return;
    }

    const libraryMatch = /^\/api\/projects\/([a-f0-9]+)\/session-library$/.exec(path);
    if (libraryMatch && (method === "GET" || method === "POST")) {
      const projectId = libraryMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: "找不到项目。" });
        return;
      }
      if (method === "GET") {
        sendJson(res, 200, this.options.runtimes.getSessionLibrary(projectId));
        return;
      }
      const { folderId, sessionId, fileName, from, action } = await readJsonBody(req);
      if (typeof folderId !== "string" || !folderId || typeof sessionId !== "string"
        || (from !== "active" && from !== "archive" && from !== "trash")
        || (action !== "archive" && action !== "trash" && action !== "restore" && action !== "purge" && action !== "delete")
        || ((action === "delete" || fileName !== undefined) && (typeof fileName !== "string" || !fileName))) {
        sendJson(res, 400, { error: "无效的会话操作。" });
        return;
      }
      try {
        await this.options.runtimes.manageSession(projectId, folderId, sessionId, from, action, fileName);
        sendJson(res, 200, this.options.runtimes.getSessionLibrary(projectId));
      } catch (error) {
        sendJson(res, 409, { error: error instanceof Error ? error.message : "会话操作失败。" });
      }
      return;
    }

    const libraryBatchMatch = /^\/api\/projects\/([a-f0-9]+)\/session-library\/batch$/.exec(path);
    if (libraryBatchMatch && method === "POST") {
      const projectId = libraryBatchMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: "找不到项目。" });
        return;
      }
      const { items, from, action } = await readJsonBody(req);
      const validFrom = from === "active" || from === "archive" || from === "trash";
      const validAction = action === "archive" || action === "trash" || action === "restore" || action === "purge" || action === "delete";
      const validItems = Array.isArray(items)
        && items.length > 0
        && items.length <= 500
        && items.every(
          (item: unknown) =>
            Boolean(item)
            && typeof item === "object"
            && typeof (item as { folderId?: unknown }).folderId === "string"
            && Boolean((item as { folderId: string }).folderId)
            && typeof (item as { sessionId?: unknown }).sessionId === "string"
            && typeof (item as { fileName?: unknown }).fileName === "string"
            && Boolean((item as { fileName: string }).fileName)
        );
      if (!validFrom || !validAction || !validItems) {
        sendJson(res, 400, { error: "无效的批量会话操作。" });
        return;
      }
      const result = await this.options.runtimes.manageSessionsBatch(
        projectId,
        items as Array<{ folderId: string; sessionId: string; fileName: string }>,
        from,
        action
      );
      sendJson(res, 200, result);
      return;
    }

    const projectOpenMatch = /^\/api\/projects\/([a-f0-9]+)\/open$/.exec(path);
    if (projectOpenMatch && method === "POST") {
      const projectId = projectOpenMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const body = await readJsonBody(req);
      const hints = body.draftKeysByFolder;
      const draftKeys = new Map<string, string>();
      if (hints && typeof hints === "object" && !Array.isArray(hints)) {
        for (const [folderId, key] of Object.entries(hints)) {
          if (typeof key === "string") draftKeys.set(folderId, key);
        }
      }
      this.configWatcher.setActiveProject(projectId);
      const runtime = await this.options.runtimes.openProjectDefaultSession(projectId, draftKeys);
      sendJson(res, 200, { snapshot: openingSnapshot(req, runtime.getSnapshot()) });
      return;
    }

    const projectNewMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions\/new$/.exec(path);
    if (projectNewMatch && method === "POST") {
      const projectId = projectNewMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const body = await readJsonBody(req);
      const folderId = typeof body.folderId === "string" && body.folderId ? body.folderId : undefined;
      try {
        const previousDraftKey = typeof body.previousDraftKey === "string" ? body.previousDraftKey : undefined;
        const runtime = await this.options.runtimes.createDraftSession(projectId, folderId, previousDraftKey);
        sendJson(res, 200, { snapshot: runtime.getSnapshot() });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "创建会话失败" });
      }
      return;
    }

    const projectResumeMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions\/(resume|clone)$/.exec(path);
    if (projectResumeMatch && method === "POST") {
      const projectId = projectResumeMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const body = await readJsonBody(req);
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const folderId = typeof body.folderId === "string" ? body.folderId : "";
      const fileName = body.fileName;
      if (fileName !== undefined && (typeof fileName !== "string" || !fileName || !folderId)) {
        sendJson(res, 400, { error: "无效的会话操作。" });
        return;
      }
      try {
        const runtime = projectResumeMatch[2] === "clone"
          ? await this.options.runtimes.cloneSession(projectId, folderId, sessionId, fileName)
          : await this.options.runtimes.resumeSession(projectId, sessionId, fileName ? { folderId, fileName } : undefined);
        sendJson(res, 200, { snapshot: openingSnapshot(req, runtime.getSnapshot()) });
      } catch (err) {
        sendJson(res, 404, { error: err instanceof Error ? err.message : "恢复会话失败" });
      }
      return;
    }

    const projectExportMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions\/export-raw$/.exec(path);
    if (projectExportMatch && method === "POST") {
      const projectId = projectExportMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const body = await readJsonBody(req);
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      const folderId = typeof body.folderId === "string" ? body.folderId : undefined;
      const fileName = typeof body.fileName === "string" ? body.fileName : undefined;
      if (!sessionId && !fileName) {
        sendJson(res, 400, { error: "缺少会话标识参数。" });
        return;
      }
      try {
        const exported = this.options.runtimes.exportHistoricalSessionRaw(
          projectId,
          sessionId || fileName || "",
          fileName ? { folderId, fileName } : undefined
        );
        sendJson(res, 200, exported);
      } catch (err) {
        sendJson(res, 404, { error: err instanceof Error ? err.message : "导出会话记录失败" });
      }
      return;
    }

    const sessionTurnActionMatch = /^\/api\/sessions\/([^/]+)\/turns\/([^/]+)\/(diff|revert)$/.exec(path);
    if (sessionTurnActionMatch) {
      const sessionKey = decodeURIComponent(sessionTurnActionMatch[1]!);
      const turnId = decodeURIComponent(sessionTurnActionMatch[2]!);
      const turnAction = sessionTurnActionMatch[3]!;
      const runtime = this.options.runtimes.getRuntime(sessionKey);
      if (!runtime) {
        sendJson(res, 404, { error: `会话不存在或未激活：${sessionKey}` });
        return;
      }

      if (turnAction === "diff" && method === "GET") {
        const rawPath = url.searchParams.get("path") || "";
        const folderId = url.searchParams.get("folderId") || undefined;
        const relPath = url.searchParams.get("relPath") || undefined;
        if (!rawPath) {
          sendJson(res, 400, { error: "缺少文件路径参数" });
          return;
        }
        if (Boolean(folderId) !== Boolean(relPath)) {
          sendJson(res, 400, { error: "folderId 与 relPath 必须同时提供" });
          return;
        }
        const fullContext = url.searchParams.get("full") === "1" || url.searchParams.get("full") === "true";
        try {
          const diff = await runtime.getTurnFileDiff(
            turnId,
            rawPath,
            folderId && relPath ? { folderId, relPath } : undefined,
            fullContext ? { fullContext: true } : undefined
          );
          if (!diff) {
            sendJson(res, 404, { error: "找不到该轮次的对应文件变更快照" });
            return;
          }
          sendJson(res, 200, diff);
        } catch (err) {
          if (err instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: err.message });
          } else {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "读取本轮差异失败" });
          }
        }
        return;
      }

      if (turnAction === "revert" && method === "POST") {
        const body = await readJsonBody(req);
        const hasPath = Object.hasOwn(body, "path");
        const hasFolderId = Object.hasOwn(body, "folderId");
        const hasRelPath = Object.hasOwn(body, "relPath");

        let selector: { rawPath?: string; folderId?: string; relPath?: string } | undefined;
        if (hasPath || hasFolderId || hasRelPath) {
          if (hasPath && (typeof body.path !== "string" || !body.path.trim())) {
            sendJson(res, 400, { error: "无效的文件路径参数" });
            return;
          }
          if (hasFolderId || hasRelPath) {
            if (
              typeof body.folderId !== "string" ||
              !body.folderId.trim() ||
              typeof body.relPath !== "string" ||
              !body.relPath.trim()
            ) {
              sendJson(res, 400, { error: "folderId 与 relPath 必须同时为非空字符串" });
              return;
            }
          }
          selector = {
            ...(hasPath ? { rawPath: (body.path as string).trim() } : {}),
            ...(hasFolderId ? { folderId: (body.folderId as string).trim() } : {}),
            ...(hasRelPath ? { relPath: (body.relPath as string).trim() } : {})
          };
        }

        const expectedEntryId = body.expectedEntryId;
        if (Object.hasOwn(body, "expectedEntryId") &&
            (typeof expectedEntryId !== "string" || !expectedEntryId.trim())) {
          sendJson(res, 400, { error: "无效的轮次标识" });
          return;
        }
        try {
          const result = await runtime.revertTurnFiles(turnId, selector, undefined,
            typeof expectedEntryId === "string" ? expectedEntryId.trim() : undefined);
          const hasConflictWithoutRevert = result.conflicts.length > 0 && result.revertedPaths.length === 0;
          sendJson(
            res,
            hasConflictWithoutRevert ? 409 : 200,
            hasConflictWithoutRevert
              ? {
                  ...result,
                  error:
                    result.conflicts[0]?.message ||
                    "文件在本轮结束后已被进一步修改，已阻止自动撤销。"
                }
              : result
          );
        } catch (err) {
          if (err instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: err.message });
          } else if (err instanceof TurnBusyError) {
            sendJson(res, 409, { error: err.message });
          } else {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "撤销本轮文件修改失败" });
          }
        }
        return;
      }
    }

    const bgRouteMatch = /^\/api\/sessions\/([^/]+)\/bg-processes(?:\/([^/]+)(?:\/(logs|stop|restart))?)?$/.exec(path);
    if (bgRouteMatch) {
      const sessionKey = decodeURIComponent(bgRouteMatch[1]!);
      const processId = bgRouteMatch[2] ? decodeURIComponent(bgRouteMatch[2]) : undefined;
      const bgAction = bgRouteMatch[3];
      const runtime = this.options.runtimes.getRuntime(sessionKey);
      if (!runtime) {
        sendJson(res, 404, { error: `会话不存在或未激活：${sessionKey}` });
        return;
      }
      if (!processId && method === "GET") {
        sendJson(res, 200, { processes: this.options.runtimes.bgProcesses.list(sessionKey) });
        return;
      }
      if (processId && bgAction === "logs" && method === "GET") {
        try {
          const tailLines = url.searchParams.get("tailLines") ? Number(url.searchParams.get("tailLines")) : undefined;
          const filter = url.searchParams.get("filter") || undefined;
          sendJson(res, 200, this.options.runtimes.bgProcesses.getLogs(sessionKey, processId, { tailLines, filter }));
        } catch (err) {
          sendJson(res, 404, { error: err instanceof Error ? err.message : "找不到后台进程日志" });
        }
        return;
      }
      if (processId && bgAction === "stop" && method === "POST") {
        try {
          const proc = await this.options.runtimes.bgProcesses.stopProcess(sessionKey, processId);
          sendJson(res, 200, { ok: true, process: proc });
        } catch (err) {
          sendJson(res, 404, { error: err instanceof Error ? err.message : "停止后台进程失败" });
        }
        return;
      }
      if (processId && bgAction === "restart" && method === "POST") {
        try {
          const proc = await this.options.runtimes.bgProcesses.restartProcess(sessionKey, processId);
          sendJson(res, 200, { ok: true, process: proc });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "重启后台进程失败" });
        }
        return;
      }
    }

    const verifyArtifactMatch = /^\/api\/sessions\/([^/]+)\/verify-artifacts\/([^/]+)$/.exec(path);
    if (verifyArtifactMatch && method === "GET") {
      const sessionKey = decodeURIComponent(verifyArtifactMatch[1]!);
      const fileName = decodeURIComponent(verifyArtifactMatch[2]!);
      const runtime = this.options.runtimes.getRuntime(sessionKey);
      if (!runtime) {
        sendJson(res, 404, { error: `会话不存在或未激活：${sessionKey}` });
        return;
      }
      const bucket = runtime.currentSessionId || runtime.sessionKey;
      const found =
        readVerifyArtifactFile(this.options.runtimes.verifyArtifactsDir, bucket, fileName) ??
        readVerifyArtifactFile(this.options.runtimes.verifyArtifactsDir, runtime.sessionKey, fileName);
      if (!found) {
        sendJson(res, 404, { error: "找不到该验证截图产物" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": found.mimeType,
        "Content-Length": String(found.bytes.length),
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff"
      });
      res.end(found.bytes);
      return;
    }

    const subagentRouteMatch = /^\/api\/sessions\/([^/]+)\/subagents\/([^/]+)(?:\/(cancel|message))?$/.exec(path);
    if (subagentRouteMatch) {
      const sessionKey = decodeURIComponent(subagentRouteMatch[1]!);
      const runId = decodeURIComponent(subagentRouteMatch[2]!);
      const subAction = subagentRouteMatch[3];
      const runtime = this.options.runtimes.getRuntime(sessionKey);
      if (!runtime) {
        sendJson(res, 404, { error: `会话不存在或未激活：${sessionKey}` });
        return;
      }
      if (!subAction && method === "GET") {
        const detail = runtime.getSubagentDetail(runId);
        if (!detail) {
          sendJson(res, 404, { error: "找不到该子 Agent 运行详情" });
          return;
        }
        sendJson(res, 200, { run: detail });
        return;
      }
      if (subAction === "cancel" && method === "POST") {
        const ok = await runtime.cancelSubagentRun(runId);
        sendJson(res, 200, { ok });
        return;
      }
      if (subAction === "message" && method === "POST") {
        const body = await readJsonBody(req);
        const msg = typeof body.message === "string" ? body.message : "";
        const timeoutMinutes = typeof body.timeoutMinutes === "number" ? body.timeoutMinutes : undefined;
        try {
          const result = await runtime.messageSubagentRun(runId, msg, timeoutMinutes);
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "向子 Agent 发送续跑指令失败" });
        }
        return;
      }
    }

    const sessionActionMatch = /^\/api\/sessions\/([^/]+)\/([a-z-]+)(?:\/([^/]+))?$/.exec(path);
    if (sessionActionMatch) {
      const sessionKey = decodeURIComponent(sessionActionMatch[1]!);
      const action = sessionActionMatch[2]!;
      const subId = sessionActionMatch[3] ? decodeURIComponent(sessionActionMatch[3]) : undefined;
      const runtime = this.options.runtimes.getRuntime(sessionKey);
      if (!runtime) {
        sendJson(res, 404, { error: `会话不存在或未激活：${sessionKey}` });
        return;
      }

      if (action === "project-brief" && method === "GET" && !subId) {
        sendJson(res, 200, await projectBrief(runtime.cwd));
        return;
      }

      if (action === "repo-map" && method === "GET" && !subId) {
        const focus = url.searchParams.get("focus") || undefined;
        const pathFilter = url.searchParams.get("path") || undefined;
        const rebuild = url.searchParams.get("rebuild") === "1";
        const maxTokensRaw = Number(url.searchParams.get("maxTokens"));
        const maxTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? maxTokensRaw : undefined;
        const agentDir = this.options.runtimes.options.agentDirOverride;
        const [status, map] = await Promise.all([
          this.options.runtimes.repoMapIndex.getStatus(runtime.cwd, agentDir, rebuild),
          this.options.runtimes.repoMapIndex.renderRepoMap({
            workspaceRoot: runtime.cwd,
            authorizedRoots: runtime.getAuthorizedRootPaths(),
            path: pathFilter,
            focus,
            maxTokens,
            rebuild: false,
            agentDirOverride: agentDir
          })
        ]);
        sendJson(res, 200, { status, map });
        return;
      }

      if (action === "check-version" && method === "GET") {
        sendJson(res,200,{base:await currentCheckBase(runtime.cwd)});
        return;
      }

      if (action === "snapshot" && method === "GET") {
        await runtime.attachViewer(false).catch(() => {});
        const snapshot = runtime.getSnapshot();
        if (!runtime.isBusy && snapshot.historyVersion && snapshot.turns.length >= DEFER_HISTORY_AT &&
            req.headers["x-pi-web-history-version"] === snapshot.historyVersion) {
          // Metadata (dialogs, state, quotas) is always fresh. No server-side per-tab cache.
          sendJson(res, 200, { snapshot: {...snapshot, turns:[]}, reusedTurns:snapshot.turns.length });
        } else {
          const prefix = req.headers["x-pi-web-history-prefix"];
          await sendHistory(res, openingSnapshot(req, snapshot), typeof prefix === "string" ? prefix : undefined);
        }
        return;
      }

      if (action === "unload" && method === "POST") {
        try {
          await this.options.runtimes.unloadSession(runtime);
          sendJson(res, 200, { snapshot: runtime.getSnapshot() });
        } catch (error) {
          sendJson(res, 409, { error: error instanceof Error ? error.message : "卸载会话失败。" });
        }
        return;
      }

      if (action === "generated-image" && method === "GET") {
        const relPath = url.searchParams.get("path") || "";
        if (!isGeneratedImagePath(relPath)) {
          sendJson(res, 404, { error: "找不到生成的图片。" });
          return;
        }
        try {
          const { targetReal } = resolveConfinedPath(runtime.cwd, relPath);
          const image = statSync(targetReal);
          if (!image.isFile() || image.size > 16 * 1024 * 1024) throw new Error();
          const content = readFileSync(targetReal);
          res.writeHead(200, { "Content-Type": MIME_TYPES[extname(relPath)] ?? "application/octet-stream", "Content-Length": content.length,
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          res.end(content);
        } catch {
          sendJson(res, 404, { error: "找不到生成的图片。" });
        }
        return;
      }

      if (action === "temporary-image" && (method === "GET" || method === "POST")) {
        const site = req.headers["sec-fetch-site"];
        const turn = subId && runtime.imageReferenceTurn(subId);
        const source = url.searchParams.get("path");
        if (site === "cross-site" || site === "same-site" || !turn || !source ||
            absoluteChatImagePath(encodeURIComponent(source)) !== source) {
          sendJson(res, 403, { error: "无效的临时图片引用。" });
          return;
        }
        const scope = { projectId: runtime.projectId, sessionId: runtime.currentSessionId, cwd: runtime.cwd,
          timestamp: turn.timestamp, path: source };
        const state = this.options.stateDir ?? join(resolveAgentDir(this.options.runtimes.options.agentDirOverride), ".pi-studio-state");
        try {
          const saved = await readSavedChatImage(state, scope);
          if (method === "POST") {
            if (!saved && !await importTemporaryChatImage(state, scope, turn.markdown)) {
              sendJson(res, 422, { error: "图片格式无效或超过 12 MB。" });
              return;
            }
            sendJson(res, 200, { ok: true });
          } else if (saved) {
            res.writeHead(200, { "Content-Type": saved.mime, "Content-Length": saved.bytes.length,
              "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin" });
            res.end(saved.bytes);
          } else {
            res.writeHead(204, { "Cache-Control": "no-store" });
            res.end();
          }
        } catch (error) {
          if (error instanceof ForbiddenPathError) sendJson(res, 403, { error: "此图片不在允许的临时目录内，或引用不匹配。" });
          else sendJson(res, 404, { error: "临时图片已清理或无法读取。" });
        }
        return;
      }

      if (action === "workspace-image" && method === "GET") {
        const fetchSite = req.headers["sec-fetch-site"];
        if (fetchSite === "cross-site" || fetchSite === "same-site") {
          sendJson(res, 403, { error: "Workspace image access forbidden" });
          return;
        }
        const imagePath = normalizeWorkspaceImageRelPath(url.searchParams.get("path") || "");
        if (!imagePath) {
          sendJson(res, 400, { error: "Invalid workspace image reference" });
          return;
        }
        const candidates: Array<{ root: string; rel: string }> = [{ root: runtime.cwd, rel: imagePath }];
        const seenRoots = new Set<string>([runtime.cwd]);
        const project =
          runtime.getEffectiveProject() ?? this.options.runtimes.getProject(runtime.projectId)?.project;
        const folderId = url.searchParams.get("folderId");
        if (folderId !== null) {
          const folder = project?.folders.find(f => f.folderId === folderId);
          if (!folder) {
            sendJson(res, 403, { error: "Workspace image access forbidden" });
            return;
          }
          candidates.splice(0, candidates.length, { root: folder.path, rel: imagePath });
        } else if (project) {
          const slashIdx = imagePath.indexOf("/");
          const firstSeg = slashIdx > 0 ? imagePath.slice(0, slashIdx) : "";
          const tailRel = slashIdx > 0 ? imagePath.slice(slashIdx + 1) : "";
          for (const folder of project.folders) {
            if (!folder.path) continue;
            if (firstSeg && tailRel && (folder.name === firstSeg || basename(folder.path) === firstSeg)) {
              candidates.push({ root: folder.path, rel: tailRel });
            }
            if (!seenRoots.has(folder.path)) {
              seenRoots.add(folder.path);
              candidates.push({ root: folder.path, rel: imagePath });
            }
          }
        }
        let forbidden = false;
        let invalidImage = false;
        for (const candidate of candidates) {
          try {
            const image = await readWorkspaceChatImage(candidate.root, candidate.rel);
            if (image) {
              res.writeHead(200, {
                "Content-Type": image.mime,
                "Content-Length": String(image.bytes.length),
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
                "Cross-Origin-Resource-Policy": "same-origin"
              });
              res.end(image.bytes);
              return;
            }
            invalidImage = true;
          } catch (error) {
            if (error instanceof ForbiddenPathError) {
              forbidden = true;
            }
          }
        }
        if (invalidImage) {
          sendJson(res, 422, { error: "图片格式无效或超过 12 MB。" });
          return;
        }
        sendJson(res, forbidden ? 403 : 404, {
          error: forbidden ? "Workspace image access forbidden" : "Workspace image unavailable"
        });
        return;
      }

      if (action === "session-diff" && method === "GET") {
        const rawPath = url.searchParams.get("path") || "";
        const folderId = url.searchParams.get("folderId") || undefined;
        const relPath = url.searchParams.get("relPath") || undefined;
        if (!rawPath) {
          sendJson(res, 400, { error: "缺少文件路径参数" });
          return;
        }
        if (Boolean(folderId) !== Boolean(relPath)) {
          sendJson(res, 400, { error: "folderId 与 relPath 必须同时提供" });
          return;
        }
        const fullContext = url.searchParams.get("full") === "1" || url.searchParams.get("full") === "true";
        try {
          const diff = await runtime.getSessionFileDiff(
            rawPath,
            folderId && relPath ? { folderId, relPath } : undefined,
            fullContext ? { fullContext: true } : undefined
          );
          if (!diff) {
            sendJson(res, 404, { error: "找不到该会话的对应文件变更快照" });
            return;
          }
          sendJson(res, 200, diff);
        } catch (err) {
          if (err instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: err.message });
          } else {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "读取会话差异失败" });
          }
        }
        return;
      }

      if (action === "edit-diff" && method === "GET") {
        const absolute = resolve(runtime.cwd, url.searchParams.get("path") || ".");
        const project =
          runtime.getEffectiveProject() ?? this.options.runtimes.getProject(runtime.projectId)?.project;
        const file = project && workspaceFile(project, runtime.cwd, absolute);
        if (!file) {
          sendJson(res, 403, { error: "File is outside the project folders" });
          return;
        }
        try {
          const target = recordedEditTarget(file.folder.path, file.relPath);
          const edits = target && runtime.getFileEdits(url.searchParams.get("turn") || "", absolute, target);
          sendJson(res, 200, { edits: edits ?? null });
        } catch (err) {
          sendJson(res, err instanceof ForbiddenPathError ? 403 : 400, { error: "File is unavailable for review" });
        }
        return;
      }

      if (action === "tool-output" && subId && method === "GET") {
        const offset = Number(url.searchParams.get("offset") || "0");
        const limit = Number(url.searchParams.get("limit") || "16384");
        const slice = runtime.getToolOutputSlice(subId, offset, limit);
        if (!slice) {
          sendJson(res, 404, { error: "未找到该工具输出记录" });
          return;
        }
        sendJson(res, 200, slice);
        return;
      }

      if (action === "prompt" && method === "POST") {
        const body = await readJsonBody(req);
        const message = typeof body.message === "string" ? body.message : "";
        if (!message.trim() && !Array.isArray(body.images)) {
          sendJson(res, 400, { error: "消息不能为空" });
          return;
        }
        const images = Array.isArray(body.images) ? (body.images as ImageContent[]) : undefined;
        const streamingBehavior =
          body.streamingBehavior === "steer" ||
          body.streamingBehavior === "followUp" ||
          body.streamingBehavior === "interrupt"
            ? body.streamingBehavior
            : undefined;
        const clientRequestId = typeof body.clientRequestId === "string" ? body.clientRequestId : undefined;
        const result = await runtime.sendPrompt({
          message, images, streamingBehavior, clientRequestId, promotableFollowUp: body.promotableFollowUp === true
        });
        sendJson(res, 200, result);
        return;
      }

      if (action === "abort" && method === "POST") {
        const cleared = await runtime.abortAndClearQueue();
        sendJson(res, 200, { ok: true, cleared });
        return;
      }

      if (action === "goal-stop" && method === "POST") {
        await runtime.stopGoal();
        sendJson(res, 200, { ok: true, snapshot: runtime.getSnapshot() });
        return;
      }

      if (action === "goal-edit" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          await runtime.updateGoal({
            ...(typeof body.goal === "string" ? { goal: body.goal } : {}),
            ...(typeof body.maxRounds === "number" ? { maxRounds: body.maxRounds } : {}),
            ...(typeof body.steer === "boolean" ? { steer: body.steer } : {})
          });
          sendJson(res, 200, { ok: true, snapshot: runtime.getSnapshot() });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "编辑目标失败" });
        }
        return;
      }

      if (action === "sandbox" && method === "POST") {
        const body = await readJsonBody(req);
        try {
          runtime.setOsSandboxConfig({
            ...(body.override === "on" || body.override === "off" || body.override === "default"
              ? { override: body.override }
              : {}),
            ...(typeof body.allowDomain === "string" ? { allowDomain: body.allowDomain } : {})
          });
          sendJson(res, 200, { ok: true, snapshot: runtime.getSnapshot() });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "更新会话 OS 沙箱失败" });
        }
        return;
      }

      if (action === "export-raw" && method === "GET") {
        sendJson(res, 200, runtime.exportRawMarkdown());
        return;
      }

      if (action === "export-save" && method === "POST") {
        const body = await readJsonBody(req);
        const markdown = typeof body.markdown === "string" ? body.markdown : "";
        if (!markdown.trim()) {
          sendJson(res, 400, { error: "导出内容不能为空" });
          return;
        }
        const turnId = typeof body.turnId === "string" ? body.turnId : undefined;
        const relPath = typeof body.relPath === "string" ? body.relPath : undefined;
        const filename = typeof body.filename === "string" ? body.filename : undefined;
        try {
          const saved = runtime.saveExportMarkdown(markdown, { turnId, relPath, filename });
          sendJson(res, 200, { ok: true, ...saved, snapshot: runtime.getSnapshot() });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "保存导出文件失败" });
        }
        return;
      }

      if (action === "promote-follow-up" && method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.id !== "string" || !body.id) {
          sendJson(res, 400, { error: "无效的追问。" });
          return;
        }
        try {
          await runtime.promoteFollowUp(body.id);
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 409, { error: error instanceof Error ? error.message : "引导消息发送失败。" });
        }
        return;
      }

      if (action === "extension-ui" && method === "POST") {
        const body = await readJsonBody(req);
        const dialogId = typeof body.dialogId === "string" ? body.dialogId : "";
        const acpRemember =
          body.acpRemember === "session" || body.acpRemember === "always" ? body.acpRemember : undefined;
        let payload: ExtensionDialogResponsePayload;
        if (body.cancelled) {
          payload = { cancelled: true };
        } else if (typeof body.confirmed === "boolean") {
          payload = acpRemember ? { confirmed: body.confirmed, acpRemember } : { confirmed: body.confirmed };
        } else if (typeof body.value === "string") {
          payload = acpRemember ? { value: body.value, acpRemember } : { value: body.value };
        } else if (acpRemember) {
          payload = { acpRemember };
        } else {
          sendJson(res, 400, { error: "无效的交互响应载荷" });
          return;
        }
        try {
          const ok = runtime.respondExtensionDialog(dialogId, payload);
          if (!ok) {
            sendJson(res, 409, { error: "交互请求已超时、已处理或权限不允许" });
            return;
          }
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 409, { error: error instanceof Error ? error.message : "交互请求无法处理" });
        }
        return;
      }

      if (action === "execution" && method === "GET") {
        sendJson(res, 200, runtime.executionView());
        return;
      }
      if (action === "execution" && method === "PUT") {
        const input = await readJsonBody(req);
        runtime.configureExecution(input as unknown as import("../shared/execution.js").ExecutionView);
        this.options.runtimes.publishExecutionSettings();
        sendJson(res, 200, runtime.executionView());
        return;
      }

      if (action === "model" && method === "POST") {
        const body = await readJsonBody(req);
        const provider = typeof body.provider === "string" ? body.provider : "";
        const modelId = typeof body.modelId === "string" ? body.modelId : "";
        const model = await runtime.setModel(provider, modelId, true);
        sendJson(res, 200, { model });
        return;
      }

      if (action === "codex-fast" && method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.enabled !== "boolean" || typeof body.modelId !== "string") {
          sendJson(res, 400, { error: "Invalid Codex Fast setting" });
          return;
        }
        sendJson(res, 200, { codexFast: runtime.setCodexFast(body.modelId, body.enabled) });
        return;
      }

      if (action === "thinking" && method === "POST") {
        const body = await readJsonBody(req);
        const level = typeof body.level === "string" ? (body.level as ThinkingLevel) : "off";
        const updated = await runtime.setThinkingLevel(level);
        sendJson(res, 200, { thinkingLevel: updated });
        return;
      }

      if (action === "name" && method === "POST") {
        const body = await readJsonBody(req);
        const name = typeof body.name === "string" ? body.name : "";
        await runtime.setSessionName(name);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === "compact" && method === "POST") {
        // Manual compaction can take up to COMPACTION_TIMEOUT_MS; keep the HTTP socket open.
        const httpTimeoutMs = COMPACTION_TIMEOUT_MS + 30_000;
        req.setTimeout(httpTimeoutMs);
        res.setTimeout(httpTimeoutMs);
        const body = await readJsonBody(req);
        const customInstructions = typeof body.customInstructions === "string" ? body.customInstructions : undefined;
        try {
          await runtime.compact(customInstructions);
          sendJson(res, 200, { snapshot: runtime.getSnapshot() });
        } catch (err) {
          if (err instanceof TurnBusyError) {
            sendJson(res, 409, { error: err.message });
            return;
          }
          throw err;
        }
        return;
      }

      if (action === "context-breakdown" && !subId && method === "GET") {
        const refresh = url.searchParams.get("refresh") === "1";
        const breakdown = await runtime.getContextBreakdown(refresh);
        sendJson(res, 200, { breakdown });
        return;
      }

      if (action === "handoff" && subId === "generate" && method === "POST") {
        const body = await readJsonBody(req);
        const goal = typeof body.goal === "string" ? body.goal : "";
        const language = body.language === "en" ? "en" : "zh-CN";
        try {
          const result = await runtime.generateHandoffBrief({ goal, language });
          sendJson(res, 200, result);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "生成交接简报失败";
          const statusCode = /运行中|等待|streaming/i.test(msg) ? 409 : 400;
          sendJson(res, statusCode, { error: msg });
        }
        return;
      }

      if (action === "btw" && !subId && method === "POST") {
        const body = await readJsonBody(req);
        const question = typeof body.question === "string" ? body.question : "";
        const language = body.language === "en" ? "en" : "zh-CN";
        const history = Array.isArray(body.history) ? body.history : [];
        if (this.options.offline) {
          sendJson(res, 503, { error: language === "en" ? "Offline mode: side questions require a model connection." : "当前处于离线模式，无法发起旁白快问。" });
          return;
        }
        const snap = runtime.getSnapshot();
        const modelSpec = snap.model?.provider && snap.model?.id ? `${snap.model.provider}/${snap.model.id}` : undefined;
        const ac = new AbortController();
        const onClose = () => { if (!res.writableEnded) ac.abort(); };
        res.once("close", onClose);
        try {
          const result = await askSideQuestion({
            question,
            history,
            turns: snap.turns,
            projectName: snap.projectName,
            cwd: snap.cwd,
            language,
            modelSpec,
            signal: ac.signal,
            complete: (opts) =>
              runStatelessPiPrompt({
                execution: this.options.runtimes.execution,
                piBin: this.options.runtimes.options.piBin,
                agentDir: this.options.runtimes.options.agentDirOverride,
                ...opts
              })
          });
          if (!res.writableEnded) sendJson(res, 200, result);
        } catch (err) {
          if (!res.writableEnded && !ac.signal.aborted) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "旁白快问失败" });
          }
        } finally {
          res.off("close", onClose);
        }
        return;
      }

      if (action === "recap" && !subId && method === "POST") {
        const body = await readJsonBody(req);
        const language = body.language === "en" ? "en" : "zh-CN";
        const snap = runtime.getSnapshot();
        const modelSpec = snap.model?.provider && snap.model?.id ? `${snap.model.provider}/${snap.model.id}` : undefined;
        const ac = new AbortController();
        const onClose = () => { if (!res.writableEnded) ac.abort(); };
        res.once("close", onClose);
        try {
          const result = await generateSessionRecap({
            turns: snap.turns,
            projectName: snap.projectName,
            cwd: snap.cwd,
            language,
            modelSpec,
            signal: ac.signal,
            complete: this.options.offline
              ? undefined
              : (opts) =>
                  runStatelessPiPrompt({
                execution: this.options.runtimes.execution,
                    piBin: this.options.runtimes.options.piBin,
                    agentDir: this.options.runtimes.options.agentDirOverride,
                    ...opts
                  })
          });
          if (!res.writableEnded) sendJson(res, 200, result);
        } catch (err) {
          if (!res.writableEnded && !ac.signal.aborted) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "生成进展速览失败" });
          }
        } finally {
          res.off("close", onClose);
        }
        return;
      }

      if (action === "init-agents" && subId === "generate" && method === "POST") {
        const body = await readJsonBody(req);
        const guidance = typeof body.guidance === "string" ? body.guidance : "";
        const language = body.language === "en" ? "en" : "zh-CN";
        const snap = runtime.getSnapshot();
        if (!snap.cwd || !existsSync(snap.cwd) || !statSync(snap.cwd).isDirectory()) {
          sendJson(res, 400, { error: "当前会话未关联有效的本地项目目录。" });
          return;
        }
        const modelSpec = snap.model?.provider && snap.model?.id ? `${snap.model.provider}/${snap.model.id}` : undefined;
        const ac = new AbortController();
        const onClose = () => { if (!res.writableEnded) ac.abort(); };
        res.once("close", onClose);
        try {
          const result = await generateProjectAgentsDraft({
            projectRoot: snap.cwd,
            guidance,
            language,
            modelSpec,
            signal: ac.signal,
            complete: this.options.offline
              ? undefined
              : (opts) =>
                  runStatelessPiPrompt({
                execution: this.options.runtimes.execution,
                    piBin: this.options.runtimes.options.piBin,
                    agentDir: this.options.runtimes.options.agentDirOverride,
                    ...opts
                  })
          });
          if (!res.writableEnded) sendJson(res, 200, result);
        } catch (err) {
          if (!res.writableEnded && !ac.signal.aborted) {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "生成 AGENTS.md 草稿失败" });
          }
        } finally {
          res.off("close", onClose);
        }
        return;
      }

      if (action === "init-agents" && subId === "write" && method === "POST") {
        const body = await readJsonBody(req);
        const content = typeof body.content === "string" ? body.content : "";
        if (!content.trim()) {
          sendJson(res, 400, { error: "AGENTS.md 内容不能为空。" });
          return;
        }
        const snap = runtime.getSnapshot();
        if (!snap.cwd || !existsSync(snap.cwd) || !statSync(snap.cwd).isDirectory()) {
          sendJson(res, 400, { error: "当前会话未关联有效的本地项目目录。" });
          return;
        }
        try {
          const written = writeProjectAgentsMd(snap.cwd, content);
          sendJson(res, 200, written);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "写入 AGENTS.md 失败" });
        }
        return;
      }

      if (action === "acp-approval" && !subId && method === "POST") {
        const { provider, autoApprove } = await readJsonBody(req);
        if (typeof provider !== "string" || typeof autoApprove !== "boolean") {
          sendJson(res, 400, { error: "无效的 ACP 会话审批设置。" });
          return;
        }
        try {
          runtime.setAcpSessionApproval(provider, autoApprove);
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "切换会话权限模式失败" });
        }
        return;
      }

      if (action === "permission" && method === "POST") {
        const body = await readJsonBody(req);
        const mode = typeof body.mode === "string" ? body.mode.trim() : "";
        if (mode !== "read-only" && mode !== "ask-risky" && mode !== "auto" && mode !== "standard") {
          sendJson(res, 400, { error: "无效的权限模式，请使用 read-only、ask-risky、auto 或 standard。" });
          return;
        }
        try {
          const permission = await runtime.setPermissionMode(mode);
          const snapshot = runtime.getSnapshot();
          sendJson(res, 200, { permission: snapshot.permission ?? permission, snapshot });
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "切换会话权限模式失败。" });
        }
        return;
      }

      if (action === "fork" && method === "POST") {
        const body = await readJsonBody(req);
        const entryId = typeof body.entryId === "string" ? body.entryId.trim() : "";
        if (!entryId) {
          sendJson(res, 400, { error: "请提供要分叉的消息节点 ID。" });
          return;
        }
        try {
          const forked = await this.options.runtimes.forkSession(sessionKey, {
            entryId,
            ...(typeof body.editedText === "string" ? { editedText: body.editedText } : {}),
            ...(typeof body.keepImages === "boolean" ? { keepImages: body.keepImages } : {})
          });
          sendJson(res, 200, forked);
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "会话分叉失败。" });
        }
        return;
      }

      if (action === "checkpoint" && subId === "preview" && method === "GET") {
        const turnId = url.searchParams.get("turnId")?.trim() || "";
        if (!turnId) {
          sendJson(res, 400, { error: "请提供目标轮次 turnId。" });
          return;
        }
        try {
          const preview = await runtime.previewCheckpointRevert(turnId);
          sendJson(res, 200, preview);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "预览联合 Checkpoint 失败。" });
        }
        return;
      }

      if (action === "checkpoint" && (subId === "revert" || subId === "resend") && method === "POST") {
        const body = await readJsonBody(req);
        const turnId = typeof body.turnId === "string" ? body.turnId.trim() : "";
        const expectedLeafId =
          body.expectedLeafId === null
            ? null
            : typeof body.expectedLeafId === "string"
              ? body.expectedLeafId
              : undefined;
        const planFingerprint =
          typeof body.planFingerprint === "string" && body.planFingerprint.trim()
            ? body.planFingerprint.trim()
            : undefined;
        if (!turnId || expectedLeafId === undefined) {
          sendJson(res, 400, { error: "请提供要回退的目标轮次 ID 与预览叶节点指纹。" });
          return;
        }
        try {
          let result;
          if (subId === "resend") {
            const { message, entryId, mode } = body;
            if (typeof message !== "string" || !message.trim() || typeof entryId !== "string" || !entryId ||
                !expectedLeafId || (mode !== "conversation" && mode !== "both")) {
              sendJson(res, 400, { error: "请检查提问内容和回退范围。" });
              return;
            }
            result = await runtime.rewindAndResend({ turnId, entryId, message, mode, expectedLeafId, planFingerprint });
          } else {
            const mode = body.mode === "conversation" || body.mode === "both" ? body.mode : undefined;
            result = await runtime.executeAtomicCheckpointRevert({ turnId, expectedLeafId, planFingerprint, mode });
          }
          if (result.revertedPaths.length > 0) {
            this.fileIndex.invalidateAll();
            this.wsServer.broadcast({
              type: "git_status_updated",
              projectId: runtime.projectId,
              folderId: runtime.getEffectiveProject()?.defaultFolderId ?? ""
            });
          }
          sendJson(res, 200, result);
        } catch (err) {
          if (err instanceof TurnBusyError) {
            sendJson(res, 409, { error: err.message });
          } else if (err instanceof FileConflictError) {
            const blockers = (err as FileConflictError & { blockers?: unknown }).blockers;
            sendJson(res, 409, { error: err.message, ...(blockers ? { blockers } : {}) });
          } else if (err instanceof ForbiddenPathError) {
            sendJson(res, 403, { error: err.message });
          } else {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "联合 Checkpoint 原子回退失败。" });
          }
        }
        return;
      }

      if (action === "tree" && !subId && method === "GET") {
        try {
          const tree = await runtime.getSessionTree();
          sendJson(res, 200, tree);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "读取会话分支树失败。" });
        }
        return;
      }

      if (action === "tree" && subId === "navigate" && method === "POST") {
        const body = await readJsonBody(req);
        const targetId = typeof body.targetId === "string" ? body.targetId.trim() : "";
        if (!targetId) {
          sendJson(res, 400, { error: "请提供目标分支节点 ID。" });
          return;
        }
        try {
          const result = await runtime.navigateTree({
            targetId,
            summarize: body.summarize === true,
            ...(typeof body.customInstructions === "string" ? { customInstructions: body.customInstructions } : {}),
            ...(typeof body.label === "string" ? { label: body.label } : {})
          });
          sendJson(res, 200, result);
        } catch (err) {
          if (err instanceof TurnBusyError) {
            sendJson(res, 409, { error: err.message });
          } else {
            sendJson(res, 400, { error: err instanceof Error ? err.message : "切换分支失败。" });
          }
        }
        return;
      }

      if (action === "queue" && subId === "reorder" && method === "POST") {
        const body = await readJsonBody(req);
        const orderedIds = Array.isArray(body.orderedIds)
          ? body.orderedIds.filter((item): item is string => typeof item === "string" && item.length > 0)
          : [];
        try {
          const queue = runtime.reorderFollowUps(orderedIds);
          sendJson(res, 200, { ok: true, queue });
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "调整排队顺序失败。" });
        }
        return;
      }

      if (action === "queue" && subId === "recall" && method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.id !== "string" || !body.id) {
          sendJson(res, 400, { error: "无效的追问。" });
          return;
        }
        try {
          const requestId = typeof body.requestId === "string" && /^[0-9a-f-]{36}$/i.test(body.requestId)
            ? body.requestId : undefined;
          sendJson(res, 200, runtime.recallFollowUp(body.id, requestId));
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "撤回排队消息失败。" });
        }
        return;
      }

      if (action === "queue" && subId === "promote" && method === "POST") {
        const body = await readJsonBody(req);
        const id = typeof body.id === "string" ? body.id : "";
        if (!id) {
          sendJson(res, 400, { error: "无效的追问。" });
          return;
        }
        try {
          await runtime.promoteFollowUp(id);
          sendJson(res, 200, { ok: true });
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "引导消息发送失败。" });
        }
        return;
      }

      if (action === "queue" && subId && method === "PUT") {
        const body = await readJsonBody(req);
        const message = typeof body.message === "string" ? body.message : "";
        try {
          const queue = runtime.updateFollowUp(subId, message);
          sendJson(res, 200, { ok: true, queue });
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "更新排队消息失败。" });
        }
        return;
      }

      if (action === "queue" && subId && method === "DELETE") {
        try {
          const queue = runtime.deleteFollowUp(subId);
          sendJson(res, 200, { ok: true, queue });
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "移除排队消息失败。" });
        }
        return;
      }

      if (action === "recover" && method === "POST") {
        const snapshot = await runtime.recover();
        sendJson(res, 200, { snapshot });
        return;
      }

      if (action === "tui-takeover" && method === "POST") {
        const body = await readJsonBody(req);
        const cols = typeof body.cols === "number" ? body.cols : undefined;
        const rows = typeof body.rows === "number" ? body.rows : undefined;
        try {
          const meta = await runtime.prepareTuiTakeover();
          try {
            const terminal = this.terminals.openPiTuiTerminal({
              projectId: runtime.projectId,
              sessionKey: runtime.sessionKey,
              cwd: meta.cwd,
              piBin: this.options.piBin,
              sessionFile: meta.sessionFile,
              sessionId: meta.sessionId,
              sessionDir: meta.sessionDir,
              agentDir: meta.agentDir,
              offline: meta.offline,
              approveMode: meta.approveMode,
              cols,
              rows,
              onExit: () => {
                void runtime.resumeFromTui().catch(() => {});
              }
            });
            const snapshot = runtime.attachTuiTerminal(terminal.terminalId);
            sendJson(res, 200, { terminal, snapshot });
          } catch (err) {
            await runtime.resumeFromTui().catch(() => {});
            throw err;
          }
        } catch (err) {
          sendJson(res, 409, { error: err instanceof Error ? err.message : "切换 Pi TUI 失败" });
        }
        return;
      }

      if (action === "tui-return" && method === "POST") {
        const activeTermId = runtime.currentTuiTerminalId;
        if (activeTermId && activeTermId !== "pending") {
          this.terminals.closeTerminal(activeTermId);
        }
        const snapshot = await runtime.resumeFromTui();
        sendJson(res, 200, { snapshot });
        return;
      }
    }

    if (path === "/api/attachments/preview-text" && method === "POST") {
      const body = await readJsonBody(req);
      const rawName = typeof body.fileName === "string" ? body.fileName.trim() : "";
      const content = typeof body.content === "string" ? body.content : "";
      if (!rawName) {
        sendJson(res, 400, { error: "请提供文本附件名称。" });
        return;
      }
      if (isBlockedExternalSecretFile(rawName) || isRedactedConfigFile(rawName) || isSensitiveAttachmentPath(rawName)) {
        sendJson(res, 403, {
          error: "出于安全保护，拒绝附加包含凭据、私钥或环境密钥的文件（如 .env、auth.json、models.json、mcp.json、私钥等）。"
        });
        return;
      }
      if (Buffer.byteLength(content, "utf8") > MAX_TEXT_ATTACHMENT_BYTES) {
        sendJson(res, 400, { error: "单个外部文本附件不能超过 128 KiB。" });
        return;
      }
      const checked = sanitizeTextAttachment(content);
      if (checked.isBinary) {
        sendJson(res, 400, { error: "检测到二进制内容，仅支持附加纯文本文件。" });
        return;
      }
      sendJson(res, 200, {
        fileName: basename(rawName.replace(/\\/g, "/")) || rawName,
        sanitized: checked.sanitized,
        redactedCount: checked.redactedCount,
        truncated: checked.truncated,
        charCount: checked.charCount
      });
      return;
    }

    if (path === "/api/terminals" && method === "GET") {
      const projectId = url.searchParams.get("projectId") || undefined;
      sendJson(res, 200, { terminals: this.terminals.listTerminals(projectId) });
      return;
    }

    if (path === "/api/terminals" && method === "POST") {
      const body = await readJsonBody(req);
      const projectId = typeof body.projectId === "string" ? body.projectId : "";
      const folderId = typeof body.folderId === "string" && body.folderId ? body.folderId : undefined;
      const cols = typeof body.cols === "number" ? body.cols : undefined;
      const rows = typeof body.rows === "number" ? body.rows : undefined;
      const forceNew = Boolean(body.forceNew);

      const folderRec = this.options.runtimes.getProjectFolder(projectId, folderId);
      if (!folderRec) {
        sendJson(res, 404, { error: "未找到指定的项目或工作目录" });
        return;
      }
      try {
        const terminal = this.terminals.openShellTerminal({
          projectId,
          cwd: folderRec.folder.path,
          cols,
          rows,
          forceNew
        });
        sendJson(res, 200, { terminal });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "创建终端失败" });
      }
      return;
    }

    const terminalDeleteMatch = /^\/api\/terminals\/([a-f0-9]+)$/.exec(path);
    if (terminalDeleteMatch && method === "DELETE") {
      const terminalId = terminalDeleteMatch[1]!;
      const ok = this.terminals.closeTerminal(terminalId);
      if (!ok) {
        sendJson(res, 404, { error: "终端不存在或已关闭" });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (
      await handleConfigRoute(
        {
          piBin: this.options.piBin,
          piVersion: this.options.piVersion,
          runtimes: this.options.runtimes,
          wsServer: this.wsServer,
          mcpAuthFlows: this.mcpAuthFlows,
          readJsonBody,
          sendJson,
          markInternalWrite: (resource) => {
            this.configWatcher.markInternalWrite(resource);
          },
          nextConfigRevision: () => ++this.configRevision
        },
        req,
        res,
        url,
        path,
        method
      )
    ) {
      return;
    }

    sendJson(res, 404, { error: "API route not found" });
  }

  private serveStatic(req: IncomingMessage, res: ServerResponse, reqPath: string, method: string): void {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const relPath = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const safeNorm = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
    let filePath = resolve(this.webDistDir, safeNorm);

    if (!filePath.startsWith(resolve(this.webDistDir))) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }

    const isHashedAsset = /^\/assets\/.+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i.test(reqPath);
    let cached = isHashedAsset ? this.staticAssetCache.get(filePath) : undefined;
    if (cached) {
      // Refresh LRU order on cache hit.
      this.staticAssetCache.delete(filePath);
      this.staticAssetCache.set(filePath, cached);
    }
    if (!cached) {
      let st;
      try {
        st = statSync(filePath);
      } catch {
        st = null;
      }
      if (!st || !st.isFile()) {
        // SPA fallback to index.html for unknown non-asset paths
        if (!extname(safeNorm)) {
          filePath = resolve(this.webDistDir, "index.html");
          try {
            st = statSync(filePath);
          } catch {
            st = null;
          }
        } else {
          // Purge any stale cache entry if the asset was removed from disk.
          const stale = this.staticAssetCache.get(filePath);
          if (stale) {
            this.staticAssetCacheBytes -= stale.raw.byteLength + (stale.gzip?.byteLength ?? 0);
            this.staticAssetCache.delete(filePath);
          }
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
      }

      if (!st || !st.isFile()) {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Pi Studio frontend build missing. Run `npm run build`.");
        return;
      }

      const prev = this.staticAssetCache.get(filePath);
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
        this.staticAssetCache.delete(filePath);
        this.staticAssetCache.set(filePath, prev);
        cached = prev;
      } else {
        const raw = readFileSync(filePath);
        const extForGz = extname(filePath).toLowerCase();
        const compressible =
          raw.byteLength >= 1024 &&
          (extForGz === ".js" ||
            extForGz === ".css" ||
            extForGz === ".html" ||
            extForGz === ".svg" ||
            extForGz === ".json" ||
            extForGz === ".txt" ||
            extForGz === ".map");
        const gzip = compressible ? gzipSync(raw, { level: 6 }) : undefined;
        cached = { mtimeMs: st.mtimeMs, size: st.size, raw, gzip };
        const entryBytes = raw.byteLength + (gzip?.byteLength ?? 0);
        if (entryBytes <= 4 * 1024 * 1024) {
          if (prev) {
            this.staticAssetCacheBytes -= prev.raw.byteLength + (prev.gzip?.byteLength ?? 0);
            this.staticAssetCache.delete(filePath);
          }
          while (
            this.staticAssetCache.size >= 64 ||
            this.staticAssetCacheBytes + entryBytes > 16 * 1024 * 1024
          ) {
            const oldestKey = this.staticAssetCache.keys().next().value;
            if (!oldestKey) break;
            const oldest = this.staticAssetCache.get(oldestKey)!;
            this.staticAssetCacheBytes -= oldest.raw.byteLength + (oldest.gzip?.byteLength ?? 0);
            this.staticAssetCache.delete(oldestKey);
          }
          this.staticAssetCache.set(filePath, cached);
          this.staticAssetCacheBytes += entryBytes;
        }
      }
    }

    const ext = extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const isHtml = ext === ".html";
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    const acceptsGzip = (() => {
      if (!acceptEncoding) return false;
      let explicitGzipQ: number | null = null;
      let wildcardQ: number | null = null;
      for (const rawPart of acceptEncoding.split(",")) {
        const part = rawPart.trim().toLowerCase();
        if (!part) continue;
        const [codingRaw, ...params] = part.split(";");
        const coding = (codingRaw || "").trim();
        let q = 1;
        for (const p of params) {
          const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
          if (m) {
            const parsed = Number(m[1]);
            q = Number.isFinite(parsed) ? parsed : 0;
          }
        }
        if (coding === "gzip" || coding === "x-gzip") explicitGzipQ = q;
        else if (coding === "*") wildcardQ = q;
      }
      if (explicitGzipQ !== null) return explicitGzipQ > 0;
      return wildcardQ !== null && wildcardQ > 0;
    })();
    const useGzip = Boolean(cached.gzip && acceptsGzip);
    const body = useGzip ? cached.gzip! : cached.raw;

    const headers: Record<string, string | number> = {
      "Content-Type": mime,
      "Content-Length": body.byteLength,
      "Content-Security-Policy": this.getCspHeader(),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": isHtml
        ? "no-store"
        : isHashedAsset
          ? "public, max-age=31536000, immutable"
          : "no-cache"
    };
    if (cached.gzip) {
      headers["Vary"] = "Accept-Encoding";
    }
    if (useGzip) {
      headers["Content-Encoding"] = "gzip";
    }

    res.writeHead(200, headers);
    if (method === "HEAD") {
      res.end();
    } else {
      res.end(body);
    }
  }

  private broadcastConfigUpdated(
    scope: ConfigScope,
    resource: string,
    source: "ui" | "external",
    reloaded: number,
    deferred: number
  ): void {
    this.wsServer.broadcast({
      type: "config_updated",
      scope,
      resource,
      reloaded,
      deferred,
      source,
      revision: ++this.configRevision
    });
  }

  private async handleExternalConfigChange(event: ConfigWatchEvent): Promise<void> {
    const { scope, resource } = event;
    if (resource === "models" || resource === "auth" || resource === "settings" || resource === "packages") {
      this.getProviderAuth().invalidateCache();
      this.invalidateProviderQuota();
      this.images.invalidateCache();
    }
    let reloaded = 0;
    let deferred = 0;
    if (
      resource === "models" ||
      resource === "settings" ||
      resource === "auth" ||
      resource === "mcp" ||
      resource === "packages" ||
      resource === "skills" ||
      resource === "prompts" ||
      resource === "agents" ||
      resource === "trust" ||
      resource === "context"
    ) {
      const stats = await this.options.runtimes.refreshAfterAuthOrModelsChange().catch(() => ({
        reloaded: 0,
        deferred: 0
      }));
      reloaded = stats.reloaded;
      deferred = stats.deferred;
    }
    this.broadcastConfigUpdated(scope, resource, "external", reloaded, deferred);
  }

  private issuePreviewToken(projectId: string, folderId: string): string {
    const now = Date.now();
    for (const [token, entry] of this.previewSessions) {
      if (entry.expiresAt <= now) {
        this.previewSessions.delete(token);
      } else if (entry.kind === "project" && entry.projectId === projectId && entry.folderId === folderId) {
        entry.expiresAt = now + PREVIEW_SESSION_TTL_MS;
        return token;
      }
    }
    while (this.previewSessions.size >= MAX_PREVIEW_SESSIONS) {
      const oldest = this.previewSessions.keys().next().value;
      if (!oldest) break;
      this.previewSessions.delete(oldest);
    }
    const token = crypto.randomBytes(32).toString("hex");
    this.previewSessions.set(token, { kind: "project", projectId, folderId, expiresAt: now + PREVIEW_SESSION_TTL_MS });
    return token;
  }

  private issueExternalPreviewToken(baseDir: string): string {
    const now = Date.now();
    for (const [token, entry] of this.previewSessions) {
      if (entry.expiresAt <= now) {
        this.previewSessions.delete(token);
      } else if (entry.kind === "external" && pathsEqual(entry.baseDir, baseDir)) {
        entry.expiresAt = now + PREVIEW_SESSION_TTL_MS;
        return token;
      }
    }
    while (this.previewSessions.size >= MAX_PREVIEW_SESSIONS) {
      const oldest = this.previewSessions.keys().next().value;
      if (!oldest) break;
      this.previewSessions.delete(oldest);
    }
    const token = crypto.randomBytes(32).toString("hex");
    this.previewSessions.set(token, { kind: "external", baseDir, expiresAt: now + PREVIEW_SESSION_TTL_MS });
    return token;
  }

  private handleProjectPreview(res: ServerResponse, reqPath: string, method: string): void {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const match = /^\/preview\/([a-f0-9]{64})\/(.+)$/.exec(reqPath);
    if (!match) {
      sendJson(res, 404, { error: "Preview not found" });
      return;
    }
    const token = match[1]!;
    const rawEncodedPath = match[2]!;
    const session = this.previewSessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
      this.previewSessions.delete(token);
      sendJson(res, 404, { error: "Preview session expired or not found" });
      return;
    }

    let relPath: string;
    try {
      relPath = rawEncodedPath
        .split("/")
        .map((seg) => decodeURIComponent(seg))
        .join("/");
    } catch {
      sendJson(res, 400, { error: "Invalid preview path" });
      return;
    }

    const baseDir = session.kind === "external"
      ? session.baseDir
      : this.options.runtimes.getProjectFolder(session.projectId, session.folderId)?.folder.path;
    if (!baseDir) {
      sendJson(res, 404, { error: "Preview folder not found" });
      return;
    }

    let asset: ReturnType<typeof resolveConfinedPath>;
    try {
      asset = resolveConfinedPath(baseDir, relPath);
    } catch (err) {
      if (err instanceof ForbiddenPathError) throw err;
      sendJson(res, 404, { error: err instanceof Error ? err.message : "File not found" });
      return;
    }
    const { rootReal, targetReal } = asset;
    if (!pathsEqual(rootReal, baseDir)) {
      throw new ForbiddenPathError("预览目录已改变");
    }
    assertPreviewAssetAllowed(rootReal, relPath, targetReal);

    const st = statSync(targetReal);
    if (!st.isFile()) {
      sendJson(res, 404, { error: "Not a regular file" });
      return;
    }
    if (st.size > MAX_PREVIEW_ASSET_BYTES) {
      sendJson(res, 413, { error: "Preview file too large" });
      return;
    }

    const ext = extname(targetReal).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const isDocument = ext === ".html" || ext === ".htm" || ext === ".svg";
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Content-Length": String(st.size),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
      // Allows relative modules/fetch from an opaque sandboxed origin without exposing credentials.
      "Access-Control-Allow-Origin": "*"
    };
    if (isDocument) {
      // Never grant allow-same-origin on untrusted workspace HTML so it cannot read Pi Studio cookies or CSRF state.
      headers["Content-Security-Policy"] =
        "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'";
      headers["X-Frame-Options"] = "SAMEORIGIN";
    }

    res.writeHead(200, headers);
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(readFileSync(targetReal));
  }
}
