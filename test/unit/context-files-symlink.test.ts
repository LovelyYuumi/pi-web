import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { listContextFiles, readContextFile, writeContextFile } from "../../src/pi/context-files.js";
import { resolveAllowedGlobalContextSymlink } from "../../src/pi/path-guard.js";

describe("context-files safe global symlink handling", () => {
  const parentTmpRoot = join(homedir(), ".pi-studio-test-tmp");
  const createdDirs: string[] = [];

  afterEach(() => {
    for (const dir of createdDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(() => {
    rmSync(parentTmpRoot, { recursive: true, force: true });
  });

  function makeSandbox(subInsideHome = true) {
    // Keep tests under a temporary directory inside $HOME when validating default homedir confinement.
    const parentBase = subInsideHome ? parentTmpRoot : tmpdir();
    mkdirSync(parentBase, { recursive: true });
    const dir = mkdtempSync(join(parentBase, "ctx-symlink-"));
    createdDirs.push(dir);
    return dir;
  }

  it("allows reading and writing a global AGENTS.md symlinked to a regular .md inside $HOME while preserving the symlink", () => {
    const sandbox = makeSandbox(true);
    const agentDir = join(sandbox, "agent");
    const dotfilesDir = join(sandbox, "dotfiles");
    const realAgents = join(dotfilesDir, "AGENTS.md");
    const linkAgents = join(agentDir, "AGENTS.md");

    mkdirSync(agentDir, { recursive: true });
    mkdirSync(dotfilesDir, { recursive: true });
    writeFileSync(realAgents, "# Initial Rule\nAlways verify.", "utf8");
    if (process.platform !== "win32") {
      chmodSync(realAgents, 0o644);
    }
    symlinkSync(realAgents, linkAgents);

    const payload = listContextFiles(agentDir);
    const entry = payload.files.find((f) => f.id === "global:AGENTS.md");
    expect(entry).toBeTruthy();
    expect(entry?.exists).toBe(true);
    expect(entry?.effective).toBe(true);
    expect(entry?.isSymlink).toBe(true);
    expect(entry?.symlinkBlockedReason).toBeUndefined();
    expect(entry?.symlinkTarget).toBe(realAgents);

    const opened = readContextFile("global:AGENTS.md", agentDir);
    expect(opened.content).toBe("# Initial Rule\nAlways verify.");

    const updated = writeContextFile("global:AGENTS.md", "# Updated Rule\nBe thorough.", agentDir);
    expect(updated.content).toBe("# Updated Rule\nBe thorough.");
    expect(readFileSync(realAgents, "utf8")).toBe("# Updated Rule\nBe thorough.");
    expect(lstatSync(linkAgents).isSymbolicLink()).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(realAgents).mode & 0o777).toBe(0o644);
    }
  });

  it("does not mark AGENTS.md as effective when AGENTS.override.md exists as a blocked symlink", () => {
    const sandbox = makeSandbox(true);
    const agentDir = join(sandbox, "agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "AGENTS.md"), "# Fallback", "utf8");
    const nonMd = join(sandbox, "override.txt");
    writeFileSync(nonMd, "blocked", "utf8");
    symlinkSync(nonMd, join(agentDir, "AGENTS.override.md"));

    const payload = listContextFiles(agentDir);
    const overrideEntry = payload.files.find((f) => f.id === "global:AGENTS.override.md");
    const agentsEntry = payload.files.find((f) => f.id === "global:AGENTS.md");
    expect(overrideEntry?.effective).toBe(false);
    expect(overrideEntry?.symlinkBlockedReason).toBeTruthy();
    expect(agentsEntry?.effective).toBe(false);
  });

  it("rejects global symlinks pointing to sensitive paths, non-.md files, or outside $HOME", () => {
    const fakeHome = makeSandbox(false);
    const outsideDir = makeSandbox(false);
    const agentDir = join(fakeHome, ".pi", "agent");
    mkdirSync(agentDir, { recursive: true });

    const sshDir = join(fakeHome, ".ssh");
    mkdirSync(sshDir, { recursive: true });
    const sshMd = join(sshDir, "id_ed25519.md");
    writeFileSync(sshMd, "secret", "utf8");
    const linkSsh = join(agentDir, "AGENTS.md");
    symlinkSync(sshMd, linkSsh);
    expect(() => resolveAllowedGlobalContextSymlink(linkSsh, agentDir, fakeHome)).toThrow(/敏感文件路径/);

    const authJson = join(agentDir, "auth.json");
    writeFileSync(authJson, "{}", "utf8");
    const linkJson = join(agentDir, "CLAUDE.md");
    symlinkSync(authJson, linkJson);
    expect(() => resolveAllowedGlobalContextSymlink(linkJson, agentDir, fakeHome)).toThrow(/\.md 文件/);

    const outsideMd = join(outsideDir, "AGENTS.md");
    writeFileSync(outsideMd, "outside", "utf8");
    const linkOutside = join(agentDir, "SYSTEM.md");
    symlinkSync(outsideMd, linkOutside);
    expect(() => resolveAllowedGlobalContextSymlink(linkOutside, agentDir, fakeHome)).toThrow(/主目录之外/);
  });

  it("surfaces broken global symlinks cleanly in listContextFiles and throws a clear error on read", () => {
    const sandbox = makeSandbox(true);
    const agentDir = join(sandbox, "agent");
    mkdirSync(agentDir, { recursive: true });
    const linkBroken = join(agentDir, "AGENTS.md");
    symlinkSync(join(sandbox, "missing-target.md"), linkBroken);

    const payload = listContextFiles(agentDir);
    const entry = payload.files.find((f) => f.id === "global:AGENTS.md");
    expect(entry?.isSymlink).toBe(true);
    expect(entry?.symlinkBlockedReason).toContain("不存在");
    expect(() => readContextFile("global:AGENTS.md", agentDir)).toThrow(/不存在/);
  });

  it("still blocks symlinks in project-level AGENTS.md and .pi/SYSTEM.md", () => {
    const sandbox = makeSandbox(true);
    const agentDir = join(sandbox, "agent");
    const projectDir = join(sandbox, "repo");
    const outsideMd = join(sandbox, "secret.md");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    writeFileSync(outsideMd, "secret", "utf8");

    symlinkSync(outsideMd, join(projectDir, "AGENTS.md"));
    symlinkSync(outsideMd, join(projectDir, ".pi", "SYSTEM.md"));

    expect(() => readContextFile("project:AGENTS.md", agentDir, projectDir)).toThrow(/符号链接/);
    expect(() => readContextFile("project:SYSTEM.md", agentDir, projectDir)).toThrow(/符号链接/);
  });
});
