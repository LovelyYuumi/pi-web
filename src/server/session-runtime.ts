import { filterModelsByEnabledPatterns, modelKey } from "../shared/model-scope.js";
import { redactExportSecrets } from "../shared/export-redact.js";
import { cacheRate, type ExecutionView, type TaskUsage } from "../shared/execution.js";
import { endpointStamp, type CacheHint, type Allocation, type CostDecision, type ExecutionPolicy, type Route } from "./execution-policy.js";
import { activeBranch } from "../shared/active-branch.js";
import type { RecordedEditTarget } from "./workspace-inspector.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import {
  parseAskQuestionProtocol,
  parseAskQuestionResponseValue
} from "../../extensions/ask-question.mjs";
import { AUTHORIZED_ROOTS_FILE, resolveToolPathArg, takeCheckBase } from "../../extensions/turn-file-tracker.mjs";
import { piAtLeast } from "../platform/index.js";
import { isPathInsideDir } from "../platform/paths.js";
import { workspacePathKey } from "../shared/workspace-path.js";
import { perfStart } from "./perf-log.js";
import {
  COMPACTION_TIMEOUT_MS,
  PiRpcProcess,
  RpcTimeoutError,
  type RpcExtensionUIRequestRecord
} from "../pi/rpc-process.js";
import { listAgentRoles } from "../pi/agents-store.js";
import { inspectProjectTrust, resolveAgentDir } from "../pi/discovery.js";
import {
  applyGlobalDefaultContextWindowToModels,
  readDefaultPermissionMode,
  readPiModelSettings
} from "../pi/settings-store.js";
import { GOAL_CONTINUE_CUSTOM_TYPE, GOAL_NOTICE_CUSTOM_TYPE, GOAL_STATUS_KEY, GOAL_RECOVERY_KEY, GOAL_REVIEW_TITLE, goalRecoveryPrompt } from "../../extensions/goal-mode.mjs";
import { REVIEW_STATUS_KEY } from "../../extensions/code-review.mjs";
import { AUTO_DECISION_STATUS_KEY, PERMISSION_COMMAND, PERMISSION_STATUS_KEY } from "../../extensions/permission-guard.mjs";
import { HOOK_STATUS_KEY } from "../../extensions/hooks-runtime.mjs";
import { LSP_BRIDGE_TITLE } from "../../extensions/lsp-tool.mjs";
import { CODEBASE_INTEL_BRIDGE_TITLE } from "../../extensions/codebase-intel.mjs";
import { TASK_BOARD_BRIDGE_TITLE } from "../../extensions/task-board.mjs";
import { BG_PROCESS_BRIDGE_TITLE } from "../../extensions/bg-process.mjs";
import { BROWSER_VERIFY_BRIDGE_TITLE } from "../../extensions/browser-verify.mjs";
import { OS_SANDBOX_BRIDGE_TITLE } from "../../extensions/os-sandbox.mjs";
import type { LspBridgeRequest, LspManager } from "./lsp-manager.js";
import { readCodebaseIntelSettings, type RepoMapIndexManager } from "./repo-map-index.js";
import type { TaskBoardStore } from "./task-board-store.js";
import type { BgProcessBridgeRequest, BgProcessManager } from "./bg-process-manager.js";
import type { OsSandboxBridgeRequest, OsSandboxManager } from "./os-sandbox.js";
import { runBrowserVerification, type BrowserVerifyRequest } from "./browser-verify.js";
import { PLAN_STATUS_KEY, planExecutionPrompt, type PlanModeState } from "../../extensions/plan-mode.mjs";
import { TREE_NAV_COMMAND, TREE_NAV_STATUS_KEY } from "../../extensions/session-tree.mjs";
import {
  CONTEXT_INSPECT_COMMAND,
  CONTEXT_INSPECT_STATUS_KEY,
  computeContextBreakdown
} from "../../extensions/context-inspect.mjs";
import {
  HANDOFF_COMMAND,
  HANDOFF_STATUS_KEY,
  buildFallbackHandoffBrief,
  deriveSuggestedTitle
} from "../../extensions/handoff.mjs";
import { REPLY_TIMING_ENTRY } from "../../extensions/reply-timing.mjs";
import { parseSubagentMessageProtocol, parseSubagentProtocol } from "../../extensions/multi-agent.mjs";
import { STAGE_SKILLS_COMMAND } from "../../extensions/multi-skill.mjs";
import { EXPORT_CUSTOM_TYPE } from "../../extensions/session-export.mjs";
import { supportsAcpSessionApproval, supportsPiToolGuard } from "../shared/provider-capabilities.js";
import { SubagentManager } from "./subagent-manager.js";
import {
  buildExportFilename,
  buildRawSessionMarkdown,
  saveExportMarkdownToWorkspace
} from "../pi/session-export.js";
import {
  EXPORT_COMMAND,
  GRILL_ME_COMMAND,
  GRILL_ME_IMAGE_PREFIX,
  IMAGE_COMMAND,
  extractLeadingPromptSkills,
  grillMeCommandPrompt,
  imageCommandPrompt,
  parseExportInvocation,
  parseGoalInvocation,
  parsePlanInvocation,
  reviewCommandPrompt,
  parseAgentInvocation,
  teamCommandPrompt,
  removePromptTokens
} from "../shared/prompt-invocations.js";
import { writeAtomicSecure } from "./state-files.js";
import {
  DEFER_HISTORY_AT,
  isSessionLoaded,
  sanitizeModelInfo,
  type ActiveSessionSummary,
  type ClearedSessionQueue,
  type ExtensionDialogRequest,
  type ExtensionDialogResponsePayload,
  type ExtensionNotification,
  type ExtensionWidget,
  type ImageContent,
  type ProjectTrustNotice,
  type RawPiModel,
  type RecalledFollowUp,
  type RegisteredProject,
  type SafeCommandInfo,
  type SafeModelInfo,
  type SafeSessionStats,
  type SessionContextBreakdown,
  type HandoffGenerateResponse,
  type SessionFileChangeSummary,
  type SessionPermissionMode,
  type SessionPermissionState,
  type SessionProcessState,
  type SessionQueueState,
  type SessionSnapshot,
  type SessionTreeNodeView,
  type SessionTreeResponse,
  type SessionWorktreeContext,
  type CheckpointBlocker,
  type CheckpointPreviewResponse,
  type CheckpointRevertRequest,
  type CheckpointRevertResponse,
  type ResendRequest,
  type ResendResult,
  THINKING_LEVELS,
  type ThinkingLevel,
  type TreeNavigateRequest,
  type TreeNavigateResponse,
  type Turn,
  type TurnFileChangeSummary,
  type TurnFileDiffResponse,
  type TurnRevertResponse,
  type WsServerMessage
} from "../shared/types.js";
import { extractDisplayedUserText, extractImagesContent, extractTextContent, TurnAggregator } from "./turn-aggregator.js";
import { computeUnifiedDiff } from "./turn-diff.js";
import {
  isBlockedSecretFile,
  redactFileTextForBrowser,
  redactRawDiffForBrowser,
  TurnBusyError,
  TurnFileStore,
  type TurnRevertSelector
} from "./turn-file-store.js";
import { FileConflictError, ForbiddenPathError, recordedEditTarget } from "./workspace-inspector.js";
import { imageGenerationExtension } from "../pi/image-generation.js";
import { generateAutoSessionTitle, normalizeGeneratedSessionTitle } from "../pi/session-title.js";
import {
  classifyAcpPermissionDialog,
  isAcpProviderId,
  resolveAcpPermissionMode,
  writeAcpPermissions
} from "../../extensions/acp-permissions.mjs";

export interface SessionRuntimeOptions {
  execution?: ExecutionPolicy;
  sessionKey: string;
  projectId: string;
  cwd: string;
  projectName: string;
  piBin: string;
  piVersion?: string;
  sessionFile?: string;
  sessionDir?: string;
  agentDir?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  extraSystemPrompt?: string;
  trustNotice?: ProjectTrustNotice;
  getProject?: () => RegisteredProject | undefined;
  getWorktreeContext?: () => SessionWorktreeContext | undefined;
  getExternalTurnOverlap?: (windowStartMs: number, windowEndMs: number) => {
    claimedFileKeys: Set<string>;
    activePrimaryRoots: string[];
  };
  checkpointJournalDir?: string;
  memoryDir?: string;
  lspManager?: LspManager;
  repoMapIndex?: RepoMapIndexManager;
  taskBoards?: TaskBoardStore;
  bgProcesses?: BgProcessManager;
  osSandbox?: OsSandboxManager;
  verifyArtifactsDir?: string;
  subagentSessionsDir?: string;
  createSubagentWorktree?: (opts: { role: string; taskLabel: string }) => Promise<{ worktreeId: string; worktreePath: string; branch: string }>;
  getDaemonPort?: () => number | undefined;
}

const KNOWN_DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
const KNOWN_FIRE_AND_FORGET_METHODS = new Set(["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]);
const MAX_NOTIFICATIONS = 25;
const MAX_REQUEST_CACHE = 200;
const LOCAL_PERMISSION_COMMANDS = new Set([
  `/${PERMISSION_COMMAND}`,
  ...["status", "standard", "clear-rules", "ask-risky", "auto", "read-only"].map((arg) => `/${PERMISSION_COMMAND} ${arg}`)
]);
const LOCAL_PLAN_COMMANDS = new Set(["/plan stop", "/plan status", "/plan cancel", "/plan --cancel", "/plan exit"]);
const askQuestionExtension = fileURLToPath(new URL("../../extensions/ask-question.mjs", import.meta.url));
const codeReviewExtension = fileURLToPath(new URL("../../extensions/code-review.mjs", import.meta.url));
const goalModeExtension = fileURLToPath(new URL("../../extensions/goal-mode.mjs", import.meta.url));
const grillMeExtension = fileURLToPath(new URL("../../extensions/grill-me.mjs", import.meta.url));
const multiAgentExtension = fileURLToPath(new URL("../../extensions/multi-agent.mjs", import.meta.url));
const permissionGuardExtension = fileURLToPath(new URL("../../extensions/permission-guard.mjs", import.meta.url));
const planModeExtension = fileURLToPath(new URL("../../extensions/plan-mode.mjs", import.meta.url));
const todoStepsExtension = fileURLToPath(new URL("../../extensions/todo-steps.mjs", import.meta.url));
const sessionExportExtension = fileURLToPath(new URL("../../extensions/session-export.mjs", import.meta.url));
const sessionTreeExtension = fileURLToPath(new URL("../../extensions/session-tree.mjs", import.meta.url));
const projectSessionScopeExtension = fileURLToPath(new URL("../../extensions/project-session-scope.mjs", import.meta.url));
const turnFileTrackerExtension = fileURLToPath(new URL("../../extensions/turn-file-tracker.mjs", import.meta.url));
const replyTimingExtension = fileURLToPath(new URL("../../extensions/reply-timing.mjs", import.meta.url));
const contextWindowPolicyExtension = fileURLToPath(new URL("../../extensions/context-window-policy.mjs", import.meta.url));
const contextInspectExtension = fileURLToPath(new URL("../../extensions/context-inspect.mjs", import.meta.url));
const handoffExtension = fileURLToPath(new URL("../../extensions/handoff.mjs", import.meta.url));
const memoryExtension = fileURLToPath(new URL("../../extensions/memory.mjs", import.meta.url));
const multiSkillExtension = fileURLToPath(new URL("../../extensions/multi-skill.mjs", import.meta.url));
const lspToolExtension = fileURLToPath(new URL("../../extensions/lsp-tool.mjs", import.meta.url));
const codebaseIntelExtension = fileURLToPath(new URL("../../extensions/codebase-intel.mjs", import.meta.url));
const taskBoardExtension = fileURLToPath(new URL("../../extensions/task-board.mjs", import.meta.url));
const bgProcessExtension = fileURLToPath(new URL("../../extensions/bg-process.mjs", import.meta.url));
const browserVerifyExtension = fileURLToPath(new URL("../../extensions/browser-verify.mjs", import.meta.url));
const osSandboxExtension = fileURLToPath(new URL("../../extensions/os-sandbox.mjs", import.meta.url));

function isReplyTimingEntry(entry: Record<string, unknown> | undefined): boolean {
  return entry?.type === "custom" && entry.customType === REPLY_TIMING_ENTRY;
}

function replyTimingParents(entries: Array<Record<string, unknown>>): Map<string, string> {
  const parents = new Map<string, string>();
  for (const entry of entries) {
    if (isReplyTimingEntry(entry) && typeof entry.id === "string" && typeof entry.parentId === "string") {
      parents.set(entry.id, entry.parentId);
    }
  }
  return parents;
}

function visibleTreeId(id: string, timingParents: ReadonlyMap<string, string>): string {
  const seen = new Set<string>();
  while (!seen.has(id)) {
    const parent = timingParents.get(id);
    if (!parent) break;
    seen.add(id);
    id = parent;
  }
  return id;
}

function treeTargetWithReplyTiming(id: string, entries: Array<Record<string, unknown>>): string {
  // Move across metadata only, never across tool results, summaries or messages.
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (typeof entry?.id === "string" && entry.parentId === id && isReplyTimingEntry(entry)) return entry.id;
  }
  return id;
}
class WorkflowSteerNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowSteerNotAllowedError";
  }
}

interface PromptRequest {
  message: string;
  images?: ImageContent[];
  streamingBehavior?: "steer" | "followUp" | "interrupt";
  promotableFollowUp?: boolean;
  clientRequestId?: string;
}

class SteeringWindowClosed extends Error {
  constructor() {
    super("当前任务已结束，追问仍按原顺序发送。");
  }
}

export interface SessionRuntimeEvents {
  broadcast: [msg: WsServerMessage];
  activity: [sessionKey: string];
}

/**
 * Single-writer runtime controller for one active Pi session.
 * Maintains one `PiRpcProcess` and one `TurnAggregator`, allowing multiple browser tabs
 * to observe the exact same execution stream, refresh seamlessly, and recover after crashes.
 */
export class SessionRuntime extends EventEmitter<SessionRuntimeEvents> {
  readonly sessionKey: string;
  readonly projectId: string;
  readonly cwd: string;
  get projectName(): string {
    return this.getEffectiveProject()?.name ?? this.options.projectName;
  }
  private readonly options: SessionRuntimeOptions;
  private readonly literalToolPaths: boolean;
  private readonly codemodeSupported: boolean;
  private codemodePolicyMode?: string;

  private rpc: PiRpcProcess | null = null;
  private readonly aggregator: TurnAggregator;
  private readonly turnFiles: TurnFileStore;
  private readonly subagents: SubagentManager;
  private unsubscribeBgProcesses?: () => void;
  private browserVerifications: import("../shared/types.js").BrowserVerifySummary[] = [];
  private snapDir: string | undefined;
  private pendingFileFinalize: Promise<void> | null = null;
  private turnShellCommands = new Map<string, string[]>();
  private processState: SessionProcessState = "starting";
  private processError: string | undefined;

  private sessionId = "";
  private sessionFile: string | undefined;
  private sessionName: string | undefined;
  private model: SafeModelInfo | undefined;
  private availableModels: SafeModelInfo[] = [];
  private enabledModels: string[] = [];
  private thinkingLevel: ThinkingLevel = "off";
  private availableThinkingLevels: ThinkingLevel[] = ["off"];
  private commands: SafeCommandInfo[] = [];
  private stats: SafeSessionStats | undefined;

