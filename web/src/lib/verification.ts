import { inspectCheckReport } from "../../../extensions/check-report.mjs";
import { uiText } from "./i18n";
import type { Turn, TurnToolCall } from "@shared/types";

export interface CheckEvidence {
  command: string;
  passed: number;
  failed: number;
  status: "reported" | "failed" | "unknown" | "changed";
  output: string;
  partial: boolean;
  durationMs?: number;
  recordedAt?: number;
  failedAtRun: boolean;
  exitCode?: number;
  checkBase?: TurnToolCall["checkBase"];
}

// Count overlapping tool calls once. Omit the total when history lacks a complete time range.
export function toolWallTime(calls: TurnToolCall[]) {
  if (!calls.length) return;
  const intervals: Array<[number,number]> = [];
  for (const { startedAt, completedAt } of calls) {
    if (startedAt === undefined || completedAt === undefined || !Number.isFinite(startedAt) ||
        !Number.isFinite(completedAt) || completedAt < startedAt) return;
    intervals.push([startedAt,completedAt]);
  }
  let total = 0;
  let end = -Infinity;
  for (const [from,to] of intervals.sort((a,b) => a[0]-b[0])) {
    total += Math.max(0,to-Math.max(end,from));
    end = Math.max(end,to);
  }
  return total;
}

// Only classify a direct test invocation. Quoted examples, pipes and compound commands
// can print a convincing summary without executing a check.
const runner = /^(?:(?:npx|pnpm exec|bunx) )?(?:vitest|jest|pytest|python3? -m (?:pytest|unittest)|go test|cargo test|node --test|(?:npm|pnpm|yarn|bun) (?:run )?test)(?: |$)/;

// A passing check for a different target cannot resolve an earlier failure.
export function primaryCheck(checks: CheckEvidence[]) {
  const seen = new Set<string>();
  let staleFailure: CheckEvidence | undefined;
  for (let i = checks.length - 1; i >= 0; i--) {
    const check = checks[i];
    if (check.status === "failed" && !seen.has(check.command)) return check;
    if (check.status === "changed" && check.failedAtRun && !seen.has(check.command)) staleFailure ??= check;
    if (check.status === "reported") seen.add(check.command);
  }
  return staleFailure ?? checks.at(-1);
}

export function checkLabel(latest: CheckEvidence | undefined, turn: Turn) {
  return !latest ? uiText("未识别到测试结果")
    : latest.status === "changed" || turn.fileChanges?.some(f => f.reverted) ? uiText("改动后需复测")
    : latest.status === "failed" ? (latest.failed ? uiText("{0} 项测试失败", latest.failed) : uiText("测试命令失败"))
    : latest.status === "reported" ? uiText("测试报告显示 {0} 项通过",latest.passed)
    : uiText("测试结果不明");
}

export function checkEvidence(calls: TurnToolCall[]): CheckEvidence[] {
  const checks: CheckEvidence[] = [];
  let invalidated = 0;
  for (const call of calls) {
    const shell = call.toolName === "bash" || call.toolName === "powershell";
    const command = shell ? call.argsPreview.match(/^(?:command|script)=(.+)$/)?.[1] : undefined;
    if (!command || !runner.test(command) || /[;&|`<>$…]/.test(command) || call.status === "running") {
      if (call.fileChange || shell || ["edit","write","apply_patch","multi_edit","patch","delete","delete_file","exec","shell","run_command","run_subagent","run_subagents"].includes(call.toolName)) {
        while (invalidated < checks.length) checks[invalidated++]!.status = "changed";
      }
      continue;
    }
    const output = call.previewText.replace(/\x1B\[[0-9;]*m/g,"").trim();
    const summaries = output.split(/\r?\n/).filter(line =>
      /^\s*(?:Tests:?\s+|test result:\s+|(?:=+\s*)?\d+ (?:passed|failed)(?:,| in ))/i.test(line) &&
      /\b\d+ (?:failed|passed)\b/.test(line));
    const nodeCounts = [...output.matchAll(/^(?:ℹ|#) (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)];
    const node = new Map(nodeCounts.map(([,key,count])=>[key,Number(count)]));
    const nodeComplete = nodeCounts.length === 6 && node.size === 6 &&
      node.get("tests") === nodeCounts.slice(1).reduce((sum,[,,n])=>sum+Number(n),0) && nodeCounts[0]?.[1] === "tests";
    const report = inspectCheckReport(output);
    const onlyCargo = report.cargoSuites > 0 && report.cargoSuites === summaries.length && !nodeCounts.length;
    const passed = onlyCargo ? report.cargoPassed : nodeComplete ? node.get("pass")! : Number(summaries.at(-1)?.match(/(\d+) passed\b/i)?.[1] ?? 0);
    const failed = nodeCounts.reduce((n,[,key,count])=>key === "fail" ? n+Number(count) : n,0) + summaries.reduce((sum,line) => sum + Number(line.match(/(\d+) failed\b/i)?.[1] ?? 0), 0);
    const errors = nodeCounts.some(([,key,n])=>key==="cancelled" && Number(n)>0) || /\b[1-9]\d* errors?\b/i.test(output) || /^FAILED \((?:errors|failures)=/m.test(output);
    const partial = call.truncated || call.bufferedBytes > 4096;
    const status = (call.exitCode !== undefined && call.exitCode !== 0) || call.isError || call.status === "error" || failed > 0 || errors || report.failed ? "failed"
      : passed && (nodeCounts.length ? nodeComplete && !summaries.length : onlyCargo || summaries.length === 1) && !partial ? "reported" : "unknown";
    checks.push({ command, passed, failed, output, partial, status, failedAtRun: status === "failed",
      exitCode: call.exitCode, checkBase: call.checkBase, recordedAt: call.recordedAt, durationMs: call.durationMs });
  }
  return checks;
}
