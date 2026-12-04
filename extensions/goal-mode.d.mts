export declare const GOAL_COMMAND = "/goal";
export declare const GOAL_STATUS_KEY = "pi-studio-goal";
export declare const GOAL_STATE_CUSTOM_TYPE = "pi-studio-goal-state";
export declare const GOAL_CONTINUE_CUSTOM_TYPE = "pi-studio-goal-continue";
export declare const GOAL_NOTICE_CUSTOM_TYPE = "pi-studio-goal-notice";
export declare const GOAL_DEFAULT_MAX_ROUNDS = 20;
export declare const GOAL_MAX_ROUNDS_LIMIT = 100;

export function parseGoalArgs(rawArgs: string): {
  action: "start" | "stop" | "status";
  objective: string;
  maxRounds: number;
}

export function buildGoalSystemDirective(state: {
  goal: string;
  round: number;
  maxRounds: number;
}): string

export default function (pi: unknown): void;
