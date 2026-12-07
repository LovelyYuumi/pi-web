import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revealInFileManager } from "../../src/platform/fs-ui.js";

const commands = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn(), resolve: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: commands.execFile, spawn: commands.spawn }));
vi.mock("../../src/platform/pi-spawn.js", () => ({ resolveCommandOnPath: commands.resolve }));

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
  expect(args.at(-1)).toContain("SHOpenFolderAndSelectItems");
  expect(args.join(" ")).not.toContain(driver);
  expect(options.env.PIW_REVEAL_ITEM).toBe(driver);
  expect(options.windowsHide).toBe(true);
});

it("uses a file URI over D-Bus and opens the parent if ShowItems is unsupported", async () => {
  const driver = join(dir, "Pi's driver");
  commands.resolve.mockReturnValue("gdbus");
  expect(await revealInFileManager(driver, "linux", "select")).toBe("selection-requested");
  expect(commands.execFile).toHaveBeenCalledWith("gdbus", expect.arrayContaining([
    "org.freedesktop.FileManager1.ShowItems", `['${pathToFileURL(driver).href.replaceAll("'", "%27")}']`
  ]), expect.anything(), expect.any(Function));
  commands.execFile.mockImplementationOnce((_bin, _args, _options, done) => done(new Error("missing D-Bus service")));
  expect(await revealInFileManager(driver, "linux", "select")).toBe("folder-opened");
  expect(commands.execFile).toHaveBeenLastCalledWith("xdg-open", [dirname(driver)], expect.anything(), expect.any(Function));
});

it("reports a missing Linux file manager to its caller", async () => {
  commands.resolve.mockReturnValue(null);
  commands.execFile.mockImplementationOnce((_bin, _args, _options, done) => done(new Error("xdg-open unavailable")));
  await expect(revealInFileManager(join(dir, "cua-driver"), "linux", "select")).rejects.toThrow("xdg-open unavailable");
});
