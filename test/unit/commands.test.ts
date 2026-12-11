import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compactSkillPrompt,
  extractLeadingPromptSkills,
  extractSkillInvocations,
  leadingSkillCommands,
  removePromptTokens
} from "../../src/shared/prompt-invocations.js";
import multiSkillExtension, {
  STAGE_SKILLS_COMMAND,
  WORKFLOW_SKILLS_ENTRY,
  bindWorkflowSkills,
  extractLeadingSkillInvocations
} from "../../extensions/multi-skill.mjs";
import {
  applySlashCommand,
  detectTuiOnlyCommand,
  findSlashTrigger,
  editorPromptText,
  insertPromptTag,
  promptMessage,
  recognizePromptTags,
  replacePrompt
} from "../../web/src/lib/commands.js";

describe("inline slash command trigger & replacement", () => {
  it("triggers on leading /, after CJK text, after whitespace, and after newline", () => {
    expect(findSlashTrigger("/", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findSlashTrigger("/skill:code", 11)).toEqual({
      start: 0,
      end: 11,
      query: "skill:code"
    });
    expect(findSlashTrigger("额/", 2)).toEqual({ start: 1, end: 2, query: "" });
    expect(findSlashTrigger("请帮我 /sk", 7)).toEqual({
      start: 4,
      end: 7,
      query: "sk"
    });
    expect(findSlashTrigger("第一行\n/fast", 9)).toEqual({
      start: 4,
      end: 9,
      query: "fast"
    });
  });

  it("ignores slashes inside URLs and ASCII file paths", () => {
    expect(findSlashTrigger("https://example.com/path", 24)).toBeNull();
    expect(findSlashTrigger("src/app.ts", 10)).toBeNull();
    expect(findSlashTrigger("读取 ./install.sh", 15)).toBeNull();
    expect(findSlashTrigger("~/.pi/agent", 11)).toBeNull();
  });

  it("replaces only the active /query span and preserves surrounding text", () => {
    const match = findSlashTrigger("额/sk 顺便检查下", 4)!;
    expect(match).toBeTruthy();
    const res = applySlashCommand("额/sk 顺便检查下", match, "skill:code-review");
    expect(res.text).toBe("额/skill:code-review 顺便检查下");
    expect(res.cursorPos).toBe("额/skill:code-review".length);

    const endMatch = findSlashTrigger("额/", 2)!;
    const endRes = applySlashCommand("额/", endMatch, "fast");
    expect(endRes.text).toBe("额/fast ");
    expect(endRes.cursorPos).toBe("额/fast ".length);
  });

  it("only flags TUI-only commands when absent from Pi get_commands", () => {
    expect(detectTuiOnlyCommand("/login openai")).toBe("login");
    expect(detectTuiOnlyCommand("/mcp")).toBe("mcp");
    expect(detectTuiOnlyCommand("/mcp status", ["fast", "mcp"])).toBeNull();
    expect(detectTuiOnlyCommand("/fast")).toBeNull();
  });
});

describe("composer prompt tags", () => {
  const skills = new Set(["code-review", "draft", "draft-document"]);
  const type = (text: string, caret = text.length) => recognizePromptTags([text], caret, skills);
  const image = { kind: "image" } as const;
  const review = { kind: "skill", name: "code-review" } as const;

  it("puts a complete image command and a skill at their positions without changing the sent command", () => {
    expect(type("/generate-image")).toEqual({ prompt: [image], caret: 1 });
    const pasted = type("/generate-image /skill:code-review 画一张雪景");
    expect(pasted.prompt).toEqual([image, " ", review, " 画一张雪景"]);
    expect(promptMessage(pasted.prompt)).toBe("/generate-image /skill:code-review 画一张雪景");
    expect(type("/skill:code-review /generate-image 画一张雪景").prompt).toEqual([review, " ", image, " 画一张雪景"]);
  });

  it("preserves text on either side of the skill and moves the caret across one editing position", () => {
    const { prompt, caret } = type("请检查 /skill:code-review 如下改动", "请检查 /skill:code-review".length);
    expect(prompt).toEqual(["请检查 ", review, " 如下改动"]);
    expect(caret).toBe("请检查 ".length + 1);
    expect(promptMessage(prompt)).toBe("/skill:code-review 请检查 如下改动");
    expect(replacePrompt(prompt, { start: caret - 1, end: caret }, "")).toEqual(["请检查 ", " 如下改动"]);
    expect(type("请检查/skill:code-review").prompt).toEqual(["请检查", review]);
  });

  it("leaves unknown names, code, paths, and in-progress longer skill names editable", () => {
    for (const body of ["说明 /skill:unknown", "看看 ` /skill:code-review `", "docs/skill:code-review", "前缀 /skill:draft", "/fast /skill:code-review"]) {
      expect(type(body).prompt).toEqual([body]);
    }
    expect(type("前缀 /skill:draft ").prompt).toEqual(["前缀 ", { kind: "skill", name: "draft" }, " "]);
  });

  it("places the image toolbar tag at the caret and allows multiple distinct skills while deduplicating repeats", () => {
    const next = insertPromptTag(["读一下", review, "再画图"], { start: 4, end: 4 }, image);
    expect(next.prompt).toEqual(["读一下", review, image, "再画图"]);
    expect(promptMessage(next.prompt)).toBe("/generate-image /skill:code-review 读一下再画图");

    const atEnd = editorPromptText(next.prompt).length;
    const withSecondSkill = insertPromptTag(next.prompt, { start: atEnd, end: atEnd }, { kind: "skill", name: "draft" });
    expect(withSecondSkill.prompt).toEqual([
      "读一下",
      review,
      image,
      "再画图",
      { kind: "skill", name: "draft" }
    ]);
    expect(promptMessage(withSecondSkill.prompt)).toBe("/generate-image /skill:code-review /skill:draft 读一下再画图");
    expect(withSecondSkill.caret).toBe(editorPromptText(withSecondSkill.prompt).length);

    // Re-inserting an already selected skill deduplicates without dropping other skills
    const atEnd2 = editorPromptText(withSecondSkill.prompt).length;
    const deduped = insertPromptTag(withSecondSkill.prompt, { start: atEnd2, end: atEnd2 }, review);
    expect(promptMessage(deduped.prompt)).toBe("/generate-image /skill:draft /skill:code-review 读一下再画图");

    // Multi-skill + workflow command composition
    const planned = insertPromptTag([{ kind: "plan" }, " ", review, " ", { kind: "skill", name: "draft" }, " 梳理方案"], { start: 0, end: 0 }, { kind: "plan" });
    expect(promptMessage(planned.prompt)).toBe("/plan /skill:code-review /skill:draft 梳理方案");

    // Compact multiple expanded skill blocks & extract additional unexpanded skills
    const expanded = [
      `<skill name="code-review" location="/tmp/a/SKILL.md">\nReferences are relative to /tmp/a.\n\nbody a\n</skill>`,
      `<skill name="draft" location="/tmp/b/SKILL.md">\nReferences are relative to /tmp/b.\n\nbody b\n</skill>`,
      "please check"
    ].join("\n\n");
    expect(compactSkillPrompt(expanded)).toBe("/skill:code-review /skill:draft please check");
    expect(leadingSkillCommands("/skill:code-review /skill:draft please check")).toEqual({
      names: ["code-review", "draft"],
      argumentsStart: "/skill:code-review /skill:draft ".length
    });

    // Repeated skill tokens are ALL stripped while names stay deduplicated in order
    const dupInput = "/skill:draft /skill:code-review /skill:draft check auth";
    const dupFound = extractSkillInvocations(dupInput, (name) => name === "draft" || name === "code-review");
    expect(dupFound.names).toEqual(["draft", "code-review"]);
    expect(dupFound.tokens).toHaveLength(3);
    expect(removePromptTokens(dupInput, dupFound.tokens).trim()).toBe("check auth");

    // Leading-only extraction never activates /skill: mentioned inside prose or expanded bodies
    expect(extractLeadingSkillInvocations("/skill:code-review /skill:draft check /skill:qa")).toEqual({
      names: ["code-review", "draft"],
      rest: "check /skill:qa"
    });
    expect(
      extractLeadingSkillInvocations(
        `<skill name="code-review" location="/tmp/a/SKILL.md">\nReferences are relative to /tmp/a.\n\nMention /skill:draft here\n</skill>\n\nplease review`
      )
    ).toEqual({ names: [], rest: expect.stringContaining("<skill") });

    // multi-skill extension expands 2+ leading skills in `input` (covering prompt, steer, followUp)
    // and stages workflow skills one-shot in `before_agent_start` without scanning bodies.
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-multiskill-"));
    try {
      const skillA = path.join(tmpDir, "a.md");
      const skillB = path.join(tmpDir, "b.md");
      const skillC = path.join(tmpDir, "c.md");
      fs.writeFileSync(skillA, "---\nname: a\n---\nSkill A docs mention /skill:c as an example.", "utf8");
      fs.writeFileSync(skillB, "---\nname: b\n---\nSkill B instructions.", "utf8");
      fs.writeFileSync(skillC, "---\nname: c\n---\nSkill C secret.", "utf8");

      const handlers: Record<string, (ev: any) => any> = {};
      const commandsMap = new Map<string, (args: string) => void>();
      const appendedEntries: Array<{ type: string; data: unknown }> = [];
      const mockPi = {
        registerCommand: (name: string, def: { handler: (args: string) => void }) => commandsMap.set(name, def.handler),
        on: (ev: string, fn: (e: any) => any) => { handlers[ev] = fn; },
        appendEntry: (type: string, data: unknown) => appendedEntries.push({ type, data }),
        getCommands: () => [
          { source: "skill", name: "skill:a", sourceInfo: { path: skillA } },
          { source: "skill", name: "skill:b", sourceInfo: { path: skillB } },
          { source: "skill", name: "skill:c", sourceInfo: { path: skillC } }
        ]
      };
      multiSkillExtension(mockPi);

      const transformed = handlers.input!({ text: "/skill:a /skill:b do task" });
      expect(transformed.action).toBe("transform");
      expect(transformed.text).toContain('<skill name="a"');
      expect(transformed.text).toContain('<skill name="b"');
      expect(transformed.text).not.toContain('<skill name="c"');
      expect(transformed.text).toContain("do task");

      // Single leading skill defers to Pi native expansion (and never auto-triggers /skill:c from body)
      expect(handlers.input!({ text: "/skill:a do task" })).toEqual({ action: "continue" });
      expect(handlers.before_agent_start!({ prompt: transformed.text, systemPrompt: "BASE" })).toBeUndefined();

      // Rejected workflow (staged but never bound, then cancelled) MUST NOT leak onto the next prompt
      commandsMap.get(STAGE_SKILLS_COMMAND)!(JSON.stringify({ action: "stage", id: "rej-1", skills: ["a"] }));
      commandsMap.get(STAGE_SKILLS_COMMAND)!(JSON.stringify({ action: "cancel", id: "rej-1" }));
      expect(handlers.before_agent_start!({ prompt: "unrelated prompt", systemPrompt: "BASE" })).toBeUndefined();

      // Two queued workflows keep their own bound skills isolated by prompt
      commandsMap.get(STAGE_SKILLS_COMMAND)!(JSON.stringify({ action: "stage", id: "wf-1", skills: ["a"] }));
      bindWorkflowSkills(mockPi, "/plan design auth");
      commandsMap.get(STAGE_SKILLS_COMMAND)!(JSON.stringify({ action: "stage", id: "wf-2", skills: ["b"] }));
      bindWorkflowSkills(mockPi, "/review --uncommitted");

      const firstWf = handlers.before_agent_start!({ prompt: "/plan design auth", systemPrompt: "BASE" });
      expect(firstWf.systemPrompt).toContain('<skill name="a"');
      expect(firstWf.systemPrompt).not.toContain('<skill name="b"');
      const secondWf = handlers.before_agent_start!({ prompt: "/review --uncommitted", systemPrompt: "BASE" });
      expect(secondWf.systemPrompt).toContain('<skill name="b"');
      expect(secondWf.systemPrompt).not.toContain('<skill name="a"');
      expect(appendedEntries).toEqual([
        { type: WORKFLOW_SKILLS_ENTRY, data: { version: 1, skills: ["a"] } },
        { type: WORKFLOW_SKILLS_ENTRY, data: { version: 1, skills: ["b"] } }
      ]);
      expect(handlers.before_agent_start!({ prompt: "next unrelated turn", systemPrompt: "BASE" })).toBeUndefined();

      // Prefix-only dispatch parser ignores /skill: mentions inside workflow args & prose
      const proseCmd = "/review --base main document that /skill:draft is deprecated";
      expect(extractLeadingPromptSkills(proseCmd, (name) => name === "draft")).toEqual({ names: [], tokens: [] });
      const validWfPrefix = extractLeadingPromptSkills(
        "/review /skill:draft --base main document /skill:draft",
        (name) => name === "draft"
      );
      expect(validWfPrefix.names).toEqual(["draft"]);
      expect(validWfPrefix.tokens).toHaveLength(1);
      expect(removePromptTokens(
        "/review /skill:draft --base main document /skill:draft",
        validWfPrefix.tokens
      )).toBe("/review --base main document /skill:draft");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
