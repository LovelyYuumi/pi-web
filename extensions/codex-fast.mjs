import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Keep the list conservative for machines without the Codex app. An explicit
// catalog entry, including one offering no tiers, takes precedence.
const knownFast = new Set([
  "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"
]);

export function fastModels(home) {
  const eligible = new Set(knownFast);
  try {
    const file = join(home, "models_cache.json");
    if (statSync(file).size > 8 * 1024 * 1024) return eligible;
    const catalog = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(catalog?.models)) return eligible;
    for (const m of catalog.models) {
      if (typeof m?.slug !== "string" || !/^gpt-[a-z0-9.-]{1,80}$/.test(m.slug)) continue;
      const tiers = m.service_tiers ?? m.additional_speed_tiers;
      if (!Array.isArray(tiers)) continue;
      if (tiers.some(t => ["priority", "fast"].includes(t?.id ?? t))) eligible.add(m.slug);
      else eligible.delete(m.slug);
    }
  } catch { /* Codex is optional. Never read its login or modify its config. */ }
  return eligible;
}

function subscription(ctx, model) {
  return model?.provider === "openai-codex" && model.api === "openai-codex-responses" &&
    /^https:\/\/chatgpt\.com\/backend-api\/?$/.test(model.baseUrl) &&
    ctx.modelRegistry.isUsingOAuth?.(model) === true;
}

export default function codexFast(pi) {
  const flag = process.env.PI_STUDIO_CODEX_FAST_FILE;
  if (!flag) return;
  const supported = new Set();
  pi.on("session_start", (_event, ctx) => {
    supported.clear();
    const models = ctx.modelRegistry.getAll().filter(m => subscription(ctx, m));
    if (models.length) {
      const eligible = fastModels(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"));
      for (const m of models) if (eligible.has(m.id)) supported.add(m.id);
    }
    ctx.ui.setStatus("pi-studio-codex-fast", JSON.stringify([...supported]));
  });

  pi.on("before_provider_request", (event, ctx) => {
    const model = ctx.model;
    const body = event.payload;
    if (!supported.has(model?.id) || !subscription(ctx, model) || body?.model !== model.id || !existsSync(flag)) return;
    // One private file per main RPC process. No state travels to subagents or other sessions.
    try {
      if (readFileSync(flag, "utf8") !== model.id) return;
    } catch { return; }
    return { ...body, service_tier: "priority" };
  });
}
