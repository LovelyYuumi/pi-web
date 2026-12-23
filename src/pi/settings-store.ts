import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import { stripThinkingSuffix } from "../shared/model-scope.js";
import type {
  CustomProviderModelInput,
  CustomProviderUpsertInput,
  PiModelSettings,
  SafeCustomProviderConfig,
  SafeModelInfo,
  SessionPermissionMode,
  ThinkingLevel
} from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max"
]);

const VALID_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function readJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function readJsonObjectForWrite(filePath: string, label: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${label} JSON 格式无效，已中止写入以免覆盖原配置`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} JSON 格式无效，已中止写入以免覆盖原配置`);
  }
  return parsed as Record<string, unknown>;
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

export function getPiSettingsPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "settings.json");
}

export function getPiModelsConfigPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "models.json");
}

export function getPiContextWindowPolicyPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "context-window.json");
}

export function getPiDefaultPermissionPath(agentDirOverride?: string): string {
  return join(resolveAgentDir(agentDirOverride), "pi-studio", "permissions.json");
}

export const STUDIO_DEFAULT_PERMISSION_MODE: SessionPermissionMode = "ask-risky";

export function readConfiguredDefaultPermissionMode(agentDirOverride?: string): SessionPermissionMode | undefined {
  const data = readJsonObject(getPiDefaultPermissionPath(agentDirOverride));
  const raw = typeof data.defaultMode === "string" ? data.defaultMode.trim() : "";
  if (raw === "read-only" || raw === "ask-risky" || raw === "auto" || raw === "standard") {
    return raw;
  }
  return undefined;
}

export function readDefaultPermissionMode(agentDirOverride?: string): SessionPermissionMode {
  return readConfiguredDefaultPermissionMode(agentDirOverride) ?? STUDIO_DEFAULT_PERMISSION_MODE;
}

export function writeDefaultPermissionMode(
  mode: SessionPermissionMode,
  agentDirOverride?: string
): SessionPermissionMode {
  if (mode !== "read-only" && mode !== "ask-risky" && mode !== "auto" && mode !== "standard") {
    throw new Error("无效的默认权限模式，可选：read-only / ask-risky / auto / standard");
  }
  const filePath = getPiDefaultPermissionPath(agentDirOverride);
  const policyDir = join(resolveAgentDir(agentDirOverride), "pi-studio");
  ensureDir(policyDir);
  const current = readJsonObjectForWrite(filePath, "permissions.json");
  current.defaultMode = mode;
  writeAtomicSecure(filePath, JSON.stringify(current, null, 2) + "\n");
  return mode;
}

export function readGlobalDefaultContextWindow(agentDirOverride?: string): number | undefined {
  const data = readJsonObject(getPiContextWindowPolicyPath(agentDirOverride));
  const raw = data.defaultContextWindow;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const rounded = Math.round(raw);
    if (rounded >= 4096 && rounded <= 10_000_000) return rounded;
  }
  return undefined;
}

export function writeGlobalDefaultContextWindow(
  contextWindow: number | null,
  agentDirOverride?: string
): number | undefined {
  if (
    contextWindow !== null &&
    (!Number.isFinite(contextWindow) || contextWindow < 4096 || contextWindow > 10_000_000)
  ) {
    throw new Error("上下文窗口大小需在 4K ~ 10M token 之间（4096 ~ 10000000）");
  }
  const filePath = getPiContextWindowPolicyPath(agentDirOverride);
  const policyDir = join(resolveAgentDir(agentDirOverride), "pi-studio");
  ensureDir(policyDir);
  const current = readJsonObjectForWrite(filePath, "context-window.json");
  if (contextWindow === null) {
    delete current.defaultContextWindow;
  } else {
    current.defaultContextWindow = Math.round(contextWindow);
  }
  writeAtomicSecure(filePath, JSON.stringify(current, null, 2) + "\n");
  return readGlobalDefaultContextWindow(agentDirOverride);
}

