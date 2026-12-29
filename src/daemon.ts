import { setupLocalComputerControls } from "./pi/computer-controls.js";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { openSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerShutdownSignals } from "./platform/process.js";
import { PiBinaryNotFoundError, resolvePiBinary } from "./pi/discovery.js";
import { ensurePiBinary, isPiStudioManagedPath, resolveDaemonPiBinary } from "./pi/install.js";
import { UsageQueries } from "./pi/usage-queries.js";
import { ProviderAuthManager } from "./pi/provider-auth.js";
import {
  ProviderQuotaManager,
  type ProviderQuotaManagerOptions
} from "./pi/provider-quota.js";
import { readPackageVersion } from "./cli/update.js";
import { AuthManager } from "./server/auth.js";
import { computeServerBuildId } from "./server/build-fingerprint.js";
import { PiWebHttpServer } from "./server/http-server.js";
import type { StudioUpdateOptions } from "./server/studio-update.js";
import { RuntimeManager } from "./server/runtime-manager.js";
import { TerminalManager } from "./server/terminal-manager.js";
import {
  getBrowserSessionsPath,
  getDaemonLogPath,
  getProjectsStorePath,
  removeDaemonFiles,
  resolveStateDir,
  withStartupLock,
  writeControlToken,
  writeDaemonInfo
} from "./server/state-files.js";

export interface StartServerOptions {
  preferredPort?: number;
  strictPort?: boolean;
  restartPort?: number;
  piBin?: string;
  idleTimeoutMs?: number;
  maxIdleRuntimes?: number;
  unusedDraftIdleTimeoutMs?: number;
  sessionDirOverride?: string;
  agentDirOverride?: string;
  offline?: boolean;
  approveMode?: "approve" | "no-approve";
  stateDir?: string;
  writeStateFiles?: boolean;
  autoEnableWebSearch?: boolean;
  exitOnStop?: boolean;
  webDistDir?: string;
  launchedBy?: "cli" | "desktop";
  buildId?: string;
  getCurrentBuildId?: () => string;
  updateOverrides?: Pick<StudioUpdateOptions, "check" | "install">;
  quotaOverrides?: Partial<
    Pick<ProviderQuotaManagerOptions, "httpRequest" | "codexHomeOverride">
  >;
  onRequestRestart?: (opts: { handoffCode: string; projectId?: string; piBin?: string }) => Promise<void>;
}

export interface StartedServer {
  instanceId: string;
  port: number;
  url: string;
  piBin: string;
  piVersion: string;
  auth: AuthManager;
  runtimes: RuntimeManager;
  httpServer: PiWebHttpServer;
  stop: (opts?: { restarting?: boolean; revokeSessions?: boolean }) => Promise<void>;
}

