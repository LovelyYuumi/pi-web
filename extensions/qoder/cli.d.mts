export const QODER_PROVIDER: "qoder-acp";
export const QODER_PACKAGE: "@qoder-ai/qodercli@1.1.102";
export function qoderInstallDir(agentDir: string): string;
export function qoderScript(installationDir: string): string;
export function parseQoderCmdShim(cmdPath: string, content?: string): string | null;
export function isQoderIdePath(rawPath: string, directory?: string): boolean;
export function candidateQoderDirs(opts?: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  execPath?: string;
}): string[];
export function findQoder(agentDir: string): { file: string; args: string[] } | undefined;
