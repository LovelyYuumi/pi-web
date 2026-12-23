import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { getPlatformCapabilities, piAtLeast, resetPlatformCapabilitiesCache } from "../../src/platform/index.js";
import { canonicalRealpath, isPathInsideDir, listWindowsDriveRoots, normalizePathForCompare, pathsEqual } from "../../src/platform/paths.js";
import { parseNpmCmdShim, resolvePiInvocation } from "../../src/platform/pi-spawn.js";
import { killPidTree } from "../../src/platform/process.js";
import { parseNativePickedPaths } from "../../src/platform/fs-ui.js";
import { getPtyCapability, resetPtyCapabilityCache, spawnPtyProcess } from "../../src/platform/pty.js";
import { resolveInteractiveShell, resolvePosixShell } from "../../src/platform/shell.js";
import { isPiVersionBelowReference, REFERENCE_PI_VERSION } from "../../src/pi/discovery.js";
import { MANAGED_PI_SHA256, MANAGED_PI_VERSION } from "../../src/pi/install.js";
import { parseWindowsRegProxy } from "../../src/pi/net-proxy.js";
import { renameAtomicWithRetry } from "../../src/server/state-files.js";

const NPM_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  ")",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*'
].join("\r\n");

describe("npm .cmd shim parsing and Pi invocation", () => {
  it("extracts the JS entry from %dp0% and %~dp0 shims on Windows paths", () => {
    const shim = "C:\\Users\\me\\AppData\\Roaming\\npm\\pi.cmd";
    expect(parseNpmCmdShim(shim, NPM_SHIM)).toBe(
      "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js"
    );
    const legacy = '@"%~dp0\\node.exe"  "%~dp0\\node_modules\\pkg\\bin\\cli.js" %*';
    expect(parseNpmCmdShim("C:\\npm\\tool.cmd", legacy)).toBe("C:\\npm\\node_modules\\pkg\\bin\\cli.js");
  });

  it("returns null for batch files that do not launch a JS entry", () => {
    expect(parseNpmCmdShim("C:\\tools\\run.cmd", "@echo off\r\nsome-other.exe %*")).toBeNull();
  });

  it("routes JS fixtures and .cmd shims through node on Windows, and passes POSIX through", () => {
    const base = { execPath: "C:\\node\\node.exe", exists: () => true };
    const js = resolvePiInvocation("fake-pi.mjs", ["--version"], "win32", base);
    expect(js.file).toBe("C:\\node\\node.exe");
    expect(js.args[0]).toMatch(/fake-pi\.mjs$/);
    expect(js.args.slice(1)).toEqual(["--version"]);

    const cmd = resolvePiInvocation("pi", ["--mode", "rpc"], "win32", {
      ...base,
      findOnPath: () => "C:\\npm\\pi.cmd",
      parseShim: () => "C:\\npm\\node_modules\\pi\\cli.js"
    });
    expect(cmd.file).toBe("C:\\node\\node.exe");
    expect(cmd.args).toEqual(["C:\\npm\\node_modules\\pi\\cli.js", "--mode", "rpc"]);
    expect(cmd.resolvedBinaryPath).toBe("C:\\npm\\pi.cmd");

    const batch = resolvePiInvocation("C:\\tools\\pi.bat", ["x"], "win32", {
      ...base,
      parseShim: () => null,
      comspec: "C:\\Windows\\System32\\cmd.exe"
    });
    expect(batch.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(batch.args).toEqual(["/d", "/s", "/c", "C:\\tools\\pi.bat", "x"]);

    const exe = resolvePiInvocation("C:\\pi\\pi.exe", ["x"], "win32", base);
    expect(exe).toEqual({ file: "C:\\pi\\pi.exe", args: ["x"], resolvedBinaryPath: "C:\\pi\\pi.exe" });

    expect(resolvePiInvocation("/usr/local/bin/pi", ["x"], "linux")).toEqual({
      file: "/usr/local/bin/pi",
      args: ["x"],
      resolvedBinaryPath: "/usr/local/bin/pi"
    });
  });
});

describe("path comparison and drive roots", () => {
  it("compares Windows paths case-insensitively with any separator, POSIX paths exactly", () => {
    expect(pathsEqual("C:\\Users\\Me\\Proj", "c:/users/me/proj/", "win32")).toBe(true);
    expect(pathsEqual("/Users/Me/proj", "/users/me/proj", "linux")).toBe(false);
    expect(normalizePathForCompare("C:\\", "win32")).toBe("c:/");
  });

  it("respects directory boundaries when checking containment", () => {
    expect(isPathInsideDir("/app", "/app/src/index.ts", "linux")).toBe(true);
    expect(isPathInsideDir("/app", "/app", "linux")).toBe(true);
    expect(isPathInsideDir("/app", "/app-2/file", "linux")).toBe(false);
    expect(isPathInsideDir("C:\\Work\\App", "c:\\work\\app\\SRC\\a.ts", "win32")).toBe(true);
    expect(isPathInsideDir("C:\\Work\\App", "C:\\Work\\App-2\\a.ts", "win32")).toBe(false);
  });

  it("lists only mounted drive letters", () => {
    const roots = listWindowsDriveRoots((p) => p === "C:\\" || p === "D:\\");
    expect(roots).toEqual([
      { name: "C:", path: "C:\\" },
      { name: "D:", path: "D:\\" }
    ]);
  });
});

describe("Windows WinINET proxy parsing", () => {
  it("reads a single global proxy and expands <local>", () => {
    const out = [
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    127.0.0.1:7890",
      "    ProxyOverride    REG_SZ    localhost;127.*;<local>"
    ].join("\r\n");
    const info = parseWindowsRegProxy(out);
    expect(info.httpProxyUrl).toBe("http://127.0.0.1:7890/");
    expect(info.httpsProxyUrl).toBe("http://127.0.0.1:7890/");
    expect(info.exceptions).toEqual(expect.arrayContaining(["localhost", "127.*", "127.0.0.1"]));
  });

  it("reads per-scheme proxies", () => {
    const out = [
      "    ProxyEnable    REG_DWORD    0x1",
      "    ProxyServer    REG_SZ    http=proxy.a:80;https=proxy.b:443;ftp=proxy.c:21"
    ].join("\n");
    const info = parseWindowsRegProxy(out);
    expect(info.httpProxyUrl).toBe("http://proxy.a/");
    expect(info.httpsProxyUrl).toBe("http://proxy.b:443/");
  });

  it("ignores a disabled proxy", () => {
    const out = "    ProxyEnable    REG_DWORD    0x0\n    ProxyServer    REG_SZ    127.0.0.1:7890";
    expect(parseWindowsRegProxy(out)).toEqual({ exceptions: [] });
  });
});

describe("interactive shell selection", () => {
  it("prefers pwsh, then powershell, Git Bash, COMSPEC on Windows", () => {
    const none = () => null;
    expect(resolveInteractiveShell(undefined, { platform: "win32", findOnPath: (c) => (c === "pwsh.exe" ? "C:\\pwsh.exe" : null), exists: () => false }))
      .toBe("C:\\pwsh.exe");
    expect(resolveInteractiveShell(undefined, { platform: "win32", findOnPath: (c) => (c === "powershell.exe" ? "C:\\ps.exe" : null), exists: () => false }))
      .toBe("C:\\ps.exe");
    expect(resolveInteractiveShell(undefined, { platform: "win32", findOnPath: none, exists: (p) => p.endsWith("Git\\bin\\bash.exe") }))
      .toBe("C:\\Program Files\\Git\\bin\\bash.exe");
    expect(resolveInteractiveShell(undefined, { platform: "win32", findOnPath: none, exists: () => false, env: { COMSPEC: "C:\\cmd.exe" } }))
      .toBe("C:\\cmd.exe");
  });

  it("honours a preferred shell and falls back through $SHELL, zsh, bash, sh on POSIX", () => {
    expect(resolveInteractiveShell("/opt/fish", { platform: "linux", exists: (p) => p === "/opt/fish" })).toBe("/opt/fish");
    expect(resolveInteractiveShell(undefined, { platform: "linux", env: { SHELL: "/bin/zsh" }, exists: (p) => p === "/bin/zsh" })).toBe("/bin/zsh");
    expect(resolveInteractiveShell(undefined, { platform: "linux", env: {}, exists: (p) => p === "/bin/bash" })).toBe("/bin/bash");
    expect(resolveInteractiveShell(undefined, { platform: "linux", env: {}, exists: () => false })).toBe("/bin/sh");
  });

  it("prefers Git Bash over Windows System32 WSL bash launcher for POSIX scripts", () => {
    expect(
      resolvePosixShell({
        platform: "win32",
        env: { PROGRAMFILES: "C:\\Program Files" },
        exists: (p) => p === "C:\\Program Files\\Git\\bin\\bash.exe",
        findOnPath: () => "C:\\Windows\\System32\\bash.exe"
      })
    ).toBe("C:\\Program Files\\Git\\bin\\bash.exe");
    expect(
      resolvePosixShell({
        platform: "win32",
        env: {},
        exists: () => false,
        findOnPath: () => "D:\\PortableGit\\usr\\bin\\bash.exe"
      })
    ).toBe("D:\\PortableGit\\usr\\bin\\bash.exe");
    expect(resolvePosixShell({ platform: "darwin", exists: (p) => p === "/bin/bash" })).toBe("/bin/bash");
    expect(canonicalRealpath(process.cwd())).toBeTruthy();
  });
});

describe("atomic rename retry", () => {
  const err = (code: string) => Object.assign(new Error(code), { code });

  it("recovers after transient EPERM/EBUSY failures", () => {
    let calls = 0;
    const delays: number[] = [];
    renameAtomicWithRetry("a", "b", {
      renameFn: () => {
        calls += 1;
        if (calls < 3) throw err(calls === 1 ? "EPERM" : "EBUSY");
      },
      sleep: (ms) => delays.push(ms)
    });
    expect(calls).toBe(3);
    expect(delays).toHaveLength(2);
  });

  it("rethrows non-transient errors immediately and gives up after the attempt limit", () => {
    let calls = 0;
    expect(() => renameAtomicWithRetry("a", "b", { renameFn: () => { calls += 1; throw err("ENOENT"); }, sleep: () => {} })).toThrow("ENOENT");
    expect(calls).toBe(1);
    calls = 0;
    expect(() => renameAtomicWithRetry("a", "b", { maxAttempts: 3, renameFn: () => { calls += 1; throw err("EPERM"); }, sleep: () => {} })).toThrow("EPERM");
    expect(calls).toBe(3);
  });
});

describe("PTY backends", () => {
  const original = process.env.PI_WEB_PTY_BACKEND;
  afterEach(() => {
    if (original === undefined) delete process.env.PI_WEB_PTY_BACKEND;
    else process.env.PI_WEB_PTY_BACKEND = original;
    resetPtyCapabilityCache();
    resetPlatformCapabilitiesCache();
  });

  function runOnce(): Promise<string> {
    return new Promise((resolve, reject) => {
      const pty = spawnPtyProcess({
        file: process.execPath,
        args: ["-e", "process.stdout.write('PTY_OK_MARKER')"],
        cwd: process.cwd(),
        cols: 80,
        rows: 24
      });
      let out = "";
      const timer = setTimeout(() => {
        pty.kill();
        reject(new Error(`timed out; output so far: ${out}`));
      }, 10_000);
      pty.onData((chunk) => (out += chunk.toString("utf8")));
      pty.onError((e) => {
        clearTimeout(timer);
        reject(e);
      });
      pty.onExit(() => {
        clearTimeout(timer);
        resolve(out);
      });
    });
  }

  it("runs a command through node-pty", async () => {
    process.env.PI_WEB_PTY_BACKEND = "node-pty";
    resetPtyCapabilityCache();
    expect(getPtyCapability()).toMatchObject({ available: true, backend: "node-pty" });
    expect(await runOnce()).toContain("PTY_OK_MARKER");
  });

  it.skipIf(process.platform === "win32")("runs a command through the python3 bridge", async () => {
    process.env.PI_WEB_PTY_BACKEND = "python3";
    resetPtyCapabilityCache();
    const cap = getPtyCapability();
    if (!cap.available) return; // python3 is not installed on this host
    expect(cap.backend).toBe("python3");
    expect(await runOnce()).toContain("PTY_OK_MARKER");
  });

  it("degrades gracefully when no backend is allowed", () => {
    process.env.PI_WEB_PTY_BACKEND = "none";
    resetPtyCapabilityCache();
    expect(getPtyCapability()).toMatchObject({ available: false, backend: "none" });
    expect(() => spawnPtyProcess({ file: "x", args: [], cwd: ".", cols: 80, rows: 24 })).toThrow(/PI_WEB_PTY_BACKEND=none/);
    resetPlatformCapabilitiesCache();
    expect(getPlatformCapabilities("1.8.0").pty.available).toBe(false);
  });
});

describe("process tree kill", () => {
  it.skipIf(process.platform === "win32")("terminates a child by pid", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    killPidTree(child.pid, { signal: "SIGKILL" });
    await exited;
    expect(child.signalCode).toBe("SIGKILL");
  });

  it("ignores missing pids", () => {
    expect(() => killPidTree(undefined)).not.toThrow();
  });
});

