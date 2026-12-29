import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectInstallMethod } from "../../src/cli/update.js";
import { startPiWebServer } from "../../src/daemon.js";
import { findDesktopAppPath } from "../../src/platform/desktop-app.js";

const FAKE_PI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/fake-pi.mjs");
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("Desktop app integration hooks", () => {
  it("locates macOS and Windows desktop app binaries and honors PI_STUDIO_APP_PATH override", () => {
    expect(
      findDesktopAppPath({
        platform: "darwin",
        homeDir: "/Users/demo",
        env: {},
        exists: (p) => p === "/Applications/Pi Studio.app"
      })
    ).toBe("/Applications/Pi Studio.app");

    expect(
      findDesktopAppPath({
        platform: "darwin",
        homeDir: "/Users/demo",
        env: {},
        exists: (p) => p === "/Users/demo/Applications/Pi Studio.app"
      })
    ).toBe("/Users/demo/Applications/Pi Studio.app");

    expect(
      findDesktopAppPath({
        platform: "win32",
        homeDir: "C:\\Users\\demo",
        env: { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" },
        exists: (p) => p.endsWith("Pi Studio.exe")
      })
    ).toContain("Pi Studio.exe");

    expect(
      findDesktopAppPath({
        platform: "darwin",
        homeDir: "/Users/demo",
        env: { PI_STUDIO_APP_PATH: "/custom/Pi Studio.app" },
        exists: (p) => p === "/custom/Pi Studio.app"
      })
    ).toBe("/custom/Pi Studio.app");
  });

  it("reports desktop install method when PI_STUDIO_DESKTOP=1", () => {
    vi.stubEnv("PI_STUDIO_DESKTOP", "1");
    expect(detectInstallMethod()).toBe("desktop");
  });

  it("exposes launchedBy, connectedClients, and /internal/handoff for desktop shell coordination", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-desktop-hook-"));
    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: path.join(tmp, "agent"),
      writeStateFiles: false,
      launchedBy: "desktop"
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    const headers = { "x-pi-web-control": server.auth.controlToken };
    const healthRes = await fetch(`${server.url}/internal/health`, { headers });
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.launchedBy).toBe("desktop");
    expect(typeof health.livePreviewPort).toBe("number");
    expect((health.livePreviewPort as number) > 0).toBe(true);

    const statusRes = await fetch(`${server.url}/internal/status`, { headers });
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as Record<string, unknown>;
    expect(status.launchedBy).toBe("desktop");
    expect(status.connectedClients).toBe(0);
    expect(typeof status.version).toBe("string");

    const handoffRes = await fetch(`${server.url}/internal/handoff`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: "proj-123" })
    });
    expect(handoffRes.status).toBe(200);
    const handoff = (await handoffRes.json()) as { handoffCode?: string; url?: string };
    expect(typeof handoff.handoffCode).toBe("string");
    expect(handoff.handoffCode!.length).toBeGreaterThan(10);
    expect(handoff.url).toBe(server.url);
  });

  it("ships one-line macOS/Windows desktop installers with SHA-256 verification and Gatekeeper/MOTW cleanup", () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const macScript = fs.readFileSync(path.join(repoRoot, "install-desktop.sh"), "utf8");
    const winScript = fs.readFileSync(path.join(repoRoot, "install-desktop.ps1"), "utf8");
    expect(macScript).toContain("SHA256SUMS");
    expect(macScript).toContain("shasum -a 256");
    expect(macScript).toContain("xattr -dr com.apple.quarantine");
    expect(winScript).toContain("SHA256SUMS");
    expect(winScript).toContain("Get-FileHash");
    expect(winScript).toContain("Unblock-File");

    const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as { version: string };
    const desktopPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "desktop/package.json"), "utf8")) as {
      version: string;
    };
    const tauriConf = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "desktop/src-tauri/tauri.conf.json"), "utf8")
    ) as {
      version: string;
      plugins?: { updater?: { pubkey?: string; endpoints?: string[] } };
    };
    expect(desktopPkg.version).toBe(rootPkg.version);
    expect(tauriConf.version).toBe(rootPkg.version);
    expect(typeof tauriConf.plugins?.updater?.pubkey).toBe("string");
    expect((tauriConf.plugins?.updater?.pubkey ?? "").length).toBeGreaterThan(20);
    expect(tauriConf.plugins?.updater?.endpoints?.[0]).toContain("LovelyYuumi/pi-web");
  });
});
