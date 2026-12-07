export class QoderAuthRequired extends Error {}
export function checkQoderAccess(command: { file: string; args: string[] }, cwd: string, signal?: AbortSignal): Promise<void>;
export function qoderModels(session: Record<string, unknown>): Array<{ id: string; name: string; reasoning: boolean }>;
export function resolveQoderThoughtLevel(options: unknown, reasoning?: string): string | undefined;
export function permissionChoice(params: unknown): {
  title: string;
  allow?: string;
  allowAlways?: string;
  deny?: string;
};
