import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { resolvePiInvocation } from "../platform/pi-spawn.js";
import { killPidTree } from "../platform/process.js";
import { attachJsonlLineReader } from "./jsonl.js";

interface SetupProcessOptions {
  env?: NodeJS.ProcessEnv;
  onResultLine?: (line: string) => void;
  onStdout?: (chunk: Buffer) => void;
}

export function runSetupProcess(
  file: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  { env, onResultLine, onStdout }: SetupProcessOptions = {}
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    // Windows cannot run .cmd shims or JS entry files directly without a shell; POSIX is a no-op.
    const invocation = resolvePiInvocation(file, args);
    const subprocess = spawn(invocation.file, invocation.args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", onStdout ? "pipe" : "ignore", "ignore", onResultLine ? "pipe" : "ignore"],
      signal,
      // Stop the installer and its subprocesses together on cancellation.
      detached: process.platform !== "win32",
      windowsHide: true
    });
    if (onStdout) subprocess.stdout?.on("data", onStdout);
    const resultPipe = subprocess.stdio[3] as NodeJS.ReadableStream | null;
    const detach = resultPipe && onResultLine ? attachJsonlLineReader(resultPipe, onResultLine) : undefined;
    const stopGroup = () => {
      if (!subprocess.pid) return;
      // POSIX: signal the detached process group. Windows: taskkill the whole tree.
      killPidTree(subprocess.pid, { killGroup: true });
    };
    signal.addEventListener("abort", stopGroup, { once: true });
    subprocess.on("error", () => {});
    subprocess.once("close", (code) => {
      detach?.();
      signal.removeEventListener("abort", stopGroup);
      resolve(code === 0 && !signal.aborted);
    });
  });
}

export function npmCommand(args: string[]): { file: string; args: string[] } {
  if (process.platform !== "win32") return { file: "npm", args };
  // The Windows npm command is a .cmd shim. Run its JS entry point without a shell.
  const npmEntry = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return { file: process.execPath, args: [npmEntry, ...args] };
}
