#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, openSync, realpathSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { formatDoctorReport, runDoctorChecks } from "./cli/doctor.js";
import { c, cliUsage, renderBanner, renderCard, renderHelp, stripAnsi, validateCommandFlag, type CliCommand } from "./cli/format.js";
import { renderBar } from "./cli/progress.js";
import { getPackageRoot, readPackageVersion, runUpdateCommand } from "./cli/update.js";
import { runSetupProcess } from "./pi/setup-process.js";
import { getDaemonScriptPath, startPiWebServer } from "./daemon.js";
import { isPiVersionBelowReference, REFERENCE_PI_VERSION } from "./pi/discovery.js";
import { setupLocalComputerControls } from "./pi/computer-controls.js";
import {
  ensurePiBinary,
  exposeManagedPiOnPath,
  getManagedPiBinaryPath,
  isManagedPiBinaryPath,
  isPiStudioManagedPath,
  MANAGED_PI_VERSION
} from "./pi/install.js";
import { launchDesktopApp } from "./platform/desktop-app.js";
import { openBrowserUrl } from "./platform/open-url.js";
import { computeServerBuildId } from "./server/build-fingerprint.js";
import {
  getBrowserSessionsPath,
  getDaemonLogPath,
  readControlToken,
  readDaemonInfo,
  removeDaemonFiles,
  resolveStateDir,
  withStartupLock
} from "./server/state-files.js";
import type { ActiveSessionSummary, DaemonInfo, DaemonStatusPayload, RegisteredProject } from "./shared/types.js";

interface ParsedCli {
  command: CliCommand | "help" | "version";
  helpTopic?: CliCommand;
  targetDir: string;
  implicitTargetDir: boolean;
  openApp: boolean;
  noOpen: boolean;
  port?: number;
  preferredPort?: number;
  piBin?: string;
  idleTimeoutMinutes: number;
  idleTimeoutSpecified: boolean;
  foreground: boolean;
  force: boolean;
  revokeSessions: boolean;
  checkOnly: boolean;
  yes: boolean;
  json: boolean;
  network: boolean;
  approveMode?: "approve" | "no-approve";
  sessionDirOverride?: string;
  agentDirOverride?: string;
  offline: boolean;
  preferManaged: boolean;
}

function parseCliArgs(argv: string[]): ParsedCli {
  let command: ParsedCli["command"] = "open";
  let positionalDir: string | undefined;
  let openApp = false;
  let noOpen = false;
  let port: number | undefined;
  let piBin: string | undefined;
  let idleTimeoutMinutes = 15;
  let idleTimeoutSpecified = false;
  let foreground = false;
  let force = false;
  let revokeSessions = false;
  let checkOnly = false;
  let yes = false;
  let json = false;
  let network = false;
  let approveMode: "approve" | "no-approve" | undefined;
  let sessionDirOverride: string | undefined;
  let agentDirOverride: string | undefined;
  let offline = false;
  let preferManaged = false;

  const args = [...argv];
  let helpTopic: CliCommand | undefined;
  const first = args[0];
  if (first === "help") {
    args.shift();
    command = "help";
    const topic = args.shift();
    if (topic && !Object.hasOwn(cliUsage, topic)) throw new Error(`未知帮助主题：${topic}`);
    helpTopic = topic as CliCommand | undefined;
    if (args.length) throw new Error("用法：piw help [命令]");
  } else if (first && first !== "open" && Object.hasOwn(cliUsage, first)) {
    command = args.shift() as CliCommand;
    helpTopic = command;
  }
  let pathsOnly = false;
  const readValue = (index: number) => {
    const value = args[index + 1];
    if (!value || value.startsWith("-")) throw new Error(`${args[index]} 缺少参数值。`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (pathsOnly) {
      if (positionalDir) throw new Error("piw 一次只接受一个项目目录。");
      positionalDir = a;
      continue;
    }
    if (a === "--") { pathsOnly = true; continue; }
    if (command !== "help" && command !== "version" && a.startsWith("-")) validateCommandFlag(command, a);
    if (a === "-h" || a === "--help") {
      command = "help";
    } else if (a === "-v" || a === "--version") {
      command = "version";
    } else if (a === "--app") {
      openApp = true;
    } else if (a === "--no-open") {
      noOpen = true;
    } else if (a === "--foreground") {
      foreground = true;
    } else if (a === "--force") {
      force = true;
    } else if (a === "--check") {
      checkOnly = true;
    } else if (a === "-y" || a === "--yes") {
      yes = true;
    } else if (a === "--json") {
      json = true;
    } else if (a === "--network") {
      network = true;
    } else if (a === "--offline") {
      offline = true;
    } else if (a === "--revoke") {
      revokeSessions = true;
    } else if (a === "--managed") {
      preferManaged = true;
    } else if (a === "--approve") {
      approveMode = "approve";
    } else if (a === "--no-approve") {
      approveMode = "no-approve";
    } else if (a === "--port") {
      const val = Number(readValue(i++));
      if (!Number.isInteger(val) || val < 0 || val > 65535) {
        throw new Error("无效的 --port 端口号（需为 0~65535 的整数）。");
      }
      port = val;
    } else if (a === "--pi-bin") {
      piBin = readValue(i++);
    } else if (a === "--idle-timeout") {
      const val = Number(readValue(i++));
      if (!Number.isFinite(val) || val < 0) {
        throw new Error("--idle-timeout 需为大于等于 0 的分钟数。");
      }
      idleTimeoutMinutes = val;
      idleTimeoutSpecified = true;
    } else if (a === "--session-dir") {
      sessionDirOverride = readValue(i++);
    } else if (a === "--agent-dir") {
      agentDirOverride = readValue(i++);
    } else if (a.startsWith("-")) {
      throw new Error(`未知参数：${a}（运行 \`piw --help\` 查看支持的选项）`);
    } else if (!positionalDir) {
      positionalDir = a;
    } else {
      throw new Error(`多余的位置参数：${a}（piw 一次只接受一个项目目录）`);
    }
  }

  if (positionalDir && command !== "open" && command !== "help" && command !== "version") {
    throw new Error(`piw ${command} 不接受项目目录参数。`);
  }
  return {
    command,
    helpTopic,
    targetDir: resolve(positionalDir || process.cwd()),
    implicitTargetDir: !positionalDir,
    openApp,
    noOpen,
    port,
    piBin,
    idleTimeoutMinutes,
    idleTimeoutSpecified,
    foreground,
    force,
    revokeSessions,
    checkOnly,
    yes,
    json,
    network,
    approveMode,
    sessionDirOverride,
    agentDirOverride,
    offline,
    preferManaged
  };
}

function internalRequest<T = unknown>(
  port: number,
  token: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<{ status: number; data: T }> {
  return new Promise((resolveReq, rejectReq) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        timeout: 4000,
        headers: {
          Host: `127.0.0.1:${port}`,
          "x-pi-web-control": token,
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload)
              }
            : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const parsed = text ? (JSON.parse(text) as T) : ({} as T);
            resolveReq({ status: res.statusCode || 500, data: parsed });
          } catch {
            rejectReq(new Error(`无法解析服务响应 (status=${res.statusCode})`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("连接本地服务超时"));
    });
    req.on("error", (err) => rejectReq(err));
    if (payload) req.write(payload);
    req.end();
  });
}

