export function desktopPreferencesPath(agentDir: string): string;
export function desktopAccess(agentDir: string): { revision: string; approval: "ask" | "standard" } | undefined;
export function desktopRevision(agentDir: string): string | undefined;
export function desktopEnabled(agentDir: string): boolean;
export function desktopDriver(): { binary: string; revealTarget: string; manifest: string };
export function connectDesktopDriver(nodeBin: string, signal: AbortSignal): Promise<import("@modelcontextprotocol/sdk/client/index.js").Client>;
