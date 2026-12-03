import { describe, expect, it } from "vitest";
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

  it("places the image toolbar tag at the caret and keeps one active skill", () => {
    const next = insertPromptTag(["读一下", review, "再画图"], { start: 4, end: 4 }, image);
    expect(next.prompt).toEqual(["读一下", review, image, "再画图"]);
    expect(promptMessage(next.prompt)).toBe("/generate-image /skill:code-review 读一下再画图");
    const atEnd = editorPromptText(next.prompt).length;
    const replacement = insertPromptTag(next.prompt, { start: atEnd, end: atEnd }, { kind: "skill", name: "draft" });
    expect(replacement.prompt).toEqual(["读一下", image, "再画图", { kind: "skill", name: "draft" }]);
    expect(replacement.caret).toBe(editorPromptText(replacement.prompt).length);
  });
});
