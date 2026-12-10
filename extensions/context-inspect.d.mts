import type { SessionContextBreakdown } from "../src/shared/types.js";

export declare const CONTEXT_INSPECT_COMMAND = "pi-studio-context-inspect";
export declare const CONTEXT_INSPECT_STATUS_KEY = "pi-studio-context-inspect";

export declare function estimateTextTokens(text: string): number;
export declare function splitSystemPromptParts(systemPrompt: string): SessionContextBreakdown["systemParts"];
export declare function sliceActiveBranch(branch: unknown[]): { entries: unknown[]; compacted: boolean };
export declare function computeContextBreakdown(input: {
  systemPrompt?: string;
  tools?: Array<{ name: string; description?: string; parameters?: unknown }>;
  activeToolNames?: string[];
  branch?: unknown[];
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null };
  live?: boolean;
  now?: number;
}): SessionContextBreakdown;

export default function contextInspectExtension(pi: any): void;
