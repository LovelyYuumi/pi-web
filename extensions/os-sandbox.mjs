import { spawn } from "node:child_process";

export const OS_SANDBOX_BRIDGE_TITLE = "__PI_STUDIO_OS_SANDBOX_V1__";

const MAX_OUTPUT_BYTES = 50 * 1024;
const SANDBOX_FS_DENY_RE = /operation not permitted|read-only file system|\bEPERM\b|\bEROFS\b|sandbox-exec/i;

const BASH_PARAMETERS = {
  type: "object",
  properties: {
    command: {
      type: "string",
      description: "Bash command to execute"
    },
    timeout: {
      type: "number",
      description: "Timeout in seconds (optional, no default timeout)"
    }
  },
  required: ["command"]
};

function tailBuffer(chunks, maxBytes) {
  const full = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
  if (full.byteLength <= maxBytes) {
    return { text: full.toString("utf8"), truncated: false };
  }
  const sliced = full.subarray(full.byteLength - maxBytes);
  return {
    text: `[Showing last ${Math.round(maxBytes / 1024)}KB of output]\n${sliced.toString("utf8")}`,
    truncated: true
  };
}

function killProcessGroup(child) {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already exited
    }
  }
}

async function callSandboxBridge(ctx, payload, signal) {
  if (!ctx?.ui?.input) return null;
  try {
    const raw = await ctx.ui.input(OS_SANDBOX_BRIDGE_TITLE, JSON.stringify(payload), {
      signal,
      timeout: 15_000
    });
    if (typeof raw !== "string" || !raw.trim()) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function runSpawnedCommand({ spawnFile, spawnArgs, cwd, env, timeoutSec, signal, onUpdate }) {
  return new Promise((resolveRun, rejectRun) => {
    const startedAt = performance.now();
    const chunks = [];
    let totalBytes = 0;
    let lastEmitAt = 0;
    let timedOut = false;
    let aborted = false;

    const child = spawn(spawnFile, spawnArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true
    });

    const onChunk = (buf) => {
      chunks.push(buf);
      totalBytes += buf.byteLength;
      // Keep memory bounded while preserving tail output
      while (totalBytes > MAX_OUTPUT_BYTES * 2 && chunks.length > 1) {
        const dropped = chunks.shift();
        if (dropped) totalBytes -= dropped.byteLength;
      }
      const now = Date.now();
      if (onUpdate && now - lastEmitAt >= 150) {
        lastEmitAt = now;
        const preview = tailBuffer(chunks, MAX_OUTPUT_BYTES).text;
        onUpdate({ content: [{ type: "text", text: preview }] });
      }
    };

    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);

    let timeoutTimer = null;
    if (typeof timeoutSec === "number" && Number.isFinite(timeoutSec) && timeoutSec > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child);
      }, Math.round(timeoutSec * 1000));
    }

    const onAbort = () => {
      aborted = true;
      killProcessGroup(child);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const cleanupListeners = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    child.once("error", (err) => {
      cleanupListeners();
      rejectRun(err);
    });

    child.once("close", (code) => {
      cleanupListeners();
      const { text, truncated } = tailBuffer(chunks, MAX_OUTPUT_BYTES);
      const wallTimeSeconds = Math.round((performance.now() - startedAt) / 100) / 10;
      if (aborted) {
        rejectRun(new Error(text ? `${text}\n\nCommand aborted` : "Command aborted"));
        return;
      }
      if (timedOut) {
        rejectRun(
          new Error(
            text
              ? `${text}\n\nCommand timed out after ${timeoutSec} seconds`
              : `Command timed out after ${timeoutSec} seconds`
          )
        );
        return;
      }
      resolveRun({
        exitCode: typeof code === "number" ? code : 1,
        text,
        truncated,
        wallTimeSeconds
      });
    });
  });
}

function appendStatus(text, status) {
  return text ? `${text}\n\n${status}` : status;
}

