import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { getFolderGitDiff, listFolderTreePage, searchFolderFiles } from "../../src/server/workspace-inspector.js";

const execFileAsync = promisify(execFile);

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

it("blocks directory pathspecs in getFolderGitDiff and enforces pinned roots on tree/search", async () => {
  const base = await mkdtemp(join(tmpdir(), "pi-diff-guard-"));
  const repo = join(base, "repo");
  const targetA = join(base, "target-a");
  const targetB = join(base, "target-b");
  const aliasRoot = join(base, "pinned-alias");
  try {
    await mkdir(join(repo, ".pi"), { recursive: true });
    await writeFile(join(repo, ".pi", "auth.json"), "{\"openai\":{\"key\":\"old\"}}\n");
    await execFileAsync("git", ["init"], { cwd: repo });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    await execFileAsync("git", ["config", "user.name", "Tester"], { cwd: repo });
    await execFileAsync("git", ["add", ".pi/auth.json"], { cwd: repo });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo });
    await writeFile(join(repo, ".pi", "auth.json"), "{\"openai\":{\"key\":\"secret-new\"}}\n");

    await expect(getFolderGitDiff("f", repo, ".pi")).rejects.toThrow("仅支持查看单个文件的 Git 差异");

    // Deleted directory pathspec containing auth.json must also be rejected.
    await rm(join(repo, ".pi"), { recursive: true, force: true });
    await expect(getFolderGitDiff("f", repo, ".pi")).rejects.toThrow("禁止查看认证凭据文件");

    // Tracked models.json and untracked .env must redact secrets in git diff; malformed models.json is blocked.
    await mkdir(join(repo, ".pi"), { recursive: true });
    const modelsPath = join(repo, ".pi", "models.json");
    await writeFile(modelsPath, JSON.stringify({
      providers: { custom: { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "sk-old-secret-111", api: "openai-completions", models: [] } }
    }, null, 2));
    await execFileAsync("git", ["add", ".pi/models.json"], { cwd: repo });
    await execFileAsync("git", ["commit", "-m", "add models"], { cwd: repo });
    await writeFile(modelsPath, JSON.stringify({
      providers: { custom: { baseUrl: "http://127.0.0.1:9999/v1", apiKey: "sk-new-secret-222", api: "openai-completions", models: [] } }
    }, null, 2));
    const modelsDiff = await getFolderGitDiff("f", repo, ".pi/models.json");
    expect(modelsDiff.diff).not.toContain("sk-old-secret-111");
    expect(modelsDiff.diff).not.toContain("sk-new-secret-222");

    await writeFile(modelsPath, "{ broken json \"apiKey\": \"sk-raw-secret-333\"");
    await expect(getFolderGitDiff("f", repo, ".pi/models.json")).rejects.toThrow("无法安全脱敏");

    await writeFile(join(repo, ".env"), "OPENAI_API_KEY=sk-untracked-999\nPUBLIC_FLAG=yes\n");
    const envDiff = await getFolderGitDiff("f", repo, ".env");
    expect(envDiff.isUntracked).toBe(true);
    expect(envDiff.diff).not.toContain("sk-untracked-999");
    expect(envDiff.diff).toContain("PUBLIC_FLAG=yes");
    expect(envDiff.diff).toContain("__PI_STUDIO_REDACTED__");

    if (process.platform !== "win32") {
      await mkdir(targetA, { recursive: true });
      await mkdir(targetB, { recursive: true });
      await writeFile(join(targetB, "moved.ts"), "export const x = 1;\n");
      await symlink(targetA, aliasRoot, "dir");
      await expect(listFolderTreePage("f", aliasRoot, "", false, 0, null, { enforcePinnedRoot: true }))
        .rejects.toThrow("项目目录已改变");
      await expect(searchFolderFiles("f", aliasRoot, "moved", false, new AbortController().signal, { enforcePinnedRoot: true }))
        .rejects.toThrow("项目目录已改变");
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
