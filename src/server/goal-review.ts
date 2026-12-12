import { isSensitiveAttachmentPath } from "../shared/secret-file-guard.js";
import { redactExportSecrets } from "../shared/export-redact.js";

export interface ReviewInput {
  path: string;
  before: Buffer | null;
  after: Buffer | null;
  planned: boolean;
  sensitive: boolean;
}

export interface GoalReview {
  reviewed: number;
  outside: number;
  partial: boolean;
  blockers: string[];
  manual: string[];
  focusPath?: string;
}

function validJson(text: string) {
  try { JSON.parse(text.replace(/^\uFEFF/,"")); return true; }
  catch { return false; }
}

const testSource = /(?:^|\/)(?:__tests__|tests?)\/|(?:\.|_)(?:spec|test)\.[\w]+$/i;
const focused = /^\s*(?:(?:it|describe|test)(?:\.concurrent)?\.only|fit|fdescribe)\s*\(/;
const disabled = /^\s*(?:(?:it|describe|test)\.skip|xit|xdescribe)\s*\(/;
function removedExports(before: string, after: string) {
  const names = (text:string) => new Set(Array.from(text.matchAll(
    /^export\s+(?:declare\s+)?(?:async\s+)?(?:class|function|const|let|enum|interface|type)\s+([\w$]+)/gm
  ),match=>match[1]));
  const next = names(after);
  return [...names(before)].some(name=>!next.has(name));
}

const marker = /^(?:<{7}|>{7})(?: |$)/;

function hasConflictBlock(lines: string[]) {
  let state = 0;
  for (const line of lines) {
    if (/^<{7}(?: |$)/.test(line)) state = 1;
    else if (state === 1 && line === "=======") state = 2;
    else if (state === 2 && /^>{7}(?: |$)/.test(line)) return true;
  }
  return false;
}

function firstAddedLine(before:string[],after:string[],pattern:RegExp) {
  const old = new Map<string,number>();
  for (const line of before) if (pattern.test(line)) old.set(line,(old.get(line) ?? 0)+1);
  for (const [i,line] of after.entries()) {
    if (!pattern.test(line)) continue;
    const remaining = old.get(line) ?? 0;
    if (!remaining) return i+1;
    old.set(line,remaining-1);
  }
}

// Compare local snapshots, never execute project code. Only rule labels, locations
// and aggregate counts may leave this function. No diff excerpts or JSON errors.
export function reviewChanges(changes: Iterable<ReviewInput>, partial = false): GoalReview {
  const report: GoalReview = {reviewed:0,outside:0,partial,blockers:[],manual:[]};
  let bytes=0, seen=0;
  for (const file of changes) {
    if (++seen > 48) { report.partial=true; break; }
    const name = file.path.replaceAll("\\","/");
    const hidden = file.sensitive || isSensitiveAttachmentPath(name) || /[\x00-\x1f]/.test(name);
    const label = hidden ? "受保护文件" : redactExportSecrets(name).slice(0,180);
    if (!file.planned) report.outside++;
    const flags = file.planned ? [] : ["计划外改动"];
    const size = (file.before?.length ?? 0) + (file.after?.length ?? 0);
    if (hidden || !file.before || !file.after || size > 384*1024 || bytes + size > 2*1024*1024) {
      report.partial=true;
      if (!file.planned) report.manual.push("计划外改动 · "+label);
      continue;
    }
    bytes += size;
    const before=file.before.toString("utf8"), after=file.after.toString("utf8");
    if (before===after) continue;
    report.reviewed++;
    const oldLines=before.split(/\r?\n/), newLines=after.split(/\r?\n/);
    const conflict = firstAddedLine(oldLines,newLines,marker);
    const isTest = /\.[cm]?[jt]sx?$/i.test(name) && testSource.test(name);
    const only = isTest && firstAddedLine(oldLines,newLines,focused);
    const skip = isTest && firstAddedLine(oldLines,newLines,disabled);
    const invalid = /(?:^|\/)(?:package|package-lock|composer|manifest)\.json$/i.test(name) &&
      (!before || validJson(before)) && !validJson(after);
    const issues = [];
    if (conflict) {
      if (hasConflictBlock(newLines) && !/\.(?:mdx?|rst|txt)$/i.test(name)) issues.push("merge marker at line "+conflict);
      else flags.push("疑似冲突标记");
    }
    if (invalid) issues.push("invalid JSON");
    if (only) issues.push("focused test at line "+only);
    if (skip) flags.push("新增跳过测试");
    if (before.trim() && !after.trim()) flags.push("文件已清空");
    else if (/\.[cm]?[jt]sx?$/i.test(name) && removedExports(before,after)) flags.push("导出声明减少");
    if (issues.length) {
      // Never invite the model to edit an unapproved file on its own.
      if (file.planned) report.blockers.push(label+" · "+issues.join(", "));
      else flags.push("存在代码风险");
    }
    if (flags.length) {
      report.manual.push(flags.join("、")+" · "+label);
      if (redactExportSecrets(name) === name) report.focusPath ??= file.path;
    }
  }
  return report;
}
