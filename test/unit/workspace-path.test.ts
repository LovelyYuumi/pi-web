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

it("preserves tilde home paths instead of joining them onto the project cwd", () => {
  expect(toolPath("/repo/proj", "~/.npmrc")).toBe("~/.npmrc");
  expect(toolPath("C:\\Repo\\proj", "~\\.npmrc")).toBe("~/.npmrc");
  expect(toolPath("/repo/proj", "@~/.npmrc")).toBe("~/.npmrc");
  expect(workspaceFile({ folders: [{ path: "/repo/proj" }] }, "/repo/proj", "~/.npmrc")).toBeUndefined();
});
