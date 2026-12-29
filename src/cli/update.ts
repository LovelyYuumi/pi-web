import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { npmCommand, runSetupProcess } from "../pi/setup-process.js";
import { c, renderBanner, renderCard, stripAnsi } from "./format.js";
import {
  formatByteSize,
  runWithSpinner,
  TerminalProgress,
  type ProgressStream
} from "./progress.js";
import {
  downloadTarballWithProgress,
  resolveOwningGlobalNpmArgs,
  startPhaseTicker
} from "./release-installer.js";

const DEFAULT_REPO = "LovelyYuumi/pi-web";
export const STUDIO_RELEASES_URL = `https://github.com/${DEFAULT_REPO}/releases`;
export const DEFAULT_RELEASE_API = `https://api.github.com/repos/${DEFAULT_REPO}/releases/latest`;

export interface CheckLatestReleaseOptions {
  webLatestUrl?: string | null;
  githubToken?: string | null;
}

export function resolveGitHubToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || undefined;
}

export function buildGitHubApiHeaders(
  currentVersion: string,
  apiUrl: string,
  token = resolveGitHubToken()
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": `pi-web/${currentVersion}`
  };
  if (token) {
    try {
      if (new URL(apiUrl).hostname === "api.github.com") {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Ignore malformed URLs and avoid leaking tokens.
    }
  }
  return headers;
}

function deriveWebLatestUrl(apiUrl: string, override?: string | null): string | undefined {
  if (override === null) return undefined;
  if (typeof override === "string" && override.trim()) return override.trim();
  const m = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/latest\/?$/i.exec(apiUrl.trim());
  return m ? `https://github.com/${m[1]}/releases/latest` : undefined;
}

function formatApiFailure(status: number, headers: Headers, bodyText: string): string {
  let apiMessage = "";
  const trimmed = bodyText.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { message?: unknown };
      if (typeof parsed.message === "string") apiMessage = parsed.message.trim();
    } catch {
      apiMessage = trimmed;
    }
  }
  if (apiMessage.length > 160) apiMessage = `${apiMessage.slice(0, 157)}...`;

  const remaining = headers.get("x-ratelimit-remaining");
  const resetSec = Number(headers.get("x-ratelimit-reset"));
  const isRateLimit =
    status === 429 || (status === 403 && (remaining === "0" || /rate limit/i.test(apiMessage)));

  if (isRateLimit) {
    const resetHint =
      Number.isFinite(resetSec) && resetSec > 0
        ? `（预计 ${new Date(resetSec * 1000).toLocaleTimeString()} 重置）`
        : "";
    return `检查更新失败（GitHub API 返回 HTTP ${status}，已触发匿名请求限流${resetHint}；可设置 GITHUB_TOKEN 或 GH_TOKEN 环境变量后重试）。`;
  }
  if (apiMessage) {
    return `检查更新失败（GitHub API 返回 HTTP ${status}：${apiMessage}）。`;
  }
  return `检查更新失败（GitHub API 返回 HTTP ${status}）。`;
}

