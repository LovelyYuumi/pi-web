import type { SessionPermissionMode } from "../src/shared/types.js";

export declare const PERMISSION_STATUS_KEY = "pi-studio-permission";
export declare const PERMISSION_STATE_CUSTOM_TYPE = "pi-studio-permission-state";
export declare const PERMISSION_LOCK_EVENT = "pi-studio:readonly-lock";
export declare const PERMISSION_COMMAND = "permission";
export declare const PERMISSION_MODES: readonly SessionPermissionMode[];
export declare function readExtensionPermissionMode(pi: unknown): SessionPermissionMode | undefined;

export declare const READ_ONLY_CORE_TOOLS: readonly ["read", "grep", "find", "ls"];
export declare const READ_ONLY_META_TOOLS: readonly [
  "ask_question",
  "plan_ready",
  "run_subagent",
  "run_subagents"
];

export declare function getSharedExtensionBus(pi: unknown):
  | {
      on(eventName: string, fn: (payload: any) => void): () => void;
      emit(eventName: string, payload?: unknown): void;
    }
  | undefined;

export declare function supportsProviderToolGuard(provider: string | undefined): boolean;

export declare function isToolAllowedInReadOnly(toolName: string): boolean;

export declare function computeEffectiveActiveTools(
  allToolNames: readonly string[],
  options?: {
    effectiveReadOnly?: boolean;
    baseActiveTools?: readonly string[] | null;
  }
): string[];

export declare function classifyRiskyToolCall(
  toolName: string,
  input: unknown,
  authorizedRoots?: readonly string[],
  cwd?: string
): { risky: boolean; reason?: string; ruleKey?: string };

export default function permissionGuardExtension(pi: any): void;
