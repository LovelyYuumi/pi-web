import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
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
    const subprocess = spawn(file, args, {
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
      if (process.platform === "win32" || !subprocess.pid) return;
      try {
        process.kill(-subprocess.pid, "SIGTERM");
      } catch {
        // The process group may already have exited.
      }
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
