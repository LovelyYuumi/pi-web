import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scoreIndexedFileMatch, WorkspaceFileIndex } from "../../src/server/workspace-file-index.js";

const tempDirs: string[] = [];
const indices: WorkspaceFileIndex[] = [];

afterEach(async () => {
  while (indices.length > 0) {
    indices.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("§7.3 WorkspaceFileIndex", () => {
  it("indexes files incrementally, excludes secrets/ignored dirs, enforces pinned root, and refreshes on invalidate", async () => {
    const rawRoot = await mkdtemp(join(tmpdir(), "pi-file-index-"));
    tempDirs.push(rawRoot);
    const root = await realpath(rawRoot);
    const outside = await mkdtemp(join(tmpdir(), "pi-file-index-out-"));
    tempDirs.push(outside);

    await mkdir(join(root, "src", "components"), { recursive: true });
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(root, ".hidden"), { recursive: true });
    await writeFile(join(root, "src", "components", "CommandPalette.tsx"), "export {};\n");
    await writeFile(join(root, "src", "index.ts"), "export {};\n");
    await writeFile(join(root, "node_modules", "pkg", "ignored.js"), "module.exports = {};\n");
    await writeFile(join(root, "auth.json"), "{\"token\":\"secret\"}\n");
    await writeFile(join(root, ".hidden", "notes.md"), "hidden\n");
    await writeFile(join(outside, "escape.txt"), "outside\n");
    if (process.platform !== "win32") {
      await symlink(join(outside, "escape.txt"), join(root, "escape-link.txt"));
    }

    const index = new WorkspaceFileIndex();
    indices.push(index);
    const folders = [{ folderId: "f1", name: "app", path: root, addedAt: Date.now() }];

    const res1 = await index.search(folders, "cmdpal", { showHidden: true });
    expect(res1.entries.map((e) => e.relPath)).toContain("src/components/CommandPalette.tsx");

    // Ignored directories, secrets, and escaping symlinks must never be indexed
    const allRes = await index.search(folders, "", { showHidden: true, limit: 100 });
    const allPaths = allRes.entries.map((e) => e.relPath);
    expect(allPaths).not.toContain("node_modules/pkg/ignored.js");
    expect(allPaths).not.toContain("auth.json");
    expect(allPaths).not.toContain("escape-link.txt");
    expect(allPaths).toContain(".hidden/notes.md");

    // showHidden=false hides dotfiles
    const visibleOnly = await index.search(folders, "notes", { showHidden: false });
    expect(visibleOnly.entries).toHaveLength(0);

    // Explicit invalidate picks up newly created file immediately
    await writeFile(join(root, "src", "fresh-feature.ts"), "export const fresh = 1;\n");
    index.invalidateFolder(root);
    const afterCreate = await index.search(folders, "fresh-feature", { showHidden: true });
    expect(afterCreate.entries.map((e) => e.relPath)).toEqual(["src/fresh-feature.ts"]);

    // Concurrent callers sharing one scan: aborting caller 1 must NOT abort caller 2
    index.invalidateFolder(root);
    const ac1 = new AbortController();
    const p1 = index.search(folders, "fresh", { showHidden: true, signal: ac1.signal });
    const p2 = index.search(folders, "fresh", { showHidden: true });
    ac1.abort();
    await expect(p1).rejects.toThrow();
    const res2 = await p2;
    expect(res2.entries.map((e) => e.relPath)).toEqual(["src/fresh-feature.ts"]);

    // Pinned root symlink guard
    if (process.platform !== "win32") {
      const symlinkRoot = join(outside, "alias-root");
      await symlink(root, symlinkRoot, "dir");
      await expect(
        index.search([{ folderId: "f-bad", name: "alias", path: symlinkRoot, addedAt: Date.now() }], "index")
      ).rejects.toThrow("项目目录已改变");
    }
  });

  it("ranks exact filename > prefix > substring > fuzzy subsequence", () => {
    const exact = scoreIndexedFileMatch({ nameLower: "app.tsx", relPathLower: "src/app.tsx", depth: 1 }, "app.tsx");
    const prefix = scoreIndexedFileMatch({ nameLower: "app-shell.tsx", relPathLower: "src/app-shell.tsx", depth: 1 }, "app");
    const sub = scoreIndexedFileMatch({ nameLower: "my-app.tsx", relPathLower: "src/my-app.tsx", depth: 1 }, "app");
    const fuzzy = scoreIndexedFileMatch({ nameLower: "action-panel-picker.tsx", relPathLower: "src/action-panel-picker.tsx", depth: 1 }, "app");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(fuzzy);
    expect(fuzzy).toBeGreaterThan(0);
  });
});