describe("platform capabilities and managed Pi release", () => {
  afterEach(() => resetPlatformCapabilitiesCache());

  it("derives feature flags from the connected Pi version", () => {
    expect(getPlatformCapabilities("1.8.0").pi).toEqual({
      mcpStateless2026: true,
      mcpSchema: true,
      powershellTool: true,
      openrouterChatImages: true,
      appendUsage: true,
      codemodePendingNamespaces: false,
      literalToolPaths: false,
      typedModelsJson: false
    });
    expect(Object.values(getPlatformCapabilities("1.7.0").pi).every((v) => v === false)).toBe(true);
    expect(Object.values(getPlatformCapabilities(undefined).pi).every((v) => v === false)).toBe(true);
    expect(piAtLeast("1.9.2", 1, 8)).toBe(true);
    expect(piAtLeast("2.0.0", 1, 8)).toBe(true);
  });

  it("reports the host file manager without exposing secrets", () => {
    const caps = getPlatformCapabilities("1.8.0");
    expect(["darwin", "win32", "linux", "other"]).toContain(caps.os);
    expect(["finder", "explorer", "file-manager"]).toContain(caps.fileManager.kind);
    expect(JSON.stringify(caps)).not.toMatch(/token|secret|password/i);
  });

  it("pins the managed Pi release to 1.11.0 with a digest for every supported platform", () => {
    expect(MANAGED_PI_VERSION).toBe("1.11.0");
    expect(Object.keys(MANAGED_PI_SHA256).sort()).toEqual([
      "darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64"
    ]);
    for (const digest of Object.values(MANAGED_PI_SHA256)) expect(digest).toMatch(/^[0-9a-f]{64}$/);
    const caps110 = getPlatformCapabilities("1.10.0");
    expect(caps110.pi.codemodePendingNamespaces).toBe(true);
    expect(caps110.pi.literalToolPaths).toBe(false);
    expect(caps110.pi.typedModelsJson).toBe(false);
    const caps111 = getPlatformCapabilities("1.11.0");
    expect(caps111.pi.codemodePendingNamespaces).toBe(true);
    expect(caps111.pi.literalToolPaths).toBe(true);
    expect(caps111.pi.typedModelsJson).toBe(true);
  });

  it("parses and deduplicates multi-select directory paths from native pickers", () => {
    expect(parseNativePickedPaths("")).toEqual([]);
    expect(parseNativePickedPaths("/Users/demo/proj-a/\n/Users/demo/proj-b/\n/Users/demo/proj-a/\n")).toEqual([
      "/Users/demo/proj-a",
      "/Users/demo/proj-b"
    ]);
    expect(parseNativePickedPaths("/\r\nC:\\\r\nC:\\Work\\App\\\r\n")).toEqual([
      "/",
      "C:\\",
      "C:\\Work\\App"
    ]);
  });
});
