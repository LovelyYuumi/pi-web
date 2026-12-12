import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import type { DaemonStatusPayload, PlatformCapabilities } from "../../src/shared/types.js";

const FAKE_PI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/fake-pi.mjs");
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("platform capabilities API", () => {
  it("requires authentication and reports host capabilities without secrets", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-platform-"));
    const proj = path.join(tmp, "项目 folder");
    fs.mkdirSync(proj, { recursive: true });
    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: path.join(tmp, "agent"),
      writeStateFiles: false
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    expect((await fetch(`${server.url}/api/platform/capabilities`)).status).toBe(401);

    const reg = server.runtimes.registerProject(proj);
    const { handoffCode } = server.auth.mintHandoff(reg.projectId);
    const ex = await fetch(`${server.url}/api/auth/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ code: handoffCode })
    });
    const cookie = ex.headers.get("set-cookie")!.split(";")[0]!;
    const headers = { Cookie: cookie, Origin: server.url };

    const res = await fetch(`${server.url}/api/platform/capabilities`, { headers });
    expect(res.status).toBe(200);
    const caps = (await res.json()) as PlatformCapabilities;
    expect(caps.os).toBe(process.platform === "darwin" || process.platform === "win32" || process.platform === "linux" ? process.platform : "other");
    expect(caps.arch).toBe(process.arch);
    expect(["node-pty", "python3", "none"]).toContain(caps.pty.backend);
    expect(["finder", "explorer", "file-manager"]).toContain(caps.fileManager.kind);
    // The fake Pi reports 1.8.0, so the 1.8 feature flags are on.
    expect(caps.pi.mcpStateless2026).toBe(true);
    expect(JSON.stringify(caps)).not.toMatch(/token|secret|password|apiKey/i);

    const status = (await (await fetch(`${server.url}/api/service/status`, { headers })).json()) as DaemonStatusPayload;
    expect(status.platform?.fileManager.kind).toBe(caps.fileManager.kind);
    const probe = server.url + "/api/service/project-access?projectId=";
    expect((await fetch(probe + reg.projectId)).status).toBe(401);
    expect((await fetch(probe + encodeURIComponent(tmp), {headers})).status).toBe(404);
    expect(await (await fetch(probe + reg.projectId,{headers})).json()).toEqual({result:"accessible"});
    fs.renameSync(proj, path.join(tmp,"moved"));
    expect(await (await fetch(probe + reg.projectId,{headers})).json()).toEqual({result:"missing"});
  });
});
