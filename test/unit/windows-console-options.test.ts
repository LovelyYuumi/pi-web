import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({ execFile: vi.fn(), execFileSync: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => {
  const { promisify } = await import("node:util");
  return {
    ...await importOriginal<typeof import("node:child_process")>(),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: commands.execFile }),
    execFileSync: commands.execFileSync,
    spawn: commands.spawn
  };
});

import { openFileInEditor, resolveEditorBinary } from "../../src/platform/editor-ui.js";
import { openBrowserUrl } from "../../src/platform/open-url.js";
import { runWithGitRepoRefsLock } from "../../src/server/git-ops.js";

describe("background Windows console options", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("hides the editor PATH probe without invoking a shell", () => {
    commands.execFileSync.mockReturnValueOnce(`${process.execPath}\r\n`);
    expect(resolveEditorBinary("vscode", "win32")).toBe(process.execPath);
    expect(commands.execFileSync).toHaveBeenCalledWith("where", ["code"], expect.objectContaining({
      windowsHide: true,
      shell: false
    }));
  });

  it("does not hide an explicitly launched Windows editor executable", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "pi-web-visible-editor-"));
    try {
      const editor = join(tmp, "Code.exe");
      const file = join(tmp, "test.txt");
      writeFileSync(editor, "");
      writeFileSync(file, "");
      commands.execFileSync.mockReturnValueOnce(`${editor}\r\n`);
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      commands.spawn.mockReturnValueOnce(child);
      await openFileInEditor("vscode", file, undefined, undefined, "win32");
      expect(commands.spawn).toHaveBeenCalledWith(editor, [file], expect.objectContaining({
        windowsHide: false,
        detached: true,
        shell: false
      }));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("passes the noninteractive launch options to the detached URL handler", async () => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    commands.spawn.mockReturnValueOnce(child);
    const result = openBrowserUrl("https://example.com/");
    child.emit("exit", 0);
    await expect(result).resolves.toBe(true);
    const launcher = process.platform === "win32" ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    expect(commands.spawn).toHaveBeenCalledWith(launcher, expect.any(Array), {
      windowsHide: true,
      stdio: "ignore",
      detached: true,
      shell: false
    });
  });

  it("hides the Git refs probe while preserving its cwd and timeout", async () => {
    const cwd = process.cwd();
    commands.execFile.mockResolvedValueOnce({ stdout: "", stderr: "" });
    await expect(runWithGitRepoRefsLock(cwd, async () => "locked")).resolves.toBe("locked");
    expect(commands.execFile).toHaveBeenCalledWith("git", ["rev-parse", "--git-common-dir"], {
      cwd,
      timeout: 5000,
      windowsHide: true
    });
  });
});
