export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface TextContent {
  type: "text";
  text: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  redacted?: boolean;
}

export interface ToolCallContent {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface UsageInfo {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

/** Strict browser-safe model projection (excludes baseUrl, headers, apiKey, compat, etc.). */
export interface SafeModelInfo {
  id: string;
  name: string;
  provider: string;
  reasoning: boolean;
  input: Array<"text" | "image">;
  contextWindow: number;
  maxTokens: number;
  cost?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

export type ThirdPartyAgentId = "antigravity" | "qoder";
export type AgentSetupAction = "connect" | "check";
export type AgentSetupError = "install_required" | "install_failed" | "sign_in_required" | "sign_in_failed" | "check_failed" | "no_models" | "offline";

export interface AgentSetupState {
  action: AgentSetupAction;
  phase: "installing" | "signing_in" | "checking" | "ready" | "failed" | "cancelled";
  error?: AgentSetupError;
}

export interface ThirdPartyAgentStatus {
  id: ThirdPartyAgentId;
  extensionInstalled: boolean;
  cliInstalled?: boolean;
  models: Array<Pick<SafeModelInfo, "id" | "name">>;
  setup?: AgentSetupState;
}

export type WebToolsError = "offline" | "node_unsupported" | "pi_unsupported" | "config_conflict"
  | "install_failed" | "check_failed" | "save_failed";

export type WebBrowserMode = "chrome" | "isolated";

export interface WebToolsStatus {
  installed: boolean;
  enabledCount: number;
  browserMode?: WebBrowserMode;
  updateAvailable?: boolean;
  pending?: "installing" | "checking" | "disabling";
  error?: WebToolsError;
  deferredSessions?: number;
}

export interface ImageGenerationModel {
  id: string;
  provider: string;
  name: string;
}

export interface ImageGenerationSettings {
  model: string;
  automatic: string | null;
  models: ImageGenerationModel[];
  status: "ready" | "offline" | "unavailable";
}

export type WebPreviewNode = string | {
  tag: "p" | "h2" | "h3" | "h4" | "ul" | "ol" | "li" | "blockquote" | "pre" | "code"
    | "strong" | "em" | "a" | "br" | "hr" | "table" | "thead" | "tbody" | "tr" | "td" | "th";
  children: WebPreviewNode[];
  href?: string;
  anchor?: string;
};

export type WebPagePreviewResult =
  | { status: "ready"; url: string; title: string; text: string; truncated: boolean; content?: WebPreviewNode[] }
  | { status: "blocked" | "unavailable" | "offline" };

export interface RawPiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  thinkingLevelMap?: Record<string, string | null>;
  input?: Array<string>;
  contextWindow?: number;
  maxTokens?: number;
  cost?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

export function sanitizeModelInfo(model: RawPiModel | undefined | null): SafeModelInfo | undefined {
  if (!model || !model.id || !model.provider) return undefined;
  const inputs: Array<"text" | "image"> = [];
  if (Array.isArray(model.input)) {
    if (model.input.includes("text")) inputs.push("text");
    if (model.input.includes("image")) inputs.push("image");
  }
  if (inputs.length === 0) inputs.push("text");
  return {
    id: String(model.id),
    name: String(model.name || model.id),
    provider: String(model.provider),
    reasoning: Boolean(model.reasoning),
    input: inputs,
    contextWindow: Number(model.contextWindow || 0),
    maxTokens: Number(model.maxTokens || 0),
    cost: model.cost
      ? {
          input: Number(model.cost.input || 0),
          output: Number(model.cost.output || 0),
          cacheRead: Number(model.cost.cacheRead || 0),
          cacheWrite: Number(model.cost.cacheWrite || 0)
        }
      : undefined
  };
}

export interface SafeCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  scope?: string;
}

export interface SafeSessionStats {
  sessionFile?: string;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
}

export type TurnStatus = "running" | "waiting_input" | "completed" | "interrupted" | "error";

export interface TurnActivityPosition {
  offset: number;
  order: number;
}

export interface TurnToolCall {
  toolCallId: string;
  /** Unique output lookup key when the provider has reused its call ID. */
  outputKey?: string;
  toolName: string;
  argsPreview: string;
  filePath?: string;
  /** Set only when Pi confirms a successful edit or write. */
  fileChange?: { groupPath?: string; lines?: { added: number; removed: number } };
  status: "running" | "completed" | "error";
  previewText: string;
  totalBytes: number;
  bufferedBytes: number;
  truncated: boolean;
  isError: boolean;
  durationMs?: number;
  position?: TurnActivityPosition;
}

export interface TurnThinkingBlock {
  index: number;
  text: string;
  position?: TurnActivityPosition;
}

export interface TurnStats {
  toolCallCount: number;
  toolErrorCount: number;
  thinkingBlockCount: number;
}

export interface TurnMetrics {
  outputTokens: number;
  reasoningTokens?: number;
  decodeTps?: number;
  e2eTps?: number;
  ttftMs?: number;
  decodeDurationMs?: number;
  llmDurationMs?: number;
  llmCallCount: number;
}

/** Model identity from the assistant message and matching settings observed when the call started. */
export interface TurnModelInfo {
  provider: string;
  id: string;
  name?: string;
  thinkingLevel?: ThinkingLevel;
  contextWindow?: number;
  maxTokens?: number;
}

export interface Turn {
  id: string;
  userMessage: {
    text: string;
    images?: ImageContent[];
    timestamp: number;
    kind?: "user" | "command" | "custom" | "compaction" | "branch_summary";
  };
  status: TurnStatus;
  assistantText: string;
  generatedImages?: string[];
  thinkingBlocks: TurnThinkingBlock[];
  toolCalls: TurnToolCall[];
  summaryLabel: string;
  liveStatusText: string;
  errorMessage?: string;
  startedAt: number;
  completedAt?: number;
  stats: TurnStats;
  metrics?: TurnMetrics;
  modelsUsed?: TurnModelInfo[];
}

export type ExtensionDialogRequest =
  | {
      id: string;
      method: "select";
      title: string;
      options: string[];
      timeout?: number;
      createdAt: number;
    }
  | {
      id: string;
      method: "confirm";
      title: string;
      message: string;
      timeout?: number;
      createdAt: number;
    }
  | {
      id: string;
      method: "input";
      title: string;
      placeholder?: string;
      timeout?: number;
      createdAt: number;
    }
  | {
      id: string;
      method: "editor";
      title: string;
      prefill?: string;
      createdAt: number;
    };

export type ExtensionDialogResponsePayload =
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true };

export interface ExtensionWidget {
  widgetKey: string;
  widgetLines: string[];
  widgetPlacement: "aboveEditor" | "belowEditor";
}

export interface ExtensionNotification {
  id: string;
  message: string;
  notifyType: "info" | "warning" | "error";
  timestamp: number;
}

export interface ProjectTrustNotice {
  hasProtectedResources: boolean;
  resources: string[];
  status: "saved_approved" | "saved_denied" | "global_always" | "untrusted_skipped";
  message?: string;
}

export interface ProjectFolder {
  folderId: string;
  path: string;
  name: string;
  addedAt: number;
  trustNotice?: ProjectTrustNotice;
}

export interface RegisteredProject {
  projectId: string;
  cwd: string;
  name: string;
  defaultFolderId: string;
  folders: ProjectFolder[];
  addedAt: number;
  lastOpenedAt: number;
  trustNotice?: ProjectTrustNotice;
}

export interface HistoricalSessionMeta {
  sessionId: string;
  filePath: string;
  fileName: string;
  cwd: string;
  folderId?: string;
  folderName?: string;
  name?: string;
  firstMessage: string;
  messageCount: number;
  createdAt: string;
  modifiedAt: string;
  isActiveInWeb: boolean;
  isLoaded?: boolean;
  canUnload?: boolean;
  activeSessionKey?: string;
  activeStatus?: TurnStatus | "idle";
}

export type SessionLocation = "active" | "archive" | "trash";
export type SessionLibraryAction = "archive" | "trash" | "restore" | "purge" | "delete";
export interface SessionLibrary {
  archive: HistoricalSessionMeta[];
  trash: HistoricalSessionMeta[];
}

export interface ActiveSessionSummary {
  sessionKey: string;
  projectId: string;
  sessionId: string;
  sessionFile?: string;
  sessionName?: string;
  isBusy: boolean;
  waitingInput: boolean;
  status: "idle" | "running" | "waiting_input" | "crashed";
  lastActivityAt: number;
}

export interface SessionQueueState {
  steering: string[];
  followUp: string[];
  /** Stable IDs for Studio follow-ups, aligned with followUp. Native entries have no ID. */
  followUpIds?: Array<string | null>;
  failedFollowUpIds?: string[];
}

export interface ClearedSessionQueue {
  steering: string[];
  followUp: string[];
  images?: ImageContent[];
}

export type SessionProcessState = "starting" | "ready" | "crashed" | "stopped" | "reclaimed";

export function isSessionLoaded(processState: SessionProcessState, tuiTerminalId?: string): boolean {
  return processState === "ready" || processState === "starting" || Boolean(tuiTerminalId);
}

export interface SessionSnapshot {
  sessionKey: string;
  projectId: string;
  cwd: string;
  projectName: string;
  sessionId: string;
  sessionFile?: string;
  sessionName?: string;
  processState: SessionProcessState;
  processError?: string;
  model?: SafeModelInfo;
  availableModels: SafeModelInfo[];
  enabledModels?: string[];
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
  commands: SafeCommandInfo[];
  isStreaming: boolean;
  isCompacting: boolean;
  isRetrying: boolean;
  statusLabel: "运行中" | "等待输入" | "已完成" | "已中断" | "出错" | "空闲";
  turns: Turn[];
  queue: SessionQueueState;
  pendingDialogs: ExtensionDialogRequest[];
  extensionStatuses: Record<string, string>;
  extensionWidgets: ExtensionWidget[];
  notifications: ExtensionNotification[];
  stats?: SafeSessionStats;
  trustNotice?: ProjectTrustNotice;
  tuiTerminalId?: string;
  seq: number;
}

export type WsServerMessage =
  | { type: "snapshot"; sessionKey: string; snapshot: SessionSnapshot }
  | { type: "turns_sync"; sessionKey: string; seq: number; turns: Turn[]; statusLabel: SessionSnapshot["statusLabel"]; isStreaming: boolean; isCompacting: boolean; isRetrying: boolean }
  | { type: "turn_delta"; sessionKey: string; seq: number; turnId: string; field: "assistantText"; delta: string }
  | { type: "turn_upsert"; sessionKey: string; seq: number; turn: Turn; statusLabel: SessionSnapshot["statusLabel"]; isStreaming: boolean; isCompacting: boolean; isRetrying: boolean }
  | { type: "queue_update"; sessionKey: string; seq: number; queue: SessionQueueState }
  | { type: "state_patch"; sessionKey: string; seq: number; patch: Partial<Pick<SessionSnapshot, "model" | "availableModels" | "enabledModels" | "thinkingLevel" | "availableThinkingLevels" | "sessionName" | "sessionId" | "sessionFile" | "isStreaming" | "isCompacting" | "isRetrying" | "statusLabel" | "processState" | "processError" | "stats" | "tuiTerminalId">> }
  | { type: "dialog_request"; sessionKey: string; seq: number; dialog: ExtensionDialogRequest }
  | { type: "dialog_resolved"; sessionKey: string; seq: number; dialogId: string }
  | { type: "extension_ui"; sessionKey: string; seq: number; action: "notify" | "setStatus" | "setWidget" | "setTitle" | "set_editor_text"; payload: Record<string, unknown> }
  | { type: "process_crashed"; sessionKey: string; seq: number; message: string; canRecover: boolean }
  | { type: "resync_required"; sessionKey: string; reason: string }
  | { type: "session_closed"; sessionKey: string }
  | { type: "sessions_changed"; projectId?: string }
  | { type: "session_status"; sessionKey: string; sessionId: string; projectId: string;
      sessionFile?: string; isActiveInWeb: boolean; isLoaded?: boolean; canUnload?: boolean;
      activeStatus: "idle" | "running" | "waiting_input" }
  | { type: "task_finished"; sessionKey: string; sessionId: string; projectId: string; projectName: string;
      finishedAt: number; outcome: "completed" | "error" | "interrupted" }
  | { type: "service_stopping"; reason: string }
  | { type: "pong" };

export interface DaemonInfo {
  pid: number;
  port: number;
  host: string;
  instanceId: string;
  startedAt: string;
  piBin: string;
  piVersion: string;
  idleTimeoutMs: number;
  buildId?: string;
  strictPort?: boolean;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  sessionDirOverride?: string;
  agentDirOverride?: string;
}

export type PtyBackendKind = "node-pty" | "python3" | "none";
export type FileManagerKind = "finder" | "explorer" | "file-manager";

/** Host capabilities reported by the daemon; contains no secrets or user paths. */
export interface PlatformCapabilities {
  os: "darwin" | "win32" | "linux" | "other";
  arch: string;
  pty: { available: boolean; backend: PtyBackendKind; reason?: string };
  fileManager: { kind: FileManagerKind; labelZh: string; labelEn: string };
  nativeDirectoryPicker: boolean;
  /** Feature flags derived from the connected Pi version (true when Pi >= 1.8.0). */
  pi: {
    mcpStateless2026: boolean;
    mcpSchema: boolean;
    powershellTool: boolean;
    openrouterChatImages: boolean;
    appendUsage: boolean;
  };
}

export interface DaemonStatusPayload {
  running: boolean;
  platform?: PlatformCapabilities;
  pid?: number;
  port?: number;
  url?: string;
  piBin?: string;
  piVersion?: string;
  startedAt?: string;
  idleTimeoutMs?: number;
  buildId?: string;
  currentBuildId?: string;
  staleBuild?: boolean;
  canRestart?: boolean;
  projects: RegisteredProject[];
  activeSessions: ActiveSessionSummary[];
  busySessions: ActiveSessionSummary[];
}

export interface FsBrowseEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
}

