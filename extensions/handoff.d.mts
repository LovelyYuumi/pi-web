export declare const HANDOFF_COMMAND = "pi-studio-handoff";
export declare const HANDOFF_STATUS_KEY = "pi-studio-handoff";

export interface ParsedHandoffPayload {
  reqId: string;
  goal: string;
  language: "zh-CN" | "en";
  sourceSessionTitle: string;
}

export declare function parseHandoffPayload(rawArgs: string): ParsedHandoffPayload | null;
export declare function serializeBranchForHandoff(branch: unknown[], maxChars?: number): string;
export declare function deriveSuggestedTitle(goal: string, sourceSessionTitle?: string, language?: "zh-CN" | "en"): string;
export declare function buildFallbackHandoffBrief(branch: unknown[], goal: string, language?: "zh-CN" | "en"): string;

export default function handoffExtension(pi: any): void;
