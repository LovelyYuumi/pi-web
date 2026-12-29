import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolveCommandOnPath } from "./pi-spawn.js";

export type PtyBackend = "node-pty" | "python3" | "none";

export interface PtyCapability {
  available: boolean;
  backend: PtyBackend;
  reason?: string;
}

export interface PtyProcessHandle {
  backend: Exclude<PtyBackend, "none">;
  pid?: number;
  write(data: string | Buffer): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(cb: (chunk: Buffer) => void): void;
  onExit(cb: (code: number | null) => void): void;
  onError(cb: (err: Error) => void): void;
}

export interface SpawnPtyOptions {
  file: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env?: NodeJS.ProcessEnv;
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: Record<string, unknown>
  ): {
    pid: number;
    onData(cb: (data: string | Buffer) => void): unknown;
    onExit(cb: (e: { exitCode: number; signal?: number }) => void): unknown;
    write(data: string | Buffer): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
  };
}

const requireModule = createRequire(import.meta.url);
let nodePtyCache: { module: NodePtyModule | null; error?: string } | null = null;
let pythonCache: { bin: string | null } | null = null;

function loadNodePty(): { module: NodePtyModule | null; error?: string } {
  if (nodePtyCache) return nodePtyCache;
  try {
    nodePtyCache = { module: requireModule("@lydell/node-pty") as NodePtyModule };
  } catch (err) {
    nodePtyCache = { module: null, error: err instanceof Error ? err.message : String(err) };
  }
  return nodePtyCache;
}

function findPython(): string | null {
  if (pythonCache) return pythonCache.bin;
  const candidates = ["/opt/homebrew/bin/python3", "/usr/bin/python3"];
  let bin = candidates.find((c) => existsSync(c)) ?? null;
  if (!bin) {
    const onPath = resolveCommandOnPath("python3", "darwin");
    if (onPath) {
      const probe = spawnSync(onPath, ["-c", "import pty"], { timeout: 3000, stdio: "ignore" });
      if (probe.status === 0) bin = onPath;
    }
  }
  pythonCache = { bin };
  return bin;
}

/** Test hook: forget cached backend probes. */
export function resetPtyCapabilityCache(): void {
  nodePtyCache = null;
  pythonCache = null;
}

function requestedBackend(): PtyBackend | undefined {
  const raw = process.env.PI_WEB_PTY_BACKEND?.trim();
  return raw === "node-pty" || raw === "python3" || raw === "none" ? raw : undefined;
}

export function getPtyCapability(): PtyCapability {
  const forced = requestedBackend();
  if (forced === "none") {
    return { available: false, backend: "none", reason: "已通过 PI_WEB_PTY_BACKEND=none 禁用终端后端。" };
  }
  if (forced !== "python3") {
    const np = loadNodePty();
    if (np.module) return { available: true, backend: "node-pty" };
    if (forced === "node-pty") {
      return { available: false, backend: "none", reason: `无法加载 node-pty：${np.error ?? "未知错误"}` };
    }
  }
  if (process.platform !== "win32") {
    const py = findPython();
    if (py) return { available: true, backend: "python3" };
  }
  const reason =
    process.platform === "win32"
      ? "Windows 需要 node-pty（可选依赖 @lydell/node-pty）才能使用交互终端。请确认安装时未使用 --omit=optional，或重新安装 Pi Studio。"
      : "未找到可用的 PTY 后端：请安装可选依赖 @lydell/node-pty，或安装 python3。";
  return { available: false, backend: "none", reason };
}

function toEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env ?? process.env)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function spawnNodePty(opts: SpawnPtyOptions, mod: NodePtyModule): PtyProcessHandle {
  const term = mod.spawn(opts.file, opts.args, {
    name: "xterm-256color",
    cols: opts.cols,
    rows: opts.rows,
    cwd: opts.cwd,
    env: toEnv(opts.env),
    // Raw Buffers keep non-UTF-8 output intact; Windows ConPTY does not support this option.
    ...(process.platform === "win32" ? {} : { encoding: null })
  });
  let killTimer: NodeJS.Timeout | undefined;
  return {
    backend: "node-pty",
    pid: term.pid,
    write: (data) => {
      try {
        // ConPTY only accepts strings; POSIX accepts either.
        term.write(typeof data === "string" ? data : data.toString("utf8"));
      } catch {
        // PTY already closed.
      }
    },
    resize: (cols, rows) => {
      try {
        term.resize(cols, rows);
      } catch {
        // PTY already closed.
      }
    },
    kill: () => {
      try {
        term.kill();
      } catch {
        // Already exited.
      }
      if (process.platform !== "win32") {
        killTimer = setTimeout(() => {
          try {
            process.kill(term.pid, "SIGKILL");
          } catch {
            // Already exited.
          }
        }, 450);
        killTimer.unref();
      }
    },
    onData: (cb) => {
      term.onData((data) => cb(typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data)));
    },
    onExit: (cb) => {
      term.onExit((e) => {
        if (killTimer) clearTimeout(killTimer);
        cb(typeof e.exitCode === "number" ? e.exitCode : null);
      });
    },
    onError: () => {
      // node-pty reports spawn failures synchronously by throwing from spawn().
    }
  };
}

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

function spawnPythonPty(opts: SpawnPtyOptions, pythonBin: string): PtyProcessHandle {
  const child: ChildProcess = spawn(
    pythonBin,
    ["-u", "-c", PTY_BRIDGE_SCRIPT, JSON.stringify({ cmd: [opts.file, ...opts.args], cwd: opts.cwd, cols: opts.cols, rows: opts.rows })],
    { cwd: opts.cwd, env: opts.env ?? process.env, shell: false, stdio: ["pipe", "pipe", "pipe"] }
  );
  let killTimer: NodeJS.Timeout | undefined;
  const dataListeners: Array<(chunk: Buffer) => void> = [];
  const emit = (d: Buffer | string) => {
    const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
    if (buf.length === 0) return;
    for (const cb of dataListeners) cb(buf);
  };
  child.stdout?.on("data", emit);
  child.stderr?.on("data", emit);
  return {
    backend: "python3",
    pid: child.pid,
    write: (data) => {
      if (!child.stdin?.writable) return;
      const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      child.stdin.write(`${JSON.stringify({ t: "i", d: buf.toString("base64") })}\n`);
    },
    resize: (cols, rows) => {
      if (!child.stdin?.writable) return;
      child.stdin.write(`${JSON.stringify({ t: "r", c: cols, r: rows })}\n`);
    },
    kill: () => {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 450);
      killTimer.unref();
    },
    onData: (cb) => {
      dataListeners.push(cb);
    },
    onExit: (cb) => {
      child.once("exit", (code) => {
        if (killTimer) clearTimeout(killTimer);
        cb(code);
      });
    },
    onError: (cb) => {
      child.once("error", cb);
    }
  };
}

/** Spawn a process attached to a pseudo-terminal using the best available backend. */
export function spawnPtyProcess(opts: SpawnPtyOptions): PtyProcessHandle {
  const capability = getPtyCapability();
  if (!capability.available) {
    throw new Error(capability.reason ?? "当前环境没有可用的终端后端。");
  }
  if (capability.backend === "node-pty") {
    return spawnNodePty(opts, loadNodePty().module!);
  }
  return spawnPythonPty(opts, findPython()!);
}