export async function startPiWebServer(options: StartServerOptions = {}): Promise<StartedServer> {
  const resolvedStateDir =
    options.writeStateFiles !== false ? options.stateDir || resolveStateDir() : undefined;
  const standaloneStateDir = resolvedStateDir ?? options.stateDir;
  const launchedBy = options.launchedBy ?? (process.env.PI_STUDIO_DESKTOP === "1" ? "desktop" : "cli");
  let piInfo;
  try {
    piInfo = standaloneStateDir && !options.piBin
      ? resolveDaemonPiBinary(standaloneStateDir)
      : resolvePiBinary(options.piBin);
  } catch (err) {
    if (launchedBy === "desktop" && standaloneStateDir && !options.piBin && err instanceof PiBinaryNotFoundError) {
      piInfo = await ensurePiBinary(standaloneStateDir, { offline: options.offline });
    } else {
      throw err;
    }
  }
  const instanceId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const buildId = options.buildId || computeServerBuildId();
  const idleTimeoutMs = options.idleTimeoutMs ?? 15 * 60 * 1000;
  const preferredPort = options.preferredPort ?? 4721;

  if (options.writeStateFiles !== false || options.agentDirOverride) await setupLocalComputerControls(options.agentDirOverride);

  const auth = new AuthManager({
    sessionsFilePath: resolvedStateDir ? getBrowserSessionsPath(resolvedStateDir) : undefined
  });
  const providerAuth = new ProviderAuthManager({
    piBin: piInfo.path,
    agentDirOverride: options.agentDirOverride
  });
  const usageQueries = new UsageQueries(options.agentDirOverride);
  const providerQuota = new ProviderQuotaManager({
    scanLocalUsage: () => usageQueries.local(),
    piBin: piInfo.path,
    agentDirOverride: options.agentDirOverride,
    stateDir: resolvedStateDir,
    offline: options.offline,
    providerAuth,
    ...options.quotaOverrides
  });
  const terminals = new TerminalManager();
  const runtimes = new RuntimeManager({
    piBin: piInfo.path,
    piVersion: piInfo.version,
    idleTimeoutMs,
    maxIdleRuntimes: options.maxIdleRuntimes,
    unusedDraftIdleTimeoutMs: options.unusedDraftIdleTimeoutMs,
    sessionDirOverride: options.sessionDirOverride,
    agentDirOverride: options.agentDirOverride,
    offline: options.offline,
    approveMode: options.approveMode,
    projectsFilePath: resolvedStateDir ? getProjectsStorePath(resolvedStateDir) : undefined,
    standaloneWorkspaceDir: standaloneStateDir ? join(standaloneStateDir, "standalone-workspace") : undefined
  });

  let stopPromise: Promise<void> | null = null;
  let httpServer: PiWebHttpServer;

  const stop = (stopOptions?: { restarting?: boolean; revokeSessions?: boolean }): Promise<void> => {
    if (stopPromise) {
      if (stopOptions?.revokeSessions) {
        auth.revokeAllSessions();
      }
      return stopPromise;
    }
    stopPromise = (async () => {
      httpServer.markStopping();
      providerAuth.cancelAll();
      if (stopOptions?.revokeSessions) {
        auth.revokeAllSessions();
      } else {
        auth.flushPersistedSessions();
      }
      terminals.disposeAll();
      if (options.writeStateFiles !== false) {
        removeDaemonFiles(instanceId, options.stateDir);
      }
      await runtimes.shutdownAll({ restarting: Boolean(stopOptions?.restarting) });
      await httpServer.close();
      if (!stopOptions?.revokeSessions) {
        auth.revokeAllSessions({ keepPersisted: true });
      }
    })();
    return stopPromise;
  };

  httpServer = new PiWebHttpServer({
    preferredPort: options.restartPort ?? preferredPort,
    strictPort: options.restartPort !== undefined || options.strictPort,
    instanceId,
    startedAt,
    buildId,
    getCurrentBuildId: options.getCurrentBuildId,
    piBin: piInfo.path,
    piVersion: piInfo.version,
    piWarning: piInfo.warning,
    stateDir: resolvedStateDir,
    offline: options.offline,
    updateOverrides: options.updateOverrides,
    auth,
    runtimes,
    providerAuth,
    providerQuota,
    usageQueries,
    terminals,
    webDistDir: options.webDistDir,
    launchedBy: options.launchedBy ?? (process.env.PI_STUDIO_DESKTOP === "1" ? "desktop" : "cli"),
    onRequestStop: async (stopOptions) => {
      await stop(stopOptions);
      if (options.exitOnStop || process.send) {
        // Give HTTP response a tick to flush before exiting daemon process
        setTimeout(() => process.exit(0), 60).unref();
      }
    },
    onRequestRestart: options.onRequestRestart
  });

  const port = await httpServer.listen();
  runtimes.setDaemonPort(port);
  if (options.autoEnableWebSearch && !options.offline) {
    httpServer.ensureDefaultWebSearch();
    httpServer.startMemoryScheduler();
  }
  if (options.writeStateFiles !== false && !options.offline) {
    httpServer.startQuotaHistorySampler();
  }

  if (options.writeStateFiles !== false) {
    const stateDir = options.stateDir || resolveStateDir();
    const launchedBy = options.launchedBy ?? (process.env.PI_STUDIO_DESKTOP === "1" ? "desktop" : "cli");
    writeControlToken(auth.controlToken, stateDir);
    writeDaemonInfo(
      {
        pid: process.pid,
        port,
        host: "127.0.0.1",
        instanceId,
        startedAt,
        version: readPackageVersion(),
        launchedBy,
        piBin: piInfo.path,
        piVersion: piInfo.version,
        idleTimeoutMs,
        buildId,
        strictPort: options.strictPort,
        offline: options.offline,
        approveMode: options.approveMode,
        sessionDirOverride: options.sessionDirOverride,
        agentDirOverride: options.agentDirOverride
      },
      stateDir
    );
  }

  return {
    instanceId,
    port,
    url: httpServer.baseUrl,
    piBin: piInfo.path,
    piVersion: piInfo.version,
    auth,
    runtimes,
    httpServer,
    stop
  };
}

