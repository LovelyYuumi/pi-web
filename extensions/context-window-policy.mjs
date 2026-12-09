import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MIN_CONTEXT_WINDOW = 4096;
const MAX_CONTEXT_WINDOW = 10_000_000;

function resolvePiAgentDir() {
  const custom = (process.env.PI_STUDIO_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || "").trim();
  if (custom) {
    return custom === "~" || custom.startsWith("~/") ? join(homedir(), custom.slice(1)) : custom;
  }
  return join(homedir(), ".pi", "agent");
}

function readJsonObject(filePath) {
  if (!existsSync(filePath)) return {};
  try {
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readGlobalDefaultContextWindow(agentDir) {
  const doc = readJsonObject(join(agentDir, "pi-studio", "context-window.json"));
  const val = doc.defaultContextWindow;
  if (typeof val === "number" && Number.isFinite(val)) {
    const rounded = Math.round(val);
    if (rounded >= MIN_CONTEXT_WINDOW && rounded <= MAX_CONTEXT_WINDOW) {
      return rounded;
    }
  }
  return undefined;
}

function readExplicitOverrideKeys(agentDir) {
  const keys = new Set();
  const doc = readJsonObject(join(agentDir, "models.json"));
  const providers = doc.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    return keys;
  }
  for (const [providerId, rawProv] of Object.entries(providers)) {
    if (!rawProv || typeof rawProv !== "object" || Array.isArray(rawProv)) continue;
    const provKey = providerId.trim().toLowerCase();
    if (!provKey) continue;
    if (rawProv.modelOverrides && typeof rawProv.modelOverrides === "object" && !Array.isArray(rawProv.modelOverrides)) {
      for (const [modelId, rawOverride] of Object.entries(rawProv.modelOverrides)) {
        if (!rawOverride || typeof rawOverride !== "object" || Array.isArray(rawOverride)) continue;
        if (typeof rawOverride.contextWindow === "number" && Number.isFinite(rawOverride.contextWindow) && rawOverride.contextWindow > 0) {
          keys.add(`${provKey}/${modelId.trim().toLowerCase()}`);
        }
      }
    }
  }
  return keys;
}

const originalContextWindows = new WeakMap();

function applyPolicy(ctx) {
  const agentDir = resolvePiAgentDir();
  const globalDefault = readGlobalDefaultContextWindow(agentDir);
  const explicitKeys = readExplicitOverrideKeys(agentDir);

  const candidates = [];
  const seen = new Set();
  const addModel = (m) => {
    if (!m || typeof m !== "object" || seen.has(m)) return;
    seen.add(m);
    candidates.push(m);
  };

  if (typeof ctx?.modelRegistry?.getAll === "function") {
    for (const m of ctx.modelRegistry.getAll()) addModel(m);
  }
  if (ctx?.model) addModel(ctx.model);

  for (const model of candidates) {
    if (typeof model.provider !== "string" || typeof model.id !== "string") continue;
    if (!originalContextWindows.has(model) && typeof model.contextWindow === "number") {
      originalContextWindows.set(model, model.contextWindow);
    }
    const key = `${model.provider.trim().toLowerCase()}/${model.id.trim().toLowerCase()}`;
    if (explicitKeys.has(key)) continue;

    try {
      if (globalDefault !== undefined) {
        model.contextWindow = globalDefault;
      } else if (originalContextWindows.has(model)) {
        model.contextWindow = originalContextWindows.get(model);
      }
    } catch {
      // Ignore frozen or non-writable model objects
    }
  }
}

export default function contextWindowPolicy(pi) {
  pi.on("session_start", (_event, ctx) => {
    applyPolicy(ctx);
  });

  pi.on("before_agent_start", (_event, ctx) => {
    applyPolicy(ctx);
  });
}
