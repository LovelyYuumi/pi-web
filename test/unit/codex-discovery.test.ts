import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnSyncMock = vi.hoisted(() => vi.fn());
const execFileMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  execFile: (...args: unknown[]) => execFileMock(...args),
  spawn: vi.fn(),
  spawnSync: (...args: unknown[]) => spawnSyncMock(...args)
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  spawnSyncMock.mockReset();
  execFileMock.mockReset();
});

async function load() {
  return import("../../extensions/codex-image.mjs");
}

describe("resolveCodexCli", () => {
  it("honors an explicit PI_STUDIO_CODEX_BIN", async () => {
    vi.stubEnv("PI_STUDIO_CODEX_BIN", "C:\\tools\\codex.exe");
    const { resolveCodexCli } = await load();
    expect(resolveCodexCli()).toBe("C:\\tools\\codex.exe");
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it("discovers the store-packaged codex.exe on Windows", async () => {
    vi.stubEnv("PI_STUDIO_CODEX_BIN", "");
    const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "codex-pkg-"));
    const exeDir = path.join(pkg, "app", "resources");
    fs.mkdirSync(exeDir, { recursive: true });
    fs.writeFileSync(path.join(exeDir, "codex.exe"), "MZ");
    spawnSyncMock.mockReturnValue({ status: 0, stdout: `${pkg}\r\n`, stderr: "" });
    const { resolveCodexCli } = await load();
    const platform = process.platform;
    if (platform !== "win32") {
      // Discovery is Windows-only; on other hosts the PATH name is used.
      expect(resolveCodexCli()).toBe("codex");
    } else {
      expect(resolveCodexCli()).toBe(path.join(exeDir, "codex.exe"));
    }
    fs.rmSync(pkg, { recursive: true, force: true });
  });

  it("falls back to the PATH name when discovery finds nothing", async () => {
    vi.stubEnv("PI_STUDIO_CODEX_BIN", "");
    spawnSyncMock.mockReturnValue({ status: 1, stdout: "", stderr: "" });
    const { resolveCodexCli } = await load();
    expect(resolveCodexCli()).toBe("codex");
  });

  it("resolves Windows PATH executables while ignoring relative/CWD entries and supporting spaces", async () => {
    const { resolveWindowsCmdInPath, resolveCodexSpawnSpec } = await load();
    const files = new Set([
      "codex.exe",
      ".\\codex.cmd",
      "C:\\Program Files\\Codex CLI\\codex.exe",
      "C:\\Tools\\codex.cmd"
    ]);
    const pathEnv = `.;relative-dir;"C:\\Program Files\\Codex CLI";C:\\Tools`;
    expect(resolveWindowsCmdInPath("codex", pathEnv, (p: string) => files.has(p))).toBe(
      "C:\\Program Files\\Codex CLI\\codex.exe"
    );

    const spec = await resolveCodexSpawnSpec(new AbortController().signal, {
      platform: "win32",
      cli: "codex",
      pathEnv,
      exists: (p: string) => files.has(p)
    });
    expect(spec).toEqual({
      file: "C:\\Program Files\\Codex CLI\\codex.exe",
      args: ["app-server", "--listen", "stdio://"]
    });
  });

  it("caches negative lookups on Windows discovery without spawning when absent on POSIX", async () => {
    vi.stubEnv("PI_STUDIO_CODEX_BIN", "");
    execFileMock.mockImplementation((_f: unknown, _a: unknown, _o: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
      cb(new Error("not installed"), "", "");
    });
    const { resolveCodexCliAsync } = await load();
    expect(await resolveCodexCliAsync()).toBe("codex");
    expect(await resolveCodexCliAsync()).toBe("codex");
    expect(execFileMock.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe("openBrowserUrl input guarding", () => {
  it("refuses non-http(s) schemes without launching anything", async () => {
    const { openBrowserUrl } = await import("../../src/platform/open-url.js");
    expect(await openBrowserUrl("javascript:alert(1)")).toBe(false);
    expect(await openBrowserUrl("not a url")).toBe(false);
  });

  it("refuses Windows URLs containing double quotes", async () => {
    const { openBrowserUrl } = await import("../../src/platform/open-url.js");
    if (process.platform === "win32") {
      expect(await openBrowserUrl('https://example.com/"&calc')).toBe(false);
    }
  });
});