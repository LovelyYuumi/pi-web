export const QODER_PROVIDER: "qoder-acp";
export const QODER_PACKAGE: "@qoder-ai/qodercli@1.1.102";
export function qoderInstallDir(agentDir: string): string;
export function qoderScript(installationDir: string): string;
export function parseQoderCmdShim(cmdPath: string, content?: string): string | null;
export function findQoder(agentDir: string): { file: string; args: string[] } | undefined;