export interface FsBrowseResponse {
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  quickRoots: Array<{ name: string; path: string }>;
  directories: FsBrowseEntry[];
}

export interface NativeDirectoryPickResult {
  supported: boolean;
  cancelled?: boolean;
  path?: string;
  name?: string;
}

export interface WorkspaceTreeEntry {
  name: string;
  relPath: string;
  folderId: string;
  kind: "dir" | "file";
  size?: number;
  ext?: string;
}

export interface WorkspaceFilePreview {
  kind: "text" | "markdown" | "image" | "binary";
  folderId: string;
  folderName: string;
  relPath: string;
  name: string;
  size: number;
  truncated: boolean;
  content?: string;
  language?: string;
  lineCount?: number;
  mimeType?: string;
  dataUrl?: string;
}

export interface GitChangedFile {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  folderId: string;
  folderName: string;
}

export interface GitFolderStatus {
  folderId: string;
  folderName: string;
  folderPath: string;
  isGitRepo: boolean;
  branch: string;
  changes: GitChangedFile[];
}

export interface GitFileDiffResponse {
  folderId: string;
  relPath: string;
  diff: string;
  truncated: boolean;
  isUntracked: boolean;
  isBinary: boolean;
}

export interface PiModelSettings {
  enabledModels: string[];
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingLevel;
}

