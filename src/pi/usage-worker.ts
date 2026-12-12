import { parentPort, workerData } from "node:worker_threads";
import { LocalUsageAnalyticsScanner } from "./usage-analytics.js";
import { LocalPiUsageScanner } from "./local-usage.js";
import type { UsageAnalyticsRange } from "../shared/types.js";

const analytics = new LocalUsageAnalyticsScanner(workerData.agentDir);
const local = new LocalPiUsageScanner(workerData.agentDir);

parentPort!.on("message", (range: UsageAnalyticsRange | "local") => {
  try {
    const result = range === "local" ? local.scan() : analytics.query(range);
    parentPort!.postMessage({ range, result });
  } catch {
    parentPort!.postMessage({ range, failed: true });
  }
});
