export interface ShellToken {
  type: "word" | "op" | "redir" | "inredir";
  value: string;
  raw?: string;
  quoted?: boolean;
}

export interface ParsedShellCommand {
  executable: string;
  rawExecutable: string;
  args: string[];
  rawArgs: string[];
  writeRedirects: string[];
}

export interface ParsedShellScript {
  pipelines: Array<Array<{
    envVars: string[];
    words: string[];
    rawWords: string[];
    writeRedirects: string[];
  }>>;
  commands: ParsedShellCommand[];
  writeRedirects: string[];
  dynamicEval: boolean;
}

export interface ShellPathCheckers {
  expandHomePath: (rawPath: string) => string;
  checkPathInsideRoots: (
    candidateRawPath: string,
    cwd: string,
    canonicalRoots: string[]
  ) => { inside: boolean; escapedBySymlink: boolean; resolvedTarget: string };
  isSensitiveFileTarget: (resolvedPath: string) => boolean;
}

export interface ShellRiskAssessment {
  risky: boolean;
  hardRedline?: boolean;
  tier: "safe" | "grey" | "hard-risky";
  reason?: string;
  ruleKey?: string;
}

export function tokenizeShell(raw: string): ShellToken[];
export function parseShellScript(rawCommand: string, depth?: number): ParsedShellScript;
export function assessShellCommand(
  rawCommand: string,
  cwd: string,
  canonicalRoots: string[],
  pathCheckers?: ShellPathCheckers
): ShellRiskAssessment;
