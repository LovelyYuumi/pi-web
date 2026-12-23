import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_EXECUTION, STRATEGIES, hasPrice, type ExecutionSettings, type ExecutionView, type TaskUsage } from "../shared/execution.js";
import { sanitizeModelInfo } from "../shared/types.js";
import type { PiRpcProcess } from "../pi/rpc-process.js";
import type { RawPiModel, SafeModelInfo, ProviderQuotasPayload, UsageInfo } from "../shared/types.js";
import { modelKey } from "../shared/model-scope.js";
import { writeAtomicSecure } from "./state-files.js";

export function endpointStamp(m: RawPiModel & { baseUrl?: string }) {
  // This digest is server-only. The browser gets no raw endpoint or credential data.
  return createHash("sha256").update(JSON.stringify([m.provider, m.id, m.api, m.baseUrl])).digest("hex");
}

interface Day {
  date: string;
  spent: number;
  unknown: number;
}

interface PolicyState {
  settings: ExecutionSettings;
  revision: number;
  endpoints: Record<string, string>;
  day: Day;
}

function today(): string {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join("-");
}

function limit(input: unknown) {
  if (input === null) return null;
  if (typeof input !== "number" || !Number.isFinite(input) || input <= 0 || input > 1_000_000) {
    throw new Error("预算必须为正数，留空表示不设限。");
  }
  return input;
}

function cleanSettings(raw: ExecutionSettings) {
  if (!STRATEGIES.includes(raw?.mode) || !Array.isArray(raw.pool) || raw.pool.length > 128 ||
      raw.pool.some(v => typeof v !== "string" || !v.includes("/") || v.length > 512)
      || (raw.reuseFileReads !== undefined && typeof raw.reuseFileReads !== "boolean")
      || (raw.foldToolLogs !== undefined && typeof raw.foldToolLogs !== "boolean")
      || (raw.enableCodemode !== undefined && typeof raw.enableCodemode !== "boolean")
      || typeof raw.allowPaid !== "boolean" || typeof raw.localTitles !== "boolean") {
    throw new Error("执行策略无效。");
  }
  return {
    mode: raw.mode, pool: [...new Set(raw.pool)], taskUsd: limit(raw.taskUsd), dailyUsd: limit(raw.dailyUsd),
    allowPaid: raw.allowPaid, localTitles: raw.localTitles, foldToolLogs: raw.foldToolLogs ?? true,
    reuseFileReads: raw.reuseFileReads ?? true, enableCodemode: raw.enableCodemode ?? true
  };
}

export interface CacheHint {
  endpoint: string;
  observedAt: number;
  read: number;
  rate: number;
}

export interface RouteRequest {
  cache?: CacheHint;
  models: SafeModelInfo[];
  endpoints: Map<string, string>;
  current?: SafeModelInfo;
  lock?: string;
  text: string;
  images: number;
  context: number;
  complex: boolean;
}

export interface Route {
  cacheDecision?: TaskUsage["cacheDecision"];
  priorCacheRate?: number;
  codexFast?: boolean;
  model: SafeModelInfo;
  strategy: ExecutionSettings["mode"];
  reason: TaskUsage["reason"];
  estimate?: number;
  subscription: boolean;
  revision: number;
}

export type CostDecision = "unknown" | "budget" | "paid";
export interface Allocation {
  codexFast?: boolean;
  id: string;
  task: TaskUsage;
  model: SafeModelInfo;
  revision: number;
  exception?: CostDecision;
  remaining: number;
  observed: boolean;
  subscription: boolean;
}

function estimate(model: SafeModelInfo, input: number, complex: boolean) {
  if (!model.cost || !hasPrice(model.cost)) return undefined;
  const output = Math.min(model.maxTokens || 4096, complex ? 4096 : 1024);
  return (input * Math.max(model.cost.input, model.cost.cacheWrite, model.cost.cacheRead) + output * model.cost.output) / 1e6;
}

/** One coordinator per daemon. Reservations are synchronous across sessions and tabs. */
export class ExecutionPolicy {
  private readonly path?: string;
  private readonly receiptPath?: string;
  private state: PolicyState;
  private unavailable = false;
  private readonly active = new Map<string, Allocation>();
  private readonly receipts = new Map<string, TaskUsage>();
  private readonly samples = new Map<string, { count: number; latency: number }>();
  private quotas?: ProviderQuotasPayload;

