export declare const PLAN_COMMAND = "/plan";
export declare const PLAN_STATUS_KEY = "pi-studio-plan";
export declare const PLAN_STATE_CUSTOM_TYPE = "pi-studio-plan-state";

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

export declare function planExecutionPrompt(state: PlanModeState, goal?: boolean, boardId?: string): string;
export declare function planCheckIndexes(verification: string[]): number[];

export declare function parsePlanArgs(rawArgs: string): {
  action: "start" | "stop" | "status" | "approve";
  topic: string;
  revision?: number;
  leafId?: string;
  sessionId?: string;
  noRun?: boolean;
  goal?: boolean;
  boardId?: string;
};

export declare function buildPlanSystemDirective(state: PlanModeState): string;

export default function planModeExtension(pi: any): void;