function parseDaemonArgs(argv: string[]): StartServerOptions {
  const opts: StartServerOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--port" && argv[i + 1]) {
      opts.preferredPort = Number(argv[++i]);
      opts.strictPort = true;
    } else if (arg === "--preferred-port" && argv[i + 1]) {
      opts.preferredPort = Number(argv[++i]);
    } else if (arg === "--restart-port" && argv[i + 1]) {
      opts.restartPort = Number(argv[++i]);
    } else if (arg === "--pi-bin" && argv[i + 1]) {
      opts.piBin = argv[++i];
    } else if (arg === "--idle-timeout-ms" && argv[i + 1]) {
      opts.idleTimeoutMs = Number(argv[++i]);
    } else if (arg === "--session-dir" && argv[i + 1]) {
      opts.sessionDirOverride = argv[++i];
    } else if (arg === "--agent-dir" && argv[i + 1]) {
      opts.agentDirOverride = argv[++i];
    } else if (arg === "--state-dir" && argv[i + 1]) {
      opts.stateDir = argv[++i];
    } else if (arg === "--offline") {
      opts.offline = true;
    } else if (arg === "--approve") {
      opts.approveMode = "approve";
    } else if (arg === "--no-approve") {
      opts.approveMode = "no-approve";
    } else if (arg === "--launched-by" && argv[i + 1]) {
      const source = argv[++i];
      if (source === "cli" || source === "desktop") opts.launchedBy = source;
    }
  }
  return opts;
}

const isMain = (() => {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(arg)).href;
  } catch {
    return import.meta.url === pathToFileURL(resolve(arg)).href;
  }
})();

/**
 * Rebuild daemon argv for a graceful restart.
 * Drops any previous `--pi-bin` that pointed to a Pi Studio managed Pi binary/link so the
 * newly restarted daemon automatically picks up an upgraded managed Pi baseline, while
 * preserving explicit user-supplied `--pi-bin` paths.
 */
export function buildRestartDaemonArgs(
  rawArgs: string[],
  stateDir: string,
  overridePiBin?: string,
  isManagedPath: (p: string, dir: string) => boolean = (p, dir) => isPiStudioManagedPath(p, dir)
): string[] {
  const nextArgs: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg === "--restart-port") {
      i++;
      continue;
    }
    if (arg === "--pi-bin") {
      const val = rawArgs[i + 1];
      i++;
      if (!overridePiBin && val && !isManagedPath(val, stateDir)) {
        nextArgs.push("--pi-bin", val);
      }
      continue;
    }
    if (arg.startsWith("--pi-bin=")) {
      const val = arg.slice("--pi-bin=".length);
      if (!overridePiBin && val && !isManagedPath(val, stateDir)) {
        nextArgs.push(arg);
      }
      continue;
    }
    nextArgs.push(arg);
  }
  if (overridePiBin) {
    nextArgs.push("--pi-bin", overridePiBin);
  }
  return nextArgs;
}

