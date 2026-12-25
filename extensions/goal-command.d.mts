export declare const GOAL_DEFAULT_MAX_ROUNDS = 20;
export declare const GOAL_MAX_ROUNDS_LIMIT = 100;

export function clampMaxRounds(value: number): number;
export interface ParsedGoalInvocation {
  action: "start" | "stop" | "status" | "resume" | "dismiss" | "edit";
  checkpoint?: string;
  objective: string;
  maxRounds: number;
  hasMaxRounds?: boolean;
  boardId?: string;
  hasBoardId?: boolean;
}
export function parseGoalArgs(rawArgs: string): ParsedGoalInvocation;