interface LiveDaemonHandle {
  info: DaemonInfo;
  token: string;
  healthBuildId?: string;
}

async function probeLiveDaemon(stateDir: string): Promise<LiveDaemonHandle | null> {
  const info = readDaemonInfo(stateDir);
  const token = readControlToken(stateDir);
  if (!info || !token) return null;
  try {
    const res = await internalRequest<{ ok?: boolean; instanceId?: string; buildId?: string }>(
      info.port,
      token,
      "GET",
      "/internal/health"
    );
    if (res.status === 200 && res.data?.ok && res.data.instanceId === info.instanceId) {
      return {
        info,
        token,
        healthBuildId: typeof res.data.buildId === "string" ? res.data.buildId : info.buildId
      };
    }
  } catch {
    // Stale or unreachable: never kill old PID; clean up stale metadata only.
  }
  return null;
}

function mergeParsedWithDaemonInfo(parsed: ParsedCli, prev: DaemonInfo): ParsedCli {
  return {
    ...parsed,
    port: parsed.port ?? (prev.strictPort ? prev.port : undefined),
    preferredPort: parsed.port === undefined && !prev.strictPort ? prev.port : parsed.preferredPort,
    piBin: parsed.piBin ?? prev.piBin,
    idleTimeoutMinutes: parsed.idleTimeoutSpecified
      ? parsed.idleTimeoutMinutes
      : Number.isFinite(prev.idleTimeoutMs)
        ? prev.idleTimeoutMs / 60_000
        : parsed.idleTimeoutMinutes,
    sessionDirOverride: parsed.sessionDirOverride ?? prev.sessionDirOverride,
    agentDirOverride: parsed.agentDirOverride ?? prev.agentDirOverride,
    approveMode: parsed.approveMode ?? prev.approveMode,
    offline: parsed.offline || Boolean(prev.offline)
  };
}

async function stopDaemonAndWait(
  live: LiveDaemonHandle,
  stateDir: string,
  force: boolean,
  options?: { restarting?: boolean; revokeSessions?: boolean }
): Promise<{ ok: true } | { ok: false; error: string }> {
  const stopRes = await internalRequest<{ stopping?: boolean; error?: string }>(
    live.info.port,
    live.token,
    "POST",
    "/internal/shutdown",
    {
      force,
      ...(options?.restarting ? { restarting: true } : {}),
      ...(options?.revokeSessions ? { revokeSessions: true } : {})
    }
  );
  if (stopRes.status !== 200) {
    return {
      ok: false,
      error: stopRes.data?.error || `HTTP ${stopRes.status}`
    };
  }

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      await internalRequest<{ ok?: boolean }>(live.info.port, live.token, "GET", "/internal/health");
      await new Promise((r) => setTimeout(r, 60));
    } catch {
      break;
    }
  }
  await new Promise((r) => setTimeout(r, 80));
  removeDaemonFiles(live.info.instanceId, stateDir);
  return { ok: true };
}

