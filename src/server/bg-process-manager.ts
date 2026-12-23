import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { resolve } from "node:path";
import { isPathInsideDir } from "../platform/paths.js";
import { killPidTree } from "../platform/process.js";
import type { BgProcessInfo, BgProcessLogsResult, BgProcessStatus, SessionPermissionMode } from "../shared/types.js";
import type { OsSandboxManager } from "./os-sandbox.js";

const DEFAULT_MAX_PER_SESSION = 4;
const RING_BUFFER_MAX_BYTES = 256 * 1024;
const DEFAULT_READY_TIMEOUT_SEC = 15;
const MAX_READY_TIMEOUT_SEC = 60;
const READY_POLL_INTERVAL_MS = 120;
const NO_PROBE_SETTLE_MS = 350;

export interface BgProcessStartRequest {
  action: "start";
  command: string;
  cwd?: string;
  label?: string;
  readyPort?: number;
  readyUrl?: string;
  readyPattern?: string;
  timeoutSec?: number;
}

export interface BgProcessLogsRequest {
  action: "logs";
  processId: string;
  tailLines?: number;
  filter?: string;
}

export interface BgProcessStopRequest {
  action: "stop";
  processId: string;
}

export interface BgProcessListRequest {
  action: "list";
}

export type BgProcessBridgeRequest =
  | BgProcessStartRequest
  | BgProcessLogsRequest
  | BgProcessStopRequest
  | BgProcessListRequest;

export interface BgProcessBridgeResponse {
  ok: boolean;
  action: string;
  process?: BgProcessInfo;
  processes?: BgProcessInfo[];
  logs?: BgProcessLogsResult;
  ready?: boolean;
  text: string;
  error?: string;
}

interface InternalBgProcess {
  info: BgProcessInfo;
  readyPattern?: string;
  timeoutSec: number;
  authorizedRoots: string[];
  permissionMode?: SessionPermissionMode;
  projectTrusted?: boolean;
  sandboxProfileId?: string;
  child: ChildProcess | null;
  logChunks: Buffer[];
  logTotalBytes: number;
  logTruncated: boolean;
  waiters: Set<() => void>;
}

function isLoopbackUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") return null;
    return parsed;
  } catch {
    return null;
  }
}