  constructor(dir?: string) {
    this.path = dir ? join(dir, "execution-policy.json") : undefined;
    this.receiptPath = dir ? join(dir, "task-usage.json") : undefined;
    if (this.receiptPath && existsSync(this.receiptPath)) {
      try {
        const stored: [string, TaskUsage][] = JSON.parse(readFileSync(this.receiptPath, "utf8"));
        for (const [key, usage] of stored.slice(-500)) {
          if (typeof usage?.model === "string" && Number.isFinite(usage.estimatedUsd)) this.receipts.set(key, usage);
        }
      } catch { /* Optional display cache, never used as the budget authority. */ }
    }
    this.state = { revision: 0, settings: { ...DEFAULT_EXECUTION, pool: [] }, endpoints: {},
      day: { date: today(), spent: 0, unknown: 0 } };
    if (this.path && existsSync(this.path)) {
      try {
        const saved = JSON.parse(readFileSync(this.path, "utf8")) as PolicyState;
        if (!Number.isSafeInteger(saved.revision) || !Number.isFinite(saved.day.spent) ||
          !Number.isSafeInteger(saved.day.unknown) || !saved.endpoints) throw new Error();
        this.state = { ...saved, settings: cleanSettings(saved.settings) };
      } catch {
        this.unavailable = true;
      }
    }
  }

  receipt(sessionId: string, entryId: string, usage?: TaskUsage) {
    if (!sessionId || !entryId || (!usage && !this.receipts.size)) return;
    const key = createHash("sha256").update(JSON.stringify([sessionId, entryId])).digest("hex");
    if (usage && !this.receipts.has(key)) {
      this.receipts.set(key, { ...usage });
      if (this.receipts.size > 500) this.receipts.delete(this.receipts.keys().next().value!);
      if (this.receiptPath) {
        try { writeAtomicSecure(this.receiptPath, JSON.stringify([...this.receipts]) + "\n"); }
        catch { /* The original session remains authoritative. */ }
      }
    }
    return this.receipts.get(key);
  }

  private save(state: PolicyState) {
    if (this.path) writeAtomicSecure(this.path, JSON.stringify(state) + "\n");
    this.state = state;
  }

  private day() {
    if (this.state.day.date !== today()) this.state.day = { date: today(), spent: 0, unknown: 0 };
    return this.state.day;
  }

  get settings() { return this.state.settings; }
  get enabled() { return this.settings.pool.length > 0 || this.unavailable; }

  view(lock?: string, last?: TaskUsage): ExecutionView {
    const day = this.day();
    let reservedUsd = 0;
    for (const a of this.active.values()) reservedUsd += a.remaining;
    return { ...this.settings, revision: this.state.revision, locked: lock ?? null,
      spentUsd: day.spent, reservedUsd, unknown: day.unknown, last };
  }

  update(input: ExecutionView, models: SafeModelInfo[], endpoints: Map<string, string>) {
    if (input.revision !== this.state.revision) throw new Error("执行策略已更新，请重新打开。");
    const settings = cleanSettings(input);
    const known = new Set(models.filter(m => m.supportsPiToolGuard).map(modelKey));
    if (settings.pool.some(k => !known.has(k) || !endpoints.has(k))) throw new Error("模型不可用或不支持安全调度。");
    if (input.locked !== null && !settings.pool.includes(input.locked)) throw new Error("锁定的模型必须在授权池内。");
    this.save({ settings, revision: this.state.revision + 1, day: this.day(),
      endpoints: Object.fromEntries(settings.pool.map(key => [key, endpoints.get(key)!])) });
    this.unavailable = false;
  }

  private invalidatedAt = 0;

  observeQuotas(quotas?: ProviderQuotasPayload) {
    if (!quotas) this.invalidatedAt = Date.now();
    this.quotas = quotas;
  }

  private quota(provider: string) {
    // Additive credits, CLI fallback accounts and monetary balances are not subscription windows.
    if (this.quotas?.offline || !["openai-codex", "kimi-coding", "zai", "minimax", "minimax-cn"].includes(provider)) return;
    const entry = this.quotas?.live.find(q => q.providerId === provider);
    if (!entry || entry.stale || entry.status !== "ok" || entry.note || !entry.fetchedAt ||
      entry.fetchedAt <= this.invalidatedAt || Date.now() - entry.fetchedAt > 120_000 || entry.authType === "codex_cli" || !entry.windows.length) return;
    const windows = entry.windows.filter(w => w.remainingPercent !== undefined && (!w.resetAt || Date.parse(w.resetAt) > Date.now()));
    if (windows.length !== entry.windows.length) return;
    return Math.min(...windows.map(w => w.remainingPercent!));
  }

