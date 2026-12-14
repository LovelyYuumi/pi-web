import type { SafeModelInfo, ThinkingLevel } from "./types.js";

const THINKING_SUFFIX_RE = /:(off|minimal|low|medium|high|xhigh|max)$/i;

export function modelKey(model: Pick<SafeModelInfo, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

// An unset or unavailable default model must not narrow the user's global preferences.
export function defaultThinkingOptions<T extends { value: ThinkingLevel | "" }>(
  options: readonly T[], models: readonly SafeModelInfo[], provider?: string, id?: string
): readonly T[] {
  if (!provider || !id) return options;
  const model = models.find(m => m.provider.toLowerCase() === provider.toLowerCase() && m.id.toLowerCase() === id.toLowerCase());
  const levels = model?.reasoning === false ? ["off"] : model?.thinkingLevels;
  if (!levels?.length) return options;
  return options.filter(op => !op.value || levels.includes(op.value));
}

export function stripThinkingSuffix(rawPattern: string): string {
  return rawPattern.trim().replace(THINKING_SUFFIX_RE, "").trim();
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Filter and order `availableModels` using Pi `settings.json` `enabledModels` patterns.
 * Matches Pi 1.7.0 `--models` / `/scoped-models` semantics:
 * - Empty patterns list => all available models
 * - Exact `provider/id`, exact `id`, case-insensitive glob (`*` / `?`), or substring match
 * - Preserves configured pattern order and deduplicates by `provider/id`
 */
export function filterModelsByEnabledPatterns(
  models: SafeModelInfo[],
  patterns: string[] | undefined
): SafeModelInfo[] {
  if (!patterns || patterns.length === 0) return models;

  const selected: SafeModelInfo[] = [];
  const seen = new Set<string>();

  const pushUnique = (m: SafeModelInfo) => {
    const key = modelKey(m).toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      selected.push(m);
    }
  };

  for (const raw of patterns) {
    const pattern = stripThinkingSuffix(raw);
    if (!pattern) continue;
    const lower = pattern.toLowerCase();

    // 1. Exact provider/id match
    const exactFull = models.filter((m) => modelKey(m).toLowerCase() === lower);
    if (exactFull.length > 0) {
      exactFull.forEach(pushUnique);
      continue;
    }

    // 2. Exact model id match
    const exactId = models.filter((m) => m.id.toLowerCase() === lower);
    if (exactId.length > 0) {
      exactId.forEach(pushUnique);
      continue;
    }

    // 3. Glob (* or ?) against provider/id or id
    if (pattern.includes("*") || pattern.includes("?")) {
      const rx = globToRegExp(pattern);
      for (const m of models) {
        if (rx.test(modelKey(m)) || rx.test(m.id)) {
          pushUnique(m);
        }
      }
      continue;
    }

    // 4. Exact name or substring fallback
    const exactName = models.filter((m) => m.name.toLowerCase() === lower);
    if (exactName.length > 0) {
      exactName.forEach(pushUnique);
      continue;
    }

    for (const m of models) {
      if (
        modelKey(m).toLowerCase().includes(lower) ||
        m.name.toLowerCase().includes(lower)
      ) {
        pushUnique(m);
      }
    }
  }

  return selected;
}
