import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildEditorArgs, isExternalEditorId, openFileInEditor, resolveEditorInvocation } from "../../src/platform/editor-ui.js";

describe("external editor allowlist", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it("accepts only hardcoded allowlisted editor IDs", () => {
    expect(isExternalEditorId("antigravity")).toBe(true);
    expect(isExternalEditorId("cursor")).toBe(true);
    expect(isExternalEditorId("vscode")).toBe(true);
    expect(isExternalEditorId("zed")).toBe(true);
    expect(isExternalEditorId("idea")).toBe(true);

    expect(isExternalEditorId("vim")).toBe(false);
    expect(isExternalEditorId("/bin/sh")).toBe(false);
    expect(isExternalEditorId("")).toBe(false);
    expect(isExternalEditorId(null)).toBe(false);
    expect(isExternalEditorId(123)).toBe(false);
  });

  it("formats deterministic CLI arguments for --goto and zed file:line:col", () => {
    expect(buildEditorArgs("vscode", "/tmp/demo/app.ts")).toEqual(["/tmp/demo/app.ts"]);
    expect(buildEditorArgs("vscode", "/tmp/demo/app.ts", 42)).toEqual(["--goto", "/tmp/demo/app.ts:42:1"]);
    expect(buildEditorArgs("cursor", "/tmp/demo/app.ts", 12, 8)).toEqual(["--goto", "/tmp/demo/app.ts:12:8"]);
    expect(buildEditorArgs("antigravity", "/tmp/demo/app.ts", 5, 3)).toEqual(["--goto", "/tmp/demo/app.ts:5:3"]);

    expect(buildEditorArgs("zed", "/tmp/demo/app.ts")).toEqual(["/tmp/demo/app.ts"]);
    expect(buildEditorArgs("zed", "/tmp/demo/app.ts", 19, 4)).toEqual(["/tmp/demo/app.ts:19:4"]);
    expect(buildEditorArgs("idea", "/tmp/demo/app.ts")).toEqual(["/tmp/demo/app.ts"]);
    expect(buildEditorArgs("idea", "/tmp/demo/app.ts", 28, 3)).toEqual(["--line", "28", "/tmp/demo/app.ts"]);
    expect(buildEditorArgs("vscode", "/tmp/demo/app.ts", 0, -2)).toEqual(["/tmp/demo/app.ts"]);
  });

  it("rejects non-allowlisted editors, directories, and symlinks before spawning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "piw-editor-ui-"));
    dirs.push(dir);
    const regularFile = join(dir, "sample.ts");
    const subDir = join(dir, "nested");
    const linkFile = join(dir, "link.ts");
    writeFileSync(regularFile, "export const ok = true;\n", "utf8");
    mkdirSync(subDir);
    symlinkSync(regularFile, linkFile);

    await expect(openFileInEditor("vim" as never, regularFile)).rejects.toThrow("不支持的外部编辑器");
    await expect(openFileInEditor("vscode", subDir)).rejects.toThrow("普通文件");
    await expect(openFileInEditor("vscode", linkFile)).rejects.toThrow("普通文件");
  });

  it("launches Windows VS Code/Cursor .cmd shims directly without cmd.exe and blocks shell metacharacters", () => {
    const cmdBin = "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd";
    const shimBody = [
      "@echo off",
      "\"%~dp0\\..\\Code.exe\" \"%~dp0\\..\\resources\\app\\out\\cli.js\" %*"
    ].join("\r\n");

    const direct = resolveEditorInvocation(
      "vscode",
      cmdBin,
      ["--goto", "C:\\repo\\app & whoami.ts:10:1"],
      "win32",
      {
        exists: (p) =>
          p === "C:\\Program Files\\Microsoft VS Code\\Code.exe" ||
          p === "C:\\Program Files\\Microsoft VS Code\\resources\\app\\out\\cli.js",
        readText: () => shimBody
      }
    );
    expect(direct.file).toBe("C:\\Program Files\\Microsoft VS Code\\Code.exe");
    expect(direct.args).toEqual([
      "C:\\Program Files\\Microsoft VS Code\\resources\\app\\out\\cli.js",
      "--goto",
      "C:\\repo\\app & whoami.ts:10:1"
    ]);
    expect(direct.env?.ELECTRON_RUN_AS_NODE).toBe("1");

    // Unparseable batch shim falls back cleanly for plain paths, but rejects cmd metacharacters
    expect(() =>
      resolveEditorInvocation("vscode", "C:\\tools\\custom.cmd", ["C:\\repo\\a&calc.ts"], "win32", {
        exists: () => false,
        readText: () => "@echo off\r\ncustom.exe %*\r\n"
      })
    ).toThrow("元字符");
  });
});
