import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canInstallManagedPi, ensurePiBinary, getManagedPiBinaryPath } from "../../src/pi/install.js";

const cleanups: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length > 0) {
    await fs.promises.rm(cleanups.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function writeExecutableScript(targetFile: string, versionText: string): void {
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  if (process.platform === "win32") {
    const jsPath = `${targetFile}.mjs`;
    fs.writeFileSync(jsPath, `process.stdout.write(${JSON.stringify(versionText + "\n")});\n`, "utf8");
    const cmdPath = targetFile.endsWith(".cmd") || targetFile.endsWith(".exe") ? targetFile : `${targetFile}.cmd`;
    fs.writeFileSync(cmdPath, `@node "${jsPath}" %*\r\n`, "utf8");
  } else {
    fs.writeFileSync(
      targetFile,
      `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(versionText + "\n")});\n`,
      { mode: 0o755 }
    );
  }
}

describe("Managed Pi binary selection and upgrade fallback", () => {
  it("reports managed platform availability accurately", () => {
    const supported =
      ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"].includes(
        `${process.platform}-${process.arch}`
      );
    expect(canInstallManagedPi()).toBe(supported);
  });

  it("prefers an already-installed managed 1.8.0 Pi binary over an outdated 1.7.0 binary on PATH", async () => {
    if (process.platform === "win32") {
      // On Windows getManagedPiBinaryPath produces pi.exe; simulate explicit fallback logic cleanly on POSIX script hosts.
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-install-test-"));
    cleanups.push(tmp);
    const binDir = path.join(tmp, "bin");
    const stateDir = path.join(tmp, "state");

    const pathPi = path.join(binDir, "pi");
    writeExecutableScript(pathPi, "1.7.0");

    vi.stubEnv("PATH", `${binDir}${path.delimiter}${process.env.PATH || ""}`);
    vi.stubEnv("PI_WEB_PI_BIN", "");

    // Without a managed install yet, resolves 1.7.0 with an upgrade warning.
    const initial = await ensurePiBinary(stateDir, { offline: true });
    expect(initial.version).toBe("1.7.0");
    expect(initial.warning).toContain("1.8.0");

    // Once managed 1.8.0 exists at getManagedPiBinaryPath(stateDir), ensurePiBinary automatically upgrades to it.
    const managedPath = getManagedPiBinaryPath(stateDir);
    writeExecutableScript(managedPath, "1.8.0");

    const upgraded = await ensurePiBinary(stateDir, { offline: true });
    expect(upgraded.version).toBe("1.8.0");
    expect(upgraded.path).toBe(managedPath);
    expect(upgraded.warning).toBeUndefined();

    // Explicit --pi-bin always retains precedence.
    const explicit = await ensurePiBinary(stateDir, { piBin: pathPi, offline: true });
    expect(explicit.version).toBe("1.7.0");
    expect(explicit.path).toBe(pathPi);
  });
});