  route(request: RouteRequest): Route {
    if (this.unavailable) throw new Error("执行策略读取失败，自动调用已暂停，请重新保存策略。");
    const { current, images, text, complex, lock } = request;
    const { mode, pool } = this.settings;
    const size = Math.max(0, request.context) + Math.ceil(text.length / 2) + 1000 + images * 1500;
    // A short-lived ranking hint, not a provider TTL. Never discount the budget reservation.
    const hint = request.cache;
    const age = hint ? Date.now() - hint.observedAt : Infinity;
    const reusable = hint && hint.rate > 0 && hint.rate <= 1 && Number.isSafeInteger(hint.read) && hint.read > 0 && age >= 0 && age < 300_000 &&
      current && request.endpoints.get(modelKey(current)) === hint.endpoint && !images
      ? Math.floor(Math.min(hint.read, Math.max(0,request.context) * hint.rate) * 0.8 * (1 - age/300_000)) : 0;
    const candidates = request.models.flatMap(m => {
      const key = modelKey(m);
      if (!pool.includes(key) || (lock && lock !== key) || !m.supportsPiToolGuard ||
        request.endpoints.get(key) !== this.state.endpoints[key] || (images && !m.input.includes("image")) ||
        (m.contextWindow > 0 && m.contextWindow < size + 1024)) return [];
      const left = this.quota(m.provider);
      if (left === 0) return [];
      const subscription = left !== undefined && left > 0;
      const usd = subscription ? 0 : estimate(m, size, complex);
      const sample = this.samples.get(this.state.endpoints[key]);
      const warm = reusable && current && modelKey(current) === key;
      // Replace the same cold unit price used by estimate() for the reusable
      // portion only. A cache write premium is not due on a cache hit.
      const discount = warm && !subscription && usd !== undefined && m.cost
        ? reusable * Math.max(0, Math.max(m.cost.input, m.cost.cacheWrite) - m.cost.cacheRead) / 1e6 : 0;
      return [{ key, m, subscription, usd, discount, speed: sample && sample.count >= 2 ? sample.latency : undefined,
        current: !!current && modelKey(current) === key }];
    });
    if (!candidates.length) throw new Error(lock ? "锁定模型不可用，请检查授权或解除锁定。" : "授权池没有可用模型，请检查额度、权限与上下文。");
    // Prefer a compatible model within the current budget before prompting for an exception.
    const { taskUsd, dailyUsd } = this.settings;
    const { spentUsd, reservedUsd } = this.view();
    const available = Math.min(taskUsd ?? Infinity, (dailyUsd ?? Infinity) - spentUsd - reservedUsd);
    const fits = (c: typeof candidates[number]) => c.subscription || (c.usd !== undefined && c.usd <= available);
    const measured = candidates.filter(c => c.usd !== undefined).every(c => c.speed !== undefined);
    candidates.sort((a, b) => {
      const price = ((a.usd ?? Infinity) - a.discount) - ((b.usd ?? Infinity) - b.discount);
      const preferCurrent = Number(b.current) - Number(a.current);
      const capability = complex ? Number(b.m.reasoning) - Number(a.m.reasoning) : 0;
      const first = Number(fits(b)) - Number(fits(a)) || Number(a.usd === undefined) - Number(b.usd === undefined) ||
        Number(b.subscription) - Number(a.subscription) || capability;
      if (first) return first;
      if (mode === "economy") return price || preferCurrent;
      if (mode === "speed" && measured && a.speed !== undefined && b.speed !== undefined) {
        return a.speed - b.speed || preferCurrent;
      }
      if (mode === "balanced" && !complex && !request.context && text.length < 180) return price || preferCurrent;
      return preferCurrent || price;
    });
    let best = candidates[0];
    const here = candidates.find(candidate => candidate.current);
    // Balanced keeps continuity unless a comparable cold alternative is substantially cheaper.
    if (mode === "balanced" && best.current && !lock && !complex && reusable &&
        !best.subscription && best.usd !== undefined && fits(best)) {
      const ceiling = (best.usd-best.discount)*0.7;
      for (const candidate of candidates) {
        if (candidate.current || candidate.subscription || candidate.usd === undefined ||
            !fits(candidate) || candidate.m.reasoning !== here?.m.reasoning) continue;
        if (candidate.usd <= ceiling && candidate.usd < best.usd!) best = candidate;
      }
    }
    // Keep a cheaper warm route for marginal latency gains only. Never override eligibility.
    if (mode === "speed" && !best.current && here?.discount && here.usd !== undefined && best.usd !== undefined &&
        fits(here) && !best.subscription && (!complex || here.m.reasoning === best.m.reasoning) &&
        best.speed !== undefined && here.speed !== undefined && best.speed >= here.speed * 0.85 &&
        here.usd - here.discount < best.usd) best = here;
    const cacheDecision = !lock && reusable && candidates.length > 1
      ? !best.current ? "switch" : best.discount > 0 ? "reuse" : undefined : undefined;
    return { model: best.m, strategy: mode, revision: this.state.revision,
      estimate: best.usd, subscription: best.subscription, cacheDecision, priorCacheRate: reusable ? hint?.rate : undefined,
      reason: lock ? "locked" : best.current ? "current" : complex ? "capability" :
        mode === "speed" && measured && best.speed !== undefined ? "speed" : best.subscription ? "pool" : "economy" };
  }

