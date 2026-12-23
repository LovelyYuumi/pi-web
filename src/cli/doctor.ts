import { computerControlsStatus } from "../pi/computer-controls.js";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { isPiVersionBelowReference, REFERENCE_PI_VERSION, resolveAgentDir, resolvePiBinary } from "../pi/discovery.js";
import { getManagedPiBinaryPath } from "../pi/install.js";
import { httpsJsonRequest, resolveOutboundProxyUrl } from "../pi/net-proxy.js";
import { isSchemaKind, validatePiConfigDocument } from "../pi/schema-validator.js";
import { detectAvailableEditors } from "../platform/editor-ui.js";
import { getPtyCapability } from "../platform/pty.js";
import { computeServerBuildId } from "../server/build-fingerprint.js";
import { loadPersistedProjects } from "../server/projects-store.js";
import { probeAllLanguageServers, readLspSettings } from "../server/lsp-registry.js";
import { probeOsSandboxEngine, readOsSandboxSettings } from "../server/os-sandbox.js";
import { getProjectsStorePath, readControlToken, readDaemonInfo, resolveStateDir } from "../server/state-files.js";
import { c, renderBanner, renderCard } from "./format.js";

export type DoctorCheckStatus = "ok" | "warn" | "error";

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: DoctorCheckStatus;
  summary: string;
  fixHint?: string;
}

export interface DoctorReport {
  ok: boolean;
  piStudioVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  nodeVersion: string;
  networkChecked: boolean;
  checks: DoctorCheckItem[];
}

function redactUrlUserInfo(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = "***";
      parsed.password = "***";
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(/\/\/[^@/]+@/g, "//***@");
  }
}

function parseSemverTuple(raw: string): [number, number, number] {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}

function isNodeSupported(nodeVer: string): boolean {
  const [maj, min] = parseSemverTuple(nodeVer);
  return maj > 20 || (maj === 20 && min >= 11);
}

async function probeLoopbackHealth(
  port: number,
  stateDir: string,
  expectedInstanceId?: string
): Promise<{ reachable: boolean; buildId?: string }> {
  const token = readControlToken(stateDir);
  if (!token) return { reachable: false };
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/internal/health",
        timeout: 2000,
        headers: {
          Host: `127.0.0.1:${port}`,
          "x-pi-web-control": token
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            resolve({ reachable: false });
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              ok?: unknown;
              instanceId?: unknown;
              buildId?: unknown;
            };
            if (parsed.ok !== true) {
              resolve({ reachable: false });
              return;
            }
            if (expectedInstanceId && parsed.instanceId !== expectedInstanceId) {
              resolve({ reachable: false });
              return;
            }
            resolve({
              reachable: true,
              buildId: typeof parsed.buildId === "string" ? parsed.buildId : undefined
            });
          } catch {
            resolve({ reachable: false });
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ reachable: false });
    });
    req.on("error", () => resolve({ reachable: false }));
  });
}

