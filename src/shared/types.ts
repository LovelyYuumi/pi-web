import type { ThirdPartyAgentId } from "./acp-agents.js";
import { supportsPiToolGuard } from "./provider-capabilities.js";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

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
  label?: string;
  rank?: number;
  reasoning: boolean;
  thinkingLevels?: ThinkingLevel[];
  supportsPiToolGuard?: boolean;
  supportsCodexFast?: boolean;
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

export type { ThirdPartyAgentId } from "./acp-agents.js";
export type AcpPermissionMode = "ask" | "auto_edit" | "auto" | "allow_all";
export type AcpPermissionOverride = AcpPermissionMode | "inherit";
export type QoderPermissionMode = "default" | "accept_edits" | "auto" | "bypass_permissions";

export interface AcpPermissionsSettings {
  defaultMode: AcpPermissionMode;
  providers: Record<string, AcpPermissionMode>;
}

export type AgentSetupAction = "connect" | "check";
export type AgentSetupError = "install_required" | "install_failed" | "sign_in_required" | "sign_in_failed" | "check_failed" | "no_models" | "offline";

export interface AgentSetupState {
  action: AgentSetupAction;
  phase: "installing" | "signing_in" | "checking" | "ready" | "failed" | "cancelled";
  error?: AgentSetupError;
}

export interface ThirdPartyAgentStatus {
  id: ThirdPartyAgentId;
  providerId?: string;
  extensionInstalled: boolean;
  cliInstalled?: boolean;
  permissionMode?: QoderPermissionMode;
  acpPermissionMode?: AcpPermissionOverride;
  effectiveAcpPermissionMode?: AcpPermissionMode;
  models: Array<Pick<SafeModelInfo, "id" | "name">>;
  setup?: AgentSetupState;
}

export interface LegacyAntigravityStatus {
  providerId: "antigravity-acp";
  packageInstalled: boolean;
  hasAuth: boolean;
  hasStaleSettings: boolean;
}

export type WebToolsError = "offline" | "node_unsupported" | "pi_unsupported" | "config_conflict"
  | "install_failed" | "check_failed" | "save_failed";

export type BrowserConnection = "opencli" | "chrome" | "msedge";
export type DesktopApprovalMode = "ask" | "standard";
export type WebBrowserMode = BrowserConnection | "isolated";

export interface DriverRevealResult {
  outcome: "selection-requested" | "folder-opened" | "headless" | "manager-unavailable";
  path: string;
}

export interface ComputerControlsStatus {
  browserEnabled: boolean;
  browserChannel: BrowserConnection;
  opencliAvailable: boolean;
  browserConflict: boolean;
  desktopEnabled: boolean;
  desktopConflict: boolean;
  desktopApproval: DesktopApprovalMode;
  driverInstalled: boolean;
  platform: string;
  display: "native";
}
export interface WebToolsStatus {
  searchEnabled?: boolean;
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
  api?: string;
  label?: string;
  rank?: number;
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
  const cleanLabel =
    typeof model.label === "string" && model.label.trim()
      ? model.label.trim().slice(0, 120)
      : undefined;
  const cleanRank =
    typeof model.rank === "number" && Number.isFinite(model.rank)
      ? model.rank
      : undefined;
  return {
    id: String(model.id),
    name: String(model.name || model.id),
    provider: String(model.provider),
    ...(cleanLabel ? { label: cleanLabel } : {}),
    ...(cleanRank !== undefined ? { rank: cleanRank } : {}),
    supportsPiToolGuard: supportsPiToolGuard(String(model.provider), model.api),
    reasoning: Boolean(model.reasoning),
    ...(model.reasoning ? {
      thinkingLevels: THINKING_LEVELS.filter((level) => {
        const mapped = model.thinkingLevelMap?.[level];
        return mapped !== null && (level !== "xhigh" && level !== "max" || typeof mapped === "string");
      })
    } : {}),
    input: inputs,
    contextWindow: Number(model.contextWindow || 0),
    maxTokens: Number(model.maxTokens || 0),
    cost: model.cost && [model.cost.input, model.cost.output, model.cost.cacheRead, model.cost.cacheWrite]
      .every(v => typeof v === "number" && Number.isFinite(v) && v >= 0)
      ? {
          input: Number(model.cost.input || 0),
          output: Number(model.cost.output || 0),
          cacheRead: Number(model.cost.cacheRead || 0),
          cacheWrite: Number(model.cost.cacheWrite || 0)
        }
      : undefined
  };
}

