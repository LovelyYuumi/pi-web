import type { RecordedEditTarget } from "./workspace-inspector.js";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { PiRpcProcess, type RpcExtensionUIRequestRecord } from "../pi/rpc-process.js";
import { readPiModelSettings } from "../pi/settings-store.js";
import { IMAGE_COMMAND, findSkillInvocation, imageCommandPrompt, removePromptToken } from "../shared/prompt-invocations.js";
import {
  sanitizeModelInfo,
  type ActiveSessionSummary,
  type ExtensionDialogRequest,
  type ExtensionDialogResponsePayload,
  type ExtensionNotification,
  type ExtensionWidget,
  type ImageContent,
  type ProjectTrustNotice,
  type RawPiModel,
  type SafeCommandInfo,
  type SafeModelInfo,
  type SafeSessionStats,
  type SessionProcessState,
  type SessionQueueState,
  type SessionSnapshot,
  type ThinkingLevel,
  type WsServerMessage
} from "../shared/types.js";
import { TurnAggregator } from "./turn-aggregator.js";
import { imageGenerationExtension } from "../pi/image-generation.js";
import { ANTIGRAVITY_POLICY_STATUS, ANTIGRAVITY_PROVIDER, allowsStudioModel } from "../../extensions/antigravity-policy.mjs";

export interface SessionRuntimeOptions {
  sessionKey: string;
  projectId: string;
  cwd: string;
  projectName: string;
  piBin: string;
  sessionFile?: string;
  sessionDir?: string;
  agentDir?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  extraSystemPrompt?: string;
  trustNotice?: ProjectTrustNotice;
}

