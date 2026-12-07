export function desktopPreferencesPath(agentDir: string): string;
export function desktopEnabled(agentDir: string): boolean;
export function desktopDriver(): { binary: string; revealTarget: string; manifest: string };
export function connectDesktopDriver(nodeBin: string, signal: AbortSignal): Promise<import("@modelcontextprotocol/sdk/client/index.js").Client>;
