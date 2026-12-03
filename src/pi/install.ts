import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { withStartupLock } from "../server/state-files.js";
import { PiBinaryNotFoundError, resolvePiBinary, type PiBinaryInfo } from "./discovery.js";
import { resolveProxyEnvForChild } from "./net-proxy.js";
import { runSetupProcess } from "./setup-process.js";

// Official Pi GitHub Release assets. Pin the archive as well as the version.
const VERSION = "1.7.0";
const SHA256: Record<string, string> = {
  "darwin-arm64": "ff95a9ae160a55bb0417b35031a86c3fa52b39216999fba540b53568f2efc6eb",
  "darwin-x64": "427d03ed20d14ddeddbe610f56cc7a493f5880f5800e0ecae174284a0a9c4691",
  "linux-arm64": "cd209cfc90fb94fb4b00ccd785a8d64a4a154f924e52f88febeb6cf36d5c9a24",
  "linux-x64": "42f7ed67e83f727fe51dd2746d50dc45c7d1784159a9518296a282402ac68f4a",
  "windows-arm64": "603d4eb1b85a233ba395aa0166c53fc219df56680a85332f0bdbfef0c98967f4",
  "windows-x64": "e98bb945fb7f6917a4bea1956759ce9faf07cf6bdd8c42bfef521eccf2276a17"
};

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function ensurePiBinary(
  stateDir: string,
  options: { piBin?: string; offline?: boolean; onInstall?: () => void }
): Promise<PiBinaryInfo> {
  try {
    return resolvePiBinary(options.piBin);
  } catch (error) {
    if (!(error instanceof PiBinaryNotFoundError) || options.piBin || process.env.PI_WEB_PI_BIN?.trim()) throw error;
  }

  const windows = process.platform === "win32";
  const platform = `${windows ? "windows" : process.platform}-${process.arch}`;
  const checksum = SHA256[platform];
  const root = join(stateDir, "tools", "pi");
  const release = join(root, `${VERSION}-${platform}`);
  const binary = windows ? "pi.exe" : "pi";
  const installed = join(release, binary);
  if (existsSync(installed)) return resolvePiBinary(installed);
  if (options.offline) throw new Error("离线模式下无法下载 Pi CLI。请先联网运行 piw setup，或使用 --pi-bin。");
  if (!checksum) throw new Error("当前系统没有可自动安装的 Pi CLI 发布包，请使用 --pi-bin 指定已安装的 Pi。");

  mkdirSync(root, { recursive: true, mode: 0o700 });
  return withStartupLock(root, async () => {
    if (existsSync(installed)) return resolvePiBinary(installed);
    options.onInstall?.();
    const staging = mkdtempSync(join(root, ".install-"));
    try {
      const archive = `pi-${platform}.${windows ? "zip" : "tar.gz"}`;
      const download = join(staging, archive);
      const unpacked = join(staging, "release");
      mkdirSync(unpacked);
      const url = `https://github.com/earendil-works/pi/releases/download/v${VERSION}/${archive}`;
      const env = await resolveProxyEnvForChild(url);
      const deadline = AbortSignal.timeout(180_000);
      const downloaded = await runSetupProcess(windows ? "curl.exe" : "curl", [
        "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https",
        "--connect-timeout", "15", "--max-time", "150", "--output", download, url
      ], staging, deadline, { env });
      if (!downloaded) throw new Error("下载 Pi CLI 失败。请检查网络和 curl，或使用 --pi-bin 指定已安装的 Pi。");
      if (await sha256(download) !== checksum) throw new Error("Pi CLI 发布包校验失败，请重新运行 piw setup。");
      if (!await runSetupProcess(windows ? "tar.exe" : "tar", ["-xf", download, "-C", unpacked], staging, deadline)) {
        throw new Error("无法解压 Pi CLI 发布包。请确认系统提供 tar 后重试。");
      }
      const hasExecutable = (directory: string) => statSync(join(directory, binary), { throwIfNoEntry: false })?.isFile();
      const source = hasExecutable(unpacked) ? unpacked
        : readdirSync(unpacked, { withFileTypes: true }).filter((entry) => entry.isDirectory())
          .map((entry) => join(unpacked, entry.name)).find(hasExecutable);
      if (!source) throw new Error("Pi CLI 发布包缺少可执行文件。");
      resolvePiBinary(join(source, binary));
      renameSync(source, release);
      return resolvePiBinary(installed);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }, 200_000, 210_000);
}
