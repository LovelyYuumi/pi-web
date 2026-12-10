import { describe, expect, it, vi } from "vitest";
import contextInspectExtension, {
  CONTEXT_INSPECT_COMMAND,
  CONTEXT_INSPECT_STATUS_KEY,
  computeContextBreakdown,
  estimateTextTokens,
  splitSystemPromptParts
} from "../../extensions/context-inspect.mjs";
import handoffExtension, {
  HANDOFF_COMMAND,
  HANDOFF_STATUS_KEY,
  buildFallbackHandoffBrief,
  deriveSuggestedTitle,
  parseHandoffPayload,
  serializeBranchForHandoff
} from "../../extensions/handoff.mjs";

describe("context breakdown inspection", () => {
  it("estimates ASCII and CJK tokens accurately", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("中文测试")).toBe(6);
  });

  it("splits system prompt into base, project context, and skills catalog without leaking content", () => {
    const prompt = [
      "You are a coding assistant.",
      "# Project Context",
      "## AGENTS.md",
      "Follow strict engineering rules.",
      "## CLAUDE.md",
      "Keep changes small.",
      "<available_skills><skill name=\"a\">desc</skill><skill name=\"b\">desc2</skill></available_skills>"
    ].join("\n");

    const parts = splitSystemPromptParts(prompt);
    expect(parts.map((p) => p.name)).toEqual(["base_prompt", "project_context", "skills_catalog"]);
    expect(parts.find((p) => p.name === "project_context")?.count).toBe(2);
    expect(parts.find((p) => p.name === "skills_catalog")?.count).toBe(2);
  });

  it("groups active MCP server tools, built-in tools, top tool outputs, and respects compaction boundaries", () => {
    const branch = [
      { id: "e1", type: "message", message: { role: "user", content: "old message before compaction ".repeat(50) } },
      {
        id: "c1",
        type: "compaction",
        firstKeptEntryId: "e2",
        summary: "Compacted summary of earlier work."
      },
      { id: "e2", type: "message", message: { role: "user", content: "Continue implementing context breakdown." } },
      {
        id: "e3",
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Let me inspect the context meter." },
            { type: "text", text: "Checking ContextMeter now." },
            { type: "toolCall", name: "read", arguments: { path: "web/src/components/ContextMeter.tsx" } }
          ]
        }
      },
      {
        id: "e4",
        type: "message",
        message: {
          role: "toolResult",
          toolName: "read",
          content: [{ type: "text", text: "export function ContextMeter() {}\n".repeat(40) }]
        }
      }
    ];

    const breakdown = computeContextBreakdown({
      systemPrompt: "Base prompt text\n# Project Context\n## AGENTS.md\nRule 1",
      tools: [
        { name: "read", description: "Read a file", parameters: { type: "object" } },
        { name: "mcp__pi-studio-web__web_search", description: "Search web", parameters: { type: "object" } },
        { name: "mcp__pi-studio-web__fetch_content", description: "Fetch URL", parameters: { type: "object" } },
        { name: "mcp__inactive__unused", description: "Unused", parameters: { type: "object" } }
      ],
      activeToolNames: ["read", "mcp__pi-studio-web__web_search", "mcp__pi-studio-web__fetch_content"],
      branch,
      contextUsage: { tokens: 12000, contextWindow: 200000, percent: 6 },
      live: true,
      now: 12345
    });

    expect(breakdown.compacted).toBe(true);
    expect(breakdown.activeToolCount).toBe(3);
    expect(breakdown.mcpServerCount).toBe(1);
    expect(breakdown.reportedTokens).toBe(12000);
    expect(breakdown.toolGroups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "pi-studio-web", kind: "mcp", count: 2 }),
        expect.objectContaining({ name: "builtin_tools", kind: "builtin", count: 1 })
      ])
    );
    expect(breakdown.toolGroups.some((g) => g.name === "inactive")).toBe(false);
    expect(breakdown.topToolOutputs[0]).toMatchObject({ name: "read", kind: "tool_output", count: 2 });
    const segById = Object.fromEntries(breakdown.segments.map((s) => [s.id, s.tokens]));
    expect(segById.system).toBeGreaterThan(0);
    expect(segById.tools).toBeGreaterThan(0);
    expect(segById.conversation).toBeGreaterThan(0);
    expect(segById.tool_outputs).toBeGreaterThan(0);
    expect(segById.thinking).toBeGreaterThan(0);
  });

  it("publishes context breakdown via setStatus on lifecycle events and command", async () => {
    const handlers = new Map<string, (...args: any[]) => any>();
    const commands = new Map<string, (args: string, ctx: any) => Promise<void>>();
    contextInspectExtension({
      on: (ev: string, fn: any) => handlers.set(ev, fn),
      registerCommand: (name: string, def: any) => commands.set(name, def.handler),
      getAllTools: () => [{ name: "read", description: "Read file", parameters: {} }],
      getActiveTools: () => ["read"]
    });

    const setStatus = vi.fn();
    const ctx = {
      getSystemPrompt: () => "System prompt",
      getContextUsage: () => ({ tokens: 500, contextWindow: 100000, percent: 1 }),
      sessionManager: { getBranch: () => [] },
      ui: { setStatus }
    };

    handlers.get("session_start")?.({}, ctx);
    expect(setStatus).toHaveBeenCalledWith(CONTEXT_INSPECT_STATUS_KEY, expect.stringContaining('"activeToolCount":1'));

    await commands.get(CONTEXT_INSPECT_COMMAND)?.(JSON.stringify({ reqId: "r-1" }), ctx);
    const lastCall = setStatus.mock.calls.at(-1)!;
    expect(lastCall[0]).toBe(CONTEXT_INSPECT_STATUS_KEY);
    expect(JSON.parse(lastCall[1])).toMatchObject({ reqId: "r-1", breakdown: { live: true, activeToolCount: 1 } });
  });
});

