import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteAgentRole, listAgentRoles, upsertAgentRole } from "../../src/pi/agents-store.js";
import { auditProjectTrust, updateProjectTrust } from "../../src/pi/trust-store.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function makeTempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-agents-"));
  const agentDir = path.join(root, "agent");
  const projDir = path.join(root, "proj");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, agentDir, projDir };
}

describe("Agent roles dual-scope store", () => {
  it("lists built-in researcher, coder, and reviewer roles by default", () => {
    const { agentDir, projDir } = makeTempDirs();
    const res = listAgentRoles(agentDir, projDir);
    expect(res.roles.map((r) => r.name)).toEqual(expect.arrayContaining(["researcher", "coder", "reviewer"]));
    expect(res.activeRoles.map((r) => r.name)).toEqual(expect.arrayContaining(["researcher", "coder", "reviewer"]));
    const researcher = res.activeRoles.find((r) => r.name === "researcher");
    expect(researcher?.isBuiltin).toBe(true);
    expect(researcher?.tools).toEqual(["read", "grep", "find", "ls"]);
  });

  it("supports upsert, project shadowing over global/builtin, tool filtering, and delete restoring builtin", () => {
    const { agentDir, projDir } = makeTempDirs();

    // Global custom override of `researcher` + custom role `security`
    upsertAgentRole({
      agentDirOverride: agentDir,
      projectCwd: projDir,
      scope: "global",
      name: "researcher",
      description: "Global overridden researcher",
      tools: ["read", "grep", "evil_tool" as string],
      model: "openai/gpt-5",
      thinking: "medium",
      body: "Always inspect git history."
    });

    upsertAgentRole({
      agentDirOverride: agentDir,
      projectCwd: projDir,
      scope: "global",
      name: "security",
      description: "Security auditor",
      tools: ["read", "grep", "find"],
      body: "Audit auth boundaries."
    });

    // Project override of `researcher` shadows both global & builtin
    const beforeTrust = upsertAgentRole({
      agentDirOverride: agentDir,
      projectCwd: projDir,
      scope: "project",
      name: "researcher",
      description: "Project specific researcher",
      tools: ["read", "find", "ls"],
      thinking: "high",
      body: "Check src/ only."
    });

    expect(beforeTrust.trustStatus?.status).toBe("untrusted_skipped");
    expect(beforeTrust.activeRoles.find((r) => r.name === "researcher")?.source).toBe("global");
    expect(beforeTrust.roles.find((r) => r.source === "project")?.blockedByTrust).toBe(true);
    const audit = updateProjectTrust(projDir, true, agentDir).audit;
    expect(audit.resources).toContainEqual(expect.objectContaining({
      relPath: ".pi/agents/researcher.md",
      risks: ["agent_instructions"]
    }));

    const afterProj = listAgentRoles(agentDir, projDir);
    const activeResearcher = afterProj.activeRoles.find((r) => r.name === "researcher");
    expect(activeResearcher?.source).toBe("project");
    expect(activeResearcher?.description).toBe("Project specific researcher");
    expect(activeResearcher?.tools).toEqual(["read", "find", "ls"]);

    const globalShadowed = afterProj.roles.find((r) => r.name === "researcher" && r.source === "global");
    expect(globalShadowed?.shadowedBy).toBe("project");
    // Unrecognized tools stripped by allowlist
    expect(globalShadowed?.tools).toEqual(["read", "grep"]);
    expect(listAgentRoles(agentDir, projDir, "no-approve").activeRoles.find((r) => r.name === "researcher")?.source).toBe("global");

    // Delete project override -> global becomes active; delete global override -> builtin restores
    const afterDelProj = deleteAgentRole({
      agentDirOverride: agentDir,
      projectCwd: projDir,
      scope: "project",
      name: "researcher"
    });
    expect(afterDelProj.activeRoles.find((r) => r.name === "researcher")?.source).toBe("global");

    const afterDelGlobal = deleteAgentRole({
      agentDirOverride: agentDir,
      projectCwd: projDir,
      scope: "global",
      name: "researcher"
    });
    expect(afterDelGlobal.activeRoles.find((r) => r.name === "researcher")?.source).toBe("builtin");
  });

  it("discovers read-only roles from .claude/agents and .agents/agents and blocks symlink escape on upsert", () => {
    const { root, agentDir, projDir } = makeTempDirs();
    const claudeDir = path.join(projDir, ".claude", "agents");
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, "ui-critic.md"),
      "---\nname: ui-critic\ndescription: Checks CSS tokens\ntools: read, grep\n---\nCheck contrast.",
      "utf8"
    );

    const agentsDir = path.join(projDir, ".agents", "agents");
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(path.join(agentsDir, "compat-critic.md"), "Review the docs.\n");
    expect(auditProjectTrust(projDir, agentDir).resources.map((entry) => entry.relPath)).toEqual(expect.arrayContaining([
      ".agents/agents/compat-critic.md", ".claude/agents/ui-critic.md"
    ]));
    expect(listAgentRoles(agentDir, projDir).activeRoles.map((r) => r.name)).not.toContain("ui-critic");
    expect(listAgentRoles(agentDir, projDir).activeRoles.map((r) => r.name)).not.toContain("compat-critic");
    expect(listAgentRoles(agentDir, projDir, "approve").activeRoles.map((r) => r.name)).toContain("ui-critic");
    updateProjectTrust(projDir, true, agentDir);
    const listed = listAgentRoles(agentDir, projDir);
    const critic = listed.activeRoles.find((r) => r.name === "ui-critic");
    expect(critic).toBeDefined();
    expect(critic?.source).toBe("project-claude");
    expect(critic?.editable).toBe(false);
    expect(critic?.tools).toEqual(["read", "grep"]);
    expect(listed.activeRoles.map((r) => r.name)).toContain("compat-critic");

    updateProjectTrust(projDir, false, agentDir);
    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always" }));
    const denied = listAgentRoles(agentDir, projDir);
    expect(denied.trustStatus?.status).toBe("saved_denied");
    expect(denied.activeRoles.map((r) => r.name)).not.toContain("ui-critic");

    // Reject writing through symlinked `.pi/agents` escaping outside project
    const outsideTarget = path.join(root, "outside-agents");
    fs.mkdirSync(outsideTarget, { recursive: true });
    const piDir = path.join(projDir, ".pi");
    fs.mkdirSync(piDir, { recursive: true });
    fs.symlinkSync(outsideTarget, path.join(piDir, "agents"), process.platform === "win32" ? "junction" : "dir");

    expect(() =>
      upsertAgentRole({
        agentDirOverride: agentDir,
        projectCwd: projDir,
        scope: "project",
        name: "escape",
        description: "Should fail",
        tools: ["read"],
        body: "blocked"
      })
    ).toThrow(/符号链接|受限/);
  });
});