/**
 * Returns explicit per-model contextWindow overrides from `<agentDir>/models.json`
 * (`providers[id].modelOverrides[modelId].contextWindow`), keyed by lowercase `${provider}/${modelId}`.
 */
export function readModelContextWindowOverrides(agentDirOverride?: string): Record<string, number> {
  const out: Record<string, number> = {};
  const doc = readJsonObject(getPiModelsConfigPath(agentDirOverride));
  const providers = doc.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    return out;
  }
  for (const [providerId, rawProv] of Object.entries(providers as Record<string, unknown>)) {
    if (!rawProv || typeof rawProv !== "object" || Array.isArray(rawProv)) continue;
    const prov = rawProv as Record<string, unknown>;
    const provKey = providerId.trim().toLowerCase();
    if (!provKey) continue;
    if (prov.modelOverrides && typeof prov.modelOverrides === "object" && !Array.isArray(prov.modelOverrides)) {
      for (const [modelId, rawOverride] of Object.entries(prov.modelOverrides as Record<string, unknown>)) {
        if (!rawOverride || typeof rawOverride !== "object" || Array.isArray(rawOverride)) continue;
        const cw = (rawOverride as Record<string, unknown>).contextWindow;
        if (typeof cw === "number" && Number.isFinite(cw) && cw > 0) {
          out[`${provKey}/${modelId.trim().toLowerCase()}`] = Math.round(cw);
        }
      }
    }
  }
  return out;
}

/**
 * Applies the global default contextWindow policy to any model without an explicit
 * per-model override in `models.json`.
 */
export function applyGlobalDefaultContextWindowToModels(
  models: SafeModelInfo[],
  agentDirOverride?: string
): SafeModelInfo[] {
  const globalDefault = readGlobalDefaultContextWindow(agentDirOverride);
  if (globalDefault === undefined) return models;
  const overrides = readModelContextWindowOverrides(agentDirOverride);
  return models.map((m) => {
    const key = `${m.provider.trim().toLowerCase()}/${m.id.trim().toLowerCase()}`;
    if (overrides[key] !== undefined) return m;
    if (m.contextWindow === globalDefault) return m;
    return { ...m, contextWindow: globalDefault };
  });
}

export function readPiModelSettings(agentDirOverride?: string): PiModelSettings {
  const data = readJsonObject(getPiSettingsPath(agentDirOverride));
  const enabledModels = Array.isArray(data.enabledModels)
    ? data.enabledModels.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
  const defaultProvider =
    typeof data.defaultProvider === "string" && data.defaultProvider.trim()
      ? data.defaultProvider.trim()
      : undefined;
  const defaultModel =
    typeof data.defaultModel === "string" && data.defaultModel.trim()
      ? data.defaultModel.trim()
      : undefined;
  const rawThinking = typeof data.defaultThinkingLevel === "string" ? data.defaultThinkingLevel.trim() : "";
  const defaultThinkingLevel = VALID_THINKING_LEVELS.has(rawThinking as ThinkingLevel)
    ? (rawThinking as ThinkingLevel)
    : undefined;

  const defaultContextWindow = readGlobalDefaultContextWindow(agentDirOverride);
  const contextWindowOverrides = readModelContextWindowOverrides(agentDirOverride);

  return {
    enabledModels,
    defaultProvider,
    defaultModel,
    defaultThinkingLevel,
    defaultContextWindow,
    contextWindowOverrides
  };
}