export interface ModelConfigPayload {
  settings: PiModelSettings;
  availableModels: SafeModelInfo[];
  scopedModels: SafeModelInfo[];
}

export interface ProviderStatusInfo {
  id: string;
  label: string;
  source: "builtin" | "custom" | "both";
  status: "ready" | "not_ready" | "invalid" | "unknown";
  authType?: string;
  reason?: string;
  modelCount: number;
  supportsOAuth: boolean;
  baseUrl?: string;
  api?: string;
}

export interface ProviderLoginFlowState {
  flowId: string;
  provider: string;
  method: "account" | "api_key";
  status: "running" | "waiting_input" | "completed" | "failed" | "cancelled";
  authUrl?: string;
  deviceCode?: string;
  promptMessage?: string;
  maskInput?: boolean;
  logLines: string[];
  error?: string;
}

export interface CustomProviderModelInput {
  id: string;
  name?: string;
  reasoning?: boolean;
  input?: Array<"text" | "image">;
  contextWindow?: number;
  maxTokens?: number;
}

export interface SafeCustomProviderConfig {
  providerId: string;
  name?: string;
  baseUrl: string;
  api?: string;
  authHeader?: boolean;
  hasApiKey: boolean;
  apiKeyHint?: string;
  headerKeys: string[];
  models: CustomProviderModelInput[];
}

