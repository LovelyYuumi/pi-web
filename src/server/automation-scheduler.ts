import crypto from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PiRpcProcess } from "../pi/rpc-process.js";
import { killPidTree } from "../platform/process.js";
import { supportsPiToolGuard } from "../shared/provider-capabilities.js";
import { sanitizeTextAttachment } from "../shared/secret-file-guard.js";
import { STANDALONE_SCOPE_ID, THINKING_LEVELS } from "../shared/types.js";
import type {
  ActiveSessionSummary,
  AutomationDefinition,
  AutomationMisfirePolicy,
  AutomationMode,
  AutomationRunRecord,
  AutomationRunStatus,
  AutomationsOverviewPayload,
  ThinkingLevel
} from "../shared/types.js";
import type { RuntimeManager } from "./runtime-manager.js";
import { writeAtomicSecure } from "./state-files.js";
import { createIsolatedWorktree } from "./worktree-manager.js";

export function sessionCostUsd(cost: unknown): number | undefined {
  const value = cost && typeof cost === "object" && "total" in cost ? cost.total : cost;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

const permissionGuardExtension = fileURLToPath(new URL("../../extensions/permission-guard.mjs", import.meta.url));
const MAX_STORED_RUNS = 60;
const MAX_CONCURRENT_RUNS = 2;
const MAX_REPORT_CHARS = 64_000;
const DEFAULT_MAX_COST_USD = 2;
const TICK_INTERVAL_MS = 20_000;
const MAX_CATCHUP_WINDOW_MS = 24 * 60 * 60 * 1000;

function automationModel(value: unknown): AutomationDefinition["model"] {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== "object" || !("provider" in value) || !("id" in value) ||
    typeof value.provider !== "string" || !value.provider.trim() ||
    typeof value.id !== "string" || !value.id.trim()) {
    throw new Error("请选择有效的定时任务模型。");
  }
  const provider = value.provider.trim();
  if (!supportsPiToolGuard(provider)) throw new Error("此模型不支持无人值守的工具权限，请选择其他模型。");
  return { provider, id: value.id.trim() };
}

function automationThinkingLevel(value: unknown): ThinkingLevel | undefined {
  if (value === undefined || value === null) return undefined;
  if (!THINKING_LEVELS.includes(value as ThinkingLevel)) throw new Error("请选择有效的思考强度。");
  return value as ThinkingLevel;
}

interface PersistedAutomationsFile {
  version: 1;
  automations: AutomationDefinition[];
  runs: AutomationRunRecord[];
}

export interface ParsedCronSpec {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseCronField(field: string, min: number, max: number, allowSevenAsZero = false): { values: Set<number>; wildcard: boolean } {
  const trimmed = field.trim();
  if (!trimmed) throw new Error("Cron 字段不能为空");
  const wildcard = trimmed === "*";
  const values = new Set<number>();

  for (const part of trimmed.split(",")) {
    const seg = part.trim();
    if (!seg) throw new Error(`无效的 Cron 片段：${field}`);
    const [rangePart, stepStr] = seg.split("/");
    if (seg.split("/").length > 2) throw new Error(`无效的 Cron 步长：${seg}`);
    const step = stepStr !== undefined ? Number.parseInt(stepStr, 10) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`无效的 Cron 步长值：${seg}`);
    }

    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart!.includes("-")) {
        const [a, b] = rangePart!.split("-");
        start = Number.parseInt(a || "", 10);
        end = Number.parseInt(b || "", 10);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
          throw new Error(`无效的 Cron 范围：${seg}`);
        }
      } else {
        const single = Number.parseInt(rangePart || "", 10);
        if (!Number.isInteger(single)) throw new Error(`无效的 Cron 数值：${seg}`);
        start = single;
        end = stepStr !== undefined ? max : single;
      }
    }

    const effectiveMax = allowSevenAsZero ? 7 : max;
    if (start < min || end > effectiveMax) {
      throw new Error(`Cron 数值越界（允许 ${min}-${max}）：${seg}`);
    }

    for (let v = start; v <= end; v += step) {
      values.add(allowSevenAsZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) throw new Error(`Cron 字段未匹配任何值：${field}`);
  return { values, wildcard };
}

export function parseCronExpression(expr: string): ParsedCronSpec {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error("Cron 表达式必须包含 5 个字段（分 时 日 月 周），例如 `0 9 * * 1-5`。");
  }
  const min = parseCronField(fields[0]!, 0, 59);
  const hour = parseCronField(fields[1]!, 0, 23);
  const dom = parseCronField(fields[2]!, 1, 31);
  const month = parseCronField(fields[3]!, 1, 12);
  const dow = parseCronField(fields[4]!, 0, 6, true);
  return {
    minutes: min.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek: dow.values,
    domWildcard: dom.wildcard,
    dowWildcard: dow.wildcard
  };
}