async function spawnDetachedDaemon(
  parsed: ParsedCli,
  stateDir: string
): Promise<LiveDaemonHandle> {
  const daemonScript = getDaemonScriptPath();
  const logPath = getDaemonLogPath(stateDir);
  const logFd = openSync(logPath, "a", 0o600);

  const daemonArgs = [
    daemonScript,
    "--state-dir",
    stateDir,
    "--idle-timeout-ms",
    String(Math.round(parsed.idleTimeoutMinutes * 60_000))
  ];
  if (parsed.port !== undefined) {
    daemonArgs.push("--port", String(parsed.port));
  } else {
    daemonArgs.push("--preferred-port", String(parsed.preferredPort ?? 4721));
  }
  if (parsed.piBin) daemonArgs.push("--pi-bin", parsed.piBin);
  if (parsed.sessionDirOverride) daemonArgs.push("--session-dir", parsed.sessionDirOverride);
  if (parsed.agentDirOverride) daemonArgs.push("--agent-dir", parsed.agentDirOverride);
  if (parsed.offline) daemonArgs.push("--offline");
  if (parsed.approveMode === "approve") daemonArgs.push("--approve");
  if (parsed.approveMode === "no-approve") daemonArgs.push("--no-approve");

  await new Promise<void>((resolveReady, rejectReady) => {
    const child = spawn(process.execPath, daemonArgs, {
      detached: true,
      windowsHide: true,
      stdio: ["ignore", logFd, logFd, "ipc"],
      env: process.env
    });

    const timeout = setTimeout(() => {
      cleanup();
      rejectReady(new Error(`后台服务启动超时，请查看日志：${logPath}`));
    }, 10_000);

    const onMessage = (msg: unknown) => {
      if (msg && typeof msg === "object") {
        const rec = msg as Record<string, unknown>;
        if (rec.type === "ready") {
          cleanup();
          child.disconnect();
          child.unref();
          resolveReady();
        } else if (rec.type === "error") {
          cleanup();
          rejectReady(new Error(String(rec.error || "后台服务启动失败")));
        }
      }
    };

    const onExit = (code: number | null) => {
      cleanup();
      rejectReady(new Error(`后台服务提前退出 (code=${code ?? "null"})，请查看日志：${logPath}`));
    };

    const cleanup = () => {
      clearTimeout(timeout);
      child.off("message", onMessage);
      child.off("exit", onExit);
    };

    child.on("message", onMessage);
    child.once("exit", onExit);
  });

  const live = await probeLiveDaemon(stateDir);
  if (!live) {
    throw new Error("后台服务已启动但无法通过健康检查。");
  }
  return live;
}



async function promptConfirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise<string>((resolveAns) => {
      rl.question(question, (ans) => resolveAns(ans));
    });
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function handleStatus(stateDir: string, json: boolean): Promise<number> {
  const version = readPackageVersion();
  const live = await probeLiveDaemon(stateDir);
  if (!live) {
    if (json) {
      process.stdout.write(JSON.stringify({ running: false, cliVersion: version }) + "\n");
      return 0;
    }
    process.stdout.write(`${renderBanner(version)}\n`);
    process.stdout.write(
      renderCard("服务状态", [
        { label: "状态", value: c.muted("未运行") },
        { label: "启动命令", value: c.brand("piw") }
      ])
    );
    return 0;
  }
  const res = await internalRequest<DaemonStatusPayload>(
    live.info.port,
    live.token,
    "GET",
    "/internal/status"
  );
  if (res.status !== 200) {
    process.stderr.write(`${c.err(`获取服务状态失败 (HTTP ${res.status})`)}\n`);
    return 1;
  }
  const s = res.data;
  const currentBuildId = computeServerBuildId();
  const runningBuildId = live.healthBuildId || s.buildId;
  const isStale = Boolean(
    s.staleBuild ||
      (runningBuildId && currentBuildId !== "unknown" && runningBuildId !== currentBuildId)
  );
  if (json) {
    process.stdout.write(JSON.stringify({
      running: true, cliVersion: version, pid: s.pid, port: s.port, url: s.url, piVersion: s.piVersion,
      buildId: runningBuildId, staleBuild: isStale, projectCount: s.projects.length,
      activeSessions: s.activeSessions.length, busySessions: s.busySessions.length
    }) + "\n");
    return 0;
  }
  process.stdout.write(`${renderBanner(version)}\n`);
  const rows = [
    { label: "状态", value: isStale ? c.warn("● 运行中（本地代码已更新，建议重启）") : c.ok("● 运行中") },
    { label: "地址", value: c.brand(s.url || "") },
    { label: "PID", value: String(s.pid || "") },
    {
      label: "Pi CLI",
      value: `${s.piBin} (${s.piWarning ? c.warn(`v${s.piVersion}`) : `v${s.piVersion}`}${s.piUsingManaged ? " · 托管" : ""})`
    },
    { label: "启动时间", value: s.startedAt || "" },
    { label: "已打开项目", value: `${s.projects.length} 个` },
    {
      label: "活跃会话",
      value: `${s.activeSessions.length} 个（运行/等待中 ${s.busySessions.length} 个${
        s.activeAutomationRuns ? `，含定时巡检 ${s.activeAutomationRuns} 个` : ""
      }）`
    }
  ];
  if (s.piWarning) {
    rows.push({
      label: "Pi 升级建议",
      value: c.warn(
        `参考版本 v${s.piReferenceVersion || REFERENCE_PI_VERSION}；可运行 npm install -g @earendil-works/pi-coding-agent@latest --registry=https://registry.npmjs.org 或 piw setup --managed && piw restart`
      )
    });
  }
  if (isStale) {
    rows.push({
      label: "版本差异",
      value: `${c.warn(runningBuildId || "unknown")} → ${c.ok(currentBuildId)}（运行 ${c.brand("piw restart")}）`
    });
  }
  process.stdout.write(renderCard("Pi Studio 本地服务运行中", rows));
  if (s.projects.length > 0) {
    process.stdout.write(`${c.bold("项目列表")}\n`);
    for (const p of s.projects) {
      process.stdout.write(`  ${c.brand("•")} ${c.bold(p.name)} ${c.dim(`(${p.cwd})`)}\n`);
    }
  }
  if (s.activeSessions.length > 0) {
    process.stdout.write(`${c.bold("活跃会话")}\n`);
    for (const sess of s.activeSessions) {
      const badge =
        sess.status === "running"
          ? c.brand("[运行中]")
          : sess.status === "waiting_input"
            ? c.warn("[等待输入]")
            : sess.status === "crashed"
              ? c.err("[已中断]")
              : c.dim("[空闲]");
      process.stdout.write(`  ${badge} ${sess.sessionName || sess.sessionId} ${c.dim(`(${sess.sessionKey})`)}\n`);
    }
  }
  return 0;
}