export function writePiModelSettings(
  patch: Partial<{
    enabledModels: string[];
    defaultProvider: string | null;
    defaultModel: string | null;
    defaultThinkingLevel: ThinkingLevel | null;
    defaultContextWindow: number | null;
  }>,
  agentDirOverride?: string
): PiModelSettings {
  const agentDir = resolveAgentDir(agentDirOverride);
  ensureDir(agentDir);
  const settingsPath = join(agentDir, "settings.json");
  const current = readJsonObjectForWrite(settingsPath, "settings.json");

  if (patch.enabledModels !== undefined) {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of patch.enabledModels) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(trimmed);
      }
    }
    if (deduped.length > 0) {
      current.enabledModels = deduped;
    } else {
      delete current.enabledModels;
    }
  }

  if (patch.defaultProvider !== undefined) {
    if (patch.defaultProvider && patch.defaultProvider.trim()) {
      current.defaultProvider = patch.defaultProvider.trim();
    } else {
      delete current.defaultProvider;
    }
  }

  if (patch.defaultModel !== undefined) {
    if (patch.defaultModel && patch.defaultModel.trim()) {
      current.defaultModel = patch.defaultModel.trim();
    } else {
      delete current.defaultModel;
    }
  }

  if (patch.defaultThinkingLevel !== undefined) {
    if (
      patch.defaultThinkingLevel &&
      VALID_THINKING_LEVELS.has(patch.defaultThinkingLevel)
    ) {
      current.defaultThinkingLevel = patch.defaultThinkingLevel;
    } else {
      delete current.defaultThinkingLevel;
    }
  }

  writeAtomicSecure(settingsPath, JSON.stringify(current, null, 2) + "\n");
  if (patch.defaultContextWindow !== undefined) {
    writeGlobalDefaultContextWindow(patch.defaultContextWindow, agentDirOverride);
  }
  return readPiModelSettings(agentDirOverride);
}

function summarizeApiKeyHint(rawKey: unknown): { hasApiKey: boolean; apiKeyHint?: string } {
  if (typeof rawKey !== "string" || !rawKey.trim()) {
    return { hasApiKey: false };
  }
  const trimmed = rawKey.trim();
  if (trimmed.startsWith("$")) {
    return { hasApiKey: true, apiKeyHint: `环境变量 ${trimmed}` };
  }
  if (trimmed.startsWith("!")) {
    return { hasApiKey: true, apiKeyHint: "!command 命令读取" };
  }
  return { hasApiKey: true, apiKeyHint: "已保存（不回显）" };
}

/**
 * Read `<agentDir>/models.json` safely for browser rendering.
 * Never returns raw literal API keys or raw header values.
 */
export function readCustomProvidersSafe(agentDirOverride?: string): SafeCustomProviderConfig[] {
  const doc = readJsonObject(getPiModelsConfigPath(agentDirOverride));
  const providersObj = doc.providers;
  if (!providersObj || typeof providersObj !== "object" || Array.isArray(providersObj)) {
    return [];
  }

  const list: SafeCustomProviderConfig[] = [];
  for (const [providerId, rawCfg] of Object.entries(providersObj as Record<string, unknown>)) {
    if (!rawCfg || typeof rawCfg !== "object" || Array.isArray(rawCfg)) continue;
    const cfg = rawCfg as Record<string, unknown>;
    const keyInfo = summarizeApiKeyHint(cfg.apiKey);
    const headerKeys =
      cfg.headers && typeof cfg.headers === "object" && !Array.isArray(cfg.headers)
        ? Object.keys(cfg.headers as Record<string, unknown>)
        : [];
    const rawModels = Array.isArray(cfg.models) ? cfg.models : [];
    const models: CustomProviderModelInput[] = [];
    for (const m of rawModels) {
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      const rec = m as Record<string, unknown>;
      if (typeof rec.id !== "string" || !rec.id.trim()) continue;
      // Pi 1.11+ allows `type: "classifier" | "image"` entries in models.json.
      // Keep non-chat models out of the compact chat-model form so saving never drops their type.
      const rawType = typeof rec.type === "string" ? rec.type.trim() : "";
      if (rawType && rawType !== "chat") continue;
      const inputs: Array<"text" | "image"> = [];
      if (Array.isArray(rec.input)) {
        if (rec.input.includes("text")) inputs.push("text");
        if (rec.input.includes("image")) inputs.push("image");
      }
      models.push({
        id: rec.id.trim(),
        name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined,
        api: typeof rec.api === "string" && rec.api.trim() ? rec.api.trim() : undefined,
        baseUrl: typeof rec.baseUrl === "string" && rec.baseUrl.trim() ? rec.baseUrl.trim() : undefined,
        reasoning: typeof rec.reasoning === "boolean" ? rec.reasoning : undefined,
        input: inputs.length > 0 ? inputs : undefined,
        contextWindow: typeof rec.contextWindow === "number" ? rec.contextWindow : undefined,
        maxTokens: typeof rec.maxTokens === "number" ? rec.maxTokens : undefined
      });
    }

    const baseUrl = typeof cfg.baseUrl === "string" ? cfg.baseUrl.trim() : "";
    const api = typeof cfg.api === "string" && cfg.api.trim() ? cfg.api.trim() : undefined;
    const hasCustomEndpoint =
      Boolean(baseUrl) ||
      models.length > 0 ||
      Boolean(api) ||
      keyInfo.hasApiKey ||
      headerKeys.length > 0;
    if (!hasCustomEndpoint) continue;

    list.push({
      providerId,
      name: typeof cfg.name === "string" && cfg.name.trim() ? cfg.name.trim() : undefined,
      baseUrl,
      api,
      authHeader: typeof cfg.authHeader === "boolean" ? cfg.authHeader : undefined,
      hasApiKey: keyInfo.hasApiKey,
      apiKeyHint: keyInfo.apiKeyHint,
      headerKeys,
      models
    });
  }

  return list;
}

