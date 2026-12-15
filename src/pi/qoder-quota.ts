import { spawn } from "node:child_process";
import { findQoder } from "../../extensions/qoder/cli.mjs";
import type { ProviderQuotaWindow } from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.js";

interface QoderQuota {
  balanceText?: string;
  windows: ProviderQuotaWindow[];
}

const BUCKETS = [
  { key: "userQuota", label: "订阅额度", totalKey: "total" },
  { key: "addOnQuota", label: "个人资源包", totalKey: "total" },
  { key: "orgResourcePackage", label: "组织资源包", totalKey: "cap" }
] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function amount(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

const formatCredits = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function normalizeQoderQuota(value: unknown): QoderQuota | null {
  const data = record(value);
  if (!data) return null;

  const buckets = BUCKETS.flatMap(({ key, label, totalKey }) => {
    const bucket = record(data[key]);
    if (!bucket || bucket.available === false ||
        (typeof bucket.unit === "string" && !/^credits?$/i.test(bucket.unit))) {
      return [];
    }
    const limit = amount(bucket[totalKey]) ?? amount(bucket.total);
    // A zero organization cap is not evidence of an exhausted shared pool.
    const total = key === "orgResourcePackage" && limit === 0 ? undefined : limit;
    const used = amount(bucket.used);
    const remaining = amount(bucket.remaining) ??
      (total !== undefined && used !== undefined ? Math.max(0, total - used) : undefined);
    return total === undefined && used === undefined && remaining === undefined
      ? []
      : [{ key, label, total, used, remaining }];
  });
  if (!buckets.length) return null;

  // A free plan can report 0/0 while the account still has personal Credits.
  const allocated = buckets.filter(({ key, total, used, remaining }) =>
    key === "orgResourcePackage" || (total ?? 0) > 0 || (used ?? 0) > 0 || (remaining ?? 0) > 0
  );
  const shown = allocated.length ? allocated : buckets.slice(0, 1);
  const onlyRemaining = shown.length === 1 ? shown[0]?.remaining : undefined;
  const windows = shown.map(({ key, label, total, used, remaining }) => {
    const denominator = total === undefined ? "" : ` / ${formatCredits.format(total)}`;
    const detail = onlyRemaining !== undefined && used !== undefined
      ? `已用 ${formatCredits.format(used)}${denominator} Credits`
      : remaining !== undefined
        ? `剩余 ${formatCredits.format(remaining)}${denominator} Credits`
        : used !== undefined
          ? `已用 ${formatCredits.format(used)}${denominator} Credits`
          : `总额度 ${formatCredits.format(total!)} Credits`;
    const remainingPercent = total !== undefined && total > 0 && remaining !== undefined
      ? clampPercent((remaining / total) * 100)
      : undefined;
    const usedPercent = remainingPercent !== undefined ? clampPercent(100 - remainingPercent) : undefined;
    return {
      id: `qoder-${key}`,
      label,
      ...(remainingPercent !== undefined ? { remainingPercent } : {}),
      ...(usedPercent !== undefined ? { usedPercent } : {}),
      detail
    };
  });
  return {
    balanceText: onlyRemaining === undefined ? undefined : `剩余 ${formatCredits.format(onlyRemaining)} Credits`,
    windows
  };
}

/** Qoder SDK daemon protocol v2, using the same CLI and local sign-in as ACP.
 * Only send account-level control messages. Never open a session or send a prompt.
 */
export function readQoderQuota(agentDirOverride?: string): Promise<QoderQuota | null> {
  const cwd = resolveAgentDir(agentDirOverride);
  const command = findQoder(cwd);
  if (!command) return Promise.reject(new Error("未找到官方 Qoder CLI"));

  return new Promise((resolve, reject) => {
    const child = spawn(command.file, [...command.args, "--sdk"], {
      cwd,
      env: { ...process.env, QODER_AGENT_SDK_DAEMON: "1" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true
    });
    let initialized = false;
    let settled = false;

    const send = (requestId: string, request: Record<string, unknown>) => {
      if (child.stdin.writable) {
        child.stdin.write(serializeJsonLine({ type: "control_request", request_id: requestId, request }));
      }
    };

    const finish = (result: QoderQuota | null, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      detach();
      if (initialized) send("shutdown", { type: "daemon.shutdown" });
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        const kill = setTimeout(() => child.kill(), 500);
        kill.unref();
        child.once("close", () => clearTimeout(kill));
      }
      if (error) reject(new Error(error));
      else resolve(result);
    };

    const failed = () => finish(null, "暂无法读取 Qoder Credits");
    const deadline = setTimeout(failed, 10_000);
    const detach = attachJsonlLineReader(child.stdout, (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message?.type !== "control_response") return;
      const response = record(message.response);
      if (response?.request_id === "initialize") {
        if (response.subtype !== "success") {
          failed();
          return;
        }
        initialized = true;
        const capabilities = record(response.response)?.capabilities;
        if (!Array.isArray(capabilities) || !capabilities.includes("daemon_queries_v1")) {
          failed();
          return;
        }
        send("credits", { type: "daemon.get_usage_info" });
      } else if (response?.request_id === "credits") {
        if (response.subtype !== "success") {
          failed();
          return;
        }
        finish(normalizeQoderQuota(record(response.response)?.usage));
      }
    });
    child.once("error", failed);
    child.once("close", failed);
    child.stdin.on("error", failed);
    // Matches the handshake in the official Agent SDK. qodercli auth delegates
    // to the CLI's existing credential store without supplying a token.
    send("initialize", {
      type: "daemon.initialize",
      daemon_protocol_version: 2,
      sdk_version: "1.0.61",
      capabilities: ["multi_session_v2"],
      auth: { type: "qodercli" }
    });
  });
}