  private isStreaming = false;
  private isCompacting = false;
  private manualCompactInFlight = false;
  private pendingCompactionReload = false;
  private compactionReloadPromise: Promise<void> | null = null;
  private isRetrying = false;
  private nativeQueue: SessionQueueState = { steering: [], followUp: [] };
  // Keep unsent Web follow-ups here so an individual message can be promoted with its attachments.
  private followUps = new Map<string, PromptRequest & { failed?: boolean }>();
  private readonly followUpRecalls = new Map<string, { id: string; result: RecalledFollowUp; expiresAt: number }>();
  private followUpDelivery: Promise<{ disposition: string }> | null = null;
  private deliveringFollowUpId: string | null = null;
  private aborting = false;
  private pendingDialogs = new Map<string, ExtensionDialogRequest>();
  private activeSubagentReqIds = new Set<string>();
  private dialogTimers = new Map<string, NodeJS.Timeout>();
  private readonly acpSessionAutoApprove = new Set<string>();
  private extensionStatuses: Record<string, string> = {};
  private extensionWidgets = new Map<string, ExtensionWidget>();
  private notifications: ExtensionNotification[] = [];
  private activeLeafId: string | null = null;
  private diskTailEntryId: string | null = null;
  private treeBranchCount = 1;
  private treeNavInFlight = false;
  private treeNavWaiters = new Map<
    string,
    { resolve: (res: { leafId: string | null; cancelled: boolean; error?: string }) => void; timer: NodeJS.Timeout }
  >();
  private latestContextBreakdown: SessionContextBreakdown | null = null;
  private contextInspectWaiters = new Map<
    string,
    { resolve: (res: SessionContextBreakdown | null) => void; timer: NodeJS.Timeout }
  >();
  private handoffWaiters = new Map<
    string,
    {
      resolve: (res: {
        prompt?: string;
        suggestedTitle?: string;
        modelLabel?: string;
        usedFallback?: boolean;
        error?: string;
      }) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private permissionWaiters = new Set<{ resolve: () => void; timer: NodeJS.Timeout }>();
  private goalStatusWaiters = new Set<{ resolve: () => void; timer: NodeJS.Timeout }>();
  private defaultPermissionMode: SessionPermissionMode;
  private processPermissionMode: SessionPermissionMode;
  private draftPermissionOverride?: SessionPermissionMode;
  private defaultPermissionSync?: Promise<void>;
  private hasAcceptedFirstTurn = false;
  private readonly endpoints = new Map<string, string>();
  private modelLock?: string;
  private allocation?: Allocation;
  private lastUsage?: TaskUsage;
  private foldingMode?: string;
  private previousCache?: { turn: Turn; sessionId: string; scope: string; hint: CacheHint };
  private pendingCacheScope?: string;

  private preflighting = false;
  private readonly costDecisions = new Map<string, (approved: boolean) => void>();
  private autoTitleAttempted = false;
  private manualSessionNameSet = false;
  private autoTitleController: AbortController | null = null;
  private autoTitleTask?: Promise<void>;

  private requestDedupe = new Map<string, { disposition: string; turnId?: string }>();
  private inFlightRequests = new Map<string | symbol, Promise<{ disposition: string; deduplicated?: boolean }>>();
  private seq = 0;
  private pendingToolUpdateTurn: Turn | null = null;
  private pendingToolUpdateTimer: NodeJS.Timeout | null = null;
  private lastToolUpdateEmitAt = 0;
  private historyEpoch = crypto.randomUUID();
  private runEpoch = 0;
  private processEpoch = 0;
  private codexFastModels = new Set<string>();
  private codexFastId?: string;

  private get fastFile() {
    return join(this.ensureSnapDir(), "codex-fast-" + this.processEpoch);
  }

  private get codexFast(): boolean | null {
    if (this.model?.provider !== "openai-codex" || !this.codexFastModels.has(this.model.id)) return null;
    return this.codexFastId === this.model.id;
  }

  private clearCodexFast() {
    if (!this.codexFastId) return;
    writeAtomicSecure(this.fastFile, "");
    this.codexFastId = undefined;
  }

  setCodexFast(modelId: string, enabled: boolean) {
    if (!this.canMoveSession || this.preflighting || this.pendingConfigReload || this.hasStaleModelsSignature() ||
        !this.rpc?.isAlive || !this.model || this.model.id !== modelId || this.codexFast === null) {
      throw new Error("请在会话空闲时为当前 Codex 订阅模型设置 Fast。");
    }
    const policy = this.options.execution;
    const key = modelKey(this.model);
    if (enabled && policy?.enabled && (!policy.settings.pool.includes(key) || (this.modelLock && this.modelLock !== key))) {
      throw new Error("请先将当前模型加入授权池并检查会话锁定。");
    }
    if (enabled) {
      writeAtomicSecure(this.fastFile, modelId);
      this.codexFastId = modelId;
    } else this.clearCodexFast();
    this.emitWs({ type: "state_patch", sessionKey: this.sessionKey, seq: this.nextSeq(), patch: { codexFast: this.codexFast } });
    return this.codexFast;
  }
  private startPromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private subagentCleanup: Promise<void> | null = null;
  private disposed = false;
  private revertInFlight = false;
  private mutatingRpcCount = 0;
  private pendingReloadAfterIdle = false;
  private pendingConfigReload = false;
  private loadedConfigSig = "";
  private loadedModelsSig = "";
  private tuiTerminalId: string | undefined;
  lastActivityAt = Date.now();

  constructor(options: SessionRuntimeOptions) {
    super();
    this.sessionKey = options.sessionKey;
    this.projectId = options.projectId;
    this.cwd = options.cwd;
    this.literalToolPaths = piAtLeast(options.piVersion, 1, 11);
    this.codemodeSupported = piAtLeast(options.piVersion, 1, 10);
    this.aggregator = new TurnAggregator({
      literalPaths: this.literalToolPaths,
      resolveEditTarget: (path) => {
        try { return realpathSync.native(resolve(this.cwd, path)); } catch { return undefined; }
      }
    });
    this.turnFiles = new TurnFileStore({
      cwd: this.cwd,
      getProject: options.getProject
    });
    this.subagents = new SubagentManager();
    this.sessionFile = options.sessionFile;
    this.hasAcceptedFirstTurn = Boolean(options.sessionFile);
    this.options = options;
    this.defaultPermissionMode = readDefaultPermissionMode(options.agentDir);
    this.processPermissionMode = this.defaultPermissionMode;
    if (options.bgProcesses) {
      this.unsubscribeBgProcesses = options.bgProcesses.onChange((changedKey, processes) => {
        if (changedKey !== this.sessionKey || this.disposed) return;
        this.emitWs({
          type: "state_patch",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          patch: { bgProcesses: processes }
        });
      });
    }
  }

  get isBusy(): boolean {
    return (
      this.isExecuting ||
      this.revertInFlight ||
      this.treeNavInFlight ||
      this.treeNavWaiters.size > 0 ||
      this.followUps.size > 0 ||
      this.aborting
    );
  }

  getModelCatalog(): SafeModelInfo[] {
    return this.availableModels;
  }

  getEffectiveProject(): RegisteredProject | undefined {
    return this.options.getProject?.();
  }

  private get isExecuting(): boolean {
    return Boolean(this.tuiTerminalId || this.extensionStatuses["pi-studio-image"]) || this.isStreaming || this.aggregator.isImageCommandRunning
      || this.isCompacting || this.isRetrying || this.pendingDialogs.size > 0 || this.activeSubagentReqIds.size > 0 || this.subagentCleanup !== null;
  }

  get waitingInput(): boolean {
    return this.pendingDialogs.size > 0;
  }

  get canMoveSession(): boolean {
    return !this.isBusy && !this.mutatingRpcCount && !this.startPromise && !this.stopPromise && !this.inFlightRequests.size;
  }

  get isUnusedDraft(): boolean {
    return !this.options.sessionFile && !this.tuiTerminalId && !this.isBusy &&
      !this.inFlightRequests.size && !this.aggregator.hasTurns &&
      (this.processState === "ready" || this.processState === "reclaimed");
  }

  get currentSessionId(): string {
    return this.sessionId;
  }

  get currentSessionFile(): string | undefined {
    return this.sessionFile;
  }

  imageReferenceTurn(turnId: string) {
    const turn = this.aggregator.getTurnById(turnId);
    if (!turn || turn.status === "running" || turn.status === "waiting_input" || !this.sessionId) return;
    return { timestamp: turn.userMessage.timestamp, markdown: turn.assistantText };
  }

  get currentProcessState(): SessionProcessState {
    return this.processState;
  }

  get isActiveInWeb(): boolean {
    return this.processState !== "reclaimed" && (this.processState !== "stopped" || Boolean(this.tuiTerminalId));
  }

  get listStatus(): "idle" | "running" | "waiting_input" {
    if (this.waitingInput) return "waiting_input";
    return this.isExecuting || this.followUpDelivery ? "running" : "idle";
  }

  get libraryStatus() {
    return {
      isActiveInWeb: this.isActiveInWeb,
      isLoaded: isSessionLoaded(this.processState, this.tuiTerminalId),
      canUnload: this.processState === "ready" && !this.isBusy,
      activeStatus: this.listStatus
    };
  }

  touch(): void {
    this.lastActivityAt = Date.now();
    this.emit("activity", this.sessionKey);
  }

  async attachViewer(startReclaimed = true): Promise<void> {
    this.touch();
    if (!this.tuiTerminalId && (startReclaimed || this.processState !== "reclaimed")) await this.ensureStarted();
  }

  async ensureStarted(): Promise<void> {
    if (this.disposed) {
      throw new Error("会话已关闭");
    }
    if (this.tuiTerminalId) {
      throw new Error("当前会话正由工作台 Pi TUI 接管，请先归还 Web 控制权");
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    if (this.rpc?.isAlive && this.processState === "ready" && !this.stopPromise) return;
    return this.startPiProcess();
  }

  private startPiProcess(): Promise<void> {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.replacePiProcess().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async replacePiProcess(): Promise<void> {
    if (this.stopPromise) await this.stopPromise;
    if (this.disposed) throw new Error("会话已关闭");
    if (this.rpc?.isAlive) {
      await Promise.all([this.cancelPendingSubagentRequests(), this.rpc.shutdown(1500)]);
    } else if (this.subagentCleanup) {
      await this.subagentCleanup;
    }
    if (this.disposed) throw new Error("会话已关闭");
    await this.spawnAndSync();
  }

  private ensureSnapDir(): string {
    if (!this.snapDir) {
      this.snapDir = mkdtempSync(join(tmpdir(), "pi-studio-snap-"));
    }
    return this.snapDir;
  }

  private writeSubagentRoleSummary(snapDir: string): string {
    const filename = join(snapDir, "subagent-roles.json");
    const { activeRoles } = listAgentRoles(this.options.agentDir, this.cwd, this.options.approveMode);
    const summary = activeRoles.map(({ name, description, tools }) => ({ name, description, tools: tools.join(", ") }));
    writeAtomicSecure(filename, JSON.stringify(summary));
    return filename;
  }

  private clearSnapDirTransientFiles(): void {
    if (!this.snapDir || !existsSync(this.snapDir)) return;
    try {
      for (const name of readdirSync(this.snapDir)) {
        if (/^(check-call-|call-|git-pre-|acp-file-).*\.json$/.test(name)) {
          try { unlinkSync(join(this.snapDir, name)); } catch {}
        }
      }
    } catch {
      // Ignore snapDir cleanup failure
    }
  }

  /** Returns the currently pinned authorized workspace roots for this session. */
  getAuthorizedRootPaths(): string[] {
    const roots = this.turnFiles.getPinnedAuthorizedRootPaths();
    return roots.length > 0 ? roots : [this.cwd];
  }

  /** Synchronizes pinned authorized project roots to the extension snapshot directory. */
  syncAuthorizedRoots(): void {
    if (this.disposed || !this.snapDir) return;
    const roots = this.turnFiles.getPinnedAuthorizedRootPaths();
    try {
      writeAtomicSecure(
        join(this.snapDir, AUTHORIZED_ROOTS_FILE),
        JSON.stringify({ roots })
      );
    } catch {
      // Best-effort sync; server still enforces roots directly
    }
  }

  private async spawnAndSync(): Promise<void> {
    this.runEpoch++;
    this.processEpoch++;
    this.codexFastModels.clear();
    this.codexFastId = undefined;
    this.processState = "starting";
    this.processError = undefined;
    this.isStreaming = false;
    this.isCompacting = false;
    this.isRetrying = false;
    this.nativeQueue = { steering: [], followUp: [] };
    this.commands = [];
    delete this.extensionStatuses["pi-studio-image"];
    delete this.extensionStatuses[GOAL_STATUS_KEY];
    delete this.extensionStatuses[GOAL_RECOVERY_KEY];
    delete this.extensionStatuses[PERMISSION_STATUS_KEY];
    this.clearAllDialogs();
    this.defaultPermissionMode = readDefaultPermissionMode(this.options.agentDir);
    const draftMode = !this.options.sessionFile && (!this.sessionFile || !existsSync(this.sessionFile))
      ? this.draftPermissionOverride
      : undefined;
    this.processPermissionMode = draftMode ?? this.defaultPermissionMode;

    const snapDir = this.ensureSnapDir();
    this.foldingMode = undefined;
    this.codemodePolicyMode = undefined;
    this.syncContextPolicy();
    const subagentRolesFile = this.writeSubagentRoleSummary(snapDir);
    this.clearSnapDirTransientFiles();
    const pinnedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
    const authorizedRoots = pinnedRoots.length > 0 ? pinnedRoots : [this.cwd];
    this.syncAuthorizedRoots();
    const rpc = new PiRpcProcess({
      piBin: this.options.piBin,
      cwd: this.cwd,
      sessionFile: this.sessionFile,
      sessionDir: this.options.sessionDir,
      agentDir: this.options.agentDir,
      extraArgs: [
        ...(this.options.extraSystemPrompt ? ["--append-system-prompt", this.options.extraSystemPrompt] : []),
        "--extension",
        permissionGuardExtension,
        "--extension",
        fileURLToPath(new URL("../../extensions/hooks-bridge.mjs", import.meta.url)),
        "--extension",
        fileURLToPath(new URL("../../extensions/computer-use.mjs", import.meta.url)),
        "--extension",
        todoStepsExtension,
        "--extension",
        planModeExtension,
        "--extension",
        codeReviewExtension,
        "--extension",
        askQuestionExtension,
        "--extension",
        goalModeExtension,
        "--extension",
        grillMeExtension,
        "--extension",
        multiAgentExtension,
        "--extension",
        sessionExportExtension,
        "--extension",
        sessionTreeExtension,
        "--extension",
        projectSessionScopeExtension,
        "--extension",
        turnFileTrackerExtension,
        "--extension",
        replyTimingExtension,
        "--extension",
        contextWindowPolicyExtension,
        "--extension",
        fileURLToPath(new URL("../../extensions/codex-fast.mjs", import.meta.url)),
        "--extension",
        contextInspectExtension,
        "--extension",
        handoffExtension,
        "--extension",
        memoryExtension,
        "--extension",
        multiSkillExtension,
        ...(this.options.lspManager ? ["--extension", lspToolExtension] : []),
        ...(this.options.repoMapIndex ? ["--extension", codebaseIntelExtension] : []),
        ...(this.options.taskBoards ? ["--extension", taskBoardExtension] : []),
        ...(this.options.bgProcesses ? ["--extension", bgProcessExtension] : []),
        ...(this.options.osSandbox && process.platform !== "win32" ? ["--extension", osSandboxExtension] : []),
        "--extension",
        browserVerifyExtension,
        ...(!this.options.offline ? ["--extension", imageGenerationExtension] : [])
      ],
      extraEnv: {
        PI_STUDIO_CODEX_FAST_FILE: this.fastFile,
        PI_STUDIO_ASK_QUESTION: "1",
        PI_STUDIO_GOAL_REVIEW: "1",
        PI_STUDIO_SUBAGENT: "1",
        ...(this.options.lspManager ? { PI_STUDIO_LSP: "1" } : {}),
        ...(this.options.repoMapIndex ? { PI_STUDIO_CODEBASE_INTEL: "1" } : {}),
        ...(this.options.taskBoards ? { PI_STUDIO_TASK_BOARD: "1" } : {}),
        ...(this.options.bgProcesses ? { PI_STUDIO_BG_PROCESS: "1" } : {}),
        ...(this.options.osSandbox && process.platform !== "win32" ? { PI_STUDIO_OS_SANDBOX: "1" } : {}),
        PI_STUDIO_BROWSER_VERIFY: "1",
        PI_STUDIO_SUBAGENT_ROLES_FILE: subagentRolesFile,
        PI_STUDIO_PROJECT_ID: this.projectId,
        PI_STUDIO_NODE_BIN: process.execPath,
        PI_STUDIO_AGENT_DIR: resolveAgentDir(this.options.agentDir),
        PI_STUDIO_PLAN_TRUST: this.options.approveMode ?? inspectProjectTrust(this.cwd,this.options.agentDir).status,
        PI_STUDIO_INITIAL_PERMISSION_MODE: this.defaultPermissionMode,
        PI_STUDIO_DRAFT_PERMISSION_MODE: draftMode ?? "",
        PI_STUDIO_TURN_SNAPSHOT_DIR: snapDir,
        PI_STUDIO_LITERAL_TOOL_PATHS: this.literalToolPaths ? "1" : "0",
        PI_STUDIO_CODEMODE_POLICY: join(snapDir, "codemode-policy"),
        PI_STUDIO_LOG_FOLDING: join(snapDir,"fold-tool-logs"),
        PI_STUDIO_AUTHORIZED_ROOTS: JSON.stringify(authorizedRoots),
        PI_STUDIO_OFFLINE: this.options.offline ? "1" : "0",
        PI_STUDIO_RUN_EPOCH: String(this.processEpoch),
        ...(this.options.memoryDir ? { PI_STUDIO_MEMORY_DIR: this.options.memoryDir } : {})
      },
      offline: this.options.offline,
      approveMode: this.options.approveMode
    });

    this.rpc = rpc;
    rpc.on("event", (ev) => this.handlePiEvent(ev));
    rpc.on("extension_ui_request", (req) => this.handleExtensionUIRequest(req));
    rpc.on("error", (err) => {
      this.pushNotification(err.message, "error");
    });
    rpc.on("exit", ({ code, signal, expected, stderr }) => {
      if (this.rpc !== rpc) return;
      if (expected || this.disposed) {
        return;
      }
      this.handleUnexpectedExit(code, signal, stderr);
    });

    try {
      await rpc.start();
      await this.syncInitialState(rpc);
      if (this.disposed) throw new Error("会话已关闭");
      this.processState = "ready";
      this.touch();
      this.broadcastSnapshot();
    } catch (err) {
      if (this.disposed) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      this.processState = "crashed";
      this.processError = msg;
      this.isStreaming = false;
      this.isCompacting = false;
      this.isRetrying = false;
      this.clearAllDialogs();
      throw err;
    }
  }

  private async syncInitialState(rpc: PiRpcProcess): Promise<void> {
    const state = (await rpc.sendCommand<Record<string, unknown>>({ type: "get_state" })) || {};
    this.applyRpcState(state);

    const [modelsRes, levelsRes, commandsRes, messagesRes, entriesRes, statsRes] = await Promise.allSettled([
      rpc.sendCommand<{ models?: RawPiModel[] }>({ type: "get_available_models" }),
      rpc.sendCommand<{ levels?: ThinkingLevel[] }>({ type: "get_available_thinking_levels" }),
      rpc.sendCommand<{ commands?: Array<Record<string, unknown>> }>({ type: "get_commands" }),
      rpc.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }),
      rpc.sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" }),
      rpc.sendCommand<SafeSessionStats>({ type: "get_session_stats" })
    ]);

    if (modelsRes.status === "fulfilled" && Array.isArray(modelsRes.value?.models)) {
      this.endpoints.clear();
      for (const m of modelsRes.value.models) {
        if (m?.provider && m.id) this.endpoints.set(modelKey(m), endpointStamp(m));
      }
      const sanitized = modelsRes.value.models
        .map((m) => sanitizeModelInfo(m))
        .filter((m): m is SafeModelInfo => Boolean(m));
      for (const model of sanitized) {
        if (model.provider === "openai-codex" && this.codexFastModels.has(model.id)) model.supportsCodexFast = true;
      }
      this.availableModels = applyGlobalDefaultContextWindowToModels(sanitized, this.options.agentDir);
    }
    if (levelsRes.status === "fulfilled" && Array.isArray(levelsRes.value?.levels)) {
      this.availableThinkingLevels = levelsRes.value.levels;
    }
    if (commandsRes.status === "fulfilled" && Array.isArray(commandsRes.value?.commands)) {
      this.commands = commandsRes.value.commands
        .filter(
          (c) =>
            c.name !== "cancel-image" &&
            c.name !== TREE_NAV_COMMAND &&
            c.name !== CONTEXT_INSPECT_COMMAND &&
            c.name !== STAGE_SKILLS_COMMAND &&
            c.name !== HANDOFF_COMMAND
        )
        .map((c) => ({
          name: String(c.name || ""),
          description: typeof c.description === "string" ? c.description : undefined,
          source: (c.source === "prompt" || c.source === "skill" ? c.source : "extension") as SafeCommandInfo["source"],
          scope:
            c.sourceInfo && typeof c.sourceInfo === "object"
              ? String((c.sourceInfo as Record<string, unknown>).scope || "")
              : undefined
        }));
    }
    if (messagesRes.status === "fulfilled" && Array.isArray(messagesRes.value?.messages)) {
      this.aggregator.loadFromAgentMessages(messagesRes.value.messages);
      const rekeyed = this.turnFiles.rekeyTurns(this.aggregator.getTurns());
      this.aggregator.rehydrateFileChanges((turn) => rekeyed.get(turn.id));
    }
    if (entriesRes.status === "fulfilled" && entriesRes.value) {
      this.applyEntriesMeta(entriesRes.value.entries ?? [], entriesRes.value.leafId ?? null);
    }
    if (statsRes.status === "fulfilled" && statsRes.value) {
      this.stats = statsRes.value;
    }
    const modelSettings = readPiModelSettings(this.options.agentDir);
    this.enabledModels = modelSettings.enabledModels;
    // Pi CLI's findInitialModel prioritizes enabledModels[0] over defaultProvider/defaultModel.
    // For brand-new unused sessions, honor an explicit defaultProvider/defaultModel & defaultThinkingLevel.
    if (!this.options.sessionFile && !this.aggregator.hasTurns) {
      await this.applyConfiguredDefaultModelToRpc(rpc, modelSettings);
    }
    this.loadedModelsSig = this.computeDiskModelsSignature();
    this.loadedConfigSig = this.computeDiskConfigSignature();
    this.pendingConfigReload = false;
  }

  private async applyConfiguredDefaultModelToRpc(
    rpc: PiRpcProcess,
    modelSettings: ReturnType<typeof readPiModelSettings>
  ): Promise<boolean> {
    let changed = false;
    const targetProvider = modelSettings.defaultProvider?.trim();
    const targetModelId = modelSettings.defaultModel?.trim();
    if (targetProvider && targetModelId) {
      const sameModel =
        this.model?.provider?.toLowerCase() === targetProvider.toLowerCase() &&
        this.model?.id?.toLowerCase() === targetModelId.toLowerCase();
      const availableMatch = this.availableModels.find(
        (m) =>
          m.provider.toLowerCase() === targetProvider.toLowerCase() &&
          m.id.toLowerCase() === targetModelId.toLowerCase()
      );
      if (!sameModel && availableMatch && (supportsPiToolGuard(availableMatch.provider) || !this.isToolGuardEnforced())) {
        try {
          const raw = await rpc.sendCommand<RawPiModel>({
            type: "set_model",
            provider: availableMatch.provider,
            modelId: availableMatch.id
          });
          this.model = sanitizeModelInfo(raw) ?? availableMatch;
          const [levelsRes, stateRes] = await Promise.all([
            rpc.sendCommand<{ levels?: ThinkingLevel[] }>({ type: "get_available_thinking_levels" }).catch(() => null),
            rpc.sendCommand<Record<string, unknown>>({ type: "get_state" }).catch(() => null)
          ]);
          if (Array.isArray(levelsRes?.levels)) {
            this.availableThinkingLevels = levelsRes.levels;
          }
          if (stateRes) {
            if (stateRes.model && typeof stateRes.model === "object") {
              this.model = sanitizeModelInfo(stateRes.model as RawPiModel) ?? this.model;
            }
            if (typeof stateRes.thinkingLevel === "string") {
              this.thinkingLevel = stateRes.thinkingLevel as ThinkingLevel;
            }
          }
          changed = true;
        } catch {
          // Keep Pi's fallback model if the configured default is unavailable or unauthorized.
        }
      }
    }

    const targetThinking = modelSettings.defaultThinkingLevel;
    if (
      targetThinking &&
      this.thinkingLevel !== targetThinking &&
      (this.availableThinkingLevels.length === 0 || this.availableThinkingLevels.includes(targetThinking))
    ) {
      try {
        await rpc.sendCommand({ type: "set_thinking_level", level: targetThinking });
        this.thinkingLevel = targetThinking;
        changed = true;
      } catch {
        // Ignore if current model does not accept this thinking level.
      }
    }

    return changed;
  }

  /**
   * Synchronizes an unused draft runtime to the latest configured defaultModel / defaultThinkingLevel
   * without restarting the Pi subprocess.
   */
  async syncToConfiguredDefaultModel(): Promise<boolean> {
    if (!this.isUnusedDraft || this.processState !== "ready" || !this.rpc) {
      return false;
    }
    const modelSettings = readPiModelSettings(this.options.agentDir);
    this.enabledModels = modelSettings.enabledModels;
    const changed = await this.applyConfiguredDefaultModelToRpc(this.rpc, modelSettings);
    if (changed) {
      this.broadcastSnapshot();
    }
    return changed;
  }

  private computeDiskModelsSignature(): string {
    const agentDir = resolveAgentDir(this.options.agentDir);
    const paths = [
      join(agentDir, "models.json"),
      join(agentDir, "auth.json"),
      join(agentDir, "pi-studio", "context-window.json")
    ];
    return paths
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

  private computeDiskConfigSignature(): string {
    const agentDir = resolveAgentDir(this.options.agentDir);
    const paths = [
      join(agentDir, "models.json"),
      join(agentDir, "settings.json"),
      join(agentDir, "auth.json"),
      join(agentDir, "pi-studio", "context-window.json"),
      join(this.cwd, ".pi", "settings.json")
    ];
    return paths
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

  /**
   * True only when files that affect Pi's available model catalog or context windows changed
   * on disk. Generic settings.json edits (enabledModels, defaultModel, TUI options, etc.)
   * must not trigger a full Pi process restart just to read available models.
   */
  hasStaleModelsSignature(): boolean {
    return this.processState === "ready" && this.loadedModelsSig !== this.computeDiskModelsSignature();
  }

  hasStaleConfigSignature(): boolean {
    return (
      this.processState === "ready" &&
      (this.pendingConfigReload || this.loadedConfigSig !== this.computeDiskConfigSignature())
    );
  }

  get hasPendingConfigReload(): boolean {
    return this.pendingConfigReload;
  }

  private applyRpcState(state: Record<string, unknown>): void {
    if (typeof state.sessionId === "string") this.sessionId = state.sessionId;
    if (typeof state.sessionFile === "string") this.sessionFile = state.sessionFile;
    if (typeof state.sessionName === "string") this.sessionName = state.sessionName;
    if (state.model && typeof state.model === "object") {
      this.model = sanitizeModelInfo(state.model as RawPiModel);
    }
    if (this.codexFastId && !this.codexFast) this.clearCodexFast();
    if (typeof state.thinkingLevel === "string") {
      this.thinkingLevel = state.thinkingLevel as ThinkingLevel;
    }
    this.isStreaming = Boolean(state.isStreaming);
    this.isCompacting = Boolean(state.isCompacting);
  }

  private computeStatusLabel(): SessionSnapshot["statusLabel"] {
    if (this.processState === "crashed") return "已中断";
    if (this.pendingDialogs.size > 0) return "等待输入";
    if (this.isStreaming || this.isCompacting || this.isRetrying || this.extensionStatuses["pi-studio-image"]
      || this.aggregator.isImageCommandRunning) return "运行中";
    const status = this.aggregator.lastStatus;
    if (status === "interrupted") return "已中断";
    if (status === "error") return "出错";
    if (status === "completed") return "已完成";
    return "空闲";
  }

  getSummary(): ActiveSessionSummary {
    return {
      sessionKey: this.sessionKey,
      projectId: this.projectId,
      sessionId: this.sessionId || this.sessionKey,
      sessionFile: this.sessionFile,
      sessionName: this.sessionName,
      isBusy: this.isBusy,
      waitingInput: this.waitingInput,
      status:
        this.processState === "crashed"
          ? "crashed"
          : this.waitingInput
            ? "waiting_input"
            : this.isBusy
              ? "running"
              : "idle",
      lastActivityAt: this.lastActivityAt
    };
  }

  getSnapshot(): SessionSnapshot {
    const turns = this.aggregator.getTurns();
    const worktree = this.options.getWorktreeContext?.();
    return {
      sessionKey: this.sessionKey,
      projectId: this.projectId,
      cwd: this.cwd,
      projectName: this.projectName,
      sessionId: this.sessionId,
      sessionFile: this.sessionFile,
      sessionName: this.sessionName,
      processState: this.processState,
      processError: this.processError,
      model: this.model,
      codexFast: this.codexFast,
      availableModels: this.availableModels,
      enabledModels: [...this.enabledModels],
      thinkingLevel: this.thinkingLevel,
      availableThinkingLevels: this.availableThinkingLevels,
      commands: this.commands,
      isStreaming: this.isStreaming,
      isCompacting: this.isCompacting,
      isRetrying: this.isRetrying,
      statusLabel: this.computeStatusLabel(),
      turns,
      sessionFileChanges: this.computeSessionFileChanges(turns),
      queue: this.getQueue(),
      pendingDialogs: Array.from(this.pendingDialogs.values()),
      execution: this.executionView(),
      acpSessionAutoApprove: [...this.acpSessionAutoApprove],
      permission: this.getPermissionState(),
      extensionStatuses: { ...this.extensionStatuses },
      extensionWidgets: Array.from(this.extensionWidgets.values()),
      notifications: [...this.notifications],
      stats: this.stats,
      trustNotice: this.options.trustNotice,
      tuiTerminalId: this.tuiTerminalId,
      activeLeafId: this.activeLeafId,
      diskTailEntryId: this.diskTailEntryId,
      treeBranchCount: this.treeBranchCount,
      ...(worktree ? { worktree } : {}),
      ...(this.options.bgProcesses ? { bgProcesses: this.options.bgProcesses.list(this.sessionKey) } : {}),
      ...(this.options.osSandbox
        ? { osSandbox: this.options.osSandbox.getSessionState(this.sessionKey, this.getPermissionState().baseMode) }
        : {}),
      browserVerifications: this.collectBrowserVerifications(turns),
      historyVersion: this.historyEpoch + "." + this.seq,
      seq: this.seq
    };
  }

  private collectBrowserVerifications(turns: readonly Turn[]): import("../shared/types.js").BrowserVerifySummary[] {
    const byId = new Map<string, import("../shared/types.js").BrowserVerifySummary>();
    for (const turn of turns) {
      for (const tc of turn.toolCalls) {
        if (tc.browserVerify) byId.set(tc.browserVerify.id, tc.browserVerify);
      }
    }
    for (const live of this.browserVerifications) {
      byId.set(live.id, live);
    }
    return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt).slice(0, 12);
  }

  private applyEntriesMeta(entries: Array<Record<string, unknown>>, leafId: string | null, changed?: Set<Turn>): boolean {
    const safeEntries = Array.isArray(entries) ? entries : [];
    const safeLeaf = typeof leafId === "string" && leafId ? leafId : null;
    this.activeLeafId = safeLeaf;
    const last = safeEntries.length > 0 ? safeEntries[safeEntries.length - 1] : undefined;
    this.diskTailEntryId = last && typeof last.id === "string" ? last.id : null;

    if (safeEntries.length === 0) {
      this.treeBranchCount = 1;
    } else {
      const timingParents = replyTimingParents(safeEntries);
      const parentIds = new Set<string>();
      for (const e of safeEntries) {
        if (!isReplyTimingEntry(e) && typeof e?.parentId === "string" && e.parentId) {
          parentIds.add(visibleTreeId(e.parentId, timingParents));
        }
      }
      let leaves = 0;
      for (const e of safeEntries) {
        if (!isReplyTimingEntry(e) && typeof e?.id === "string" && e.id && !parentIds.has(e.id)) leaves++;
      }
      this.treeBranchCount = Math.max(1, leaves);
    }

    return this.aggregator.syncBranchEntries(safeEntries, safeLeaf, (data) => {
      const { absPath, toolName, kind } = data;
      if (typeof absPath !== "string" || !isAbsolute(absPath) || isBlockedSecretFile(absPath)) return;
      if ((toolName !== "write" && toolName !== "edit") || (kind !== "created" && kind !== "edited" && kind !== "deleted")) return;
      const target = this.turnFiles.confineAuthorizedPath(absPath);
      if (!target || isBlockedSecretFile(target.absPath)) return;
      const lines = typeof data.lines === "number" && Number.isSafeInteger(data.lines) && data.lines >= 0 ? data.lines : undefined;
      return {
        path: target.displayPath, folderId: target.folderId, relPath: target.relPath, kind, source: toolName,
        added: kind === "created" ? lines ?? 0 : 0, removed: kind === "deleted" ? lines ?? 0 : 0,
        isBinary: data.isBinary === true, tooLarge: data.tooLarge === true, statsUnavailable: lines === undefined,
        revertible: false
      };
    }, (entryId, usage) => this.options.execution?.receipt(this.sessionId, entryId, usage), changed);
  }

  getTurnUpdate(turnId: string, seq: number): Extract<WsServerMessage, { type: "turn_upsert" }> | undefined {
    const turn = this.aggregator.getTurnById(turnId);
    if (!turn) return undefined;
    return { type: "turn_upsert", sessionKey: this.sessionKey, seq, turn,
      ...(turn.fileChanges !== undefined ? { sessionFileChanges: this.computeSessionFileChanges() } : {}),
      statusLabel: this.computeStatusLabel(), isStreaming: this.isStreaming, isCompacting: this.isCompacting, isRetrying: this.isRetrying };
  }

  getFileEdits(turnId: string, absolutePath: string, target: RecordedEditTarget) {
    return this.aggregator.getFileEdits(turnId, absolutePath, this.cwd, target);
  }

  private formatExternalDisplayPath(rawPath: string): { key: string; displayPath: string } {
    const cleaned = resolveToolPathArg(rawPath, this.cwd, { preferLiteral: this.literalToolPaths }) || rawPath.trim();
    const absPath = resolve(this.cwd, cleaned);
    const normalizedSlashes = absPath.replaceAll("\\", "/");
    const home = homedir();
    let displayPath = normalizedSlashes;
    if (workspacePathKey(absPath) === workspacePathKey(home)) {
      displayPath = "~";
    } else if (isPathInsideDir(home, absPath)) {
      const homeSlashes = resolve(home).replaceAll("\\", "/").replace(/\/$/, "");
      displayPath = `~${normalizedSlashes.slice(homeSlashes.length)}`;
    }
    return {
      key: `external:${workspacePathKey(absPath)}`,
      displayPath
    };
  }

  private collectExternalWriteEditSummaries(turn: Turn): TurnFileChangeSummary[] {
    const byKey = new Map<string, TurnFileChangeSummary>();
    const visit = (call: {
      status: string;
      isError: boolean;
      toolName: string;
      filePath?: string;
      fileChange?: { groupPath?: string; lines?: { added: number; removed: number } };
    }) => {
      if (
        call.status !== "completed" ||
        call.isError ||
        (call.toolName !== "write" && call.toolName !== "edit") ||
        !call.filePath
      ) {
        return;
      }
      const rawRef = call.fileChange?.groupPath ?? call.filePath;
      if (this.turnFiles.confineAuthorizedPath(rawRef)) return;

      const { key, displayPath } = this.formatExternalDisplayPath(rawRef);
      let summary = byKey.get(key);
      if (!summary) {
        summary = {
          path: displayPath,
          kind: call.toolName === "write" ? "created" : "edited",
          source: call.toolName === "write" ? "write" : "edit",
          added: 0,
          removed: 0,
          revertible: false,
          reverted: false,
          external: true
        };
        byKey.set(key, summary);
      }

      if (call.fileChange?.lines) {
        if (call.toolName === "write") {
          summary.added = call.fileChange.lines.added;
          summary.removed = 0;
        } else {
          summary.added += call.fileChange.lines.added;
          summary.removed += call.fileChange.lines.removed;
        }
        summary.statsUnavailable = false;
      } else if (summary.added === 0 && summary.removed === 0) {
        summary.statsUnavailable = true;
      }
    };
    for (const call of turn.toolCalls) {
      visit(call);
      if (call.nestedCalls) {
        for (const nested of call.nestedCalls) visit(nested);
      }
    }
    return [...byKey.values()];
  }

  private mergeExternalSummaries(turn: Turn, inRootSummaries: TurnFileChangeSummary[]): TurnFileChangeSummary[] {
    const external = this.collectExternalWriteEditSummaries(turn);
    return external.length > 0 ? [...inRootSummaries, ...external] : inRootSummaries;
  }

  /**
   * Computes net per-file changes across the current session, merging live snapshot-backed
   * turns with historical JSONL turns loaded prior to this daemon process and out-of-root
   * summary-only write/edit calls.
   */
  computeSessionFileChanges(turns = this.aggregator.getTurns()): SessionFileChangeSummary[] {
    const orderedIds = turns.map((t) => t.id);
    const liveList = this.turnFiles.getSessionFileSummaries(orderedIds);
    const liveByKey = new Map<string, SessionFileChangeSummary>();
    for (const item of liveList) {
      const target = this.turnFiles.confineAuthorizedPath(
        item.path,
        item.folderId && item.relPath ? { folderId: item.folderId, relPath: item.relPath } : undefined
      );
      if (target) liveByKey.set(target.canonicalKey, item);
    }

    interface HistAcc {
      orderIdx: number;
      summary: SessionFileChangeSummary;
      seenTurnIds: Set<string>;
    }
    const histByKey = new Map<string, HistAcc>();
    const extByKey = new Map<string, HistAcc>();

    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i]!;
      const extTurnItems = this.collectExternalWriteEditSummaries(turn);
      for (const extItem of extTurnItems) {
        const key = `external:${workspacePathKey(resolve(this.cwd, resolveToolPathArg(extItem.path, this.cwd, { preferLiteral: this.literalToolPaths }) || extItem.path))}`;
        let acc = extByKey.get(key);
        if (!acc) {
          acc = {
            orderIdx: i,
            seenTurnIds: new Set([turn.id]),
            summary: {
              ...extItem,
              latestTurnId: turn.id,
              turnCount: 1
            }
          };
          extByKey.set(key, acc);
        } else {
          acc.orderIdx = i;
          acc.summary.latestTurnId = turn.id;
          acc.seenTurnIds.add(turn.id);
          acc.summary.turnCount = acc.seenTurnIds.size;
          if (extItem.statsUnavailable && acc.summary.added === 0 && acc.summary.removed === 0) {
            acc.summary.statsUnavailable = true;
          } else if (!extItem.statsUnavailable) {
            if (extItem.source === "write" && extItem.kind === "created") {
              acc.summary.added = extItem.added;
              acc.summary.removed = 0;
            } else {
              acc.summary.added += extItem.added;
              acc.summary.removed += extItem.removed;
            }
            acc.summary.statsUnavailable = false;
          }
        }
      }

      if (turn.fileChanges !== undefined) {
        if (this.turnFiles.getTurnSummaries(turn.id) === undefined) {
          for (const item of turn.fileChanges) {
            if (item.external) continue;
            const target = this.turnFiles.confineAuthorizedPath(item.path,
              item.folderId && item.relPath ? { folderId: item.folderId, relPath: item.relPath } : undefined);
            if (!target) continue;
            const previous = histByKey.get(target.canonicalKey);
            const seenTurnIds = previous?.seenTurnIds ?? new Set<string>();
            seenTurnIds.add(turn.id);
            histByKey.set(target.canonicalKey, {
              orderIdx: i, seenTurnIds,
              summary: {
                ...item, latestTurnId: turn.id, turnCount: seenTurnIds.size,
                ...(previous ? { added: 0, removed: 0, statsUnavailable: true } : {})
              }
            });
          }
        }
        continue;
      }
      for (const call of turn.toolCalls) {
        if (!call.fileChange || !call.filePath || call.status !== "completed" || call.isError) continue;
        const target = this.turnFiles.confineAuthorizedPath(call.fileChange.groupPath ?? call.filePath);
        if (!target) continue;

        let acc = histByKey.get(target.canonicalKey);
        if (!acc) {
          acc = {
            orderIdx: i,
            seenTurnIds: new Set([turn.id]),
            summary: {
              path: target.displayPath,
              ...(target.folderId ? { folderId: target.folderId } : {}),
              ...(target.relPath ? { relPath: target.relPath } : {}),
              kind: call.toolName === "write" ? "created" : "edited",
              source: call.toolName === "write" ? "write" : "edit",
              added: 0,
              removed: 0,
              revertible: false,
              latestTurnId: turn.id,
              turnCount: 1
            }
          };
          histByKey.set(target.canonicalKey, acc);
        } else {
          acc.orderIdx = i;
          acc.summary.latestTurnId = turn.id;
          acc.seenTurnIds.add(turn.id);
          acc.summary.turnCount = acc.seenTurnIds.size;
        }

        if (call.fileChange.lines) {
          if (call.toolName === "write") {
            acc.summary.added = call.fileChange.lines.added;
            acc.summary.removed = 0;
          } else {
            acc.summary.added += call.fileChange.lines.added;
            acc.summary.removed += call.fileChange.lines.removed;
          }
        } else if (acc.summary.added === 0 && acc.summary.removed === 0) {
          acc.summary.statsUnavailable = true;
        }
      }
    }

    const merged: SessionFileChangeSummary[] =
      histByKey.size === 0
        ? liveList
        : liveList.map((liveItem) => {
            const target = this.turnFiles.confineAuthorizedPath(
              liveItem.path,
              liveItem.folderId && liveItem.relPath ? { folderId: liveItem.folderId, relPath: liveItem.relPath } : undefined
            );
            const hist = target ? histByKey.get(target.canonicalKey) : undefined;
            if (!hist) return liveItem;
            return {
              ...liveItem,
              kind: hist.summary.kind === "created" && liveItem.kind !== "deleted" ? "created" : liveItem.kind,
              added: 0,
              removed: 0,
              statsUnavailable: true,
              turnCount: liveItem.turnCount + hist.summary.turnCount
            };
          });

    const histOnly = [...histByKey.entries()]
      .filter(([key]) => !liveByKey.has(key))
      .map(([, acc]) => acc)
      .sort((a, b) => b.orderIdx - a.orderIdx || a.summary.path.localeCompare(b.summary.path))
      .map((acc) => acc.summary);

    const extList = [...extByKey.values()]
      .sort((a, b) => b.orderIdx - a.orderIdx || a.summary.path.localeCompare(b.summary.path))
      .map((acc) => acc.summary);

    return [...merged, ...histOnly, ...extList];
  }