export function assertValidProviderId(providerId: string): string {
  const trimmed = providerId.trim();
  if (!VALID_PROVIDER_ID_RE.test(trimmed)) {
    throw new Error("无效的 Provider ID（仅支持字母、数字、点、下划线和连字符）");
  }
  return trimmed;
}

export function upsertCustomProvider(
  providerId: string,
  input: CustomProviderUpsertInput,
  agentDirOverride?: string
): SafeCustomProviderConfig[] {
  const cleanId = assertValidProviderId(providerId);
  const rawBaseUrl = (input.baseUrl || "").trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error("请输入合法的 API Base URL（例如 http://localhost:11434/v1 或 https://...）");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("API Base URL 仅支持 http:// 或 https:// 协议");
  }

  const agentDir = resolveAgentDir(agentDirOverride);
  ensureDir(agentDir);
  const modelsPath = join(agentDir, "models.json");
  const doc = readJsonObjectForWrite(modelsPath, "models.json");
  if (!doc.$schema) {
    doc.$schema = "https://pi.dev/schemas/models.schema.json";
  }
  const providers =
    doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers)
      ? ({ ...(doc.providers as Record<string, unknown>) })
      : {};

  const existing =
    providers[cleanId] && typeof providers[cleanId] === "object" && !Array.isArray(providers[cleanId])
      ? ({ ...(providers[cleanId] as Record<string, unknown>) })
      : {};

  const sameEndpoint = existing.baseUrl === rawBaseUrl;
  existing.baseUrl = rawBaseUrl;
  if (input.name?.trim()) {
    existing.name = input.name.trim();
  } else {
    delete existing.name;
  }

  if (input.api?.trim()) {
    existing.api = input.api.trim();
  } else if (!existing.api) {
    existing.api = "openai-completions";
  }

  if (typeof input.authHeader === "boolean") {
    existing.authHeader = input.authHeader;
  }

  if (input.compat && typeof input.compat === "object" && !Array.isArray(input.compat)) {
    existing.compat = {
      ...(existing.compat && typeof existing.compat === "object" && !Array.isArray(existing.compat)
        ? (existing.compat as Record<string, unknown>)
        : {}),
      ...input.compat
    };
  }

  if (input.clearApiKey) {
    delete existing.apiKey;
  } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    existing.apiKey = input.apiKey.trim();
  }

  if (Array.isArray(input.models)) {
    // The compact editor does not expose pricing tiers, non-chat model types, or all Pi model fields.
    const modelSlotKey = (entry: Record<string, unknown>): string => {
      const rawType = typeof entry.type === "string" ? entry.type.trim() : "";
      return `${rawType || "chat"}:${String(entry.id ?? "").trim()}`;
    };
    const previous = new Map<string, Record<string, unknown>>();
    const preservedNonChat: Array<Record<string, unknown>> = [];
    if (Array.isArray(existing.models)) {
      for (const model of existing.models) {
        if (!model || typeof model !== "object" || Array.isArray(model)) continue;
        const rec = model as Record<string, unknown>;
        if (typeof rec.id !== "string") continue;
        if (sameEndpoint) previous.set(modelSlotKey(rec), rec);
        const rawType = typeof rec.type === "string" ? rec.type.trim() : "";
        if (rawType && rawType !== "chat") {
          preservedNonChat.push({ ...rec });
        }
      }
    }
    const cleanModels: Array<Record<string, unknown>> = [];
    const seenKeys = new Set<string>();
    for (const m of input.models) {
      if (!m || typeof m.id !== "string" || !m.id.trim()) continue;
      const entry: Record<string, unknown> = { id: m.id.trim() };
      if (m.type === "classifier" || m.type === "image") {
        entry.type = m.type;
      }
      const key = modelSlotKey(entry);
      seenKeys.add(key);
      const prev = previous.get(key);
      if (prev?.cost && (prev.baseUrl ?? rawBaseUrl) === (m.baseUrl?.trim() || rawBaseUrl)) entry.cost = prev.cost;
      if (m.name?.trim()) entry.name = m.name.trim();
      if (m.api?.trim()) entry.api = m.api.trim();
      if (m.baseUrl?.trim()) entry.baseUrl = m.baseUrl.trim();
      if (m.compat && typeof m.compat === "object" && !Array.isArray(m.compat)) {
        entry.compat = { ...m.compat };
      }
      if (typeof m.reasoning === "boolean") entry.reasoning = m.reasoning;
      if (Array.isArray(m.input) && m.input.length > 0) entry.input = m.input;
      if (typeof m.contextWindow === "number" && Number.isFinite(m.contextWindow) && m.contextWindow > 0) {
        entry.contextWindow = Math.round(m.contextWindow);
      }
      if (typeof m.maxTokens === "number" && Number.isFinite(m.maxTokens) && m.maxTokens > 0) {
        entry.maxTokens = Math.round(m.maxTokens);
      }
      cleanModels.push(entry);
    }
    for (const nonChat of preservedNonChat) {
      if (!seenKeys.has(modelSlotKey(nonChat))) {
        cleanModels.push(nonChat);
      }
    }
    if (cleanModels.length > 0) {
      existing.models = cleanModels;
    } else {
      delete existing.models;
    }
  }

  providers[cleanId] = existing;
  doc.providers = providers;
  writeAtomicSecure(modelsPath, JSON.stringify(doc, null, 2) + "\n");
  return readCustomProvidersSafe(agentDirOverride);
}

