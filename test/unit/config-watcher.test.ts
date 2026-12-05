import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyConfigFilename, ConfigWatcher } from "../../src/server/config-watcher.js";
import type { RegisteredProject } from "../../src/shared/types.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("ConfigWatcher & filename classification", () => {
  it("classifies global and project config filenames accurately while ignoring sessions & temp files", () => {
    expect(classifyConfigFilename("models.json")).toBe("models");
    expect(classifyConfigFilename("settings.json")).toBe("settings");
    expect(classifyConfigFilename("auth.json")).toBe("auth");
    expect(classifyConfigFilename("mcp-auth.json")).toBe("auth");
    expect(classifyConfigFilename("mcp.json")).toBe("mcp");
    expect(classifyConfigFilename("trust.json")).toBe("trust");
    expect(classifyConfigFilename("keybindings.json")).toBe("keybindings");
    expect(classifyConfigFilename("AGENTS.override.md")).toBe("context");
    expect(classifyConfigFilename("skills/foo/SKILL.md")).toBe("skills");
    expect(classifyConfigFilename("prompts/review.md")).toBe("prompts");
    expect(classifyConfigFilename("themes/dark.json")).toBe("themes");
    expect(classifyConfigFilename("agents/coder.md")).toBe("agents");
    expect(classifyConfigFilename("sessions/abc.jsonl")).toBeNull();
    expect(classifyConfigFilename("models.json.tmp.123")).toBeNull();
    expect(classifyConfigFilename(".DS_Store")).toBeNull();
    expect(classifyConfigFilename("custom.md", "skills")).toBe("skills");
    expect(classifyConfigFilename("skill/node_modules/pkg/index.js", "skills")).toBeNull();
  });

  it("emits external updates on disk mutation and suppresses recent internal writes", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-watch-"));
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const events: Array<{ scope: string; resource: string }> = [];
    const watcher = new ConfigWatcher({
      agentDir,
      debounceMs: 60,
      onChange: (ev) => events.push(ev)
    });
    cleanups.push(() => watcher.close());

    // Internal write suppression for models
    watcher.markInternalWrite("models", 500);
    fs.writeFileSync(path.join(agentDir, "models.json"), '{"providers":{}}', "utf8");
    await new Promise((r) => setTimeout(r, 150));
    expect(events.filter((e) => e.resource === "models")).toHaveLength(0);

    // Clear suppression window then write externally -> must emit external update
    await new Promise((r) => setTimeout(r, 450));
    fs.writeFileSync(path.join(agentDir, "settings.json"), '{"theme":"dark"}', "utf8");
    await new Promise((r) => setTimeout(r, 250));
    expect(events).toContainEqual({ scope: "global", resource: "settings" });
  });

  it("watches nested Skills across direct writes, atomic saves, and new compatibility folders", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-skill-watch-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    const globalSkill = path.join(agentDir, "skills", "global-demo", "SKILL.md");
    const projectDir = path.join(tmp, "project");
    const projectSkillRoot = path.join(projectDir, ".agents", "skills");
    const projectSkill = path.join(projectSkillRoot, "project-demo", "SKILL.md");
    fs.mkdirSync(path.dirname(globalSkill), { recursive: true });
    fs.writeFileSync(globalSkill, "initial");
    fs.mkdirSync(path.dirname(projectSkillRoot), { recursive: true });

    const events: string[] = [];
    const watcher = new ConfigWatcher({
      agentDir,
      projects: [{ folders: [{ path: projectDir }] } as RegisteredProject],
      debounceMs: 35,
      onChange: ({ scope, resource }) => events.push(`${scope}:${resource}`)
    });
    cleanups.push(() => watcher.close());
    const expectUpdate = async (scope: string) => {
      await expect.poll(() => events, { timeout: 5000 }).toContain(`${scope}:skills`);
      events.length = 0;
    };

    // Some platforms arm recursive filesystem watches asynchronously.
    const readyFile = path.join(path.dirname(globalSkill), "watch-ready.txt");
    let probe = 0;
    await vi.waitFor(() => {
      if (!events.includes("global:skills")) {
        fs.writeFileSync(readyFile, String(++probe));
      }
      expect(events).toContain("global:skills");
    }, { interval: 100, timeout: 5000 });
    events.length = 0;

    fs.writeFileSync(globalSkill, "edited");
    await expectUpdate("global");
    const stagingFile = `${globalSkill}.tmp.save`;
    fs.writeFileSync(stagingFile, "atomic save");
    fs.renameSync(stagingFile, globalSkill);
    await expectUpdate("global");

    fs.mkdirSync(path.dirname(projectSkill), { recursive: true });
    fs.writeFileSync(projectSkill, "new Skill");
    await expectUpdate("project");
    fs.writeFileSync(projectSkill, "edited after discovery");
    await expectUpdate("project");
  });
});