const KNOWN_DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
const KNOWN_FIRE_AND_FORGET_METHODS = new Set(["notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]);
const MAX_NOTIFICATIONS = 25;
const MAX_REQUEST_CACHE = 200;
const antigravityPolicyExtension = fileURLToPath(new URL("../../extensions/antigravity-policy.mjs", import.meta.url));
const ANTIGRAVITY_MODEL_ERROR = "Pi Studio 仅通过 Antigravity ACP 使用 Gemini 模型。请选择可用的 Gemini 模型。";
const ANTIGRAVITY_PERMISSION_ERROR = "无法确认 Antigravity 的普通审批模式。请更新 Antigravity ACP 扩展后重试。";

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
  readonly projectName: string;
  private readonly options: SessionRuntimeOptions;

  private rpc: PiRpcProcess | null = null;
  private readonly aggregator: TurnAggregator;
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
  private isRetrying = false;
  private antigravityPolicyReady = false;
  private queue: SessionQueueState = { steering: [], followUp: [] };
  private pendingDialogs = new Map<string, ExtensionDialogRequest>();
  private dialogTimers = new Map<string, NodeJS.Timeout>();
  private extensionStatuses: Record<string, string> = {};
  private extensionWidgets = new Map<string, ExtensionWidget>();
  private notifications: ExtensionNotification[] = [];

  private requestDedupe = new Map<string, { disposition: string; turnId?: string }>();
  private inFlightRequests = new Map<string, Promise<{ disposition: string; deduplicated?: boolean }>>();
  private seq = 0;
  private runEpoch = 0;
  private startPromise: Promise<void> | null = null;
  private disposed = false;
  private pendingReloadAfterIdle = false;
  private tuiTerminalId: string | undefined;
  lastActivityAt = Date.now();

  constructor(options: SessionRuntimeOptions) {
    super();
    this.sessionKey = options.sessionKey;
    this.projectId = options.projectId;
    this.cwd = options.cwd;
    this.aggregator = new TurnAggregator({
      resolveEditTarget: (path) => {
        try { return realpathSync.native(resolve(this.cwd, path)); } catch { return undefined; }
      }
    });
    this.projectName = options.projectName;
    this.sessionFile = options.sessionFile;
    this.options = options;
  }

  get isBusy(): boolean {
    return Boolean(this.tuiTerminalId || this.extensionStatuses["pi-studio-image"]) || this.isStreaming || this.aggregator.isImageCommandRunning
      || this.isCompacting || this.isRetrying || this.pendingDialogs.size > 0;
  }

  get waitingInput(): boolean {
    return this.pendingDialogs.size > 0;
  }

  get canMoveSession(): boolean {
    return !this.isBusy && !this.startPromise && !this.inFlightRequests.size;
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

  get currentProcessState(): SessionProcessState {
    return this.processState;
  }

  touch(): void {
    this.lastActivityAt = Date.now();
    this.emit("activity", this.sessionKey);
  }

  async attachViewer(): Promise<void> {
    this.touch();
    if (!this.tuiTerminalId) await this.ensureStarted();
  }

  async ensureStarted(): Promise<void> {
    if (this.disposed) {
      throw new Error("会话已关闭");
    }
    if (this.tuiTerminalId) {
      throw new Error("当前会话正由工作台 Pi TUI 接管，请先归还 Web 控制权");
    }
    if (this.rpc?.isAlive && this.processState === "ready") {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.spawnAndSync().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async spawnAndSync(): Promise<void> {
    this.runEpoch++;
    this.processState = "starting";
    this.processError = undefined;
    this.isStreaming = false;
    this.isCompacting = false;
    this.isRetrying = false;
    this.antigravityPolicyReady = false;
    delete this.extensionStatuses["pi-studio-image"];
    this.clearAllDialogs();

    const rpc = new PiRpcProcess({
      piBin: this.options.piBin,
      cwd: this.cwd,
      sessionFile: this.sessionFile,
      sessionDir: this.options.sessionDir,
      agentDir: this.options.agentDir,
      extraArgs: [
        ...(this.options.extraSystemPrompt ? ["--append-system-prompt", this.options.extraSystemPrompt] : []),
        ...(!this.options.offline ? ["--extension", imageGenerationExtension, "--extension", antigravityPolicyExtension] : [])
      ],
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
      this.processState = "ready";
      this.touch();
      this.broadcastSnapshot();
    } catch (err) {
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

    const [modelsRes, levelsRes, commandsRes, messagesRes, statsRes] = await Promise.allSettled([
      rpc.sendCommand<{ models?: RawPiModel[] }>({ type: "get_available_models" }),
      rpc.sendCommand<{ levels?: ThinkingLevel[] }>({ type: "get_available_thinking_levels" }),
      rpc.sendCommand<{ commands?: Array<Record<string, unknown>> }>({ type: "get_commands" }),
      rpc.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }),
      rpc.sendCommand<SafeSessionStats>({ type: "get_session_stats" })
    ]);

    if (modelsRes.status === "fulfilled" && Array.isArray(modelsRes.value?.models)) {
      this.availableModels = modelsRes.value.models
        .filter(allowsStudioModel)
        .map((m) => sanitizeModelInfo(m))
        .filter((m): m is SafeModelInfo => Boolean(m));
    }
    if (levelsRes.status === "fulfilled" && Array.isArray(levelsRes.value?.levels)) {
      this.availableThinkingLevels = levelsRes.value.levels;
    }
    if (commandsRes.status === "fulfilled" && Array.isArray(commandsRes.value?.commands)) {
      this.commands = commandsRes.value.commands.filter((c) => c.name !== "cancel-image").map((c) => ({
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
    }
    if (statsRes.status === "fulfilled" && statsRes.value) {
      this.stats = statsRes.value;
    }
    this.enabledModels = readPiModelSettings(this.options.agentDir).enabledModels;
  }

  private applyRpcState(state: Record<string, unknown>): void {
    if (typeof state.sessionId === "string") this.sessionId = state.sessionId;
    if (typeof state.sessionFile === "string") this.sessionFile = state.sessionFile;
    if (typeof state.sessionName === "string") this.sessionName = state.sessionName;
    if (state.model && typeof state.model === "object") {
      this.model = sanitizeModelInfo(state.model as RawPiModel);
    }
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
    const turns = this.aggregator.getTurns();
    const last = turns[turns.length - 1];
    if (!last) return "空闲";
    if (last.status === "interrupted") return "已中断";
    if (last.status === "error") return "出错";
    if (last.status === "completed") return "已完成";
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
      availableModels: this.availableModels,
      enabledModels: [...this.enabledModels],
      thinkingLevel: this.thinkingLevel,
      availableThinkingLevels: this.availableThinkingLevels,
      commands: this.commands,
      isStreaming: this.isStreaming,
      isCompacting: this.isCompacting,
      isRetrying: this.isRetrying,
      statusLabel: this.computeStatusLabel(),
      turns: this.aggregator.getTurns(),
      queue: {
        steering: [...this.queue.steering],
        followUp: [...this.queue.followUp]
      },
      pendingDialogs: Array.from(this.pendingDialogs.values()),
      extensionStatuses: { ...this.extensionStatuses },
      extensionWidgets: Array.from(this.extensionWidgets.values()),
      notifications: [...this.notifications],
      stats: this.stats,
      trustNotice: this.options.trustNotice,
      tuiTerminalId: this.tuiTerminalId,
      seq: this.seq
    };
  }

  getFileEdits(turnId: string, absolutePath: string, target: RecordedEditTarget) {
    return this.aggregator.getFileEdits(turnId, absolutePath, this.cwd, target);
  }

  getToolOutputSlice(toolCallId: string, offset = 0, limit = 16 * 1024) {
    return this.aggregator.getToolOutputSlice(toolCallId, offset, limit);
  }

  private nextSeq(): number {
    return ++this.seq;
  }

  private emitWs(msg: WsServerMessage): void {
    this.emit("broadcast", msg);
  }

  private broadcastSnapshot(): void {
    this.emitWs({
      type: "snapshot",
      sessionKey: this.sessionKey,
      snapshot: this.getSnapshot()
    });
  }

  private handlePiEvent(event: Record<string, unknown>): void {
    this.touch();
    const type = typeof event.type === "string" ? event.type : "";

    if (type === "agent_start") {
      this.runEpoch++;
      this.isStreaming = true;
      this.isRetrying = false;
    } else if (type === "agent_end") {
      if (event.willRetry) {
        this.isRetrying = true;
      }
    } else if (type === "agent_settled") {
      this.isStreaming = false;
      this.isRetrying = false;
      void this.refreshStateAndStatsAfterSettle();
    } else if (type === "compaction_start") {
      this.isCompacting = true;
    } else if (type === "compaction_end") {
      this.isCompacting = false;
      if (event.willRetry) {
        this.isRetrying = true;
      }
    } else if (type === "auto_retry_start") {
      this.isRetrying = true;
    } else if (type === "auto_retry_end") {
      if (event.success === false) {
        this.isRetrying = false;
      }
    } else if (type === "queue_update") {
      this.queue = {
        steering: Array.isArray(event.steering) ? event.steering.map(String) : [],
        followUp: Array.isArray(event.followUp) ? event.followUp.map(String) : []
      };
      this.emitWs({
        type: "queue_update",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        queue: {
          steering: [...this.queue.steering],
          followUp: [...this.queue.followUp]
        }
      });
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

    const res = this.aggregator.applyPiEvent(event, this.model);
    if (res.finalizedTurn) {
      this.emitWs({
        type: "turn_upsert",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turn: res.finalizedTurn,
        statusLabel: this.computeStatusLabel(),
        isStreaming: this.isStreaming,
        isCompacting: this.isCompacting,
        isRetrying: this.isRetrying
      });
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
    } else if (res.updatedTurn) {
      this.emitWs({
        type: "turn_upsert",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        turn: res.updatedTurn,
        statusLabel: this.computeStatusLabel(),
        isStreaming: this.isStreaming,
        isCompacting: this.isCompacting,
        isRetrying: this.isRetrying
      });
    }
    const finished = res.updatedTurn;
    if ((type === "agent_settled" || (type === "message_end" && finished?.userMessage.kind === "command"))
      && finished?.completedAt && (finished.status === "completed" || finished.status === "error" || finished.status === "interrupted")) {
      if (type === "message_end") void this.refreshStateAndStatsAfterSettle();
      this.emitWs({
        type: "task_finished", sessionKey: this.sessionKey, sessionId: this.sessionId, projectId: this.projectId,
        projectName: this.projectName, finishedAt: finished.completedAt, outcome: finished.status
      });
    }
  }

  private async refreshStateAndStatsAfterSettle(): Promise<void> {
    if (!this.rpc?.isAlive) return;
    const epoch = this.runEpoch;
    try {
      const [state, stats] = await Promise.all([
        this.rpc.sendCommand<Record<string, unknown>>({ type: "get_state" }),
        this.rpc.sendCommand<SafeSessionStats>({ type: "get_session_stats" })
      ]);
      if (epoch !== this.runEpoch) return;
      if (state) this.applyRpcState(state);
      if (stats) this.stats = stats;
      this.emitWs({
        type: "state_patch",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        patch: {
          sessionId: this.sessionId,
          sessionFile: this.sessionFile,
          sessionName: this.sessionName,
          model: this.model,
          thinkingLevel: this.thinkingLevel,
          isStreaming: this.isStreaming,
          isCompacting: this.isCompacting,
          isRetrying: this.isRetrying,
          statusLabel: this.computeStatusLabel(),
          stats: this.stats
        }
      });
      if (this.pendingReloadAfterIdle && !this.isBusy) {
        this.pendingReloadAfterIdle = false;
        void this.reloadForConfigChange();
      }
    } catch {
      // Ignore post-settle refresh failure if process just exited
    }
  }

  private handleExtensionUIRequest(req: RpcExtensionUIRequestRecord): void {
    this.touch();
    const method = req.method;

    if (KNOWN_DIALOG_METHODS.has(method)) {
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
        dialog = {
          id: req.id,
          method: "confirm",
          title: String(req.title || "请确认"),
          message: String(req.message || ""),
          timeout: typeof req.timeout === "number" ? req.timeout : undefined,
          createdAt: now
        };
      } else if (method === "input") {
        dialog = {
          id: req.id,
          method: "input",
          title: String(req.title || "请输入"),
          placeholder: typeof req.placeholder === "string" ? req.placeholder : undefined,
          timeout: typeof req.timeout === "number" ? req.timeout : undefined,
          createdAt: now
        };
      } else {
        dialog = {
          id: req.id,
          method: "editor",
          title: String(req.title || "编辑文本"),
          prefill: typeof req.prefill === "string" ? req.prefill : undefined,
          createdAt: now
        };
      }

      this.pendingDialogs.set(dialog.id, dialog);
      const timeoutMs = "timeout" in dialog ? dialog.timeout : undefined;
      if (timeoutMs && timeoutMs > 0) {
        const timer = setTimeout(() => {
          this.pendingDialogs.delete(dialog.id);
          this.dialogTimers.delete(dialog.id);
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
        if (key === ANTIGRAVITY_POLICY_STATUS) {
          this.antigravityPolicyReady = req.statusText === "ready";
          return;
        }
        if (typeof req.statusText === "string" && req.statusText.length > 0) {
          this.extensionStatuses[key] = req.statusText;
        } else {
          delete this.extensionStatuses[key];
        }
        this.emitWs({
          type: "extension_ui",
          sessionKey: this.sessionKey,
          seq: this.nextSeq(),
          action: "setStatus",
          payload: { statusKey: key, statusText: req.statusText }
        });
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
  }

  private clearAllDialogs(): void {
    for (const timer of this.dialogTimers.values()) {
      clearTimeout(timer);
    }
    this.dialogTimers.clear();
    this.pendingDialogs.clear();
  }

  async sendPrompt(params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp";
    clientRequestId?: string;
  }): Promise<{ disposition: string; deduplicated?: boolean }> {
    this.touch();
    if (params.clientRequestId && this.requestDedupe.has(params.clientRequestId)) {
      const prev = this.requestDedupe.get(params.clientRequestId)!;
      return { disposition: prev.disposition, deduplicated: true };
    }
    if (params.clientRequestId && this.inFlightRequests.has(params.clientRequestId)) {
      const existing = await this.inFlightRequests.get(params.clientRequestId)!;
      return { disposition: existing.disposition, deduplicated: true };
    }

    const work = this.executeSendPrompt(params);
    if (params.clientRequestId) {
      this.inFlightRequests.set(params.clientRequestId, work);
    }
    try {
      return await work;
    } finally {
      if (params.clientRequestId) {
        this.inFlightRequests.delete(params.clientRequestId);
      }
    }
  }

  private async executeSendPrompt(params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp";
    clientRequestId?: string;
  }): Promise<{ disposition: string; deduplicated?: boolean }> {
    await this.ensureStarted();
    const rpc = this.rpc!;
    const description = imageCommandPrompt(params.message);
    const body = description ?? params.message;
    const skill = findSkillInvocation(body, (name) => this.commands.some((command) =>
      command.source === "skill" && command.name === `skill:${name}`));
    const imageCommand = description !== undefined && !skill;
    let msg = params.message;
    if (skill) {
      const args = removePromptToken(body, skill).body.trim();
      if (description !== undefined && !args) throw new Error("图片描述须为 1–4000 个字符。");
      const skillArgs = description === undefined ? args : `${IMAGE_COMMAND} ${args}`;
      msg = `/skill:${skill.name}${skillArgs ? ` ${skillArgs}` : ""}`;
    } else if (imageCommand) {
      msg = description ? `${IMAGE_COMMAND} ${description}` : IMAGE_COMMAND;
    }
    const isSlash = !skill && msg.trim().startsWith("/");
    if (this.extensionStatuses["pi-studio-image"] || this.aggregator.isImageCommandRunning) {
      throw new Error("请等当前图片生成结束。");
    }
    if (description !== undefined && !this.commands.some((command) => command.name === "generate-image")) {
      throw new Error("此会话未启用图片生成。");
    }
    if (imageCommand && params.images?.length) throw new Error("直接生图命令只接收文字描述。");
    if (imageCommand && this.isBusy) throw new Error("请等当前任务结束后再生成图片。");
    if (/^\/(?:antigravity-acp|gemini-acp)\s+(?:setup|qualify|permissions)(?=\s|$)/.test(msg.trim())) {
      throw new Error("Pi Studio 的 Antigravity 会话使用普通审批模式。");
    }
    if (!imageCommand) await this.assertActiveModelPolicy(rpc);

    let effectiveBehavior = params.streamingBehavior;
    if (this.isStreaming && !isSlash && !effectiveBehavior) {
      effectiveBehavior = "followUp";
    }

    const beforeNotifications = this.notifications.length;
    const beforeStreaming = this.isStreaming;

    // Show an immediate turn for normal prompts and the image-only command.
    let optimisticTurnId: string | undefined;
    if (!beforeStreaming && (!isSlash || imageCommand)) {
      const turn = this.aggregator.beginOptimisticTurn(msg, params.images, imageCommand ? "command" : "user");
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

    try {
      const data = await rpc.sendCommand<{ disposition: "started" | "queued" | "handled" }>({
        type: "prompt",
        message: msg,
        ...(params.images?.length ? { images: params.images } : {}),
        ...(effectiveBehavior ? { streamingBehavior: effectiveBehavior } : {})
      });

      const disposition = data?.disposition || "started";
      if (params.clientRequestId) {
        this.requestDedupe.set(params.clientRequestId, { disposition, turnId: optimisticTurnId });
        if (this.requestDedupe.size > MAX_REQUEST_CACHE) {
          const firstKey = this.requestDedupe.keys().next().value;
          if (firstKey) this.requestDedupe.delete(firstKey);
        }
      }

      if (disposition === "handled" && !imageCommand) {
        // Extension command handled locally with no LLM run: do NOT wait for agent_settled
        const newNotes = this.notifications.slice(beforeNotifications).map((n) => n.message);
        const feedback = newNotes.length > 0 ? newNotes.join("\n") : `已执行扩展命令 ${msg.trim()}`;
        const cmdTurn = this.aggregator.recordHandledCommand(msg.trim(), feedback);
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
    } catch (err) {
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
    }
  }

  async abortAndClearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
    this.touch();
    if (!this.rpc?.isAlive) {
      throw new Error("Pi 进程未运行");
    }
    if (this.extensionStatuses["pi-studio-image"] || this.aggregator.isImageCommandRunning) {
      await this.rpc.sendCommand({ type: "prompt", message: "/cancel-image" });
      return { steering: [], followUp: [] };
    }
    const cleared = await this.rpc.sendCommand<{ steering?: string[]; followUp?: string[] }>({
      type: "clear_queue"
    });
    const steering = Array.isArray(cleared?.steering) ? cleared.steering : [];
    const followUp = Array.isArray(cleared?.followUp) ? cleared.followUp : [];
    this.queue = { steering: [], followUp: [] };
    this.emitWs({
      type: "queue_update",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      queue: { steering: [], followUp: [] }
    });

    // Resolve any pending dialogs on abort by cancelling them so abort isn't blocked
    for (const dialogId of Array.from(this.pendingDialogs.keys())) {
      this.rpc.sendExtensionUIResponse({ type: "extension_ui_response", id: dialogId, cancelled: true });
      const timer = this.dialogTimers.get(dialogId);
      if (timer) clearTimeout(timer);
      this.dialogTimers.delete(dialogId);
      this.pendingDialogs.delete(dialogId);
      this.emitWs({
        type: "dialog_resolved",
        sessionKey: this.sessionKey,
        seq: this.nextSeq(),
        dialogId
      });
    }

    await this.rpc.sendCommand({ type: "abort" }, 15_000);
    this.runEpoch++;
    this.isStreaming = false;
    this.isRetrying = false;
    return { steering, followUp };
  }

  respondExtensionDialog(dialogId: string, response: ExtensionDialogResponsePayload): boolean {
    this.touch();
    const dialog = this.pendingDialogs.get(dialogId);
    if (!dialog || !this.rpc?.isAlive) return false;

    const timer = this.dialogTimers.get(dialogId);
    if (timer) clearTimeout(timer);
    this.dialogTimers.delete(dialogId);
    this.pendingDialogs.delete(dialogId);

    this.rpc.sendExtensionUIResponse({
      type: "extension_ui_response",
      id: dialogId,
      ...response
    });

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

  async setModel(provider: string, modelId: string): Promise<SafeModelInfo> {
    this.touch();
    await this.ensureStarted();
    this.assertModelPolicy({ provider, id: modelId });
    const raw = await this.rpc!.sendCommand<RawPiModel>({ type: "set_model", provider, modelId });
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
    if (state) this.applyRpcState(state);
    if (stats) this.stats = stats;
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: {
        model: this.model,
        thinkingLevel: this.thinkingLevel,
        availableThinkingLevels: this.availableThinkingLevels,
        stats: this.stats
      }
    });
    if (!this.model) throw new Error("切换模型失败");
    return this.model;
  }

  async setThinkingLevel(level: ThinkingLevel): Promise<ThinkingLevel> {
    this.touch();
    await this.ensureStarted();
    await this.rpc!.sendCommand({ type: "set_thinking_level", level });
    this.thinkingLevel = level;
    this.emitWs({
      type: "state_patch",
      sessionKey: this.sessionKey,
      seq: this.nextSeq(),
      patch: { thinkingLevel: this.thinkingLevel }
    });
    return level;
  }

  async setSessionName(name: string): Promise<void> {
    this.touch();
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

  async compact(customInstructions?: string): Promise<void> {
    this.touch();
    await this.ensureStarted();
    await this.assertActiveModelPolicy(this.rpc!);
    this.isCompacting = true;
    this.emitStatusPatch();
    try {
      await this.rpc!.sendCommand({ type: "compact", customInstructions }, 60_000);
      const [messagesRes, statsRes] = await Promise.allSettled([
        this.rpc!.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }),
        this.rpc!.sendCommand<SafeSessionStats>({ type: "get_session_stats" })
      ]);
      if (messagesRes.status === "fulfilled" && Array.isArray(messagesRes.value?.messages)) {
        this.aggregator.loadFromAgentMessages(messagesRes.value.messages);
      }
      if (statsRes.status === "fulfilled" && statsRes.value) {
        this.stats = statsRes.value;
      }
    } finally {
      this.isCompacting = false;
      this.broadcastSnapshot();
    }
  }

  private assertModelPolicy(model: RawPiModel): void {
    if (!allowsStudioModel(model)) throw new Error(ANTIGRAVITY_MODEL_ERROR);
    if (model.provider === ANTIGRAVITY_PROVIDER && !this.antigravityPolicyReady) throw new Error(ANTIGRAVITY_PERMISSION_ERROR);
  }

  private async assertActiveModelPolicy(rpc: PiRpcProcess): Promise<void> {
    const state = await rpc.sendCommand<{ model?: RawPiModel }>({ type: "get_state" });
    if (state?.model) this.assertModelPolicy(state.model);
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
   * Smoothly reload an idle Pi process when auth/custom provider configs change.
   * Never interrupts active streaming or waiting dialog tasks; defers until settled.
   */
  async reloadForConfigChange(): Promise<"reloaded" | "deferred" | "skipped"> {
    if (this.disposed || this.processState !== "ready") {
      return "skipped";
    }
    if (this.isBusy || this.waitingInput) {
      this.pendingReloadAfterIdle = true;
      return "deferred";
    }
    this.pendingReloadAfterIdle = false;
    const prevModel = this.model;
    const prevThinking = this.thinkingLevel;
    await this.recover();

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

  async recover(): Promise<SessionSnapshot> {
    this.touch();
    if (this.tuiTerminalId) {
      throw new Error("当前会话正由工作台 Pi TUI 接管，请先归还 Web 控制权");
    }
    if (this.rpc?.isAlive) {
      await this.rpc.shutdown(1500);
    }
    this.rpc = null;
    await this.spawnAndSync();
    return this.getSnapshot();
  }

  async shutdown(reason: "reclaimed" | "stopped" = "stopped"): Promise<void> {
    this.disposed = reason === "stopped";
    this.tuiTerminalId = undefined;
    this.clearAllDialogs();
    this.processState = reason;
    if (this.rpc) {
      await this.rpc.shutdown();
      this.rpc = null;
    }
    this.isStreaming = false;
    this.isCompacting = false;
    this.isRetrying = false;
  }
}
