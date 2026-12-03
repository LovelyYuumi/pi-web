import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  CustomProviderModelInput,
  CustomProviderUpsertInput,
  PiModelSettings,
  SafeCustomProviderConfig,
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

  return {
    enabledModels,
    defaultProvider,
    defaultModel,
    defaultThinkingLevel
  };
}

export function writePiModelSettings(
  patch: Partial<{
    enabledModels: string[];
    defaultProvider: string | null;
    defaultModel: string | null;
    defaultThinkingLevel: ThinkingLevel | null;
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
      const inputs: Array<"text" | "image"> = [];
      if (Array.isArray(rec.input)) {
        if (rec.input.includes("text")) inputs.push("text");
        if (rec.input.includes("image")) inputs.push("image");
      }
      models.push({
        id: rec.id.trim(),
        name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined,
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

  if (input.clearApiKey) {
    delete existing.apiKey;
  } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    existing.apiKey = input.apiKey.trim();
  }

  if (Array.isArray(input.models)) {
    const cleanModels: Array<Record<string, unknown>> = [];
    for (const m of input.models) {
      if (!m || typeof m.id !== "string" || !m.id.trim()) continue;
      const entry: Record<string, unknown> = { id: m.id.trim() };
      if (m.name?.trim()) entry.name = m.name.trim();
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
 * Sets or clears a contextWindow override for a single model in `<agentDir>/models.json`.
 * Updates `providers[providerId].models[]` if defined there; otherwise writes
 * `providers[providerId].modelOverrides[modelId].contextWindow` per Pi 1.7.0 docs.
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

  // 1. Check custom provider models[] first
  let updatedCustomModel = false;
  if (Array.isArray(provObj.models)) {
    const nextModels = provObj.models.map((item) => {
      if (
        item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        String((item as Record<string, unknown>).id || "").trim() === cleanModelId
      ) {
        updatedCustomModel = true;
        const copy = { ...(item as Record<string, unknown>) };
        if (normalizedWindow === null) {
          delete copy.contextWindow;
        } else {
          copy.contextWindow = normalizedWindow;
        }
        return copy;
      }
      return item;
    });
    if (updatedCustomModel) {
      provObj.models = nextModels;
    }
  }

  // 2. Otherwise use Pi's documented `modelOverrides` layer
  if (!updatedCustomModel) {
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
