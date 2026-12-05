import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { getFolderGitDiff, listFolderTreePage, searchFolderFiles } from "../../src/server/workspace-inspector.js";

it("lists all 1,500 entries, restarts changed pages and searches a closed subdirectory", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-tree-pages-"));
  const big = join(root, "many");
  try {
    await mkdir(big);
    const names = Array.from({ length: 1500 }, (_, i) => "sample-" + String(i).padStart(4, "0") + ".md");
    for (let n = 0; n < names.length; n += 50) {
      await Promise.all(names.slice(n, n + 50).map(name => writeFile(join(big, name), "x")));
    }
    const first = await listFolderTreePage("f", root, "many", false, 0, null);
    const second = await listFolderTreePage("f", root, "many", false, 500, first.revision);
    const third = await listFolderTreePage("f", root, "many", false, 1000, first.revision);
    expect(first.total).toBe(1500);
    expect([...first.entries, ...second.entries, ...third.entries].map(e => e.name)).toEqual(names);
    await rename(join(big, names.at(-1)!), join(big, "end-of-list.md"));
    const refreshed = await listFolderTreePage("f", root, "many", false, 500, first.revision);
    expect(refreshed.offset).toBe(0);
    expect((await searchFolderFiles("f", root, "end-of-list", false, new AbortController().signal)).entries)
      .toMatchObject([{ relPath: "many/end-of-list.md", folderId: "f" }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("applies credential and hidden-path rules to file search and directory pages", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-tree-visible-"));
  try {
    const hidden = join(root, ".hidden");
    await mkdir(hidden);
    await Promise.all([
      writeFile(join(root, "auth.json"), "{}"),
      writeFile(join(root, "mcp-auth.json"), "{}"),
      writeFile(join(hidden, "nested.md"), "x")
    ]);
    if (process.platform !== "win32") {
      await symlink(join(root, "auth.json"), join(root, "credential-alias.json"));
      await symlink(hidden, join(root, "visible-alias"), "dir");
    }
    const search = (query: string, showHidden: boolean) =>
      searchFolderFiles("f", root, query, showHidden, new AbortController().signal);
    expect((await listFolderTreePage("f", root, "", false, 0, null)).entries).toEqual([]);
    expect((await search("auth", true)).entries).toEqual([]);
    expect((await search("credential-alias", true)).entries).toEqual([]);
    await expect(getFolderGitDiff("f", root, "auth.json")).rejects.toThrow("禁止查看认证凭据文件");
    expect((await search("nested", false)).entries).toEqual([]);
    expect((await search("nested", true)).entries).toMatchObject([{ relPath: ".hidden/nested.md" }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