function probeTcpPort(port: number): Promise<boolean> {
  return new Promise((resolveDone) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolveDone(ok);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function probeLoopbackHttp(target: URL): Promise<boolean> {
  return new Promise((resolveDone) => {
    const req = http.get(
      {
        hostname: target.hostname === "localhost" ? "127.0.0.1" : target.hostname.replace(/^\[|\]$/g, ""),
        port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
        path: `${target.pathname}${target.search}`,
        timeout: 1200
      },
      (res) => {
        res.resume();
        resolveDone(typeof res.statusCode === "number" && res.statusCode < 500);
      }
    );
    req.once("timeout", () => {
      req.destroy();
      resolveDone(false);
    });
    req.once("error", () => resolveDone(false));
  });
}

function deriveDefaultLabel(command: string): string {
  const trimmed = command.trim().replace(/\s+/g, " ");
  return trimmed.length > 48 ? `${trimmed.slice(0, 45)}...` : trimmed || "background";
}

function resolveConfinedCwd(
  rawCwd: string | undefined,
  defaultCwd: string,
  authorizedRoots: readonly string[]
): string | null {
  const target = rawCwd && rawCwd.trim() ? resolve(defaultCwd, rawCwd.trim()) : resolve(defaultCwd);
  if (!existsSync(target)) return null;
  let canonical: string;
  try {
    canonical = realpathSync(target);
  } catch {
    return null;
  }
  const roots = authorizedRoots.length > 0 ? authorizedRoots : [defaultCwd];
  for (const root of roots) {
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(root);
    } catch {
      canonicalRoot = resolve(root);
    }
    if (canonical === canonicalRoot || isPathInsideDir(canonicalRoot, canonical)) {
      return canonical;
    }
  }
  return null;
}

/**
 * Daemon-level managed background process registry scoped per `(sessionKey, workspaceRoot)`.
 * Provides ring-buffered log tailing, deterministic port/URL/pattern readiness checks,
 * process-tree cleanup on session close or daemon shutdown, and real-time UI status updates.
 */
export class BgProcessManager {
  private readonly records = new Map<string, InternalBgProcess>();
  private readonly maxPerSession: number;
  private readonly osSandbox?: OsSandboxManager;
  private readonly listeners = new Set<(sessionKey: string, processes: BgProcessInfo[]) => void>();
  private disposed = false;

  constructor(options?: { maxPerSession?: number; osSandbox?: OsSandboxManager }) {
    this.maxPerSession = Math.max(1, options?.maxPerSession ?? DEFAULT_MAX_PER_SESSION);
    this.osSandbox = options?.osSandbox;
  }

  onChange(listener: (sessionKey: string, processes: BgProcessInfo[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitSession(sessionKey: string): void {
    const snapshot = this.list(sessionKey);
    for (const listener of this.listeners) {
      try {
        listener(sessionKey, snapshot);
      } catch {
        // isolate listener errors
      }
    }
  }

  list(sessionKey: string): BgProcessInfo[] {
    const out: BgProcessInfo[] = [];
    for (const rec of this.records.values()) {
      if (rec.info.sessionKey === sessionKey) {
        out.push({ ...rec.info });
      }
    }
    out.sort((a, b) => a.startedAt - b.startedAt);
    return out;
  }

  listAll(): BgProcessInfo[] {
    return Array.from(this.records.values())
      .map((rec) => ({ ...rec.info }))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  private activeCountForSession(sessionKey: string): number {
    let count = 0;
    for (const rec of this.records.values()) {
      if (
        rec.info.sessionKey === sessionKey &&
        (rec.info.status === "starting" || rec.info.status === "running")
      ) {
        count++;
      }
    }
    return count;
  }

  private appendLog(rec: InternalBgProcess, chunk: Buffer): void {
    if (chunk.length === 0) return;
    rec.logChunks.push(chunk);
    rec.logTotalBytes += chunk.length;
    while (rec.logTotalBytes > RING_BUFFER_MAX_BYTES && rec.logChunks.length > 0) {
      const head = rec.logChunks[0]!;
      const excess = rec.logTotalBytes - RING_BUFFER_MAX_BYTES;
      if (head.length <= excess) {
        rec.logChunks.shift();
        rec.logTotalBytes -= head.length;
      } else {
        rec.logChunks[0] = head.subarray(excess);
        rec.logTotalBytes -= excess;
      }
      rec.logTruncated = true;
    }
    rec.info.logBytes = rec.logTotalBytes;
    for (const notify of rec.waiters) notify();
  }

  private readBufferText(rec: InternalBgProcess): string {
    if (rec.logChunks.length === 0) return "";
    return Buffer.concat(rec.logChunks).toString("utf8");
  }

  private async spawnShell(params: {
    sessionKey: string;
    command: string;
    cwd: string;
    authorizedRoots: readonly string[];
    permissionMode?: SessionPermissionMode;
    projectTrusted?: boolean;
  }): Promise<{ child: ChildProcess; sandboxProfileId?: string }> {
    if (this.osSandbox && process.platform !== "win32") {
      const prepared = await this.osSandbox.prepareCommand({
        sessionKey: params.sessionKey,
        command: params.command,
        cwd: params.cwd,
        authorizedRoots: params.authorizedRoots,
        permissionMode: params.permissionMode,
        projectTrusted: params.projectTrusted
      });
      if (prepared.sandboxed) {
        const child = spawn(prepared.spawnFile, prepared.spawnArgs, {
          cwd: params.cwd,
          env: { ...process.env, ...prepared.envPatch },
          stdio: ["ignore", "pipe", "pipe"],
          detached: true
        });
        return { child, sandboxProfileId: prepared.profileId };
      }
    }
    if (process.platform === "win32") {
      return {
        child: spawn(params.command, {
          cwd: params.cwd,
          shell: process.env.COMSPEC || "cmd.exe",
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true
        })
      };
    }
    const shell = existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
    const flag = shell.endsWith("bash") ? "-lc" : "-c";
    return {
      child: spawn(shell, [flag, params.command], {
        cwd: params.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true
      })
    };
  }

  async startProcess(opts: {
    sessionKey: string;
    cwd: string;
    authorizedRoots: readonly string[];
    command: string;
    permissionMode?: SessionPermissionMode;
    projectTrusted?: boolean;
    label?: string;
    readyPort?: number;
    readyUrl?: string;
    readyPattern?: string;
    timeoutSec?: number;
  }): Promise<{ process: BgProcessInfo; ready: boolean; initialLogs: string }> {
    if (this.disposed) {
      throw new Error("后台进程管理器已关闭。");
    }
    const command = typeof opts.command === "string" ? opts.command.trim() : "";
    if (!command) {
      throw new Error("启动后台进程需要提供非空 command。");
    }
    if (this.activeCountForSession(opts.sessionKey) >= this.maxPerSession) {
      throw new Error(`当前会话运行中的受管后台进程已达上限（${this.maxPerSession} 个），请先停止不需要的进程。`);
    }

    const confinedCwd = resolveConfinedCwd(opts.cwd, opts.cwd, opts.authorizedRoots);
    if (!confinedCwd) {
      throw new Error(`工作目录不存在或超出已授权项目根目录：${opts.cwd}`);
    }

    let readyPort: number | undefined;
    if (opts.readyPort !== undefined) {
      const p = Number(opts.readyPort);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        throw new Error(`无效的监听端口号：${String(opts.readyPort)}`);
      }
      readyPort = p;
    }

    let readyUrlObj: URL | null = null;
    if (typeof opts.readyUrl === "string" && opts.readyUrl.trim()) {
      readyUrlObj = isLoopbackUrl(opts.readyUrl);
      if (!readyUrlObj) {
        throw new Error("readyUrl 仅支持本机回环地址（http://127.0.0.1:<port> 或 http://localhost:<port>）。");
      }
      if (!readyPort && readyUrlObj.port) {
        readyPort = Number(readyUrlObj.port);
      }
    }

    const readyPattern =
      typeof opts.readyPattern === "string" && opts.readyPattern.trim()
        ? opts.readyPattern.trim().slice(0, 200)
        : undefined;
    const timeoutSec = Math.max(
      1,
      Math.min(MAX_READY_TIMEOUT_SEC, Math.floor(Number(opts.timeoutSec) || DEFAULT_READY_TIMEOUT_SEC))
    );

    const processId = `bg-${crypto.randomBytes(4).toString("hex")}`;
    const label = (opts.label?.trim() || deriveDefaultLabel(command)).slice(0, 80);

    const { child, sandboxProfileId } = await this.spawnShell({
      sessionKey: opts.sessionKey,
      command,
      cwd: confinedCwd,
      authorizedRoots: opts.authorizedRoots,
      permissionMode: opts.permissionMode,
      projectTrusted: opts.projectTrusted
    });
    const info: BgProcessInfo = {
      processId,
      sessionKey: opts.sessionKey,
      label,
      command,
      cwd: confinedCwd,
      status: "starting",
      pid: child.pid,
      ...(readyPort !== undefined ? { readyPort } : {}),
      ...(readyUrlObj ? { readyUrl: readyUrlObj.toString() } : {}),
      startedAt: Date.now(),
      logBytes: 0
    };

    const rec: InternalBgProcess = {
      info,
      readyPattern,
      timeoutSec,
      authorizedRoots: [...opts.authorizedRoots],
      permissionMode: opts.permissionMode,
      projectTrusted: opts.projectTrusted,
      sandboxProfileId,
      child,
      logChunks: [],
      logTotalBytes: 0,
      logTruncated: false,
      waiters: new Set()
    };
    this.records.set(processId, rec);
    this.emitSession(opts.sessionKey);

    child.stdout?.on("data", (chunk: Buffer) => this.appendLog(rec, chunk));
    child.stderr?.on("data", (chunk: Buffer) => this.appendLog(rec, chunk));

    child.once("error", (err) => {
      if (rec.sandboxProfileId) {
        this.osSandbox?.finishCommand(rec.sandboxProfileId);
        rec.sandboxProfileId = undefined;
      }
      if (rec.info.status === "stopped") return;
      rec.info.status = "failed";
      rec.info.errorMessage = err.message;
      rec.info.endedAt = Date.now();
      rec.child = null;
      for (const notify of rec.waiters) notify();
      this.emitSession(opts.sessionKey);
    });

    child.once("exit", (code, signal) => {
      rec.info.exitCode = code;
      rec.info.signal = signal;
      rec.info.endedAt = Date.now();
      rec.child = null;
      if (rec.sandboxProfileId) {
        this.osSandbox?.finishCommand(rec.sandboxProfileId);
        rec.sandboxProfileId = undefined;
      }
      if (rec.info.status !== "stopped") {
        rec.info.status = code === 0 ? "exited" : "failed";
        if (code !== 0 && !rec.info.errorMessage) {
          rec.info.errorMessage = `进程异常退出（code=${code ?? "null"}${signal ? `, signal=${signal}` : ""}）`;
        }
      }
      for (const notify of rec.waiters) notify();
      this.emitSession(opts.sessionKey);
    });

    const ready = await this.waitForReadiness(rec, {
      readyPort,
      readyUrlObj,
      readyPattern,
      timeoutMs: timeoutSec * 1000
    });

    if (rec.info.status === "starting") {
      rec.info.status = "running";
      this.emitSession(opts.sessionKey);
    }

    const tail = this.getLogs(opts.sessionKey, processId, { tailLines: 30 }).text;
    return {
      process: { ...rec.info },
      ready,
      initialLogs: tail
    };
  }

  private async waitForReadiness(
    rec: InternalBgProcess,
    opts: {
      readyPort?: number;
      readyUrlObj: URL | null;
      readyPattern?: string;
      timeoutMs: number;
    }
  ): Promise<boolean> {
    const isAlive = () => rec.info.status === "starting" || rec.info.status === "running";
    const hasProbe = Boolean(opts.readyPort || opts.readyUrlObj || opts.readyPattern);
    if (!hasProbe) {
      await new Promise((r) => setTimeout(r, NO_PROBE_SETTLE_MS));
      return isAlive();
    }

    let patternRegex: RegExp | null = null;
    if (opts.readyPattern) {
      try {
        patternRegex = new RegExp(opts.readyPattern, "i");
      } catch {
        patternRegex = null;
      }
    }

    const matchesPattern = (): boolean => {
      if (!opts.readyPattern) return true;
      const text = this.readBufferText(rec);
      return patternRegex ? patternRegex.test(text) : text.toLowerCase().includes(opts.readyPattern.toLowerCase());
    };

    const deadline = Date.now() + opts.timeoutMs;
    while (Date.now() < deadline) {
      if (!isAlive()) return false;
      const patternOk = matchesPattern();
      let netOk = true;
      if (opts.readyUrlObj) {
        netOk = await probeLoopbackHttp(opts.readyUrlObj);
      } else if (opts.readyPort) {
        netOk = await probeTcpPort(opts.readyPort);
      }
      if (patternOk && netOk) {
        return true;
      }
      await new Promise<void>((resolveTick) => {
        const timer = setTimeout(() => {
          rec.waiters.delete(wake);
          resolveTick();
        }, READY_POLL_INTERVAL_MS);
        const wake = () => {
          if (!isAlive() || (opts.readyPattern && matchesPattern() && !opts.readyPort && !opts.readyUrlObj)) {
            clearTimeout(timer);
            rec.waiters.delete(wake);
            resolveTick();
          }
        };
        rec.waiters.add(wake);
      });
    }
    return false;
  }

  getLogs(
    sessionKey: string,
    processId: string,
    opts?: { tailLines?: number; filter?: string }
  ): BgProcessLogsResult {
    const rec = this.records.get(processId);
    if (!rec || rec.info.sessionKey !== sessionKey) {
      throw new Error(`未找到后台进程：${processId}`);
    }
    const tailLines = Math.max(1, Math.min(400, Math.floor(Number(opts?.tailLines) || 80)));
    const filter = typeof opts?.filter === "string" ? opts.filter.trim().toLowerCase() : "";
    const raw = this.readBufferText(rec);
    let lines = raw ? raw.split(/\r?\n/) : [];
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    if (filter) {
      lines = lines.filter((line) => line.toLowerCase().includes(filter));
    }
    const sliced = lines.slice(-tailLines);
    return {
      processId: rec.info.processId,
      label: rec.info.label,
      status: rec.info.status,
      totalBytes: rec.logTotalBytes,
      truncated: rec.logTruncated || lines.length > sliced.length,
      lines: sliced,
      text: sliced.join("\n")
    };
  }

  async stopProcess(sessionKey: string, processId: string): Promise<BgProcessInfo> {
    const rec = this.records.get(processId);
    if (!rec || rec.info.sessionKey !== sessionKey) {
      throw new Error(`未找到后台进程：${processId}`);
    }
    const child = rec.child;
    const pid = child?.pid ?? rec.info.pid;
    const wasActive = rec.info.status === "starting" || rec.info.status === "running";
    rec.info.status = "stopped";
    if (!rec.info.endedAt) rec.info.endedAt = Date.now();
    if (pid && wasActive) {
      const waitClosed =
        child && child.exitCode === null && child.signalCode === null
          ? new Promise<void>((resolveWait) => {
              const timer = setTimeout(resolveWait, 1500);
              timer.unref();
              child.once("close", () => {
                clearTimeout(timer);
                resolveWait();
              });
            })
          : null;
      killPidTree(pid, { killGroup: process.platform !== "win32" });
      if (waitClosed) await waitClosed;
    }
    rec.child = null;
    if (rec.sandboxProfileId) {
      this.osSandbox?.finishCommand(rec.sandboxProfileId);
      rec.sandboxProfileId = undefined;
    }
    for (const notify of rec.waiters) notify();
    this.emitSession(sessionKey);
    return { ...rec.info };
  }

  async restartProcess(sessionKey: string, processId: string): Promise<BgProcessInfo> {
    const rec = this.records.get(processId);
    if (!rec || rec.info.sessionKey !== sessionKey) {
      throw new Error(`未找到后台进程：${processId}`);
    }
    const snapshot = {
      command: rec.info.command,
      cwd: rec.info.cwd,
      label: rec.info.label,
      readyPort: rec.info.readyPort,
      readyUrl: rec.info.readyUrl,
      readyPattern: rec.readyPattern,
      timeoutSec: rec.timeoutSec,
      authorizedRoots: rec.authorizedRoots,
      permissionMode: rec.permissionMode,
      projectTrusted: rec.projectTrusted
    };
    await this.stopProcess(sessionKey, processId);
    this.records.delete(processId);
    const restarted = await this.startProcess({
      sessionKey,
      ...snapshot
    });
    return restarted.process;
  }

  async stopSession(sessionKey: string): Promise<number> {
    let stopped = 0;
    for (const [id, rec] of [...this.records.entries()]) {
      if (rec.info.sessionKey !== sessionKey) continue;
      if (rec.info.status === "starting" || rec.info.status === "running") {
        const pid = rec.child?.pid ?? rec.info.pid;
        rec.info.status = "stopped";
        rec.info.endedAt = Date.now();
        if (pid) killPidTree(pid);
        rec.child = null;
        stopped++;
      }
      this.records.delete(id);
    }
    this.emitSession(sessionKey);
    return stopped;
  }

  async shutdownAll(): Promise<void> {
    this.disposed = true;
    for (const [id, rec] of [...this.records.entries()]) {
      const pid = rec.child?.pid ?? rec.info.pid;
      if (pid && (rec.info.status === "starting" || rec.info.status === "running")) {
        killPidTree(pid);
      }
      rec.info.status = "stopped";
      rec.child = null;
      this.records.delete(id);
    }
  }

  async handleBridgeRequest(
    req: BgProcessBridgeRequest,
    context: {
      sessionKey: string;
      cwd: string;
      authorizedRoots: readonly string[];
      permissionMode?: SessionPermissionMode;
      projectTrusted?: boolean;
    }
  ): Promise<BgProcessBridgeResponse> {
    try {
      if (req.action === "list") {
        const processes = this.list(context.sessionKey);
        const text =
          processes.length === 0
            ? "No managed background processes in this session."
            : processes
                .map(
                  (p) =>
                    `- ${p.processId} [${p.status}] ${p.label}${p.pid ? ` (pid=${p.pid})` : ""}${p.readyPort ? ` :${p.readyPort}` : ""}`
                )
                .join("\n");
        return { ok: true, action: "list", processes, text };
      }

      if (req.action === "start") {
        const cwd = req.cwd ? resolve(context.cwd, req.cwd) : context.cwd;
        const { process: proc, ready, initialLogs } = await this.startProcess({
          sessionKey: context.sessionKey,
          cwd,
          authorizedRoots: context.authorizedRoots,
          command: req.command,
          permissionMode: context.permissionMode,
          projectTrusted: context.projectTrusted,
          label: req.label,
          readyPort: req.readyPort,
          readyUrl: req.readyUrl,
          readyPattern: req.readyPattern,
          timeoutSec: req.timeoutSec
        });
        const readyLabel =
          proc.status === "failed" || proc.status === "exited"
            ? `exited early (status=${proc.status}, exitCode=${proc.exitCode ?? "null"})`
            : ready
              ? "ready"
              : "running (readiness probe timed out — inspect logs)";
        const lines = [
          `Started background process ${proc.processId} (${proc.label}) — ${readyLabel}`,
          `status=${proc.status}${proc.pid ? ` pid=${proc.pid}` : ""}${proc.readyPort ? ` port=${proc.readyPort}` : ""}${proc.readyUrl ? ` url=${proc.readyUrl}` : ""}`,
          ...(initialLogs ? ["--- Initial Logs ---", initialLogs] : [])
        ];
        return {
          ok: proc.status !== "failed",
          action: "start",
          process: proc,
          ready,
          text: lines.join("\n"),
          ...(proc.status === "failed" ? { error: proc.errorMessage || "Background process exited with error" } : {})
        };
      }

      if (req.action === "logs") {
        const logs = this.getLogs(context.sessionKey, req.processId, {
          tailLines: req.tailLines,
          filter: req.filter
        });
        const text =
          `[${logs.processId} · ${logs.label} · ${logs.status} · ${logs.lines.length} line(s)${logs.truncated ? " (truncated)" : ""}]\n` +
          (logs.text || "(no log output yet)");
        return { ok: true, action: "logs", logs, text };
      }

      if (req.action === "stop") {
        const proc = await this.stopProcess(context.sessionKey, req.processId);
        return {
          ok: true,
          action: "stop",
          process: proc,
          text: `Stopped background process ${proc.processId} (${proc.label}).`
        };
      }

      return { ok: false, action: String((req as { action?: unknown }).action ?? ""), text: "Unknown bg_process action.", error: "Unknown bg_process action." };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, action: req.action, text: msg, error: msg };
    }
  }
}

export type { BgProcessStatus };