describe("handoff extension and helpers", () => {
  it("parses handoff payloads and derives clean titles", () => {
    expect(parseHandoffPayload("")).toBeNull();
    expect(parseHandoffPayload("{}")).toBeNull();
    expect(parseHandoffPayload(JSON.stringify({ reqId: "h1", goal: " Finish tests ", language: "en" }))).toEqual({
      reqId: "h1",
      goal: "Finish tests",
      language: "en",
      sourceSessionTitle: ""
    });
    expect(deriveSuggestedTitle("继续写前端", "旧标题", "zh-CN")).toBe("交接：继续写前端");
    expect(deriveSuggestedTitle("", "交接：旧标题", "zh-CN")).toBe("交接：旧标题");
    expect(deriveSuggestedTitle("Add E2E tests", "", "en")).toBe("Handoff: Add E2E tests");
  });

  it("serializes active branch cleanly and builds fallback briefs with touched files", () => {
    const branch = [
      { id: "1", type: "message", message: { role: "user", content: "Fix sidebar toggle" } },
      {
        id: "2",
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Updated Sidebar.tsx to toggle expand on project name click." },
            { type: "toolCall", name: "edit", arguments: { path: "web/src/components/Sidebar.tsx" } }
          ]
        }
      }
    ];
    const serialized = serializeBranchForHandoff(branch);
    expect(serialized).toContain("[User]\nFix sidebar toggle");
    expect(serialized).toContain("(tool: edit path=web/src/components/Sidebar.tsx)");

    const fallbackZh = buildFallbackHandoffBrief(branch, "补充集成测试", "zh-CN");
    expect(fallbackZh).toContain("## 涉及文件");
    expect(fallbackZh).toContain("web/src/components/Sidebar.tsx");
    expect(fallbackZh).toContain("补充集成测试");

    const fallbackEn = buildFallbackHandoffBrief(branch, "Add integration tests", "en");
    expect(fallbackEn).toContain("## Relevant Files");
    expect(fallbackEn).toContain("Add integration tests");
  });

  it("runs modelRegistry.complete for handoff generation and falls back gracefully on failure", async () => {
    const commands = new Map<string, (args: string, ctx: any) => Promise<void>>();
    handoffExtension({
      registerCommand: (name: string, def: any) => commands.set(name, def.handler)
    });

    const branch = [
      { id: "1", type: "message", message: { role: "user", content: "Build handoff feature" } },
      { id: "2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Implemented backend." }] } }
    ];

    const setStatus = vi.fn();
    const complete = vi.fn(async () => ({
      stopReason: "stop",
      content: [{ type: "text", text: "## Context\nImplemented backend.\n\n## Next Task\nFinish UI." }]
    }));

    await commands.get(HANDOFF_COMMAND)?.(
      JSON.stringify({ reqId: "h-ok", goal: "Finish UI", language: "en" }),
      {
        model: { provider: "openai-codex", id: "gpt-5.4" },
        modelRegistry: { complete },
        sessionManager: { getBranch: () => branch },
        ui: { setStatus }
      }
    );

    expect(complete).toHaveBeenCalledOnce();
    expect(JSON.parse(setStatus.mock.calls[0]![1])).toMatchObject({
      reqId: "h-ok",
      prompt: "## Context\nImplemented backend.\n\n## Next Task\nFinish UI.",
      suggestedTitle: "Handoff: Finish UI",
      modelLabel: "openai-codex/gpt-5.4",
      usedFallback: false
    });

    // Simulate model failure -> falls back cleanly instead of stranding user
    complete.mockRejectedValueOnce(new Error("network down"));
    await commands.get(HANDOFF_COMMAND)?.(
      JSON.stringify({ reqId: "h-fb", goal: "收尾验证", language: "zh-CN" }),
      {
        model: { provider: "openai-codex", id: "gpt-5.4" },
        modelRegistry: { complete },
        sessionManager: { getBranch: () => branch },
        ui: { setStatus }
      }
    );

    expect(JSON.parse(setStatus.mock.calls[1]![1])).toMatchObject({
      reqId: "h-fb",
      usedFallback: true,
      suggestedTitle: "交接：收尾验证"
    });
    expect(JSON.parse(setStatus.mock.calls[1]![1]).prompt).toContain("收尾验证");
  });
});
