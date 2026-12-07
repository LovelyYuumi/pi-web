export type QoderPermissionMode = "default" | "accept_edits" | "auto" | "bypass_permissions";
export const QODER_PERMISSION_MODES: readonly QoderPermissionMode[];
export const DEFAULT_QODER_PERMISSION_MODE: QoderPermissionMode;
export function normalizeQoderPermissionMode(value: unknown): QoderPermissionMode | undefined;
export function qoderSettingsPath(agentDir: string): string;
export function readQoderPermissionMode(agentDir: string): QoderPermissionMode;
export function writeQoderPermissionMode(agentDir: string, mode: QoderPermissionMode): QoderPermissionMode;
