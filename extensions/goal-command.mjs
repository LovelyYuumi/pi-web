export const GOAL_DEFAULT_MAX_ROUNDS = 20;
export const GOAL_MAX_ROUNDS_LIMIT = 100;

export function clampMaxRounds(value) {
  if (!Number.isFinite(value)) return GOAL_DEFAULT_MAX_ROUNDS;
  return Math.max(1, Math.min(GOAL_MAX_ROUNDS_LIMIT, Math.trunc(value)));
}

/**
 * Parses goal controls and bounded objectives.
 */
export function parseGoalArgs(rawArgs) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  const recovery = /^(resume|dismiss)(?:\s+--checkpoint(?:\s+([\s\S]*))?)?$/i.exec(trimmed);
  if (recovery) {
    return { action: recovery[1].toLowerCase(), objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
      ...(/\s/.test(trimmed) ? {checkpoint: recovery[2] ?? ""} : {}) };
  }
  if (/^(?:stop|cancel)$/i.test(trimmed)) {
    return { action: "stop", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }
  if (/^status$/i.test(trimmed)) {
    return { action: "status", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }

  const editMatch = /^(?:edit|update)(?=\s|$)([\s\S]*)$/i.exec(trimmed);
  if (editMatch) {
    let maxRounds = GOAL_DEFAULT_MAX_ROUNDS;
    let hasMaxRounds = false;
    const flagRe = /(?:^|\s)(?:--max-rounds|--max|-n)(?:=|\s+)(\d+)(?=\s|$)/gi;
    const rest = (editMatch[1] ?? "").replace(flagRe, (_full, digits) => {
      maxRounds = clampMaxRounds(Number(digits));
      hasMaxRounds = true;
      return " ";
    });
    return {
      action: "edit",
      objective: rest.replace(/\s+/g, " ").trim(),
      maxRounds,
      hasMaxRounds
    };
  }

  let maxRounds = GOAL_DEFAULT_MAX_ROUNDS;
  const flagRe = /(?:^|\s)(?:--max-rounds|--max|-n)(?:=|\s+)(\d+)(?=\s|$)/gi;
  const rest = trimmed.replace(flagRe, (_full, digits) => {
    maxRounds = clampMaxRounds(Number(digits));
    return " ";
  });
  return {
    action: "start",
    objective: rest.replace(/\s+/g, " ").trim(),
    maxRounds
  };
}
