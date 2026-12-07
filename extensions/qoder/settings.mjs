import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const QODER_PERMISSION_MODES = ["default", "accept_edits", "auto", "bypass_permissions"];
export const DEFAULT_QODER_PERMISSION_MODE = "default";

const MODE_SET = new Set(QODER_PERMISSION_MODES);
const CANONICAL_TO_QODER = {
  ask: "default",
  default: "default",
  auto_edit: "accept_edits",
  accept_edits: "accept_edits",
  auto: "auto",
  allow_all: "bypass_permissions",
  bypass_permissions: "bypass_permissions",
  yolo: "bypass_permissions"
};
const QODER_TO_CANONICAL = {
  default: "ask",
  accept_edits: "auto_edit",
  auto: "auto",
  bypass_permissions: "allow_all"
};

export function normalizeQoderPermissionMode(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return MODE_SET.has(trimmed) ? trimmed : undefined;
}

export function qoderSettingsPath(agentDir) {
  return join(agentDir, "pi-studio", "acp-permissions.json");
}

function legacySettingsPath(agentDir) {
  return join(agentDir, "pi-studio", "qoder-settings.json");
}

function readRawJson(filePath) {
  try {
    if (!existsSync(filePath)) return {};
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function mapUnifiedToQoder(value) {
  if (typeof value !== "string") return undefined;
  return CANONICAL_TO_QODER[value.trim().toLowerCase().replace(/-/g, "_")];
}

export function readQoderPermissionMode(agentDir) {
  const unified = readRawJson(qoderSettingsPath(agentDir));
  const providers = unified.providers && typeof unified.providers === "object" && !Array.isArray(unified.providers)
    ? unified.providers
    : {};
  const override = mapUnifiedToQoder(providers["qoder-acp"]);
  if (override) return override;
  const legacy = readRawJson(legacySettingsPath(agentDir));
  const legacyMode = normalizeQoderPermissionMode(legacy.permissionMode);
  if (legacyMode && legacyMode !== "default") return legacyMode;
  return mapUnifiedToQoder(unified.defaultMode) ?? DEFAULT_QODER_PERMISSION_MODE;
}

export function writeQoderPermissionMode(agentDir, mode) {
  const normalized = normalizeQoderPermissionMode(mode);
  if (!normalized) throw new Error("无效的 Qoder 权限模式。");
  const target = qoderSettingsPath(agentDir);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const existing = readRawJson(target);
  const existingProviders =
    existing.providers && typeof existing.providers === "object" && !Array.isArray(existing.providers)
      ? existing.providers
      : {};
  const next = {
    ...existing,
    defaultMode: typeof existing.defaultMode === "string" ? existing.defaultMode : "ask",
    providers: {
      ...existingProviders,
      "qoder-acp": QODER_TO_CANONICAL[normalized]
    }
  };
  const body = JSON.stringify(next, null, 2) + "\n";
  const tmp = join(dir, `.acp-permissions.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    writeFileSync(tmp, body, process.platform === "win32" ? { encoding: "utf8" } : { encoding: "utf8", mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, target);
        break;
      } catch (error) {
        const code = error && typeof error === "object" ? error.code : undefined;
        if (process.platform === "win32" && (code === "EPERM" || code === "EBUSY") && attempt < 4) {
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
  return normalized;
}