  async getSessionFileDiff(
    rawPath: string,
    hint?: { folderId?: string; relPath?: string },
    options?: { fullContext?: boolean }
  ): Promise<TurnFileDiffResponse | null> {
    if (this.pendingFileFinalize) {
      await this.pendingFileFinalize;
    }
    const turns = this.aggregator.getTurns();
    const orderedIds = turns.map((t) => t.id);
    const target = this.turnFiles.confineAuthorizedPath(rawPath, hint);
    if (!target) {
      throw new ForbiddenPathError("拒绝访问：文件路径超出当前授权项目目录");
    }
    if (isBlockedSecretFile(target.absPath)) {
      throw new ForbiddenPathError("拒绝访问：禁止查看认证凭据文件 auth.json / mcp-auth.json 差异");
    }

    const live = await this.turnFiles.getSessionFileDiff(orderedIds, rawPath, hint, options);
    if (live) {
      const hasHistoricalBeforeLive = turns.some((turn) => {
        if (turn.fileChanges !== undefined) return false;
        return turn.toolCalls.some((call) => {
          if (!call.fileChange || !call.filePath || call.status !== "completed" || call.isError) return false;
          const resolved = this.turnFiles.confineAuthorizedPath(call.fileChange.groupPath ?? call.filePath);
          return resolved?.canonicalKey === target.canonicalKey;
        });
      });
      if (hasHistoricalBeforeLive) {
        const prefix = "该文件在更早的历史会话中也曾被修改；当前仅展示本次服务启动后的净差异。";
        return {
          ...live,
          note: live.note ? `${prefix} ${live.note}` : prefix
        };
      }
      return live;
    }

    for (let i = turns.length - 1; i >= 0; i--) {
      const turn = turns[i]!;
      const hasMatch = turn.fileChanges?.some((item) => !item.external &&
        this.turnFiles.confineAuthorizedPath(item.path)?.canonicalKey === target.canonicalKey) || turn.toolCalls.some((call) => {
        if (!call.fileChange || !call.filePath || call.status !== "completed" || call.isError) return false;
        const resolved = this.turnFiles.confineAuthorizedPath(call.fileChange.groupPath ?? call.filePath);
        return resolved?.canonicalKey === target.canonicalKey;
      });
      if (hasMatch) {
        return this.getTurnFileDiff(turn.id, rawPath, hint, options);
      }
    }
    return null;
  }

  async getTurnFileDiff(
    turnId: string,
    rawPath: string,
    hint?: { folderId?: string; relPath?: string },
    options?: { fullContext?: boolean }
  ): Promise<TurnFileDiffResponse | null> {
    if (this.pendingFileFinalize) {
      await this.pendingFileFinalize;
    }
    const target = this.turnFiles.confineAuthorizedPath(rawPath, hint);
    if (!target) {
      throw new ForbiddenPathError("拒绝访问：文件路径超出当前授权项目目录");
    }
    if (isBlockedSecretFile(target.absPath)) {
      throw new ForbiddenPathError("拒绝访问：禁止查看认证凭据文件 auth.json / mcp-auth.json 差异");
    }

    const live = await this.turnFiles.getTurnFileDiff(turnId, rawPath, hint, options);
    if (live) return live;

    // Fallback for historical JSONL turns loaded without in-memory pre-snapshots.
    let verifiedTarget: RecordedEditTarget | undefined;
    if (target.relPath) {
      try {
        verifiedTarget = recordedEditTarget(target.folderRoot, target.relPath);
      } catch (err) {
        if (err instanceof ForbiddenPathError) throw err;
      }
    }
    const preview = this.aggregator.getHistoricalFilePreview(
      turnId, target.absPath, this.cwd, target.canonicalCwd, verifiedTarget
    );
    if (!preview) {
      const recorded = this.aggregator.getTurnById(turnId)?.fileChanges?.find((item) => !item.external &&
        this.turnFiles.confineAuthorizedPath(item.path)?.canonicalKey === target.canonicalKey);
      if (!recorded) return null;
      return {
        turnId, path: target.displayPath, folderId: recorded.folderId, relPath: recorded.relPath,
        kind: recorded.kind, source: recorded.source, added: recorded.added, removed: recorded.removed,
        isBinary: recorded.isBinary ?? false, tooLarge: recorded.tooLarge,
        isGitRepo: await this.turnFiles.checkFolderIsGitRepo(target.folderRoot), diff: "",
        revertible: false, reverted: recorded.reverted ?? false,
        note: "本轮仅保存了文件变更摘要，无法展示历史差异。"
      };
    }

    const isGitRepo = await this.turnFiles.checkFolderIsGitRepo(target.folderRoot);
    let diff = "";
    let added = preview.added;
    let removed = preview.removed;
    let tooLarge = false;
    let truncated = preview.truncated;

    const safeWriteContent = preview.writeContent !== undefined
      ? (redactFileTextForBrowser(target.absPath, preview.writeContent) ?? undefined)
      : undefined;
    const safeEditDiffs = preview.editDiffs.map((chunk) => redactRawDiffForBrowser(target.absPath, chunk));

    if (!preview.unverified) {
      if (safeWriteContent !== undefined && safeEditDiffs.length === 0) {
        const computed = computeUnifiedDiff({
          displayPath: target.displayPath,
          beforeText: null,
          afterText: safeWriteContent
        });
        diff = computed.diff;
        added = computed.added;
        removed = computed.removed;
        tooLarge = computed.tooLarge;
        truncated ||= computed.truncated;
      } else if (safeEditDiffs.length > 0 && safeWriteContent === undefined) {
        diff = safeEditDiffs.join("\n\n");
      } else if (safeWriteContent !== undefined && safeEditDiffs.length > 0) {
        const computed = computeUnifiedDiff({
          displayPath: target.displayPath,
          beforeText: null,
          afterText: safeWriteContent
        });
        diff = [computed.diff, ...safeEditDiffs].filter(Boolean).join("\n\n");
        added = computed.added + preview.added;
        removed = computed.removed + preview.removed;
        truncated ||= computed.truncated;
      }
    } else {
      diff = "";
    }

    const note = preview.unverified
      ? "无法验证历史记录与当前路径的对应关系，仅展示变更摘要。"
      : diff
        ? "该轮为服务重启前的历史记录，未保留改前快照；以下展示 Pi 会话记录中的写入/编辑内容（不支持自动撤销）。"
        : tooLarge
          ? "文件体积或变更规模超过单文件 Diff 上限（512 KB / 10,000 行），已跳过文本预览。"
          : "会话记录中没有可用的历史差异，仅展示变更摘要。";

    const fullContextUnavailable = safeEditDiffs.length > 0;
    return {
      turnId,
      path: target.displayPath,
      folderId: target.folderId,
      relPath: target.relPath,
      kind: preview.kind,
      source: preview.source,
      isGitRepo,
      isBinary: false,
      tooLarge,
      truncated,
      ...(fullContextUnavailable ? { fullContextUnavailable: true } : {}),
      diff,
      added,
      removed,
      revertible: false,
      reverted: false,
      note
    };
  }

  async revertTurnFiles(
    turnId: string,
    selector?: string | TurnRevertSelector,
    legacyHint?: { folderId?: string; relPath?: string },
    expectedEntryId?: string
  ): Promise<TurnRevertResponse> {
    this.touch();
    if (this.pendingFileFinalize) {
      await this.pendingFileFinalize;
    }
    const turn = this.aggregator.getTurnById(turnId);
    if (expectedEntryId && (turn?.assistantLeafEntryId ?? turn?.userEntryId) !== expectedEntryId) {
      throw new TurnBusyError("轮次已变化，请重新打开审查后再撤销。");
    }
    if (!turn) {
      return { turnId, revertedPaths: [], conflicts: [], outcomes: [], fileChanges: [] };
    }
    if (
      this.revertInFlight ||
      this.treeNavInFlight ||
      this.treeNavWaiters.size > 0 ||
      Boolean(this.tuiTerminalId) ||
      this.isBusy ||
      this.aggregator.hasActiveTurn() ||
      turn.status === "running" ||
      turn.status === "waiting_input"
    ) {
      throw new TurnBusyError("当前会话或轮次正在执行或处理写入操作，请稍候再撤销。");
    }
    this.revertInFlight = true;
    try {
      const res = this.turnFiles.revertTurnFiles(turnId, selector, legacyHint);
      if (res.revertedPaths.length > 0) {
        const mergedChanges = this.mergeExternalSummaries(turn, res.fileChanges);
        res.fileChanges = mergedChanges;
        const updated = this.aggregator.setTurnFileChanges(turnId, mergedChanges);
        const sessionFileChanges = this.computeSessionFileChanges();
        res.sessionFileChanges = sessionFileChanges;
        if (updated) {
          this.emitWs({
            type: "turn_upsert",
            sessionKey: this.sessionKey,
            seq: this.nextSeq(),
            turn: updated,
            sessionFileChanges,
            statusLabel: this.computeStatusLabel(),
            isStreaming: this.isStreaming,
            isCompacting: this.isCompacting,
            isRetrying: this.isRetrying
          });
        }
      }
      return res;
    } finally {
      this.revertInFlight = false;
    }
  }

  getToolOutputSlice(toolCallId: string, offset = 0, limit = 16 * 1024) {
    return this.aggregator.getToolOutputSlice(toolCallId, offset, limit);
  }

  private nextSeq(): number {
    return ++this.seq;
  }

  private clearPendingToolUpdate(): void {
    if (this.pendingToolUpdateTimer) {
      clearTimeout(this.pendingToolUpdateTimer);
      this.pendingToolUpdateTimer = null;
    }
    this.pendingToolUpdateTurn = null;
  }

  private flushPendingToolUpdate(): void {
    if (this.pendingToolUpdateTimer) {
      clearTimeout(this.pendingToolUpdateTimer);
      this.pendingToolUpdateTimer = null;
    }
    const turn = this.pendingToolUpdateTurn;
    this.pendingToolUpdateTurn = null;
    if (!turn || this.disposed) return;
    this.lastToolUpdateEmitAt = Date.now();
    this.emit("broadcast", {
      type: "turn_upsert",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      turn,
      ...(turn.fileChanges !== undefined ? { sessionFileChanges: this.computeSessionFileChanges() } : {}),
      statusLabel: this.computeStatusLabel(),
      isStreaming: this.isStreaming,
      isCompacting: this.isCompacting,
      isRetrying: this.isRetrying
    });
  }

  private scheduleToolUpdateBroadcast(turn: Turn): void {
    const TOOL_UPDATE_MIN_INTERVAL_MS = 90;
    const now = Date.now();
    if (!this.pendingToolUpdateTimer && now - this.lastToolUpdateEmitAt >= TOOL_UPDATE_MIN_INTERVAL_MS) {
      this.pendingToolUpdateTurn = turn;
      this.flushPendingToolUpdate();
      return;
    }
    this.pendingToolUpdateTurn = turn;
    if (!this.pendingToolUpdateTimer) {
      const waitMs = Math.max(16, TOOL_UPDATE_MIN_INTERVAL_MS - (now - this.lastToolUpdateEmitAt));
      this.pendingToolUpdateTimer = setTimeout(() => {
        this.flushPendingToolUpdate();
      }, waitMs);
      this.pendingToolUpdateTimer.unref?.();
    }
  }

  private emitWs(msg: WsServerMessage): void {
    if (this.pendingToolUpdateTurn) {
      if (msg.type === "snapshot" || (msg.type === "turn_upsert" && msg.turn.id === this.pendingToolUpdateTurn.id)) {
        this.clearPendingToolUpdate();
      } else if (msg.type !== "subagent_update") {
        this.flushPendingToolUpdate();
      }
    }
    // Subagent updates do not increment the session sequence.
    if (msg.type === "subagent_update") this.historyEpoch = crypto.randomUUID();
    this.emit("broadcast", msg);
  }

  private broadcastSnapshot(): void {
    this.historyEpoch = crypto.randomUUID();
    this.emitWs({
      type: "snapshot",
      sessionKey: this.sessionKey,
      snapshot: this.getSnapshot()
    });
  }

  private getQueue(): SessionQueueState {
    const pending = Array.from(this.followUps.entries());
    const failed = pending.filter(([, prompt]) => prompt.failed).map(([id]) => id);
    return {
      steering: [...this.nativeQueue.steering],
      followUp: [...this.nativeQueue.followUp, ...pending.map(([, prompt]) => prompt.message)],
      ...(pending.length > 0 && {
        followUpIds: [...this.nativeQueue.followUp.map(() => null), ...pending.map(([id]) => id)]
      }),
      ...(failed.length > 0 && { failedFollowUpIds: failed })
    };
  }

  private broadcastQueue(): void {
    this.emitWs({ type: "queue_update", sessionKey: this.sessionKey, seq: this.nextSeq(), queue: this.getQueue() });
  }

  private handlePiEvent(event: Record<string, unknown>): void {
    this.touch();
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "agent_start") {
      this.hasAcceptedFirstTurn = true;
      this.runEpoch++;
      this.isStreaming = true;
      this.isRetrying = false;
    } else if (type === "agent_end") {
      if (event.willRetry) {
        this.isRetrying = true;
      }
    } else if (type === "agent_settled") {
      this.isStreaming = false;
      this.isCompacting = false;
      this.isRetrying = false;
      void this.refreshStateAndStatsAfterSettle();
    } else if (type === "compaction_start") {
      this.previousCache = undefined;
      this.isCompacting = true;
    } else if (type === "compaction_end") {
      this.isCompacting = false;
      if (event.willRetry) {
        this.isRetrying = true;
      }
      if (!event.aborted && event.result) {
        if (this.manualCompactInFlight) {
          this.pendingCompactionReload = true;
        } else if (!event.willRetry && !this.isStreaming && this.rpc?.isAlive) {
          void this.reloadAfterCompactionAndBroadcast();
        }
      }
    } else if (type === "auto_retry_start") {
      this.isRetrying = true;
    } else if (type === "auto_retry_end") {
      if (event.success === false) {
        this.isRetrying = false;
      }
    } else if (type === "queue_update") {
      this.nativeQueue = {
        steering: Array.isArray(event.steering) ? event.steering.map(String) : [],
        followUp: Array.isArray(event.followUp) ? event.followUp.map(String) : []
      };
      this.broadcastQueue();
    } else if (type === "session_info_changed") {
      this.sessionName = typeof event.name === "string" && event.name.trim() ? event.name.trim() : undefined;
      this.emitWs({
        type: "state_patch",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        patch: { sessionName: this.sessionName }
      });
    } else if (type === "thinking_level_changed") {
      if (typeof event.level === "string") {
        if (this.thinkingLevel !== event.level) this.previousCache = undefined;
        this.thinkingLevel = event.level as ThinkingLevel;
        this.emitWs({
          type: "state_patch",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          patch: { thinkingLevel: this.thinkingLevel }
        });
      }
    } else if (type === "extension_error") {
      const errText = `扩展错误 (${String(event.event || "unknown")}): ${String(event.error || "未知错误")}`;
      this.pushNotification(errText, "error");
    }