export function deleteCustomProvider(
  providerId: string,
  agentDirOverride?: string
): SafeCustomProviderConfig[] {
  const cleanId = assertValidProviderId(providerId);
  const agentDir = resolveAgentDir(agentDirOverride);
  const modelsPath = join(agentDir, "models.json");
  if (!existsSync(modelsPath)) return [];

  const doc = readJsonObjectForWrite(modelsPath, "models.json");
  const providers =
    doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers)
      ? ({ ...(doc.providers as Record<string, unknown>) })
      : {};
  const existing = providers[cleanId];
  if (existing && typeof existing === "object" && !Array.isArray(existing)) {
    const copy = { ...(existing as Record<string, unknown>) };
    for (const key of ["baseUrl", "api", "apiKey", "authHeader", "headers", "models", "name", "compat"]) {
      delete copy[key];
    }
    if (Object.keys(copy).length > 0) {
      providers[cleanId] = copy;
    } else {
      delete providers[cleanId];
    }
  } else {
    delete providers[cleanId];
  }
  if (Object.keys(providers).length > 0) {
    doc.providers = providers;
  } else {
    delete doc.providers;
  }
  writeAtomicSecure(modelsPath, JSON.stringify(doc, null, 2) + "\n");
  return readCustomProvidersSafe(agentDirOverride);
}

