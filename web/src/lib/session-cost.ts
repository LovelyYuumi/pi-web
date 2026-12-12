import { checkEvidence, primaryCheck } from "./verification";
import type { Turn } from "@shared/types";
import { cacheRate, type CacheUsage } from "@shared/execution";

function bucket() {
  return { count:0, input:0, cacheRead:0, cacheWrite:0 };
}

function add(group: ReturnType<typeof bucket>, usage: CacheUsage) {
  group.count++;
  group.input += usage.input;
  group.cacheRead += usage.cacheRead;
  group.cacheWrite += usage.cacheWrite;
}

export function sessionCost(turns: readonly Turn[]) {
  const all = bucket(), same = bucket(), switched = bucket();
  let total = 0, priced = 0, estimate = 0, subscription = 0, interrupted = 0;
  let elapsed = 0, timed = 0, reported = 0, failed = 0;
  let previous: string | undefined;
  let drop: {id:string; number:number; points:number; switched:boolean} | undefined;
  let previousRate: number | undefined;
  for (const [index, turn] of turns.entries()) {
    if (turn.status === "running" || turn.status === "waiting_input") continue;
    const receipt = turn.taskUsage;
    if (!turn.metrics?.llmCallCount && !turn.cacheUsage && !receipt?.calls && !turn.modelsUsed?.length &&
        !turn.toolCalls.length && (turn.userMessage.kind === "command" ||
          turn.userMessage.kind === "compaction" || turn.userMessage.kind === "branch_summary" ||
          (!turn.assistantText && turn.status === "completed"))) continue;
    const check = primaryCheck(checkEvidence(turn.toolCalls));
    if (check?.status === "failed") failed++;
    else if (check?.status === "reported" && !turn.fileChanges?.some(file => file.reverted)) reported++;
    total++;
    if (turn.status !== "completed") interrupted++;
    if (turn.completedAt !== undefined && Number.isFinite(turn.completedAt - turn.startedAt) &&
        turn.completedAt >= turn.startedAt) {
      elapsed += turn.completedAt - turn.startedAt;
      timed++;
    }
    if (receipt?.subscription) subscription++;
    else if (receipt && receipt.calls > 0 && receipt.unknown === 0 &&
        Number.isFinite(receipt.estimatedUsd) && receipt.estimatedUsd > 0) {
      priced++;
      estimate += receipt.estimatedUsd;
    }
    // Only compare adjacent turns with a single observed model. Routing intent can differ from actual use.
    const model = turn.modelsUsed?.length === 1 ? turn.modelsUsed[0] : undefined;
    const key = model?.provider && model.id ? JSON.stringify([model.provider,model.id]) : undefined;
    const usage = turn.cacheUsage;
    const rate = usage && cacheRate(usage);
    if (usage && rate !== undefined) {
      add(all,usage);
      if (key && previous) {
        add(key === previous ? same : switched, usage);
        if (previousRate !== undefined && previousRate-rate >= .2 && (!drop || previousRate-rate > drop.points)) {
          drop = {id:turn.id, number:index+1, points:previousRate-rate, switched:key !== previous};
        }
      }
    }
    previousRate = rate;
    previous = key;
  }
  return {total, reported, failed, priced, estimate, subscription, interrupted, elapsed, timed, all, same, switched, drop};
}
