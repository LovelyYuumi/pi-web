export declare const GOAL_REVIEW_TITLE = "Pi Studio · 交付验收";
export declare const GOAL_COMMAND = "/goal";
export declare const GOAL_RECOVERY_KEY = "pi-studio-goal-recovery";
export function goalRecoveryPrompt(recovery: { goal: string; title?: string; requirements?: {text:string;checks:number[]}[]; verification?: string[] }): string;
export declare const GOAL_STATUS_KEY = "pi-studio-goal";
export declare const GOAL_STATE_CUSTOM_TYPE = "pi-studio-goal-state";
export declare const GOAL_CONTINUE_CUSTOM_TYPE = "pi-studio-goal-continue";
export declare const GOAL_NOTICE_CUSTOM_TYPE = "pi-studio-goal-notice";
export { GOAL_DEFAULT_MAX_ROUNDS, GOAL_MAX_ROUNDS_LIMIT, parseGoalArgs } from "./goal-command.mjs";

export function buildGoalSystemDirective(state: {
  goal: string;
  round: number;
  maxRounds: number;
  boardId?: string;
}): string

export default function (pi: unknown): void;
