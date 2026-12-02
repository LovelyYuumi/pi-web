import { describe, expect, it } from "vitest";
import {
  applySlashCommand,
  detectTuiOnlyCommand,
  findSlashTrigger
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
