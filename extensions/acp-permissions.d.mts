import type { AcpPermissionMode, AcpPermissionsSettings, ExtensionDialogRequest, ExtensionDialogResponsePayload } from "../src/shared/types.js";

export const ACP_PERMISSION_MODES: readonly AcpPermissionMode[];
export const DEFAULT_ACP_PERMISSION_MODE: AcpPermissionMode;
export function normalizeAcpPermissionMode(value: unknown): AcpPermissionMode | undefined;
export function normalizeAcpProviderId(value: unknown): string | undefined;
export function isAcpProviderId(provider: unknown): boolean;
export function acpPermissionsPath(agentDir: string): string;
export function readAcpPermissions(agentDir: string): AcpPermissionsSettings;
export function resolveAcpPermissionMode(agentDir: string, providerId?: string): AcpPermissionMode;
export function writeAcpPermissions(
  agentDir: string,
  update: { defaultMode?: AcpPermissionMode; providerId?: string; mode?: AcpPermissionMode | "inherit" | null }
): AcpPermissionsSettings;
export function toQoderCliMode(mode: unknown): "default" | "accept_edits" | "auto" | "bypass_permissions";
export function toAntigravityMode(mode: unknown): "default" | "auto_edit" | "yolo";

export interface ClassifiedAcpPermissionDialog {
  isPermission: true;
  approveResponse: ExtensionDialogResponsePayload;
  approveAlwaysResponse: ExtensionDialogResponsePayload;
  denyResponse: ExtensionDialogResponsePayload;
}

export function classifyAcpPermissionDialog(
  dialog: Pick<ExtensionDialogRequest, "method" | "title"> & { message?: string; options?: string[] }
): ClassifiedAcpPermissionDialog | null;
