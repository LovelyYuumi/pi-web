import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { c, renderBanner, renderCard } from "./format.js";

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

export function detectInstallMethod(rootDir = getPackageRoot()): "git" | "npm-global" | "unknown" {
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

export async function runUpdateCommand(options: {
  currentVersion: string;
  checkOnly: boolean;
  yes: boolean;
  confirmPrompt: (question: string) => Promise<boolean>;
}): Promise<number> {
  process.stdout.write(`${renderBanner(options.currentVersion)}\n`);
  process.stdout.write(`${c.muted("正在检查最新版本…")}\n`);

  const check = await checkLatestRelease(options.currentVersion);
  const rootDir = getPackageRoot();
  const method = detectInstallMethod(rootDir);

  if (check.status === "no_release") {
    process.stdout.write(
      renderCard("版本检查", [
        { label: "当前版本", value: `v${options.currentVersion}` },
        { label: "安装方式", value: method === "git" ? `Git 源码 (${rootDir})` : method },
        { label: "结果", value: c.warn(check.message) }
      ])
    );
    if (method === "git" && !options.checkOnly) {
      process.stdout.write(`可使用 ${c.brand("git pull && npm install && npm run build")} 从主分支同步最新代码。\n`);
    }
    return 0;
  }

  if (check.status === "up_to_date") {
    process.stdout.write(
      renderCard("版本检查", [
        { label: "当前版本", value: c.ok(`v${check.currentVersion}（已是最新）`) },
        { label: "最新 Release", value: `v${check.latestVersion}` },
        { label: "安装方式", value: method === "git" ? `Git 源码 (${rootDir})` : method }
      ])
    );
    return 0;
  }

  process.stdout.write(
    renderCard("发现新版本", [
      { label: "当前版本", value: `v${check.currentVersion}` },
      { label: "最新版本", value: c.ok(`v${check.latestVersion}`) },
      { label: "发布地址", value: c.brand(check.release.htmlUrl) },
      { label: "安装方式", value: method === "git" ? `Git 源码 (${rootDir})` : method }
    ])
  );

  if (options.checkOnly) {
    process.stdout.write(`运行 ${c.brand("piw update")} 可立即升级。\n`);
    return 0;
  }

  if (!options.yes) {
    if (!process.stdin.isTTY) {
      process.stderr.write("非交互终端请添加 `--yes` 确认执行更新。\n");
      return 1;
    }
    const ok = await options.confirmPrompt(`确认更新到 v${check.latestVersion} 吗？[y/N] `);
    if (!ok) {
      process.stdout.write("已取消更新。\n");
      return 0;
    }
  }

  if (method === "git") {
    const dirty = spawnSync("git", ["status", "--porcelain"], {
      cwd: rootDir,
      encoding: "utf8"
    });
    if (dirty.status === 0 && dirty.stdout.trim()) {
      process.stderr.write(
        c.err("检测到本地源码目录有未提交修改，为避免冲突已中止自动更新。\n") +
          `请先在 ${rootDir} 提交或暂存修改后再运行 \`piw update\`。\n`
      );
      return 1;
    }
    process.stdout.write("正在执行 git pull --ff-only && npm install && npm run build…\n");
    const pull = spawnSync("git", ["pull", "--ff-only"], { cwd: rootDir, stdio: "inherit" });
    if (pull.status !== 0) return 1;
    const install = spawnSync("npm", ["install"], { cwd: rootDir, stdio: "inherit", shell: process.platform === "win32" });
    if (install.status !== 0) return 1;
    const build = spawnSync("npm", ["run", "build"], { cwd: rootDir, stdio: "inherit", shell: process.platform === "win32" });
    if (build.status !== 0) return 1;
    process.stdout.write(c.ok("已成功更新并重新构建 Pi Studio。\n"));
    return 0;
  }

  if (method === "npm-global" && check.release.tarballAssetUrl) {
    process.stdout.write(`正在通过 npm 安装 ${check.release.tarballAssetUrl}…\n`);
    const res = spawnSync("npm", ["install", "-g", check.release.tarballAssetUrl], {
      stdio: "inherit",
      shell: process.platform === "win32"
    });
    if (res.status !== 0) return 1;
    process.stdout.write(c.ok(`已更新至 v${check.latestVersion}。\n`));
    return 0;
  }

  process.stdout.write(
    `当前安装方式不支持原地自动替换，请访问 ${check.release.htmlUrl} 下载最新版本或执行：\n` +
      `  npm install -g ${check.release.tarballAssetUrl || "https://github.com/LovelyYuumi/pi-web"}\n`
  );
  return 0;
}