async function fetchLatestReleaseViaWebRedirect(
  currentVersion: string,
  webLatestUrl: string
): Promise<UpdateCheckResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(webLatestUrl, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "User-Agent": `pi-web/${currentVersion}`
      }
    });
    res.body?.cancel().catch(() => {});

    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    const targetHref = location ? new URL(location, webLatestUrl).href : res.ok ? res.url : null;
    if (!targetHref) return null;

    const targetUrl = new URL(targetHref);
    const tagMatch = /\/releases\/tag\/([^/?#]+)$/.exec(targetUrl.pathname);
    if (!tagMatch) {
      if (/\/releases\/?$/.test(targetUrl.pathname)) {
        return {
          status: "no_release",
          currentVersion,
          message: "GitHub 仓库尚未发布正式 Release 版本。"
        };
      }
      return null;
    }

    const tagName = decodeURIComponent(tagMatch[1]!);
    const latestVersion = tagName.replace(/^v/, "");
    if (!latestVersion) return null;

    const releasesBase = `${targetUrl.origin}${targetUrl.pathname.replace(/\/tag\/[^/?#]+$/, "")}`;
    const tarballAssetUrl = `${releasesBase}/download/${encodeURIComponent(tagName)}/pi-web-${latestVersion}.tgz`;
    const release: ReleaseInfo = {
      tagName,
      version: latestVersion,
      htmlUrl: targetUrl.href,
      tarballAssetUrl
    };

    if (compareSemver(latestVersion, currentVersion) > 0) {
      return {
        status: "update_available",
        currentVersion,
        latestVersion,
        release
      };
    }
    return {
      status: "up_to_date",
      currentVersion,
      latestVersion,
      release
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ReleaseInfo {
  tagName: string;
  version: string;
  htmlUrl: string;
  tarballAssetUrl?: string;
  publishedAt?: string;
  body?: string;
}

export type UpdateCheckResult =
  | { status: "up_to_date"; currentVersion: string; latestVersion: string; release: ReleaseInfo }
  | { status: "update_available"; currentVersion: string; latestVersion: string; release: ReleaseInfo }
  | { status: "no_release"; currentVersion: string; message: string };

export function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const ta = parseSemverTuple(a);
  const tb = parseSemverTuple(b);
  if (!ta || !tb) return a.localeCompare(b);
  for (let i = 0; i < 3; i++) {
    if (ta[i]! !== tb[i]!) return ta[i]! - tb[i]!;
  }
  return 0;
}

export function getPackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Compiled: dist/cli/update.js -> root; Source (vitest): src/cli/update.ts -> root
  return resolve(here, "..", "..");
}

export function readPackageVersion(rootDir = getPackageRoot()): string {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")) as { version?: string };
    return pkg.version || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export function detectInstallMethod(rootDir = getPackageRoot()): "git" | "npm-global" | "desktop" | "unknown" {
  if (process.env.PI_STUDIO_DESKTOP === "1") {
    return "desktop";
  }
  if (existsSync(join(rootDir, ".git"))) {
    return "git";
  }
  const normalized = rootDir.replace(/\\/g, "/");
  if (normalized.includes("/node_modules/")) {
    return "npm-global";
  }
  return "unknown";
}

export async function checkLatestRelease(
  currentVersion: string,
  apiUrl = process.env.PI_WEB_UPDATE_API_URL?.trim() || DEFAULT_RELEASE_API,
  options?: CheckLatestReleaseOptions
): Promise<UpdateCheckResult> {
  const webLatestUrl = deriveWebLatestUrl(apiUrl, options?.webLatestUrl);
  const token = options?.githubToken === null ? undefined : (options?.githubToken ?? resolveGitHubToken());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  let res: Response;
  try {
    res = await fetch(apiUrl, {
      signal: controller.signal,
      headers: buildGitHubApiHeaders(currentVersion, apiUrl, token)
    });
  } catch (err) {
    if (webLatestUrl) {
      const fallback = await fetchLatestReleaseViaWebRedirect(currentVersion, webLatestUrl);
      if (fallback) return fallback;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`无法连接 GitHub 检查更新：${msg}`);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 404) {
    return {
      status: "no_release",
      currentVersion,
      message: "GitHub 仓库尚未发布正式 Release 版本。"
    };
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    if ((res.status === 403 || res.status === 429 || res.status >= 500) && webLatestUrl) {
      const fallback = await fetchLatestReleaseViaWebRedirect(currentVersion, webLatestUrl);
      if (fallback) return fallback;
    }
    throw new Error(formatApiFailure(res.status, res.headers, bodyText));
  }

  const data = (await res.json()) as {
    tag_name?: string;
    html_url?: string;
    published_at?: string;
    body?: string;
    assets?: Array<{ name?: string; browser_download_url?: string }>;
  };

  const tagName = String(data.tag_name || "").trim();
  const latestVersion = tagName.replace(/^v/, "");
  if (!latestVersion) {
    return {
      status: "no_release",
      currentVersion,
      message: "GitHub Release 返回的版本号为空。"
    };
  }

  const tgzAsset = Array.isArray(data.assets)
    ? data.assets.find((a) => typeof a.name === "string" && a.name.endsWith(".tgz") && a.browser_download_url)
    : undefined;

  const release: ReleaseInfo = {
    tagName,
    version: latestVersion,
    htmlUrl: String(data.html_url || "https://github.com/LovelyYuumi/pi-web/releases"),
    tarballAssetUrl: tgzAsset?.browser_download_url,
    publishedAt: data.published_at,
    body: data.body
  };

  if (compareSemver(latestVersion, currentVersion) > 0) {
    return {
      status: "update_available",
      currentVersion,
      latestVersion,
      release
    };
  }

  return {
    status: "up_to_date",
    currentVersion,
    latestVersion,
    release
  };
}

export interface CliEnvironmentSyncResult {
  ok: boolean;
  summary?: string;
  meta?: string;
  warnings?: string[];
}

export interface CliDaemonRestartResult {
  status: "restarted" | "not_running" | "busy_deferred" | "failed";
  detail?: string;
}

export interface RunUpdateCommandOptions {
  currentVersion: string;
  checkOnly: boolean;
  yes: boolean;
  confirmPrompt: (question: string) => Promise<boolean>;
  stream?: ProgressStream;
  errStream?: ProgressStream;
  stdinIsTTY?: boolean;
  rootDir?: string;
  installMethod?: "git" | "npm-global" | "unknown";
  checkRelease?: (currentVersion: string) => Promise<UpdateCheckResult>;
  installGlobalTarball?: (
    installTarget: string,
    globalArgs: string[],
    cwd: string
  ) => Promise<{ ok: boolean; output: string }>;
  runGitStep?: (
    step: "pull" | "install" | "build",
    cwd: string,
    onLine: (line: string) => void
  ) => Promise<{ ok: boolean; output: string }>;
  syncEnvironment?: (onDetail?: (detail: string) => void) => Promise<CliEnvironmentSyncResult>;
  restartDaemon?: (onDetail?: (detail: string) => void) => Promise<CliDaemonRestartResult>;
}

function extractLastMeaningfulLine(text: string): string {
  const lines = stripAnsi(text)
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean);
  const last = lines.at(-1) ?? "";
  return last.length > 44 ? `${last.slice(0, 43)}…` : last;
}

async function runCapturedProcess(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  onLine?: (line: string) => void
): Promise<{ ok: boolean; output: string }> {
  let output = "";
  const append = (chunk: Buffer) => {
    const str = chunk.toString("utf8");
    output = (output + str).slice(-24_576);
    if (onLine) {
      const hint = extractLastMeaningfulLine(str);
      if (hint) onLine(hint);
    }
  };
  const ok = await runSetupProcess(file, args, cwd, AbortSignal.timeout(timeoutMs), {
    onStdout: append,
    onStderr: append
  });
  return { ok, output: output.trim() };
}

function writeDiagnosticOutput(errOut: ProgressStream, output: string): void {
  if (!output) return;
  const lines = output.split(/\r?\n/).slice(-24);
  errOut.write(`${lines.map((line) => `  ${line}`).join("\n")}\n`);
}

export async function runUpdateCommand(options: RunUpdateCommandOptions): Promise<number> {
  const out = options.stream ?? process.stdout;
  const errOut = options.errStream ?? process.stderr;
  const stdinIsTTY = options.stdinIsTTY ?? Boolean(process.stdin.isTTY);

  out.write(`${renderBanner(options.currentVersion)}\n`);

  const check = await runWithSpinner(
    "正在检查最新版本…",
    () => (options.checkRelease ?? checkLatestRelease)(options.currentVersion),
    out
  );
  const rootDir = options.rootDir ?? getPackageRoot();
  const method = options.installMethod ?? detectInstallMethod(rootDir);

  if (check.status === "no_release") {
    out.write(
      renderCard("版本检查", [
        { label: "当前版本", value: `v${options.currentVersion}` },
        { label: "安装方式", value: method === "git" ? `Git 源码 (${rootDir})` : method },
        { label: "结果", value: c.warn(check.message) }
      ])
    );
    if (method === "git" && !options.checkOnly) {
      out.write(`可使用 ${c.brand("git pull && npm install && npm run build")} 从主分支同步最新代码。\n`);
    }
    return 0;
  }

  if (check.status === "up_to_date") {
    out.write(
      renderCard("版本检查", [
        { label: "当前版本", value: c.ok(`v${check.currentVersion}（已是最新）`) },
        { label: "最新 Release", value: `v${check.latestVersion}` },
        { label: "安装方式", value: method === "git" ? `Git 源码 (${rootDir})` : method }
      ])
    );
    return 0;
  }

  out.write(
    renderCard("发现新版本", [
      { label: "当前版本", value: `v${check.currentVersion}` },
      { label: "最新版本", value: c.ok(`v${check.latestVersion}`) },
      { label: "发布地址", value: c.brand(check.release.htmlUrl) },
      { label: "安装方式", value: method === "git" ? `Git 源码 (${rootDir})` : method }
    ])
  );

  if (options.checkOnly) {
    out.write(`运行 ${c.brand("piw update")} 可立即升级。\n`);
    return 0;
  }

  if (!options.yes) {
    if (!stdinIsTTY) {
      errOut.write("非交互终端请添加 `--yes` 确认执行更新。\n");
      return 1;
    }
    const ok = await options.confirmPrompt(`确认更新到 v${check.latestVersion} 吗？[y/N] `);
    if (!ok) {
      out.write("已取消更新。\n");
      return 0;
    }
  }

  if (method === "git") {
    if (!options.runGitStep) {
      const dirty = spawnSync("git", ["status", "--porcelain"], {
        cwd: rootDir,
        encoding: "utf8"
      });
      if (dirty.status === 0 && dirty.stdout.trim()) {
        errOut.write(
          c.err("检测到本地源码目录有未提交修改，为避免冲突已中止自动更新。\n") +
            `请先在 ${rootDir} 提交或暂存修改后再运行 \`piw update\`。\n`
        );
        return 1;
      }
    }

    const runStep =
      options.runGitStep ??
      (async (step: "pull" | "install" | "build", cwd: string, onLine: (line: string) => void) => {
        if (step === "pull") {
          return runCapturedProcess("git", ["pull", "--ff-only"], cwd, 120_000, onLine);
        }
        if (step === "install") {
          const npm = npmCommand(["install", "--no-audit", "--no-fund"]);
          return runCapturedProcess(npm.file, npm.args, cwd, 5 * 60_000, onLine);
        }
        const npm = npmCommand(["run", "build"]);
        return runCapturedProcess(npm.file, npm.args, cwd, 3 * 60_000, onLine);
      });

    const progress = new TerminalProgress({
      title: `正在更新构建 Pi Studio  v${options.currentVersion} › v${check.latestVersion}`,
      doneTitle: `Pi Studio 已更新并重新构建 v${check.latestVersion}`,
      failTitle: "Pi Studio 源码更新未完成",
      steps: [
        { shortLabel: "拉取", label: "拉取最新源码 (git pull --ff-only)" },
        { shortLabel: "依赖", label: "同步依赖包 (npm install)" },
        { shortLabel: "构建", label: "编译服务端与前端资源 (npm run build)" },
        { shortLabel: "服务", label: "同步本地运行环境与后台服务" }
      ],
      stream: out
    });
    const warnings: string[] = [];
    try {
      // Stage 1/4: git pull
      progress.startStep(1, "拉取最新源码 (git pull --ff-only)", 5);
      const stopPullTick = startPhaseTicker("downloading", 6, 22, 700, (p) => progress.update({ percent: p.percent }));
      const pullRes = await runStep("pull", rootDir, (line) => progress.update({ detail: line })).finally(stopPullTick);
      if (!pullRes.ok) {
        progress.failStep("拉取最新源码失败 (git pull --ff-only)");
        writeDiagnosticOutput(errOut, pullRes.output);
        return 1;
      }
      progress.update({ percent: 24 });
      progress.completeStep("拉取最新源码 (git pull --ff-only)");

      // Stage 2/4: npm install
      progress.startStep(2, "同步依赖包 (npm install)", 26);
      const stopInstallTick = startPhaseTicker("installing", 28, 54, 900, (p) =>
        progress.update({ percent: p.percent })
      );
      const installRes = await runStep("install", rootDir, (line) => progress.update({ detail: line })).finally(
        stopInstallTick
      );
      if (!installRes.ok) {
        progress.failStep("同步依赖包失败 (npm install)");
        writeDiagnosticOutput(errOut, installRes.output);
        return 1;
      }
      progress.update({ percent: 56 });
      progress.completeStep("同步依赖包 (npm install)");

      // Stage 3/4: npm run build
      progress.startStep(3, "编译服务端与前端资源 (npm run build)", 58);
      const stopBuildTick = startPhaseTicker("installing", 60, 82, 800, (p) =>
        progress.update({ percent: p.percent })
      );
      const buildRes = await runStep("build", rootDir, (line) => progress.update({ detail: line })).finally(
        stopBuildTick
      );
      if (!buildRes.ok) {
        progress.failStep("编译构建失败 (npm run build)");
        writeDiagnosticOutput(errOut, buildRes.output);
        return 1;
      }
      progress.update({ percent: 84 });
      progress.completeStep("编译服务端与前端资源 (npm run build)");

      // Stage 4/4: sync Pi runtime + restart daemon
      progress.startStep(4, "同步本地运行环境与后台服务", 86);
      let stageMeta = "";
      if (options.syncEnvironment) {
        const stopSyncTick = startPhaseTicker("setup", 86, 92, 800, (p) => progress.update({ percent: p.percent }));
        const syncRes = await options.syncEnvironment((d) => progress.update({ detail: d })).finally(stopSyncTick);
        if (!syncRes.ok) {
          warnings.push("提示：Pi CLI 自动同步未完成，可稍后运行 `piw setup` 重试。");
        }
        if (syncRes.meta) stageMeta = syncRes.meta;
        if (syncRes.warnings?.length) warnings.push(...syncRes.warnings);
      }
      if (options.restartDaemon) {
        const stopRestartTick = startPhaseTicker("restarting", 94, 98, 600, (p) =>
          progress.update({ percent: p.percent })
        );
        const restartRes = await options.restartDaemon((d) => progress.update({ detail: d })).finally(stopRestartTick);
        const detail = restartRes.detail ?? "";
        if (restartRes.status === "busy_deferred" || restartRes.status === "failed") {
          progress.completeStep(
            detail || "后台服务待手动重启（请运行 piw restart）",
            undefined,
            "warn"
          );
        } else {
          const combinedMeta = [stageMeta, restartRes.status === "restarted" ? detail : "下次启动生效"]
            .filter(Boolean)
            .join(" · ");
          progress.completeStep(
            restartRes.status === "restarted" ? "同步运行环境并重启后台服务" : "同步本地运行环境",
            combinedMeta || undefined
          );
        }
      } else {
        progress.completeStep("同步本地运行环境", stageMeta || undefined);
      }

      progress.finish(`Pi Studio 已更新并重新构建 v${check.latestVersion}`);
    } finally {
      progress.stop();
    }
    for (const w of warnings) {
      out.write(`${c.warn(w)}\n`);
    }
    return 0;
  }

  if (method === "npm-global" && check.release.tarballAssetUrl) {
    const tarballUrl = check.release.tarballAssetUrl;
    const progress = new TerminalProgress({
      title: `正在升级 Pi Studio  v${options.currentVersion} › v${check.latestVersion}`,
      doneTitle: `Pi Studio 已升级至 v${check.latestVersion}`,
      failTitle: "Pi Studio 升级未完成",
      steps: [
        { shortLabel: "下载", label: `下载安装包 v${check.latestVersion}` },
        { shortLabel: "安装", label: `解压并安装新版 v${check.latestVersion}` },
        { shortLabel: "环境", label: "同步本地运行环境 (piw setup)" },
        { shortLabel: "重启", label: "平滑重启后台服务" }
      ],
      stream: out
    });
    const warnings: string[] = [];
    let tempDir: string | undefined;

    try {
      // Stage 1/4: Download release tarball with real byte progress
      progress.startStep(1, `下载安装包 v${check.latestVersion}`, 6);
      let installTarget = tarballUrl;
      let downloadedBytesFinal = 0;
      let totalBytesFinal: number | undefined;
      try {
        tempDir = mkdtempSync(join(tmpdir(), "pi-studio-cli-update-"));
        const tarballName = basename(new URL(tarballUrl).pathname) || `pi-web-${check.latestVersion}.tgz`;
        const tarballPath = join(tempDir, tarballName);
        const downloaded = await downloadTarballWithProgress(
          tarballUrl,
          tarballPath,
          (downloadedBytes, totalBytes) => {
            downloadedBytesFinal = downloadedBytes;
            totalBytesFinal = totalBytes;
            const percent = totalBytes
              ? 8 + Math.round(Math.min(1, downloadedBytes / totalBytes) * 50)
              : Math.min(54, 8 + Math.round(downloadedBytes / (128 * 1024)));
            const sizeHint = totalBytes
              ? `${formatByteSize(downloadedBytes)} / ${formatByteSize(totalBytes)}`
              : formatByteSize(downloadedBytes);
            progress.update({ percent, detail: sizeHint, downloadedBytes });
          },
          AbortSignal.timeout(150_000)
        );
        if (downloaded) {
          installTarget = tarballPath;
          progress.update({ percent: 58 });
        }
      } catch {
        // Fall back cleanly to direct npm URL install below.
      }

      if (installTarget !== tarballUrl) {
        const sizeReceipt = formatByteSize(totalBytesFinal ?? downloadedBytesFinal);
        progress.completeStep(`下载安装包 v${check.latestVersion}`, sizeReceipt || undefined);
      } else {
        progress.completeStep("准备通过 npm 直接拉取安装包");
      }

      // Stage 2/4: Unpack & install global npm package
      progress.startStep(2, `解压并安装新版 v${check.latestVersion}`, installTarget === tarballUrl ? 24 : 60);
      const { cwd, globalArgs } = options.installGlobalTarball
        ? { cwd: dirname(rootDir), globalArgs: ["--global"] }
        : await resolveOwningGlobalNpmArgs(rootDir);

      const stopInstallTick = startPhaseTicker(
        "installing",
        installTarget === tarballUrl ? 26 : 62,
        78,
        900,
        (p) => progress.update({ percent: p.percent })
      );
      const installExec =
        options.installGlobalTarball ??
        (async (target: string, gArgs: string[], execCwd: string) => {
          const npm = npmCommand(["install", ...gArgs, target, "--no-audit", "--no-fund"]);
          return runCapturedProcess(npm.file, npm.args, execCwd, 5 * 60_000, (line) =>
            progress.update({ detail: line })
          );
        });
      const installRes = await installExec(installTarget, globalArgs, cwd).finally(stopInstallTick);
      if (!installRes.ok) {
        progress.failStep(`安装新版 v${check.latestVersion} 失败`);
        writeDiagnosticOutput(errOut, installRes.output);
        return 1;
      }
      progress.update({ percent: 80 });
      progress.completeStep(`解压并安装新版 v${check.latestVersion}`);

      // Stage 3/4: Synchronize local Pi CLI & runtime environment
      progress.startStep(3, "同步本地运行环境", 82);
      if (options.syncEnvironment) {
        const stopSyncTick = startPhaseTicker("setup", 83, 90, 800, (p) => progress.update({ percent: p.percent }));
        const syncRes = await options.syncEnvironment((d) => progress.update({ detail: d })).finally(stopSyncTick);
        progress.update({ percent: 92 });
        if (syncRes.ok) {
          progress.completeStep(syncRes.summary || "同步本地运行环境", syncRes.meta);
        } else {
          progress.completeStep("Pi CLI 自动同步未完成（可稍后运行 piw setup）", undefined, "warn");
        }
        if (syncRes.warnings?.length) warnings.push(...syncRes.warnings);
      } else {
        progress.update({ percent: 92 });
        progress.completeStep("同步本地运行环境");
      }

      // Stage 4/4: Gracefully restart running background daemon if needed
      progress.startStep(4, "平滑重启后台服务", 94);
      if (options.restartDaemon) {
        const stopRestartTick = startPhaseTicker("restarting", 95, 98, 600, (p) =>
          progress.update({ percent: p.percent })
        );
        const restartRes = await options.restartDaemon((d) => progress.update({ detail: d })).finally(stopRestartTick);
        if (restartRes.status === "restarted") {
          progress.completeStep("平滑重启后台服务", restartRes.detail);
        } else if (restartRes.status === "not_running") {
          progress.completeStep("检查后台服务", "未运行 · 下次启动生效");
        } else {
          progress.completeStep(
            restartRes.detail || "后台服务待手动重启（请运行 piw restart）",
            undefined,
            "warn"
          );
        }
      } else {
        progress.completeStep("平滑重启后台服务");
      }

      progress.finish(`Pi Studio 已升级至 v${check.latestVersion}`);
    } finally {
      progress.stop();
      if (tempDir) {
        try {
          rmSync(tempDir, { recursive: true, force: true });
        } catch {}
      }
    }

    for (const w of warnings) {
      out.write(`${c.warn(w)}\n`);
    }
    return 0;
  }

  out.write(
    `当前安装方式不支持原地自动替换，请访问 ${check.release.htmlUrl} 下载最新版本或执行：\n` +
      `  npm install -g ${check.release.tarballAssetUrl || "https://github.com/LovelyYuumi/pi-web"}\n`
  );
  return 0;
}
