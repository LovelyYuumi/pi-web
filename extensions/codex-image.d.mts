export const CODEX_IMAGE: { id: string; provider: string; name: string };
export const CODEX_IMAGE_ERRORS: Record<string, string>;
export function resolveCodexCli(): string;
export function availableCodexImage(signal: AbortSignal): Promise<boolean>;
export function generateCodexImage(prompt: string, signal: AbortSignal): Promise<Buffer[]>;