export default function (pi) {
  // Only override built-in `bash` on POSIX when Pi Studio's OS Sandbox bridge is enabled.
  if (process.env.PI_STUDIO_OS_SANDBOX !== "1" || process.platform === "win32") {
    return;
  }

  pi.registerTool({
    name: "bash",
    label: "bash",
    description:
      "Execute a bash command in the current working directory. Output is truncated to the last 50KB. When Pi Studio OS Sandbox is active, filesystem writes outside the workspace, sensitive credential reads, and non-allowlisted outbound network access are enforced by the OS kernel.",
    promptSnippet: "Execute a bash command in the current working directory",
    parameters: BASH_PARAMETERS,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const command = typeof params?.command === "string" ? params.command : "";
      const timeoutSec = typeof params?.timeout === "number" ? params.timeout : undefined;
      const cwd = ctx?.cwd || process.cwd();

      const executeAttempt = async (bypassOnce) => {
        const prep = await callSandboxBridge(
          ctx,
          { op: "prepare", command, cwd, bypassOnce },
          signal
        );
        const sandboxed = Boolean(prep?.ok && prep.sandboxed);
        const engine = prep?.ok && prep.engine ? prep.engine : "host";
        const networkMode = prep?.networkMode;
        const profileId = prep?.profileId;
        const spawnFile = prep?.ok && prep.spawnFile ? prep.spawnFile : "/bin/sh";
        const spawnArgs =
          prep?.ok && Array.isArray(prep.spawnArgs) ? prep.spawnArgs : ["-c", command];
        const env = {
          ...process.env,
          ...(prep?.envPatch && typeof prep.envPatch === "object" ? prep.envPatch : {})
        };

        let result;
        let blockedDomains = [];
        try {
          result = await runSpawnedCommand({
            spawnFile,
            spawnArgs,
            cwd,
            env,
            timeoutSec,
            signal,
            onUpdate
          });
        } finally {
          if (profileId) {
            const fin = await callSandboxBridge(ctx, { op: "finish", profileId }, undefined);
            if (fin?.ok && Array.isArray(fin.blockedDomains)) {
              blockedDomains = fin.blockedDomains;
            }
          }
        }
        return { result, sandboxed, engine, networkMode, blockedDomains, bypassedOnce: Boolean(bypassOnce) };
      };

      let attempt = await executeAttempt(false);

      // Interactive rescue when OS sandbox blocked a non-allowlisted domain or outside write.
      if (attempt.sandboxed && attempt.result.exitCode !== 0 && ctx?.ui?.select && !signal?.aborted) {
        const hasNetworkBlock = attempt.blockedDomains.length > 0;
        const hasFsBlock = !hasNetworkBlock && SANDBOX_FS_DENY_RE.test(attempt.result.text);

        if (hasNetworkBlock || hasFsBlock) {
          const primaryHost = attempt.blockedDomains[0];
          const allowDomainChoice = primaryHost ? `允许域名 ${primaryHost}（本会话）并重试` : null;
          const bypassOnceChoice = "仅本次绕过 OS 沙箱放行重试";
          const keepBlockedChoice = "保持拦截";

          const options = allowDomainChoice
            ? [allowDomainChoice, bypassOnceChoice, keepBlockedChoice]
            : [bypassOnceChoice, keepBlockedChoice];
          const title = primaryHost
            ? `OS 沙箱拦截了出网域名 ${primaryHost}`
            : "OS 沙箱拦截了越界文件或系统操作";

          let picked;
          try {
            picked = await ctx.ui.select(title, options, { signal, timeout: 60_000 });
          } catch {
            picked = undefined;
          }

          if (allowDomainChoice && picked === allowDomainChoice) {
            await callSandboxBridge(ctx, { op: "allow_domain", domain: primaryHost }, signal);
            attempt = await executeAttempt(false);
          } else if (picked === bypassOnceChoice) {
            attempt = await executeAttempt(true);
          }
        }
      }

      const { result, sandboxed, engine, networkMode, blockedDomains, bypassedOnce } = attempt;
      let outputText = result.text;
      if (sandboxed && result.exitCode !== 0 && blockedDomains.length > 0) {
        outputText = appendStatus(
          outputText,
          `[OS 沙箱拦截] 未授权出网域名：${blockedDomains.join(", ")}（可在「设置 → 高级与安全 → 沙箱与隔离」加入白名单）`
        );
      }

      const details = {
        exitCode: result.exitCode,
        osSandbox: {
          sandboxed,
          engine,
          ...(networkMode ? { networkMode } : {}),
          ...(blockedDomains.length > 0 ? { blockedDomains } : {}),
          ...(bypassedOnce ? { bypassedOnce: true } : {})
        }
      };

      const structuredContent = {
        output: outputText,
        truncated: result.truncated,
        exit_code: result.exitCode,
        wall_time_seconds: result.wallTimeSeconds
      };

      if (result.exitCode !== 0) {
        return {
          content: [{ type: "text", text: appendStatus(outputText, `Command exited with code ${result.exitCode}`) }],
          details,
          structuredContent,
          isError: true
        };
      }

      return {
        content: [{ type: "text", text: outputText }],
        details,
        structuredContent
      };
    }
  });
}
