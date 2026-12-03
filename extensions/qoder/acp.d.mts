export class QoderAuthRequired extends Error {}
export function checkQoderAccess(command: { file: string; args: string[] }, cwd: string, signal?: AbortSignal): Promise<void>;
