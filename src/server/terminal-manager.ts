import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePiInvocation } from "../platform/pi-spawn.js";
import { spawnPtyProcess, type PtyProcessHandle } from "../platform/pty.js";
import { resolveInteractiveShell } from "../platform/shell.js";
import type { TerminalKind, TerminalSessionInfo } from "../shared/types.js";

const MAX_ACTIVE_TERMINALS = 6;
const REPLAY_BUFFER_BYTES = 64 * 1024;
const projectSessionScopeExtension = fileURLToPath(
  new URL("../../extensions/project-session-scope.mjs", import.meta.url)
);

export function buildPiTuiLaunchSpec(opts: {
  projectId: string;
  sessionFile?: string;
  sessionId?: string;
  sessionDir?: string;
  agentDir?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
}): { args: string[]; extraEnv: Record<string, string> } {
  const args: string[] = [];
  if (opts.sessionFile && existsSync(opts.sessionFile)) {
    args.push("--session", opts.sessionFile);
  } else if (opts.sessionId) {
    args.push("--session-id", opts.sessionId);
  }
  if (opts.sessionDir) {
    args.push("--session-dir", opts.sessionDir);
  }
  if (opts.agentDir) {
    args.push("--agent-dir", opts.agentDir);
  }
  if (opts.offline) {
    args.push("--offline");
  }
  if (opts.approveMode === "approve") {
    args.push("--approve");
  } else if (opts.approveMode === "no-approve") {
    args.push("--no-approve");
  }
  args.push("--extension", projectSessionScopeExtension);
  return { args, extraEnv: { PI_STUDIO_PROJECT_ID: opts.projectId } };
}

function clampDims(cols?: number, rows?: number): { cols: number; rows: number } {
  const c = typeof cols === "number" && Number.isFinite(cols) ? Math.round(cols) : 100;
  const r = typeof rows === "number" && Number.isFinite(rows) ? Math.round(rows) : 28;
  return {
    cols: Math.max(20, Math.min(400, c)),
    rows: Math.max(6, Math.min(120, r))
  };
}

export interface TerminalRecord extends TerminalSessionInfo {
  pty: PtyProcessHandle;
  replayChunks: Buffer[];
  replayBytes: number;
  events: EventEmitter<{
    data: [dataBase64: string];
    exit: [exitCode: number | null];
  }>;
  onExitCallback?: () => void;
}

export class TerminalManager {
  private terminals = new Map<string, TerminalRecord>();

  listTerminals(projectId?: string): TerminalSessionInfo[] {
    const out: TerminalSessionInfo[] = [];
    for (const rec of this.terminals.values()) {
      if (projectId && rec.projectId !== projectId) continue;
      out.push(this.toPublicInfo(rec));
    }
    return out;
  }

  getTerminal(terminalId: string): TerminalRecord | undefined {
    return this.terminals.get(terminalId);
  }

  getReplayBase64(terminalId: string): string {
    const rec = this.terminals.get(terminalId);
    if (!rec || rec.replayChunks.length === 0) return "";
    return Buffer.concat(rec.replayChunks).toString("base64");
  }

  private toPublicInfo(rec: TerminalRecord): TerminalSessionInfo {
    return {
      terminalId: rec.terminalId,
      projectId: rec.projectId,
      cwd: rec.cwd,
      title: rec.title,
      kind: rec.kind,
      sessionKey: rec.sessionKey,
      cols: rec.cols,
      rows: rec.rows,
      running: rec.running,
      exitCode: rec.exitCode,
      createdAt: rec.createdAt
    };
  }

  private enforceCapacity(): void {
    const running = Array.from(this.terminals.values()).filter((t) => t.running);
    if (running.length >= MAX_ACTIVE_TERMINALS) {
      throw new Error(`最多同时开启 ${MAX_ACTIVE_TERMINALS} 个交互终端，请先关闭不再使用的终端`);
    }
    // Prune exited terminals if map gets large
    for (const [id, rec] of this.terminals.entries()) {
      if (!rec.running && this.terminals.size > MAX_ACTIVE_TERMINALS * 2) {
        this.terminals.delete(id);
      }
    }
  }

  private spawnPty(opts: {
    projectId: string;
    cwd: string;
    title: string;
    kind: TerminalKind;
    cmd: string[];
    extraEnv?: Record<string, string>;
    sessionKey?: string;
    cols?: number;
    rows?: number;
    onExit?: () => void;
  }): TerminalSessionInfo {
    if (!existsSync(opts.cwd) || !statSync(opts.cwd).isDirectory()) {
      throw new Error(`终端工作目录不存在：${opts.cwd}`);
    }
    this.enforceCapacity();

    const { cols, rows } = clampDims(opts.cols, opts.rows);
    const terminalId = crypto.randomBytes(8).toString("hex");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...opts.extraEnv,
      TERM: "xterm-256color",
      COLORTERM: "truecolor"
    };

