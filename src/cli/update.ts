import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { c, renderBanner, renderCard } from "./format.js";

const DEFAULT_RELEASE_API = "https://api.github.com/repos/LovelyYuumi/pi-web/releases/latest";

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
  apiUrl = process.env.PI_WEB_UPDATE_API_URL?.trim() || DEFAULT_RELEASE_API
): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  let res: Response;
  try {
    res = await fetch(apiUrl, {
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `pi-web/${currentVersion}`
      }
    });
  } catch (err) {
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
    throw new Error(`检查更新失败（GitHub API 返回 HTTP ${res.status}）。`);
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
    process.stdout.write(`运行 ${c.brand("pi-web update")} 可立即升级。\n`);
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
          `请先在 ${rootDir} 提交或暂存修改后再运行 \`pi-web update\`。\n`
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
    process.stdout.write(c.ok(`已成功更新并重新构建 pi-web（请运行 \`pi-web stop && pi-web\` 重启后台服务）。\n`));
    return 0;
  }

  if (method === "npm-global" && check.release.tarballAssetUrl) {
    process.stdout.write(`正在通过 npm 安装 ${check.release.tarballAssetUrl}…\n`);
    const res = spawnSync("npm", ["install", "-g", check.release.tarballAssetUrl], {
      stdio: "inherit",
      shell: process.platform === "win32"
    });
    if (res.status !== 0) return 1;
    process.stdout.write(c.ok(`已更新至 v${check.latestVersion}，请重启后台服务：pi-web stop && pi-web\n`));
    return 0;
  }

  process.stdout.write(
    `当前安装方式不支持原地自动替换，请访问 ${check.release.htmlUrl} 下载最新版本或执行：\n` +
      `  npm install -g ${check.release.tarballAssetUrl || "https://github.com/LovelyYuumi/pi-web"}\n`
  );
  return 0;
}
