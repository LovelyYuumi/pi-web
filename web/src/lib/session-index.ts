import type { SessionFileChangeSummary, Turn } from "@shared/types";
import { isGeneratedImagePath } from "../../../src/shared/generated-images";
import { checkEvidence, primaryCheck } from "./verification";

export type TimelineFilter = "all" | "changes" | "issues";

export function needsAttention(turn: Turn) {
  return turn.status === "waiting_input" || turn.status === "error" || turn.status === "interrupted" ||
    turn.subagentRuns?.some(run => run.status === "error") ||
    primaryCheck(checkEvidence(turn.toolCalls))?.status === "failed";
}

// Search the local turn metadata only. Neither model output nor raw tool logs enter this index.
export function findTurns(turns: readonly Turn[], query: string, filter: TimelineFilter) {
  const needle = query.trim().toLowerCase();
  const number = /^#\d+$/.test(needle) ? Number(needle.slice(1)) : null;
  const matches: number[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (number !== null && i + 1 !== number) continue;
    if (number === null && needle && !turn.userMessage.text.toLowerCase().includes(needle) &&
        !turn.fileChanges?.some(file => (file.relPath || file.path).toLowerCase().includes(needle))) continue;
    if (filter === "changes" && !turn.fileChanges?.some(file => !file.reverted)) continue;
    if (filter === "issues" && !needsAttention(turn)) continue;
    matches.push(i);
  }
  return matches;
}

export interface SessionOutput {
  path: string;
  latestTurnId?: string;
  folderId?: string;
  relPath?: string;
}

export function sessionOutputs(changes: SessionFileChangeSummary[], turns: readonly Turn[]) {
  const files = new Map<string, SessionOutput>();
  const tracked = new Set<string>();
  for (const file of changes) {
    if (file.relPath && isGeneratedImagePath(file.relPath)) tracked.add(file.relPath);
    if (file.external || file.reverted || file.kind === "deleted" || !file.folderId || !file.relPath) continue;
    if (!/\.(?:mdx?|html?|png|jpe?g|webp|gif|pdf)$/i.test(file.relPath)) continue;
    files.set(file.folderId + ":" + file.relPath, file);
  }
  for (let i = turns.length - 1; i >= 0; i--) {
    for (const path of turns[i]!.generatedImages ?? []) {
      if (isGeneratedImagePath(path) && !tracked.has(path) && !files.has(path)) files.set(path, { path, latestTurnId: turns[i]!.id });
    }
  }
  return [...files.values()];
}
