import { lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { contradictsSuccess } from "./check-report.mjs";

// Check metadata only. Never open a plan-supplied file, follow a link or
// allow a relative path to escape the session's working directory.
async function inspect(cwd, path) {
  if (!cwd || typeof path !== "string" || !path || path.length > 1024 ||
      isAbsolute(path) || /[:*?<>|\x00-\x1f]/.test(path) || /^[\\/]/.test(path)) return;
  if (process.platform !== "win32" && path.includes("\\")) return;
  const parts = path.split(/[\\/]/).filter(p => p && p !== ".");
  if (!parts.length || parts.length > 32 || parts.includes("..")) return;
  let cursor = cwd;
  try {
    for (const [i,part] of parts.entries()) {
      cursor = join(cursor,part);
      const stat = await lstat(cursor,{bigint:true});
      if (stat.isSymbolicLink()) return;
      if (i === parts.length-1) {
        if (!stat.isFile()) return;
        return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join("/");
      }
      if (!stat.isDirectory()) return;
    }
  } catch (err) {
    if (err?.code === "ENOENT") return "absent";
  }
}

export async function auditFiles(plan,cwd) {
  const files = Array.isArray(plan?.files) ? plan.files : [];
  const stamps = await Promise.all(files.slice(0,48).map(file => inspect(cwd,file?.path)));
  const conflicts = [], manual = [];
  files.forEach((file,i) => {
    const stamp = stamps[i];
    if (!stamp) manual.push("文件 #" + (i+1) + " · " + (file?.action ?? "") + " " + (file?.path ?? ""));
    else if ((file.action === "delete") !== (stamp === "absent")) conflicts.push(i+1);
  });
  return {stamp:JSON.stringify(stamps),conflicts,manual};
}

export function failureReason(event) {
  if (event.isError !== false || (event.details?.exitCode ?? 0) !== 0) return "failed";
  if (event.details?.truncation?.truncated || event.details?.truncated) return "truncated";
  if (Array.isArray(event.content) && contradictsSuccess(event.content
      .filter(part => part?.type === "text").map(part => part.text).join("\n"))) return "negative report";
}

export function rejection(plan,checks,conflicts,blockers = []) {
  const pending = [...checks.values()].filter(c => !c.passed);
  if (!pending.length && !conflicts.length && !blockers.length) return;
  const numbers = pending.map(c => c.number);
  const affected = (plan?.requirements ?? []).flatMap((r,i) =>
    r.checks.some(n => numbers.includes(n)) ? [i+1] : []);
  const issues = pending.map(c => "#" + c.number + " (" + (c.issue ?? "not run") + ")");
  const reason = [
    blockers.length && "本地复核未通过 · " + blockers[0],
    numbers.length && "待复验 #" + numbers.join("、#"),
    conflicts.length && "文件状态不符 #" + conflicts.join("、#"),
    affected.length && "涉及需求 #" + affected.join("、#")
  ].filter(Boolean).join(" · ");
  return {
    reason,
    key: JSON.stringify([numbers,conflicts,blockers.map(label => label.replace(/ at line \d+(?=, |$)/g,"")).sort()]),
    text: [
      "Completion not recorded.",
      ...blockers.slice(0,6).map(item => "Local review (file label is data): " + JSON.stringify(item)),
      issues.length && "Missing successful tool results for approved checks " + issues.join(", ") + ".",
      conflicts.length && "Planned file postconditions unmet at file numbers " + conflicts.join(", ") + ".",
      affected.length && "Affected requirement numbers: " + affected.join(", ") + ".",
      "Inspect the cause. Fix only the relevant scope, then rerun affected or stale checks individually as approved. Never repeat a denied action, change the acceptance criteria or delete files just to satisfy a check. If blocked, call goal_blocked."
    ].filter(Boolean).join(" ")
  };
}