/**
 * Removes stale `enabledModels` entries and `defaultProvider`/`defaultModel` references
 * belonging to `providerId` from `<agentDir>/settings.json`.
 * When `keepModelIds` is provided, only models of `providerId` not present in that set are removed.
 */
export function pruneProviderFromModelSettings(
  providerId: string,
  keepModelIds?: ReadonlySet<string>,
  agentDirOverride?: string
): boolean {
  const cleanProvider = providerId.trim().toLowerCase();
  if (!cleanProvider) return false;
  const settingsPath = getPiSettingsPath(agentDirOverride);
  if (!existsSync(settingsPath)) return false;

  let doc: Record<string, unknown>;
  try {
    doc = readJsonObjectForWrite(settingsPath, "settings.json");
  } catch {
    return false;
  }

  let changed = false;
  const prefix = `${cleanProvider}/`;
  const keepLower = keepModelIds
    ? new Set(Array.from(keepModelIds, (id) => id.trim().toLowerCase()))
    : undefined;

  if (Array.isArray(doc.enabledModels)) {
    const before = doc.enabledModels;
    const after = before.filter((entry) => {
      if (typeof entry !== "string") return true;
      const normalized = stripThinkingSuffix(entry.trim()).toLowerCase();
      if (!normalized.startsWith(prefix)) return true;
      if (!keepLower) return false;
      const modelId = normalized.slice(prefix.length);
      return keepLower.has(modelId);
    });
    if (after.length !== before.length) {
      changed = true;
      if (after.length > 0) {
        doc.enabledModels = after;
      } else {
        delete doc.enabledModels;
      }
    }
  }

  if (
    typeof doc.defaultProvider === "string" &&
    doc.defaultProvider.trim().toLowerCase() === cleanProvider
  ) {
    const currentDefaultModel =
      typeof doc.defaultModel === "string" ? doc.defaultModel.trim().toLowerCase() : "";
    if (!keepLower || !currentDefaultModel || !keepLower.has(currentDefaultModel)) {
      delete doc.defaultProvider;
      delete doc.defaultModel;
      changed = true;
    }
  }

  if (changed) {
    writeAtomicSecure(settingsPath, JSON.stringify(doc, null, 2) + "\n");
  }
  return changed;
}

/**
 * When `<agentDir>/settings.json` already defines a non-empty `enabledModels` allowlist,
 * appends missing `<providerId>/<modelId>` entries so newly synced models show up immediately
 * in the chat model selector. No-ops when no `enabledModels` restriction is active.
 */
export function addProviderModelsToEnabledScope(
  providerId: string,
  modelIds: readonly string[],
  agentDirOverride?: string
): number {
  const cleanProvider = providerId.trim();
  if (!cleanProvider || modelIds.length === 0) return 0;
  const settingsPath = getPiSettingsPath(agentDirOverride);
  if (!existsSync(settingsPath)) return 0;

  let doc: Record<string, unknown>;
  try {
    doc = readJsonObjectForWrite(settingsPath, "settings.json");
  } catch {
    return 0;
  }

  if (!Array.isArray(doc.enabledModels) || doc.enabledModels.length === 0) {
    return 0;
  }

  const existing = doc.enabledModels.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  if (existing.length === 0) return 0;

  const seenNormalized = new Set(existing.map((entry) => stripThinkingSuffix(entry.trim()).toLowerCase()));
  let added = 0;
  const next = [...existing];
  for (const rawId of modelIds) {
    const modelId = rawId.trim();
    if (!modelId) continue;
    const full = `${cleanProvider}/${modelId}`;
    const norm = full.toLowerCase();
    if (seenNormalized.has(norm)) continue;
    seenNormalized.add(norm);
    next.push(full);
    added += 1;
  }

  if (added > 0) {
    doc.enabledModels = next;
    writeAtomicSecure(settingsPath, JSON.stringify(doc, null, 2) + "\n");
  }
  return added;
}

