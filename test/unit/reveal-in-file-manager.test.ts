import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revealInFileManager } from "../../src/platform/fs-ui.js";

const commands = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: commands.execFile, spawn: commands.spawn }));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "piw reveal 中文 "));
  vi.resetAllMocks();
  commands.execFile.mockImplementation((_bin, _args, _options, done) => done(null, ""));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("selects a macOS bundle directory while preserving regular directory browsing", async () => {
  const bundle = join(dir, "CuaDriver.app");
  mkdirSync(bundle);
  expect(await revealInFileManager(bundle, "darwin", "select")).toBe("selection-requested");
  expect(commands.execFile).toHaveBeenCalledWith("/usr/bin/open", ["-R", bundle], expect.anything(), expect.any(Function));
  expect(await revealInFileManager(dir, "darwin")).toBe("folder-opened");
  expect(commands.execFile).toHaveBeenCalledWith("/usr/bin/open", ["-b", "com.apple.finder", dir], expect.anything(), expect.any(Function));
});

it("passes the exact Unicode path to Windows Shell selection without inserting it into a command", async () => {
  const driver = String.raw`C:\Program Files\用户目录, test's $folder\cua-driver.exe`;
  expect(await revealInFileManager(driver, "win32", "select")).toBe("selection-requested");
  const [file, args, options] = commands.execFile.mock.calls[0]!;
  expect(file).toBe("powershell.exe");
  expect(args).toContain("-STA");
  expect(args.at(-1)).toContain("$view.SelectItem(");
  expect(args.join(" ")).not.toContain(driver);
  expect(options.env.PIW_REVEAL_ITEM).toBe(driver);
  expect(options.windowsHide).toBe(true);
});

it("rejects unsupported platforms cleanly", async () => {
  await expect(revealInFileManager(join(dir, "cua-driver"), "linux", "select")).rejects.toThrow("仅支持 macOS 与 Windows");
});
