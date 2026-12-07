export const WEB_VERSION: string;
export const BROWSER_VERSION: string;
export const browserTools: Record<string, string>;
export const SEARCH_ENTRY: string;
export const BROWSER_LAUNCHER: string;

export interface ManagedWebTool {
  command: string;
  args: string[];
  env: Record<string, string>;
  exposure: "hidden";
  toolExposure: Record<string, "direct" | "deferred">;
  description: string;
}

export function webToolsBundle(agentDir: string): string;
export function managedWebTools(agentDir: string, mode?: "chrome" | "msedge" | "opencli" | "isolated"): Record<string, ManagedWebTool>;
export function managedWebToolState(name: string, entry: unknown, expected: ManagedWebTool):
  { enabled: boolean; legacy: boolean } | undefined;
export function configuredWebTool(agentDir: string, name: string, entry: unknown):
  { enabled: boolean; legacy: boolean; mode: "chrome" | "msedge" | "opencli" | "isolated"; definition: ManagedWebTool } | undefined;
export function enabledWebTools(agentDir: string): [string, ManagedWebTool][];
export function qoderWebMcpServers(agentDir: string): {
  name: string;
  command: string;
  args: string[];
  env: { name: string; value: string }[];
}[];