export function validateTimezone(tz: string): string {
  const candidate = tz.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    throw new Error(`无效的 IANA 时区：${candidate}`);
  }
}

export interface LocalMinuteParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sun .. 6 = Sat
  slotKey: string;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

export function getLocalMinuteParts(timestampMs: number, timezone: string): LocalMinuteParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false
  });
  const parts = formatter.formatToParts(new Date(timestampMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "0";
  const year = Number.parseInt(get("year"), 10);
  const month = Number.parseInt(get("month"), 10);
  const day = Number.parseInt(get("day"), 10);
  const rawHour = Number.parseInt(get("hour"), 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number.parseInt(get("minute"), 10);
  const weekday = WEEKDAY_MAP[get("weekday")] ?? 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    year,
    month,
    day,
    hour,
    minute,
    weekday,
    slotKey: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}@${timezone}`
  };
}

export function cronMatchesParts(spec: ParsedCronSpec, parts: LocalMinuteParts): boolean {
  if (!spec.minutes.has(parts.minute)) return false;
  if (!spec.hours.has(parts.hour)) return false;
  if (!spec.months.has(parts.month)) return false;
  const domMatch = spec.daysOfMonth.has(parts.day);
  const dowMatch = spec.daysOfWeek.has(parts.weekday);
  if (spec.domWildcard && spec.dowWildcard) return true;
  if (spec.domWildcard) return dowMatch;
  if (spec.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

function extractLastAssistantReport(messages: Array<Record<string, unknown>>): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "assistant") continue;
    const content = msg.content;
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
      const texts: string[] = [];
      for (const part of content) {
        if (part && typeof part === "object" && (part as Record<string, unknown>).type === "text") {
          const text = (part as Record<string, unknown>).text;
          if (typeof text === "string") texts.push(text);
        }
      }
      if (texts.length > 0) return texts.join("\n").trim();
    }
  }
  return "";
}

interface ActiveRunHandle {
  runId: string;
  automationId: string;
  automationName: string;
  projectId: string;
  startedAt: number;
  rpc: PiRpcProcess | null;
  cancel: (status: "cancelled" | "timed_out" | "budget_exceeded", reason: string) => void;
}

export interface AutomationSchedulerOptions {
  filePath?: string;
  runtimes: RuntimeManager;
  onChanged?: () => void;
  canStartRun?: () => boolean;
}

/**
 * §7.1 Autonomous Scheduled Automations Engine:
 * - Persisted definitions & bounded run history with startup crash reconciliation.
 * - Deterministic per-slot deduplication & sleep/timezone misfire protection.
 * - Permanently forbids unattended writes to main project directory and forbids auto-running setup scripts.
 * - Unattended dialogs auto-deny/cancel deterministically; enforces hard duration/subagent/cost caps
 *   with POSIX process-group cleanup (`killPidTree(..., { killGroup: true })`).
 */
export class AutomationScheduler {
  private readonly filePath?: string;
  private readonly runtimes: RuntimeManager;
  private readonly onChanged?: () => void;
  private readonly canStartRun?: () => boolean;
  private automations = new Map<string, AutomationDefinition>();
  private runs: AutomationRunRecord[] = [];
  private activeRuns = new Map<string, ActiveRunHandle>();
  private tickTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(options: AutomationSchedulerOptions) {
    this.filePath = options.filePath;
    this.runtimes = options.runtimes;
    this.onChanged = options.onChanged;
    this.canStartRun = options.canStartRun;
    if (this.filePath) {
      this.loadFromDisk(this.filePath);
    }
  }

  private loadFromDisk(filePath: string): void {
    if (!existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedAutomationsFile>;
      let dirty = false;
      if (Array.isArray(parsed.automations)) {
        for (const raw of parsed.automations) {
          if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || typeof raw.projectId !== "string") {
            continue;
          }
          const mode: AutomationMode = raw.mode === "isolated-worktree" ? "isolated-worktree" : "read-only";
          const misfirePolicy: AutomationMisfirePolicy = raw.misfirePolicy === "run-once" ? "run-once" : "skip";
          this.automations.set(raw.id, {
            ...raw,
            mode,
            misfirePolicy,
            enabled: Boolean(raw.enabled),
            maxDurationSec: Math.max(30, Math.min(1800, Number(raw.maxDurationSec) || 300)),
            maxSubagents: Math.max(0, Math.min(3, Number(raw.maxSubagents) || 0))
          });
        }
      }
      if (Array.isArray(parsed.runs)) {
        const now = Date.now();
        this.runs = parsed.runs
          .filter((r): r is AutomationRunRecord => Boolean(r && typeof r === "object" && typeof r.runId === "string"))
          .slice(0, MAX_STORED_RUNS)
          .map((run) => {
            if (run.status === "running") {
              dirty = true;
              const auto = this.automations.get(run.automationId);
              if (auto && auto.lastRunStatus === "running") {
                auto.lastRunStatus = "interrupted";
              }
              return {
                ...run,
                status: "interrupted" as AutomationRunStatus,
                endedAt: now,
                errorMessage: run.errorMessage || "守护进程重启或异常退出，原运行中的巡检任务已标记为中断。"
              };
            }
            return run;
          });
      }
      if (dirty) {
        this.persist();
      }
    } catch {
      // Ignore corrupt automations file gracefully
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    const payload: PersistedAutomationsFile = {
      version: 1,
      automations: Array.from(this.automations.values()).sort((a, b) => b.createdAt - a.createdAt),
      runs: this.runs.slice(0, MAX_STORED_RUNS)
    };
    writeAtomicSecure(this.filePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  private notify(): void {
    this.persist();
    this.onChanged?.();
  }

  start(): void {
    if (this.tickTimer || this.stopped) return;
    this.tickTimer = setInterval(() => {
      this.evaluateTick(Date.now());
    }, TICK_INTERVAL_MS);
    this.tickTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    const handles = Array.from(this.activeRuns.values());
    for (const handle of handles) {
      handle.cancel("cancelled", "后台服务正在停止，巡检任务已中止。");
    }
    await Promise.allSettled(
      handles.map(async (h) => {
        if (h.rpc?.pid) {
          killPidTree(h.rpc.pid, { killGroup: process.platform !== "win32" });
        }
        await h.rpc?.shutdown(500).catch(() => {});
      })
    );
  }

  getOverview(): AutomationsOverviewPayload {
    return {
      automations: Array.from(this.automations.values()).sort((a, b) => b.createdAt - a.createdAt),
      runs: this.runs.slice(0, MAX_STORED_RUNS),
      activeRunCount: this.activeRuns.size
    };
  }

  getActiveRunCount(): number {
    return this.activeRuns.size;
  }

  getActiveBusySummaries(): ActiveSessionSummary[] {
    return Array.from(this.activeRuns.values()).map((h) => ({
      sessionKey: `automation:${h.runId}`,
      projectId: h.projectId,
      sessionId: h.runId,
      sessionName: `[Automation] ${h.automationName}`,
      cwd: this.runtimes.getProject(h.projectId)?.project.cwd || "",
      status: "running",
      isBusy: true,
      waitingInput: false,
      lastActivityAt: h.startedAt
    }));
  }

  createAutomation(input: {
    name: string;
    projectId: string;
    prompt: string;
    model?: unknown;
    thinkingLevel?: unknown;
    cron: string;
    runAt?: number;
    timezone?: string;
    mode?: string;
    enabled?: boolean;
    misfirePolicy?: string;
    maxDurationSec?: number;
    maxSubagents?: number;
    maxCostUsd?: number;
  }): AutomationDefinition {
    const name = input.name.trim();
    const prompt = input.prompt.trim();
    if (!name) throw new Error("自动化任务名称不能为空。");
    if (!prompt) throw new Error("巡检提示词不能为空。");
    if (input.projectId && (input.projectId === STANDALONE_SCOPE_ID || !this.runtimes.getProject(input.projectId))) {
      throw new Error(`找不到已授权的项目：${input.projectId}`);
    }
    if (input.mode && input.mode !== "read-only" && input.mode !== "isolated-worktree") {
      throw new Error("无人值守自动化永久禁止直接写入母项目目录，仅支持 read-only 或 isolated-worktree 模式。");
    }
    const mode: AutomationMode = input.mode === "isolated-worktree" ? "isolated-worktree" : "read-only";
    if (mode === "isolated-worktree" && !input.projectId) throw new Error("隔离 Worktree 需要选择项目。");
    const misfirePolicy: AutomationMisfirePolicy = input.misfirePolicy === "run-once" ? "run-once" : "skip";
    if (input.runAt === undefined) parseCronExpression(input.cron);
    else if (!Number.isFinite(input.runAt) || input.runAt <= Date.now()) throw new Error("请选择未来的执行时间。");
    const timezone = validateTimezone(input.timezone || "");
    const maxDurationSec = Math.max(30, Math.min(1800, Math.round(Number(input.maxDurationSec) || 300)));
    const maxSubagents = Math.max(0, Math.min(3, Math.round(Number(input.maxSubagents) || 0)));
    const maxCostUsd =
      typeof input.maxCostUsd === "number" && Number.isFinite(input.maxCostUsd) && input.maxCostUsd > 0
        ? Math.max(0.05, Math.min(50, input.maxCostUsd))
        : DEFAULT_MAX_COST_USD;

    const now = Date.now();
    const def: AutomationDefinition = {
      id: `auto-${crypto.randomBytes(6).toString("hex")}`,
      name,
      projectId: input.projectId,
      prompt,
      model: automationModel(input.model),
      thinkingLevel: automationThinkingLevel(input.thinkingLevel),
      cron: input.cron.trim(),
      ...(input.runAt !== undefined ? { runAt: input.runAt } : {}),
      timezone,
      mode,
      enabled: input.enabled !== false,
      misfirePolicy,
      maxDurationSec,
      maxSubagents,
      ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
      createdAt: now,
      updatedAt: now,
      lastEvaluatedAt: now
    };
    this.automations.set(def.id, def);
    this.notify();
    return def;
  }

  updateAutomation(
    id: string,
    patch: Partial<{
      name: string;
      projectId: string;
      prompt: string;
      model: unknown;
      thinkingLevel: unknown;
      cron: string;
      runAt: number | null;
      timezone: string;
      mode: string;
      enabled: boolean;
      misfirePolicy: string;
      maxDurationSec: number;
      maxSubagents: number;
      maxCostUsd: number | null;
    }>
  ): AutomationDefinition {
    const existing = this.automations.get(id);
    if (!existing) throw new Error(`找不到自动化任务：${id}`);

    const next = { ...existing };
    if (patch.model !== undefined) next.model = automationModel(patch.model);
    if (patch.thinkingLevel !== undefined) next.thinkingLevel = automationThinkingLevel(patch.thinkingLevel);
    if (patch.projectId !== undefined) {
      if (typeof patch.projectId !== "string" || patch.projectId === STANDALONE_SCOPE_ID ||
          (patch.projectId && !this.runtimes.getProject(patch.projectId))) {
        throw new Error("找不到已授权的项目。");
      }
      next.projectId = patch.projectId;
    }
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error("自动化任务名称不能为空。");
      next.name = trimmed;
    }
    if (patch.prompt !== undefined) {
      const trimmed = patch.prompt.trim();
      if (!trimmed) throw new Error("巡检提示词不能为空。");
      next.prompt = trimmed;
    }
    if (patch.runAt === null) delete next.runAt;
    else if (patch.runAt !== undefined) {
      if (patch.runAt !== existing.runAt && (!Number.isFinite(patch.runAt) || patch.runAt <= Date.now())) {
        throw new Error("请选择未来的执行时间。");
      }
      next.runAt = patch.runAt;
    }
    if (patch.cron !== undefined) next.cron = patch.cron.trim();
    if (next.runAt === undefined) parseCronExpression(next.cron);
    if (patch.timezone !== undefined) {
      next.timezone = validateTimezone(patch.timezone);
    }
    if (patch.mode !== undefined) {
      if (patch.mode !== "read-only" && patch.mode !== "isolated-worktree") {
        throw new Error("无人值守自动化永久禁止直接写入母项目目录，仅支持 read-only 或 isolated-worktree 模式。");
      }
      next.mode = patch.mode;
    }
    if (patch.misfirePolicy !== undefined) {
      next.misfirePolicy = patch.misfirePolicy === "run-once" ? "run-once" : "skip";
    }
    if (patch.enabled !== undefined) {
      next.enabled = Boolean(patch.enabled);
      if (next.enabled) next.lastEvaluatedAt = Date.now();
    }
    if (next.mode === "isolated-worktree" && !next.projectId) throw new Error("隔离 Worktree 需要选择项目。");
    if (next.enabled && !existing.enabled && next.runAt !== undefined && next.runAt <= Date.now()) {
      throw new Error("请选择未来的执行时间。");
    }
    if (patch.maxDurationSec !== undefined) {
      next.maxDurationSec = Math.max(30, Math.min(1800, Math.round(Number(patch.maxDurationSec) || 300)));
    }
    if (patch.maxSubagents !== undefined) {
      next.maxSubagents = Math.max(0, Math.min(3, Math.round(Number(patch.maxSubagents) || 0)));
    }
    if (patch.maxCostUsd === null) {
      delete next.maxCostUsd;
    } else if (typeof patch.maxCostUsd === "number" && Number.isFinite(patch.maxCostUsd) && patch.maxCostUsd > 0) {
      next.maxCostUsd = Math.min(50, patch.maxCostUsd);
    }
    next.updatedAt = Date.now();
    this.automations.set(id, next);
    this.notify();
    return next;
  }

  deleteAutomation(id: string): void {
    const existing = this.automations.get(id);
    if (!existing) throw new Error(`找不到自动化任务：${id}`);
    const isRunning = Array.from(this.activeRuns.values()).some((r) => r.automationId === id);
    if (isRunning) {
      throw new Error("该自动化任务正在运行中，请先取消运行后再删除。");
    }
    this.automations.delete(id);
    this.notify();
  }

  hasSlotExecuted(automationId: string, slotKey: string): boolean {
    return this.runs.some((r) => r.automationId === automationId && r.scheduleSlot === slotKey);
  }

  /**
   * Evaluates which scheduled slots are due at `nowMs`, enforcing per-slot deduplication
   * and host-sleep misfire coalescing (`skip` vs at-most-one `run-once`).
   */
  evaluateTick(nowMs: number, dryRun = false): Array<{ automationId: string; scheduleSlot: string }> {
    if (!dryRun && this.canStartRun?.() === false) return [];
    const due: Array<{ automationId: string; scheduleSlot: string }> = [];
    const currentMinuteMs = Math.floor(nowMs / 60_000) * 60_000;
    let mutated = false;

    for (const def of this.automations.values()) {
      if (!def.enabled) continue;
      if (def.runAt !== undefined) {
        const scheduleSlot = `once:${def.runAt}`;
        if (nowMs >= def.runAt && !this.hasSlotExecuted(def.id, scheduleSlot)) {
          due.push({ automationId: def.id, scheduleSlot });
          if (!dryRun) void this.triggerRun(def.id, "scheduled", scheduleSlot).catch(() => {});
        }
        continue;
      }
      let spec: ParsedCronSpec;
      try {
        spec = parseCronExpression(def.cron);
      } catch {
        continue;
      }

      const prevEval = def.lastEvaluatedAt ?? currentMinuteMs - 60_000;
      const startMinuteMs = Math.max(
        Math.floor(prevEval / 60_000) * 60_000 + 60_000,
        currentMinuteMs - MAX_CATCHUP_WINDOW_MS
      );

      let chosenSlot: string | null = null;
      if (def.misfirePolicy === "skip") {
        // Only evaluate the current minute (never fire stale slots after host sleep)
        const parts = getLocalMinuteParts(currentMinuteMs, def.timezone);
        if (cronMatchesParts(spec, parts)) {
          chosenSlot = parts.slotKey;
        }
      } else {
        // `run-once`: coalesce any missed window into AT MOST ONE execution for the most recent matching slot
        for (let ts = currentMinuteMs; ts >= startMinuteMs; ts -= 60_000) {
          const parts = getLocalMinuteParts(ts, def.timezone);
          if (cronMatchesParts(spec, parts)) {
            chosenSlot = parts.slotKey;
            break;
          }
        }
      }

      const pendingSlot = chosenSlot && !this.hasSlotExecuted(def.id, chosenSlot) ? chosenSlot : null;
      const atCapacity = !dryRun && pendingSlot !== null && this.runCapacityError(def.id) !== undefined;
      // Keep the catch-up cursor on saturation, including the fallback for legacy records
      // so it cannot slide past the pending slot on the next tick.
      const nextCursor = atCapacity && def.misfirePolicy === "run-once" ? prevEval : currentMinuteMs;
      if (!dryRun && def.lastEvaluatedAt !== nextCursor) {
        def.lastEvaluatedAt = nextCursor;
        mutated = true;
      }

      if (pendingSlot) {
        due.push({ automationId: def.id, scheduleSlot: pendingSlot });
        if (!dryRun && !atCapacity) {
          void this.triggerRun(def.id, "scheduled", pendingSlot).catch(() => {});
        }
      }
    }

    if (mutated && !dryRun) {
      this.persist();
    }
    return due;
  }

  cancelRun(runId: string): boolean {
    const handle = this.activeRuns.get(runId);
    if (!handle) return false;
    handle.cancel("cancelled", "用户已手动取消巡检任务。");
    return true;
  }

  private runCapacityError(automationId: string): string | undefined {
    if (Array.from(this.activeRuns.values()).some((run) => run.automationId === automationId)) {
      return "该自动化任务已有正在运行的实例，请等待完成或先取消。";
    }
    if (this.activeRuns.size >= MAX_CONCURRENT_RUNS) {
      return `后台并发巡检已达上限（${MAX_CONCURRENT_RUNS}），请稍后重试。`;
    }
    return undefined;
  }

  async triggerRun(
    automationId: string,
    trigger: "scheduled" | "manual",
    scheduleSlot?: string
  ): Promise<AutomationRunRecord> {
    if (this.stopped || this.canStartRun?.() === false) throw new Error("后台服务正在重启，请稍后重试。");
    const def = this.automations.get(automationId);
    if (!def) throw new Error(`找不到自动化任务：${automationId}`);
    if (scheduleSlot && this.hasSlotExecuted(automationId, scheduleSlot)) {
      throw new Error(`该调度槽位（${scheduleSlot}）已执行过，已自动去重跳过。`);
    }
    const capacityError = this.runCapacityError(automationId);
    if (capacityError) throw new Error(capacityError);

    const projectRec = this.runtimes.getProject(def.projectId);
    const folderRec = this.runtimes.getProjectFolder(def.projectId);
    const unavailableProject = def.projectId && (!projectRec || !folderRec)
      ? `自动化关联的项目或主目录不可用：${def.projectId}`
      : def.mode === "isolated-worktree" && !folderRec ? "隔离 Worktree 需要选择项目。" : undefined;

    const runId = `run-${crypto.randomBytes(6).toString("hex")}`;
    const startedAt = Date.now();
    const record: AutomationRunRecord = {
      runId,
      automationId: def.id,
      automationName: def.name,
      projectId: def.projectId,
      mode: def.mode,
      trigger,
      ...(scheduleSlot ? { scheduleSlot } : {}),
      status: "running",
      startedAt,
      deniedDialogsCount: 0
    };

    let privateCwd: string | undefined;
    try {
      if (unavailableProject) throw new Error(unavailableProject);
      if (!def.projectId) privateCwd = realpathSync(mkdtempSync(join(tmpdir(), "pi-studio-task-")));
    } catch (error) {
      record.status = "failed";
      record.endedAt = Date.now();
      record.errorMessage = error instanceof Error ? error.message : String(error);
    }
    this.runs.unshift(record);
    if (this.runs.length > MAX_STORED_RUNS) {
      this.runs = this.runs.slice(0, MAX_STORED_RUNS);
    }
    def.lastRunAt = startedAt;
    def.lastRunStatus = record.status;
    if (trigger === "scheduled" && def.runAt !== undefined) def.enabled = false;
    if (record.status === "failed") {
      this.notify();
      return record;
    }

    let terminalOverride: { status: "cancelled" | "timed_out" | "budget_exceeded"; reason: string } | null = null;
    const getOverride = () => terminalOverride;
    let finishWait: (() => void) | null = null;

    // Reserve concurrency slot synchronously BEFORE any await (eliminates race during worktree creation / startup)
    const handle: ActiveRunHandle = {
      runId,
      automationId: def.id,
      automationName: def.name,
      projectId: def.projectId,
      startedAt,
      rpc: null,
      cancel: (status, reason) => {
        if (terminalOverride) return;
        terminalOverride = { status, reason };
        if (handle.rpc?.pid) {
          killPidTree(handle.rpc.pid, { killGroup: process.platform !== "win32" });
        }
        finishWait?.();
      }
    };
    this.activeRuns.set(runId, handle);
    this.notify();

    let runCwd = privateCwd ?? folderRec!.folder.path;
    let authorizedRoots = privateCwd ? [privateCwd] : projectRec!.project.folders.map((f) => f.path);

    if (def.mode === "isolated-worktree") {
      // Create a fresh isolated Git worktree and NEVER execute `.pi/worktree-setup.sh`!
      try {
        const created = await createIsolatedWorktree({
          store: this.runtimes.worktreeStore,
          worktreesBaseDir: this.runtimes.worktreesBaseDir,
          projectId: def.projectId,
          sourceFolderId: folderRec!.folder.folderId,
          sourceFolderPath: folderRec!.folder.path,
          taskLabel: `auto-${def.name.slice(0, 24)}`
        });
        runCwd = created.worktree.worktreePath;
        authorizedRoots = [created.worktree.worktreePath];
        record.worktreeId = created.worktree.worktreeId;
        record.worktreeBranch = created.worktree.branchName;
      } catch (err) {
        const ov = getOverride();
        record.status = ov ? ov.status : "failed";
        record.endedAt = Date.now();
        record.errorMessage = ov
          ? ov.reason
          : `创建隔离 Worktree 失败（已拒绝在母目录执行写入）：${err instanceof Error ? err.message : String(err)}`;
        def.lastRunStatus = record.status;
        this.activeRuns.delete(runId);
        this.notify();
        return record;
      }
    }

    const cancelledBeforeRpc = getOverride();
    if (cancelledBeforeRpc) {
      if (privateCwd) rmSync(privateCwd, { recursive: true, force: true });
      record.status = cancelledBeforeRpc.status;
      record.endedAt = Date.now();
      record.errorMessage = cancelledBeforeRpc.reason;
      def.lastRunStatus = record.status;
      this.activeRuns.delete(runId);
      this.notify();
      return record;
    }

    const extraEnv: Record<string, string> = {
      PI_STUDIO_AUTHORIZED_ROOTS: JSON.stringify(authorizedRoots),
      PI_STUDIO_DISABLE_COMPUTER_CONTROL: "1",
      PI_STUDIO_MAX_SUBAGENTS: String(def.maxSubagents)
    };
    const extraArgs = ["--no-session", "--extension", permissionGuardExtension];
    if (def.mode === "read-only") {
      extraEnv.PI_STUDIO_FORCE_READ_ONLY = "1";
      extraArgs.push("--tools", "read,grep,find,ls");
    } else {
      extraEnv.PI_STUDIO_INITIAL_PERMISSION_MODE = "ask-risky";
    }

    const rpc = new PiRpcProcess({
      piBin: this.runtimes.options.piBin,
      cwd: runCwd,
      agentDir: this.runtimes.options.agentDirOverride,
      offline: this.runtimes.options.offline,
      approveMode: "no-approve",
      detached: process.platform !== "win32",
      extraEnv,
      extraArgs,
      ephemeralUsageSource: "automation",
      ephemeralRunId: record.runId
    });
    handle.rpc = rpc;

    // Launch execution asynchronously in background so HTTP trigger returns immediately
    void this.executeRunBackground(def, record, rpc, handle, () => terminalOverride, (fn) => {
      finishWait = fn;
    }).finally(() => {
      if (privateCwd) rmSync(privateCwd, { recursive: true, force: true });
    }).catch(() => {});

    return record;
  }

  private async executeRunBackground(
    def: AutomationDefinition,
    record: AutomationRunRecord,
    rpc: PiRpcProcess,
    handle: ActiveRunHandle,
    getOverride: () => { status: "cancelled" | "timed_out" | "budget_exceeded"; reason: string } | null,
    setFinishWait: (fn: () => void) => void
  ): Promise<void> {
    const durationTimer = setTimeout(() => {
      handle.cancel("timed_out", `巡检超过硬上限时间（${def.maxDurationSec}s），已强制终止整个进程组。`);
    }, def.maxDurationSec * 1000);
    durationTimer.unref?.();

    const enforceCostCap = (total: number | undefined): boolean => {
      if (typeof total !== "number" || !Number.isFinite(total)) return false;
      record.costUsd = Math.max(record.costUsd ?? 0, total);
      if (def.maxCostUsd !== undefined && record.costUsd > def.maxCostUsd) {
        handle.cancel(
          "budget_exceeded",
          `巡检费用（$${record.costUsd.toFixed(4)}）超出上限（$${def.maxCostUsd.toFixed(2)}），已终止。`
        );
        return true;
      }
      return false;
    };

    let finalStatus: AutomationRunStatus = "failed";
    let finalError: string | undefined;
    let finalReport: string | undefined;

    try {
      // Deterministic unattended auto-deny on EVERY interactive dialog request
      rpc.on("extension_ui_request", (req) => {
        if (req.id && (req.method === "select" || req.method === "confirm" || req.method === "input" || req.method === "editor")) {
          record.deniedDialogsCount += 1;
          rpc.sendExtensionUIResponse({
            type: "extension_ui_response",
            id: req.id,
            cancelled: true
          });
        }
      });

      await rpc.start();
      if (getOverride()) {
        if (rpc.pid) killPidTree(rpc.pid, { killGroup: process.platform !== "win32" });
        const ov = getOverride()!;
        finalStatus = ov.status;
        finalError = ov.reason;
        return;
      }

      const selectedModel = automationModel(def.model);
      if (selectedModel) {
        await rpc.sendCommand({ type: "set_model", provider: selectedModel.provider, modelId: selectedModel.id }, 8000)
          .catch(() => { throw new Error(`无法使用任务所选模型：${selectedModel.provider}/${selectedModel.id}`); });
      }
      const level = automationThinkingLevel(def.thinkingLevel);
      if (level !== undefined) {
        const available = await rpc.sendCommand<{ levels?: ThinkingLevel[] }>({ type: "get_available_thinking_levels" }, 8000);
        if (!available?.levels?.includes(level)) throw new Error("当前任务模型不支持所选思考强度。");
        await rpc.sendCommand({ type: "set_thinking_level", level }, 8000);
      }
      const state = await rpc.sendCommand<{ model?: { provider?: string; id?: string; api?: string }; thinkingLevel?: ThinkingLevel }>({ type: "get_state" }, 8000);
      const actualModel = state?.model;
      if (!actualModel?.provider || !actualModel.id) throw new Error("没有可用于定时任务的模型。");
      if (selectedModel && (actualModel.provider !== selectedModel.provider || actualModel.id !== selectedModel.id)) {
        throw new Error(`无法使用任务所选模型：${selectedModel.provider}/${selectedModel.id}`);
      }
      record.provider = actualModel.provider;
      record.modelId = actualModel.id;
      record.thinkingLevel = automationThinkingLevel(state.thinkingLevel);

      // ACP providers can execute outside Pi's tool_call guard.
      if (!supportsPiToolGuard(actualModel.provider, actualModel.api)) {
        throw new Error(
          `当前任务模型供应商（${actualModel.provider}）不支持无人值守的工具权限，请编辑任务并选择其他模型。`
        );
      }
      if (level !== undefined && level !== record.thinkingLevel) throw new Error("当前任务模型不支持所选思考强度。");

      if (getOverride()) {
        const ov = getOverride()!;
        finalStatus = ov.status;
        finalError = ov.reason;
        return;
      }

      await this.runtimes.execution?.prepareAuxiliary(rpc, def.prompt, actualModel.provider + "/" + actualModel.id);
      let cumulativeTurnCost = 0;
      const settled = new Promise<void>((resolveDone, rejectDone) => {
        const onEvent = (evt: Record<string, unknown>) => {
          if (evt.type === "turn_end" && def.maxCostUsd !== undefined) {
            const msg = evt.message as { usage?: { cost?: { total?: number } } } | undefined;
            const turnCost = msg?.usage?.cost?.total;
            if (typeof turnCost === "number" && Number.isFinite(turnCost)) {
              cumulativeTurnCost += turnCost;
              if (enforceCostCap(cumulativeTurnCost)) {
                cleanup();
                resolveDone();
                return;
              }
            }
            void rpc
              .sendCommand<{ cost?: unknown }>({ type: "get_session_stats" }, 4000)
              .then((stats) => {
                if (enforceCostCap(sessionCostUsd(stats?.cost))) {
                  cleanup();
                  resolveDone();
                }
              })
              .catch(() => {});
          }
          if (evt.type === "agent_end") {
            cleanup();
            resolveDone();
          }
        };
        const onExit = () => {
          cleanup();
          if (getOverride()) resolveDone();
          else rejectDone(new Error("Pi 巡检子进程提前退出。"));
        };
        const cleanup = () => {
          rpc.off("event", onEvent);
          rpc.off("exit", onExit);
        };
        setFinishWait(() => {
          cleanup();
          resolveDone();
        });
        if (getOverride()) {
          resolveDone();
          return;
        }
        rpc.on("event", onEvent);
        rpc.on("exit", onExit);
      });

      const unattendedHeader =
        def.mode === "read-only"
          ? "[Pi Studio Scheduled Task] Use the task instructions below. File access is read-only. Give the user the requested result in Markdown."
          : "[Pi Studio Unattended Isolated Worktree Task] You are running inside an isolated Git worktree copy. Unattended approval prompts are automatically denied. Output a concise Markdown summary of findings and changes.";

      if (!getOverride()) {
        await rpc.sendCommand({ type: "prompt", message: `${unattendedHeader}\n\n${def.prompt}` }, 15_000);
        await settled;
      }

      const override = getOverride();
      if (override) {
        finalStatus = override.status;
        finalError = override.reason;
      } else {
        const [msgRes, statsRes] = await Promise.allSettled([
          rpc.sendCommand<{ messages?: Array<Record<string, unknown>> }>({ type: "get_messages" }, 8000),
          rpc.sendCommand<{ cost?: unknown }>({ type: "get_session_stats" }, 5000)
        ]);
        if (statsRes.status === "fulfilled" && enforceCostCap(sessionCostUsd(statsRes.value?.cost))) {
          throw new Error("预算已用尽");
        }
        if (msgRes.status === "rejected") throw msgRes.reason;
        const messages = msgRes.value?.messages ?? [];
        const lastAssistant = [...messages].reverse().find((message) => message?.role === "assistant");
        if (lastAssistant?.stopReason === "error" || lastAssistant?.stopReason === "aborted") {
          const reason = typeof lastAssistant.errorMessage === "string" && lastAssistant.errorMessage
            ? lastAssistant.errorMessage
            : "模型未能完成定时任务。";
          throw new Error(sanitizeTextAttachment(reason).sanitized);
        }
        const rawReport = extractLastAssistantReport(messages);
        const sanitized = sanitizeTextAttachment(rawReport || "（任务已完成，未产生正文输出）");
        finalReport = sanitized.sanitized.slice(0, MAX_REPORT_CHARS);
        finalStatus = "completed";
      }
    } catch (err) {
      const override = getOverride();
      if (override) {
        finalStatus = override.status;
        finalError = override.reason;
      } else {
        finalStatus = "failed";
        finalError = err instanceof Error ? err.message : String(err);
      }
    } finally {
      clearTimeout(durationTimer);
      if (rpc.pid) {
        killPidTree(rpc.pid, { killGroup: process.platform !== "win32" });
      }
      await rpc.shutdown(1000).catch(() => {});
      // Commit terminal status, report, and activeRuns removal atomically AFTER child shutdown
      if (finalReport !== undefined) record.reportMarkdown = finalReport;
      if (finalError !== undefined) record.errorMessage = finalError;
      record.status = finalStatus;
      record.endedAt = Date.now();
      const latestDef = this.automations.get(def.id);
      if (latestDef) {
        latestDef.lastRunStatus = record.status;
      }
      this.activeRuns.delete(record.runId);
      this.notify();
    }
  }
}
