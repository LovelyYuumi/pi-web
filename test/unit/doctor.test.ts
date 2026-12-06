import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctorChecks } from "../../src/cli/doctor.js";

const FAKE_PI = resolve(import.meta.dirname, "../fixtures/fake-pi.mjs");

describe("piw doctor", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeSandbox(): { stateDir: string; agentDir: string } {
    const root = mkdtempSync(join(tmpdir(), "piw-doctor-"));
    dirs.push(root);
    const stateDir = join(root, "state");
    const agentDir = join(root, "agent");
    return { stateDir, agentDir };
  }

  it("runs offline by default and never leaks credential secrets in JSON output", async () => {
    const { stateDir, agentDir } = makeSandbox();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });

    const dummySecret = "sk-test-secret-never-leak-9876543210";
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultModel: "fake/test" }), "utf8");
    writeFileSync(
      join(agentDir, "models.json"),
      JSON.stringify({ providers: { custom: { apiKey: dummySecret } } }),
      "utf8"
    );
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ openai: { key: dummySecret } }), "utf8");

    const report = await runDoctorChecks({
      version: "0.10.8",
      stateDir,
      agentDir,
      piBin: FAKE_PI,
      includeNetwork: false
    });

    expect(report.networkChecked).toBe(false);
    expect(report.checks.some((c) => c.id === "network")).toBe(false);
    expect(report.checks.find((c) => c.id === "node")?.status).toBe("ok");
    expect(report.checks.find((c) => c.id === "configs")?.status).toBe("ok");

    const jsonText = formatDoctorReport(report, true);
    const parsed = JSON.parse(jsonText) as typeof report;
    expect(parsed.piStudioVersion).toBe("0.10.8");
    expect(jsonText).not.toContain(dummySecret);
  });

  it("flags malformed JSON config files as error without crashing", async () => {
    const { stateDir, agentDir } = makeSandbox();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });

    writeFileSync(join(agentDir, "settings.json"), "{ invalid json", "utf8");

    const report = await runDoctorChecks({
      version: "0.10.8",
      stateDir,
      agentDir,
      piBin: FAKE_PI,
      includeNetwork: false
    });

    const cfgCheck = report.checks.find((c) => c.id === "configs");
    expect(cfgCheck?.status).toBe("error");
    expect(cfgCheck?.summary).toContain("settings.json");
    expect(report.ok).toBe(false);

    const humanText = formatDoctorReport(report, false);
    expect(humanText).toContain("修复建议");
  });

  it("authenticates /internal/health using x-pi-web-control and validates schema fields", async () => {
    const { mkdirSync } = await import("node:fs");
    const http = await import("node:http");
    const { computeServerBuildId } = await import("../../src/server/build-fingerprint.js");
    const { stateDir, agentDir } = makeSandbox();
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    const buildId = computeServerBuildId();

    const seenHeaders: Array<string | string[] | undefined> = [];
    const srv = http.createServer((req, res) => {
      if (req.url === "/internal/health") {
        seenHeaders.push(req.headers["x-pi-web-control"]);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, instanceId: "inst-abc", buildId }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) => srv.listen(0, "127.0.0.1", resolveListen));
    try {
      const addr = srv.address() as { port: number };
      writeFileSync(join(stateDir, "control.token"), "tok-secret-1\n", { mode: 0o600 });
      writeFileSync(
        join(stateDir, "daemon.json"),
        JSON.stringify({
          pid: process.pid,
          port: addr.port,
          host: "127.0.0.1",
          instanceId: "inst-abc",
          startedAt: new Date().toISOString(),
          piBin: FAKE_PI,
          piVersion: "1.8.0",
          idleTimeoutMs: 900_000,
          buildId
        }),
        "utf8"
      );
      // Schema error: unknown property or invalid mcp server transport
      writeFileSync(
        join(agentDir, "mcp.json"),
        JSON.stringify({ mcpServers: { bad: { type: "sse", url: "https://example.com" } } }),
        "utf8"
      );

      const report = await runDoctorChecks({
        version: "0.10.8",
        stateDir,
        agentDir,
        piBin: FAKE_PI,
        includeNetwork: false
      });

      expect(seenHeaders).toEqual(["tok-secret-1"]);
      const daemonCheck = report.checks.find((c) => c.id === "daemon");
      expect(daemonCheck?.summary).toContain("健康运行中");
      expect(daemonCheck?.summary).toContain(String(addr.port));

      const cfgCheck = report.checks.find((c) => c.id === "configs");
      expect(cfgCheck?.status).toBe("error");
      expect(cfgCheck?.summary).toContain("mcp.json");
    } finally {
      await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
    }
  });
});
