import { UNSUPPORTED_ACP_PROVIDERS } from "../shared/provider-capabilities.js";
import type { PlatformCapabilities } from "../shared/types.js";
import { detectAvailableEditors } from "./editor-ui.js";
import { canUseNativeDirectoryPicker, getFileManagerInfo } from "./fs-ui.js";
import { getPtyCapability } from "./pty.js";

function parseVersion(version?: string): { major: number; minor: number; patch: number } | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

/** True when `version` is at least `major.minor.patch`; false for unknown versions. */
export function piAtLeast(version: string | undefined, major: number, minor: number, patch = 0): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  if (v.major !== major) return v.major > major;
  if (v.minor !== minor) return v.minor > minor;
  return v.patch >= patch;
}

const HOST_CACHE_TTL_MS = 30_000;
let hostCache: { expiresAt: number; value: Omit<PlatformCapabilities, "pi"> } | null = null;

function hostCapabilities(): Omit<PlatformCapabilities, "pi"> {
  const now = Date.now();
  if (hostCache && hostCache.expiresAt > now) return hostCache.value;
  const platform = process.platform;
  const value = {
    os: platform === "darwin" || platform === "win32" || platform === "linux" ? platform : ("other" as const),
    arch: process.arch,
    pty: getPtyCapability(),
    fileManager: getFileManagerInfo(platform),
    nativeDirectoryPicker: canUseNativeDirectoryPicker(platform),
    availableEditors: detectAvailableEditors(platform),
    unsupportedToolGuardProviders: [...UNSUPPORTED_ACP_PROVIDERS]
  };
  hostCache = { expiresAt: now + HOST_CACHE_TTL_MS, value };
  return value;
}

/** Test hook. */
export function resetPlatformCapabilitiesCache(): void {
  hostCache = null;
}

export function getPlatformCapabilities(piVersion?: string): PlatformCapabilities {
  const modern = piAtLeast(piVersion, 1, 8);
  return {
    ...hostCapabilities(),
    pi: {
      mcpStateless2026: modern,
      mcpSchema: modern,
      powershellTool: modern,
      openrouterChatImages: modern,
      appendUsage: modern,
      codemodePendingNamespaces: piAtLeast(piVersion, 1, 10),
      literalToolPaths: piAtLeast(piVersion, 1, 11),
      typedModelsJson: piAtLeast(piVersion, 1, 11)
    }
  };
}
