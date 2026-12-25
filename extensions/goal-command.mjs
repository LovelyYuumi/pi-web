export const GOAL_DEFAULT_MAX_ROUNDS = 20;
export const GOAL_MAX_ROUNDS_LIMIT = 100;

export function clampMaxRounds(value) {
  if (!Number.isFinite(value)) return GOAL_DEFAULT_MAX_ROUNDS;
  return Math.max(1, Math.min(GOAL_MAX_ROUNDS_LIMIT, Math.trunc(value)));
}

function extractGoalFlags(input) {
  let maxRounds = GOAL_DEFAULT_MAX_ROUNDS;
  let hasMaxRounds = false;
  let boardId;
  let hasBoardId = false;

  const roundsRe = /(?:^|\s)(?:--max-rounds|--max|-n)(?:=|\s+)(\d+)(?=\s|$)/gi;
  const boardRe = /(?:^|\s)--board(?:=|\s+)([a-zA-Z0-9][a-zA-Z0-9-_]{0,63})(?=\s|$)/g;

  const withoutRounds = (input ?? "").replace(roundsRe, (_full, digits) => {
    maxRounds = clampMaxRounds(Number(digits));
    hasMaxRounds = true;
    return " ";
  });
  const withoutBoard = withoutRounds.replace(boardRe, (_full, id) => {
    boardId = id;
    hasBoardId = true;
    return " ";
  });

  return {
    objective: withoutBoard.replace(/\s+/g, " ").trim(),
    maxRounds,
    hasMaxRounds,
    ...(boardId ? { boardId } : {}),
    hasBoardId
  };
}

/**
 * Parses goal controls, optional `--board <boardId>` bindings, and bounded objectives.
 */
export function parseGoalArgs(rawArgs) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  const recovery = /^(resume|dismiss)(?:\s+--checkpoint(?:\s+([\s\S]*))?)?$/i.exec(trimmed);
  if (recovery) {
    return {
      action: recovery[1].toLowerCase(),
      objective: "",
      maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
      ...(/\s/.test(trimmed) ? { checkpoint: recovery[2] ?? "" } : {})
    };
  }
  if (/^(?:stop|cancel)$/i.test(trimmed)) {
    return { action: "stop", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }
  if (/^status$/i.test(trimmed)) {
    return { action: "status", objective: "", maxRounds: GOAL_DEFAULT_MAX_ROUNDS };
  }

  const editMatch = /^(?:edit|update)(?=\s|$)([\s\S]*)$/i.exec(trimmed);
  if (editMatch) {
    const extracted = extractGoalFlags(editMatch[1] ?? "");
    return {
      action: "edit",
      objective: extracted.objective,
      maxRounds: extracted.maxRounds,
      hasMaxRounds: extracted.hasMaxRounds,
      ...(extracted.boardId ? { boardId: extracted.boardId } : {}),
      ...(extracted.hasBoardId ? { hasBoardId: true } : {})
    };
  }

  const extracted = extractGoalFlags(trimmed);
  return {
    action: "start",
    objective: extracted.objective,
    maxRounds: extracted.maxRounds,
    ...(extracted.boardId ? { boardId: extracted.boardId } : {})
  };
}
