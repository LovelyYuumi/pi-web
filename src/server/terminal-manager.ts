import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { TerminalKind, TerminalSessionInfo } from "../shared/types.js";

const MAX_ACTIVE_TERMINALS = 6;
const REPLAY_BUFFER_BYTES = 64 * 1024;
const PYTHON_BIN = existsSync("/opt/homebrew/bin/python3")
  ? "/opt/homebrew/bin/python3"
  : existsSync("/usr/bin/python3")
    ? "/usr/bin/python3"
    : "python3";

const PTY_BRIDGE_SCRIPT = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios

args = json.loads(sys.argv[1])
cmd = args["cmd"]
cwd = args["cwd"]
cols = max(20, min(400, int(args.get("cols", 100))))
rows = max(6, min(120, int(args.get("rows", 28))))

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

pid = os.fork()
if pid == 0:
    os.close(master)
    os.setsid()
    try:
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    except Exception:
        pass
    os.dup2(slave, 0)
    os.dup2(slave, 1)
    os.dup2(slave, 2)
    if slave > 2:
        os.close(slave)
    os.chdir(cwd)
    os.execvp(cmd[0], cmd)
    os._exit(127)

os.close(slave)
fl_m = fcntl.fcntl(master, fcntl.F_GETFL)
fcntl.fcntl(master, fcntl.F_SETFL, fl_m | os.O_NONBLOCK)
fl_0 = fcntl.fcntl(0, fcntl.F_GETFL)
fcntl.fcntl(0, fcntl.F_SETFL, fl_0 | os.O_NONBLOCK)

def forward_term(signum, frame):
    try:
        os.killpg(pid, signal.SIGTERM)
    except Exception:
        pass

signal.signal(signal.SIGTERM, forward_term)
signal.signal(signal.SIGINT, forward_term)

stdin_buf = b""
stdin_eof = False
exit_status = None

def handle_line(raw_line):
    line = raw_line.strip()
    if not line:
        return
    try:
        msg = json.loads(line)
    except Exception:
        return
    t = msg.get("t")
    if t == "i":
        b64 = msg.get("d")
        if isinstance(b64, str) and b64:
            try:
                data = base64.b64decode(b64)
                view = memoryview(data)
                while len(view) > 0:
                    try:
                        n = os.write(master, view)
                        view = view[n:]
                    except OSError as e:
                        if e.errno in (errno.EAGAIN, errno.EINTR):
                            select.select([], [master], [], 0.05)
                            continue
                        break
            except Exception:
                pass
    elif t == "r":
        try:
            c = max(20, min(400, int(msg.get("c", cols))))
            r = max(6, min(120, int(msg.get("r", rows))))
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
            os.killpg(pid, signal.SIGWINCH)
        except Exception:
            pass

def drain_master():
    while True:
        try:
            chunk = os.read(master, 8192)
            if not chunk:
                return False
            os.write(1, chunk)
        except OSError as e:
            if e.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                return True
            if e.errno == errno.EINTR:
                continue
            return False

while True:
    if exit_status is None:
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                exit_status = os.waitstatus_to_exitcode(status)
        except ChildProcessError:
            exit_status = 0

    rfds = [master] + ([] if stdin_eof else [0])
    try:
        readable, _, _ = select.select(rfds, [], [], 0.08 if exit_status is None else 0.02)
    except OSError:
        readable = []

    if master in readable:
        if not drain_master() and exit_status is not None:
            break

    if 0 in readable:
        try:
            in_chunk = os.read(0, 8192)
            if not in_chunk:
                stdin_eof = True
                try:
                    os.killpg(pid, signal.SIGHUP)
                except Exception:
                    pass
            else:
                stdin_buf += in_chunk
                while b"\n" in stdin_buf:
                    line, stdin_buf = stdin_buf.split(b"\n", 1)
                    handle_line(line)
        except OSError as e:
            if e.errno not in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR):
                stdin_eof = True

    if exit_status is not None:
        drain_master()
        break

try:
    os.close(master)
except Exception:
    pass
sys.exit(int(exit_status if exit_status is not None else 0))
`;

function resolveDefaultShell(): string {
  const candidates = [process.env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].filter(
    (x): x is string => Boolean(x)
  );
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return "/bin/sh";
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
  child: ChildProcess;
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
      TERM: "xterm-256color",
      COLORTERM: "truecolor"
    };

    const child = spawn(
      PYTHON_BIN,
      ["-u", "-c", PTY_BRIDGE_SCRIPT, JSON.stringify({ cmd: opts.cmd, cwd: opts.cwd, cols, rows })],
      {
        cwd: opts.cwd,
        env,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"]
      }
    );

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
      child,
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

    child.stdout?.on("data", (d: Buffer) => appendOutput(Buffer.isBuffer(d) ? d : Buffer.from(d)));
    child.stderr?.on("data", (d: Buffer) => appendOutput(Buffer.isBuffer(d) ? d : Buffer.from(d)));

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

    child.once("error", (err) => {
      appendOutput(Buffer.from(`\r\n[terminal error: ${err.message}]\r\n`, "utf8"));
      finalize(1);
    });
    child.once("exit", (code) => {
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
    const shellBin = resolveDefaultShell();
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

    return this.spawnPty({
      projectId: opts.projectId,
      cwd: opts.cwd,
      title: "Pi TUI",
      kind: "pi_tui",
      cmd: [opts.piBin, ...args],
      sessionKey: opts.sessionKey,
      cols: opts.cols,
      rows: opts.rows,
      onExit: opts.onExit
    });
  }

  writeInput(terminalId: string, dataBase64: string): boolean {
    const rec = this.terminals.get(terminalId);
    if (!rec || !rec.running || !rec.child.stdin?.writable) return false;
    rec.child.stdin.write(`${JSON.stringify({ t: "i", d: dataBase64 })}\n`);
    return true;
  }

  resize(terminalId: string, cols: number, rows: number): boolean {
    const rec = this.terminals.get(terminalId);
    if (!rec || !rec.running || !rec.child.stdin?.writable) return false;
    const clamped = clampDims(cols, rows);
    rec.cols = clamped.cols;
    rec.rows = clamped.rows;
    rec.child.stdin.write(`${JSON.stringify({ t: "r", c: clamped.cols, r: clamped.rows })}\n`);
    return true;
  }

  closeTerminal(terminalId: string): boolean {
    const rec = this.terminals.get(terminalId);
    if (!rec) return false;
    if (rec.running) {
      try {
        rec.child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        rec.child.kill("SIGTERM");
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (rec.running) {
          try {
            rec.child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 450).unref();
    }
    return true;
  }

  disposeAll(): void {
    for (const rec of this.terminals.values()) {
      rec.onExitCallback = undefined;
      if (rec.running) {
        try {
          rec.child.stdin?.end();
          rec.child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
    }
    this.terminals.clear();
  }
}