async function handleStop(stateDir: string, force: boolean, revokeSessions = false): Promise<number> {
  const live = await probeLiveDaemon(stateDir);
  if (!live) {
    removeDaemonFiles(undefined, stateDir);
    if (revokeSessions) {
      rmSync(getBrowserSessionsPath(stateDir), { force: true });
    }
    process.stdout.write(
      `${c.muted(`Pi Studio 本地服务当前未运行（已清理残留状态文件${revokeSessions ? "并吊销已保存浏览器会话" : ""}）。`)}\n`
    );
    return 0;
  }

  const statusRes = await internalRequest<DaemonStatusPayload>(
    live.info.port,
    live.token,
    "GET",
    "/internal/status"
  );
  const busy = statusRes.data?.busySessions || [];
  let effectiveForce = force;

  if (busy.length > 0 && !effectiveForce) {
    process.stdout.write(`${c.warn(`警告：当前仍有 ${busy.length} 个运行中或等待确认的会话：`)}\n`);
    for (const item of busy) {
      process.stdout.write(`  - [${item.status}] ${item.sessionName || item.sessionId}\n`);
    }
    if (!process.stdin.isTTY) {
      process.stderr.write("停止服务将中断上述任务。非交互终端请使用 `piw stop --force` 确认停止。\n");
      return 1;
    }
    const ok = await promptConfirm("停止服务将中断这些 Pi 任务，确定停止吗？[y/N] ");
    if (!ok) {
      process.stdout.write("已取消停止操作。\n");
      return 0;
    }
    effectiveForce = true;
  }

  const stopRes = await stopDaemonAndWait(live, stateDir, effectiveForce, {
    revokeSessions
  });
  if (!stopRes.ok) {
    process.stderr.write(`${c.err(`停止服务失败：${stopRes.error}`)}\n`);
    return 1;
  }
  process.stdout.write(
    `${c.ok("✓")} Pi Studio 本地服务已停止${revokeSessions ? "，并已吊销所有已保存浏览器会话" : ""}。\n`
  );
  return 0;
}

