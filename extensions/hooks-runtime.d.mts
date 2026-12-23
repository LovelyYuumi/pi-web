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

export interface HookRuleInput {
  id?: string;
  name?: string;
  matcher?: string;
  pathGlob?: string;
  type?: HookHandlerType;
  command?: string;
  instructions?: string;
  timeoutMs?: number;
  onError?: HookOnErrorPolicy;
  enabled?: boolean;
}

export interface ResolvedHookRule {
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

export interface BuiltinHookTemplate {
  templateId: string;
  event: HookEventName;
  title: string;
  description: string;
  rule: Required<Pick<HookRuleInput, "id" | "name" | "type" | "timeoutMs" | "onError" | "enabled">> &
    Omit<HookRuleInput, "id" | "name" | "type" | "timeoutMs" | "onError" | "enabled">;
}

export interface HookExecutionRecord {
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

export interface EffectiveHooksSnapshot {
  globalPath: string;
  projectPath: string;
  globalHooks: ResolvedHookRule[];
  projectHooks: ResolvedHookRule[];
  claudeHooks: ResolvedHookRule[];
  activeHooks: ResolvedHookRule[];
  pendingTrustHooks: ResolvedHookRule[];
  projectTrusted: boolean;
}

export declare const HOOK_EVENTS: readonly HookEventName[];
export declare const HOOK_EVENT_SET: ReadonlySet<string>;
export declare const HOOK_STATUS_KEY: "pi-studio-hook-event";
export declare const PRE_GOAL_COMPLETE_BUS_EVENT: "pi-studio:pre-goal-complete";
export declare const TASK_COMPLETED_BUS_EVENT: "pi-studio:task-completed";
export declare const DEFAULT_HOOK_TIMEOUT_MS: number;
export declare const MIN_HOOK_TIMEOUT_MS: number;
export declare const MAX_HOOK_TIMEOUT_MS: number;
export declare const BUILTIN_HOOK_TEMPLATES: readonly BuiltinHookTemplate[];

export declare function clampHookTimeoutMs(raw: unknown): number;
export declare function normalizeHooksDocument(
  doc: unknown,
  source: HookSource,
  filePath: string
): ResolvedHookRule[];
export declare function hasClaudeProjectHooks(cwd: string): string[];
export declare function loadEffectiveHooks(options: {
  agentDir?: string;
  cwd?: string;
  projectTrusted?: boolean;
}): EffectiveHooksSnapshot;
export declare function matchesPathGlob(pathGlob: string | undefined, rawFilePath: string | undefined, cwd?: string): boolean;
export declare function matchesHookRule(rule: ResolvedHookRule, payload: Record<string, unknown>, cwd?: string): boolean;
export declare function executeHooksForEvent(options: {
  event: HookEventName;
  rules: readonly ResolvedHookRule[];
  payload?: Record<string, unknown>;
  cwd?: string;
  ctx?: any;
  pi?: any;
  onRecord?: (record: HookExecutionRecord) => void;
}): Promise<{
  blocked: boolean;
  blockReason?: string;
  additionalContext: string[];
  records: HookExecutionRecord[];
}>;
