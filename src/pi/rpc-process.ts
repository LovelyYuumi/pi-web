import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { killPidTree } from "../platform/process.js";
import { resolvePiInvocation } from "../platform/pi-spawn.js";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.js";
import { recordEphemeralAssistantMessage, type EphemeralUsageSource } from "./ephemeral-usage.js";

export interface PiRpcProcessOptions {
  piBin: string;
  cwd: string;
  sessionFile?: string;
  sessionDir?: string;
  agentDir?: string;
  extraArgs?: string[];
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  commandTimeoutMs?: number;
  extraEnv?: Record<string, string>;
  detached?: boolean;
  /** Tags token usage from `--no-session` RPC processes into `<agent-dir>/pi-studio/ephemeral-usage.jsonl`. */
  ephemeralUsageSource?: EphemeralUsageSource;
  ephemeralRunId?: string;
}

export interface RpcCommandResponse<T = unknown> {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: T;
  error?: string;
}

export interface RpcExtensionUIRequestRecord {
  type: "extension_ui_request";
  id: string;
  method: string;
  [key: string]: unknown;
}

export interface PiRpcProcessEvents {
  event: [record: Record<string, unknown>];
  extension_ui_request: [req: RpcExtensionUIRequestRecord];
  stderr: [chunk: string];
  exit: [info: { code: number | null; signal: NodeJS.Signals | null; expected: boolean; stderr: string }];
  error: [err: Error];
}

const MAX_STDERR_CHARS = 32 * 1024;
/** Shared RPC timeout for both automatic preflight and manual context compaction (10 minutes). */
export const COMPACTION_TIMEOUT_MS = 10 * 60_000;

export class RpcTimeoutError extends Error {
  readonly command: string;
  readonly timeoutMs: number;

  constructor(command: string, timeoutMs: number, message: string) {
    super(message);
    this.name = "RpcTimeoutError";
    this.command = command;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Low-level Pi `--mode rpc` subprocess controller.
 * - Spawns Pi with args array (`shell: false`)
 * - Consumes stdout continuously via strict LF-only JSONL framing
 * - Separates stderr into a bounded diagnostic ring buffer
 * - Correlates command responses by unique `id`
 * - Honors stdin backpressure & orderly stdin-EOF -> SIGTERM -> SIGKILL shutdown
 */
export class PiRpcProcess extends EventEmitter<PiRpcProcessEvents> {
  private child: ChildProcess | null = null;
  private detachStdout: (() => void) | null = null;
  private pending = new Map<
    string,
    {
      command: string;
      resolve: (data: unknown) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
      timeoutMs: number;
      preflight?: "pending" | "compacting";
    }
  >();
  private writeQueue: string[] = [];
  private waitingDrain = false;
  private reqCounter = 0;
  private stderrBuffer = "";
  private stopping = false;
  private exited = false;
  private readonly options: PiRpcProcessOptions;

  constructor(options: PiRpcProcessOptions) {
    super();
    this.options = options;
  }

  get isAlive(): boolean {
    return this.child !== null && !this.exited && this.child.exitCode === null;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  getStderr(): string {
    return this.stderrBuffer;
  }

  start(): Promise<void> {
    if (this.child) {
      return Promise.reject(new Error("PiRpcProcess already started"));
    }

    const args: string[] = ["--mode", "rpc"];
    if (this.options.sessionFile) {
      args.push("--session", this.options.sessionFile);
    }
    if (this.options.sessionDir) {
      args.push("--session-dir", this.options.sessionDir);
    }
    if (this.options.agentDir) {
      args.push("--agent-dir", this.options.agentDir);
    }
    if (this.options.offline) {
      args.push("--offline");
    }
    if (this.options.approveMode === "approve") {
      args.push("--approve");
    } else if (this.options.approveMode === "no-approve") {
      args.push("--no-approve");
    }
    if (this.options.extraArgs?.length) {
      args.push(...this.options.extraArgs);
    }

    return new Promise((resolve, reject) => {
      const invocation = resolvePiInvocation(this.options.piBin, args);
      const child = spawn(invocation.file, invocation.args, {
        cwd: this.options.cwd,
        env: this.options.extraEnv ? { ...process.env, ...this.options.extraEnv } : process.env,
        shell: false,
        detached: Boolean(this.options.detached) && process.platform !== "win32",
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
      });

      this.child = child;
      let settled = false;

      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        this.stderrBuffer += chunk;
        if (this.stderrBuffer.length > MAX_STDERR_CHARS) {
          this.stderrBuffer = this.stderrBuffer.slice(-MAX_STDERR_CHARS);
        }
        this.emit("stderr", chunk);
      });

      if (child.stdout) {
        this.detachStdout = attachJsonlLineReader(child.stdout, (line) => {
          this.handleStdoutLine(line);
        });
      }

      child.stdin?.on("error", (err) => {
        if (!this.stopping) {
          this.emit("error", err);
        }
      });

      child.once("error", (err) => {
        this.exited = true;
        this.rejectAllPending(new Error(`Pi 进程启动或运行失败：${err.message}`));
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          this.emit("error", err);
        }
      });

      child.once("exit", (code, signal) => {
        this.exited = true;
        this.detachStdout?.();
        this.detachStdout = null;
        const expected = this.stopping;
        const msg = `Pi 进程已退出 (code=${code ?? "null"}, signal=${signal ?? "null"})${
          this.stderrBuffer.trim() ? `: ${this.stderrBuffer.trim().slice(-400)}` : ""
        }`;
        this.rejectAllPending(new Error(msg));
        if (!settled) {
          settled = true;
          if (expected) {
            resolve();
          } else {
            reject(new Error(msg));
          }
        }
        this.emit("exit", { code, signal, expected, stderr: this.stderrBuffer });
      });

      // Give spawn a brief tick to verify immediate startup errors, then resolve
      setImmediate(() => {
        if (!settled && this.isAlive) {
          settled = true;
          resolve();
        }
      });
    });
  }

