export const CODEX_IMAGE: { id: string; provider: string; name: string };
export const CODEX_IMAGE_ERRORS: Record<string, string>;
export function resolveCodexCli(): string;
export function resolveCodexCliAsync(): Promise<string>;
export function resolveWindowsCmdInPath(cmd: string, pathEnv?: string, exists?: (p: string) => boolean): string | null;
export function resolveCodexSpawnSpec(
  signal: AbortSignal,
  deps?: { cli?: string; platform?: NodeJS.Platform; pathEnv?: string; exists?: (p: string) => boolean }
): Promise<{ file: string; args: string[] }>;
export function availableCodexImage(signal: AbortSignal): Promise<boolean>;
export function generateCodexImage(prompt: string, signal: AbortSignal): Promise<Buffer[]>;