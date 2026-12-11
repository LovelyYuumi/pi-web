import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deletePromptTemplate,
  expandPromptTemplate,
  listPromptsOverview,
  tokenizePromptArgs,
  upsertPromptTemplate
} from "../../src/pi/prompts-store.js";
import { deleteSkill, listSkillsOverview, upsertSkill, validateSkillFrontmatter } from "../../src/pi/skills-store.js";
import { listPackagesOverview, updatePackageFilters } from "../../src/pi/package-manager.js";
import { extractLeadingPromptSkills } from "../../src/shared/prompt-invocations.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("Skills & Prompt Templates stores", () => {
  it("validates skill frontmatter and tracks global vs project shadowing", () => {
    expect(validateSkillFrontmatter("Bad_Name", "desc")).toHaveLength(1);
    expect(validateSkillFrontmatter("good-skill", "")).toHaveLength(1);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-skills-unit-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    const projectCwd = path.join(tmp, "proj");
    fs.mkdirSync(projectCwd, { recursive: true });

    upsertSkill({
      scope: "global",
      dirName: "audit-auth",
      name: "audit-auth",
      description: "Global skill",
      body: "# Global Body",
      agentDirOverride: agentDir
    });
    const afterProj = upsertSkill({
      scope: "project",
      dirName: "audit-auth",
      name: "audit-auth",
      description: "Project override skill",
      disableModelInvocation: true,
      body: "# Project Body",
      agentDirOverride: agentDir,
      projectCwd
    });

    expect(afterProj.trustRequired).toBe(true);
    const overview = listSkillsOverview(agentDir, projectCwd);
    const globalItem = overview.skills.find((s) => s.source === "global-pi")!;
    const projItem = overview.skills.find((s) => s.source === "project-pi")!;
    expect(globalItem.dirName).toBe("audit-auth");
    expect(globalItem.id).toContain("audit-auth");
    expect(globalItem.shadowedBy).toBeUndefined();
    expect(projItem.dirName).toBe("audit-auth");
    expect(projItem.shadowedBy).toBe(globalItem.path);
    expect(projItem.disableModelInvocation).toBe(true);

    const afterDel = deleteSkill({ scope: "project", dirName: "audit-auth", agentDirOverride: agentDir, projectCwd });
    expect(afterDel.skills.some((s) => s.source === "project-pi")).toBe(false);
  });

  it("parses YAML multiline block scalars (| and >-) and escaped quotes in skills and prompts", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-yaml-block-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    const literalSkillDir = path.join(agentDir, "skills", "modern-web-guidance");
    const foldedSkillDir = path.join(agentDir, "skills", "folded-guide");
    const promptsDir = path.join(agentDir, "prompts");
    fs.mkdirSync(literalSkillDir, { recursive: true });
    fs.mkdirSync(foldedSkillDir, { recursive: true });
    fs.mkdirSync(promptsDir, { recursive: true });

    fs.writeFileSync(
      path.join(literalSkillDir, "SKILL.md"),
      [
        "---",
        "name: modern-web-guidance",
        "description: |",
        "  Search tool for modern web development best practices.",
        "  Trigger immediately for: dialogs, popovers, and CSS.",
        "---",
        "",
        "# Modern Web Guidance"
      ].join("\n")
    );

    fs.writeFileSync(
      path.join(foldedSkillDir, "SKILL.md"),
      [
        "---",
        "name: \"folded-guide\"",
        "description: >-",
        "  First folded sentence with: colon.",
        "  Second folded line.",
        "disable-model-invocation: true",
        "---",
        "",
        "Body here"
      ].join("\n")
    );

    fs.writeFileSync(
      path.join(promptsDir, "multi.md"),
      [
        "---",
        "description: |",
        "  Review diff in detail.",
        "argument-hint: \"<target> [focus]\"",
        "---",
        "",
        "Inspect $1"
      ].join("\n")
    );

    const skills = listSkillsOverview(agentDir).skills;
    const literal = skills.find((s) => s.name === "modern-web-guidance")!;
    const folded = skills.find((s) => s.name === "folded-guide")!;
    expect(literal.description).not.toBe("|");
    expect(literal.description).toContain("Search tool for modern web development best practices.");
    expect(literal.description).toContain("Trigger immediately for: dialogs, popovers, and CSS.");
    expect(literal.validationWarnings).toEqual([]);
    expect(folded.description).toBe("First folded sentence with: colon. Second folded line.");
    expect(folded.disableModelInvocation).toBe(true);

    const prompts = listPromptsOverview(agentDir).prompts;
    const multi = prompts.find((p) => p.commandName === "multi")!;
    expect(multi.description).toBe("Review diff in detail.");
    expect(multi.argumentHint).toBe("<target> [focus]");
  });

  it("tokenizes quotes safely without breaking apostrophes and expands prompt arguments", () => {
    expect(tokenizePromptArgs(`Button "with spaces" it's`)).toEqual(["Button", "with spaces", "it's"]);
    const rendered = expandPromptTemplate(
      "Comp=$1 Focus=${2:-style} Slice=${@:3:1} Rest=${@:2} All=$ARGUMENTS DefaultEmpty=${@:-none}",
      `Card "a11y check" src/Card.tsx extra`
    );
    expect(rendered).toBe(
      "Comp=Card Focus=a11y check Slice=src/Card.tsx Rest=a11y check src/Card.tsx extra All=Card a11y check src/Card.tsx extra DefaultEmpty=Card a11y check src/Card.tsx extra"
    );
    expect(expandPromptTemplate("Comp=$1 Focus=${2:-style} Empty=${@:-none}", "Card")).toBe("Comp=Card Focus=style Empty=Card");
    expect(expandPromptTemplate("Empty=${@:-none} Args=${ARGUMENTS:-none}", "")).toBe("Empty=none Args=none");
    // Must not recursively expand `$2` contained inside substituted `$1`
    expect(expandPromptTemplate("First=$1 Second=$2 Args=$ARGUMENTS", `"$2" literal`)).toBe(
      "First=$2 Second=literal Args=$2 literal"
    );

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-prompts-unit-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    upsertPromptTemplate({
      scope: "global",
      fileName: "check",
      description: "Check target",
      argumentHint: "<target>",
      body: "Check $1 carefully.",
      agentDirOverride: agentDir
    });
    expect(listPromptsOverview(agentDir).prompts.map((p) => p.commandName)).toEqual(["check"]);
    expect(deletePromptTemplate({ scope: "global", fileName: "check.md", agentDirOverride: agentDir }).prompts).toHaveLength(0);
  });

  it("writes builtin:mcp toggle to settings.extensions (-builtin:mcp)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-builtin-pkg-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const agentDir = path.join(tmp, "agent");
    fs.mkdirSync(agentDir, { recursive: true });

    const overview = updatePackageFilters({
      source: "builtin:mcp",
      scope: "global",
      agentDirOverride: agentDir,
      builtinEnabled: false
    });
    expect(overview.builtins.find((b) => b.id === "builtin:mcp")?.enabled).toBe(false);
    const settingsDisk = JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf8")) as {
      extensions?: string[];
      packages?: unknown[];
    };
    expect(settingsDisk.extensions).toContain("-builtin:mcp");
    expect(settingsDisk.packages).toBeUndefined();
    expect(listPackagesOverview(agentDir).builtins.find((b) => b.id === "builtin:mcp")?.enabled).toBe(false);
  });

  it("extracts leading + inline skills in ordinary prompts while keeping workflow commands prefix-only", () => {
    const known = new Set(["a", "b"]);
    const accepts = (name: string) => known.has(name);
    expect(extractLeadingPromptSkills("/skill:a please use /skill:b", accepts).names).toEqual(["a", "b"]);
    expect(extractLeadingPromptSkills("/skill:a /review --base main mention /skill:b", accepts).names).toEqual(["a"]);
    expect(extractLeadingPromptSkills("/review /skill:a --base main mention /skill:b", accepts).names).toEqual(["a"]);
    expect(extractLeadingPromptSkills("/fast /skill:a", accepts).names).toEqual([]);
  });
});
