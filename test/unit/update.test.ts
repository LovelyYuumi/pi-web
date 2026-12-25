import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderHelp, stripAnsi, visualWidth } from "../../src/cli/format.js";
import { TerminalProgress } from "../../src/cli/progress.js";
import { downloadTarballWithProgress } from "../../src/cli/release-installer.js";
import {
  buildGitHubApiHeaders,
  checkLatestRelease,
  compareSemver,
  detectInstallMethod,
  getPackageRoot,
  runUpdateCommand
} from "../../src/cli/update.js";
import { inspectProjectTrust } from "../../src/pi/discovery.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("CLI update & trust inspection", () => {
  it("documents piw and packages both terminal commands through the same entry point", () => {
    const root = getPackageRoot();
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const lockfile = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    expect(manifest.bin).toMatchObject({ piw: "./dist/cli.js", "pi-web": "./dist/cli.js" });
    expect(lockfile.packages[""].bin).toMatchObject({ piw: "dist/cli.js", "pi-web": "dist/cli.js" });
    const help = renderHelp(manifest.version);
    expect(help).toContain("Pi Studio");
    for (const command of ["setup", "status", "restart", "stop", "update"]) expect(help).toContain(`piw ${command}`);
    expect(help).not.toContain("pi-web");
  });

  it("compares semver versions accurately", () => {
    expect(compareSemver("0.2.0", "0.1.0")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareSemver("0.1.0", "v0.1.0")).toBe(0);
    expect(compareSemver("0.1.0", "0.1.1")).toBeLessThan(0);
  });

  it("checks latest release against mock GitHub releases API (available / up-to-date / 404)", async () => {
    let mode: "newer" | "same" | "404" = "newer";
    const server = http.createServer((_req, res) => {
      if (mode === "404") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          tag_name: mode === "newer" ? "v0.2.0" : "v0.1.0",
          html_url: "https://github.com/LovelyYuumi/pi-web/releases/tag/v0.2.0",
          assets: [{ name: "pi-web-0.2.0.tgz", browser_download_url: "https://example.invalid/pi-web-0.2.0.tgz" }]
        })
      );
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));

    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/releases/latest`;

    const newer = await checkLatestRelease("0.1.0", url);
    expect(newer.status).toBe("update_available");
    if (newer.status === "update_available") {
      expect(newer.latestVersion).toBe("0.2.0");
      expect(newer.release.tarballAssetUrl).toContain("pi-web-0.2.0.tgz");
    }

    mode = "same";
    const same = await checkLatestRelease("0.1.0", url);
    expect(same.status).toBe("up_to_date");

    mode = "404";
    const none = await checkLatestRelease("0.1.0", url);
    expect(none.status).toBe("no_release");
  });

  it("attaches GitHub token headers only for api.github.com and falls back on 403/network failures", async () => {
    const ghHeaders = buildGitHubApiHeaders("0.6.0", "https://api.github.com/repos/LovelyYuumi/pi-web/releases/latest", "ghp_test");
    expect(ghHeaders.Authorization).toBe("Bearer ghp_test");
    const customHeaders = buildGitHubApiHeaders("0.6.0", "https://example.invalid/releases/latest", "ghp_test");
    expect(customHeaders.Authorization).toBeUndefined();

    let webMode: "tag" | "no_release" = "tag";
    const server = http.createServer((req, res) => {
      if (req.url === "/api/releases/latest") {
        res.writeHead(403, {
          "Content-Type": "application/json",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1800)
        });
        res.end(JSON.stringify({ message: "API rate limit exceeded" }));
        return;
      }
      if (req.url === "/web/releases/latest") {
        const location = webMode === "tag" ? "/LovelyYuumi/pi-web/releases/tag/v0.6.1" : "/LovelyYuumi/pi-web/releases";
        res.writeHead(302, { Location: location }).end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));

    const port = (server.address() as { port: number }).port;
    const apiUrl = `http://127.0.0.1:${port}/api/releases/latest`;
    const webUrl = `http://127.0.0.1:${port}/web/releases/latest`;

    const viaFallback = await checkLatestRelease("0.6.0", apiUrl, { webLatestUrl: webUrl });
    expect(viaFallback.status).toBe("update_available");
    if (viaFallback.status === "update_available") {
      expect(viaFallback.latestVersion).toBe("0.6.1");
      expect(viaFallback.release.htmlUrl).toBe(`http://127.0.0.1:${port}/LovelyYuumi/pi-web/releases/tag/v0.6.1`);
      expect(viaFallback.release.tarballAssetUrl).toBe(
        `http://127.0.0.1:${port}/LovelyYuumi/pi-web/releases/download/v0.6.1/pi-web-0.6.1.tgz`
      );
    }

    webMode = "no_release";
    const noRel = await checkLatestRelease("0.6.0", apiUrl, { webLatestUrl: webUrl });
    expect(noRel.status).toBe("no_release");

    await expect(checkLatestRelease("0.6.0", apiUrl, { webLatestUrl: null })).rejects.toThrow(
      /403.*限流.*GITHUB_TOKEN/
    );

    webMode = "tag";
    const closedServer = http.createServer();
    await new Promise<void>((resolve) => closedServer.listen(0, "127.0.0.1", resolve));
    const closedPort = (closedServer.address() as { port: number }).port;
    await new Promise<void>((resolve) => closedServer.close(() => resolve()));

    const viaNetworkFallback = await checkLatestRelease("0.6.0", `http://127.0.0.1:${closedPort}/api/releases/latest`, {
      webLatestUrl: webUrl
    });
    expect(viaNetworkFallback.status).toBe("update_available");
    if (viaNetworkFallback.status === "update_available") {
      expect(viaNetworkFallback.latestVersion).toBe("0.6.1");
    }
  });

  it("detects git vs npm-global install method", () => {
    expect(detectInstallMethod(process.cwd())).toBe("git");
    expect(detectInstallMethod("/usr/local/lib/node_modules/pi-web")).toBe("npm-global");
  });

  it("ignores user-global ~/.agents/skills while still flagging project-local .pi/extensions", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-trust-"));
    const projClean = path.join(tmp, "clean-proj");
    const projExt = path.join(tmp, "ext-proj");
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(projClean, { recursive: true });
    fs.mkdirSync(path.join(projExt, ".pi", "extensions"), { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const resClean = inspectProjectTrust(projClean, agentDir);
    expect(resClean.hasProtectedResources).toBe(false);
    expect(resClean.status).toBe("saved_approved");

    const resExt = inspectProjectTrust(projExt, agentDir);
    expect(resExt.hasProtectedResources).toBe(true);
    expect(resExt.status).toBe("untrusted_skipped");
    expect(resExt.resources).toContain(".pi/extensions");
  });

  it("renders TTY left-spine timeline HUD without right-border drift and clean non-TTY milestone lines", () => {
    const ttyChunks: string[] = [];
    const ttyProg = new TerminalProgress({
      title: "正在升级 Pi Studio  v0.30.0 › v0.30.1",
      doneTitle: "Pi Studio 已升级至 v0.30.1",
      steps: [
        { shortLabel: "下载", label: "下载安装包 v0.30.1" },
        { shortLabel: "安装", label: "解压并安装新版 v0.30.1" },
        { shortLabel: "环境", label: "同步本地运行环境" },
        { shortLabel: "重启", label: "平滑重启后台服务" }
      ],
      stream: {
        isTTY: true,
        columns: 62,
        write(chunk: string) {
          ttyChunks.push(chunk);
          return true;
        }
      }
    });

    ttyProg.startStep(1, "下载安装包 v0.30.1", 10, "256 KB / 2.5 MB");
    ttyProg.update({ percent: 45, detail: "1.1 MB / 2.5 MB", downloadedBytes: 1_150_000 });
    // Monotonic guard: lower percentage must not move backward
    ttyProg.update({ percent: 20 });
    expect(ttyProg.currentPercent).toBe(45);
    ttyProg.completeStep("下载安装包 v0.30.1", "2.5 MB");
    ttyProg.finish("Pi Studio 已升级至 v0.30.1");

    const rawTty = ttyChunks.join("");
    // Cursor hide on start & restore on finish
    expect(rawTty).toContain("\x1b[?25l");
    expect(rawTty).toContain("\x1b[?25h");

    // Extract the final rendered left-spine timeline frame and verify every line fits within columns
    const timelineFrames = ttyChunks.filter((c) => c.includes("╭") && c.includes("╰"));
    expect(timelineFrames.length).toBeGreaterThanOrEqual(3);
    const lastFrameLines = timelineFrames
      .at(-1)!
      .replace(/^\x1b\[\d+A/, "")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replace(/^\r\x1b\[2K/, ""));

    for (const line of lastFrameLines) {
      expect(visualWidth(line)).toBeLessThanOrEqual(62);
      // Every line aligns its vertical spine character at exact column index 2 (`  ╭` / `  │` / `  ├` / `  ╰`)
      const plain = stripAnsi(line);
      expect(["╭", "│", "├", "╰"]).toContain(plain[2]);
    }

    const lastFramePlain = lastFrameLines.map((l) => stripAnsi(l)).join("\n");
    expect(lastFramePlain).toContain("✓ Pi Studio 已升级至 v0.30.1");
    expect(lastFramePlain).toContain("100%");
    expect(lastFramePlain).toContain("━━━");
    expect(lastFramePlain).toContain("下载安装包 v0.30.1");
    expect(lastFramePlain).toContain("2.5 MB");

    const pipeChunks: string[] = [];
    const pipeProg = new TerminalProgress({
      totalSteps: 4,
      stream: {
        isTTY: false,
        write(chunk: string) {
          pipeChunks.push(chunk);
          return true;
        }
      }
    });
    pipeProg.startStep(1, "下载安装包", 10);
    pipeProg.update({ percent: 30, detail: "0.8 MB / 2.5 MB" });
    pipeProg.update({ percent: 55, detail: "1.4 MB / 2.5 MB" });
    pipeProg.completeStep("下载安装包", "2.5 MB");
    pipeProg.finish("Pi Studio 已升级至 v0.30.1");

    const pipeOut = pipeChunks.join("");
    expect(pipeOut).not.toContain("\r");
    expect(pipeOut).not.toContain("\x1b[2K");
    expect(pipeOut).not.toContain("\x1b[?25l");
    expect(pipeOut).toContain("[1/4] 下载安装包…");
    expect(pipeOut).toContain("↳ 进度 30% (0.8 MB / 2.5 MB)");
    expect(pipeOut).toContain("↳ 进度 55% (1.4 MB / 2.5 MB)");
    expect(pipeOut).toContain("[100%] Pi Studio 已升级至 v0.30.1");
  });

  it("streams release tarball chunks over loopback with redirect support and blocks non-HTTPS remote URLs", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-dl-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const blocked = await downloadTarballWithProgress(
      "http://example.com/pi-web-0.30.1.tgz",
      path.join(tmp, "blocked.tgz"),
      () => {},
      AbortSignal.timeout(5000)
    );
    expect(blocked).toBe(false);

    const payload = Buffer.alloc(96 * 1024, 0x61);
    const server = http.createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "/pi-web-0.30.1.tgz" }).end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length)
      });
      res.write(payload.subarray(0, 40 * 1024));
      setTimeout(() => {
        res.end(payload.subarray(40 * 1024));
      }, 15);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));

    const port = (server.address() as { port: number }).port;
    const dest = path.join(tmp, "pi-web-0.30.1.tgz");
    const samples: Array<{ downloaded: number; total?: number }> = [];
    const ok = await downloadTarballWithProgress(
      `http://127.0.0.1:${port}/redirect`,
      dest,
      (downloaded, total) => samples.push({ downloaded, total }),
      AbortSignal.timeout(10_000)
    );
    expect(ok).toBe(true);
    expect(fs.statSync(dest).size).toBe(payload.length);
    expect(samples.length).toBeGreaterThanOrEqual(2);
    expect(samples.at(-1)).toEqual({ downloaded: payload.length, total: payload.length });
  });

  it("drives all 4 terminal progress stages in npm-global and git modes and surfaces diagnostics on failure", async () => {
    const payload = Buffer.alloc(64 * 1024, 0x7a);
    const server = http.createServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(payload.length)
      });
      res.end(payload);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = (server.address() as { port: number }).port;
    const tarballUrl = `http://127.0.0.1:${port}/pi-web-0.30.1.tgz`;

    const outChunks: string[] = [];
    const errChunks: string[] = [];
    let installedTarget = "";

    const code = await runUpdateCommand({
      currentVersion: "0.30.0",
      checkOnly: false,
      yes: true,
      confirmPrompt: async () => true,
      installMethod: "npm-global",
      stream: {
        isTTY: true,
        columns: 92,
        write(chunk: string) {
          outChunks.push(chunk);
          return true;
        }
      },
      errStream: {
        isTTY: true,
        write(chunk: string) {
          errChunks.push(chunk);
          return true;
        }
      },
      checkRelease: async () => ({
        status: "update_available",
        currentVersion: "0.30.0",
        latestVersion: "0.30.1",
        release: {
          tagName: "v0.30.1",
          version: "0.30.1",
          htmlUrl: "https://github.com/LovelyYuumi/pi-web/releases/tag/v0.30.1",
          tarballAssetUrl: tarballUrl
        }
      }),
      installGlobalTarball: async (target) => {
        installedTarget = target;
        expect(fs.existsSync(target)).toBe(true);
        return { ok: true, output: "added 1 package" };
      },
      syncEnvironment: async () => ({
        ok: true,
        summary: "同步本地运行环境",
        meta: "Pi CLI v1.11.0"
      }),
      restartDaemon: async () => ({
        status: "restarted",
        detail: "127.0.0.1:4721"
      })
    });

    expect(code).toBe(0);
    expect(installedTarget).not.toBe(tarballUrl);
    // Temp tarball directory must be cleaned up automatically after install
    expect(fs.existsSync(installedTarget)).toBe(false);
    expect(errChunks.join("")).toBe("");

    const rendered = stripAnsi(outChunks.join(""));
    expect(rendered).toContain("下载安装包 v0.30.1");
    expect(rendered).toContain("64 KB");
    expect(rendered).toContain("解压并安装新版 v0.30.1");
    expect(rendered).toContain("同步本地运行环境");
    expect(rendered).toContain("Pi CLI v1.11.0");
    expect(rendered).toContain("平滑重启后台服务");
    expect(rendered).toContain("127.0.0.1:4721");
    expect(rendered).toContain("✓ Pi Studio 已升级至 v0.30.1");
    expect(rendered).toContain("100%");

    // Verify git mode failure prints captured diagnostic output cleanly
    const gitOut: string[] = [];
    const gitErr: string[] = [];
    const gitFailCode = await runUpdateCommand({
      currentVersion: "0.30.0",
      checkOnly: false,
      yes: true,
      confirmPrompt: async () => true,
      installMethod: "git",
      stream: {
        isTTY: false,
        write(chunk: string) {
          gitOut.push(chunk);
          return true;
        }
      },
      errStream: {
        isTTY: false,
        write(chunk: string) {
          gitErr.push(chunk);
          return true;
        }
      },
      checkRelease: async () => ({
        status: "update_available",
        currentVersion: "0.30.0",
        latestVersion: "0.30.1",
        release: {
          tagName: "v0.30.1",
          version: "0.30.1",
          htmlUrl: "https://github.com/LovelyYuumi/pi-web/releases/tag/v0.30.1"
        }
      }),
      runGitStep: async (step, _cwd, onLine) => {
        if (step === "pull") {
          onLine("Fast-forward");
          return { ok: true, output: "Fast-forward" };
        }
        return { ok: false, output: "npm ERR! ERESOLVE unable to resolve dependency tree" };
      }
    });

    expect(gitFailCode).toBe(1);
    expect(stripAnsi(gitOut.join(""))).toContain("✓ [1/4] 拉取最新源码 (git pull --ff-only)");
    expect(stripAnsi(gitOut.join(""))).toContain("✗ [2/4] 同步依赖包失败 (npm install)");
    expect(gitErr.join("")).toContain("npm ERR! ERESOLVE");
  });
});