/**
 * Sets or clears a contextWindow override for a single model in `<agentDir>/models.json`
 * via `providers[providerId].modelOverrides[modelId].contextWindow` (Pi's topmost override
 * layer, applying cleanly to both built-in and custom/Magpie models without mutating catalog definitions).
 */
export function setModelContextWindowOverride(
  providerId: string,
  modelId: string,
  contextWindow: number | null,
  agentDirOverride?: string
): { providerId: string; modelId: string; contextWindow: number | null } {
  const cleanId = assertValidProviderId(providerId);
  const cleanModelId = (modelId || "").trim();
  if (!cleanModelId) {
    throw new Error("请提供有效的模型 ID");
  }
  if (
    contextWindow !== null &&
    (!Number.isFinite(contextWindow) || contextWindow < 4096 || contextWindow > 10_000_000)
  ) {
    throw new Error("上下文窗口大小需在 4K ~ 10M token 之间（4096 ~ 10000000）");
  }

  const normalizedWindow = contextWindow === null ? null : Math.round(contextWindow);
  const agentDir = resolveAgentDir(agentDirOverride);
  const modelsPath = join(agentDir, "models.json");
  const doc = readJsonObjectForWrite(modelsPath, "models.json");
  if (!doc.$schema) {
    doc.$schema = "https://pi.dev/schemas/models.schema.json";
  }

  const providers =
    doc.providers && typeof doc.providers === "object" && !Array.isArray(doc.providers)
      ? ({ ...(doc.providers as Record<string, unknown>) })
      : {};
  const provObj =
    providers[cleanId] && typeof providers[cleanId] === "object" && !Array.isArray(providers[cleanId])
      ? ({ ...(providers[cleanId] as Record<string, unknown>) })
      : {};

  const overrides =
    provObj.modelOverrides &&
    typeof provObj.modelOverrides === "object" &&
    !Array.isArray(provObj.modelOverrides)
      ? ({ ...(provObj.modelOverrides as Record<string, unknown>) })
      : {};
  const modelOverride =
    overrides[cleanModelId] &&
    typeof overrides[cleanModelId] === "object" &&
    !Array.isArray(overrides[cleanModelId])
      ? ({ ...(overrides[cleanModelId] as Record<string, unknown>) })
      : {};

  if (normalizedWindow === null) {
    delete modelOverride.contextWindow;
    if (Object.keys(modelOverride).length === 0) {
      delete overrides[cleanModelId];
    } else {
      overrides[cleanModelId] = modelOverride;
    }
  } else {
    modelOverride.contextWindow = normalizedWindow;
    overrides[cleanModelId] = modelOverride;
  }

  if (Object.keys(overrides).length > 0) {
    provObj.modelOverrides = overrides;
  } else {
    delete provObj.modelOverrides;
  }

  if (Object.keys(provObj).length > 0) {
    providers[cleanId] = provObj;
  } else {
    delete providers[cleanId];
  }

  if (Object.keys(providers).length > 0) {
    doc.providers = providers;
  } else {
    delete doc.providers;
  }

  ensureDir(agentDir);
  writeAtomicSecure(modelsPath, JSON.stringify(doc, null, 2) + "\n");
  return { providerId: cleanId, modelId: cleanModelId, contextWindow: normalizedWindow };
}
