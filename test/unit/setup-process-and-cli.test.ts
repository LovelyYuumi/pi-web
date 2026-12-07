import { describe, expect, it } from "vitest";
import { candidateQoderDirs, isQoderIdePath } from "../../extensions/qoder/cli.mjs";
import { buildSetupEnv, npmCommand } from "../../src/pi/setup-process.js";

describe("cross-platform Qoder CLI discovery", () => {
  it("probes macOS Homebrew, nvm/node exec dir, and user bin paths even on stripped daemon PATH", () => {
    const dirs = candidateQoderDirs({
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin" },
      homeDir: "/Users/alice",
      execPath: "/Users/alice/.nvm/versions/node/v22.14.0/bin/node"
    });
    expect(dirs.slice(0, 2)).toEqual(["/usr/bin", "/bin"]);
    expect(dirs).toContain("/Users/alice/.nvm/versions/node/v22.14.0/bin");
    expect(dirs).toContain("/opt/homebrew/bin");
    expect(dirs).toContain("/usr/local/bin");
    expect(dirs).toContain("/Users/alice/.local/bin");
    expect(dirs).toContain("/Users/alice/.qoder/bin");
    expect(dirs).toContain("/Users/alice/.volta/bin");
    expect(dirs).toContain("/Users/alice/.bun/bin");
  });

  it("probes Windows npm, pnpm, Volta, Scoop, and Bun directories with case-insensitive Path handling", () => {
    const dirs = candidateQoderDirs({
      platform: "win32",
      env: {
        Path: "C:\\Windows\\System32;C:\\Users\\Alice\\AppData\\Roaming\\npm",
        APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local"
      },
      homeDir: "C:\\Users\\Alice",
      execPath: "C:\\Program Files\\nodejs\\node.exe"
    });
    expect(dirs[0]).toBe("C:\\Windows\\System32");
    // Deduplicates case-insensitively without repeating APPDATA\npm
    expect(dirs.filter((d) => d.toLowerCase() === "c:\\users\\alice\\appdata\\roaming\\npm")).toHaveLength(1);
    expect(dirs).toContain("C:\\Program Files\\nodejs");
    expect(dirs).toContain("C:\\Users\\Alice\\AppData\\Local\\pnpm");
    expect(dirs).toContain("C:\\Users\\Alice\\AppData\\Local\\Volta\\bin");
    expect(dirs).toContain("C:\\Users\\Alice\\scoop\\shims");
    expect(dirs).toContain("C:\\Users\\Alice\\.bun\\bin");
  });

  it("rejects macOS and Windows desktop Qoder IDE binaries while allowing real CLI shims", () => {
    expect(isQoderIdePath("/Applications/Qoder.app/Contents/MacOS/Qoder")).toBe(true);
    expect(isQoderIdePath("/Users/alice/.qoder/entry/qoder")).toBe(true);
    expect(isQoderIdePath("C:\\Users\\Alice\\AppData\\Local\\Programs\\Qoder\\Qoder.exe")).toBe(true);
    expect(isQoderIdePath("C:\\Program Files\\Qoder\\Qoder.exe")).toBe(true);

    expect(isQoderIdePath("/opt/homebrew/bin/qodercli")).toBe(false);
    expect(isQoderIdePath("C:\\Users\\Alice\\AppData\\Roaming\\npm\\qodercli.cmd")).toBe(false);
  });
});

describe("cross-platform setup installer environment and npm resolution", () => {
  it("resolves Windows Volta/Scoop npm via PATH when sibling npm-cli.js does not exist", () => {
    const volta = npmCommand(["install", "pkg"], {
      platform: "win32",
      execPath: "C:\\Users\\Alice\\AppData\\Local\\Volta\\bin\\node.exe",
      exists: (p) => p === "C:\\Users\\Alice\\AppData\\Local\\Volta\\bin\\npm.exe",
      findOnPath: () => "C:\\Users\\Alice\\AppData\\Local\\Volta\\bin\\npm.exe"
    });
    expect(volta).toEqual({
      file: "C:\\Users\\Alice\\AppData\\Local\\Volta\\bin\\npm.exe",
      args: ["install", "pkg"]
    });

    const shim = npmCommand(["install", "pkg"], {
      platform: "win32",
      execPath: "C:\\scoop\\apps\\nodejs\\current\\node.exe",
      exists: (p) => p === "C:\\scoop\\apps\\nodejs\\current\\node_modules\\npm\\bin\\npm-cli.js",
      findOnPath: () => "C:\\scoop\\shims\\npm.cmd",
      parseShim: () => "C:\\scoop\\apps\\nodejs\\current\\node_modules\\npm\\bin\\npm-cli.js"
    });
    expect(shim).toEqual({
      file: "C:\\scoop\\apps\\nodejs\\current\\node.exe",
      args: ["C:\\scoop\\apps\\nodejs\\current\\node_modules\\npm\\bin\\npm-cli.js", "install", "pkg"]
    });
  });

  it("prefers sibling npm on macOS/Linux when present and augments stripped PATH without overriding precedence", () => {
    const macNpm = npmCommand(["install", "pkg"], {
      platform: "darwin",
      execPath: "/Users/alice/.nvm/versions/node/v22.14.0/bin/node",
      exists: (p) => p === "/Users/alice/.nvm/versions/node/v22.14.0/bin/npm"
    });
    expect(macNpm).toEqual({
      file: "/Users/alice/.nvm/versions/node/v22.14.0/bin/npm",
      args: ["install", "pkg"]
    });

    const macEnv = buildSetupEnv(
      { PATH: "/usr/bin:/bin" },
      undefined,
      { platform: "darwin", execPath: "/Users/alice/.nvm/versions/node/v22.14.0/bin/node" }
    );
    expect(macEnv.PATH?.startsWith("/usr/bin:/bin:")).toBe(true);
    expect(macEnv.PATH).toContain("/Users/alice/.nvm/versions/node/v22.14.0/bin");
    expect(macEnv.PATH).toContain("/opt/homebrew/bin");

    const winEnv = buildSetupEnv(
      {
        Path: "\"C:\\Windows\\System32\"",
        APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local"
      },
      { PATH: "C:\\Windows\\System32;C:\\Custom\\Bin" },
      { platform: "win32", execPath: "C:\\Program Files\\nodejs\\node.exe", homeDir: "C:\\Users\\Alice" }
    );
    expect(winEnv.PATH).toBeUndefined();
    expect(winEnv.Path?.startsWith("C:\\Windows\\System32;C:\\Custom\\Bin;")).toBe(true);
    expect(winEnv.Path).toContain("C:\\Users\\Alice\\AppData\\Roaming\\npm");
    expect(winEnv.Path).toContain("C:\\Users\\Alice\\scoop\\shims");

    const strippedVolta = npmCommand(["install", "pkg"], {
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      env: {
        Path: "C:\\Windows\\System32",
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local"
      },
      homeDir: "C:\\Users\\Alice",
      exists: (p) => p === "C:\\Users\\Alice\\AppData\\Local\\Volta\\bin\\npm.exe",
      findOnPath: () => null
    });
    expect(strippedVolta).toEqual({
      file: "C:\\Users\\Alice\\AppData\\Local\\Volta\\bin\\npm.exe",
      args: ["install", "pkg"]
    });
  });
});
