import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderHelp } from "../../src/cli/format.js";
import { checkLatestRelease, compareSemver, detectInstallMethod, getPackageRoot } from "../../src/cli/update.js";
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
});