function probeGitVersion(): string | null {
  try {
    const out = execFileSync("git", ["--version"], {
      encoding: "utf8",
      shell: false,
      timeout: 3000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/**
 * Runs local-first environment, daemon, config schema/JSON, and toolchain checks.
 * Never performs outbound network requests unless `includeNetwork` is explicitly `true`.
 */
export async function runDoctorChecks(opts: {
  version: string;
  stateDir?: string;
  agentDir?: string;
  piBin?: string;
  includeNetwork?: boolean;
}): Promise<DoctorReport> {
  const checks: DoctorCheckItem[] = [];
  const stateDir = opts.stateDir ?? resolveStateDir();
  const agentDir = resolveAgentDir(opts.agentDir);
  const includeNetwork = Boolean(opts.includeNetwork);

  // 1. Node.js runtime
  const nodeOk = isNodeSupported(process.versions.node);
  checks.push({
    id: "node",
    label: "Node.js",
    status: nodeOk ? "ok" : "error",
    summary: nodeOk
      ? `v${process.versions.node}（满足 >= 20.11.0 要求）`
      : `v${process.versions.node}（低于最低要求 20.11.0）`,
    ...(!nodeOk ? { fixHint: "升级本机 Node.js 至 20.11+ 或 22 LTS" } : {})
  });

  // 2. Pi CLI binary & reference baseline
  let resolvedPiBinForSchema: string | undefined = opts.piBin;
  let resolvedPiVersionForSchema: string | undefined;
  const managedPath = getManagedPiBinaryPath(stateDir);
  const managedExists = existsSync(managedPath);
  try {
    const piInfo = resolvePiBinary(opts.piBin);
    resolvedPiBinForSchema = piInfo.path;
    resolvedPiVersionForSchema = piInfo.version;
    const belowRef = isPiVersionBelowReference(piInfo.version);
    checks.push({
      id: "pi",
      label: "Pi CLI",
      status: belowRef ? "warn" : "ok",
      summary: belowRef
        ? `v${piInfo.version}（低于推荐基线 ${REFERENCE_PI_VERSION}，入口 ${piInfo.path}）`
        : `v${piInfo.version}（与推荐基线 ${REFERENCE_PI_VERSION} 对齐，入口 ${piInfo.path}）`,
      ...(belowRef
        ? { fixHint: "运行 `piw setup --managed` 切换到托管 Pi CLI，或升级全局 `@earendil-works/pi-coding-agent`" }
        : {})
    });
  } catch {
    if (managedExists) {
      try {
        const managedInfo = resolvePiBinary(managedPath);
        resolvedPiBinForSchema = managedPath;
        resolvedPiVersionForSchema = managedInfo.version;
        checks.push({
          id: "pi",
          label: "Pi CLI",
          status: isPiVersionBelowReference(managedInfo.version) ? "warn" : "ok",
          summary: `托管版本 v${managedInfo.version} 可用（${managedPath}）`
        });
      } catch {
        checks.push({
          id: "pi",
          label: "Pi CLI",
          status: "error",
          summary: "未检测到可用的 Pi CLI 可执行文件",
          fixHint: "运行 `piw setup --managed` 下载官方 Pi CLI，或确认 `pi` 在 PATH 中"
        });
      }
    } else {
      checks.push({
        id: "pi",
        label: "Pi CLI",
        status: "error",
        summary: "未检测到可用的 Pi CLI 可执行文件",
        fixHint: "运行 `piw setup --managed` 下载官方 Pi CLI，或确认 `pi` 在 PATH 中"
      });
    }
  }

  // 3. PTY backend
  const pty = getPtyCapability();
  checks.push({
    id: "pty",
    label: "交互终端 (PTY)",
    status: pty.available ? "ok" : "warn",
    summary: pty.available
      ? `可用（后端：${pty.backend}）`
      : `不可用（${pty.reason || "缺少 node-pty 与 python3 回退"}）`,
    ...(!pty.available ? { fixHint: "安装 `@lydell/node-pty` 预编译依赖或确认系统已安装 `python3`" } : {})
  });

  // 4. Local daemon & build fingerprint consistency
  const daemonInfo = readDaemonInfo(stateDir);
  const diskBuildId = computeServerBuildId();
  if (!daemonInfo) {
    checks.push({
      id: "daemon",
      label: "本地守护进程",
      status: "ok",
      summary: `当前未运行（状态目录：${stateDir}）`
    });
  } else {
    const health = await probeLoopbackHealth(daemonInfo.port, stateDir, daemonInfo.instanceId);
    if (!health.reachable) {
      checks.push({
        id: "daemon",
        label: "本地守护进程",
        status: "warn",
        summary: `发现残留状态元数据（port=${daemonInfo.port}, pid=${daemonInfo.pid}），但环回健康接口不可达`,
        fixHint: "运行 `piw status` 检查或 `piw` 自动清理并重启服务"
      });
    } else {
      const runningBuild = health.buildId || daemonInfo.buildId || "unknown";
      const stale = diskBuildId !== "unknown" && runningBuild !== diskBuildId;
      checks.push({
        id: "daemon",
        label: "本地守护进程",
        status: stale ? "warn" : "ok",
        summary: stale
          ? `运行中（127.0.0.1:${daemonInfo.port}），但构建指纹已过期（running=${runningBuild}, disk=${diskBuildId}）`
          : `健康运行中（127.0.0.1:${daemonInfo.port}, pid=${daemonInfo.pid}, build=${runningBuild}）`,
        ...(stale ? { fixHint: "待会话空闲后运行 `piw restart` 更新到最新构建" } : {})
      });
    }
  }

  const controls = computerControlsStatus(agentDir);
  checks.push({
    id: "computer-controls", label: "浏览器与 Computer Use",
    status: controls.browserConflict || controls.desktopConflict || !controls.driverInstalled ? "warn" : "ok",
    summary: `${controls.browserChannel === "msedge" ? "Edge" : "Chrome"} ${controls.browserConflict ? "配置冲突" : controls.browserEnabled ? "已启用" : "已停用"} · 桌面 ${controls.desktopConflict ? "配置冲突" : controls.desktopEnabled ? "已启用" : "已停用"} · 原生驱动${controls.driverInstalled ? "已安装" : "缺失"}`,
    fixHint: "可在设置 → 浏览器与 Computer Use 中检查连接与系统权限。"
  });
  // 5. Core Pi config JSON parseability & Schema status (never reads or prints secret values)
  const configFiles = ["settings.json", "models.json", "mcp.json", "trust.json"];
  const badConfigs: string[] = [];
  const schemaWarnConfigs: string[] = [];
  let foundConfigs = 0;
  for (const name of configFiles) {
    const p = join(agentDir, name);
    if (!existsSync(p)) continue;
    foundConfigs++;
    try {
      const parsed: unknown = JSON.parse(readFileSync(p, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        badConfigs.push(`${name}(非对象根)`);
        continue;
      }
      const kind = name.replace(/\.json$/, "");
      if (isSchemaKind(kind)) {
        const validation = validatePiConfigDocument({
          file: kind,
          doc: parsed,
          mode: "full",
          piBin: resolvedPiBinForSchema,
          piVersion: resolvedPiVersionForSchema,
          scope: "global"
        });
        if (!validation.valid && validation.errors.length > 0) {
          badConfigs.push(`${name}(Schema 校验失败 ${validation.errors.length} 项)`);
        } else if (validation.warnings.length > 0) {
          schemaWarnConfigs.push(`${name}(Schema 警告 ${validation.warnings.length} 项)`);
        }
      }
    } catch {
      badConfigs.push(`${name}(JSON 语法错误)`);
    }
  }
  checks.push({
    id: "configs",
    label: "Pi 配置文件",
    status: badConfigs.length > 0 ? "error" : schemaWarnConfigs.length > 0 ? "warn" : "ok",
    summary:
      badConfigs.length > 0
        ? `检测到配置解析/Schema 异常：${badConfigs.join("、")}`
        : schemaWarnConfigs.length > 0
          ? `已校验 ${foundConfigs} 份配置文件（均可通过解析，另有 ${schemaWarnConfigs.join("、")}）`
          : foundConfigs > 0
            ? `已检查 ${foundConfigs} 份配置文件（JSON 与 Schema 校验通过，已跳过凭据读取）`
            : `配置目录 ${agentDir} 尚未生成配置文件`,
    ...(badConfigs.length > 0 || schemaWarnConfigs.length > 0
      ? { fixHint: "打开工作台「配置中心 → 源码 JSON」检查字段结构或在终端执行 `piw update --check`" }
      : {})
  });

  // 6. Local Git & Allowlisted External Editors
  const gitVer = probeGitVersion();
  const editors = detectAvailableEditors();
  checks.push({
    id: "tools",
    label: "Git 与编辑器工具链",
    status: gitVer ? "ok" : "warn",
    summary: `${gitVer || "未检测到 git"} · 外部编辑器：${
      editors.length > 0 ? editors.map((e) => e.label).join(" / ") : "无"
    }`,
    ...(!gitVer ? { fixHint: "安装 Git 以启用工作区差异、/review 与后续分支管理能力" } : {})
  });

  // 6b. Language Server Protocol (LSP) Code Intelligence
  const lspSettings = readLspSettings(agentDir);
  const lspProbes = probeAllLanguageServers(process.cwd(), agentDir);
  const availableServers = lspProbes.filter((s) => s.available);
  const missingServers = lspProbes.filter((s) => !s.available);
  checks.push({
    id: "lsp",
    label: "代码智能 (LSP)",
    status: !lspSettings.enabled || availableServers.length > 0 ? "ok" : "warn",
    summary: !lspSettings.enabled
      ? "已在设置中停用（可通过 设置 → 本地服务与通知 重新开启）"
      : availableServers.length > 0
        ? `已就绪 ${availableServers.length}/${lspProbes.length}：${availableServers.map((s) => s.label).join("、")}${lspSettings.postEditDiagnostics ? "（编辑后自动增量报错已开启）" : ""}`
        : "未检测到任何可用的语言服务器，lsp 工具将静默降级为 read/grep",
    ...(lspSettings.enabled && missingServers.length > 0
      ? {
          fixHint: `可选安装其他语言服务器：${missingServers
            .slice(0, 3)
            .map((s) => `${s.label}（${s.installHint || s.languageId}）`)
            .join("；")}`
        }
      : {})
  });

  // 6c. OS-Level Kernel Sandbox
  const sbProbe = probeOsSandboxEngine();
  const sbSettings = readOsSandboxSettings(agentDir);
  checks.push({
    id: "os-sandbox",
    label: "OS 级真沙箱",
    status: sbProbe.available ? "ok" : "warn",
    summary: sbProbe.available
      ? `${sbProbe.engineLabel}（${sbSettings.enabled ? `已默认开启，网络策略：${sbSettings.networkMode}` : "当前已在设置中关闭"}）`
      : sbProbe.detail,
    ...(sbProbe.installHint ? { fixHint: `安装 Bubblewrap 以启用内核级沙箱：${sbProbe.installHint}` } : {})
  });

  // 7. Registered projects path health
  const projectsPath = getProjectsStorePath(stateDir);
  if (existsSync(projectsPath)) {
    try {
      const raw = JSON.parse(readFileSync(projectsPath, "utf8")) as { projects?: Array<{ name?: string; folders?: Array<{ path?: string }> }> };
      const persisted = loadPersistedProjects(projectsPath);
      const rawFoldersCount = Array.isArray(raw?.projects)
        ? raw.projects.reduce((acc, p) => acc + (Array.isArray(p?.folders) ? p.folders.length : 0), 0)
        : 0;
      const validFoldersCount = persisted.projects.reduce((acc, p) => acc + p.folders.length, 0);
      const missingCount = Math.max(0, rawFoldersCount - validFoldersCount);
      checks.push({
        id: "projects",
        label: "已登记项目目录",
        status: missingCount > 0 ? "warn" : "ok",
        summary:
          missingCount > 0
            ? `已登记 ${persisted.projects.length} 个项目，发现 ${missingCount} 个目录路径已失效或被移除`
            : `已登记 ${persisted.projects.length} 个项目（共 ${validFoldersCount} 个有效目录）`
      });
    } catch {
      checks.push({
        id: "projects",
        label: "已登记项目目录",
        status: "warn",
        summary: `projects.json 读取异常：${projectsPath}`,
        fixHint: "备份后修复或重建 `<state-dir>/projects.json`"
      });
    }
  } else {
    checks.push({
      id: "projects",
      label: "已登记项目目录",
      status: "ok",
      summary: "尚未登记项目（首次运行 `piw <目录>` 后自动创建）"
    });
  }

  // 8. Optional explicit outbound network & proxy probe
  if (includeNetwork) {
    const target = new URL("https://api.github.com/repos/LovelyYuumi/pi-web/releases/latest");
    const proxyUrl = await resolveOutboundProxyUrl(target).catch(() => undefined);
    try {
      await httpsJsonRequest(target.toString(), { timeoutMs: 4000 });
      checks.push({
        id: "network",
        label: "网络与代理连通性",
        status: "ok",
        summary: `GitHub Release 接口可达${proxyUrl ? `（代理：${redactUrlUserInfo(proxyUrl)}）` : "（直连）"}`
      });
    } catch (err) {
      checks.push({
        id: "network",
        label: "网络与代理连通性",
        status: "warn",
        summary: `公网探测未连通${proxyUrl ? `（代理：${redactUrlUserInfo(proxyUrl)}）` : ""}：${
          err instanceof Error ? err.message : String(err)
        }`,
        fixHint: "如处于内网/代理环境，可执行：`export HTTPS_PROXY=http://127.0.0.1:<port> && piw doctor --network`"
      });
    }
  }

  const ok = checks.every((item) => item.status !== "error");
  return {
    ok,
    piStudioVersion: opts.version,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    networkChecked: includeNetwork,
    checks
  };
}

function statusBadge(status: DoctorCheckStatus): string {
  if (status === "ok") return c.ok("[正常]");
  if (status === "warn") return c.warn("[警告]");
  return c.err("[异常]");
}

export function formatDoctorReport(report: DoctorReport, asJson = false): string {
  if (asJson) {
    return JSON.stringify(report, null, 2) + "\n";
  }

  const rows = report.checks.map((item) => ({
    label: item.label,
    value: `${statusBadge(item.status)} ${item.summary}${item.fixHint ? ` — 修复建议：${item.fixHint}` : ""}`
  }));

  return [
    renderBanner(report.piStudioVersion),
    renderCard(
      `Pi Studio 环境诊断（${report.platform}/${report.arch}${report.networkChecked ? " · 含网络探测" : " · 纯本地"}）`,
      rows
    ),
    report.ok
      ? c.ok("诊断结论：核心运行环境健康。\n")
      : c.err("诊断结论：发现阻塞错误项，请按上方修复建议处理。\n")
  ].join("\n");
}