    if (this.allocation && type === "message_end") {
      const message = event.message as { role?: string; usage?: import("../shared/types.js").UsageInfo };
      if (message?.role === "assistant") this.options.execution!.record(this.allocation, message.usage);
    }
    const res = this.aggregator.applyPiEvent(event, this.model);
    if (!res.updatedTurn && (type === "compaction_start" || type === "compaction_end")) {
      this.emitStatusPatch();
    }
    if (type === "agent_settled" && this.allocation) {
      if (res.updatedTurn) res.updatedTurn.taskUsage = { ...this.allocation.task };
      const last = res.updatedTurn;
      const endpoint = this.endpoints.get(this.allocation.task.model);
      this.previousCache = this.pendingCacheScope && this.pendingCacheScope === this.cacheScope() &&
        last?.status === "completed" && last.cacheUsage?.lastRead && endpoint &&
        !this.allocation.codexFast && !last.retryCount && !last.stats.toolErrorCount &&
        last.modelsUsed?.length === 1 && modelKey(last.modelsUsed[0]) === this.allocation.task.model
        ? { turn:last, sessionId:this.sessionId, scope:this.pendingCacheScope, hint:{ endpoint, read:last.cacheUsage.lastRead, rate:cacheRate(last.cacheUsage) ?? 0, observedAt:Date.now() } }
        : undefined;
      this.finishAllocation(res.updatedTurn?.status === "completed" && !res.updatedTurn.stats.toolErrorCount && !res.updatedTurn.retryCount && !res.updatedTurn.inputWaitMs
        ? res.updatedTurn.metrics : undefined);
      this.emitExecution();
    }
    if ((type === "tool_execution_start" || type === "tool_execution_end") && res.updatedTurn) {
      const toolName = typeof event.toolName === "string" ? event.toolName.toLowerCase() : "";
      if (toolName === "bash" || toolName === "powershell") {
        const argsObj = event.args && typeof event.args === "object" ? (event.args as Record<string, unknown>) : undefined;
        const cmd =
          typeof argsObj?.command === "string"
            ? argsObj.command
            : typeof argsObj?.script === "string"
              ? argsObj.script
              : "";
        if (type === "tool_execution_end" && this.snapDir && typeof event.toolCallId === "string") {
          const base = takeCheckBase(this.snapDir,this.processEpoch,event.toolCallId);
          const call = base && [...res.updatedTurn.toolCalls].reverse().find(c => c.toolCallId === event.toolCallId);
          if (call) call.checkBase = base;
        }
        const trimmed = cmd.trim().slice(0, 1024);
        if (trimmed) {
          const list = this.turnShellCommands.get(res.updatedTurn.id) ?? [];
          if (!list.includes(trimmed) && list.length < 64) {
            list.push(trimmed);
            this.turnShellCommands.set(res.updatedTurn.id, list);
            if (this.turnShellCommands.size > 32) {
              const oldest = this.turnShellCommands.keys().next().value;
              if (oldest) this.turnShellCommands.delete(oldest);
            }
          }
        }
      }
    }
    if (type === "tool_execution_end" && !event.isError && res.updatedTurn) {
      const toolName = typeof event.toolName === "string" ? event.toolName : "";
      if (toolName === "write" || toolName === "edit") {
        const toolCallId = String(event.toolCallId || "");
        const matchedCall = this.aggregator.findToolCall(res.updatedTurn, toolCallId);
        const argsObj = event.args && typeof event.args === "object" ? (event.args as Record<string, unknown>) : undefined;
        const rawPath = matchedCall?.filePath || (typeof argsObj?.path === "string" ? argsObj.path : "");
        const resultObj = event.result && typeof event.result === "object" ? (event.result as Record<string, unknown>) : undefined;
        const detailsObj = resultObj?.details && typeof resultObj.details === "object" ? (resultObj.details as Record<string, unknown>) : undefined;
        const fallbackDiff = typeof detailsObj?.diff === "string" ? detailsObj.diff : undefined;
        if (rawPath) {
          const absTarget = resolve(this.cwd, resolveToolPathArg(rawPath, this.cwd, { preferLiteral: this.literalToolPaths, toolName }) || rawPath);
          const agentDir = resolveAgentDir(this.options.agentDir);
          if (isPathInsideDir(agentDir, absTarget) || isPathInsideDir(join(this.cwd, ".pi"), absTarget)) {
            this.pendingReloadAfterIdle = true;
          }
          const allToolCallIds = res.updatedTurn.toolCalls.flatMap((c) => [
            c.toolCallId,
            ...(c.nestedCalls?.map((n) => n.toolCallId) ?? [])
          ]);
          const summaries = this.turnFiles.recordToolMutation({
            turnId: res.updatedTurn.id,
            startedAt: res.updatedTurn.userMessage.timestamp,
            snapDir: this.snapDir,
            runEpoch: this.processEpoch,
            toolCallId,
            toolName,
            filePath: rawPath,
            fallbackDiff,
            turnMeta: {
              userText: res.updatedTurn.userMessage.text,
              toolCallIds: allToolCallIds
            }
          });
          if (summaries) {
            this.aggregator.setTurnFileChanges(res.updatedTurn.id, this.mergeExternalSummaries(res.updatedTurn, summaries));
          } else {
            const externalSummaries = this.collectExternalWriteEditSummaries(res.updatedTurn);
            if (externalSummaries.length > 0) {
              const base = this.turnFiles.getTurnSummaries(res.updatedTurn.id) ?? [];
              this.aggregator.setTurnFileChanges(res.updatedTurn.id, [...base, ...externalSummaries]);
            }
          }
        }
      }
    }
    const finalizedCutoff = Date.now();
    if (res.finalizedTurn) {
      if (res.finalizedTurn.fileChanges === undefined) {
        this.aggregator.setTurnFileChanges(
          res.finalizedTurn.id,
          this.collectExternalWriteEditSummaries(res.finalizedTurn)
        );
      }
      this.emitWs({
        type: "turn_upsert",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turn: res.finalizedTurn,
        sessionFileChanges: this.computeSessionFileChanges(),
        statusLabel: this.computeStatusLabel(),
        isStreaming: this.isStreaming,
        isCompacting: this.isCompacting,
        isRetrying: this.isRetrying
      });
      this.trackTurnFileFinalize(res.finalizedTurn.id, res.finalizedTurn.userMessage.timestamp, finalizedCutoff, false);
    }
    if (type === "agent_settled" && res.updatedTurn && res.updatedTurn.fileChanges === undefined) {
      // Mark settled live turns with explicit `[]` (or external-only summaries) so zero-net-change
      // writes never resurrect legacy tool-call fallback entries in the UI.
      this.aggregator.setTurnFileChanges(
        res.updatedTurn.id,
        this.collectExternalWriteEditSummaries(res.updatedTurn)
      );
    }
    if (res.textDelta) {
      this.emitWs({
        type: "turn_delta",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turnId: res.textDelta.turnId,
        field: "assistantText",
        delta: res.textDelta.delta
      });
    } else if (res.thinkingDelta) {
      this.emitWs({ type: "thinking_delta", sessionKey: this.sessionKey, seq: this.nextSeq(), ...res.thinkingDelta });
    } else if (res.updatedTurn) {
      if (type === "tool_execution_update") {
        this.scheduleToolUpdateBroadcast(res.updatedTurn);
      } else {
        this.emitWs({
          type: "turn_upsert",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          turn: res.updatedTurn,
          ...(res.updatedTurn.fileChanges !== undefined ? { sessionFileChanges: this.computeSessionFileChanges() } : {}),
          statusLabel: this.computeStatusLabel(),
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying
        });
      }
    }
    const finished = res.updatedTurn;
    if (type === "agent_settled" && finished) {
      this.subagents.endTurn(this.sessionKey, finished.id);
      this.trackTurnFileFinalize(finished.id, finished.userMessage.timestamp, finalizedCutoff, !event.aborted);
    }
    if (
      finished &&
      !finished.exportMeta?.savedRelPath &&
      finished.status === "completed" &&
      finished.assistantText.trim() &&
      ((type === "agent_settled" && !event.aborted) || (type === "message_end" && finished.exportMeta?.mode === "raw"))
    ) {
      const parsedExport = parseExportInvocation(finished.userMessage.text);
      if (parsedExport?.save) {
        try {
          const filename =
            finished.exportMeta?.filename ||
            buildExportFilename(this.projectName, parsedExport.raw ? "raw" : "handoff");
          const saved = saveExportMarkdownToWorkspace(this.cwd, finished.assistantText, parsedExport.savePath, filename);
          finished.exportMeta = {
            mode: parsedExport.raw ? "raw" : (finished.exportMeta?.mode || "handoff"),
            filename,
            savedRelPath: saved.relPath
          };
          this.emitWs({
            type: "turn_upsert",
            sessionKey: this.sessionKey,
            seq: this.nextSeq(),
            turn: finished,
            statusLabel: this.computeStatusLabel(),
            isStreaming: this.isStreaming,
            isCompacting: this.isCompacting,
            isRetrying: this.isRetrying
          });
          this.pushNotification(`已导出并保存到 ${saved.relPath}`, "info");
        } catch (err) {
          this.pushNotification(err instanceof Error ? err.message : "自动保存导出文件失败", "warning");
        }
      }
    }
    if ((type === "agent_settled" || (type === "message_end" && finished?.userMessage.kind === "command"))
      && finished?.completedAt && (finished.status === "completed" || finished.status === "error" || finished.status === "interrupted")) {
      if (type === "message_end") void this.refreshStateAndStatsAfterSettle();
      this.emitWs({
        type: "task_finished", sessionKey: this.sessionKey, sessionId: this.sessionId, projectId: this.projectId,
        projectName: this.projectName, finishedAt: finished.completedAt, outcome: finished.status
      });
      if (type === "agent_settled" && finished.status === "completed") {
        this.maybeScheduleAutoSessionTitle(finished);
      }
    }
    if (type === "agent_settled" && !event.aborted && !finished) {
      this.dispatchNextFollowUp();
    }
  }

  hasActivityOverlapping(windowStartMs: number, windowEndMs: number): boolean {
    if (this.disposed) return false;
    const padStart = windowStartMs - 2_000;
    const padEnd = windowEndMs + 2_000;
    const turns = this.aggregator.getTurns();
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i]!;
      const tStart = t.userMessage.timestamp;
      const tEnd = t.completedAt ?? (this.isStreaming ? Math.max(Date.now(), tStart) : tStart);
      if (tEnd >= padStart && tStart <= padEnd) return true;
      if (tEnd < padStart) break;
    }
    return false;
  }

  getDirectClaimedFileKeys(windowStartMs: number, windowEndMs: number): Set<string> {
    if (this.disposed) return new Set();
    return this.turnFiles.getDirectMutatedCanonicalKeys(windowStartMs, windowEndMs, this.snapDir, this.processEpoch);
  }

  private trackTurnFileFinalize(
    turnId: string,
    startedAt: number,
    cutoffMs: number,
    dispatchFollowUpAfter: boolean
  ): void {
    const epoch = this.processEpoch;
    const turnSnapshot = this.aggregator.getTurnById(turnId);
    const turnMeta = turnSnapshot
      ? {
          userText: turnSnapshot.userMessage.text,
          toolCallIds: turnSnapshot.toolCalls.flatMap((c) => [
            c.toolCallId,
            ...(c.nestedCalls?.map((n) => n.toolCallId) ?? [])
          ])
        }
      : undefined;
    const capturedShell = this.turnShellCommands.get(turnId) ?? [];
    this.turnShellCommands.delete(turnId);
    const previewShell = turnSnapshot
      ? turnSnapshot.toolCalls
          .flatMap((c) => [
            ...(c.toolName === "bash" || c.toolName === "powershell" ? [c] : []),
            ...(c.nestedCalls?.filter((n) => n.toolName === "bash" || n.toolName === "powershell") ?? [])
          ])
          .map((c) => [c.argsPreview, c.filePath].filter(Boolean).join(" "))
          .filter(Boolean)
      : [];
    const bashCommands = Array.from(new Set([...capturedShell, ...previewShell]));
    const prev = this.pendingFileFinalize ?? Promise.resolve();
    const job = prev
      .catch(() => {})
      .then(async () => {
        const windowEnd = Number.isFinite(cutoffMs) && cutoffMs > 0 ? cutoffMs : Date.now();
        const overlap = this.options.getExternalTurnOverlap?.(startedAt, windowEnd);
        const summaries = await this.turnFiles.finalizeTurnFromSnapDir({
          turnId,
          startedAt,
          snapDir: this.snapDir,
          cutoffMs,
          runEpoch: epoch,
          turnMeta,
          externalOverlap: overlap
            ? { ...overlap, bashCommands }
            : bashCommands.length > 0
              ? { bashCommands }
              : undefined
        });
        if (!summaries || this.disposed) return;
        const latestTurn = this.aggregator.getTurnById(turnId);
        const merged = latestTurn ? this.mergeExternalSummaries(latestTurn, summaries) : summaries;
        const updated = this.aggregator.setTurnFileChanges(turnId, merged);
        if (updated) {
          this.emitWs({
            type: "turn_upsert",
            sessionKey: this.sessionKey,
            seq: this.nextSeq(),
            turn: updated,
            sessionFileChanges: this.computeSessionFileChanges(),
            statusLabel: this.computeStatusLabel(),
            isStreaming: this.isStreaming,
            isCompacting: this.isCompacting,
            isRetrying: this.isRetrying
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this.pendingFileFinalize === job) {
          this.pendingFileFinalize = null;
        }
        if (dispatchFollowUpAfter && !this.disposed) {
          this.dispatchNextFollowUp();
        }
      });
    this.pendingFileFinalize = job;
  }

  private async refreshStateAndStatsAfterSettle(): Promise<void> {
    if (!this.rpc?.isAlive) return;
    const epoch = this.runEpoch;
    const thinkingAtRequest = this.thinkingLevel;
    try {
      const [state, stats, entriesRes] = await Promise.all([
        this.rpc.sendCommand<Record<string, unknown>>({ type: "get_state" }),
        this.rpc.sendCommand<SafeSessionStats>({ type: "get_session_stats" }),
        this.rpc.sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" }).catch(() => null)
      ]);
      if (epoch !== this.runEpoch) return;
      // History can finish after a newer thinking-level acknowledgement.
      // An older snapshot must not restore the previous cache scope.
      if (state) this.applyRpcState(this.thinkingLevel === thinkingAtRequest
        ? state : { ...state, thinkingLevel: this.thinkingLevel });
      if (stats) this.stats = stats;
      const changed = new Set<Turn>();
      if (entriesRes) this.applyEntriesMeta(entriesRes.entries ?? [], entriesRes.leafId ?? null, changed);
      if (changed.size) {
        const turns = this.aggregator.getTurns();
        const last = this.aggregator.lastTurn;
        const latestOnly = turns.length >= DEFER_HISTORY_AT && changed.size === 1 && last && changed.has(last);
        this.emitWs({
          ...(latestOnly
            ? { type: "turn_upsert" as const, turn: turns.at(-1)! }
            : { type: "turns_sync" as const, turns }),
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          sessionFileChanges: this.computeSessionFileChanges(turns),
          statusLabel: this.computeStatusLabel(),
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying
        });
      }
      this.emitWs({
        type: "state_patch",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        patch: {
          sessionId: this.sessionId,
          sessionFile: this.sessionFile,
          sessionName: this.sessionName,
          model: this.model,
          codexFast: this.codexFast,
          thinkingLevel: this.thinkingLevel,
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying,
          statusLabel: this.computeStatusLabel(),
          stats: this.stats,
          activeLeafId: this.activeLeafId,
          diskTailEntryId: this.diskTailEntryId,
          treeBranchCount: this.treeBranchCount
        }
      });
      if (this.pendingReloadAfterIdle && !this.isBusy) {
        this.pendingReloadAfterIdle = false;
        await this.reloadForConfigChange();
      }
    } catch {
      // Ignore post-settle refresh failure if process just exited
    }
  }

  private goalReviewReply(raw:string) {
    const status = this.extensionStatuses[GOAL_STATUS_KEY];
    if (!status || raw.length > 96*1024) throw new Error("Invalid review request");
    const goal = JSON.parse(status);
    const request = JSON.parse(raw);
    if (!goal.active || request.startedAt !== goal.startedAt) throw new Error("Stale review request");
    if (request.action === "check_board") {
      const boardId = typeof request.boardId === "string" ? request.boardId.trim() : "";
      if (!boardId || goal.boardId !== boardId) throw new Error("Invalid board check request");
      if (!this.options.taskBoards) return { ok: true, boardId };
      const authorizedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
      const roots = authorizedRoots.length > 0 ? authorizedRoots : [this.cwd];
      return this.options.taskBoards.inspectGoalBoardGate(this.cwd, roots, boardId);
    }
    if (!goal.planRevision || request.revision !== goal.planRevision) throw new Error("Stale review request");
    const policy = this.options.execution;
    if (request.action === "repair") {
      return {stop:policy?.repairStopReason(this.allocation),
        limit:policy?.enabled && policy.settings.mode==="economy" ? 1 : 2};
    }
    const strings = (xs:unknown):xs is string[] =>
      Array.isArray(xs) && xs.length<=128 && xs.every(x=>typeof x==="string" && x.length<=1024);
    if (request.action !== "review" || !strings(request.calls) || !strings(request.paths)) {
      throw new Error("Invalid review scope");
    }
    // Resolve IDs against this branch only. An old fork's files are never a review source.
    const {turns,incomplete} = this.aggregator.goalMutationTurns(request.calls);
    return this.turnFiles.reviewGoal(turns,request.paths,incomplete || !!request.partial);
  }

  private handleExtensionUIRequest(req: RpcExtensionUIRequestRecord): void {
    this.touch();
    const method = req.method;

    if (KNOWN_DIALOG_METHODS.has(method)) {
      if (this.aborting) {
        this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: req.id, cancelled: true });
        return;
      }
      const now = Date.now();
      let dialog: ExtensionDialogRequest;
      if (method === "select") {
        dialog = {
          id: req.id,
          method: "select",
          title: String(req.title || "请选择"),
          options: Array.isArray(req.options) ? req.options.map(String) : [],
          timeout: typeof req.timeout === "number" ? req.timeout : undefined,
          createdAt: now
        };
      } else if (method === "confirm") {
        let goalReview: string[] | undefined;
        let goalReviewPath: string | undefined;
        if (req.title === GOAL_REVIEW_TITLE) {
          try {
            const payload = JSON.parse(String(req.message));
            const items = Array.isArray(payload) ? payload : payload?.items;
            if (Array.isArray(items) && items.length && items.every(item => typeof item === "string" && item.trim())) {
              goalReview = items;
              if (typeof payload.focusPath === "string") goalReviewPath = payload.focusPath;
            }
          } catch { /* Ordinary extension confirmations keep their original message. */ }
        }
        dialog = {
          id: req.id,
          method: "confirm",
          title: String(req.title || "请确认"),
          message: String(req.message || ""),
          ...(goalReview ? {goalReview,goalReviewPath} : {}),
          timeout: typeof req.timeout === "number" ? req.timeout : undefined,
          createdAt: now
        };
      } else if (method === "input") {
        if (req.title === "__PI_STUDIO_GOAL_REVIEW_V1__") {
          try {
            const result=this.goalReviewReply(String(req.placeholder));
            this.rpc?.sendExtensionUIResponse({type:"extension_ui_response",id:req.id,value:JSON.stringify(result)});
          } catch {
            this.rpc?.sendExtensionUIResponse({type:"extension_ui_response",id:req.id,cancelled:true});
          }
          return;
        }
        if (req.title === LSP_BRIDGE_TITLE) {
          this.handleLspBridgeRequest(req.id, typeof req.placeholder === "string" ? req.placeholder : "");
          return;
        }
        if (req.title === CODEBASE_INTEL_BRIDGE_TITLE) {
          this.handleCodebaseIntelBridgeRequest(req.id, typeof req.placeholder === "string" ? req.placeholder : "");
          return;
        }
        if (req.title === TASK_BOARD_BRIDGE_TITLE) {
          this.handleTaskBoardBridgeRequest(req.id, typeof req.placeholder === "string" ? req.placeholder : "");
          return;
        }
        if (req.title === BG_PROCESS_BRIDGE_TITLE) {
          this.handleBgProcessBridgeRequest(req.id, typeof req.placeholder === "string" ? req.placeholder : "");
          return;
        }
        if (req.title === BROWSER_VERIFY_BRIDGE_TITLE) {
          this.handleBrowserVerifyBridgeRequest(req.id, typeof req.placeholder === "string" ? req.placeholder : "");
          return;
        }
        if (req.title === OS_SANDBOX_BRIDGE_TITLE) {
          this.handleOsSandboxBridgeRequest(req.id, typeof req.placeholder === "string" ? req.placeholder : "");
          return;
        }
        const subagentPayload = parseSubagentProtocol(req.placeholder);
        if (subagentPayload) {
          this.handleSubagentDispatchRequest(req.id, subagentPayload.tasks);
          return;
        }
        const subagentMsgPayload = parseSubagentMessageProtocol(req.placeholder);
        if (subagentMsgPayload) {
          this.handleSubagentMessageRequest(req.id, subagentMsgPayload);
          return;
        }
        const askPayload = parseAskQuestionProtocol(req.placeholder);
        if (askPayload) {
          dialog = {
            id: req.id,
            method: "ask_question",
            title: askPayload.title,
            questions: askPayload.questions,
            timeout: typeof req.timeout === "number" ? req.timeout : undefined,
            createdAt: now
          };
        } else {
          dialog = {
            id: req.id,
            method: "input",
            title: String(req.title || "请输入"),
            placeholder: typeof req.placeholder === "string" ? req.placeholder : undefined,
            timeout: typeof req.timeout === "number" ? req.timeout : undefined,
            createdAt: now
          };
        }
      } else {
        dialog = {
          id: req.id,
          method: "editor",
          title: String(req.title || "编辑文本"),
          prefill: typeof req.prefill === "string" ? req.prefill : undefined,
          createdAt: now
        };
      }

      if (dialog.method === "confirm" && !dialog.goalReview) {
        const activeProvider = this.model?.provider?.trim().toLowerCase();
        if (activeProvider && isAcpProviderId(activeProvider)) {
          const classified = classifyAcpPermissionDialog(dialog, activeProvider);
          if (classified) {
            const blocked = this.isAcpApprovalBlocked();
            const automatic = !blocked && (this.acpSessionAutoApprove.has(activeProvider) ||
              resolveAcpPermissionMode(resolveAgentDir(this.options.agentDir), activeProvider) === "allow_all");
            if (blocked || automatic) {
              this.rpc?.sendExtensionUIResponse({
                type: "extension_ui_response",
                id: dialog.id,
                ...(blocked ? classified.denyResponse : classified.approveResponse)
              });
              return;
            }
            dialog.acpPermission = { provider: activeProvider };
          }
        }
      }

      this.pendingDialogs.set(dialog.id, dialog);
      const timeoutMs = "timeout" in dialog ? dialog.timeout : undefined;
      if (timeoutMs && timeoutMs > 0) {
        const timer = setTimeout(() => {
          this.pendingDialogs.delete(dialog.id);
          this.dialogTimers.delete(dialog.id);
          if (this.rpc?.isAlive) {
            this.rpc.sendExtensionUIResponse({
              type: "extension_ui_response",
              id: dialog.id,
              cancelled: true
            });
          }
          this.aggregator.markWaitingInput(this.pendingDialogs.size > 0);
          this.emitWs({
            type: "dialog_resolved",
            sessionKey: this.sessionKey,
            seq: this.nextSeq(),
            dialogId: dialog.id
          });
          this.emitStatusPatch();
        }, timeoutMs + 150);
        this.dialogTimers.set(dialog.id, timer);
      }

      const updatedTurn = this.aggregator.markWaitingInput(true, dialog.title);
      this.emitWs({
        type: "dialog_request",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        dialog
      });
      if (updatedTurn) {
        this.emitWs({
          type: "turn_upsert",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          turn: updatedTurn,
          statusLabel: this.computeStatusLabel(),
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying
        });
      } else {
        this.emitStatusPatch();
      }
      return;
    }

    if (KNOWN_FIRE_AND_FORGET_METHODS.has(method)) {
      if (method === "notify") {
        this.pushNotification(
          String(req.message || ""),
          req.notifyType === "warning" || req.notifyType === "error" ? req.notifyType : "info"
        );
      } else if (method === "setStatus") {
        const key = String(req.statusKey || "ext");
        if (key === "pi-studio-codex-fast") {
          try {
            const ids = JSON.parse(String(req.statusText));
            if (Array.isArray(ids)) this.codexFastModels = new Set(ids.filter(id => typeof id === "string" && /^gpt-[a-z0-9.-]{1,80}$/.test(id)));
          } catch { this.codexFastModels.clear(); }
          return;
        }
        if (key === TREE_NAV_STATUS_KEY && typeof req.statusText === "string" && req.statusText) {
          try {
            const parsed = JSON.parse(req.statusText) as { reqId?: string; leafId?: string | null; cancelled?: boolean; error?: string };
            if (parsed.reqId && this.treeNavWaiters.has(parsed.reqId)) {
              const waiter = this.treeNavWaiters.get(parsed.reqId)!;
              clearTimeout(waiter.timer);
              this.treeNavWaiters.delete(parsed.reqId);
              waiter.resolve({
                leafId: parsed.leafId ?? null,
                cancelled: Boolean(parsed.cancelled),
                error: parsed.error
              });
            }
          } catch {
            // ignore invalid bridge status
          }
          return;
        }
        if (key === CONTEXT_INSPECT_STATUS_KEY && typeof req.statusText === "string" && req.statusText) {
          try {
            const parsed = JSON.parse(req.statusText) as {
              reqId?: string;
              breakdown?: SessionContextBreakdown;
            };
            if (parsed.breakdown) {
              this.latestContextBreakdown = parsed.breakdown;
            }
            if (parsed.reqId && this.contextInspectWaiters.has(parsed.reqId)) {
              const waiter = this.contextInspectWaiters.get(parsed.reqId)!;
              clearTimeout(waiter.timer);
              this.contextInspectWaiters.delete(parsed.reqId);
              waiter.resolve(parsed.breakdown ?? null);
            }
          } catch {
            // ignore invalid bridge status
          }
          return;
        }
        if (key === HANDOFF_STATUS_KEY && typeof req.statusText === "string" && req.statusText) {
          try {
            const parsed = JSON.parse(req.statusText) as {
              reqId?: string;
              prompt?: string;
              suggestedTitle?: string;
              modelLabel?: string;
              usedFallback?: boolean;
              error?: string;
            };
            if (parsed.reqId && this.handoffWaiters.has(parsed.reqId)) {
              const waiter = this.handoffWaiters.get(parsed.reqId)!;
              clearTimeout(waiter.timer);
              this.handoffWaiters.delete(parsed.reqId);
              waiter.resolve(parsed);
            }
          } catch {
            // ignore invalid bridge status
          }
          return;
        }
        if (key === HOOK_STATUS_KEY && typeof req.statusText === "string" && req.statusText.length > 0) {
          try {
            const parsed = JSON.parse(req.statusText) as import("../shared/types.js").TurnHookEvent;
            if (parsed && typeof parsed.hookName === "string" && typeof parsed.event === "string") {
              const updatedTurn = this.aggregator.recordHookEvent(parsed);
              if (updatedTurn) {
                this.emitWs({
                  type: "turn_upsert",
                  sessionKey: this.sessionKey,
                  seq: this.nextSeq(),
                  turn: updatedTurn,
                  statusLabel: this.computeStatusLabel(),
                  isStreaming: this.isStreaming,
                  isCompacting: this.isCompacting,
                  isRetrying: this.isRetrying
                });
              }
            }
          } catch {
            // Ignore malformed hook event payload
          }
          return;
        }
        if (key === AUTO_DECISION_STATUS_KEY && typeof req.statusText === "string" && req.statusText.length > 0) {
          try {
            const parsed = JSON.parse(req.statusText) as {
              ts?: number;
              toolName?: string;
              decision?: "allow" | "deny";
              source?: string;
              model?: string;
              reason?: string;
            };
            if (parsed && (parsed.decision === "allow" || parsed.decision === "deny")) {
              const updatedTurn = this.aggregator.recordHookEvent({
                id: `auto-${parsed.ts ?? Date.now()}`,
                event: "PreToolUse",
                hookName: parsed.model ? `Auto Mode (${parsed.model})` : "Auto Mode",
                source: "global",
                outcome: parsed.decision === "allow" ? "allow" : "block",
                durationMs: 0,
                ...(parsed.toolName ? { toolName: parsed.toolName } : {}),
                ...(parsed.reason ? { message: parsed.reason } : {}),
                ts: parsed.ts ?? Date.now()
              });
              if (updatedTurn) {
                this.emitWs({
                  type: "turn_upsert",
                  sessionKey: this.sessionKey,
                  seq: this.nextSeq(),
                  turn: updatedTurn,
                  statusLabel: this.computeStatusLabel(),
                  isStreaming: this.isStreaming,
                  isCompacting: this.isCompacting,
                  isRetrying: this.isRetrying
                });
              }
            }
          } catch {
            // Ignore malformed auto-decision payload
          }
          return;
        }
        const planWasActive = key === PLAN_STATUS_KEY && this.isPlanModeActive();
        if (typeof req.statusText === "string" && req.statusText.length > 0) {
          this.extensionStatuses[key] = req.statusText;
        } else {
          delete this.extensionStatuses[key];
        }
        if (key === PERMISSION_STATUS_KEY) {
          const status = this.getReportedPermissionState();
          const mode = status?.baseMode;
          if (mode === "read-only" || mode === "ask-risky" || mode === "auto" || mode === "standard") {
            this.processPermissionMode = mode;
            if (!this.options.sessionFile && status && typeof status.explicitMode === "boolean") {
              this.draftPermissionOverride = status.explicitMode ? mode : undefined;
            }
          }
        }
        this.emitWs({
          type: "extension_ui",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          action: "setStatus",
          payload: { statusKey: key, statusText: req.statusText }
        });
        // Keep the raw status for consumers without a typed permission field. The
        // browser uses the server projection, which also includes the default and plan lock.
        if (key === PERMISSION_STATUS_KEY || (key === PLAN_STATUS_KEY && planWasActive !== this.isPlanModeActive())) {
          this.emitPermissionPatch();
        }
        if (key === PERMISSION_STATUS_KEY && this.permissionWaiters.size > 0) {
          for (const waiter of this.permissionWaiters) {
            clearTimeout(waiter.timer);
            waiter.resolve();
          }
          this.permissionWaiters.clear();
        }
        if ((key === GOAL_STATUS_KEY || key === GOAL_RECOVERY_KEY) && this.goalStatusWaiters.size > 0) {
          for (const waiter of this.goalStatusWaiters) {
            clearTimeout(waiter.timer);
            waiter.resolve();
          }
          this.goalStatusWaiters.clear();
        }
        if (key === "pi-studio-image") this.emitStatusPatch();
      } else if (method === "setWidget") {
        const key = String(req.widgetKey || "widget");
        if (Array.isArray(req.widgetLines)) {
          this.extensionWidgets.set(key, {
            widgetKey: key,
            widgetLines: req.widgetLines.map(String),
            widgetPlacement: req.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor"
          });
        } else {
          this.extensionWidgets.delete(key);
        }
        this.emitWs({
          type: "extension_ui",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          action: "setWidget",
          payload: {
            widgetKey: key,
            widgetLines: Array.isArray(req.widgetLines) ? req.widgetLines.map(String) : undefined,
            widgetPlacement: req.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor"
          }
        });
      } else if (method === "setTitle") {
        this.emitWs({
          type: "extension_ui",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          action: "setTitle",
          payload: { title: String(req.title || "") }
        });
      } else if (method === "set_editor_text") {
        this.emitWs({
          type: "extension_ui",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          action: "set_editor_text",
          payload: { text: String(req.text || "") }
        });
      }
      return;
    }

    // Unsupported custom/unknown dialog method: notify user clearly and cancel so Pi never hangs!
    if (req.id) {
      this.rpc?.sendExtensionUIResponse({
        type: "extension_ui_response",
        id: req.id,
        cancelled: true
      });
    }
    this.pushNotification(
      `扩展请求了网页端不支持的终端界面交互（${method}），已自动取消以避免会话阻塞。`,
      "warning"
    );
  }

  private pushNotification(message: string, notifyType: "info" | "warning" | "error"): void {
    const item: ExtensionNotification = {
      id: crypto.randomUUID(),
      message,
      notifyType,
      timestamp: Date.now()
    };
    this.notifications.push(item);
    if (this.notifications.length > MAX_NOTIFICATIONS) {
      this.notifications = this.notifications.slice(-MAX_NOTIFICATIONS);
    }
    this.emitWs({
      type: "extension_ui",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      action: "notify",
      payload: item as unknown as Record<string, unknown>
    });
  }

  private emitStatusPatch(): void {
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: {
        isStreaming: this.isStreaming,
        isCompacting: this.isCompacting,
        isRetrying: this.isRetrying,
        statusLabel: this.computeStatusLabel(),
        processState: this.processState,
        processError: this.processError
      }
    });
  }

  private handleUnexpectedExit(code: number | null, signal: NodeJS.Signals | null, stderr: string): void {
    this.processState = "crashed";
    const tail = stderr.trim().slice(-300);
    const msg = `Pi 子进程意外退出 (code=${code ?? "null"}${signal ? `, signal=${signal}` : ""})${tail ? `：${tail}` : ""}`;
    this.processError = msg;
    this.isStreaming = false;
    this.isCompacting = false;
    this.isRetrying = false;
    delete this.extensionStatuses["pi-studio-image"];
    this.clearAllDialogs();
    this.treeNavInFlight = false;
    for (const waiter of this.treeNavWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ leafId: null, cancelled: true, error: "Pi 子进程意外退出，分支切换已中止。" });
    }
    this.treeNavWaiters.clear();
    for (const waiter of this.contextInspectWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.contextInspectWaiters.clear();
    for (const waiter of this.handoffWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ error: "Pi 子进程意外退出，交接生成已中止。" });
    }
    this.handoffWaiters.clear();
    for (const waiter of this.permissionWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.permissionWaiters.clear();
    for (const waiter of this.goalStatusWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.goalStatusWaiters.clear();
    void this.cancelPendingSubagentRequests();

    const interruptedTurn = this.aggregator.markProcessCrashed(msg);
    if (interruptedTurn) {
      this.emitWs({
        type: "turn_upsert",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turn: interruptedTurn,
        statusLabel: "已中断",
        isStreaming: false,
        isCompacting: false,
        isRetrying: false
      });
    }
    this.emitWs({
      type: "process_crashed",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      message: msg,
      canRecover: true
    });
    this.emitStatusPatch();
    this.nativeQueue = { steering: [], followUp: [] };
    this.broadcastQueue();
  }

  executionView() {
    return this.options.execution?.view(this.modelLock, this.lastUsage);
  }

  private cacheScope() {
    return JSON.stringify([this.thinkingLevel, this.getPermissionState().effectiveReadOnly,
      this.isPlanModeActive(), Boolean(this.extensionStatuses[GOAL_STATUS_KEY]), this.foldingMode, this.codemodePolicyMode]);
  }

  private syncContextPolicy() {
    if (!this.snapDir) return;
    const settings = this.options.execution?.settings;
    const logs = settings?.foldToolLogs ?? true;
    const reads = settings?.reuseFileReads ?? true;
    const mode = reads ? (logs ? "both" : "reads") : (logs ? "1" : "0");
    if (mode !== this.foldingMode) {
      this.previousCache = undefined;
      const file = join(this.snapDir,"fold-tool-logs");
      try {
        writeAtomicSecure(file,mode);
        this.foldingMode = mode;
      } catch {
        // A missing switch leaves the model context untouched. Retry at the next sync.
        try { unlinkSync(file); } catch { /* Already unavailable. */ }
        this.foldingMode = undefined;
      }
    }
    const cmMode = this.codemodeSupported && (settings?.enableCodemode ?? true) ? "1" : "0";
    if (cmMode !== this.codemodePolicyMode) {
      const prevCmMode = this.codemodePolicyMode;
      this.previousCache = undefined;
      const cmFile = join(this.snapDir, "codemode-policy");
      try {
        writeAtomicSecure(cmFile, cmMode);
        this.codemodePolicyMode = cmMode;
        if (
          prevCmMode !== undefined &&
          this.processState === "ready" &&
          !this.isBusy &&
          this.rpc?.isAlive &&
          this.hasRegisteredExtensionCommand(PERMISSION_COMMAND)
        ) {
          void this.rpc.sendCommand({ type: "prompt", message: `/${PERMISSION_COMMAND} _sync-codemode` }).catch(() => {});
        }
      } catch {
        try { unlinkSync(cmFile); } catch { /* Already unavailable. */ }
        this.codemodePolicyMode = undefined;
      }
    }
  }

  emitExecution() {
    this.syncContextPolicy();
    if (this.modelLock && !this.options.execution?.settings.pool.includes(this.modelLock)) this.modelLock = undefined;
    if (this.codexFast && this.model && this.options.execution?.enabled) {
      const key = modelKey(this.model);
      if (!this.options.execution.settings.pool.includes(key) || (this.modelLock && this.modelLock !== key)) this.clearCodexFast();
    }
    this.emitWs({ type: "state_patch", sessionKey: this.sessionKey, seq: this.nextSeq(),
      patch: { execution: this.executionView(), codexFast: this.codexFast } });
  }

  configureExecution(settings: ExecutionView) {
    if (this.preflighting || this.isBusy || this.inFlightRequests.size || this.mutatingRpcCount) throw new Error("请在任务结束后更改执行策略。");
    if (!this.options.execution) throw new Error("执行策略不可用。");
    this.options.execution.update(settings, this.availableModels, this.endpoints);
    this.modelLock = settings.locked ?? undefined;
    this.syncContextPolicy();
  }

  private finishAllocation(timing?: import("../shared/types.js").TurnMetrics) {
    if (!this.allocation) return;
    this.options.execution?.release(this.allocation, timing);
    this.pendingCacheScope = undefined;
    this.allocation = undefined;
  }

  private confirmCost(route: Route, decision: CostDecision): Promise<boolean> {
    const id = "cost-" + crypto.randomUUID();
    const estimate = route.estimate === undefined ? "" : "预估 $" + route.estimate.toFixed(4) + "。";
    const reason = decision === "unknown" ? "费用未知，无法保证实际花费在预算内。" :
      decision === "budget" ? "预计超出已设预算。" : "尚未授权自动付费。";
    const dialog: ExtensionDialogRequest = {
      id, method: "confirm", title: "仅允许本次任务使用？", createdAt: Date.now(),
      executionCost: { model: modelKey(route.model), decision, estimate: route.estimate },
      message: modelKey(route.model) + " · " + estimate + reason + " 取消将保留草稿。"
    };
    return new Promise(resolve => {
      this.costDecisions.set(id, resolve);
      this.pendingDialogs.set(id, dialog);
      this.emitWs({ type: "dialog_request", sessionKey: this.sessionKey, seq: this.nextSeq(), dialog });
      this.emitStatusPatch();
    });
  }

  private async prepareExecution(params: PromptRequest, stablePrompt: boolean) {
    const policy = this.options.execution!;
    if (this.preflighting || this.allocation || this.mutatingRpcCount) throw new Error("正在处理另一个任务，请稍后重试。");
    this.preflighting = true;
    const rpc = this.rpc;
    const epoch = this.runEpoch;
    let reserved: Allocation | undefined;
    try {
      const scope = stablePrompt ? this.cacheScope() : undefined;
      const prior = this.previousCache;
      const route = policy.route({
        cache: prior && prior.scope === scope && prior.sessionId === this.sessionId && prior.turn === this.aggregator.lastTurn &&
          prior.turn.cacheUsage && !this.codexFast ? prior.hint : undefined,
        models: filterModelsByEnabledPatterns(this.availableModels, this.enabledModels),
        current: this.model, endpoints: this.endpoints,
        lock: this.codexFast && this.model ? modelKey(this.model) : this.modelLock,
        text: params.message, images: params.images?.length ?? 0,
        context: this.stats?.contextUsage?.tokens ?? (this.aggregator.hasTurns ? 4096 : 0),
        complex: params.message.length >= 600 || /(?:重构|迁移|多模块|refactor|architectur|migration|^\/(?:goal|plan|review|team)\b)/i.test(params.message)
      });
      // Standard token prices are not reliable for a priority request.
      if (this.codexFast) {
        route.codexFast = true;
        if (!route.subscription) route.estimate = undefined;
      }
      const decision = policy.decision(route);
      if (decision && !(await this.confirmCost(route, decision))) throw new Error("已取消本次调用，草稿已保留。");
      if (epoch !== this.runEpoch || rpc !== this.rpc || !rpc?.isAlive || this.aborting || this.disposed || this.pendingConfigReload || this.hasStaleModelsSignature()) {
        throw new Error("会话状态已更改，请重新发送。");
      }
      reserved = policy.reserve(route, decision);
      const { provider, id } = route.model;
      if (this.model?.provider !== provider || this.model.id !== id) await this.setModel(provider, id);
      const state = await rpc.sendCommand<{model?: RawPiModel; thinkingLevel?: ThinkingLevel}>({ type: "get_state" });
      if (!policy.valid(route) || this.pendingConfigReload || rpc !== this.rpc || epoch !== this.runEpoch ||
          !state?.model || !supportsPiToolGuard(state.model.provider, state.model.api) ||
          endpointStamp(state.model) !== this.endpoints.get(modelKey(route.model))) {
        throw new Error("实际模型与授权范围不一致，已停止发送。");
      }
      this.pendingCacheScope = scope;
      this.allocation = reserved;
      this.lastUsage = reserved.task;
      this.emitExecution();
    } catch (error) {
      if (reserved) policy.release(reserved);
      throw error;
    } finally {
      this.preflighting = false;
    }
  }

  private clearAllDialogs(): void {
    this.finishAllocation();
    for (const resolve of this.costDecisions.values()) resolve(false);
    this.costDecisions.clear();
    for (const timer of this.dialogTimers.values()) {
      clearTimeout(timer);
    }
    this.dialogTimers.clear();
    this.pendingDialogs.clear();
  }

  async sendPrompt(params: PromptRequest): Promise<{ disposition: string; deduplicated?: boolean }> {
    this.touch();
    if (params.clientRequestId && this.requestDedupe.has(params.clientRequestId)) {
      const prev = this.requestDedupe.get(params.clientRequestId)!;
      return { disposition: prev.disposition, deduplicated: true };
    }
    if (params.clientRequestId && this.inFlightRequests.has(params.clientRequestId)) {
      const existing = await this.inFlightRequests.get(params.clientRequestId)!;
      return { disposition: existing.disposition, deduplicated: true };
    }

    const key = params.clientRequestId || Symbol();
    const work = this.executeSendPrompt(params);
    this.inFlightRequests.set(key, work);
    try {
      return await work;
    } finally {
      this.inFlightRequests.delete(key);
    }
  }

  private rememberPrompt(id: string | undefined, disposition: string, turnId?: string): void {
    if (!id) return;
    this.requestDedupe.set(id, { disposition, turnId });
    if (this.requestDedupe.size > MAX_REQUEST_CACHE) {
      const firstKey = this.requestDedupe.keys().next().value;
      if (firstKey) this.requestDedupe.delete(firstKey);
    }
  }

  private async executeSendPrompt(
    params: PromptRequest,
    steerRun?: number,
    fromFollowUpQueue = false
  ): Promise<{ disposition: string }> {
    if (this.pendingConfigReload && this.processState === "ready" && !this.isBusy && !this.startPromise && !this.stopPromise) {
      await this.reloadForConfigChange({ allowDuringInFlight: true });
    }
    await this.ensureStarted();
    const rpc = this.rpc!;
    const { names: skillNames, tokens: skillTokens } = extractLeadingPromptSkills(params.message, (name) =>
      this.commands.some((command) => command.source === "skill" && command.name === `skill:${name}`)
    );
    const hasSkills = skillNames.length > 0;
    const cleanCommandText = hasSkills ? removePromptTokens(params.message, skillTokens).trim() : params.message;
    const description = imageCommandPrompt(cleanCommandText);
    const imageCommand = description !== undefined && !hasSkills;
    const grillMeDesc = !imageCommand ? grillMeCommandPrompt(cleanCommandText) : undefined;
    const grillMeCommand = grillMeDesc !== undefined;
    const goalInvocation = !imageCommand && !grillMeCommand ? parseGoalInvocation(cleanCommandText) : undefined;
    const goalStartCommand = Boolean(goalInvocation && goalInvocation.action === "start" && goalInvocation.objective);
    const planInvocation =
      !imageCommand && !grillMeCommand && !goalInvocation
        ? parsePlanInvocation(cleanCommandText)
        : undefined;
    const planStartCommand = Boolean(planInvocation && planInvocation.action === "start");
    const executingPlan = planInvocation?.action === "approve" && !planInvocation.noRun;
    const approvalPrompt = () => {
      if (planInvocation?.action !== "approve") return;
      const raw = this.extensionStatuses[PLAN_STATUS_KEY];
      const state = raw ? JSON.parse(raw) as PlanModeState : undefined;
      if (!state?.active || state.status !== "awaiting_approval" || !state.plan ||
          state.revision !== planInvocation.revision ||
          (state.leafId && state.leafId !== planInvocation.leafId) ||
          (state.sessionId && state.sessionId !== planInvocation.sessionId)) {
        throw new Error("方案版本已变更，请确认最新方案。");
      }
      return executingPlan ? planExecutionPrompt(state, planInvocation.goal, planInvocation.boardId) : undefined;
    };
    const reviewPrompt =
      !imageCommand && !grillMeCommand && !goalInvocation && !planInvocation
        ? reviewCommandPrompt(cleanCommandText)
        : undefined;
    const reviewCommandTrigger = reviewPrompt !== undefined;
    const exportInvocation = !imageCommand && !grillMeCommand && !goalInvocation && !planInvocation && !reviewCommandTrigger
      ? parseExportInvocation(cleanCommandText)
      : undefined;
    const exportHandoffCommand = Boolean(exportInvocation && !exportInvocation.raw);
    const agentInvocation =
      !imageCommand && !grillMeCommand && !goalInvocation && !planInvocation && !reviewCommandTrigger && !exportInvocation
        ? parseAgentInvocation(cleanCommandText)
        : undefined;
    const agentCommandTrigger = Boolean(agentInvocation && agentInvocation.role && agentInvocation.task);
    const teamPrompt =
      !imageCommand && !grillMeCommand && !goalInvocation && !planInvocation && !reviewCommandTrigger && !exportInvocation && !agentInvocation
        ? teamCommandPrompt(cleanCommandText)
        : undefined;
    const teamCommandTrigger = Boolean(teamPrompt);
    const hasWorkflowCmd =
      grillMeCommand || Boolean(goalInvocation) || Boolean(planInvocation) || reviewCommandTrigger || Boolean(exportInvocation) || Boolean(agentInvocation) || teamCommandTrigger;
    const isExtensionLlmTrigger =
      imageCommand || grillMeCommand || goalStartCommand || planStartCommand || reviewCommandTrigger || exportHandoffCommand || agentCommandTrigger || teamCommandTrigger;
    let msg = hasWorkflowCmd ? cleanCommandText : params.message;
    let displayMsg = params.message;
    if (hasSkills && !hasWorkflowCmd) {
      const args = description ?? cleanCommandText;
      if (description !== undefined && !args) throw new Error("图片描述须为 1–4000 个字符。");
      const skillArgs = description === undefined ? args : `${IMAGE_COMMAND} ${args}`;
      const skillPrefix = skillNames.map((name) => `/skill:${name}`).join(" ");
      msg = `${skillPrefix}${skillArgs ? ` ${skillArgs}` : ""}`;
      displayMsg = msg;
    } else if (imageCommand) {
      msg = description ? `${IMAGE_COMMAND} ${description}` : IMAGE_COMMAND;
      displayMsg = msg;
    } else if (grillMeCommand) {
      displayMsg = hasSkills
        ? params.message.trim()
        : grillMeDesc
          ? `${GRILL_ME_COMMAND} ${grillMeDesc}`
          : GRILL_ME_COMMAND;
      msg = params.images?.length
        ? `${GRILL_ME_IMAGE_PREFIX}${grillMeDesc ? ` ${grillMeDesc}` : ""}`
        : grillMeDesc
          ? `${GRILL_ME_COMMAND} ${grillMeDesc}`
          : GRILL_ME_COMMAND;
    }
    const isSlash =
      (!hasSkills || hasWorkflowCmd) &&
      !isExtensionLlmTrigger &&
      msg.trim().startsWith("/");
    if (this.isCompacting && !isSlash) {
      throw new TurnBusyError("正在压缩上下文，请等待压缩完成后再发送。");
    }
    if (this.extensionStatuses["pi-studio-image"] || this.aggregator.isImageCommandRunning) {
      throw new Error("请等当前图片生成结束。");
    }
    if (description !== undefined && !this.commands.some((command) => command.name === "generate-image")) {
      throw new Error("此会话未启用图片生成。");
    }
    if (imageCommand && params.images?.length) throw new Error("直接生图命令只接收文字描述。");
    if (imageCommand && this.isBusy) throw new Error("请等当前任务结束后再生成图片。");
    // Exempt only exact, registered commands on Pi's prompt route. Do not assume that
    // a string the Studio parser recognizes (or a text sent via steer) invokes the extension.
    const canInvokeLocalCommand = isSlash && steerRun === undefined && !params.images?.length;
    const isLocalPermissionCommand = () => canInvokeLocalCommand && LOCAL_PERMISSION_COMMANDS.has(msg) &&
      this.hasRegisteredExtensionCommand(PERMISSION_COMMAND);
    const isLocalPlanCommand = () => canInvokeLocalCommand && LOCAL_PLAN_COMMANDS.has(msg) &&
      this.hasRegisteredExtensionCommand("plan");
    const isLocalGoalEditCommand = () => canInvokeLocalCommand && goalInvocation?.action === "edit" &&
      this.hasRegisteredExtensionCommand("goal");
    const prepareDraftDefaultPermission = async () => {
      if (!this.isDraftBeforeFirstTurn || isLocalPermissionCommand()) return;
      if (this.defaultPermissionSync) await this.defaultPermissionSync.catch(() => {});
      if (this.draftDefaultNeedsSync()) await this.runDefaultPermissionSync().catch(() => {});
    };
    const assertDispatchAllowed = () => {
      if (this.isDraftBeforeFirstTurn && !isLocalPermissionCommand() &&
          (this.defaultPermissionSync || this.draftDefaultNeedsSync())) {
        throw new Error("会话默认权限同步失败，已阻止发送以避免按旧权限执行；请重试或手动切换权限模式。");
      }
      const provider = this.model?.provider;
      if (supportsPiToolGuard(provider)) return;
      if (planStartCommand) {
        throw new Error(
          `当前模型供应商「${provider}」使用独立工具通道，不支持 Pi 只读规划守卫；请切换原生 Pi 模型后再启用 /plan。`
        );
      }
      if (reviewCommandTrigger) {
        throw new Error(
          `当前模型供应商「${provider}」使用独立工具通道，不支持 Pi 只读审查守卫；请切换原生 Pi 模型后再运行 /review。`
        );
      }
      if (!isLocalPermissionCommand() && !isLocalPlanCommand() && this.isToolGuardEnforced()) {
        throw new Error(
          `当前模型供应商「${provider}」不支持 Pi 工具拦截守卫，禁止在只读/规划/高危确认模式下继续执行。请切回原生 Pi 模型、发送 /plan stop 或切换为 /permission standard。`
        );
      }
    };
    await prepareDraftDefaultPermission();
    assertDispatchAllowed();
    if (this.treeNavInFlight || this.treeNavWaiters.size > 0) {
      throw new TurnBusyError("正在切换会话分支，请稍后重试。");
    }
    if (planInvocation?.action === "approve" && planInvocation.goal && planInvocation.noRun) {
      throw new Error("不能同时选择仅批准和转入目标模式。");
    }
    if (executingPlan && (this.isBusy || steerRun !== undefined || params.images?.length || this.extensionStatuses[GOAL_STATUS_KEY])) {
      throw new Error("请等待当前任务结束后再批准执行。");
    }
    const resumingGoal = goalInvocation?.action === "resume";
    const recoveryStatus = this.extensionStatuses[GOAL_RECOVERY_KEY];
    const checkRecovery = () => {
      if (!resumingGoal && goalInvocation?.action !== "dismiss") return;
      if (this.isBusy || steerRun !== undefined || params.images?.length || hasSkills ||
          this.isPlanModeActive() || this.extensionStatuses[GOAL_STATUS_KEY] ||
          this.treeNavInFlight || this.treeNavWaiters.size) {
        throw new Error("请先结束当前工作流，再处理暂停目标。");
      }
      const recovery = recoveryStatus && JSON.parse(recoveryStatus);
      if (!recovery?.checkpoint || this.extensionStatuses[GOAL_RECOVERY_KEY] !== recoveryStatus ||
          (goalInvocation?.checkpoint !== undefined && goalInvocation.checkpoint !== recovery.checkpoint)) {
        throw new Error("暂停目标已变化，请刷新后重试。");
      }
      // Bind even a typed command to the exact checkpoint checked before authorization.
      msg = "/goal " + goalInvocation!.action + " --checkpoint " + recovery.checkpoint;
      return resumingGoal ? goalRecoveryPrompt(recovery) : undefined;
    };
    const approvedPrompt = approvalPrompt() ?? checkRecovery();
    if (goalStartCommand && this.isPlanModeActive()) {
      throw new Error("当前处于只读规划模式，请先批准方案转入 /goal 或退出规划后再启动目标模式。");
    }
    const state =
      !imageCommand && steerRun !== undefined
        ? await rpc.sendCommand<{ isStreaming?: boolean }>({ type: "get_state" })
        : undefined;
    if (this.aborting) throw new Error("正在停止当前任务，请稍后重试。");
    if (steerRun !== undefined && (steerRun !== this.runEpoch || !this.isStreaming || state?.isStreaming === false)) {
      throw new SteeringWindowClosed();
    }

    if (this.preflighting) throw new Error("请先完成当前任务的费用确认。");
    const goalModeActive = Boolean(this.extensionStatuses[GOAL_STATUS_KEY]);
    // Workflow LLM commands (/plan, /review, /goal, /grill-me, /agent, /team, /export) rely on
    // a fresh `before_agent_start` (bound skills, reload badges, read-only locks). Pi's native
    // in-loop followUp/steer consumes prompts without firing `before_agent_start`, so always
    // route busy-session workflows through Pi Studio's post-settle queue instead.
    if (hasWorkflowCmd && isExtensionLlmTrigger) {
      if (steerRun !== undefined || (params.streamingBehavior === "steer" && this.isStreaming)) {
        throw new WorkflowSteerNotAllowedError("工作流命令不支持中途插队，请等待当前任务结束后自动执行或先停止当前任务。");
      }
      if (
        !fromFollowUpQueue &&
        params.streamingBehavior !== "interrupt" &&
        (this.isStreaming || this.followUpDelivery || this.followUps.size > 0)
      ) {
        if (goalModeActive) {
          throw new Error("当前正在运行 /goal 目标模式，请先等待结束或停止目标模式后再运行工作流命令。");
        }
        this.followUps.set(crypto.randomUUID(), { message: params.message, images: params.images });
        this.rememberPrompt(params.clientRequestId, "queued");
        this.broadcastQueue();
        this.dispatchNextFollowUp();
        return { disposition: "queued" };
      }
    }
    if (params.promotableFollowUp && !isSlash && !goalModeActive && params.streamingBehavior !== "steer" && params.streamingBehavior !== "interrupt"
      && !fromFollowUpQueue
      && (this.isStreaming || this.followUpDelivery || this.followUps.size > 0)) {
      this.followUps.set(crypto.randomUUID(), { message: params.message, images: params.images });
      this.rememberPrompt(params.clientRequestId, "queued");
      this.broadcastQueue();
      this.dispatchNextFollowUp();
      return { disposition: "queued" };
    }

    let reviewBundleFile: string | undefined;
    if (reviewCommandTrigger && /^--session(?=\s|$)/i.test(reviewPrompt ?? "")) {
      const orderedTurnIds = this.aggregator.getTurns().map((t) => t.id);
      const bundle = await this.turnFiles.buildSessionReviewBundle(orderedTurnIds, this.computeSessionFileChanges());
      const targetDir = this.snapDir || tmpdir();
      if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true, mode: 0o700 });
      reviewBundleFile = join(targetDir, `review-bundle-${crypto.randomUUID()}.md`);
      writeFileSync(reviewBundleFile, bundle, { encoding: "utf8", mode: 0o600 });
      const rest = reviewPrompt!.replace(/^--session(?=\s|$)/i, "").trim();
      msg = `/review --session --bundle-file ${JSON.stringify(reviewBundleFile)}${rest ? ` ${rest}` : ""}`;
    }

    const shouldInterrupt = steerRun === undefined && params.streamingBehavior === "interrupt" && !isSlash;
    const needsInterrupt =
      shouldInterrupt && (this.isStreaming || this.pendingDialogs.size > 0 || this.isRetrying || state?.isStreaming === true);

    if (needsInterrupt) {
      this.aborting = true;
      try {
        for (const dialogId of Array.from(this.pendingDialogs.keys())) {
          this.respondExtensionDialog(dialogId, { cancelled: true });
        }
        await this.followUpDelivery?.catch(() => {});
        if (goalModeActive && !goalInvocation) {
          await rpc.sendCommand({ type: "prompt", message: "/goal _preserve" }).catch(() => {});
        }
        await rpc.sendCommand({ type: "abort" }, 15_000);
        this.runEpoch++;
        this.isStreaming = false;
        this.isRetrying = false;
      } catch (err) {
        this.aborting = false;
        throw err;
      }
    }

    let effectiveBehavior: "steer" | "followUp" | undefined =
      params.streamingBehavior === "interrupt" ? undefined : params.streamingBehavior;
    if (this.isStreaming && !isSlash && !effectiveBehavior) {
      effectiveBehavior = "followUp";
    }

    const managed = this.options.execution?.enabled && !imageCommand && !isLocalPermissionCommand() && !isLocalPlanCommand()
      && (!isSlash || isExtensionLlmTrigger || executingPlan || resumingGoal) && !this.isStreaming && steerRun === undefined;
    if (managed) {
      try {
        if (needsInterrupt) {
          this.finishAllocation();
          this.aborting = false;
        }
        // Approval is a local command that starts a separate model request.
        // Estimate the actual handoff, not the short approval flags.
        await this.prepareExecution(approvedPrompt ? {...params,message:approvedPrompt} : params,
          !hasSkills && !hasWorkflowCmd && !isSlash && !params.images?.length);
      } catch (err) {
        if (needsInterrupt) this.aborting = false;
        if (reviewBundleFile) { try { unlinkSync(reviewBundleFile); } catch {} }
        throw err;
      }
    }

    const beforeNotifications = this.notifications.length;
    const beforeStreaming = this.isStreaming;

    // Show an immediate turn for normal prompts, image-only command, /grill-me, and /goal <objective>.
    let optimisticTurnId: string | undefined;
    try {
      if (!beforeStreaming && (!isSlash || isExtensionLlmTrigger)) {
        const turn = this.aggregator.beginOptimisticTurn(displayMsg, params.images, imageCommand ? "command" : "user");
        if (exportHandoffCommand) {
          turn.exportMeta = {
            mode: "handoff",
            filename: buildExportFilename(this.projectName, "handoff")
          };
        }
        optimisticTurnId = turn.id;
        this.runEpoch++;
        if (!imageCommand) this.isStreaming = true;
        this.emitWs({
          type: "turn_upsert",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          turn,
          statusLabel: "运行中",
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying
        });
      }
    } finally {
      if (needsInterrupt) {
        this.aborting = false;
      }
    }

    const shouldStageWorkflowSkills = hasSkills && hasWorkflowCmd && isExtensionLlmTrigger;
    const directGrillMeWithImages = grillMeCommand && Boolean(params.images?.length);
    const stageId = shouldStageWorkflowSkills ? crypto.randomUUID() : undefined;
    let stagedWorkflowSkills = false;
    let sendFailed = false;
    try {
      // Re-read permissions and provider after asynchronous preflight (get_state, review bundle, interrupt).
      await prepareDraftDefaultPermission();
      if (shouldStageWorkflowSkills && stageId) {
        assertDispatchAllowed();
        const stagePayload = directGrillMeWithImages
          ? { action: "bind", id: stageId, prompt: msg, skills: skillNames }
          : { action: "stage", id: stageId, skills: skillNames };
        await rpc.sendCommand({
          type: "prompt",
          message: `/${STAGE_SKILLS_COMMAND} ${JSON.stringify(stagePayload)}`
        });
        stagedWorkflowSkills = true;
        // The staging RPC can also yield to a permission/provider change.
        await prepareDraftDefaultPermission();
      }
      assertDispatchAllowed();
      checkRecovery();
      if (executingPlan && (approvalPrompt() !== approvedPrompt || this.isBusy)) {
        throw new Error("方案版本已变更，请确认最新方案。");
      }
      if (managed && (!this.allocation || !this.options.execution!.valid(this.allocation) || this.pendingConfigReload)) {
        throw new Error("执行策略已变更，请重新发送。");
      }
      const data = await rpc.sendCommand<{ disposition: "started" | "queued" | "handled" }>({
        type: steerRun === undefined ? "prompt" : "steer",
        message: msg,
        ...(params.images?.length ? { images: params.images } : {}),
        ...(steerRun === undefined && effectiveBehavior && !isLocalPermissionCommand() && !isLocalPlanCommand() && !isLocalGoalEditCommand()
          ? { streamingBehavior: effectiveBehavior } : {})
      });

      const disposition = data?.disposition || "started";
      if (!isSlash || isExtensionLlmTrigger) {
        if (disposition !== "handled" || isExtensionLlmTrigger) {
          this.hasAcceptedFirstTurn = true;
        }
      }
      this.rememberPrompt(params.clientRequestId, disposition, optimisticTurnId);

      const approvalStarted = (executingPlan && !this.isPlanModeActive()) ||
        (resumingGoal && !this.extensionStatuses[GOAL_RECOVERY_KEY]);
      if (disposition === "handled" && !isExtensionLlmTrigger && !approvalStarted && !exportInvocation?.raw) {
        if (managed) this.finishAllocation();
        // A checkpoint is transient UI state, never a synthetic chat turn.
        if (resumingGoal || goalInvocation?.action === "dismiss") return { disposition };
        // Extension command handled locally with no LLM run: do NOT wait for agent_settled
        const newNotes = this.notifications.slice(beforeNotifications).map((n) => n.message);
        const feedback = newNotes.length > 0 ? newNotes.join("\n") : isSlash ? `已执行扩展命令 ${msg.trim()}` : "消息已由扩展处理。";
        if (optimisticTurnId) this.isStreaming = beforeStreaming;
        const cmdTurn = this.aggregator.recordHandledCommand(msg.trim(), feedback, optimisticTurnId);
        this.emitWs({
          type: "turn_upsert",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          turn: cmdTurn,
          statusLabel: this.computeStatusLabel(),
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying
        });
      }

      return { disposition };
    } catch (cause) {
      sendFailed = true;
      const err = cause instanceof Error && cause.message.startsWith("Agent is already processing.")
        ? new TurnBusyError("Pi 仍在处理上一条消息，本次未发送。请先查看会话进度，避免重复发送。")
        : cause;
      if (managed) this.finishAllocation();
      if (reviewBundleFile) {
        try { unlinkSync(reviewBundleFile); } catch {}
      }
      if (optimisticTurnId) {
        const active = this.aggregator.getActiveTurn();
        if (active && active.id === optimisticTurnId && active.assistantText === "") {
          active.status = "error";
          active.errorMessage = err instanceof Error ? err.message : String(err);
          active.completedAt = Date.now();
          this.isStreaming = false;
          this.emitWs({
            type: "turn_upsert",
            sessionKey: this.sessionKey,
            seq: this.nextSeq(),
            turn: active,
            statusLabel: "出错",
            isStreaming: false,
            isCompacting: this.isCompacting,
            isRetrying: this.isRetrying
          });
        }
      }
      throw err;
    } finally {
      // Disarm any unclaimed pending stage (e.g. rejected `/review --base` returning `handled`
      // without calling `sendUserMessage`). Accepted workflows already moved their stage into
      // `boundQueue` synchronously via `bindWorkflowSkills`, so `cancel` is a no-op unless send failed.
      if (stagedWorkflowSkills && stageId) {
        const cancelPayload = { action: "cancel", id: stageId, ...(sendFailed ? { cancelBound: true } : {}) };
        void rpc.sendCommand({
          type: "prompt",
          message: `/${STAGE_SKILLS_COMMAND} ${JSON.stringify(cancelPayload)}`
        }).catch(() => {});
      }
    }
  }

  async promoteFollowUp(id: string): Promise<void> {
    const prompt = this.followUps.get(id);
    if (!prompt) throw new Error("该追问已离开队列。");
    if (!this.isStreaming && !prompt.failed) {
      this.dispatchNextFollowUp();
      throw new SteeringWindowClosed();
    }
    await this.deliverFollowUp(id, this.isStreaming ? this.runEpoch : undefined);
  }

  updateFollowUp(id: string, message: string): SessionQueueState {
    this.touch();
    if (this.deliveringFollowUpId === id) {
      throw new Error("该追问正在投递中，无法编辑。");
    }
    const existing = this.followUps.get(id);
    if (!existing) {
      throw new Error("该追问已进入执行或已移除，无法编辑。");
    }
    const trimmed = message.trim();
    if (!trimmed && !existing.images?.length) {
      throw new Error("追问内容不能为空。");
    }
    existing.message = trimmed;
    existing.failed = false;
    this.broadcastQueue();
    this.dispatchNextFollowUp();
    return this.getQueue();
  }

  reorderFollowUps(orderedIds: string[]): SessionQueueState {
    this.touch();
    if (this.followUpDelivery) {
      throw new Error("正在投递队列，请稍后调整顺序。");
    }
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      return this.getQueue();
    }
    const next = new Map<string, PromptRequest & { failed?: boolean }>();
    for (const id of orderedIds) {
      const item = this.followUps.get(id);
      if (item && !next.has(id)) {
        next.set(id, item);
      }
    }
    for (const [id, item] of this.followUps.entries()) {
      if (!next.has(id)) {
        next.set(id, item);
      }
    }
    this.followUps = next;
    this.broadcastQueue();
    return this.getQueue();
  }

  deleteFollowUp(id: string): SessionQueueState {
    this.removePendingFollowUp(id);
    return this.getQueue();
  }

  recallFollowUp(id: string, requestId?: string): RecalledFollowUp {
    const now = Date.now();
    for (const [key, receipt] of this.followUpRecalls) {
      if (receipt.expiresAt <= now) this.followUpRecalls.delete(key);
    }
    const previous = requestId ? this.followUpRecalls.get(requestId) : undefined;
    if (previous?.id === id) return previous.result;
    const { message, images } = this.removePendingFollowUp(id);
    const result = { message, images };
    if (requestId) {
      this.followUpRecalls.set(requestId, { id, result, expiresAt: now + 60_000 });
      if (this.followUpRecalls.size > 4) this.followUpRecalls.delete(this.followUpRecalls.keys().next().value!);
    }
    return result;
  }

  private removePendingFollowUp(id: string): PromptRequest {
    this.touch();
    if (this.deliveringFollowUpId === id) {
      throw new Error("该追问正在投递中，无法移除。");
    }
    const prompt = this.followUps.get(id);
    if (!prompt) {
      throw new Error("该追问已离开队列。");
    }
    this.followUps.delete(id);
    this.broadcastQueue();
    return prompt;
  }

  private dispatchNextFollowUp(): void {
    if (this.isExecuting || this.aborting || this.followUpDelivery || this.processState !== "ready" || !this.rpc?.isAlive) return;
    const id = Array.from(this.followUps).find(([, prompt]) => !prompt.failed)?.[0];
    if (id) void this.deliverFollowUp(id).catch((error: Error) => this.pushNotification(error.message, "error"));
  }

  private async deliverFollowUp(id: string, steerRun?: number): Promise<void> {
    this.touch();
    const prompt = this.followUps.get(id);
    if (!prompt) throw new Error("该追问已离开队列。");
    if (this.followUpDelivery || this.aborting) throw new Error("正在处理队列，请稍后重试。");
    const delivery = this.executeSendPrompt(prompt, steerRun, true);
    this.followUpDelivery = delivery;
    this.deliveringFollowUpId = id;
    try {
      await delivery;
      this.followUps.delete(id);
    } catch (error) {
      if (!this.aborting && !(error instanceof SteeringWindowClosed) && !(error instanceof WorkflowSteerNotAllowedError)) {
        prompt.failed = true;
      }
      throw error;
    } finally {
      this.followUpDelivery = null;
      this.deliveringFollowUpId = null;
      this.broadcastQueue();
      this.dispatchNextFollowUp();
    }
  }

  async abortAndClearQueue(): Promise<ClearedSessionQueue> {
    this.touch();
    if (!this.rpc?.isAlive && !this.followUps.size) throw new Error("Pi 进程未运行");
    if (this.extensionStatuses["pi-studio-image"] || this.aggregator.isImageCommandRunning) {
      await this.rpc?.sendCommand({ type: "prompt", message: "/cancel-image" });
      return { steering: [], followUp: [] };
    }
    if (this.aborting) throw new Error("正在停止当前任务，请稍后重试。");
    this.aborting = true;
    try {
      return await this.stopAndClearQueue();
    } finally {
      this.aborting = false;
    }
  }

  /** Builds redacted raw Markdown for the active runtime without spending LLM tokens. */
  exportRawMarkdown(): { filename: string; markdown: string } {
    const filename = buildExportFilename(this.projectName, "raw");
    const markdown = buildRawSessionMarkdown({
      projectName: this.projectName,
      cwd: this.cwd,
      sessionId: this.sessionId || undefined,
      sessionName: this.sessionName,
      turns: this.aggregator.getTurns()
    });
    return { filename, markdown };
  }

  /** Saves exported Markdown safely inside the runtime's workspace directory. */
  saveExportMarkdown(
    markdown: string,
    options?: { turnId?: string; relPath?: string; filename?: string }
  ): { relPath: string; absPath: string; sizeBytes: number } {
    const saved = saveExportMarkdownToWorkspace(
      this.cwd,
      markdown,
      options?.relPath,
      options?.filename || buildExportFilename(this.projectName, "handoff")
    );
    const turns = this.aggregator.getTurns();
    const targetTurn = options?.turnId
      ? turns.find((t) => t.id === options.turnId)
      : [...turns].reverse().find((t) => t.assistantText.trim() === markdown.trim() && Boolean(t.exportMeta));
    if (targetTurn) {
      targetTurn.exportMeta = {
        mode: targetTurn.exportMeta?.mode || "handoff",
        filename: targetTurn.exportMeta?.filename || options?.filename || buildExportFilename(this.projectName, "handoff"),
        savedRelPath: saved.relPath
      };
      this.emitWs({
        type: "turn_upsert",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turn: targetTurn,
        statusLabel: this.computeStatusLabel(),
        isStreaming: this.isStreaming,
        isCompacting: this.isCompacting,
        isRetrying: this.isRetrying
      });
    }
    return saved;
  }

  /** Updates the active or paused /goal objective and/or round limit without resetting progress. */
  async updateGoal(params: { goal?: string; maxRounds?: number; steer?: boolean }): Promise<void> {
    this.touch();
    const hasGoal = Boolean(this.extensionStatuses[GOAL_STATUS_KEY] || this.extensionStatuses[GOAL_RECOVERY_KEY]);
    if (!hasGoal) {
      throw new Error("当前会话没有进行中或暂停的目标可编辑。");
    }
    if (!this.rpc?.isAlive) {
      throw new Error("当前会话进程未就绪，请先恢复会话后再编辑目标。");
    }
    const cleanGoal = typeof params.goal === "string" ? params.goal.trim().slice(0, 4000) : undefined;
    const hasRounds = typeof params.maxRounds === "number" && Number.isFinite(params.maxRounds);
    if (!cleanGoal && !hasRounds) {
      throw new Error("请填写新的目标内容或有效的最大轮次。");
    }
    const rawCurrent = this.extensionStatuses[GOAL_STATUS_KEY] || this.extensionStatuses[GOAL_RECOVERY_KEY];
    if (rawCurrent) {
      try {
        const cur = JSON.parse(rawCurrent) as { goal?: string; maxRounds?: number; round?: number };
        const effectiveGoal = cleanGoal || cur.goal;
        const rawRounds = hasRounds ? Math.max(1, Math.min(100, Math.trunc(params.maxRounds!))) : cur.maxRounds;
        const effectiveRounds =
          typeof rawRounds === "number" && typeof cur.round === "number"
            ? Math.max(rawRounds, cur.round)
            : rawRounds;
        if (effectiveGoal === cur.goal && effectiveRounds === cur.maxRounds) {
          return;
        }
      } catch {
        // Proceed with RPC command if status JSON cannot be parsed.
      }
    }
    const payload = {
      ...(cleanGoal ? { goal: cleanGoal } : {}),
      ...(hasRounds ? { maxRounds: Math.trunc(params.maxRounds!) } : {}),
      ...(params.steer !== undefined ? { steer: Boolean(params.steer) } : {})
    };
    const statusAck = new Promise<void>((resolve) => {
      const entry = {
        resolve,
        timer: setTimeout(() => {
          this.goalStatusWaiters.delete(entry);
          resolve();
        }, 1200)
      };
      this.goalStatusWaiters.add(entry);
    });
    await this.rpc.sendCommand({
      type: "prompt",
      message: `/goal _edit ${JSON.stringify(payload)}`
    });
    await statusAck;
  }

  /** Stops autonomous /goal mode immediately and aborts the active run if streaming. */
  async stopGoal(): Promise<void> {
    this.touch();
    if (this.rpc?.isAlive) {
      await this.rpc.sendCommand({ type: "prompt", message: "/goal stop" }).catch(() => {});
    }
    if (this.extensionStatuses[GOAL_STATUS_KEY]) {
      delete this.extensionStatuses[GOAL_STATUS_KEY];
      this.emitWs({
        type: "extension_ui",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        action: "setStatus",
        payload: { statusKey: GOAL_STATUS_KEY, statusText: undefined }
      });
    }
    if (this.isBusy || this.isStreaming) {
      await this.abortAndClearQueue();
    }
  }

  private async stopAndClearQueue(): Promise<ClearedSessionQueue> {
    const rpc = this.rpc?.isAlive ? this.rpc : undefined;
    const clear = () => rpc?.sendCommand<{ steering?: string[]; followUp?: string[] }>({ type: "clear_queue" });
    const clearing = clear();
    const delivery = this.followUpDelivery;
    for (const dialogId of Array.from(this.pendingDialogs.keys())) {
      this.respondExtensionDialog(dialogId, { cancelled: true });
    }
    const cancellingSubagents = this.cancelPendingSubagentRequests();
    try {
      const cleared = await clearing;
      // Pi acknowledges a queued prompt only after preflight compaction finishes.
      // Let Stop interrupt that work before waiting for the delivery receipt.
      const abort = () => rpc?.sendCommand({ type: "abort" }, 15_000);
      const interruptCompaction = delivery !== null && this.isCompacting;
      if (interruptCompaction) await abort();
      await delivery?.catch(() => {});
      const late = delivery ? await clear() : undefined;
      const steering = [...(cleared?.steering ?? []), ...(late?.steering ?? [])];
      const followUp = [...(cleared?.followUp ?? []), ...(late?.followUp ?? []),
        ...Array.from(this.followUps.values(), (prompt) => prompt.message)];
      const images = Array.from(this.followUps.values()).flatMap(prompt => prompt.images ?? []);
      this.followUps.clear();
      this.nativeQueue = { steering: [], followUp: [] };
      this.broadcastQueue();

      if (!interruptCompaction) await abort();
      this.runEpoch++;
      this.isStreaming = false;
      this.isCompacting = false;
      this.isRetrying = false;
      this.emitStatusPatch();
      return { steering, followUp, ...(images.length > 0 && { images }) };
    } finally {
      await cancellingSubagents;
    }
  }

  respondExtensionDialog(dialogId: string, response: ExtensionDialogResponsePayload): boolean {
    this.touch();
    const dialog = this.pendingDialogs.get(dialogId);
    if (!dialog || !this.rpc?.isAlive) return false;

    let normalizedResponse: ExtensionDialogResponsePayload = response;
    if ("acpRemember" in response && (response.acpRemember === "session" || response.acpRemember === "always")) {
      if (dialog.method !== "confirm" && dialog.method !== "select") return false;
      const provider = dialog.acpPermission?.provider;
      const classified = provider && classifyAcpPermissionDialog(dialog, provider);
      if (!provider || !classified || this.isAcpApprovalBlocked()) return false;
      if ("confirmed" in response && response.confirmed !== true) return false;
      if ("value" in response) return false;
      if (response.acpRemember === "session") {
        this.updateAcpSessionApproval(provider, true);
      } else {
        try {
          writeAcpPermissions(resolveAgentDir(this.options.agentDir), { providerId: provider, mode: "allow_all" });
        } catch (error) {
          throw new Error("保存 ACP 权限设置失败", { cause: error });
        }
      }
      normalizedResponse = classified.approveResponse;
    }
    if (dialog.method === "ask_question" && !("cancelled" in normalizedResponse && normalizedResponse.cancelled)) {
      if (!("value" in normalizedResponse) || typeof normalizedResponse.value !== "string") return false;
      const parsed = parseAskQuestionResponseValue(dialog.questions, normalizedResponse.value);
      if (!parsed) return false;
      normalizedResponse = { value: JSON.stringify(parsed) };
    }

    const timer = this.dialogTimers.get(dialogId);
    if (timer) clearTimeout(timer);
    this.dialogTimers.delete(dialogId);
    this.pendingDialogs.delete(dialogId);

    const decision = this.costDecisions.get(dialogId);
    if (decision) {
      this.costDecisions.delete(dialogId);
      decision("confirmed" in normalizedResponse && normalizedResponse.confirmed === true);
    } else {
      this.rpc.sendExtensionUIResponse({
        type: "extension_ui_response",
        id: dialogId,
        ...normalizedResponse
      });
    }

    const updatedTurn = this.aggregator.markWaitingInput(this.pendingDialogs.size > 0);
    this.emitWs({
      type: "dialog_resolved",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      dialogId
    });
    if (updatedTurn) {
      this.emitWs({
        type: "turn_upsert",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turn: updatedTurn,
        statusLabel: this.computeStatusLabel(),
        isStreaming: this.isStreaming,
        isCompacting: this.isCompacting,
        isRetrying: this.isRetrying
      });
    } else {
      this.emitStatusPatch();
    }
    return true;
  }

  private cancelPendingSubagentRequests(): Promise<void> {
    if (this.subagentCleanup) return this.subagentCleanup;
    const reqIds = Array.from(this.activeSubagentReqIds);
    this.activeSubagentReqIds.clear();
    this.subagentCleanup = this.subagents.cancelSessionRuns(this.sessionKey).finally(() => {
      this.subagentCleanup = null;
      if (reqIds.length && this.processState === "crashed") this.emitStatusPatch();
    });
    for (const reqId of reqIds) {
      if (this.rpc?.isAlive) {
        this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      }
    }
    return this.subagentCleanup;
  }

  private handleLspBridgeRequest(reqId: string | undefined, rawPayload: string): void {
    if (!reqId) return;
    const lspManager = this.options.lspManager;
    if (!lspManager || this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    let parsed: LspBridgeRequest;
    try {
      parsed = JSON.parse(rawPayload) as LspBridgeRequest;
    } catch {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    const targetRpc = this.rpc;
    const authorizedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
    void lspManager
      .handleBridgeRequest(parsed, {
        cwd: this.cwd,
        authorizedRoots: authorizedRoots.length > 0 ? authorizedRoots : [this.cwd]
      })
      .then((result) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify(result)
        });
      })
      .catch(() => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          cancelled: true
        });
      });
  }

  private handleBgProcessBridgeRequest(reqId: string | undefined, rawPayload: string): void {
    if (!reqId) return;
    const bgProcesses = this.options.bgProcesses;
    if (!bgProcesses || this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    let parsed: BgProcessBridgeRequest;
    try {
      parsed = JSON.parse(rawPayload) as BgProcessBridgeRequest;
    } catch {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    const targetRpc = this.rpc;
    const authorizedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
    const trustStatus = this.options.trustNotice?.status;
    const projectTrusted = trustStatus === "saved_approved" || trustStatus === "global_always";
    void bgProcesses
      .handleBridgeRequest(parsed, {
        sessionKey: this.sessionKey,
        cwd: this.cwd,
        authorizedRoots: authorizedRoots.length > 0 ? authorizedRoots : [this.cwd],
        permissionMode: this.getPermissionState().baseMode,
        projectTrusted
      })
      .then((result) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify(result)
        });
      })
      .catch(() => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          cancelled: true
        });
      });
  }

  emitOsSandboxState(): void {
    if (!this.options.osSandbox) return;
    const osSandbox = this.options.osSandbox.getSessionState(this.sessionKey, this.getPermissionState().baseMode);
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { osSandbox }
    });
  }

  setOsSandboxConfig(params: { override?: "on" | "off" | "default"; allowDomain?: string }): void {
    this.touch();
    if (!this.options.osSandbox) {
      throw new Error("当前运行环境未启用 OS 沙箱管理器。");
    }
    if (params.override === "on" || params.override === "off" || params.override === "default") {
      this.options.osSandbox.setSessionOverride(this.sessionKey, params.override);
    }
    if (typeof params.allowDomain === "string" && params.allowDomain.trim()) {
      const added = this.options.osSandbox.addSessionAllowedDomain(this.sessionKey, params.allowDomain);
      if (!added) throw new Error("无效的域名格式。");
    }
    this.emitOsSandboxState();
  }

  private handleCodebaseIntelBridgeRequest(reqId: string | undefined, rawPayload: string): void {
    if (!reqId) return;
    const repoMapIndex = this.options.repoMapIndex;
    if (!repoMapIndex || this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawPayload) as Record<string, unknown>;
    } catch {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    const targetRpc = this.rpc;
    const authorizedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
    const roots = authorizedRoots.length > 0 ? authorizedRoots : [this.cwd];
    const trustStatus = this.options.trustNotice?.status;
    const projectTrusted = trustStatus === "saved_approved" || trustStatus === "global_always";
    const settings = readCodebaseIntelSettings(this.options.agentDir);

    const runOp = async (): Promise<unknown> => {
      const op = String(parsed.op ?? "");
      if (op === "mark_dirty") {
        if (typeof parsed.path === "string" && parsed.path) {
          repoMapIndex.markFileDirty(this.cwd, parsed.path);
        }
        return { ok: true };
      }
      if (op === "tool_search") {
        return repoMapIndex.searchTools({
          query: typeof parsed.query === "string" ? parsed.query : "",
          scope: parsed.scope === "mcp" || parsed.scope === "skill" ? parsed.scope : "all",
          limit: typeof parsed.limit === "number" ? parsed.limit : undefined,
          agentDirOverride: this.options.agentDir,
          projectCwd: this.cwd,
          projectTrusted
        });
      }
      if (!settings.enabled) {
        return { ok: false, error: "代码库结构索引已在设置中关闭（设置 → 本地服务与通知）。" };
      }
      if (op === "repo_map") {
        return await repoMapIndex.renderRepoMap({
          workspaceRoot: this.cwd,
          authorizedRoots: roots,
          path: typeof parsed.path === "string" ? parsed.path : undefined,
          focus: typeof parsed.focus === "string" ? parsed.focus : undefined,
          maxTokens: typeof parsed.maxTokens === "number" ? parsed.maxTokens : undefined,
          agentDirOverride: this.options.agentDir
        });
      }
      if (op === "codebase_search") {
        return await repoMapIndex.searchCodebase({
          workspaceRoot: this.cwd,
          authorizedRoots: roots,
          query: typeof parsed.query === "string" ? parsed.query : "",
          path: typeof parsed.path === "string" ? parsed.path : undefined,
          kind: parsed.kind === "symbol" || parsed.kind === "file" ? parsed.kind : "all",
          limit: typeof parsed.limit === "number" ? parsed.limit : undefined
        });
      }
      return { ok: false, error: `Unknown codebase_intel op: ${op}` };
    };

    void runOp()
      .then((result) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify(result)
        });
      })
      .catch((err) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : "Codebase index error" })
        });
      });
  }

  private handleTaskBoardBridgeRequest(reqId: string | undefined, rawPayload: string): void {
    if (!reqId) return;
    const taskBoards = this.options.taskBoards;
    if (!taskBoards || this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawPayload) as Record<string, unknown>;
    } catch {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    const targetRpc = this.rpc;
    const authorizedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
    const roots = authorizedRoots.length > 0 ? authorizedRoots : [this.cwd];
    const readOnly = this.isReadOnlyEnforced();
    const sessionId =
      this.sessionId ||
      (typeof parsed.sessionId === "string" && parsed.sessionId ? parsed.sessionId : undefined);

    void taskBoards
      .executeBridgeRequest({
        workspaceRoot: this.cwd,
        authorizedRoots: roots,
        readOnly,
        sessionId,
        payload: parsed,
        onMutated: (boardId) => {
          this.emitWs({
            type: "task_board_updated",
            projectId: this.projectId,
            boardId
          });
        }
      })
      .then((result) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify(result)
        });
      })
      .catch((err) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : "Task board error"
          })
        });
      });
  }

  private handleOsSandboxBridgeRequest(reqId: string | undefined, rawPayload: string): void {
    if (!reqId) return;
    const osSandbox = this.options.osSandbox;
    if (!osSandbox || this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    let parsed: OsSandboxBridgeRequest;
    try {
      parsed = JSON.parse(rawPayload) as OsSandboxBridgeRequest;
    } catch {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    const targetRpc = this.rpc;
    const authorizedRoots = this.turnFiles.getPinnedAuthorizedRootPaths();
    const trustStatus = this.options.trustNotice?.status;
    const projectTrusted = trustStatus === "saved_approved" || trustStatus === "global_always";
    void osSandbox
      .handleBridgeRequest(parsed, {
        sessionKey: this.sessionKey,
        cwd: this.cwd,
        authorizedRoots: authorizedRoots.length > 0 ? authorizedRoots : [this.cwd],
        permissionMode: this.getPermissionState().baseMode,
        projectTrusted
      })
      .then((result) => {
        if (parsed.op === "allow_domain" && result.ok) {
          this.emitOsSandboxState();
        }
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify(result)
        });
      })
      .catch(() => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          cancelled: true
        });
      });
  }

  private handleBrowserVerifyBridgeRequest(reqId: string | undefined, rawPayload: string): void {
    if (!reqId) return;
    if (this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    let parsed: BrowserVerifyRequest;
    try {
      parsed = JSON.parse(rawPayload) as BrowserVerifyRequest;
    } catch {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    const targetRpc = this.rpc;
    const abort = AbortSignal.timeout(50_000);
    void runBrowserVerification(parsed, {
      daemonPort: this.options.getDaemonPort?.(),
      artifactsDir: this.options.verifyArtifactsDir,
      sessionId: this.sessionId || this.sessionKey,
      signal: abort
    })
      .then((summary) => {
        this.browserVerifications = [summary, ...this.browserVerifications.filter((v) => v.id !== summary.id)].slice(0, 12);
        this.emitWs({
          type: "state_patch",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          patch: { browserVerifications: this.collectBrowserVerifications(this.aggregator.getTurns()) }
        });
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify({ ok: true, summary })
        });
      })
      .catch((err) => {
        if (this.disposed || this.rpc !== targetRpc || !targetRpc.isAlive) return;
        targetRpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        });
      });
  }

  listSubagentRuns(): import("../shared/types.js").SubagentRunSummary[] {
    return this.subagents.listSessionRuns(this.sessionKey);
  }

  async messageSubagentRun(
    runId: string,
    message: string,
    timeoutMinutes?: number
  ): Promise<{ summary: import("../shared/types.js").SubagentRunSummary; outputText: string }> {
    const activeTurnId = this.aggregator.getActiveTurn()?.id;
    return this.subagents.messageRun(this.sessionKey, runId, message, {
      timeoutMinutes,
      onUpdate: (summary) => {
        this.aggregator.upsertSubagentRun(summary.turnId || activeTurnId, summary);
        this.emitWs({
          type: "subagent_update",
          sessionKey: this.sessionKey,
          ...(summary.turnId || activeTurnId ? { turnId: summary.turnId || activeTurnId } : {}),
          run: summary
        });
      }
    });
  }

  private handleSubagentMessageRequest(
    reqId: string | undefined,
    payload: { runId: string; message: string; timeoutMinutes?: number }
  ): void {
    if (!reqId) return;
    if (this.aborting || this.disposed || !this.rpc?.isAlive) {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    this.activeSubagentReqIds.add(reqId);
    void this.messageSubagentRun(payload.runId, payload.message, payload.timeoutMinutes)
      .then((run) => {
        const stillPending = this.activeSubagentReqIds.delete(reqId);
        if (!stillPending || this.disposed || !this.rpc?.isAlive) return;
        this.rpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify({ ok: true, run })
        });
      })
      .catch((err) => {
        const stillPending = this.activeSubagentReqIds.delete(reqId);
        if (!stillPending || this.disposed || !this.rpc?.isAlive) return;
        this.rpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        });
      });
  }

  private handleSubagentDispatchRequest(
    reqId: string | undefined,
    tasks: Array<{
      role: string;
      task: string;
      model?: string;
      thinking?: string;
      timeoutMinutes?: number;
      dependsOn?: number[];
      workspace?: "inherit" | "worktree";
      keepSession?: boolean;
    }>
  ): void {
    if (!reqId) return;
    if (this.aborting || this.disposed || this.startPromise || this.stopPromise || this.subagentCleanup || !this.rpc?.isAlive || this.processState !== "ready") {
      this.rpc?.sendExtensionUIResponse({ type: "extension_ui_response", id: reqId, cancelled: true });
      return;
    }
    this.activeSubagentReqIds.add(reqId);
    const activeTurnId = this.aggregator.getActiveTurn()?.id;
    const parentModel = this.model ? { provider: this.model.provider, id: this.model.id } : undefined;
    const readOnlyOnly = this.isReadOnlyEnforced();
    void this.subagents
      .dispatchBatch({
        sessionKey: this.sessionKey,
        turnId: activeTurnId,
        cwd: this.cwd,
        agentDir: this.options.agentDir,
        piBin: this.options.piBin,
        offline: this.options.offline,
        approveMode: this.options.approveMode,
        extraSystemPrompt: this.options.extraSystemPrompt,
        parentModel,
        execution: this.options.execution,
        parentAllocation: this.allocation,
        lock: this.modelLock,
        readOnlyOnly,
        lspManager: this.options.lspManager,
        repoMapIndex: this.options.repoMapIndex,
        taskBoards: this.options.taskBoards,
        onTaskBoardMutated: (boardId) => {
          this.emitWs({
            type: "task_board_updated",
            projectId: this.projectId,
            boardId
          });
        },
        projectTrusted:
          this.options.trustNotice?.status === "saved_approved" ||
          this.options.trustNotice?.status === "global_always",
        authorizedRoots: this.turnFiles.getPinnedAuthorizedRootPaths(),
        subagentSessionsDir: this.options.subagentSessionsDir,
        createSubagentWorktree: this.options.createSubagentWorktree,
        tasks: tasks.map((t) => ({
          role: t.role,
          task: t.task,
          ...(t.model ? { model: t.model } : {}),
          ...(t.thinking ? { thinking: t.thinking as ThinkingLevel } : {}),
          ...(t.dependsOn ? { dependsOn:t.dependsOn } : {}),
          ...(t.timeoutMinutes !== undefined ? { timeoutMinutes: t.timeoutMinutes } : {}),
          ...(t.workspace ? { workspace: t.workspace } : {}),
          ...(t.keepSession !== undefined ? { keepSession: t.keepSession } : {})
        })),
        onUpdate: (summary) => {
          this.aggregator.upsertSubagentRun(activeTurnId, summary);
          this.emitWs({
            type: "subagent_update",
            sessionKey: this.sessionKey,
            ...(activeTurnId ? { turnId: activeTurnId } : {}),
            run: summary
          });
        }
      })
      .then((result) => {
        const stillPending = this.activeSubagentReqIds.delete(reqId);
        if (!stillPending || this.disposed || !this.rpc?.isAlive) return;
        this.rpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          value: JSON.stringify(result)
        });
      })
      .catch(() => {
        const stillPending = this.activeSubagentReqIds.delete(reqId);
        if (!stillPending || this.disposed || !this.rpc?.isAlive) return;
        this.rpc.sendExtensionUIResponse({
          type: "extension_ui_response",
          id: reqId,
          cancelled: true
        });
      });
  }

  getSubagentDetail(runId: string) {
    const live = this.subagents.getRunDetail(this.sessionKey, runId);
    if (live) return live;
    for (const turn of this.aggregator.getTurns()) {
      const saved = turn.subagentRuns?.find(run => run.runId === runId);
      if (saved) return { ...saved, summaryOnly: true, thinkingText: "", outputText: saved.outputPreview ?? "", toolCalls: [] };
    }
    return undefined;
  }

  async cancelSubagentRun(runId: string): Promise<boolean> {
    this.touch();
    return this.subagents.cancelRun(this.sessionKey, runId);
  }

  async setModel(provider: string, modelId: string, manual = false): Promise<SafeModelInfo> {
    if (this.codexFast && (!this.canMoveSession || this.preflighting)) {
      throw new Error("请在任务结束后切换 Fast 模型。");
    }
    const managed = manual && this.options.execution?.enabled;
    if (managed && (this.preflighting || this.isBusy || this.inFlightRequests.size)) {
      throw new Error("请在当前任务结束后再锁定模型。");
    }
    if (managed && !this.options.execution!.settings.pool.includes(modelKey({ provider, id: modelId }))) {
      throw new Error("请先将该模型加入授权池，或关闭智能调度。");
    }
    this.touch();
    if (this.pendingConfigReload && this.processState === "ready" && this.canMoveSession) {
      await this.reloadForConfigChange();
    }
    this.mutatingRpcCount++;
    try {
      await this.ensureStarted();
      this.previousCache = undefined;
      const currentProvider = this.model?.provider?.trim().toLowerCase();
      const nextProvider = provider.trim().toLowerCase();
      // ACP permission dialogs are attributed to the current provider. Keep that provider
      // stable until the active turn and its tool approvals have settled.
      if (currentProvider !== nextProvider && (isAcpProviderId(currentProvider) || isAcpProviderId(nextProvider)) &&
          (this.isBusy || this.inFlightRequests.size > 0)) {
        throw new Error("涉及 ACP 的跨供应商模型切换需等到当前回合结束。");
      }
      if (!supportsPiToolGuard(provider) && this.isToolGuardEnforced()) {
        throw new Error(
          `当前模型供应商「${provider}」不支持 Pi 工具拦截守卫，请先将权限模式切换为「标准（standard）」或退出只读/规划模式后再切换。`
        );
      }
      const raw = await this.rpc!.sendCommand<RawPiModel>({ type: "set_model", provider, modelId });
      if (raw.provider !== "openai-codex" || this.codexFastId !== raw.id) this.clearCodexFast();
      this.model = sanitizeModelInfo(raw);
      const levelsRes = await this.rpc!.sendCommand<{ levels?: ThinkingLevel[] }>({
        type: "get_available_thinking_levels"
      });
      if (Array.isArray(levelsRes?.levels)) {
        this.availableThinkingLevels = levelsRes.levels;
      }
      const [state, stats] = await Promise.all([
        this.rpc!.sendCommand<Record<string, unknown>>({ type: "get_state" }),
        this.rpc!.sendCommand<SafeSessionStats>({ type: "get_session_stats" }).catch(() => undefined)
      ]);
      // Do NOT overwrite live `isStreaming`/`isCompacting` via applyRpcState while a run may be settling concurrently.
      if (state) {
        if (typeof state.sessionId === "string") this.sessionId = state.sessionId;
        if (typeof state.sessionFile === "string") this.sessionFile = state.sessionFile;
        if (typeof state.sessionName === "string") this.sessionName = state.sessionName;
        if (state.model && typeof state.model === "object") {
          this.model = sanitizeModelInfo(state.model as RawPiModel);
        }
        if (typeof state.thinkingLevel === "string") {
          this.thinkingLevel = state.thinkingLevel as ThinkingLevel;
        }
      }
      if (stats) this.stats = stats;
      this.emitWs({
        type: "state_patch",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        patch: {
          model: this.model,
          codexFast: this.codexFast,
          thinkingLevel: this.thinkingLevel,
          availableThinkingLevels: this.availableThinkingLevels,
          stats: this.stats
        }
      });
      if (this.model && !supportsPiToolGuard(this.model.provider) && this.isReadOnlyEnforced()) {
        this.pushNotification(
          `当前模型供应商「${this.model.provider}」不支持 Pi 只读工具守卫，建议退出 /plan 或切回原生 Pi 模型。`,
          "warning"
        );
      }
      if (!this.model) throw new Error("切换模型失败");
      if (managed) {
        this.modelLock = modelKey(this.model);
        this.emitExecution();
      }
      return this.model;
    } finally {
      this.mutatingRpcCount = Math.max(0, this.mutatingRpcCount - 1);
    }
  }

  private isPlanModeActive(): boolean {
    const raw = this.extensionStatuses[PLAN_STATUS_KEY];
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw) as { active?: boolean };
      return Boolean(parsed?.active);
    } catch {
      return false;
    }
  }

  private getReportedPermissionState(): (Partial<SessionPermissionState> & { explicitMode?: boolean }) | undefined {
    const raw = this.extensionStatuses[PERMISSION_STATUS_KEY];
    try {
      return raw ? JSON.parse(raw) ?? undefined : undefined;
    } catch {
      return undefined;
    }
  }

  private hasRegisteredExtensionCommand(name: string): boolean {
    return this.commands.some((command) => command.name === name && command.source === "extension");
  }

  private get isDraftBeforeFirstTurn(): boolean {
    return !this.options.sessionFile && !this.hasAcceptedFirstTurn;
  }

  private draftDefaultNeedsSync(): boolean {
    if (!this.isDraftBeforeFirstTurn) return false;
    const status = this.getReportedPermissionState();
    return status?.explicitMode === false && !status.forced && status.baseMode !== this.defaultPermissionMode;
  }

  getPermissionState(): SessionPermissionState {
    const defaultMode = this.defaultPermissionMode;
    const parsed = this.getReportedPermissionState();
    // An optimistic turn or local command card does not make this draft's inherited permissions current.
    const restrictiveness = (m: SessionPermissionMode): number =>
      m === "read-only" ? 3 : m === "ask-risky" ? 2 : m === "auto" ? 1 : 0;
    let baseMode = this.processPermissionMode;
    if (
      this.isDraftBeforeFirstTurn && parsed?.explicitMode === false && !parsed.forced &&
      restrictiveness(defaultMode) > restrictiveness(baseMode)
    ) {
      baseMode = defaultMode;
    }
    const locks = Array.isArray(parsed?.locks)
      ? parsed.locks.filter((item): item is string => typeof item === "string")
      : [];
    const forced = Boolean(parsed?.forced) || process.env.PI_STUDIO_FORCE_READ_ONLY === "1";
    const effectiveReadOnly = forced || Boolean(parsed?.effectiveReadOnly) || this.isPlanModeActive() ||
      baseMode === "read-only" || locks.length > 0;
    const sessionRuleCount = typeof parsed?.sessionRuleCount === "number" && Number.isFinite(parsed.sessionRuleCount)
      ? parsed.sessionRuleCount
      : 0;
    return { baseMode, defaultMode, effectiveReadOnly, locks, forced, sessionRuleCount };
  }

  private emitPermissionPatch(): void {
    const perm = this.getPermissionState();
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: {
        permission: perm,
        ...(this.options.osSandbox
          ? { osSandbox: this.options.osSandbox.getSessionState(this.sessionKey, perm.baseMode) }
          : {})
      }
    });
  }

  private async runDefaultPermissionSync(): Promise<void> {
    if (this.defaultPermissionSync) return this.defaultPermissionSync;
    const rpc = this.rpc;
    if (
      this.processState !== "ready" || !rpc?.isAlive || !this.draftDefaultNeedsSync() ||
      !this.hasRegisteredExtensionCommand(PERMISSION_COMMAND)
    ) {
      this.emitPermissionPatch();
      return;
    }
    this.mutatingRpcCount++;
    const syncPromise: Promise<void> = rpc.sendCommand<void>({
      type: "prompt", message: `/${PERMISSION_COMMAND} _sync-default`
    }).finally(() => {
      this.mutatingRpcCount--;
      if (this.defaultPermissionSync === syncPromise) this.defaultPermissionSync = undefined;
      this.emitPermissionPatch();
    });
    this.defaultPermissionSync = syncPromise;
    this.emitPermissionPatch();
    await syncPromise;
  }

  async syncDefaultPermissionMode(mode: SessionPermissionMode): Promise<void> {
    this.defaultPermissionMode = mode;
    if (!this.isUnusedDraft || !this.canMoveSession) {
      this.emitPermissionPatch();
      return;
    }
    await this.runDefaultPermissionSync();
  }

  private isToolGuardEnforced(): boolean {
    const mode = this.getPermissionState().baseMode;
    return this.isReadOnlyEnforced() || mode === "ask-risky" || mode === "auto";
  }

  private isAcpApprovalBlocked(): boolean {
    return process.env.PI_STUDIO_FORCE_READ_ONLY === "1" || this.getPermissionState().forced || this.isToolGuardEnforced();
  }

  setAcpSessionApproval(provider: string, autoApprove: boolean): void {
    if (this.disposed || this.stopPromise) {
      throw new Error("会话已关闭或正在关闭，无法更改 ACP 审批。");
    }
    if (!supportsAcpSessionApproval(provider) || provider !== this.model?.provider?.trim().toLowerCase()) {
      throw new Error("当前模型不支持在对话中切换 ACP 审批，或模型已切换。");
    }
    if (this.isBusy || this.inFlightRequests.size > 0) {
      throw new Error("当前会话正在运行或等待确认，请等待本轮结束后再切换权限模式。");
    }
    if (autoApprove && this.isAcpApprovalBlocked()) {
      throw new Error("当前会话受权限护栏限制，无法开启 ACP 自动确认。");
    }
    this.touch();
    this.updateAcpSessionApproval(provider, autoApprove);
  }

  private updateAcpSessionApproval(provider: string, autoApprove: boolean): void {
    if (this.acpSessionAutoApprove.has(provider) === autoApprove) return;
    if (autoApprove) this.acpSessionAutoApprove.add(provider);
    else this.acpSessionAutoApprove.delete(provider);
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { acpSessionAutoApprove: [...this.acpSessionAutoApprove] }
    });
  }

  async setPermissionMode(mode: SessionPermissionMode): Promise<SessionPermissionState> {
    this.touch();
    if (this.isBusy) {
      throw new Error("当前会话正在运行或等待确认，请等待本轮结束后再切换权限模式。");
    }
    await this.ensureStarted();
    if (!this.hasRegisteredExtensionCommand(PERMISSION_COMMAND)) {
      throw new Error("当前会话未加载权限守卫扩展，无法切换权限模式。");
    }
    if (mode !== "standard" && !supportsPiToolGuard(this.model?.provider)) {
      throw new Error(`当前模型供应商「${this.model?.provider}」不支持 Pi 工具拦截守卫，无法启用「${mode}」模式。`);
    }
    if (this.getPermissionState().forced && mode !== "read-only") {
      throw new Error("当前子进程处于强制只读锁（PI_STUDIO_FORCE_READ_ONLY），无法解除只读模式。");
    }
    let statusUpdated = false;
    let waiterEntry: { resolve: () => void; timer: NodeJS.Timeout } | null = null;
    const waitStatus = new Promise<void>((resolveWait) => {
      waiterEntry = {
        resolve: () => {
          statusUpdated = true;
          resolveWait();
        },
        timer: setTimeout(() => {
          if (waiterEntry) this.permissionWaiters.delete(waiterEntry);
          resolveWait();
        }, 1500)
      };
      this.permissionWaiters.add(waiterEntry);
    });
    this.mutatingRpcCount++;
    try {
      await this.rpc!.sendCommand({ type: "prompt", message: `/${PERMISSION_COMMAND} ${mode} --silent` });
      if (!statusUpdated && this.getPermissionState().baseMode !== mode) {
        await waitStatus;
      }
    } finally {
      this.mutatingRpcCount--;
      if (waiterEntry) {
        clearTimeout((waiterEntry as { resolve: () => void; timer: NodeJS.Timeout }).timer);
        this.permissionWaiters.delete(waiterEntry);
      }
    }
    const next = this.getPermissionState();
    if (next.baseMode !== mode) {
      throw new Error(`切换权限模式「${mode}」未能生效，请确认权限守卫扩展已正确加载。`);
    }
    return next;
  }

  private isReadOnlyEnforced(): boolean {
    if (this.isPlanModeActive()) return true;
    const reviewRaw = this.extensionStatuses[REVIEW_STATUS_KEY];
    if (reviewRaw) {
      try {
        if ((JSON.parse(reviewRaw) as { active?: boolean })?.active) return true;
      } catch {
        // Ignore invalid status payload.
      }
    }
    return this.getPermissionState().effectiveReadOnly;
  }

  async setThinkingLevel(level: ThinkingLevel): Promise<ThinkingLevel> {
    this.touch();
    await this.ensureStarted();
    const rpc = this.rpc!;
    await rpc.sendCommand({ type: "set_thinking_level", level });
    // Pi may normalize unsupported efforts (e.g. Astra maps off to low).
    const { thinkingLevel } = await rpc.sendCommand<{ thinkingLevel: ThinkingLevel }>({ type: "get_state" });
    if (rpc !== this.rpc || !THINKING_LEVELS.includes(thinkingLevel)) throw new Error("无法确认当前思考强度");
    if (this.thinkingLevel !== thinkingLevel) this.previousCache = undefined;
    this.thinkingLevel = thinkingLevel;
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { thinkingLevel: this.thinkingLevel }
    });
    return thinkingLevel;
  }

  async setSessionName(name: string): Promise<void> {
    this.touch();
    this.manualSessionNameSet = true;
    this.autoTitleAttempted = true;
    this.autoTitleController?.abort();
    this.autoTitleController = null;
    await this.ensureStarted();
    await this.rpc!.sendCommand({ type: "set_session_name", name });
    this.sessionName = name.trim();
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { sessionName: this.sessionName }
    });
  }

  private maybeScheduleAutoSessionTitle(finishedTurn: Turn): void {
    if (this.autoTitleAttempted || this.manualSessionNameSet || this.sessionName?.trim()) return;
    if (this.options.offline || this.disposed || this.stopPromise) return;

    const substantiveTurns = this.aggregator
      .getTurns()
      .filter((t) => !t.userMessage.kind || t.userMessage.kind === "user");
    if (substantiveTurns.length !== 1 || substantiveTurns[0]?.id !== finishedTurn.id) return;

    let userPrompt = finishedTurn.userMessage.text.trim();
    if (!userPrompt) return;
    if (userPrompt.startsWith("/")) {
      const stripped = userPrompt.replace(/^\/(?:plan|goal|grill-me|review|generate-image)\b\s*/i, "").trim();
      if (!stripped || stripped === userPrompt) return;
      userPrompt = stripped;
    }

    const activeModel = this.model;
    if (!activeModel?.provider || !activeModel?.id || !supportsPiToolGuard(activeModel.provider)) {
      return;
    }

    this.autoTitleAttempted = true;
    const controller = new AbortController();
    this.autoTitleController = controller;

    const policy = this.options.execution;
    const local = policy && (policy.settings.localTitles || policy.enabled);
    const titleResult = local
      ? Promise.resolve(normalizeGeneratedSessionTitle(redactExportSecrets(userPrompt.slice(0, 512)).split(/\r?\n/, 1)[0]))
      : generateAutoSessionTitle({
      piBin: this.options.piBin,
      cwd: this.cwd,
      agentDir: this.options.agentDir,
      userMessage: userPrompt,
      assistantReply: finishedTurn.assistantText,
      model: { provider: activeModel.provider, modelId: activeModel.id },
      signal: controller.signal
    });
    this.autoTitleTask = titleResult
      .then(async (title) => {
        if (
          !title ||
          controller.signal.aborted ||
          this.disposed ||
          this.stopPromise ||
          this.manualSessionNameSet ||
          this.sessionName?.trim() ||
          !this.rpc?.isAlive
        ) {
          return;
        }
        await this.rpc.sendCommand({ type: "set_session_name", name: title }, 6000);
        if (this.manualSessionNameSet || this.sessionName?.trim() || this.disposed) return;
        this.sessionName = title;
        this.emitWs({
          type: "state_patch",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          patch: { sessionName: this.sessionName }
        });
      })
      .catch(() => {})
      .finally(() => {
        if (this.autoTitleController === controller) {
          this.autoTitleController = null;
        }
        this.autoTitleTask = undefined;
      });
  }

  private async reloadAfterCompaction(): Promise<void> {
    if (!this.rpc?.isAlive) return;
    const [messagesRes, entriesRes, statsRes] = await Promise.allSettled([
      this.rpc.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }),
      this.rpc.sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" }),
      this.rpc.sendCommand<SafeSessionStats>({ type: "get_session_stats" })
    ]);
    if (messagesRes.status === "fulfilled" && Array.isArray(messagesRes.value?.messages)) {
      this.aggregator.loadFromAgentMessages(messagesRes.value.messages);
      const rekeyed = this.turnFiles.rekeyTurns(this.aggregator.getTurns());
      this.aggregator.rehydrateFileChanges((turn) => rekeyed.get(turn.id));
    }
    if (entriesRes.status === "fulfilled" && entriesRes.value) {
      this.applyEntriesMeta(entriesRes.value.entries ?? [], entriesRes.value.leafId ?? null);
    }
    if (statsRes.status === "fulfilled" && statsRes.value) {
      this.stats = statsRes.value;
    }
  }

  private async reloadAfterCompactionAndBroadcast(): Promise<void> {
    if (this.compactionReloadPromise) return this.compactionReloadPromise;
    this.compactionReloadPromise = this.reloadAfterCompaction()
      .then(() => {
        this.broadcastSnapshot();
      })
      .catch(() => {
        // Ignore refresh failure if the subprocess exited meanwhile.
      })
      .finally(() => {
        this.compactionReloadPromise = null;
      });
    return this.compactionReloadPromise;
  }

  async compact(customInstructions?: string): Promise<void> {
    this.touch();
    await this.ensureStarted();
    if (this.manualCompactInFlight || this.isCompacting) {
      throw new TurnBusyError("正在压缩上下文，请勿重复触发。");
    }
    this.manualCompactInFlight = true;
    this.pendingCompactionReload = false;
    this.isCompacting = true;
    this.emitStatusPatch();
    let completed = false;
    try {
      await this.rpc!.sendCommand({ type: "compact", customInstructions }, COMPACTION_TIMEOUT_MS);
      this.pendingCompactionReload = false;
      await this.reloadAfterCompaction();
      completed = true;
    } catch (err) {
      if (err instanceof RpcTimeoutError && this.rpc?.isAlive) {
        // Actively abort the hung compaction inside Pi so it does not keep running in the
        // background and reject subsequent prompts while Pi Studio thinks the session is idle.
        let aborted = false;
        try {
          await this.rpc.sendCommand({ type: "abort" }, 15_000);
          aborted = true;
        } catch {
          // Fall through to authoritative state reconciliation in `finally`.
        }
        throw new Error(
          aborted
            ? "上下文压缩超时，已自动中止本次压缩，请稍后重试。"
            : "上下文压缩超时，但后台压缩仍在结束中，请稍候或点击停止。"
        );
      }
      if (err instanceof Error && /compaction cancelled/i.test(err.message)) {
        throw new Error("已取消上下文压缩");
      }
      throw err;
    } finally {
      const shouldReloadCompleted = !completed && this.pendingCompactionReload;
      this.manualCompactInFlight = false;
      this.pendingCompactionReload = false;
      if (completed || !this.rpc?.isAlive) {
        this.isCompacting = false;
      } else {
        if (shouldReloadCompleted) {
          await this.reloadAfterCompaction().catch(() => {});
        }
        // Reconcile against Pi's authoritative state instead of blindly marking idle.
        try {
          const state = await this.rpc.sendCommand<Record<string, unknown>>({ type: "get_state" }, 5_000);
          if (state) this.isCompacting = Boolean(state.isCompacting);
        } catch {
          // Keep current `this.isCompacting` (already cleared if `compaction_end` arrived).
        }
      }
      this.broadcastSnapshot();
    }
  }

  private buildFallbackBreakdownFromTurns(): SessionContextBreakdown {
    const turns = this.aggregator.getTurns();
    const syntheticBranch: Array<Record<string, unknown>> = [];
    for (const turn of turns) {
      if (turn.userMessage?.text) {
        syntheticBranch.push({
          type: "message",
          message: { role: "user", content: turn.userMessage.text }
        });
      }
      const assistantParts: Array<Record<string, unknown>> = [];
      for (const tb of turn.thinkingBlocks) {
        if (tb.text) {
          assistantParts.push({ type: "thinking", thinking: tb.text });
        }
      }
      if (turn.assistantText) {
        assistantParts.push({ type: "text", text: turn.assistantText });
      }
      for (const tc of turn.toolCalls) {
        assistantParts.push({ type: "toolCall", name: tc.toolName, arguments: tc.argsPreview || "" });
      }
      if (assistantParts.length > 0) {
        syntheticBranch.push({
          type: "message",
          message: { role: "assistant", content: assistantParts }
        });
      }
      for (const tc of turn.toolCalls) {
        if (tc.previewText) {
          syntheticBranch.push({
            type: "message",
            message: { role: "toolResult", toolName: tc.toolName, content: tc.previewText }
          });
        }
      }
    }
    const fallbackWindow = this.model?.contextWindow ?? this.stats?.contextUsage?.contextWindow ?? 0;
    const usage = this.stats?.contextUsage ?? { tokens: null, contextWindow: fallbackWindow, percent: null };
    return computeContextBreakdown({
      branch: syntheticBranch,
      contextUsage: usage,
      live: false
    });
  }

  async getContextBreakdown(forceRefresh = false): Promise<SessionContextBreakdown> {
    this.touch();
    if (this.latestContextBreakdown && (!forceRefresh || this.isStreaming || this.isCompacting)) {
      const usage = this.stats?.contextUsage;
      if (usage) {
        return {
          ...this.latestContextBreakdown,
          reportedTokens: usage.tokens ?? this.latestContextBreakdown.reportedTokens,
          contextWindow: usage.contextWindow || this.latestContextBreakdown.contextWindow,
          percent: usage.percent ?? this.latestContextBreakdown.percent
        };
      }
      return this.latestContextBreakdown;
    }

    if (this.processState === "ready" && this.rpc && !this.isStreaming && !this.isCompacting) {
      const reqId = `ctx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const waitResult = new Promise<SessionContextBreakdown | null>((resolveWait) => {
        const timer = setTimeout(() => {
          this.contextInspectWaiters.delete(reqId);
          resolveWait(null);
        }, 3_500);
        this.contextInspectWaiters.set(reqId, { resolve: resolveWait, timer });
      });
      try {
        await this.rpc.sendCommand({
          type: "prompt",
          message: `/${CONTEXT_INSPECT_COMMAND} ${JSON.stringify({ reqId })}`
        });
        const liveResult = await waitResult;
        if (liveResult) {
          this.latestContextBreakdown = liveResult;
          return liveResult;
        }
      } catch {
        const pending = this.contextInspectWaiters.get(reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.contextInspectWaiters.delete(reqId);
        }
      }
    }

    if (this.latestContextBreakdown) {
      return this.latestContextBreakdown;
    }
    return this.buildFallbackBreakdownFromTurns();
  }

  async generateHandoffBrief(opts?: {
    goal?: string;
    language?: "zh-CN" | "en";
  }): Promise<HandoffGenerateResponse> {
    this.touch();
    if (this.isStreaming || this.isCompacting) {
      throw new Error("当前会话正在运行中，请等待本轮完成后再执行交接。");
    }
    const language = opts?.language === "en" ? "en" : "zh-CN";
    const goal = (opts?.goal ?? "").trim();
    const turns = this.aggregator.getTurns();
    if (turns.length === 0) {
      throw new Error(language === "en" ? "No conversation history to hand off." : "当前会话暂无可交接的对话内容。");
    }

    await this.ensureStarted();
    const sourceSessionTitle =
      this.sessionName ||
      turns[0]?.userMessage?.text?.replace(/\s+/g, " ").trim().slice(0, 60) ||
      undefined;
    const reqId = `handoff-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const waitResult = new Promise<{
      prompt?: string;
      suggestedTitle?: string;
      modelLabel?: string;
      usedFallback?: boolean;
      error?: string;
    }>((resolveWait) => {
      const timer = setTimeout(() => {
        this.handoffWaiters.delete(reqId);
        resolveWait({ error: "__timeout__" });
      }, 80_000);
      this.handoffWaiters.set(reqId, { resolve: resolveWait, timer });
    });

    try {
      await this.rpc!.sendCommand({
        type: "prompt",
        message: `/${HANDOFF_COMMAND} ${JSON.stringify({
          reqId,
          goal,
          language,
          ...(sourceSessionTitle ? { sourceSessionTitle } : {})
        })}`
      }, 80_000);
    } catch (err) {
      const pending = this.handoffWaiters.get(reqId);
      if (pending) {
        clearTimeout(pending.timer);
        this.handoffWaiters.delete(reqId);
        pending.resolve({ error: "__timeout__" });
      }
      if (!(err instanceof Error && err.message.includes("超时"))) throw err;
    }

    const res = await waitResult;
    if (res.error && res.error !== "__timeout__") {
      throw new Error(res.error);
    }
    if (res.prompt) {
      return {
        prompt: res.prompt,
        suggestedTitle:
          res.suggestedTitle || deriveSuggestedTitle(goal, sourceSessionTitle, language),
        ...(sourceSessionTitle ? { sourceSessionTitle } : {}),
        ...(res.modelLabel ? { modelLabel: res.modelLabel } : {}),
        ...(res.usedFallback ? { usedFallback: true } : {})
      };
    }

    // Fallback: build deterministic brief from active RPC entries if extension timed out.
    let entries: Array<Record<string, unknown>> = [];
    try {
      const entriesRes = await this.rpc!.sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({
        type: "get_entries"
      });
      if (Array.isArray(entriesRes?.entries)) entries = activeBranch(entriesRes.entries, entriesRes.leafId);
    } catch {
      // use empty entries fallback
    }
    return {
      prompt: buildFallbackHandoffBrief(entries, goal, language),
      suggestedTitle: deriveSuggestedTitle(goal, sourceSessionTitle, language),
      ...(sourceSessionTitle ? { sourceSessionTitle } : {}),
      usedFallback: true
    };
  }

  applyEnabledModels(enabledModels: string[]): void {
    this.enabledModels = [...enabledModels];
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { enabledModels: [...this.enabledModels] }
    });
  }

  /**
   * Apply settings that Pi RPC supports live in memory without restarting the Pi process.
   */
  async applyLiveSettingsPatch(patch: {
    steeringMode?: "all" | "one-at-a-time";
    followUpMode?: "all" | "one-at-a-time";
    autoCompaction?: boolean;
    autoRetry?: boolean;
  }): Promise<void> {
    if (this.disposed || this.processState !== "ready" || !this.rpc?.isAlive) return;
    const cmds: Array<Record<string, unknown>> = [];
    if (patch.steeringMode) cmds.push({ type: "set_steering_mode", mode: patch.steeringMode });
    if (patch.followUpMode) cmds.push({ type: "set_follow_up_mode", mode: patch.followUpMode });
    if (typeof patch.autoCompaction === "boolean") cmds.push({ type: "set_auto_compaction", enabled: patch.autoCompaction });
    if (typeof patch.autoRetry === "boolean") cmds.push({ type: "set_auto_retry", enabled: patch.autoRetry });
    if (cmds.length === 0) return;
    await Promise.allSettled(cmds.map((cmd) => this.rpc!.sendCommand(cmd, 3000)));
  }

  /**
   * Apply updated global default context window to in-memory models snapshot without restarting Pi.
   */
  refreshCachedContextWindow(agentDirOverride?: string): void {
    if (this.disposed || this.availableModels.length === 0) return;
    this.availableModels = applyGlobalDefaultContextWindowToModels(
      this.availableModels,
      agentDirOverride ?? this.options.agentDir
    );
    this.emit("broadcast", {
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { availableModels: [...this.availableModels] }
    });
  }

  /**
   * Mark this runtime to reload lazily on its next user interaction (prompt/model switch)
   * instead of killing and cold-starting the Pi subprocess during config saves.
   */
  markConfigReloadNeeded(): "deferred" | "skipped" {
    if (this.disposed || this.processState !== "ready") {
      return "skipped";
    }
    this.options.trustNotice = inspectProjectTrust(this.cwd, this.options.agentDir);
    if (!this.canMoveSession) {
      this.pendingReloadAfterIdle = true;
      if (this.snapDir) this.writeSubagentRoleSummary(this.snapDir);
      return "deferred";
    }
    this.pendingConfigReload = true;
    if (this.snapDir) this.writeSubagentRoleSummary(this.snapDir);
    return "deferred";
  }

  /**
   * Smoothly reload an idle Pi process when auth/custom provider configs change.
   * Never interrupts active streaming or waiting dialog tasks; defers until settled.
   */
  async reloadForConfigChange(options?: { allowDuringInFlight?: boolean }): Promise<"reloaded" | "deferred" | "skipped"> {
    if (this.disposed || this.processState !== "ready") {
      return "skipped";
    }
    const canReloadNow = options?.allowDuringInFlight
      ? !this.isBusy && !this.startPromise && !this.stopPromise
      : this.canMoveSession;
    if (!canReloadNow) {
      this.pendingReloadAfterIdle = true;
      if (this.snapDir) this.writeSubagentRoleSummary(this.snapDir);
      return "deferred";
    }
    const endPerf = perfStart("session-runtime", `reload(${this.sessionKey})`, 0);
    this.pendingReloadAfterIdle = false;
    this.pendingConfigReload = false;
    this.options.trustNotice = inspectProjectTrust(this.cwd, this.options.agentDir);
    const prevModel = this.model;
    const prevThinking = this.thinkingLevel;
    await this.startPiProcess();

    // Preserve active model/thinking selection across hot-reloads on both draft and persisted sessions
    if (prevModel) {
      const stillExists = this.availableModels.some(
        (m) => m.provider === prevModel.provider && m.id === prevModel.id
      );
      if (stillExists && (this.model?.provider !== prevModel.provider || this.model?.id !== prevModel.id)) {
        await this.setModel(prevModel.provider, prevModel.id).catch(() => {});
      }
      if (
        prevThinking &&
        this.thinkingLevel !== prevThinking &&
        this.availableThinkingLevels.includes(prevThinking)
      ) {
        await this.setThinkingLevel(prevThinking).catch(() => {});
      }
    }
    endPerf();
    return "reloaded";
  }

  get currentTuiTerminalId(): string | undefined {
    return this.tuiTerminalId;
  }

  async prepareTuiTakeover(): Promise<{
    sessionFile?: string;
    sessionId: string;
    cwd: string;
    sessionDir?: string;
    agentDir?: string;
    offline?: boolean;
    approveMode?: "approve" | "no-approve";
  }> {
    this.touch();
    if (this.tuiTerminalId) throw new Error("当前会话已由 Pi TUI 接管");
    if (this.isBusy) throw new Error("当前会话正在运行或等待确认，请等待本轮结束后再切换为 Pi TUI");
    await this.ensureStarted();
    if (!this.canMoveSession) throw new Error("当前会话正在运行或等待确认，请等待本轮结束后再切换为 Pi TUI");
    const meta = {
      sessionFile: this.sessionFile,
      sessionId: this.sessionId,
      cwd: this.cwd,
      sessionDir: this.options.sessionDir,
      agentDir: this.options.agentDir,
      offline: this.options.offline,
      approveMode: this.options.approveMode
    };
    this.tuiTerminalId = "pending";
    if (this.rpc?.isAlive) {
      await this.rpc.shutdown(1500);
    }
    this.rpc = null;
    this.processState = "stopped";
    this.processError = undefined;
    this.isStreaming = false;
    this.isCompacting = false;
    this.isRetrying = false;
    this.clearAllDialogs();
    return meta;
  }

  attachTuiTerminal(terminalId: string): SessionSnapshot {
    this.tuiTerminalId = terminalId;
    this.pushNotification("已移交控制权给工作台 Pi TUI（Web 输入暂挂）", "info");
    this.broadcastSnapshot();
    return this.getSnapshot();
  }

  async resumeFromTui(): Promise<SessionSnapshot> {
    this.touch();
    if (!this.tuiTerminalId && this.rpc?.isAlive && this.processState === "ready") {
      return this.getSnapshot();
    }
    this.tuiTerminalId = undefined;
    if (!this.disposed) {
      await this.recover();
    }
    return this.getSnapshot();
  }

  async getSessionTree(): Promise<SessionTreeResponse> {
    this.touch();
    await this.ensureStarted();
    const [treeRes, entriesRes] = await Promise.all([
      this.rpc!.sendCommand<{ tree?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_tree" }),
      this.rpc!.sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" })
    ]);
    const entries = Array.isArray(entriesRes?.entries) ? entriesRes.entries : [];
    const activeLeafId = (treeRes?.leafId ?? entriesRes?.leafId ?? null) || null;
    this.applyEntriesMeta(entries, activeLeafId);

    const activeBranchIds = new Set<string>();
    const byId = new Map<string, Record<string, unknown>>();
    for (const e of entries) {
      if (typeof e?.id === "string") byId.set(e.id, e);
    }
    let cursor = activeLeafId;
    while (cursor && !activeBranchIds.has(cursor)) {
      activeBranchIds.add(cursor);
      const entry = byId.get(cursor);
      cursor = typeof entry?.parentId === "string" ? entry.parentId : null;
    }

    const timingParents = replyTimingParents(entries);
    const visibleLeafId = activeLeafId ? visibleTreeId(activeLeafId, timingParents) : null;
    const diskTailId = this.diskTailEntryId ? visibleTreeId(this.diskTailEntryId, timingParents) : null;
    const summarizeEntry = (entry: Record<string, unknown>): {
      role: SessionTreeNodeView["role"];
      excerpt: string;
      forkable: boolean;
    } => {
      const type = String(entry.type || "other");
      if (type === "message") {
        const msg = (entry.message as Record<string, unknown> | undefined) ?? {};
        const role = String(msg.role || "");
        if (role === "user") {
          const text = extractDisplayedUserText(msg.content);
          return { role: "user", excerpt: text.slice(0, 140) || "（图片或空白消息）", forkable: true };
        }
        if (role === "assistant") {
          const text = extractTextContent(msg.content).trim();
          return { role: "assistant", excerpt: text.slice(0, 140) || "（助手工具/思考步骤）", forkable: false };
        }
        if (role === "toolResult") {
          const toolName = typeof msg.toolName === "string" ? msg.toolName : "tool";
          return { role: "assistant", excerpt: `工具结果：${toolName}`, forkable: false };
        }
        return { role: "other", excerpt: role || "message", forkable: false };
      }
      if (type === "compaction") {
        const summary = typeof entry.summary === "string" ? entry.summary : "";
        return { role: "compaction", excerpt: summary.slice(0, 120) || "上下文压缩检查点", forkable: false };
      }
      if (type === "branch_summary") {
        const summary = typeof entry.summary === "string" ? entry.summary : "";
        return { role: "branch_summary", excerpt: summary.slice(0, 120) || "分支摘要", forkable: false };
      }
      if (type === "custom" || type === "custom_message") {
        const ct = typeof entry.customType === "string" ? entry.customType : "custom";
        return { role: "custom", excerpt: ct, forkable: false };
      }
      return { role: "other", excerpt: type, forkable: false };
    };

    const rawRoots = Array.isArray(treeRes?.tree) ? treeRes.tree : [];
    const mapNode = (node: Record<string, unknown>, depth: number): SessionTreeNodeView[] => {
      const entry = node.entry && typeof node.entry === "object" ? (node.entry as Record<string, unknown>) : null;
      if (!entry || typeof entry.id !== "string") return [];
      const rawChildren = Array.isArray(node.children) ? (node.children as Array<Record<string, unknown>>) : [];
      if (isReplyTimingEntry(entry)) return rawChildren.flatMap(child => mapNode(child, depth));
      const id = entry.id;
      const summary = summarizeEntry(entry);
      return [{
        id,
        parentId: typeof entry.parentId === "string" ? visibleTreeId(entry.parentId, timingParents) : null,
        type: String(entry.type || "unknown"),
        role: summary.role,
        ...(typeof node.label === "string" && node.label ? { label: node.label } : {}),
        ...(typeof entry.timestamp === "string" ? { timestamp: entry.timestamp } : {}),
        excerpt: summary.excerpt,
        forkable: summary.forkable,
        isActiveLeaf: id === visibleLeafId,
        isDiskTail: id === diskTailId,
        isOnActiveBranch: activeBranchIds.has(id),
        depth,
        children: rawChildren.flatMap(child => mapNode(child, depth + 1))
      }];
    };

    const roots = rawRoots.flatMap(node => mapNode(node, 0));
    return {
      sessionKey: this.sessionKey,
      activeLeafId: visibleLeafId,
      diskTailEntryId: diskTailId,
      isDetachedFromDiskTail: Boolean(visibleLeafId && diskTailId && visibleLeafId !== diskTailId),
      branchCount: this.treeBranchCount,
      roots
    };
  }

  private async runTreeNavigateBridge(
    targetId: string,
    opts?: { summarize?: boolean; customInstructions?: string; label?: string }
  ): Promise<{ leafId: string | null; cancelled: boolean; error?: string }> {
    const reqId = crypto.randomUUID();
    const waitResult = new Promise<{ leafId: string | null; cancelled: boolean; error?: string }>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        this.treeNavWaiters.delete(reqId);
        rejectWait(new Error("切换分支超时，请确认扩展是否正常加载。"));
      }, 65_000);
      this.treeNavWaiters.set(reqId, { resolve: resolveWait, timer });
    });

    const bridgePayload = JSON.stringify({
      reqId,
      targetId,
      summarize: Boolean(opts?.summarize),
      ...(opts?.customInstructions ? { customInstructions: opts.customInstructions } : {}),
      ...(opts?.label ? { label: opts.label } : {})
    });

    try {
      await this.rpc!.sendCommand({
        type: "prompt",
        message: `/${TREE_NAV_COMMAND} ${bridgePayload}`
      });
    } catch (err) {
      const pending = this.treeNavWaiters.get(reqId);
      if (pending) {
        clearTimeout(pending.timer);
        this.treeNavWaiters.delete(reqId);
      }
      throw err;
    }

    return waitResult;
  }

  private async reloadSessionAfterTreeMutation(fallbackLeafId: string | null): Promise<void> {
    const [state, messagesRes, entriesRes, statsRes] = await Promise.allSettled([
      this.rpc!.sendCommand<Record<string, unknown>>({ type: "get_state" }),
      this.rpc!.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }),
      this.rpc!.sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" }),
      this.rpc!.sendCommand<SafeSessionStats>({ type: "get_session_stats" })
    ]);
    if (state.status === "fulfilled" && state.value) this.applyRpcState(state.value);
    if (messagesRes.status === "fulfilled" && Array.isArray(messagesRes.value?.messages)) {
      this.aggregator.loadFromAgentMessages(messagesRes.value.messages);
      const rekeyed = this.turnFiles.rekeyTurns(this.aggregator.getTurns());
      this.aggregator.rehydrateFileChanges((turn) => rekeyed.get(turn.id));
    }
    if (entriesRes.status === "fulfilled" && entriesRes.value) {
      this.applyEntriesMeta(entriesRes.value.entries ?? [], entriesRes.value.leafId ?? fallbackLeafId);
    }
    if (statsRes.status === "fulfilled" && statsRes.value) {
      this.stats = statsRes.value;
    }
    this.broadcastSnapshot();
  }

  private async buildCheckpointPreflightInternal(
    targetTurnId: string,
    expectedLeafId?: string | null,
    expectedPlanFingerprint?: string
  ) {
    if (this.pendingFileFinalize) {
      await this.pendingFileFinalize;
    }
    const blockers: CheckpointBlocker[] = [];
    const turns = this.aggregator.getTurns();
    const targetIdx = turns.findIndex((t) => t.id === targetTurnId);
    if (targetIdx < 0) {
      throw new Error(`找不到目标轮次：${targetTurnId}`);
    }
    const targetTurn = turns[targetIdx]!;
    const tailTurns = turns.slice(targetIdx);
    const tailTurnIds = tailTurns.map((t) => t.id);

    if (tailTurns.some((t) => t.status === "running" || t.status === "waiting_input")) {
      blockers.push({
        code: "busy",
        message: "目标轮次及之后仍有运行中或等待确认的轮次，请等待完成后再执行原子回退。"
      });
    }

    await this.ensureStarted();
    const entriesRes = await this.rpc!
      .sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" })
      .catch(() => null);
    const entries = Array.isArray(entriesRes?.entries) ? entriesRes.entries : [];
    const liveLeafId = typeof entriesRes?.leafId === "string" ? entriesRes.leafId : this.activeLeafId;

    if (expectedLeafId !== undefined && expectedLeafId !== liveLeafId) {
      blockers.push({
        code: "leaf_mismatch",
        message: "会话活跃叶节点自预览后已变化，请重新预览后再确认回退。"
      });
    }

    const targetEntryId = targetTurn.userEntryId ?? null;
    const targetEntry = targetEntryId ? entries.find((e) => e && e.id === targetEntryId) : undefined;
    const targetParentLeafId =
      targetEntry && typeof targetEntry.parentId === "string" && targetEntry.parentId
        ? targetEntry.parentId
        : null;

    if (!targetEntryId || !targetEntry) {
      blockers.push({
        code: "no_parent_leaf",
        message: "目标轮次尚未映射到已持久化的会话树节点，无法执行联合 Checkpoint 回退。"
      });
    } else if (liveLeafId) {
      // Ensure targetEntryId is actually an ancestor of (or equal to) the current active leaf!
      const byId = new Map<string, Record<string, unknown>>();
      for (const e of entries) {
        if (typeof e?.id === "string") byId.set(e.id, e);
      }
      let cursor: string | null = liveLeafId;
      let isAncestor = false;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        if (cursor === targetEntryId) {
          isAncestor = true;
          break;
        }
        const node = byId.get(cursor);
        cursor = node && typeof node.parentId === "string" ? node.parentId : null;
      }
      if (!isAncestor) {
        blockers.push({
          code: "leaf_mismatch",
          message: "仅允许从当前活跃叶节点连续倒序回退；目标轮次不在当前活跃分支上。"
        });
      }
    }

    const readOnlyTools = new Set([
      "read",
      "grep",
      "find",
      "ls",
      "lsp",
      "repo_map",
      "codebase_search",
      "discover_tools",
      "tool_search",
      "task_board",
      "browser_verify",
      "ask_question",
      "plan_ready",
      "web_search",
      "web_fetch"
    ]);
    for (const t of tailTurns) {
      if (!this.turnFiles.hasTurnRecord(t.id)) {
        const hasPotentiallyMutatingTool = (t.toolCalls ?? []).some((tc) => !readOnlyTools.has(tc.toolName));
        if (hasPotentiallyMutatingTool) {
          blockers.push({
            code: "missing_snapshot",
            message: "部分待回退轮次包含写文件或 Shell 工具调用，但其内存快照已因服务重启失效；为保证真原子回退禁止静默跳过磁盘恢复。"
          });
        }
      }
      for (const chg of t.fileChanges ?? []) {
        if (chg.external) {
          blockers.push({
            code: "outside_project",
            path: chg.path,
            message: `轮次包含授权项目外文件修改（${chg.path}），无法执行真原子回退。`
          });
        } else if (!chg.reverted && !chg.revertible) {
          blockers.push({
            code: "unrevertible_change",
            path: chg.path,
            message: `文件 ${chg.path} 标记为不可自动撤销（如仅 Shell 修改或缺失快照），已阻止原子回退。`
          });
        }
      }
    }

    const filePreflight = this.turnFiles.preflightAtomicTailRevert(tailTurnIds);
    const seenBlockerKey = new Set(blockers.map((b) => `${b.code}:${b.path ?? ""}`));
    for (const b of filePreflight.blockers) {
      const k = `${b.code}:${b.path ?? ""}`;
      if (!seenBlockerKey.has(k)) {
        seenBlockerKey.add(k);
        blockers.push(b);
      }
    }

    const planFingerprint = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          activeLeafId: liveLeafId,
          targetParentLeafId,
          tailTurnIds,
          files: filePreflight.planItems.map((item) => [
            item.displayPath,
            item.action,
            item.targetBefore.existed,
            item.targetBefore.sha256 ?? null,
            item.expectedAfter.existed,
            item.expectedAfter.sha256 ?? null
          ])
        })
      )
      .digest("hex")
      .slice(0, 16);

    if (expectedPlanFingerprint !== undefined && expectedPlanFingerprint !== planFingerprint) {
      blockers.push({
        code: "file_conflict",
        message: "联合回退计划自预览后已发生变化，请重新预览后再确认回退。"
      });
    }

    const editorText = targetTurn.userMessage.text || undefined;
    const editorImages = targetTurn.userMessage.images?.length ? targetTurn.userMessage.images : undefined;
    return {
      preview: {
        canRevert: blockers.length === 0 && Boolean(targetEntryId),
        targetTurnId,
        targetEntryId,
        targetParentLeafId,
        activeLeafId: liveLeafId,
        planFingerprint,
        tailTurnIds,
        tailTurnCount: tailTurnIds.length,
        plannedFiles: filePreflight.plannedFiles,
        blockers,
        ...(editorText ? { editorText } : {})
      } satisfies CheckpointPreviewResponse,
      filePreflight,
      editorImages
    };
  }

  async previewCheckpointRevert(targetTurnId: string): Promise<CheckpointPreviewResponse> {
    this.touch();
    if (this.isBusy || this.revertInFlight || this.treeNavInFlight || Boolean(this.tuiTerminalId)) {
      return {
        canRevert: false,
        targetTurnId,
        targetEntryId: null,
        targetParentLeafId: null,
        activeLeafId: this.activeLeafId,
        tailTurnIds: [],
        tailTurnCount: 0,
        plannedFiles: [],
        blockers: [
          {
            code: "busy",
            message: "当前会话正在生成、排队或等待交互确认，请等待空闲后再预览联合回退。"
          }
        ]
      };
    }
    const { preview } = await this.buildCheckpointPreflightInternal(targetTurnId);
    return preview;
  }

  /**
   * §7.2 True Atomic Joint Checkpoint Revert:
   * Phase 1 preflights 100% of affected files & active leaf ancestry (0 bytes written on any conflict).
   * Phase 2 writes a crash-recovery journal, restores all files, and rewinds session leaf to parentId.
   * If tree navigation fails or cancels, compensates all mutated files back to exact pre-rollback bytes.
   */
  async executeAtomicCheckpointRevert(req: CheckpointRevertRequest): Promise<CheckpointRevertResponse> {
    this.touch();
    const turnId = typeof req.turnId === "string" ? req.turnId.trim() : "";
    if (!turnId) {
      throw new Error("请提供要回退的目标轮次 ID。");
    }
    if (
      this.revertInFlight ||
      this.treeNavInFlight ||
      this.treeNavWaiters.size > 0 ||
      this.inFlightRequests.size > 0 ||
      this.isBusy ||
      this.aggregator.hasActiveTurn() ||
      Boolean(this.tuiTerminalId)
    ) {
      throw new TurnBusyError("请等待当前生成、队列、压缩、子 Agent 或交互确认完成后再执行原子回退。");
    }

    if (req.expectedLeafId === undefined) {
      throw new FileConflictError("缺少预览叶节点指纹（expectedLeafId），请先预览后再确认原子回退。");
    }

    const mode: "conversation" | "both" = req.mode === "conversation" ? "conversation" : "both";
    this.revertInFlight = true;
    try {
      const { preview, filePreflight, editorImages } = await this.buildCheckpointPreflightInternal(
        turnId,
        req.expectedLeafId,
        mode === "both" ? req.planFingerprint : undefined
      );
      if (mode === "conversation") {
        const structuralBlocker = preview.blockers.find(
          (b) => b.code === "busy" || b.code === "no_parent_leaf" || b.code === "leaf_mismatch"
        );
        if (!preview.targetEntryId || structuralBlocker) {
          const err = new FileConflictError(
            structuralBlocker?.message || "原提问或会话已变化，请刷新后重试。"
          ) as FileConflictError & { blockers?: CheckpointBlocker[] };
          if (structuralBlocker) err.blockers = [structuralBlocker];
          throw err;
        }
        const navResult = await this.runTreeNavigateBridge(preview.targetEntryId, { summarize: false });
        if (navResult.error || navResult.cancelled) {
          throw new FileConflictError(navResult.error || "分支树回退被取消。");
        }
        if ((navResult.leafId ?? null) !== (preview.targetParentLeafId ?? null)) {
          throw new FileConflictError("未能确认回退位置，请刷新会话后重试。");
        }
        await this.reloadSessionAfterTreeMutation(navResult.leafId ?? preview.targetParentLeafId ?? null);
        return {
          ok: true,
          checkpointId: `conv-${crypto.randomUUID()}`,
          revertedTurnIds: preview.tailTurnIds,
          revertedPaths: [],
          activeLeafId: this.activeLeafId,
          ...(preview.editorText ? { editorText: preview.editorText } : {}),
          ...(editorImages?.length ? { editorImages } : {}),
          snapshot: this.getSnapshot()
        };
      }

      if (!preview.canRevert || !preview.targetEntryId || !filePreflight.ok) {
        const err = new FileConflictError(
          preview.blockers[0]?.message || "联合 Checkpoint 预检未通过，已取消全部写入。"
        ) as FileConflictError & { blockers?: CheckpointBlocker[] };
        err.blockers = preview.blockers;
        throw err;
      }

      const applied = this.turnFiles.applyAtomicTailPlan(filePreflight.planItems, {
        journalDir: this.options.checkpointJournalDir,
        sessionKey: this.sessionKey,
        originalLeafId: preview.activeLeafId,
        targetLeafId: preview.targetParentLeafId
      });

      let navResult: { leafId: string | null; cancelled: boolean; error?: string };
      try {
        navResult = await this.runTreeNavigateBridge(preview.targetEntryId, { summarize: false });
      } catch (err) {
        const comp = this.turnFiles.compensateAtomicTailPlan(applied.mutatedItems, applied.journalPath);
        const compNote = comp.ok ? "已自动补偿恢复全部磁盘文件。" : `部分文件补偿失败（请检查恢复日志）：${comp.failedPaths.join(", ")}`;
        throw new Error(`会话分支树回退失败：${err instanceof Error ? err.message : String(err)}；${compNote}`);
      }

      if (
        navResult.error ||
        navResult.cancelled ||
        (navResult.leafId ?? null) !== (preview.targetParentLeafId ?? null)
      ) {
        const comp = this.turnFiles.compensateAtomicTailPlan(applied.mutatedItems, applied.journalPath);
        const compNote = comp.ok ? "已自动补偿恢复全部磁盘文件。" : `部分文件补偿失败：${comp.failedPaths.join(", ")}`;
        throw new FileConflictError(
          `${navResult.error || (navResult.cancelled ? "分支树回退被取消" : "未能确认分支树回退位置")}；${compNote}`
        );
      }

      this.turnFiles.commitAtomicTailPlan(filePreflight.planItems, applied.journalPath);
      await this.reloadSessionAfterTreeMutation(navResult.leafId ?? preview.targetParentLeafId ?? null);

      return {
        ok: true,
        checkpointId: applied.checkpointId,
        revertedTurnIds: preview.tailTurnIds,
        revertedPaths: applied.revertedPaths,
        activeLeafId: this.activeLeafId,
        ...(preview.editorText ? { editorText: preview.editorText } : {}),
        ...(editorImages?.length ? { editorImages } : {}),
        snapshot: this.getSnapshot()
      };
    } finally {
      this.revertInFlight = false;
    }
  }

  async rewindAndResend(req: ResendRequest): Promise<ResendResult> {
    const turn = this.aggregator.getTurnById(req.turnId);
    if (!req.message.trim() || !req.expectedLeafId || !req.entryId || turn?.userEntryId !== req.entryId) {
      throw new FileConflictError("原提问或会话已变化，请刷新后重试。");
    }
    const images = turn.userMessage.images;
    let revertedPaths: string[] = [];
    if (req.mode === "both") {
      if (!req.planFingerprint) throw new FileConflictError("请先预览文件改动。");
      const result = await this.executeAtomicCheckpointRevert(req);
      revertedPaths = result.revertedPaths;
    } else if (req.mode === "conversation") {
      const result = await this.navigateTree({ targetId: req.entryId, summarize: false }, req.expectedLeafId);
      if (result.cancelled) throw new FileConflictError("回退已取消，未发送。");
    } else {
      throw new Error("请选择回退范围。");
    }
    // Keep rewind and dispatch in one request. Another tab must not insert a turn
    // between them, and a rejected prompt must never retry the file rollback.
    try {
      await this.sendPrompt({ message: req.message, images, clientRequestId: crypto.randomUUID() });
      return { sent: true, revertedPaths, snapshot: this.getSnapshot() };
    } catch {
      return { sent: false, revertedPaths, snapshot: this.getSnapshot() };
    }
  }

  async navigateTree(req: TreeNavigateRequest, expectedLeafId?: string): Promise<TreeNavigateResponse> {
    this.touch();
    const targetId = typeof req.targetId === "string" ? req.targetId.trim() : "";
    if (!targetId) {
      throw new Error("请提供目标分支节点 ID。");
    }
    if (
      this.treeNavInFlight ||
      this.treeNavWaiters.size > 0 ||
      this.inFlightRequests.size > 0 ||
      this.isBusy ||
      Boolean(this.tuiTerminalId)
    ) {
      throw new TurnBusyError("请等待当前生成、队列、压缩、子 Agent 或交互确认完成后再切换分支节点。");
    }

    this.treeNavInFlight = true;
    try {
      await this.ensureStarted();

      const preEntries = await this.rpc!
        .sendCommand<{ entries?: Array<Record<string, unknown>>; leafId?: string | null }>({ type: "get_entries" })
        .catch(() => null);
      const targetEntry = preEntries?.entries?.find((e) => e && e.id === targetId);
      if (expectedLeafId !== undefined && (
        preEntries?.leafId !== expectedLeafId || targetEntry?.type !== "message" ||
        (targetEntry.message as { role?: string } | undefined)?.role !== "user" ||
        !activeBranch(preEntries.entries ?? [], expectedLeafId).some(entry => entry.id === targetId)
      )) {
        throw new FileConflictError("原提问或会话已变化，请刷新后重试。");
      }
      if (!targetEntry) {
        throw new Error(`找不到目标分支节点：${targetId}`);
      }
      let editorText: string | undefined;
      let editorImages: ImageContent[] | undefined;
      if (targetEntry.type === "message") {
        const msg = (targetEntry.message as Record<string, unknown> | undefined) ?? {};
        if (msg.role === "user") {
          editorText = extractDisplayedUserText(msg.content);
          editorImages = extractImagesContent(msg.content);
        }
      } else if (targetEntry.type === "custom_message") {
        editorText = extractTextContent(targetEntry.content);
      }

      const nativeTargetId = expectedLeafId === undefined ? treeTargetWithReplyTiming(targetId, preEntries?.entries ?? []) : targetId;
      const navResult = await this.runTreeNavigateBridge(nativeTargetId, {
        summarize: Boolean(req.summarize),
        customInstructions: req.customInstructions,
        label: req.label
      });
      if (navResult.error) {
        throw new Error(navResult.error);
      }

      await this.reloadSessionAfterTreeMutation(navResult.leafId ?? null);
      if (expectedLeafId !== undefined && !navResult.cancelled && navResult.leafId !== (targetEntry.parentId ?? null)) {
        throw new FileConflictError("未能确认回退位置，已停止发送。");
      }

      return {
        cancelled: navResult.cancelled,
        leafId: this.activeLeafId,
        diskTailEntryId: this.diskTailEntryId,
        ...(editorText ? { editorText } : {}),
        ...(editorImages?.length ? { editorImages } : {}),
        snapshot: this.getSnapshot()
      };
    } finally {
      this.treeNavInFlight = false;
    }
  }

  async recover(): Promise<SessionSnapshot> {
    this.touch();
    if (this.tuiTerminalId) {
      throw new Error("当前会话正由工作台 Pi TUI 接管，请先归还 Web 控制权");
    }
    await this.ensureStarted();
    this.dispatchNextFollowUp();
    return this.getSnapshot();
  }

  async shutdown(reason: "reclaimed" | "stopped" = "stopped"): Promise<void> {
    if (reason === "stopped") {
      this.disposed = true;
      this.processState = reason;
    }
    if (this.stopPromise) return this.stopPromise;
    this.clearPendingToolUpdate();
    this.autoTitleController?.abort();
    this.autoTitleController = null;
    this.tuiTerminalId = undefined;
    this.clearAllDialogs();
    this.treeNavInFlight = false;
    for (const waiter of this.treeNavWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ leafId: null, cancelled: true, error: "会话已关闭" });
    }
    this.treeNavWaiters.clear();
    for (const waiter of this.contextInspectWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.contextInspectWaiters.clear();
    for (const waiter of this.handoffWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ error: "会话已关闭" });
    }
    this.handoffWaiters.clear();
    for (const waiter of this.permissionWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.permissionWaiters.clear();
    for (const waiter of this.goalStatusWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
    this.goalStatusWaiters.clear();
    const cancellingSubagents = this.cancelPendingSubagentRequests();
    const stoppingBg = this.options.bgProcesses?.stopSession(this.sessionKey);
    if (reason === "stopped") {
      this.options.osSandbox?.cleanupSession(this.sessionKey);
      this.unsubscribeBgProcesses?.();
      this.unsubscribeBgProcesses = undefined;
    }
    this.processState = reason;
    // Aborting the title probe initiates shutdown; the child can still hold the workspace cwd.
    const stopped = Promise.all([this.rpc?.shutdown(), cancellingSubagents, stoppingBg, this.autoTitleTask]).then(() => {});
    this.stopPromise = stopped.finally(() => {
      this.rpc = null;
      this.stopPromise = null;
      this.isStreaming = false;
      this.isCompacting = false;
      this.isRetrying = false;
      if (this.processState === "stopped") {
        this.turnFiles.clear();
        if (this.snapDir) {
          try { rmSync(this.snapDir, { recursive: true, force: true }); } catch {}
          this.snapDir = undefined;
        }
      }
      if (this.processState === "reclaimed") this.emitStatusPatch();
    });
    await this.stopPromise;
  }
}
