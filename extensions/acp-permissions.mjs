import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ACP_PERMISSION_MODES = ["ask", "auto_edit", "auto", "allow_all"];
export const DEFAULT_ACP_PERMISSION_MODE = "ask";

const MODE_ALIASES = {
  ask: "ask",
  default: "ask",
  auto_edit: "auto_edit",
  accept_edits: "auto_edit",
  auto: "auto",
  allow_all: "allow_all",
  bypass_permissions: "allow_all",
  yolo: "allow_all"
};

const KNOWN_ACP_PROVIDERS = new Set(["qoder-acp", "antigravity-acp", "gemini-acp"]);
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,119}$/;

const QODER_PERMISSION_TITLE = "Qoder · Tool permission";
const ACP_OPTION_KIND = /\[(allow once|allow always|reject once|reject always)\]\s*$/i;
const LEGACY_PERMISSION_TITLE = /^Allow [a-z][\w.-]* (?:on|for) \S|^(?:Antigravity requests permission|Tool permission)\b/i;

export function normalizeAcpPermissionMode(value) {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase().replace(/-/g, "_");
  return MODE_ALIASES[key];
}

export function normalizeAcpProviderId(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return PROVIDER_ID_RE.test(trimmed) ? trimmed : undefined;
}

export function isAcpProviderId(provider) {
  const id = normalizeAcpProviderId(provider);
  if (!id) return false;
  return KNOWN_ACP_PROVIDERS.has(id) || id.endsWith("-acp");
}

export function acpPermissionsPath(agentDir) {
  return join(agentDir, "pi-studio", "acp-permissions.json");
}

function legacyQoderSettingsPath(agentDir) {
  return join(agentDir, "pi-studio", "qoder-settings.json");
}

function readJsonObject(filePath) {
  try {
    if (!existsSync(filePath)) return {};
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function readAcpPermissions(agentDir) {
  const raw = readJsonObject(acpPermissionsPath(agentDir));
  const defaultMode = normalizeAcpPermissionMode(raw.defaultMode) ?? DEFAULT_ACP_PERMISSION_MODE;
  const providers = {};
  if (raw.providers && typeof raw.providers === "object" && !Array.isArray(raw.providers)) {
    for (const [k, v] of Object.entries(raw.providers)) {
      const id = normalizeAcpProviderId(k);
      const mode = normalizeAcpPermissionMode(v);
      if (id && mode) providers[id] = mode;
    }
  }
  // Backward compatibility: read legacy qoder-settings.json if no unified override exists yet.
  if (!providers["qoder-acp"]) {
    const legacy = readJsonObject(legacyQoderSettingsPath(agentDir));
    const legacyMode = normalizeAcpPermissionMode(legacy.permissionMode);
    if (legacyMode && legacyMode !== "ask") {
      providers["qoder-acp"] = legacyMode;
    }
  }
  return { defaultMode, providers };
}

export function resolveAcpPermissionMode(agentDir, providerId) {
  const settings = readAcpPermissions(agentDir);
  const id = normalizeAcpProviderId(providerId);
  if (id && settings.providers[id]) return settings.providers[id];
  return settings.defaultMode;
}

export function writeAcpPermissions(agentDir, update) {
  const current = readAcpPermissions(agentDir);
  let nextDefault = current.defaultMode;
  const nextProviders = { ...current.providers };

  if (update && typeof update === "object") {
    if (update.defaultMode !== undefined) {
      const normalized = normalizeAcpPermissionMode(update.defaultMode);
      if (!normalized) throw new Error("无效的 ACP 权限模式。");
      nextDefault = normalized;
    }
    if (update.providerId !== undefined) {
      const providerId = normalizeAcpProviderId(update.providerId);
      if (!providerId) throw new Error("无效的 ACP Provider 标识。");
      if (update.mode === null || update.mode === "inherit") {
        delete nextProviders[providerId];
      } else {
        const normalized = normalizeAcpPermissionMode(update.mode);
        if (!normalized) throw new Error("无效的 ACP 权限模式。");
        nextProviders[providerId] = normalized;
      }
    }
  }

  const target = acpPermissionsPath(agentDir);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = JSON.stringify({ defaultMode: nextDefault, providers: nextProviders }, null, 2) + "\n";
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

  return { defaultMode: nextDefault, providers: nextProviders };
}

export function toQoderCliMode(mode) {
  switch (normalizeAcpPermissionMode(mode) ?? DEFAULT_ACP_PERMISSION_MODE) {
    case "auto_edit": return "accept_edits";
    case "auto": return "auto";
    case "allow_all": return "bypass_permissions";
    default: return "default";
  }
}

export function toAntigravityMode(mode) {
  switch (normalizeAcpPermissionMode(mode) ?? DEFAULT_ACP_PERMISSION_MODE) {
    case "auto_edit":
    case "auto":
      return "auto_edit";
    case "allow_all":
      return "yolo";
    default:
      return "default";
  }
}

/**
 * Recognizes Qoder's host-owned confirmation and the ACP option kinds surfaced by Antigravity.
 * Unstructured extension choices stay interactive.
 */
export function classifyAcpPermissionDialog(dialog, providerId) {
  if (!dialog || typeof dialog !== "object") return null;
  const title = typeof dialog.title === "string" ? dialog.title : "";
  // Never intercept Pi Studio's own permission-guard high-risk prompts.
  if (title.startsWith("高危操作确认：")) return null;

  if (dialog.method === "confirm") {
    if (title !== QODER_PERMISSION_TITLE || (providerId && providerId !== "qoder-acp")) return null;
    return {
      isPermission: true,
      approveResponse: { confirmed: true },
      denyResponse: { confirmed: false }
    };
  }

  if (dialog.method === "select" && Array.isArray(dialog.options) && dialog.options.length >= 2) {
    const options = dialog.options.filter((opt) => typeof opt === "string" && opt.trim().length > 0);
    const kinds = options.map(opt => ACP_OPTION_KIND.exec(opt)?.[1]?.toLowerCase());
    const typed = kinds.every(Boolean);
    if (!typed && !LEGACY_PERMISSION_TITLE.test(title)) return null;
    const onceOpt = typed ? options[kinds.indexOf("allow once")] : options.find(opt => /^allow once$/i.test(opt.trim()));
    const denyOpt = typed ? options[kinds.indexOf("reject once")] ?? options[kinds.indexOf("reject always")]
      : options.find(opt => /^(deny|reject|decline)( once)?$/i.test(opt.trim()));
    if (!onceOpt || !denyOpt) return null;
    return {
      isPermission: true,
      approveResponse: { value: onceOpt },
      denyResponse: { value: denyOpt }
    };
  }

  return null;
}