export interface CustomProviderUpsertInput {
  name?: string;
  baseUrl: string;
  api?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  authHeader?: boolean;
  models: CustomProviderModelInput[];
}

export interface ProviderQuotaWindow {
  id: string;
  label: string;
  group?: string;
  remainingPercent?: number;
  usedPercent?: number;
  resetAt?: string;
  windowMinutes?: number;
  detail?: string;
}

export interface ProviderQuotaResetCards {
  count: number;
  expiresAt: string[];
}

export interface ProviderQuotaHeaderBadge {
  providerId: string;
  label: string;
  windowLabel: string;
  remainingPercent: number;
}

export interface ProviderLocalUsageSummary {
  todayTokens: number;
  weekTokens: number;
  todayTurns: number;
  weekTurns: number;
}

export interface ProviderQuotaEntry {
  providerId: string;
  label: string;
  authType?: string;
  category: "live" | "local_only";
  status: "ok" | "unavailable" | "unsupported" | "offline";
  plan?: string;
  windows: ProviderQuotaWindow[];
  balanceText?: string;
  minRemainingPercent?: number;
  primaryRemainingPercent?: number;
  primaryWindowLabel?: string;
  resetCards?: ProviderQuotaResetCards;
  localUsage?: ProviderLocalUsageSummary;
  fetchedAt?: number;
  stale?: boolean;
  note?: string;
}

export interface ProviderQuotasPayload {
  live: ProviderQuotaEntry[];
  localOnly: ProviderQuotaEntry[];
  lowestRemainingPercent?: number;
  lowestProviderLabel?: string;
  headerBadges?: ProviderQuotaHeaderBadge[];
  fetchedAt: number;
  offline: boolean;
}

export type TerminalKind = "shell" | "pi_tui";

export interface TerminalSessionInfo {
  terminalId: string;
  projectId: string;
  cwd: string;
  title: string;
  kind: TerminalKind;
  sessionKey?: string;
  cols: number;
  rows: number;
  running: boolean;
  exitCode?: number | null;
  createdAt: number;
}

export type WsTerminalServerMessage =
  | { type: "terminal_init"; terminal: TerminalSessionInfo; replayBase64: string }
  | { type: "terminal_data"; terminalId: string; dataBase64: string }
  | { type: "terminal_exit"; terminalId: string; exitCode: number | null }
  | { type: "pong" };

export type WsTerminalClientMessage =
  | { type: "input"; dataBase64: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "ping" };