  private handleStdoutLine(line: string): void {
    if (!line.trim()) return;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    if (record.type === "response") {
      const resp = record as unknown as RpcCommandResponse;
      if (resp.id && this.pending.has(resp.id)) {
        const entry = this.pending.get(resp.id)!;
        this.pending.delete(resp.id);
        clearTimeout(entry.timer);
        if (resp.success) {
          entry.resolve(resp.data);
        } else {
          entry.reject(new Error(resp.error || `RPC 命令 ${resp.command} 失败`));
        }
      } else if (resp.command === "parse" && !resp.success) {
        this.emit("error", new Error(resp.error || "Pi RPC JSON 解析失败"));
      }
      return;
    }

    if (record.type === "extension_ui_request") {
      this.emit("extension_ui_request", record as unknown as RpcExtensionUIRequestRecord);
      return;
    }

    if (
      this.options.extraArgs?.includes("--no-session") &&
      record.type === "message_end" &&
      record.message &&
      typeof record.message === "object"
    ) {
      try {
        recordEphemeralAssistantMessage(record.message as Record<string, unknown>, {
          agentDir: this.options.agentDir,
          source: this.options.ephemeralUsageSource ?? "ephemeral",
          runId: this.options.ephemeralRunId
        });
      } catch {
        // Ledger recording must never interrupt RPC event delivery or crash the daemon.
      }
    }

    // Pi can compact the previous history before acknowledging a new prompt.
    // Wait for the actual disposition, without extending unrelated RPCs.
    if (record.type === "compaction_start" && record.reason !== "manual") {
      for (const [id, entry] of this.pending) {
        if (entry.preflight !== "pending") continue;
        entry.preflight = "compacting";
        clearTimeout(entry.timer);
        entry.timer = this.commandTimer(id, Math.max(entry.timeoutMs, COMPACTION_TIMEOUT_MS));
        break;
      }
    } else if (record.type === "compaction_end") {
      for (const [id, entry] of this.pending) {
        if (entry.preflight !== "compacting") continue;
        entry.preflight = "pending";
        clearTimeout(entry.timer);
        entry.timer = this.commandTimer(id, entry.timeoutMs);
      }
    }
    this.emit("event", record);
  }