if (isMain) {
  const opts = parseDaemonArgs(process.argv.slice(2));
  const stateDir = opts.stateDir || resolveStateDir();
  opts.stateDir = stateDir;
  opts.writeStateFiles = true;
  opts.autoEnableWebSearch = !opts.offline;
  opts.exitOnStop = true;

  let startedRef: StartedServer | null = null;
  let restarting = false;

  opts.onRequestRestart = async ({ handoffCode, projectId, piBin: overridePiBin }) => {
    if (restarting || !startedRef) return;
    const current = startedRef;
    restarting = true;
    let stopping = false;
    try {
      await withStartupLock(stateDir, async () => {
        stopping = true;
        await current.stop({ restarting: true });
        const daemonScript = getDaemonScriptPath();
        const logPath = getDaemonLogPath(stateDir);
        const logFd = openSync(logPath, "a", 0o600);
        const nextArgs = buildRestartDaemonArgs(process.argv.slice(2), stateDir, overridePiBin);
        // The handoff is redeemed at this exact origin, including any fallback port.
        const childArgs = [daemonScript, ...nextArgs, "--restart-port", String(current.port)];

        await new Promise<void>((resolveSpawn, rejectSpawn) => {
          const child = spawn(process.execPath, childArgs, {
            detached: true,
            windowsHide: true,
            stdio: ["ignore", logFd, logFd, "ipc"],
            env: process.env
          });

          let readySeen = false;
          const timeout = setTimeout(() => {
            cleanup();
            rejectSpawn(new Error("重启后台服务超时"));
          }, 12_000);

          const onMessage = (msg: unknown) => {
            if (!msg || typeof msg !== "object") return;
            const rec = msg as Record<string, unknown>;
            if (rec.type === "ready" && !readySeen) {
              readySeen = true;
              child.send({ type: "seed_handoff", code: handoffCode, projectId });
            } else if (rec.type === "handoff_seeded") {
              cleanup();
              child.disconnect();
              child.unref();
              resolveSpawn();
            } else if (rec.type === "error") {
              cleanup();
              rejectSpawn(new Error(String(rec.error || "重启后台服务失败")));
            }
          };

          const onExit = (code: number | null) => {
            cleanup();
            rejectSpawn(new Error(`重启后新后台进程提前退出 (code=${code ?? "null"})`));
          };

          const cleanup = () => {
            clearTimeout(timeout);
            child.off("message", onMessage);
            child.off("exit", onExit);
          };

          child.on("message", onMessage);
          child.once("exit", onExit);
        });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[Pi Studio daemon restart] ${msg}\n`);
    } finally {
      if (stopping) setTimeout(() => process.exit(0), 60).unref();
      else restarting = false;
    }
  };

  startPiWebServer(opts)
    .then((started) => {
      startedRef = started;
      process.on("message", (msg: unknown) => {
        if (!msg || typeof msg !== "object") return;
        const rec = msg as Record<string, unknown>;
        if (rec.type === "seed_handoff" && typeof rec.code === "string") {
          started.auth.seedHandoff(
            rec.code,
            typeof rec.projectId === "string" ? rec.projectId : undefined,
            30_000
          );
          if (typeof process.send === "function") {
            process.send({ type: "handoff_seeded" });
          }
        }
      });

      if (typeof process.send === "function") {
        process.send({ type: "ready", port: started.port, instanceId: started.instanceId });
      }
      const handleSignal = () => {
        void started.stop().finally(() => process.exit(0));
      };
      registerShutdownSignals(handleSignal);
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (typeof process.send === "function") {
        process.send({ type: "error", error: msg });
      }
      process.stderr.write(`[Pi Studio daemon] ${msg}\n`);
      process.exit(1);
    });
}

export function getDaemonScriptPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "daemon.js");
}
