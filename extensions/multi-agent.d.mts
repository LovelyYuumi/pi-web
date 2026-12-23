import type { SubagentRunSummary } from "../src/shared/types.js";

export const SUBAGENT_PROTOCOL_PREFIX = "__PI_STUDIO_SUBAGENT_V1__:";
export const SUBAGENT_MESSAGE_PROTOCOL_PREFIX = "__PI_STUDIO_SUBAGENT_MSG_V1__:";
export const AGENT_COMMAND = "/agent";
export const TEAM_COMMAND = "/team";
export const MAX_SUBAGENT_TASKS = 8;

export interface ParsedSubagentProtocolTask {
  role: string;
  task: string;
  model?: string;
  thinking?: string;
  timeoutMinutes?: number;
  dependsOn?: number[];
  workspace?: "inherit" | "worktree";
  keepSession?: boolean;
}

export function parseSubagentProtocol(placeholder: unknown): { tasks: ParsedSubagentProtocolTask[] } | null;
export function parseSubagentMessageProtocol(placeholder: unknown): {
  runId: string;
  message: string;
  timeoutMinutes?: number;
} | null;
export function validPredecessors(list: unknown, index: number): list is number[];
export function normalizeSubagentTasks(rawTasks: unknown): ParsedSubagentProtocolTask[];
export default function multiAgentExtension(pi: unknown): void;

export type _SubagentSummaryRef = SubagentRunSummary;