/** Sort models within a provider using Pi 1.9+ `rank` (ascending, unranked last), then by display name. */
export function compareModelsByRank(a: Pick<SafeModelInfo, "name" | "id" | "rank">, b: Pick<SafeModelInfo, "name" | "id" | "rank">): number {
  const ra = typeof a.rank === "number" && Number.isFinite(a.rank) ? a.rank : Number.POSITIVE_INFINITY;
  const rb = typeof b.rank === "number" && Number.isFinite(b.rank) ? b.rank : Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra - rb;
  return (a.name || a.id).localeCompare(b.name || b.id);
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

export interface ContextBreakdownSegment {
  id: "system" | "tools" | "conversation" | "tool_outputs" | "thinking";
  tokens: number;
  count?: number;
}

export interface ContextBreakdownDetailItem {
  name: string;
  kind: "mcp" | "builtin" | "system" | "tool_output";
  tokens: number;
  count: number;
}

export interface SessionContextBreakdown {
  reportedTokens: number | null;
  contextWindow: number;
  percent: number | null;
  estimatedTotalTokens: number;
  segments: ContextBreakdownSegment[];
  systemParts: ContextBreakdownDetailItem[];
  toolGroups: ContextBreakdownDetailItem[];
  topToolOutputs: ContextBreakdownDetailItem[];
  activeToolCount: number;
  mcpServerCount: number;
  compacted: boolean;
  live: boolean;
  updatedAt: number;
}

export interface HandoffGenerateResponse {
  prompt: string;
  suggestedTitle: string;
  sourceSessionTitle?: string;
  modelLabel?: string;
  usedFallback?: boolean;
}

export interface MemorySettings {
  useMemories: boolean;
  generateMemories: boolean;
  allowToolSessions: boolean;
  /** Optional "provider/modelId" dedicated to background extraction & consolidation; empty uses default model. */
  model?: string;
  maxSummaries: number;
  maxUnusedDays: number;
}

export interface MemoryNoteInfo {
  filename: string;
  relPath: string;
  createdAt: number;
  sizeBytes: number;
  preview: string;
}

export interface MemoryRolloutSummaryInfo {
  sessionId: string;
  projectName: string;
  slug: string;
  summaryFile?: string;
  generatedAt: number;
  usageCount: number;
  lastUsedAt?: number;
  status: "succeeded" | "empty" | "skipped_tools" | "failed";
  preview?: string;
}

export type MemoryLessonTarget = "agents-md" | "project-skill";

export interface MemoryLessonDraft {
  id: string;
  fingerprint: string;
  title: string;
  target: MemoryLessonTarget;
  projectId?: string;
  projectName?: string;
  cwd?: string;
  skillName?: string;
  rationale: string;
  evidenceFiles: string[];
  proposedContent: string;
  status: "pending" | "adopted" | "dismissed";
  createdAt: number;
  updatedAt: number;
  adoptedPath?: string;
}

export interface MemoryLessonPreviewPayload {
  draftId: string;
  target: MemoryLessonTarget;
  targetPath: string;
  relPath: string;
  isNewFile: boolean;
  proposedContent: string;
  unifiedDiff: string;
}

export interface MemoryOverviewPayload {
  settings: MemorySettings;
  summaryMarkdown: string;
  summaryUpdatedAt?: number;
  summaryBytes: number;
  summaryMaxBytes: number;
  notes: MemoryNoteInfo[];
  summaries: MemoryRolloutSummaryInfo[];
  lessonDrafts?: MemoryLessonDraft[];
  stats: {
    totalTracked: number;
    succeededCount: number;
    skippedToolsCount: number;
    failedCount: number;
  };
  running: boolean;
  offline: boolean;
  lastPhase1At?: number;
  lastPhase2At?: number;
  lastError?: string;
}

export type TurnStatus = "running" | "waiting_input" | "completed" | "interrupted" | "error";

export interface TurnActivityPosition {
  offset: number;
  order: number;
}

export interface AskQuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface AskQuestionItem {
  id: string;
  header?: string;
  question: string;
  multiSelect?: boolean;
  allowCustom?: boolean;
  options: AskQuestionOption[];
}

export interface AskQuestionAnswer {
  id: string;
  question: string;
  selected: string[];
  customText?: string;
}

export interface AskQuestionSummary {
  title?: string;
  questions: AskQuestionItem[];
  answers: AskQuestionAnswer[];
  cancelled?: boolean;
}

export interface NestedToolCallSummary {
  toolCallId: string;
  toolName: string;
  argsPreview: string;
  filePath?: string;
  fileChange?: { groupPath?: string; lines?: { added: number; removed: number } };
  status: "running" | "completed" | "error";
  isError: boolean;
  errorMessage?: string;
  durationMs?: number;
  startedAt?: number;
  completedAt?: number;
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
  /** Structured interactive questionnaire result for the built-in ask_question tool. */
  askQuestion?: AskQuestionSummary;
  goalAcceptance?: {
    commands: number;
    manual: number;
    requirements: number;
    reviewed?: number;
    outside?: number;
    partial?: boolean;
    repairs?: number;
    browserChecks?: { total: number; passed: number; failed: number };
  };
  /** Structured autonomous browser verification result for `browser_verify`. */
  browserVerify?: BrowserVerifySummary;
  /** Kernel OS sandbox metadata recorded for `bash` tool executions. */
  osSandbox?: {
    sandboxed: boolean;
    engine: OsSandboxEngine;
    networkMode?: OsSandboxNetworkMode;
    blockedDomains?: string[];
    bypassedOnce?: boolean;
  };
  /** Nested tool calls issued by a parent tool such as Pi's QuickJS `codemode` script. */
  nestedCalls?: NestedToolCallSummary[];
  /** True when Pi's bounded nested-call recorder hit its capture limit (256 calls or arg byte cap). */
  nestedCallsIncomplete?: boolean;
  status: "running" | "completed" | "error";
  previewText: string;
  totalBytes: number;
  bufferedBytes: number;
  truncated: boolean;
  isError: boolean;
  durationMs?: number;
  /** Wall clock time for display. startedAt/completedAt are monotonic process timers. */
  recordedAt?: number;
  exitCode?: number;
  checkBase?: { head: string; dirty: boolean };
  startedAt?: number;
  completedAt?: number;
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

export interface ContextReuse {
  bytes: number;
  repeats: number;
  readReferences?: number;
  comparisons: number;
  systemChanged: boolean;
  toolsChanged: boolean;
  modelChanged: boolean;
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

export type TurnFileChangeKind = "created" | "edited" | "deleted";
export type TurnFileChangeSource = "write" | "edit" | "shell";

export interface TurnFileChangeSummary {
  path: string;
  folderId?: string;
  relPath?: string;
  kind: TurnFileChangeKind;
  source: TurnFileChangeSource;
  added: number;
  removed: number;
  statsUnavailable?: boolean;
  isBinary?: boolean;
  tooLarge?: boolean;
  revertible: boolean;
  reverted?: boolean;
  external?: boolean;
  revision?: number;
}

export interface SessionFileChangeSummary extends TurnFileChangeSummary {
  latestTurnId: string;
  turnCount: number;
}

export interface TurnFileDiffResponse {
  turnId: string;
  path: string;
  folderId?: string;
  relPath?: string;
  kind: TurnFileChangeKind;
  source: TurnFileChangeSource;
  isGitRepo: boolean;
  isBinary: boolean;
  tooLarge?: boolean;
  truncated?: boolean;
  /** True when the diff comes from recorded edit hunks without full before/after snapshots. */
  fullContextUnavailable?: boolean;
  diff: string;
  fingerprint?: string;
  added: number;
  removed: number;
  revertible: boolean;
  reverted: boolean;
  note?: string;
}

export interface TurnRevertFileOutcome {
  path: string;
  status: "reverted" | "conflict" | "skipped" | "error";
  message?: string;
}

export interface TurnRevertResponse {
  turnId: string;
  revertedPaths: string[];
  conflicts: TurnRevertFileOutcome[];
  outcomes: TurnRevertFileOutcome[];
  fileChanges: TurnFileChangeSummary[];
  sessionFileChanges?: SessionFileChangeSummary[];
}

export interface TurnExportMeta {
  mode: "handoff" | "raw";
  filename?: string;
  savedRelPath?: string;
}

export interface GoalModeState {
  checkProgress?: { passed: number; total: number };
  repairs?: number;
  repairLimit?: number;
  boardId?: string;
  active: boolean;
  goal: string;
  round: number;
  maxRounds: number;
  startedAt: number;
  updatedAt: number;
  status: "running" | "completed" | "blocked" | "stopped" | "max_rounds" | "error";
  summary?: string;
  verification?: string;
  reason?: string;
}

export interface PlanModeStep {
  title: string;
  detail?: string;
}

export interface PlanModeFileRef {
  path: string;
  action: "create" | "modify" | "delete" | "verify";
  reason?: string;
}

export interface StructuredPlanPayload {
  title: string;
  summary: string;
  steps: PlanModeStep[];
  files: PlanModeFileRef[];
  verification: string[];
  requirements?: { text: string; checks: number[] }[];
  risks: string[];
}

export interface PlanModeState {
  checkIndexes?: number[];
  active: boolean;
  status: "planning" | "awaiting_approval" | "approved" | "stopped";
  topic: string;
  revision: number;
  leafId: string | null;
  sessionId: string | null;
  plan: StructuredPlanPayload | null;
  updatedAt: number;
}

export type SubagentRunStatus = "queued" | "running" | "completed" | "error" | "cancelled";

export interface SubagentRunSummary {
  runId: string;
  batchId: string;
  turnId?: string;
  role: string;
  roleDescription?: string;
  task: string;
  model?: string;
  thinking?: ThinkingLevel;
  tools: string[];
  status: SubagentRunStatus;
  startedAt: number;
  endedAt?: number;
  currentTool?: string;
  lastTool?: string;
  lastToolTarget?: string;
  /** First sanitized hint for an edit/write path shared by multiple tasks in this parent turn. */
  sharedWriteTarget?: string;
  taskNumber?: number;
  dependsOn?: number[];
  skipped?: true;
  wrappingUp?: boolean;
  timeoutMinutes?: number;
  workspaceMode?: "inherit" | "worktree";
  worktreeId?: string;
  worktreeBranch?: string;
  worktreePath?: string;
  resumable?: boolean;
  turnCount?: number;
  toolCount: number;
  outputPreview?: string;
  errorMessage?: string;
}

export interface SubagentRunDetail extends SubagentRunSummary {
  summaryOnly?: boolean;
  thinkingText: string;
  outputText: string;
  toolCalls: TurnToolCall[];
}

export interface ProjectBrief {
  stack: string[];
  files: string[];
  checks: string[];
  ambiguousManager: boolean;
}

export type HookEventName =
  | "SessionStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PreGoalComplete"
  | "TaskCompleted"
  | "WorktreeCreate"
  | "Stop";

export type HookSource = "global" | "project" | "claude" | "claude-local";
export type HookHandlerType = "command" | "classifier";
export type HookOnErrorPolicy = "fail-open" | "fail-closed";

export interface HookRuleEntry {
  id?: string;
  name?: string;
  type?: HookHandlerType;
  command?: string;
  instructions?: string;
  matcher?: string;
  pathGlob?: string;
  timeoutMs?: number;
  onError?: HookOnErrorPolicy;
  enabled?: boolean;
}

export interface HookConfigDocument {
  hooks: Partial<Record<HookEventName, HookRuleEntry[]>>;
}

export interface ResolvedHookRuleView {
  id: string;
  name: string;
  event: HookEventName;
  source: HookSource;
  filePath: string;
  type: HookHandlerType;
  command?: string;
  instructions?: string;
  matcher?: string;
  pathGlob?: string;
  timeoutMs: number;
  onError: HookOnErrorPolicy;
  enabled: boolean;
}

export interface BuiltinHookTemplateView {
  templateId: string;
  event: HookEventName;
  title: string;
  description: string;
  rule: HookRuleEntry & {
    id: string;
    name: string;
    type: HookHandlerType;
    timeoutMs: number;
    onError: HookOnErrorPolicy;
    enabled: boolean;
  };
}

export interface HooksOverviewPayload {
  events: HookEventName[];
  globalPath: string;
  projectPath?: string;
  projectTrusted: boolean;
  trustStatus?: ProjectTrustNotice["status"];
  globalHooks: ResolvedHookRuleView[];
  projectHooks: ResolvedHookRuleView[];
  claudeHooks: ResolvedHookRuleView[];
  pendingTrustCount: number;
  templates: BuiltinHookTemplateView[];
}

export interface LspCustomServerConfig {
  command: string;
  args: string[];
  extensions: string[];
  protocol?: "tsserver" | "lsp";
}

export interface LspSettings {
  enabled: boolean;
  postEditDiagnostics: boolean;
  customServers: Record<string, LspCustomServerConfig>;
}

export interface LspServerProbeStatus {
  languageId: string;
  label: string;
  extensions: string[];
  available: boolean;
  protocol?: "tsserver" | "lsp";
  source?: "custom" | "project" | "bundled" | "path";
  command?: string;
  installHint?: string;
}

export interface LspActiveInstanceInfo {
  workspaceRoot: string;
  languageId: string;
  label: string;
  protocol: "tsserver" | "lsp";
  pid?: number;
  idleMs: number;
}

export interface LspOverviewPayload {
  settings: LspSettings;
  servers: LspServerProbeStatus[];
  activeInstances: LspActiveInstanceInfo[];
}

export type BgProcessStatus = "starting" | "running" | "exited" | "failed" | "stopped";

export interface BgProcessInfo {
  processId: string;
  sessionKey: string;
  label: string;
  command: string;
  cwd: string;
  status: BgProcessStatus;
  pid?: number;
  readyPort?: number;
  readyUrl?: string;
  exitCode?: number | null;
  signal?: string | null;
  startedAt: number;
  endedAt?: number;
  logBytes: number;
  errorMessage?: string;
}

export interface BgProcessLogsResult {
  processId: string;
  label: string;
  status: BgProcessStatus;
  totalBytes: number;
  truncated: boolean;
  lines: string[];
  text: string;
}

export type BrowserVerifyStep =
  | { action: "goto"; path: string }
  | { action: "click"; selector: string }
  | { action: "fill"; selector: string; value: string }
  | { action: "press"; key: string; selector?: string }
  | { action: "waitForSelector"; selector: string; timeoutMs?: number }
  | { action: "assertText"; text: string; selector?: string }
  | { action: "assertNoOverflow" };

export interface BrowserVerifyStepResult {
  index: number;
  action: BrowserVerifyStep["action"];
  passed: boolean;
  detail?: string;
  error?: string;
}

export interface BrowserVerifyFailedRequest {
  method: string;
  url: string;
  status: number;
}

export interface BrowserVerifyViewportResult {
  route: string;
  width: number;
  height: number;
  theme: "light" | "dark";
  passed: boolean;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: BrowserVerifyFailedRequest[];
  overflowPx: number;
  coveredControls: number;
  emptyPage: boolean;
  blockedRequests: number;
  stepResults?: BrowserVerifyStepResult[];
  screenshotFile?: string;
  error?: string;
}

export interface BrowserVerifySummary {
  id: string;
  origin: string;
  label?: string;
  passed: boolean;
  consoleErrorCount: number;
  pageErrorCount: number;
  failedRequestCount: number;
  maxOverflowPx: number;
  maxCoveredControls: number;
  issues: string[];
  results: BrowserVerifyViewportResult[];
  createdAt: number;
  durationMs: number;
}

export interface MissionControlSessionItem {
  sessionKey: string;
  projectId: string;
  projectName: string;
  sessionId: string;
  sessionName?: string;
  status: "running" | "waiting_input" | "idle" | "crashed";
  statusLabel: SessionSnapshot["statusLabel"];
  waitingDialogCount: number;
  waitingDialogTitle?: string;
  activeSubagentCount: number;
  activeBgProcessCount: number;
  worktreeBranch?: string;
  latestVerifyPassed?: boolean;
  lastActivityAt: number;
}

export interface MissionControlSubagentItem {
  sessionKey: string;
  projectId: string;
  projectName: string;
  run: SubagentRunSummary;
}

export interface MissionControlWorktreeItem {
  worktreeId: string;
  projectId: string;
  projectName: string;
  branch: string;
  baseBranch: string;
  worktreePath: string;
  taskLabel?: string;
  createdAt: number;
  sessionId?: string;
  nativeSessionFile?: string;
}

export interface MissionControlPayload {
  generatedAt: number;
  sessions: MissionControlSessionItem[];
  waitingApprovals: MissionControlSessionItem[];
  subagents: MissionControlSubagentItem[];
  bgProcesses: BgProcessInfo[];
  worktrees: MissionControlWorktreeItem[];
  taskBoards?: ProjectTaskBoardsOverviewItem[];
  recentAutomations: AutomationRunRecord[];
  pendingLessonDrafts: number;
}

export interface TurnHookEvent {
  id: string;
  event: HookEventName;
  hookName: string;
  source: HookSource;
  outcome: "allow" | "block" | "warn";
  exitCode?: number;
  durationMs: number;
  toolName?: string;
  message?: string;
  additionalContext?: string;
  ts: number;
}

export interface Turn {
  id: string;
  userEntryId?: string;
  assistantLeafEntryId?: string;
  userMessage: {
    text: string;
    images?: ImageContent[];
    invokedSkills?: string[];
    timestamp: number;
    kind?: "user" | "command" | "custom" | "compaction" | "branch_summary" | "goal_continue";
  };
  status: TurnStatus;
  assistantText: string;
  generatedImages?: string[];
  thinkingBlocks: TurnThinkingBlock[];
  toolCalls: TurnToolCall[];
  hookEvents?: TurnHookEvent[];
  fileChanges?: TurnFileChangeSummary[];
  goalMeta?: { round: number; maxRounds: number; goal?: string };
  exportMeta?: TurnExportMeta;
  subagentRuns?: SubagentRunSummary[];
  summaryLabel: string;
  liveStatusText: string;
  errorMessage?: string;
  startedAt: number;
  completedAt?: number;
  stats: TurnStats;
  metrics?: TurnMetrics;
  cacheUsage?: import("./execution.js").CacheUsage;
  contextReuse?: ContextReuse;
  inputWaitMs?: number;
  retryWaitMs?: number;
  retryCount?: number;
  modelsUsed?: TurnModelInfo[];
  taskUsage?: import("./execution.js").TaskUsage;
}

export type ExtensionDialogRequest =
  | {
      id: string;
      method: "select";
      title: string;
      options: string[];
      timeout?: number;
      createdAt: number;
      acpPermission?: { provider: string };
    }
  | {
      id: string;
      method: "confirm";
      title: string;
      message: string;
      goalReview?: string[];
      goalReviewPath?: string;
      executionCost?: { model: string; decision: "unknown" | "budget" | "paid"; estimate?: number };
      timeout?: number;
      createdAt: number;
      acpPermission?: { provider: string };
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
    }
  | {
      id: string;
      method: "ask_question";
      title: string;
      questions: AskQuestionItem[];
      timeout?: number;
      createdAt: number;
    };

export type ExtensionDialogResponsePayload =
  | { value: string; acpRemember?: "session" | "always" }
  | { confirmed: boolean; acpRemember?: "session" | "always" }
  | { acpRemember: "session" | "always" }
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

// Reserved for routing local chats through the existing native session APIs.
// Registered project IDs are shorter hashes derived from folders.
export const STANDALONE_SCOPE_ID = "000000000000000000000001";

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
  /** A project-owned history link. The original folder is no longer authorized. */
  detached?: boolean;
  filePath: string;
  fileName: string;
  cwd: string;
  projectId?: string;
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
  worktreeId?: string;
  worktreeBranch?: string;
  worktreeStatus?: WorktreeStatus;
}

export type WorktreeStatus = "active" | "orphan" | "merged" | "removed";

export interface WorktreeSetupScriptInfo {
  relPath: string;
  sha256: string;
  content: string;
  truncated: boolean;
  alreadyApproved: boolean;
  ranAt?: number;
}

export interface WorktreeRecord {
  worktreeId: string;
  projectId: string;
  sourceFolderId: string;
  sourceRepoRoot: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  baseCommit: string;
  authorizedRoot: string;
  nativeSessionFile?: string;
  sessionId?: string;
  taskLabel?: string;
  setupScriptApprovedHash?: string;
  setupScriptRanAt?: number;
  status: WorktreeStatus;
  createdAt: number;
  updatedAt: number;
}

export interface SessionWorktreeContext {
  worktreeId: string;
  folderId: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  baseCommit: string;
  sourceFolderId: string;
  sourceRepoRoot: string;
  status: WorktreeStatus;
  taskLabel?: string;
  setupScriptPending?: boolean;
}

export interface WorktreeDiffSummary {
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  baseCommit: string;
  aheadCommits: Array<{ hash: string; subject: string }>;
  diffStat: string;
  uncommittedFiles: string[];
  sourceCurrentBranch: string;
  sourceClean: boolean;
  sourceDirtyFiles: string[];
  canBringBack: boolean;
  blockedReason?: string;
}

export interface WorktreeCleanupCheck {
  worktreeId: string;
  hasActiveSession: boolean;
  isBusy: boolean;
  uncommittedFiles: string[];
  ignoredFiles: string[];
  unmergedCommits: Array<{ hash: string; subject: string }>;
  safeToRemove: boolean;
  warnings: string[];
}

export interface WorktreeBringBackResult {
  ok: true;
  mergedCommit: string;
  shortHash: string;
  summary: string;
  worktree: WorktreeRecord;
}

export interface WorktreeSetupRunResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  sha256: string;
  ranAt: number;
  worktree: WorktreeRecord;
}

export interface TextAttachmentPreviewResponse {
  fileName: string;
  sanitized: string;
  redactedCount: number;
  truncated: boolean;
  charCount: number;
}

export type SessionLocation = "active" | "archive" | "trash";
export interface SessionTextMatch {
  filePath: string;
  fileName: string;
  folderId?: string;
  sessionId: string;
  userTimestamp?: number;
  userOrdinal: number;
  role: "user" | "assistant";
  excerpt: string;
}
export type SessionLibraryAction = "archive" | "trash" | "restore" | "purge" | "delete";
export interface SessionLibrary {
  archive: HistoricalSessionMeta[];
  trash: HistoricalSessionMeta[];
}

export interface BatchManageSessionItem {
  folderId: string;
  sessionId: string;
  fileName: string;
}

export interface BatchManageSessionFailure extends BatchManageSessionItem {
  error: string;
}

export interface BatchManageSessionsResult {
  succeeded: BatchManageSessionItem[];
  failed: BatchManageSessionFailure[];
  library: SessionLibrary;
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

export interface RecalledFollowUp {
  message: string;
  images?: ImageContent[];
}

export type SessionProcessState = "starting" | "ready" | "crashed" | "stopped" | "reclaimed";

export type SessionPermissionMode = "read-only" | "ask-risky" | "auto" | "standard";

export interface SessionPermissionState {
  baseMode: SessionPermissionMode;
  defaultMode?: SessionPermissionMode;
  effectiveReadOnly: boolean;
  locks: string[];
  forced: boolean;
  sessionRuleCount: number;
}

export function isSessionLoaded(processState: SessionProcessState, tuiTerminalId?: string): boolean {
  return processState === "ready" || processState === "starting" || Boolean(tuiTerminalId);
}

export const DEFER_HISTORY_AT = 48;
export const RECENT_TURN_COUNT = 6;

export interface SessionSnapshot {
  /** Only set on the initial HTTP preview. Removed when the complete branch arrives. */
  pendingHistory?: number;
  /** Opaque identity of a complete branch at this runtime revision. */
  historyVersion?: string;
  codexFast?: boolean | null;
  execution?: import("./execution.js").ExecutionView;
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
  sessionFileChanges?: SessionFileChangeSummary[];
  queue: SessionQueueState;
  pendingDialogs: ExtensionDialogRequest[];
  acpSessionAutoApprove?: string[];
  permission?: SessionPermissionState;
  extensionStatuses: Record<string, string>;
  extensionWidgets: ExtensionWidget[];
  notifications: ExtensionNotification[];
  stats?: SafeSessionStats;
  trustNotice?: ProjectTrustNotice;
  tuiTerminalId?: string;
  activeLeafId?: string | null;
  diskTailEntryId?: string | null;
  treeBranchCount?: number;
  worktree?: SessionWorktreeContext;
  bgProcesses?: BgProcessInfo[];
  browserVerifications?: BrowserVerifySummary[];
  osSandbox?: SessionOsSandboxState;
  seq: number;
}

export type WsServerMessage =
  | { type: "snapshot"; sessionKey: string; snapshot: SessionSnapshot }
  | { type: "turns_sync"; sessionKey: string; seq: number; turns: Turn[]; sessionFileChanges?: SessionFileChangeSummary[]; statusLabel: SessionSnapshot["statusLabel"]; isStreaming: boolean; isCompacting: boolean; isRetrying: boolean }
  | { type: "turn_delta"; sessionKey: string; seq: number; turnId: string; field: "assistantText"; delta: string }
  | { type: "thinking_delta"; sessionKey: string; seq: number; turnId: string; blockIndex: number; delta: string }
  | { type: "turn_upsert"; sessionKey: string; seq: number; turn: Turn; sessionFileChanges?: SessionFileChangeSummary[]; statusLabel: SessionSnapshot["statusLabel"]; isStreaming: boolean; isCompacting: boolean; isRetrying: boolean }
  | { type: "queue_update"; sessionKey: string; seq: number; queue: SessionQueueState }
  | { type: "state_patch"; sessionKey: string; seq: number; patch: Partial<Pick<SessionSnapshot, "codexFast" | "execution" | "model" | "availableModels" | "enabledModels" | "thinkingLevel" | "availableThinkingLevels" | "sessionName" | "sessionId" | "sessionFile" | "isStreaming" | "isCompacting" | "isRetrying" | "statusLabel" | "processState" | "processError" | "stats" | "tuiTerminalId" | "activeLeafId" | "diskTailEntryId" | "treeBranchCount" | "acpSessionAutoApprove" | "permission" | "bgProcesses" | "browserVerifications" | "osSandbox">> }
  | { type: "dialog_request"; sessionKey: string; seq: number; dialog: ExtensionDialogRequest }
  | { type: "dialog_resolved"; sessionKey: string; seq: number; dialogId: string }
  | { type: "extension_ui"; sessionKey: string; seq: number; action: "notify" | "setStatus" | "setWidget" | "setTitle" | "set_editor_text"; payload: Record<string, unknown> }
  | { type: "process_crashed"; sessionKey: string; seq: number; message: string; canRecover: boolean }
  | { type: "resync_required"; sessionKey: string; reason: string }
  | { type: "session_closed"; sessionKey: string }
  | { type: "sessions_changed"; projectId?: string; locations?: SessionLocation[] }
  | { type: "session_status"; sessionKey: string; sessionId: string; projectId: string;
      sessionFile?: string; isActiveInWeb: boolean; isLoaded?: boolean; canUnload?: boolean;
      activeStatus: "idle" | "running" | "waiting_input" }
  | { type: "task_finished"; sessionKey: string; sessionId: string; projectId: string; projectName: string;
      finishedAt: number; outcome: "completed" | "error" | "interrupted" }
  | { type: "service_stopping"; reason: string; restarting?: boolean }
  | { type: "subagent_update"; sessionKey: string; turnId?: string; run: SubagentRunSummary }
  | {
      type: "config_updated";
      scope: ConfigScope;
      resource: string;
      reloaded: number;
      deferred: number;
      source?: "ui" | "external";
      revision?: number;
    }
  | { type: "session_ui_state_updated"; state: SessionUiStateSnapshot }
  | { type: "git_status_updated"; projectId: string; folderId: string }
  | { type: "worktree_updated"; projectId: string; worktreeId?: string }
  | { type: "task_board_updated"; projectId: string; folderId?: string; boardId?: string }
  | { type: "automations_updated" }
  | { type: "pong" };

export type SessionActivityReason = "completed" | "waiting_input" | "error";

export interface SessionUiStateSnapshot {
  pinned: string[];
  activitySeq: Record<string, number>;
  readSeq: Record<string, number>;
  activityReason: Record<string, SessionActivityReason>;
  updatedAt: number;
}

export type SessionUiStatePatchRequest =
  | { action: "pin"; id: string }
  | { action: "unpin"; id: string }
  | { action: "mark_read"; id: string; readSeq?: number };

/**
 * Stable identifier for per-session UI state (pinning & monotonic unread cursor),
 * shared identically by daemon stores and browser components.
 */
export function sessionUiStateId(projectId: string, filePath?: string, sessionId?: string): string | null {
  if (!projectId) return null;
  if (filePath) return `${projectId}:${filePath}`;
  if (sessionId) return `${projectId}:id:${sessionId}`;
  return null;
}

export type ExternalEditorId = "antigravity" | "cursor" | "vscode" | "zed" | "idea";

export interface SessionTreeNodeView {
  id: string;
  parentId: string | null;
  type: string;
  role?: "user" | "assistant" | "custom" | "compaction" | "branch_summary" | "label" | "other";
  label?: string;
  timestamp?: string;
  excerpt: string;
  forkable: boolean;
  isActiveLeaf: boolean;
  isDiskTail: boolean;
  isOnActiveBranch: boolean;
  depth: number;
  children: SessionTreeNodeView[];
}

export interface SessionTreeResponse {
  sessionKey: string;
  activeLeafId: string | null;
  diskTailEntryId: string | null;
  isDetachedFromDiskTail: boolean;
  branchCount: number;
  roots: SessionTreeNodeView[];
}

export interface ForkSessionRequest {
  entryId: string;
  editedText?: string;
  keepImages?: boolean;
}

export interface ForkSessionResponse {
  kind: "session" | "draft";
  sessionKey: string;
  sessionId?: string;
  sessionFile?: string;
  text: string;
  images?: ImageContent[];
  snapshot: SessionSnapshot;
}

export interface TreeNavigateRequest {
  targetId: string;
  summarize?: boolean;
  customInstructions?: string;
  label?: string;
}

export interface TreeNavigateResponse {
  cancelled: boolean;
  leafId: string | null;
  diskTailEntryId: string | null;
  editorText?: string;
  editorImages?: ImageContent[];
  snapshot: SessionSnapshot;
}

export interface AvailableEditorInfo {
  id: ExternalEditorId;
  label: string;
}

export interface DaemonInfo {
  pid: number;
  port: number;
  host: string;
  instanceId: string;
  startedAt: string;
  version?: string;
  launchedBy?: "cli" | "desktop";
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
  os: "darwin" | "win32" | "other";
  arch: string;
  pty: { available: boolean; backend: PtyBackendKind; reason?: string };
  fileManager: { kind: FileManagerKind; labelZh: string; labelEn: string };
  nativeDirectoryPicker: boolean;
  availableEditors?: AvailableEditorInfo[];
  unsupportedToolGuardProviders?: string[];
  /** Feature flags derived from the connected Pi version. */
  pi: {
    mcpStateless2026: boolean;
    mcpSchema: boolean;
    powershellTool: boolean;
    openrouterChatImages: boolean;
    appendUsage: boolean;
    codemodePendingNamespaces?: boolean;
    literalToolPaths?: boolean;
    typedModelsJson?: boolean;
  };
}

export type StudioUpdatePhase =
  | "preparing"
  | "downloading"
  | "installing"
  | "setup"
  | "restarting"
  | "completed"
  | "failed";

export interface StudioUpdateProgress {
  active: boolean;
  phase: StudioUpdatePhase;
  /** Monotonic completion percentage in [0, 100]. */
  percent: number;
  version: string;
  downloadedBytes?: number;
  totalBytes?: number;
  startedAt: number;
  updatedAt: number;
}

export interface StudioUpdateStatus {
  currentVersion: string;
  state: "offline" | "current" | "available" | "unavailable";
  latestVersion?: string;
  installedVersion?: string;
  releaseUrl: string;
  canInstall: boolean;
  canRestart: boolean;
  progress?: StudioUpdateProgress;
}

export type OsSandboxEngine = "seatbelt" | "host";
export type OsSandboxNetworkMode = "allowlist" | "loopback-only" | "unrestricted";

export interface OsSandboxSettings {
  enabled: boolean;
  networkMode: OsSandboxNetworkMode;
  allowedDomains: string[];
  extraWritablePaths: string[];
  sandboxInFullMode: boolean;
}

export interface SessionOsSandboxState {
  active: boolean;
  supported: boolean;
  engine: OsSandboxEngine;
  engineLabel: string;
  networkMode: OsSandboxNetworkMode;
  sessionOverride?: "on" | "off";
  sessionAllowedDomains: string[];
}

export interface OsSandboxOverviewPayload {
  settings: OsSandboxSettings;
  engine: OsSandboxEngine;
  engineLabel: string;
  supported: boolean;
  available: boolean;
  detail: string;
  installHint?: string;
  dockerAvailable: boolean;
  proxyPort?: number;
  defaultAllowedDomains: string[];
  projectAllowedDomains?: string[];
  projectTrusted?: boolean;
}

export interface DaemonStatusPayload {
  running: boolean;
  version?: string;
  launchedBy?: "cli" | "desktop";
  connectedClients?: number;
  platform?: PlatformCapabilities;
  pid?: number;
  port?: number;
  url?: string;
  piBin?: string;
  piVersion?: string;
  piReferenceVersion?: string;
  piWarning?: string;
  piManagedInstalled?: boolean;
  piUsingManaged?: boolean;
  canInstallManagedPi?: boolean;
  startedAt?: string;
  idleTimeoutMs?: number;
  buildId?: string;
  currentBuildId?: string;
  staleBuild?: boolean;
  canRestart?: boolean;
  projects: RegisteredProject[];
  activeSessions: ActiveSessionSummary[];
  busySessions: ActiveSessionSummary[];
  activeAutomationRuns?: number;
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
  paths?: string[];
  folders?: Array<{ path: string; name: string }>;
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
  kind: "text" | "markdown" | "html" | "image" | "binary";
  folderId: string;
  folderName: string;
  relPath: string;
  absPath?: string;
  external?: boolean;
  name: string;
  size: number;
  mtimeMs?: number;
  truncated: boolean;
  readOnlyReason?: string;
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
  untracked?: boolean;
  mtimeMs?: number;
  size?: number;
  folderId: string;
  folderName: string;
}

export interface GitFolderStatus {
  folderId: string;
  folderName: string;
  folderPath: string;
  isGitRepo: boolean;
  repoRootAuthorized?: boolean;
  toplevelName?: string;
  branch: string;
  detached?: boolean;
  hasHead?: boolean;
  stagedCount?: number;
  ahead?: number;
  behind?: number;
  upstream?: string;
  inProgressOp?: "merge" | "rebase" | "cherry-pick";
  conflictFiles?: string[];
  indexFingerprint?: string;
  changes: GitChangedFile[];
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
  kind?: "local" | "remote";
  remote?: string;
  upstream?: string;
  track?: string;
}

export interface GitBranchesResponse {
  folderId: string;
  current: string;
  detached: boolean;
  hasHead: boolean;
  repoRootAuthorized: boolean;
  branches: GitBranchInfo[];
}

export type GitPullMode = "merge" | "rebase" | "ff-only";

export interface GitFetchResult {
  ok: true;
  folderId: string;
  summary: string;
  pruned: boolean;
}

export interface GitSyncActionResult {
  ok: boolean;
  folderId: string;
  action: "pull" | "merge" | "rebase" | "abort";
  summary: string;
  conflicted?: boolean;
  conflictFiles?: string[];
}

export interface GitDeleteBranchResult {
  ok: true;
  folderId: string;
  branch: string;
  forced: boolean;
}

export interface GitCompareFileEntry {
  path: string;
  oldPath?: string;
  status: "A" | "M" | "D" | "R" | "C" | "T" | "U";
  added: number | null;
  removed: number | null;
  isBinary: boolean;
  untracked?: boolean;
}

export interface GitCompareFilesResponse {
  folderId: string;
  baseRef: string;
  targetRef: string;
  defaultBaseRef?: string;
  totalAdded: number;
  totalRemoved: number;
  files: GitCompareFileEntry[];
}

export interface GitCompareDiffResponse {
  folderId: string;
  baseRef: string;
  targetRef: string;
  relPath: string;
  diff: string;
  truncated: boolean;
  isBinary: boolean;
  isUntracked?: boolean;
}

export interface GitLogRefPill {
  name: string;
  kind: "head" | "local" | "remote" | "tag";
}

export interface GitLogCommit {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  date: string;
  subject: string;
  body?: string;
  refs: GitLogRefPill[];
}

export interface GitLogResponse {
  folderId: string;
  ref: string;
  commits: GitLogCommit[];
  hasMore: boolean;
}

export interface GitCommitFilesResponse {
  folderId: string;
  fromHash?: string;
  toHash: string;
  totalAdded: number;
  totalRemoved: number;
  files: GitCompareFileEntry[];
}

export interface GitCommitDiffResponse {
  folderId: string;
  fromHash?: string;
  toHash: string;
  relPath: string;
  diff: string;
  truncated: boolean;
  isBinary: boolean;
}

export interface GitDiscardFileItem {
  path: string;
  mtimeMs?: number;
  size?: number;
}

export interface GitCommitResult {
  ok: boolean;
  commitHash: string;
  shortHash: string;
  summary: string;
  folderId: string;
}

export type DiffLayerKind = "git-staged" | "git-unstaged" | "git-untracked" | "session" | "turn";

export interface DiffLayerPayload {
  layer: DiffLayerKind;
  diff: string;
  fingerprint: string;
  diffVersion?: string;
  hunkIds?: string[];
  truncated?: boolean;
}

export interface GitFileDiffResponse {
  folderId: string;
  relPath: string;
  diff: string;
  fingerprint?: string;
  layers?: DiffLayerPayload[];
  truncated: boolean;
  isUntracked: boolean;
  isBinary: boolean;
}

export interface PiModelSettings {
  enabledModels: string[];
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingLevel;
  defaultContextWindow?: number;
  contextWindowOverrides?: Record<string, number>;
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
  supportsApiKey?: boolean;
  baseUrl?: string;
  api?: string;
}

export interface ProviderLoginFlowState {
  flowId: string;
  provider: string;
  method: "account" | "api_key";
  status: "running" | "waiting_input" | "completed" | "failed" | "cancelled";
  authUrl?: string;
  browserOpened?: boolean;
  deviceCode?: string;
  promptMessage?: string;
  maskInput?: boolean;
  logLines: string[];
  error?: string;
}

export interface CustomProviderModelInput {
  id: string;
  type?: "chat" | "image" | "classifier";
  name?: string;
  api?: string;
  baseUrl?: string;
  compat?: Record<string, unknown>;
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
  compat?: Record<string, unknown>;
  models: CustomProviderModelInput[];
}

export interface MagpieModelPreview {
  id: string;
  name: string;
  displayName?: string;
  owner?: string;
  api: string;
  reasoning: boolean;
  contextWindow?: number;
}

export type MagpieQoderSite = "qoder" | "qoder-cn";

export interface MagpieQoderLoginState {
  phase: "installing" | "signing_in" | "syncing" | "completed" | "failed" | "cancelled";
  site?: MagpieQoderSite;
  authUrl?: string;
  message?: string;
  error?: string;
}

export interface MagpieInstallState {
  phase: "downloading" | "verifying" | "installing" | "starting" | "completed" | "failed" | "cancelled";
  version?: string;
  percent?: number;
  message?: string;
  error?: string;
}

export interface MagpieStatusInfo {
  gatewayUrl: string;
  installed: boolean;
  canInstallApp: boolean;
  canLaunchApp: boolean;
  canInstallPlugin: boolean;
  running: boolean;
  version?: string;
  serves?: string;
  configured: boolean;
  configuredBaseUrl?: string;
  configuredModelCount: number;
  configuredModelIds: string[];
  hasEnabledModelsScope: boolean;
  viaPiMagpieExtension: boolean;
  qoderPluginInstalled: boolean;
  qoderLogin?: MagpieQoderLoginState;
  installState?: MagpieInstallState;
  modelCount: number;
  qoderModelCount: number;
  hasQoderModels: boolean;
  models: MagpieModelPreview[];
  modelsPreview: MagpieModelPreview[];
  error?: string;
}

export type MagpieActionKind =
  | "install_magpie"
  | "cancel_magpie_install"
  | "uninstall_magpie"
  | "launch"
  | "prepare_qoder_plugin"
  | "install_qoder_plugin"
  | "login_qoder"
  | "cancel_qoder_login";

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

export interface ProviderAllowanceExhaustion {
  resetAt?: string;
  detectedAt: number;
}

export interface ProviderLocalModelUsage {
  modelId: string;
  modelName: string;
  todayTokens: number;
  weekTokens: number;
  todayTurns: number;
  weekTurns: number;
  monthTokens?: number;
  monthTurns?: number;
}

export interface ProviderLocalUsageSummary {
  todayTokens: number;
  weekTokens: number;
  todayTurns: number;
  weekTurns: number;
  monthTokens?: number;
  monthTurns?: number;
  byModel?: ProviderLocalModelUsage[];
  allowanceExhausted?: ProviderAllowanceExhaustion;
}

export type UsageAnalyticsRange = "today" | "7d" | "30d" | "all";

export interface UsageAnalyticsSummary {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheHitRate?: number;
  calls: number;
  sessions: number;
  totalCost: number;
  avgTps?: number;
  avgTtftMs?: number;
  timedCalls: number;
  unmeteredCalls: number;
}

export interface UsageTimelineBucket {
  key: string;
  label: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  calls: number;
}

export interface UsageProviderBreakdown {
  id: string;
  label: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  calls: number;
  sharePercent: number;
  avgTps?: number;
}

export interface UsageModelBreakdown {
  key: string;
  provider: string;
  providerLabel: string;
  modelId: string;
  modelName: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheHitRate?: number;
  calls: number;
  sessions: number;
  cost: number;
  avgTps?: number;
  avgTtftMs?: number;
}

export interface UsageHourlyBucket {
  hour: number;
  tokens: number;
  calls: number;
}

export interface CacheFollowUps {
  calls: number;
  inputTokens: number;
  cacheReadTokens: number;
  pricedCalls: number;
  estimatedCost: number;
  timedCalls: number;
  totalTtftMs: number;
}

export interface UsageAnalyticsPayload {
  followUps?: { same: CacheFollowUps; switched: CacheFollowUps };
  range: UsageAnalyticsRange;
  granularity: "hour" | "day";
  generatedAt: number;
  summary: UsageAnalyticsSummary;
  timeline: UsageTimelineBucket[];
  byProvider: UsageProviderBreakdown[];
  byModel: UsageModelBreakdown[];
  hourly: UsageHourlyBucket[];
}

export interface ProviderQuotaEntry {
  providerId: string;
  label: string;
  /** International Qoder via Magpie. A CLI reading is independent of gateway windows and history. */
  qoderQuotaMissing?: boolean;
  qoderCliReference?: { window: ProviderQuotaWindow; stale: boolean; fetchedAt?: number };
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
  | { type: "terminal_gap"; terminalId: string }
  | { type: "terminal_exit"; terminalId: string; exitCode: number | null }
  | { type: "pong" };

export type WsTerminalClientMessage =
  | { type: "input"; dataBase64: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "ping" };

// === Configuration Control Plane (M2–M4) ===

export type ConfigScope = "global" | "project";
export type ConfigOrigin = "global" | "project" | "default";
export type DefaultProjectTrust = "ask" | "always" | "never";

export interface DualScopeSettingsPayload {
  agentDir: string;
  projectCwd?: string;
  globalPath: string;
  projectPath?: string;
  global: Record<string, unknown>;
  project: Record<string, unknown>;
  effective: Record<string, unknown>;
  sourceMap: Record<string, ConfigOrigin>;
  trustStatus?: ProjectTrustNotice;
  schemaInfo: {
    source: "pi-install" | "bundled";
    schemaVersion: string;
    connectedPiVersion?: string;
  };
}

export interface RawConfigPayload {
  file: "settings" | "mcp" | "models" | "keybindings" | "theme";
  scope: ConfigScope;
  path: string;
  exists: boolean;
  revision: string;
  rawText: string;
  redacted: boolean;
  schemaSource: "pi-install" | "bundled";
  schemaVersion: string;
  connectedPiVersion?: string;
  errors: Array<{ path: string; message: string; code: string; severity: "error" | "warning" }>;
  warnings: Array<{ path: string; message: string; code: string; severity: "error" | "warning" }>;
}

export interface TrustEntryRecord {
  path: string;
  decision: boolean;
}

export interface TrustStoreState {
  entries: TrustEntryRecord[];
  defaultProjectTrust: DefaultProjectTrust;
}

export interface RestoreInheritancePreview {
  kind: "inherit_trusted" | "inherit_denied" | "fallback_default";
  ancestorPath?: string;
  defaultProjectTrust: DefaultProjectTrust;
}

export interface TrustAuditResource {
  relPath: string;
  kind: "file" | "dir";
  preview?: string;
  truncated?: boolean;
  risks: string[];
}

export interface TrustStoreAudit {
  projectPath: string;
  ownDecision: boolean | null;
  inheritedDecision: boolean | null;
  inheritedFrom?: string;
  effectiveDecision: "trusted" | "denied" | "untrusted";
  defaultProjectTrust: DefaultProjectTrust;
  restoreInheritancePreview: RestoreInheritancePreview;
  resources: TrustAuditResource[];
  truncatedResources?: boolean;
}

export interface ContextFileEntry {
  id: string;
  kind: "agents" | "system";
  scope: "global" | "ancestor" | "project";
  name: string;
  path: string;
  exists: boolean;
  effective: boolean;
  sizeBytes: number;
  trustGated: boolean;
  isSymlink?: boolean;
  symlinkTarget?: string;
  symlinkBlockedReason?: string;
  note?: string;
}

export interface ContextFilesPayload {
  agentDir: string;
  projectCwd?: string;
  files: ContextFileEntry[];
}

export interface ContextFileContent {
  entry: ContextFileEntry;
  content: string;
}

export interface PackageResourceFilters {
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

export interface PackageEntryInfo {
  source: string;
  identity: string;
  scope: ConfigScope;
  kind: "npm" | "git" | "local" | "builtin";
  installed: boolean;
  installPath?: string;
  version?: string;
  filters: PackageResourceFilters;
  discoveredResources?: {
    extensions: string[];
    skills: string[];
    prompts: string[];
    themes: string[];
  };
}

export interface BuiltinPackageStatus {
  id: string;
  label: string;
  description: string;
  enabled: boolean;
  scope: ConfigScope;
}

export interface PackagesOverviewPayload {
  agentDir: string;
  projectCwd?: string;
  packages: PackageEntryInfo[];
  builtins: BuiltinPackageStatus[];
}

export interface PackageRegistryItem {
  name: string;
  version: string;
  description: string;
  author?: string;
  updatedAt?: string;
  npmUrl?: string;
  repoUrl?: string;
}

export interface PackageRegistryResult {
  offline: boolean;
  query: string;
  page: number;
  total: number;
  packages: PackageRegistryItem[];
}

export type McpExposureMode = "codemode" | "deferred" | "direct" | "hidden" | "codemode-deferred";

export interface McpServerEntryInfo {
  name: string;
  canonicalName: string;
  scope: ConfigScope;
  transport: "stdio" | "http" | "project_override";
  enabled: boolean;
  exposure: McpExposureMode;
  managedPreset: boolean;
  config: Record<string, unknown>;
}

export interface McpServersPayload {
  agentDir: string;
  projectCwd?: string;
  globalAutoEnableCodemode: boolean;
  projectAutoEnableCodemode?: boolean;
  trustStatus?: ProjectTrustNotice;
  servers: McpServerEntryInfo[];
}

export interface McpServerTestResult {
  name: string;
  ok: boolean;
  state: string;
  tools: Array<{ name: string; description?: string }>;
  errors: string[];
  durationMs: number;
}

export interface McpOAuthFlowState {
  flowId: string;
  serverName: string;
  status: "running" | "waiting_input" | "completed" | "failed" | "cancelled";
  authUrl?: string;
  promptMessage?: string;
  logLines: string[];
  error?: string;
}

export type McpImportSourceKind =
  | "claude-desktop"
  | "claude-code"
  | "cursor"
  | "vscode"
  | "codex"
  | "opencode";

export interface McpImportCandidate {
  id: string;
  source: McpImportSourceKind;
  sourcePath: string;
  name: string;
  transport: "stdio" | "http" | "sse";
  unsupportedSse: boolean;
  needsManualReview: boolean;
  collisionWith?: string;
  detectedSecrets: Array<{ location: "env" | "headers"; key: string; suggestedEnvVar: string }>;
  warnings: string[];
  config: Record<string, unknown>;
}

export interface McpImportScanPayload {
  sources: Array<{ source: McpImportSourceKind; label: string; path: string; found: boolean; count: number }>;
  candidates: McpImportCandidate[];
}

export interface McpImportApplyItem {
  id: string;
  targetName?: string;
  conflictPolicy: "skip" | "overwrite" | "rename";
  convertSecretsToEnvRef: boolean;
}

export interface SkillEntryInfo {
  id: string;
  name: string;
  description: string;
  disableModelInvocation: boolean;
  source: "global-pi" | "global-agents" | "project-pi" | "project-agents" | "package";
  path: string;
  dirName: string;
  editable: boolean;
  trustGated: boolean;
  shadowedBy?: string;
  validationWarnings: string[];
  body: string;
}

export interface SkillsOverviewPayload {
  agentDir: string;
  projectCwd?: string;
  skills: SkillEntryInfo[];
  trustStatus?: ProjectTrustNotice;
}

export interface PromptTemplateEntry {
  id: string;
  fileName: string;
  commandName: string;
  description: string;
  argumentHint?: string;
  source: "global" | "project" | "package";
  path: string;
  editable: boolean;
  trustGated: boolean;
  body: string;
}

export interface PromptsOverviewPayload {
  agentDir: string;
  projectCwd?: string;
  prompts: PromptTemplateEntry[];
  trustStatus?: ProjectTrustNotice;
}

export interface KeybindingActionSchema {
  id: string;
  description: string;
  defaultKeys?: string[];
}

export interface KeybindingsPayload {
  agentDir: string;
  path: string;
  schemaSource: "pi-install" | "bundled";
  schemaVersion: string;
  actions: KeybindingActionSchema[];
  bindings: Record<string, string | string[]>;
}

export interface ThemeSummary {
  id: string;
  name: string;
  appearance?: string;
  scope: ConfigScope;
  path: string;
  trustGated: boolean;
  rawText: string;
}

export interface ThemesOverviewPayload {
  agentDir: string;
  projectCwd?: string;
  themes: ThemeSummary[];
  trustStatus?: ProjectTrustNotice;
}

export type AgentRoleSource =
  | "builtin"
  | "global"
  | "project"
  | "global-agents"
  | "global-claude"
  | "project-agents"
  | "project-claude";

export interface AgentRoleEntry {
  name: string;
  description: string;
  model?: string;
  thinking?: ThinkingLevel;
  tools: string[];
  body: string;
  source: AgentRoleSource;
  editable: boolean;
  trustGated?: boolean;
  blockedByTrust?: boolean;
  path?: string;
  isBuiltin?: boolean;
  overridesBuiltin?: boolean;
  shadowedBy?: string;
}

export interface AgentsOverviewPayload {
  agentDir: string;
  projectCwd?: string;
  roles: AgentRoleEntry[];
  activeRoles: AgentRoleEntry[];
  trustStatus?: ProjectTrustNotice;
}

// === §7.3 Incremental Project File Index ===

export interface WorkspaceIndexedFile {
  folderId: string;
  folderName: string;
  relPath: string;
  name: string;
  ext?: string;
}

export interface WorkspaceFileIndexResponse {
  query: string;
  entries: WorkspaceIndexedFile[];
  totalIndexed: number;
  truncated: boolean;
}

// === §7.4 Git Advanced Delivery (Hunk Stage, AI Commit, Push/PR) ===

export interface GitHunkActionRequest {
  folderId: string;
  relPath: string;
  diffVersion: string;
  hunkId: string;
}

export interface GitAiCommitMessageResult {
  message: string;
  provider: string;
  modelId: string;
  redactedCount: number;
  truncated: boolean;
}

export interface GitExistingPrInfo {
  number: number;
  url: string;
  title: string;
  isDraft: boolean;
}

export interface GitRemoteDeliveryStatus {
  folderId: string;
  branch: string;
  detached: boolean;
  headHash?: string | null;
  remotes: string[];
  defaultRemote: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
  ghUser?: string;
  existingPr: GitExistingPrInfo | null;
  defaultBaseBranch?: string;
}

export interface GitPushResult {
  ok: true;
  branch: string;
  remote: string;
  upstream: string;
  output: string;
}

export interface GitCreatePrRequest {
  folderId: string;
  expectedBranch: string;
  title: string;
  body?: string;
  base?: string;
  draft?: boolean;
}

export interface GitCreatePrResult {
  ok: true;
  url: string;
  title: string;
  draft: boolean;
}

// === §7.2 Atomic Joint Checkpoint Revert ===

export interface CheckpointFilePlanSummary {
  path: string;
  action: "restore" | "delete";
  turnCount: number;
}

export interface CheckpointBlocker {
  code:
    | "busy"
    | "no_parent_leaf"
    | "leaf_mismatch"
    | "outside_project"
    | "missing_snapshot"
    | "symlink"
    | "file_conflict"
    | "unrevertible_change";
  path?: string;
  message: string;
}

export interface CheckpointPreviewResponse {
  canRevert: boolean;
  targetTurnId: string;
  targetEntryId: string | null;
  targetParentLeafId: string | null;
  activeLeafId: string | null;
  planFingerprint?: string;
  tailTurnIds: string[];
  tailTurnCount: number;
  plannedFiles: CheckpointFilePlanSummary[];
  blockers: CheckpointBlocker[];
  editorText?: string;
}

export interface CheckpointRevertRequest {
  turnId: string;
  expectedLeafId?: string | null;
  planFingerprint?: string;
  mode?: "conversation" | "both";
}

export interface ResendRequest {
  turnId: string;
  entryId: string;
  message: string;
  mode: "conversation" | "both";
  expectedLeafId: string;
  planFingerprint?: string;
}

export interface ResendResult {
  sent: boolean;
  revertedPaths: string[];
  snapshot: SessionSnapshot;
}

export interface CheckpointRevertResponse {
  ok: true;
  checkpointId: string;
  revertedTurnIds: string[];
  revertedPaths: string[];
  activeLeafId: string | null;
  editorText?: string;
  editorImages?: ImageContent[];
  snapshot: SessionSnapshot;
}

// === §7.1 Scheduled Automations ===

export type AutomationMode = "read-only" | "isolated-worktree";
export type AutomationMisfirePolicy = "skip" | "run-once";
export type AutomationRunStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "budget_exceeded"
  | "interrupted";

export interface AutomationDefinition {
  id: string;
  name: string;
  projectId: string;
  prompt: string;
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  cron: string;
  runAt?: number;
  timezone: string;
  mode: AutomationMode;
  enabled: boolean;
  misfirePolicy: AutomationMisfirePolicy;
  maxDurationSec: number;
  maxSubagents: number;
  maxCostUsd?: number;
  createdAt: number;
  updatedAt: number;
  lastEvaluatedAt?: number;
  lastRunAt?: number;
  lastRunStatus?: AutomationRunStatus;
}

export interface AutomationRunRecord {
  runId: string;
  automationId: string;
  automationName: string;
  projectId: string;
  mode: AutomationMode;
  trigger: "scheduled" | "manual";
  scheduleSlot?: string;
  status: AutomationRunStatus;
  startedAt: number;
  endedAt?: number;
  worktreeId?: string;
  worktreeBranch?: string;
  provider?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
  costUsd?: number;
  deniedDialogsCount: number;
  reportMarkdown?: string;
  errorMessage?: string;
}

export interface AutomationsOverviewPayload {
  automations: AutomationDefinition[];
  runs: AutomationRunRecord[];
  activeRunCount: number;
}

export interface SideQuestionMessage {
  role: "user" | "assistant";
  content: string;
}

export interface SideQuestionResponse {
  answer: string;
  modelLabel?: string;
}

export interface SessionRecapResponse {
  goal: string;
  completed: string[];
  openItems: string[];
  nextStep: string;
  turnCount: number;
  modelLabel?: string;
  usedFallback?: boolean;
}

export interface ProjectAgentsInitResponse {
  projectName: string;
  targetPath: string;
  exists: boolean;
  existingContent: string;
  draft: string;
  detectedFiles: string[];
  modelLabel?: string;
  usedFallback?: boolean;
}

export interface ProjectAgentsWriteResponse {
  targetPath: string;
  bytes: number;
}

// === Subscription Quota Burn History ===

export interface QuotaHistorySample {
  breakBefore?: boolean;
  ts: number;
  remainingPercent: number;
  resetAt?: string;
}

export interface QuotaHistoryDailyBurn {
  parts?: number[];
  unassigned?: number;
  dateKey: string;
  label: string;
  consumedPercent: number;
  resetCount: number;
  sampleCount: number;
}

export interface QuotaHistoryWindowSeries {
  windowId: string;
  windowLabel: string;
  currentRemainingPercent?: number;
  resetAt?: string;
  todayConsumedPercent: number;
  periodConsumedPercent: number;
  resetCount: number;
  daily: QuotaHistoryDailyBurn[];
  samples: QuotaHistorySample[];
}

export interface QuotaHistoryProviderSeries {
  providerId: string;
  label: string;
  plan?: string;
  defaultWindowId: string;
  windows: QuotaHistoryWindowSeries[];
}

export interface QuotaHistoryPayload {
  days: 7 | 30;
  generatedAt: number;
  providers: QuotaHistoryProviderSeries[];
  sampleCount: number;
}

// === M7: Incremental Repo Map, Local Hybrid Codebase Search & Tool Search ===

export type RepoMapSymbolKind =
  | "class"
  | "interface"
  | "type"
  | "function"
  | "method"
  | "const"
  | "struct"
  | "trait"
  | "enum"
  | "heading";

export interface RepoMapSymbolEntry {
  name: string;
  kind: RepoMapSymbolKind;
  signature: string;
  line: number;
  exported?: boolean;
}

export interface CodebaseIntelSettings {
  enabled: boolean;
  defaultMaxTokens: number;
}

export interface RepoMapStatusPayload {
  enabled: boolean;
  workspaceRoot: string;
  fileCount: number;
  symbolCount: number;
  edgeCount: number;
  languages: Record<string, number>;
  builtAt?: number;
  buildDurationMs?: number;
  truncated: boolean;
  watching: boolean;
}

export interface RepoMapQueryResult {
  ok: boolean;
  workspaceRoot: string;
  tree: string;
  fileCount: number;
  includedFiles: number;
  symbolCount: number;
  estimatedTokens: number;
  maxTokens: number;
  truncated: boolean;
  builtAt: number;
  buildDurationMs: number;
  error?: string;
}

export interface CodebaseSearchHit {
  path: string;
  line: number;
  symbol?: string;
  kind?: RepoMapSymbolKind | "file";
  score: number;
  snippet: string;
}

export interface CodebaseSearchResult {
  ok: boolean;
  query: string;
  totalIndexedFiles: number;
  hits: CodebaseSearchHit[];
  error?: string;
}

export interface ToolSearchMatch {
  kind: "mcp" | "skill";
  name: string;
  source: string;
  description: string;
  exposure?: string;
  invocationHint: string;
  score: number;
}

export interface ToolSearchResult {
  ok: boolean;
  query: string;
  scope: "all" | "mcp" | "skill";
  matches: ToolSearchMatch[];
  totalMcpServers: number;
  totalSkills: number;
}

export interface CodebaseIntelOverviewPayload {
  settings: CodebaseIntelSettings;
  status: RepoMapStatusPayload | null;
}

export interface SessionRepoMapPayload {
  status: RepoMapStatusPayload;
  map: RepoMapQueryResult;
}

// === M8: Multi-Lens Structured Diff Review & Semi-Auto GitHub CI / PR Loop ===

export type ReviewFindingSeverity = "P0" | "P1" | "P2";

export type ReviewFindingCategory =
  | "bug"
  | "security"
  | "performance"
  | "test"
  | "maintainability";

export type ReviewFindingStatus = "open" | "fixed" | "dismissed";

export type ReviewFindingLens = "bug" | "security" | "test" | "general";

export interface ReviewFinding {
  id: string;
  path: string;
  line: number;
  endLine?: number;
  severity: ReviewFindingSeverity;
  category: ReviewFindingCategory;
  title: string;
  detail: string;
  suggestion?: string;
  lens?: ReviewFindingLens;
  status: ReviewFindingStatus;
}

export interface StructuredReviewResult {
  reviewId: string;
  mode: "single" | "multi-lens";
  scope: "uncommitted" | "base" | "commit";
  baseRef?: string;
  createdAt: number;
  summary: string;
  findings: ReviewFinding[];
  truncatedDiff?: boolean;
  modelLabel?: string;
  lensesRun: string[];
}

export interface GhCiCheckItem {
  name: string;
  workflow?: string;
  status: "completed" | "in_progress" | "queued" | "unknown";
  conclusion: "success" | "failure" | "cancelled" | "skipped" | "neutral" | "pending";
  runId?: string;
  jobId?: string;
  link?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
}

export interface GhCiFailedLogPayload {
  runId: string;
  workflowName?: string;
  jobName?: string;
  headBranch?: string;
  logExcerpt: string;
  truncated: boolean;
  rawBytes: number;
}

export interface GhPrReviewComment {
  id: string;
  threadId?: string;
  path: string;
  line: number;
  originalLine?: number;
  author: string;
  body: string;
  url?: string;
  createdAt?: string;
  outdated?: boolean;
  inReplyToId?: string;
}

export interface GhCiPrOverviewPayload {
  folderId: string;
  branch: string | null;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
  ghUser?: string;
  pr: GitExistingPrInfo | null;
  checks: GhCiCheckItem[];
  prComments: GhPrReviewComment[];
  fetchedAt: number;
  error?: string;
}

export interface GhPrCommentReplyResult {
  ok: true;
  prNumber: number;
  commentId: string;
  replyId?: string;
  url?: string;
}

// === M9: Persistent Cross-Session Task DAG (.pi/tasks/) & Contract Note Relay ===

export type TaskNodeStatus = "todo" | "in_progress" | "blocked" | "done" | "skipped";
export type TaskBoardStatus = "active" | "completed" | "archived";

export interface TaskBoardNode {
  id: string;
  title: string;
  description: string;
  status: TaskNodeStatus;
  dependsOn: string[];
  required?: boolean;
  ownedPaths?: string[];
  verification?: string;
  contractNotes?: string;
  changedFiles?: string[];
  verificationResult?: string;
  lastSessionId?: string;
  updatedAt: number;
}

export interface TaskBoardNodeView extends TaskBoardNode {
  ready: boolean;
  layer: number;
  unresolvedDeps: string[];
}

export interface TaskBoardStats {
  total: number;
  done: number;
  skipped: number;
  inProgress: number;
  blocked: number;
  todo: number;
  ready: number;
  requiredRemaining: number;
}

export interface TaskBoardDocument {
  version: 1;
  id: string;
  title: string;
  summary?: string;
  status: TaskBoardStatus;
  createdAt: number;
  updatedAt: number;
  sourcePlanTitle?: string;
  nodes: TaskBoardNode[];
}

export interface TaskBoardView extends Omit<TaskBoardDocument, "nodes"> {
  nodes: TaskBoardNodeView[];
  stats: TaskBoardStats;
}

export interface TaskBoardSummary {
  id: string;
  title: string;
  summary?: string;
  status: TaskBoardStatus;
  createdAt: number;
  updatedAt: number;
  sourcePlanTitle?: string;
  stats: TaskBoardStats;
}

export interface ProjectTaskBoardsOverviewItem {
  projectId: string;
  projectName: string;
  folderId: string;
  boards: TaskBoardSummary[];
}

// === M10: Workbench Isolated Live Web Preview + DOM Element Picker & Source Locator ===

export interface PickedDomElementStyles {
  display: string;
  position: string;
  fontSize: string;
  fontWeight: string;
  color: string;
  backgroundColor: string;
  padding: string;
  margin: string;
  borderRadius: string;
  gap?: string;
}

export interface PickedDomElementPayload {
  tagName: string;
  id?: string;
  classList: string[];
  selector: string;
  role?: string;
  ariaLabel?: string;
  testId?: string;
  sourceHint?: string;
  componentName?: string;
  textPreview: string;
  outerHtmlPreview: string;
  rect: { x: number; y: number; width: number; height: number };
  computedStyles: PickedDomElementStyles;
  route: string;
}

export interface LivePreviewRuntimeErrorItem {
  id: string;
  kind: "console" | "pageerror" | "network";
  message: string;
  detail?: string;
  ts: number;
  count: number;
}

export interface LivePreviewSessionPayload {
  token: string;
  previewOrigin: string;
  iframeUrl: string;
  targetOrigin: string;
  initialRoute: string;
  bridgeNonce: string;
  expiresAt: number;
}

export interface DomSourceCandidate {
  relPath: string;
  line: number;
  confidence: "high" | "medium" | "low";
  score: number;
  matchedSignals: string[];
  snippet: string;
}

export interface LocateDomSourceResponse {
  candidates: DomSourceCandidate[];
  scannedFiles: number;
  durationMs: number;
}