  decision(route: Route, task?: TaskUsage): CostDecision | undefined {
    if (!this.valid(route) || this.quota(route.model.provider) === 0 ||
      (route.subscription && this.quota(route.model.provider) === undefined)) {
      throw new Error("模型授权已更改，请重试。");
    }
    if (route.subscription) return;
    if (route.estimate === undefined) return "unknown";
    const { dailyUsd, taskUsd, allowPaid } = this.settings;
    const view = this.view();
    let pending = 0;
    if (task) for (const a of this.active.values()) if (a.task === task) pending += a.remaining;
    if ((taskUsd !== null && pending + (task?.estimatedUsd ?? 0) + route.estimate > taskUsd) ||
      (dailyUsd !== null && view.spentUsd + view.reservedUsd + route.estimate > dailyUsd)) return "budget";
    if (!allowPaid) return "paid";
  }

  valid(route: Pick<Route, "revision">) {
    return !this.unavailable && this.state.revision === route.revision;
  }

  reserve(route: Route, approved?: CostDecision, parent?: Allocation): Allocation {
    const decision = this.decision(route, parent?.task);
    if (decision && decision !== approved) throw new Error("费用或授权发生变化，尚未发起调用。");
    const task = parent?.task ?? { model: modelKey(route.model), strategy: route.strategy, reason: route.reason, cacheDecision: route.cacheDecision,
      priorCacheRate: route.priorCacheRate,
      subscription: route.subscription, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      estimatedUsd: 0, unknown: 0, children: 0 };
    const a: Allocation = { id: randomUUID(), task, model: route.model, revision: route.revision,
      subscription: route.subscription, codexFast: route.codexFast, exception: approved, remaining: route.estimate ?? 0, observed: false };
    this.active.set(a.id, a);
    return a;
  }