    const invocation = resolvePiInvocation(opts.cmd[0]!, opts.cmd.slice(1));
    const pty = spawnPtyProcess({
      file: invocation.file,
      args: invocation.args,
      cwd: opts.cwd,
      cols,
      rows,
      env
    });

    const rec: TerminalRecord = {
      terminalId,
      projectId: opts.projectId,
      cwd: opts.cwd,
      title: opts.title,
      kind: opts.kind,
      sessionKey: opts.sessionKey,
      cols,
      rows,
      running: true,
      exitCode: null,
      createdAt: Date.now(),
      pty,
      replayChunks: [],
      replayBytes: 0,
      events: new EventEmitter(),
      onExitCallback: opts.onExit
    };

    const appendOutput = (chunk: Buffer) => {
      if (chunk.length === 0) return;
      rec.replayChunks.push(chunk);
      rec.replayBytes += chunk.length;
      while (rec.replayBytes > REPLAY_BUFFER_BYTES && rec.replayChunks.length > 0) {
        const dropped = rec.replayChunks.shift()!;
        rec.replayBytes -= dropped.length;
      }
      rec.events.emit("data", chunk.toString("base64"));
    };

    pty.onData(appendOutput);

    const finalize = (code: number | null) => {
      if (!rec.running) return;
      rec.running = false;
      rec.exitCode = code;
      rec.events.emit("exit", code);
      const cb = rec.onExitCallback;
      rec.onExitCallback = undefined;
      if (cb) {
        try {
          cb();
        } catch {
          // ignore exit hook errors
        }
      }
    };

    pty.onError((err) => {
      appendOutput(Buffer.from(`\r\n[terminal error: ${err.message}]\r\n`, "utf8"));
      finalize(1);
    });
    pty.onExit((code) => {
      finalize(code);
    });

    this.terminals.set(terminalId, rec);
    return this.toPublicInfo(rec);
  }

  openShellTerminal(opts: {
    projectId: string;
    cwd: string;
    cols?: number;
    rows?: number;
    forceNew?: boolean;
  }): TerminalSessionInfo {
    if (!opts.forceNew) {
      for (const rec of this.terminals.values()) {
        if (rec.running && rec.kind === "shell" && rec.projectId === opts.projectId && rec.cwd === opts.cwd) {
          if (opts.cols && opts.rows) {
            this.resize(rec.terminalId, opts.cols, opts.rows);
          }
          return this.toPublicInfo(rec);
        }
      }
    }
    const shellBin = resolveInteractiveShell();
    const shellName = path.basename(shellBin);
    return this.spawnPty({
      projectId: opts.projectId,
      cwd: opts.cwd,
      title: `Shell (${shellName})`,
      kind: "shell",
      cmd: [shellBin],
      cols: opts.cols,
      rows: opts.rows
    });
  }

  openPiTuiTerminal(opts: {
    projectId: string;
    sessionKey: string;
    cwd: string;
    piBin: string;
    sessionFile?: string;
    sessionId?: string;
    sessionDir?: string;
    agentDir?: string;
    offline?: boolean;
    approveMode?: "approve" | "no-approve";
    cols?: number;
    rows?: number;
    onExit?: () => void;
  }): TerminalSessionInfo {
    // Reuse active Pi TUI for the same sessionKey if already open
    for (const rec of this.terminals.values()) {
      if (rec.running && rec.kind === "pi_tui" && rec.sessionKey === opts.sessionKey) {
        return this.toPublicInfo(rec);
      }
    }

    const { args, extraEnv } = buildPiTuiLaunchSpec(opts);

    return this.spawnPty({
      projectId: opts.projectId,
      cwd: opts.cwd,
      title: "Pi TUI",
      kind: "pi_tui",
      cmd: [opts.piBin, ...args],
      extraEnv,
      sessionKey: opts.sessionKey,
      cols: opts.cols,
      rows: opts.rows,
      onExit: opts.onExit
    });
  }

  writeInput(terminalId: string, dataBase64: string): boolean {
    const rec = this.terminals.get(terminalId);
    if (!rec || !rec.running) return false;
    rec.pty.write(Buffer.from(dataBase64, "base64"));
    return true;
  }

  resize(terminalId: string, cols: number, rows: number): boolean {
    const rec = this.terminals.get(terminalId);
    if (!rec || !rec.running) return false;
    const clamped = clampDims(cols, rows);
    rec.cols = clamped.cols;
    rec.rows = clamped.rows;
    rec.pty.resize(clamped.cols, clamped.rows);
    return true;
  }

  closeTerminal(terminalId: string): boolean {
    const rec = this.terminals.get(terminalId);
    if (!rec) return false;
    if (rec.running) {
      try {
        rec.pty.kill();
      } catch {
        // ignore
      }
    }
    return true;
  }

  disposeAll(): void {
    for (const rec of this.terminals.values()) {
      rec.onExitCallback = undefined;
      if (rec.running) {
        try {
          rec.pty.kill();
        } catch {
          // ignore
        }
      }
    }
    this.terminals.clear();
  }
}