  private commandTimer(id: string, timeoutMs: number): NodeJS.Timeout {
    return setTimeout(() => {
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      entry.reject(new RpcTimeoutError(
        entry.command,
        timeoutMs,
        entry.preflight === "compacting"
          ? "上下文压缩长时间未响应，消息状态未确认。请先检查会话，避免重复发送。"
          : `RPC 命令 ${entry.command} 超时 (${timeoutMs}ms)`
      ));
    }, timeoutMs);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private enqueueWrite(line: string): void {
    if (!this.child?.stdin || this.child.stdin.destroyed || !this.isAlive) {
      throw new Error("Pi 进程未运行，无法写入命令");
    }
    this.writeQueue.push(line);
    this.flushWriteQueue();
  }

  private flushWriteQueue(): void {
    if (this.waitingDrain || !this.child?.stdin || this.child.stdin.destroyed) return;
    while (this.writeQueue.length > 0) {
      const next = this.writeQueue.shift()!;
      const ok = this.child.stdin.write(next, "utf8");
      if (!ok) {
        this.waitingDrain = true;
        this.child.stdin.once("drain", () => {
          this.waitingDrain = false;
          this.flushWriteQueue();
        });
        return;
      }
    }
  }

  sendCommand<T = unknown>(command: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (!this.isAlive) {
      return Promise.reject(new Error("Pi 进程未运行"));
    }
    const id = `req-${++this.reqCounter}`;
    const effectiveTimeout = timeoutMs ?? this.options.commandTimeoutMs ?? 30_000;

    return new Promise<T>((resolve, reject) => {
      const timer = this.commandTimer(id, effectiveTimeout);

      this.pending.set(id, {
        command: String(command.type),
        timeoutMs: effectiveTimeout,
        preflight: command.type === "prompt" && !command.streamingBehavior ? "pending" : undefined,
        resolve: resolve as (data: unknown) => void,
        reject,
        timer
      });

      try {
        this.enqueueWrite(serializeJsonLine({ ...command, id }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  sendExtensionUIResponse(response: Record<string, unknown>): void {
    if (!this.isAlive) return;
    this.enqueueWrite(serializeJsonLine(response));
  }

  /**
   * Orderly shutdown per Pi 1.8.0 docs/rpc.md:
   * Close stdin to let Pi dispose and flush, wait up to graceMs, then SIGTERM, then SIGKILL.
   * On Windows the escalation kills the whole process tree so stdio MCP servers never orphan.
   */
  async shutdown(graceMs = 3000): Promise<void> {
    if (!this.child || this.exited) return;
    this.stopping = true;
    const child = this.child;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        resolve();
      };

      child.once("exit", finish);

      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.end();
        }
      } catch {
        // ignore
      }

      const killGroup = Boolean(this.options.detached) && process.platform !== "win32";
      const termTimer = setTimeout(() => {
        if (!this.exited) {
          try {
            if (process.platform === "win32" || killGroup) {
              killPidTree(child.pid, { killGroup });
            } else {
              child.kill("SIGTERM");
            }
          } catch {
            finish();
          }
        }
      }, graceMs);

      const killTimer = setTimeout(() => {
        if (!this.exited) {
          try {
            if (process.platform === "win32" || killGroup) {
              killPidTree(child.pid, { signal: "SIGKILL", killGroup });
            } else {
              child.kill("SIGKILL");
            }
          } catch {
            finish();
          }
        }
      }, graceMs + 2000);
    });

    this.detachStdout?.();
    this.detachStdout = null;
  }
}
