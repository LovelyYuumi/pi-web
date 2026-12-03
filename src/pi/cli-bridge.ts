import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { resolvePiInvocation } from "../platform/pi-spawn.js";
import { killPidTree } from "../platform/process.js";
import { resolveAgentDir } from "./discovery.js";
import { resolveProxyEnvForChild } from "./net-proxy.js";

const execFileAsync = promisify(execFile);

const mutexQueues = new Map<string, Promise<unknown>>();

/**
 * Serialize mutating Pi CLI calls per `<agent-dir>` so concurrent package installs,
 * MCP OAuth logins, or settings mutations never race on Pi's native files.
 */
export function withPiCliLock<T>(agentDirOverride: string | undefined, fn: () => Promise<T>): Promise<T> {
  const key = resolveAgentDir(agentDirOverride);
  const prev = mutexQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tail = next.then(() => undefined, () => undefined);
  mutexQueues.set(key, tail);
  void tail.finally(() => {
    if (mutexQueues.get(key) === tail) mutexQueues.delete(key);
  });
  return next;
}

export interface RunPiCliOptions {
  cwd?: string;
  agentDirOverride?: string;
  timeoutMs?: number;
  offline?: boolean;
  requiresNetwork?: boolean;
  proxyProbeUrl?: string;
  env?: NodeJS.ProcessEnv;
}

export interface PiCliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export async function runPiCli(
  piBin: string,
  args: string[],
  opts: RunPiCliOptions = {}
): Promise<PiCliResult> {
  if (opts.offline && opts.requiresNetwork) {
    throw new Error("当前处于离线模式，无法执行需要联网的 Pi CLI 操作");
  }
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const proxyEnv = opts.requiresNetwork ? await resolveProxyEnvForChild(opts.proxyProbeUrl) : {};
  const fullArgs = ["--agent-dir", agentDir, ...args];
  const invocation = resolvePiInvocation(piBin, fullArgs);

  return new Promise<PiCliResult>((resolve, reject) => {
    const child = spawn(invocation.file, invocation.args, {
      cwd: opts.cwd || agentDir,
      env: { ...process.env, ...proxyEnv, ...opts.env },
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c: string) => {
      stdout += c;
    });
    child.stderr?.on("data", (c: string) => {
      stderr += c;
    });

    const timeoutMs = opts.timeoutMs ?? 60_000;
    const timer = setTimeout(() => {
      timedOut = true;
      killPidTree(child.pid, { killGroup: false });
      reject(new Error(`Pi CLI 命令超时 (${timeoutMs}ms)`));
    }, timeoutMs);
    timer.unref();

    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (timedOut) return;
      resolve({ exitCode: code, stdout, stderr });
    });
  });
}

export async function execPiCliQuick(
  piBin: string,
  args: string[],
  opts: { cwd?: string; agentDirOverride?: string; timeoutMs?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  const agentDir = resolveAgentDir(opts.agentDirOverride);
  const invocation = resolvePiInvocation(piBin, ["--agent-dir", agentDir, ...args]);
  return execFileAsync(invocation.file, invocation.args, {
    cwd: opts.cwd || agentDir,
    timeout: opts.timeoutMs ?? 10_000,
    windowsHide: true
  });
}
