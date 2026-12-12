import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import type { UsageAnalyticsRange, UsageAnalyticsPayload, ProviderLocalUsageSummary } from "../shared/types.js";
import { LocalUsageAnalyticsScanner } from "./usage-analytics.js";
import { LocalPiUsageScanner } from "./local-usage.js";

type Range = UsageAnalyticsRange | "local";
type LocalUsage = Map<string, ProviderLocalUsageSummary>;
type Result = LocalUsage | UsageAnalyticsPayload;
interface Pending {
  promise: Promise<Result>;
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
}

const entry = new URL("./usage-worker.js", import.meta.url);

/** Keep synchronous JSONL parsing off the RPC/WS event loop; share at most one scan per range. */
export class UsageQueries {
  private worker?: Worker;
  private idle?: NodeJS.Timeout;
  private closed = false;
  private pending = new Map<Range, Pending>();
  private direct?: { analytics: LocalUsageAnalyticsScanner; local: LocalPiUsageScanner };

  constructor(private readonly agentDir?: string) {}

  async local(): Promise<LocalUsage> { return await this.request("local") as LocalUsage; }
  async query(range: UsageAnalyticsRange): Promise<UsageAnalyticsPayload> {
    return await this.request(range) as UsageAnalyticsPayload;
  }

  private request(range: Range): Promise<Result> {
    if (this.closed) return Promise.reject(new Error("Usage service closed"));
    const existing = this.pending.get(range);
    if (existing) return existing.promise;
    // Source-mode tools can run without a compiled worker entry point.
    if (!existsSync(entry)) {
      this.direct ??= { analytics: new LocalUsageAnalyticsScanner(this.agentDir), local: new LocalPiUsageScanner(this.agentDir) };
      return Promise.resolve(range === "local" ? this.direct.local.scan() : this.direct.analytics.query(range));
    }
    clearTimeout(this.idle);
    const worker = this.worker ??= this.startWorker();
    let resolve!: Pending["resolve"];
    let reject!: Pending["reject"];
    const promise = new Promise<Result>((ok, fail) => { resolve = ok; reject = fail; });
    this.pending.set(range, {promise, resolve, reject});
    worker.postMessage(range);
    return promise;
  }

  private startWorker() {
    const worker = new Worker(entry, { workerData: {agentDir: this.agentDir} });
    worker.on("message", ({range, result, failed}: {range: Range; result: Result; failed?: boolean}) => {
      if (this.worker !== worker) return;
      const job = this.pending.get(range);
      this.pending.delete(range);
      if (failed) job?.reject(new Error("本地用量统计失败"));
      else job?.resolve(result);
      if (!this.pending.size) {
        this.idle = setTimeout(() => this.stop(worker), 120_000);
        this.idle.unref();
      }
    });
    worker.on("error", () => this.stop(worker));
    worker.on("exit", () => this.stop(worker));
    return worker;
  }

  private stop(worker: Worker) {
    if (this.worker !== worker) return;
    clearTimeout(this.idle);
    this.worker = undefined;
    for (const job of this.pending.values()) job.reject(new Error("用量统计进程已退出"));
    this.pending.clear();
    void worker.terminate();
  }

  close() {
    this.closed = true;
    if (this.worker) this.stop(this.worker);
  }
}