async function handleRestart(parsed: ParsedCli, stateDir: string): Promise<number> {
  const version = readPackageVersion();
  const live = await probeLiveDaemon(stateDir);
  let effectiveForce = parsed.force;

  if (live) {
    const statusRes = await internalRequest<DaemonStatusPayload>(
      live.info.port,
      live.token,
      "GET",
      "/internal/status"
    ).catch(() => null);
    const busy = statusRes?.data?.busySessions || [];
    if (busy.length > 0 && !effectiveForce) {
      process.stdout.write(`${c.warn(`警告：当前仍有 ${busy.length} 个运行中或等待确认的会话：`)}\n`);
      for (const item of busy) {
        process.stdout.write(`  - [${item.status}] ${item.sessionName || item.sessionId}\n`);
      }
      if (!process.stdin.isTTY) {
        process.stderr.write("重启服务将中断上述任务。非交互终端请使用 `piw restart --force` 确认重启。\n");
        return 1;
      }
      const ok = await promptConfirm("重启服务将中断这些 Pi 任务，确定重启吗？[y/N] ");
      if (!ok) {
        process.stdout.write("已取消重启操作。\n");
        return 0;
      }
      effectiveForce = true;
    }
  }

  const nextLive = await withStartupLock(stateDir, async () => {
    const cur = await probeLiveDaemon(stateDir);
    const merged = cur ? mergeParsedWithDaemonInfo(parsed, cur.info) : parsed;
    if (parsed.preferManaged) {
      merged.piBin = (await preparePi(stateDir, { ...merged, piBin: undefined, preferManaged: true })).path;
    } else if (!cur || parsed.piBin) {
      merged.piBin = (await preparePi(stateDir, merged)).path;
    } else if (
      isPiVersionBelowReference(cur.info.piVersion) &&
      (existsSync(getManagedPiBinaryPath(stateDir)) || isPiStudioManagedPath(cur.info.piBin, stateDir))
    ) {
      merged.piBin = (await preparePi(stateDir, { ...merged, piBin: undefined })).path;
    }
    if (cur) {
      const stopRes = await stopDaemonAndWait(cur, stateDir, effectiveForce, { restarting: true });
      if (!stopRes.ok) {
        throw new Error(`停止旧后台服务失败：${stopRes.error}`);
      }
    }
    removeDaemonFiles(undefined, stateDir);
    return spawnDetachedDaemon(merged, stateDir);
  });

  if (!process.stdout.isTTY) {
    process.stdout.write(
      `Pi Studio 本地服务已重启（PID ${nextLive.info.pid}，地址：http://127.0.0.1:${nextLive.info.port}）。\n`
    );
    return 0;
  }

  process.stdout.write(`${renderBanner(version)}\n`);
  process.stdout.write(
    renderCard(live ? "已重启 Pi Studio 本地服务" : "已启动 Pi Studio 本地服务", [
      { label: "状态", value: c.ok("● 运行中") },
      { label: "地址", value: c.brand(`http://127.0.0.1:${nextLive.info.port}`) },
      { label: "PID", value: String(nextLive.info.pid) },
      { label: "Build", value: c.dim(nextLive.info.buildId || "unknown") }
    ])
  );
  return 0;
}

function printOpenReady(
  version: string,
  project: RegisteredProject | null,
  cleanUrl: string,
  openUrl: string,
  pairingCode: string,
  opts: { openedBrowser: boolean; noOpen: boolean; foreground: boolean }
): void {
  if (!process.stdout.isTTY) {
    // Keep clean parseable output in scripts / non-TTY tests
    if (opts.noOpen) {
      const detail = project ? `（项目：${project.name} -> ${project.cwd}）` : "";
      process.stdout.write(`Pi Studio 已就绪${detail}\n`);
      process.stdout.write(`一次性连接链接（60 秒内打开）：${openUrl}\n`);
      process.stdout.write(`一次性配对码（60 秒内有效）：${pairingCode}\n`);
    } else if (opts.openedBrowser) {
      const detail = project ? `（项目：${project.name}）` : "";
      process.stdout.write(`已在浏览器打开 Pi Studio：${cleanUrl}${detail}\n`);
    } else {
      process.stdout.write(`未能自动打开浏览器，请在 60 秒内打开：${openUrl}\n`);
      process.stdout.write(`一次性配对码（60 秒内有效）：${pairingCode}\n`);
    }
    return;
  }

  process.stdout.write(`${renderBanner(version)}\n`);
  const projectRows = project ? [{ label: "项目", value: `${c.bold(project.name)} ${c.dim(`(${project.cwd})`)}` }] : [];
  if (opts.openedBrowser) {
    process.stdout.write(
      renderCard(opts.foreground ? "前台服务已就绪" : "已在浏览器打开 Pi Studio", [
        ...projectRows,
        { label: "访问地址", value: c.brand(cleanUrl) },
        { label: "管理命令", value: c.dim("piw status · piw stop") }
      ])
    );
  } else {
    process.stdout.write(
      renderCard(opts.noOpen ? "服务已就绪（手动访问）" : "未能自动打开浏览器", [
        ...projectRows,
        { label: "一次性连接链接", value: c.brand(openUrl) },
        { label: "备用配对码", value: `${c.ok(c.bold(pairingCode))} ${c.dim("（60 秒内有效）")}` }
      ])
    );
  }
}

function workspaceUrls(url: string, handoffCode: string, projectId?: string) {
  const project = projectId ? `project=${projectId}` : "";
  return {
    cleanUrl: project ? `${url}/#${project}` : `${url}/`,
    openUrl: `${url}/#code=${encodeURIComponent(handoffCode)}${project ? `&${project}` : ""}`
  };
}

