export declare const REVIEW_COMMAND = "/review";
export declare const REVIEW_STATUS_KEY = "pi-studio-review";

export interface ParsedReviewArgs {
  mode: "uncommitted" | "base" | "commit" | "session";
  baseBranch?: string;
  commitRef?: string;
  bundleFile?: string;
  focus: string;
  error?: string;
}

export declare function parseReviewArgs(rawArgs: string): ParsedReviewArgs;
export declare function resolveFixedMergeBase(cwd: string, baseBranch: string): string | null;
export declare function collectGitReviewDiff(
  cwd: string,
  parsed: ParsedReviewArgs,
  mergeBaseSha?: string | null
): { text: string; truncated: boolean };
export declare function buildReviewSystemDirective(
  parsed: ParsedReviewArgs,
  extraContext?: { mergeBaseSha?: string | null; diffBundle?: string }
): string;

export default function codeReviewExtension(pi: any): void;
