import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRestartDaemonArgs } from "../../src/daemon.js";
import {
  canInstallManagedPi,
  ensurePiBinary,
  exposeManagedPiOnPath,
  getManagedPiBinaryPath,
  isManagedPiBinaryPath,
  isPiStudioManagedPath,
  resolveDaemonPiBinary
} from "../../src/pi/install.js";
import { MANAGED_PI_SHIM_MARKER, parseManagedExeCmdShim } from "../../src/platform/pi-spawn.js";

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

  it("prefers an already-installed managed 1.10.0 Pi binary over an outdated 1.7.0 binary on PATH", async () => {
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
    expect(initial.warning).toContain("1.10.0");

    // Once managed 1.10.0 exists at getManagedPiBinaryPath(stateDir), ensurePiBinary automatically upgrades to it.
    const managedPath = getManagedPiBinaryPath(stateDir);
    writeExecutableScript(managedPath, "1.10.0");

    const upgraded = await ensurePiBinary(stateDir, { offline: true });
    expect(upgraded.version).toBe("1.10.0");
    expect(upgraded.path).toBe(managedPath);
    expect(upgraded.warning).toBeUndefined();

    // Explicit --pi-bin always retains precedence.
    const explicit = await ensurePiBinary(stateDir, { piBin: pathPi, offline: true });
    expect(explicit.version).toBe("1.7.0");
    expect(explicit.path).toBe(pathPi);
  });

  it("links managed Pi onto PATH on POSIX, updates managed links across versions, and never overwrites user-installed pi", () => {
    if (process.platform === "win32") return;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-link-posix-"));
    cleanups.push(tmp);
    const binDir = path.join(tmp, "bin");
    const stateDir = path.join(tmp, "state");
    fs.mkdirSync(binDir, { recursive: true });

    const v19 = path.join(stateDir, "tools", "pi", "1.9.0-darwin-arm64", "pi");
    const v110 = path.join(stateDir, "tools", "pi", "1.10.0-darwin-arm64", "pi");
    writeExecutableScript(v19, "1.9.0");
    writeExecutableScript(v110, "1.10.0");

    expect(isManagedPiBinaryPath(v110, stateDir, "darwin")).toBe(true);
    expect(isManagedPiBinaryPath(path.join(binDir, "pi"), stateDir, "darwin")).toBe(false);

    // 1. Fresh install creates symlink in writable PATH dir
    const first = exposeManagedPiOnPath(v19, stateDir, {
      platform: "darwin",
      binDirOverride: binDir,
      pathEntries: [binDir],
      existingPiPath: null
    });
    expect(first).toMatchObject({ status: "linked", linkPath: path.join(binDir, "pi"), onPath: true });
    expect(fs.readlinkSync(path.join(binDir, "pi"))).toBe(v19);

    // 2. Re-running with same version is a no-op
    const same = exposeManagedPiOnPath(v19, stateDir, {
      platform: "darwin",
      binDirOverride: binDir,
      pathEntries: [binDir],
      existingPiPath: path.join(binDir, "pi")
    });
    expect(same.status).toBe("unchanged");

    // 3. Upgrading to 1.10.0 updates our managed symlink atomically
    const updated = exposeManagedPiOnPath(v110, stateDir, {
      platform: "darwin",
      binDirOverride: binDir,
      pathEntries: [binDir],
      existingPiPath: path.join(binDir, "pi")
    });
    expect(updated.status).toBe("updated");
    expect(fs.readlinkSync(path.join(binDir, "pi"))).toBe(v110);

    // 4. Never overwrites a user-installed `pi` binary
    const userBinDir = path.join(tmp, "user-bin");
    fs.mkdirSync(userBinDir, { recursive: true });
    const userPi = path.join(userBinDir, "pi");
    writeExecutableScript(userPi, "1.10.0");

    const skipped = exposeManagedPiOnPath(v110, stateDir, {
      platform: "darwin",
      binDirOverride: userBinDir,
      pathEntries: [userBinDir],
      existingPiPath: userPi
    });
    expect(skipped).toMatchObject({ status: "skipped_existing", existingPath: userPi });
    expect(fs.lstatSync(userPi).isSymbolicLink()).toBe(false);
  });

  it("writes and updates Windows .cmd/.ps1/sh shims with ownership markers and refuses to overwrite user shims", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-link-win-"));
    cleanups.push(tmp);
    const binDir = path.join(tmp, "npm");
    const stateDir = path.join(tmp, "state");
    fs.mkdirSync(binDir, { recursive: true });

    const v19 = path.join(stateDir, "tools", "pi", "1.9.0-windows-x64", "pi.exe");
    const v110 = path.join(stateDir, "tools", "pi", "1.10.0-windows-x64", "pi.exe");
    fs.mkdirSync(path.dirname(v19), { recursive: true });
    fs.mkdirSync(path.dirname(v110), { recursive: true });
    fs.writeFileSync(v19, "fake-exe-18");
    fs.writeFileSync(v110, "fake-exe-19");

    const linked = exposeManagedPiOnPath(v19, stateDir, {
      platform: "win32",
      binDirOverride: binDir,
      pathEntries: [binDir],
      existingPiPath: null
    });
    expect(linked).toMatchObject({ status: "linked", linkPath: path.join(binDir, "pi.cmd"), onPath: true });
    const cmdText = fs.readFileSync(path.join(binDir, "pi.cmd"), "utf8");
    expect(cmdText).toContain(MANAGED_PI_SHIM_MARKER);
    expect(parseManagedExeCmdShim(path.join(binDir, "pi.cmd"), cmdText)).toBe(v19);
    expect(fs.readFileSync(path.join(binDir, "pi.ps1"), "utf8")).toContain(MANAGED_PI_SHIM_MARKER);
    expect(fs.readFileSync(path.join(binDir, "pi"), "utf8")).toContain(MANAGED_PI_SHIM_MARKER);

    // Updating our managed shims to 1.10.0 succeeds
    const updated = exposeManagedPiOnPath(v110, stateDir, {
      platform: "win32",
      binDirOverride: binDir,
      pathEntries: [binDir],
      existingPiPath: path.join(binDir, "pi.cmd")
    });
    expect(updated.status).toBe("updated");
    expect(parseManagedExeCmdShim(path.join(binDir, "pi.cmd"))).toBe(v110);

    // Non-managed user pi.cmd is never overwritten
    const userDir = path.join(tmp, "user-npm");
    fs.mkdirSync(userDir, { recursive: true });
    const userCmd = path.join(userDir, "pi.cmd");
    fs.writeFileSync(userCmd, "@ECHO off\r\nnode \"%~dp0\\pi.js\" %*\r\n", "utf8");
    const skipped = exposeManagedPiOnPath(v110, stateDir, {
      platform: "win32",
      binDirOverride: userDir,
      pathEntries: [userDir],
      existingPiPath: null
    });
    expect(skipped).toMatchObject({ status: "skipped_existing", existingPath: userCmd });
  });

  it("drops stale managed --pi-bin on daemon restart while preserving explicit custom --pi-bin", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-restart-args-"));
    cleanups.push(tmp);
    const stateDir = path.join(tmp, "state");
    const managedOld = path.join(stateDir, "tools", "pi", "1.9.0-darwin-arm64", "pi");
    const customBin = path.join(tmp, "custom-pi");

    expect(isPiStudioManagedPath(managedOld, stateDir)).toBe(true);
    expect(isPiStudioManagedPath(customBin, stateDir)).toBe(false);

    // Managed --pi-bin is dropped so the upgraded daemon resolves its new baseline automatically
    expect(
      buildRestartDaemonArgs(["--port", "4721", "--pi-bin", managedOld, "--restart-port", "4721"], stateDir)
    ).toEqual(["--port", "4721"]);

    // Explicit user --pi-bin is preserved verbatim
    expect(
      buildRestartDaemonArgs(["--port", "4721", "--pi-bin", customBin, "--restart-port", "4721"], stateDir)
    ).toEqual(["--port", "4721", "--pi-bin", customBin]);

    // Explicit override always wins
    expect(
      buildRestartDaemonArgs(["--port", "4721", "--pi-bin", customBin], stateDir, "/new/pi")
    ).toEqual(["--port", "4721", "--pi-bin", "/new/pi"]);

    if (process.platform !== "win32") {
      const managedCurrent = getManagedPiBinaryPath(stateDir);
      fs.mkdirSync(path.dirname(managedCurrent), { recursive: true });
      fs.writeFileSync(managedCurrent, "#!/bin/sh\necho 1.10.0\n", { mode: 0o755 });
      vi.stubEnv("PATH", path.join(tmp, "empty-path"));
      vi.stubEnv("PI_WEB_PI_BIN", "");
      const resolved = resolveDaemonPiBinary(stateDir);
      expect(resolved.path).toBe(managedCurrent);
      expect(resolved.version).toBe("1.10.0");
    }
  });
});