  /** A response is evidence of consumption, never a guarantee of the invoice amount. */
  record(a: Allocation, usage?: Partial<UsageInfo>) {
    if (!this.active.has(a.id)) return;
    const task = a.task;
    const day = this.day();
    const amount = (n: unknown) => typeof n === "number" && n >= 0 && Number.isFinite(n) ? n : 0;
    task.calls++;
    a.observed = true;
    for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) task[k] += amount(usage?.[k]);
    if (!a.subscription) {
      // A paid child makes the task a mixed-cost task, even if the parent used a plan.
      task.subscription = false;
      const cost = a.model.cost;
      const projected = cost && hasPrice(cost) && usage
        ? (amount(usage.input) * cost.input + amount(usage.output) * cost.output +
         amount(usage.cacheRead) * cost.cacheRead + amount(usage.cacheWrite) * cost.cacheWrite) / 1e6 : 0;
      // Keep the theoretical input comparison separate from metering and budget enforcement.
      if (!a.codexFast && cost && hasPrice(cost) && usage && task.children === 0 &&
          (task.calls === 1 || task.cacheDeltaUsd !== undefined) &&
          [usage.input,usage.cacheRead,usage.cacheWrite].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
        task.cacheDeltaUsd = (task.cacheDeltaUsd ?? 0) + (amount(usage.cacheRead) * (cost.input-cost.cacheRead)
          + amount(usage.cacheWrite) * (cost.input-cost.cacheWrite)) / 1e6;
      } else delete task.cacheDeltaUsd;
      const usd = a.codexFast ? 0 : amount(usage?.cost?.total) || projected;
      if (usd > 0) {
        task.estimatedUsd += usd;
        day.spent += usd;
        a.remaining = Math.max(0, a.remaining - usd);
      } else {
        day.unknown++;
        task.unknown++;
      }
      try { this.save(this.state); } catch { this.unavailable = true; }
    }
  }

  repairStopReason(allocation?: Allocation): string | undefined {
    if (!this.enabled) return allocation ? "authorization" : undefined;
    if (!allocation || !this.active.has(allocation.id) || !this.valid(allocation)) return "authorization";
    if (allocation.task.subscription) return;
    const {taskUsd,dailyUsd} = this.settings;
    if (taskUsd === null && dailyUsd === null) return;
    const daily = this.view();
    if (allocation.task.unknown || (dailyUsd !== null && daily.unknown)) return "unknown";
    if ((taskUsd !== null && allocation.task.estimatedUsd >= taskUsd) ||
        (dailyUsd !== null && daily.spentUsd >= dailyUsd)) return "budget";
  }

  /** Validate the real process, not the requested name. Unattended jobs cannot approve charges. */
  async prepareAuxiliary(rpc: PiRpcProcess, text: string, lock?: string, parent?: Allocation) {
    if (!this.enabled) {
      if (parent) throw new Error("任务的模型授权已撤销。");
      return;
    }
    if (parent && (!this.valid(parent) || !this.active.has(parent.id))) throw new Error("父任务已结束或授权发生变化。");
    const { models = [] } = await rpc.sendCommand<{ models: RawPiModel[] }>({type: "get_available_models"});
    const endpoints = new Map(models.map(m => [modelKey(m), endpointStamp(m)]));
    const route = this.route({
      models: models.map(sanitizeModelInfo).filter((m): m is SafeModelInfo => !!m),
      endpoints, text, images: 0, context: 0, complex: false, lock
    });
    if (this.decision(route, parent?.task) && !parent?.exception) throw new Error("后台任务需要费用授权，已暂停调用。");
    const {provider, id} = route.model;
    let { model } = await rpc.sendCommand<{ model?: RawPiModel }>({ type: "get_state" });
    if (!model || modelKey(model) !== modelKey(route.model)) {
      await rpc.sendCommand({ type: "set_model", provider, modelId: id });
      ({ model } = await rpc.sendCommand<{ model?: RawPiModel }>({ type: "get_state" }));
    }
    if (!model || endpointStamp(model) !== endpoints.get(modelKey(route.model)) || !this.valid(route)
        || (parent && !this.active.has(parent.id))) throw new Error("后台模型校验失败。");
    // An exception never transfers to another endpoint or a different charge type.
    const approval = !parent?.codexFast && parent?.task.model === modelKey(route.model) && parent?.exception !== "budget" ? parent?.exception : undefined;
    const allocation = this.reserve(route, approval, parent);
    if (parent) parent.task.children++;
    const onEvent = (event: Record<string, unknown>) => {
      const msg = event.message as {role?: string; usage?: UsageInfo};
      if (event.type === "message_end" && msg?.role === "assistant") this.record(allocation, msg.usage);
    };
    rpc.on("event", onEvent);
    rpc.once("exit", () => {
      rpc.off("event", onEvent);
      this.release(allocation);
    });
    return route;
  }

  release(a: Allocation, timing?: { llmDurationMs?: number; llmCallCount: number }) {
    if (!this.active.delete(a.id)) return;
    // Compare model responses only. Never substitute wall time (tools, approvals, retries).
    if (!timing?.llmDurationMs || timing.llmCallCount !== a.task.calls || !a.observed || a.task.children > 0) return;
    const elapsed = timing.llmDurationMs / timing.llmCallCount;
    if (!Number.isFinite(elapsed) || elapsed <= 0) return;
    if (!this.valid(a)) return;
    const key = this.state.endpoints[modelKey(a.model)];
    const previous = this.samples.get(key);
    this.samples.set(key, { count: (previous?.count ?? 0) + 1,
      latency: previous === undefined ? elapsed : 0.75 * previous.latency + 0.25 * elapsed });
  }
}