async function handleOpen(parsed: ParsedCli, stateDir: string): Promise<number> {
  const version = readPackageVersion();
  if (!existsSync(parsed.targetDir) || !statSync(parsed.targetDir).isDirectory()) {
    process.stderr.write(
      `${c.err(`错误：目录不存在或不是文件夹：${parsed.targetDir}`)}\n` +
        `请切换到有效的项目目录或传入正确的路径：${c.brand("piw /path/to/project")}\n`
    );
    return 1;
  }

  const piInfo = await preparePi(stateDir, parsed);
  if (piInfo.warning) {
    process.stderr.write(`${c.warn(`提示：${piInfo.warning}`)}\n`);
  }

  if (parsed.foreground) {
    const existing = await withStartupLock(stateDir, () => probeLiveDaemon(stateDir));
    if (existing) {
      process.stderr.write(
        `${c.err(`错误：状态目录 ${stateDir} 已有运行中的 Pi Studio 服务（PID ${existing.info.pid}，http://127.0.0.1:${existing.info.port}）。`)}\n` +
          `请先运行 ${c.brand("piw stop")}，或通过 ${c.brand("PI_WEB_STATE_DIR")} 指定独立状态目录后再使用 --foreground。\n`
      );
      return 1;
    }
    const started = await startPiWebServer({
      preferredPort: parsed.port ?? 4721,
      strictPort: parsed.port !== undefined,
      piBin: piInfo.path,
      idleTimeoutMs: Math.round(parsed.idleTimeoutMinutes * 60_000),
      sessionDirOverride: parsed.sessionDirOverride,
      agentDirOverride: parsed.agentDirOverride,
      offline: parsed.offline,
      approveMode: parsed.approveMode,
      stateDir,
      writeStateFiles: true,
      autoEnableWebSearch: !parsed.offline
    });
    const project = started.runtimes.registerProject(parsed.targetDir, parsed.implicitTargetDir);
    const handoff = started.auth.mintHandoff(project?.projectId);
    const { cleanUrl, openUrl } = workspaceUrls(started.url, handoff.handoffCode, project?.projectId);

    const opened = parsed.noOpen
      ? false
      : parsed.openApp
        ? await openDesktopOrBrowser(project?.projectId, openUrl)
        : await openBrowserUrl(openUrl);
    printOpenReady(version, project, cleanUrl, openUrl, handoff.pairingCode, {
      openedBrowser: opened,
      noOpen: parsed.noOpen,
      foreground: true
    });

    await new Promise<void>((resolveWait) => {
      const onSig = () => {
        void started.stop().finally(resolveWait);
      };
      process.once("SIGINT", onSig);
      process.once("SIGTERM", onSig);
    });
    return 0;
  }

  let autoRestarted = false;
  let deferredUpdateBusyCount = 0;

  const live = await withStartupLock(stateDir, async () => {
    const existing = await probeLiveDaemon(stateDir);
    if (existing) {
      const currentBuildId = computeServerBuildId();
      const existingBuildId = existing.healthBuildId || existing.info.buildId || "";
      if (currentBuildId !== "unknown" && existingBuildId !== currentBuildId) {
        const statusRes = await internalRequest<DaemonStatusPayload>(
          existing.info.port,
          existing.token,
          "GET",
          "/internal/status"
        ).catch(() => null);
        const busy: ActiveSessionSummary[] = statusRes?.data?.busySessions || [];
        if (busy.length === 0) {
          const stopped = await stopDaemonAndWait(existing, stateDir, false, { restarting: true });
          if (stopped.ok) {
            autoRestarted = true;
            const merged = mergeParsedWithDaemonInfo(parsed, existing.info);
            if (
              !parsed.piBin &&
              isPiVersionBelowReference(existing.info.piVersion) &&
              (existsSync(getManagedPiBinaryPath(stateDir)) || isPiStudioManagedPath(existing.info.piBin, stateDir))
            ) {
              merged.piBin = piInfo.path;
            }
            removeDaemonFiles(undefined, stateDir);
            return spawnDetachedDaemon(merged, stateDir);
          }
        } else {
          deferredUpdateBusyCount = busy.length;
        }
      }
      return existing;
    }
    removeDaemonFiles(undefined, stateDir);
    return spawnDetachedDaemon({ ...parsed, piBin: piInfo.path }, stateDir);
  });

  if (autoRestarted) {
    process.stdout.write(`${c.ok("✓")} 检测到本地 Pi Studio 构建已更新，已自动重启后台服务。\n`);
  } else if (deferredUpdateBusyCount > 0) {
    process.stdout.write(
      `${c.warn(`提示：检测到本地 Pi Studio 构建已更新，但当前仍有 ${deferredUpdateBusyCount} 个运行中任务，暂保留旧后台服务；任务完成后请运行 \`piw restart\`。`)}\n`
    );
  }

  const openRes = await internalRequest<{
    project: RegisteredProject | null;
    handoffCode: string;
    pairingCode: string;
    url: string;
    error?: string;
  }>(live.info.port, live.token, "POST", "/internal/open-project", {
    cwd: parsed.targetDir,
    implicit: parsed.implicitTargetDir
  });

  if (openRes.status !== 200 || !openRes.data?.handoffCode) {
    process.stderr.write(`${c.err(`打开项目失败：${openRes.data?.error || openRes.status}`)}\n`);
    return 1;
  }

  const { project, handoffCode, pairingCode, url } = openRes.data;
  const { cleanUrl, openUrl } = workspaceUrls(url, handoffCode, project?.projectId);

  if (project?.trustNotice?.status === "untrusted_skipped") {
    process.stdout.write(`${c.warn(`提示：${project.trustNotice.message}`)}\n`);
  }

  const opened = parsed.noOpen
    ? false
    : parsed.openApp
      ? await openDesktopOrBrowser(project?.projectId, openUrl)
      : await openBrowserUrl(openUrl);
  printOpenReady(version, project, cleanUrl, openUrl, pairingCode, {
    openedBrowser: opened,
    noOpen: parsed.noOpen,
    foreground: false
  });
  return 0;
}

async function openDesktopOrBrowser(projectId: string | undefined, fallbackBrowserUrl: string): Promise<boolean> {
  const res = await launchDesktopApp({ projectId });
  if (res.launched) {
    process.stdout.write(`${c.ok("✓")} 已唤起 Pi Studio 桌面端（${res.appPath}）。\n`);
    return true;
  }
  const installHint =
    process.platform === "win32"
      ? "irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.ps1 | iex"
      : "curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.sh | bash";
  process.stdout.write(
    `${c.warn("提示：未检测到已安装的 Pi Studio 桌面端，已改用默认浏览器打开。")}\n` +
      `  安装桌面端：${c.brand(installHint)}\n`
  );
  return openBrowserUrl(fallbackBrowserUrl);
}

function showPiDownloadProgress(done: number, total: number) {
  const safeTotal = Math.max(1, total);
  const pct = Math.min(100, Math.round((done / safeTotal) * 100));
  if (process.stderr.isTTY) {
    const bar = renderBar(pct, 20);
    if (done >= safeTotal) {
      process.stderr.write(
        `\r\x1b[2K  ${c.ok("✓")} ${bar} ${c.ok("100%")}  Pi CLI 下载完成 (${done}/${safeTotal})\n`
      );
    } else {
      process.stderr.write(
        `\r\x1b[2K  ${bar} ${String(pct).padStart(3, " ")}%  Pi CLI 下载进度 (${done}/${safeTotal})`
      );
    }
    return;
  }
  if (done === 1 || done % 5 === 0 || done === total) {
    process.stderr.write(`Pi CLI 下载进度 ${done}/${total}\n`);
  }
}

async function preparePi(stateDir: string, { piBin, offline, preferManaged }: ParsedCli) {
  const info = await ensurePiBinary(stateDir, {
    piBin, offline, preferManaged,
    onInstall: () => process.stderr.write(`正在下载并校验官方 Pi CLI v${MANAGED_PI_VERSION} 发布包…\n`),
    onProgress: showPiDownloadProgress
  });
  if (isManagedPiBinaryPath(info.path, stateDir)) {
    exposeManagedPiOnPath(info.path, stateDir);
  }
  return info;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const version = readPackageVersion();
  const parsed = parseCliArgs(argv);
  if (parsed.command === "help") {
    process.stdout.write(renderHelp(version, parsed.helpTopic));
    return 0;
  }
  if (parsed.command === "version") {
    process.stdout.write(`${version}\n`);
    return 0;
  }
  if (parsed.command === "update") {
    const prevVersion = version;
    const prevBuildId = computeServerBuildId();
    const stateDir = resolveStateDir();
    const isUpdatedOnDisk = () =>
      readPackageVersion() !== prevVersion || computeServerBuildId() !== prevBuildId;

    const code = await runUpdateCommand({
      currentVersion: version,
      checkOnly: parsed.checkOnly,
      yes: parsed.yes,
      confirmPrompt: promptConfirm,
      syncEnvironment: async (onDetail) => {
        const updated = isUpdatedOnDisk();
        const newCliEntry = join(getPackageRoot(), "dist", "cli.js");
        if (!updated || !existsSync(newCliEntry)) {
          return { ok: true, summary: "同步本地运行环境" };
        }
        const setupArgs = [newCliEntry, "setup"];
        if (parsed.agentDirOverride) setupArgs.push("--agent-dir", parsed.agentDirOverride);
        if (parsed.offline) setupArgs.push("--offline");
        if (parsed.preferManaged) setupArgs.push("--managed");
        let output = "";
        const append = (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          output = (output + text).slice(-16_384);
          const last = stripAnsi(text)
            .split(/\r?\n|\r/)
            .map((l) => l.trim())
            .filter(Boolean)
            .at(-1);
          if (last) onDetail?.(last.length > 40 ? `${last.slice(0, 39)}…` : last);
        };
        const ok = await runSetupProcess(
          process.execPath,
          setupArgs,
          getPackageRoot(),
          AbortSignal.timeout(210_000),
          { onStdout: append, onStderr: append }
        );
        const plainLines = stripAnsi(output)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const warnings = plainLines.filter((l) => l.startsWith("提示："));
        const readyLine = plainLines.find((l) => l.startsWith("Pi CLI v"));
        const verMatch = /^Pi CLI (v[^\s（(]+)/.exec(readyLine || "");
        return {
          ok,
          summary: "同步本地运行环境",
          ...(verMatch ? { meta: `Pi CLI ${verMatch[1]!}` } : {}),
          ...(warnings.length > 0 ? { warnings } : {})
        };
      },
      restartDaemon: async (onDetail) => {
        const live = await probeLiveDaemon(stateDir);
        if (!live) {
          return { status: "not_running" };
        }
        const currentBuildId = computeServerBuildId();
        const runningBuildId = live.healthBuildId || live.info.buildId || "";
        if (currentBuildId === "unknown" || runningBuildId === currentBuildId) {
          return { status: "restarted", detail: `127.0.0.1:${live.info.port}` };
        }
        const statusRes = await internalRequest<DaemonStatusPayload>(
          live.info.port,
          live.token,
          "GET",
          "/internal/status"
        ).catch(() => null);
        const busy = statusRes?.data?.busySessions || [];
        if (busy.length > 0) {
          return {
            status: "busy_deferred",
            detail: `当前有 ${busy.length} 个运行中任务，暂未自动重启后台服务；任务完成后请运行 \`piw restart\``
          };
        }
        onDetail?.(`正在重启 127.0.0.1:${live.info.port}`);
        const updated = isUpdatedOnDisk();
        const newCliEntry = join(getPackageRoot(), "dist", "cli.js");
        if (updated && existsSync(newCliEntry)) {
          const restartArgs = [newCliEntry, "restart"];
          if (parsed.agentDirOverride) restartArgs.push("--agent-dir", parsed.agentDirOverride);
          if (parsed.offline) restartArgs.push("--offline");
          const ok = await runSetupProcess(
            process.execPath,
            restartArgs,
            getPackageRoot(),
            AbortSignal.timeout(45_000)
          );
          if (ok) {
            const refreshed = await probeLiveDaemon(stateDir);
            return {
              status: "restarted",
              ...(refreshed ? { detail: `127.0.0.1:${refreshed.info.port}` } : {})
            };
          }
        }
        const fallbackCode = await handleRestart({ ...parsed, force: false }, stateDir);
        return fallbackCode === 0
          ? { status: "restarted" }
          : { status: "failed", detail: "后台服务自动重启未完成，请手动运行 `piw restart`" };
      }
    });
    return code;
  }

  const stateDir = resolveStateDir();
  if (parsed.command === "doctor") {
    const report = await runDoctorChecks({
      version,
      stateDir,
      agentDir: parsed.agentDirOverride,
      piBin: parsed.piBin,
      includeNetwork: parsed.network
    });
    process.stdout.write(formatDoctorReport(report, parsed.json));
    return report.ok ? 0 : 1;
  }
  if (parsed.command === "setup") {
    const pi = await ensurePiBinary(stateDir, {
      piBin: parsed.piBin,
      offline: parsed.offline,
      preferManaged: parsed.preferManaged,
      onInstall: () => process.stderr.write(`正在下载并校验官方 Pi CLI v${MANAGED_PI_VERSION} 发布包…\n`),
      onProgress: showPiDownloadProgress
    });
    const linkRes = isManagedPiBinaryPath(pi.path, stateDir)
      ? exposeManagedPiOnPath(pi.path, stateDir)
      : null;
    const controls = await setupLocalComputerControls(parsed.agentDirOverride);
    process.stdout.write(`浏览器操控：${controls.browserConflict ? "存在配置冲突" : controls.browserEnabled ? controls.browserChannel === "opencli" ? "OpenCLI 已启用，在常用浏览器中启用 Browser Bridge 即可连接" : "Playwright 已启用，连接时在所选浏览器中允许" : "已停用"}。Computer Use：${!controls.driverInstalled ? "缺少可选平台驱动，请用 npm install --include=optional 重新安装发行包" : controls.desktopEnabled ? "已启用，首次使用需授权" : "已停用"}。\n`);
    process.stdout.write(`Pi CLI v${pi.version} 已就绪（${pi.path}）。\n`);
    if (linkRes?.status === "linked" || linkRes?.status === "updated") {
      process.stdout.write(
        linkRes.onPath
          ? `已配置终端命令：可直接运行 \`pi\`（${linkRes.linkPath}）。\n`
          : `已写入终端命令（${linkRes.linkPath}）；将 ${linkRes.binDir} 加入 PATH 后即可直接运行 \`pi\`。\n`
      );
    } else if (linkRes?.status === "unchanged" && linkRes.linkPath && linkRes.onPath) {
      process.stdout.write(`终端命令 \`pi\` 已就绪（${linkRes.linkPath}）。\n`);
    }
    if (pi.warning) {
      process.stdout.write(
        `${c.warn(`提示：${pi.warning}`)}\n` +
          `  升级全局 npm 版：${c.brand("npm install -g @earendil-works/pi-coding-agent@latest --registry=https://registry.npmjs.org")}\n` +
          `  或安装并使用官方独立托管版 (v${MANAGED_PI_VERSION})：${c.brand("piw setup --managed && piw restart")}\n`
      );
    }
    return 0;
  }
  if (parsed.command === "status") {
    return handleStatus(stateDir, parsed.json);
  }
  if (parsed.command === "restart") {
    return handleRestart(parsed, stateDir);
  }
  if (parsed.command === "stop") {
    return handleStop(stateDir, parsed.force, parsed.revokeSessions);
  }
  return handleOpen(parsed, stateDir);
}

function isEntryModule(): boolean {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(arg)).href;
  } catch {
    return import.meta.url === pathToFileURL(resolve(arg)).href;
  }
}

if (isEntryModule()) {
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      process.stderr.write(`${c.err(`错误：${err instanceof Error ? err.message : String(err)}`)}\n`);
      process.exit(1);
    });
}
