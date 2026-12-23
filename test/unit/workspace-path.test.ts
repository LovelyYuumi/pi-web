import { expect, it } from "vitest";
import { toolPath, workspaceFile, workspacePathKey } from "../../src/shared/workspace-path.js";

it("opens the closest registered folder with host-native path semantics", () => {
  for (const [root, cwd, raw, expected] of [
    ["/repo", "/repo/lib", "../App.ts", "App.ts"],
    ["C:\\Repo", "C:\\Repo\\lib", "../App.ts", "App.ts"],
    ["C:\\Repo", "C:\\Repo", "c:\\REPO\\src\\Main.ts", "src/Main.ts"],
    ["\\\\server\\work", "\\\\server\\work\\lib", ".\\main.ts", "lib/main.ts"]
  ]) {
    const folder = { path: root! };
    expect(workspaceFile({ folders: [folder] }, cwd!, raw!)).toEqual({ folder, relPath: expected });
  }
  expect(workspacePathKey("C:/repo/lib.ts")).toBe(workspacePathKey("c:/REPO/LIB.ts"));
  expect(workspaceFile({ folders: [{ path: "D:/Repo" }] }, "C:/other", "/mnt/d/REPO/code.ts")?.relPath).toBe("code.ts");
  const folders = [{ path: "/repo" }, { path: "/repo/lib" }];
  expect(workspaceFile({ folders }, "/repo", "lib/deep.ts")).toEqual({ folder: folders[1], relPath: "deep.ts" });
  expect(workspaceFile({ folders }, "/repo", "../other/file")).toBeUndefined();
});

it("preserves tilde home paths and Pi 1.11+ scoped @ directories", () => {
  expect(toolPath("/repo/proj", "~/.npmrc")).toBe("~/.npmrc");
  expect(toolPath("C:\\Repo\\proj", "~\\.npmrc")).toBe("~/.npmrc");
  expect(toolPath("/repo/proj", "@~/.npmrc")).toBe("~/.npmrc");
  expect(toolPath("/repo/proj", "@types/global.d.ts")).toBe("/repo/proj/@types/global.d.ts");
  expect(toolPath("/repo/proj", "会議\u3000メモ.md")).toBe("/repo/proj/会議\u3000メモ.md");
  expect(workspaceFile({ folders: [{ path: "/repo/proj" }] }, "/repo/proj", "~/.npmrc")).toBeUndefined();
  expect(workspaceFile({ folders: [{ path: "/repo/proj" }] }, "/repo/proj", "@types/global.d.ts")?.relPath).toBe("@types/global.d.ts");
});
