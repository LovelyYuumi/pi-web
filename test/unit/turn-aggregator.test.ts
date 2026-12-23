import { describe, expect, it } from "vitest";
import { isHistoricalCtimeVerified, stripPiImageDimensionNotes, TurnAggregator } from "../../src/server/turn-aggregator.js";
import { turnSequence } from "../../web/src/lib/turn-sequence.js";
import { GOAL_CONTINUE_CUSTOM_TYPE } from "../../extensions/goal-mode.mjs";

describe("TurnAggregator", () => {
  it("restores measured TPS across multiple model calls without borrowing another branch's timing", () => {
    const agg = new TurnAggregator();
    const user = { role: "user", timestamp: 1000, content: "Check the project" };
    const step = { role: "assistant", timestamp: 1200, model: "mock", provider: "local", usage: { output: 100 }, content: [] };
    const reply = { ...step, timestamp: 15000, usage: { output: 200 }, content: "Done." };
    const sample = (id: string, parentId: string, messageEntryId: string, llmMs: number, ttftMs: number) => ({
      id, parentId, type: "custom", customType: "pi-studio:reply-timing",
      data: { version: 1, messageEntryId, llmMs, ttftMs }
    });
    const entries = [
      { id: "prompt", type: "message", message: user },
      { id: "step", parentId: "prompt", type: "message", message: step },
      sample("timing1", "step", "step", 1300, 300),
      { id: "reply", parentId: "timing1", type: "message", message: reply },
      sample("timing2", "reply", "reply", 2500, 500),
      { id: "sibling", parentId: "timing1", type: "message", message: reply },
      sample("sibling-timing", "sibling", "sibling", 5500, 500)
    ];

    agg.loadFromAgentMessages([user, step, reply]);
    agg.syncBranchEntries(entries, "timing2");
    expect(agg.getTurns()[0]!.metrics).toEqual({
      outputTokens: 300, llmCallCount: 2, ttftMs: 300, decodeDurationMs: 3000, llmDurationMs: 3800,
      decodeTps: 100, e2eTps: 78.9
    });
    expect(agg.syncBranchEntries(entries, "timing2")).toBe(false);

    agg.loadFromAgentMessages([user, step, reply]);
    agg.syncBranchEntries(entries, "reply");
    expect(agg.getTurns()[0]!.metrics?.decodeTps).toBe(100);

    agg.loadFromAgentMessages([user, step, reply]);
    agg.syncBranchEntries(entries.filter(entry => entry.id !== "timing2"), "reply");
    expect(agg.getTurns()[0]!.metrics).toEqual({ outputTokens: 300, llmCallCount: 2 });
  });

  it("removes a discarded retry attempt from live statistics and restores the same values", () => {
    const agg = new TurnAggregator();
    const user = { role: "user", timestamp: 1000, content: "Request" };
    const failed = { role: "assistant", timestamp: 1100, model: "failed", provider: "local", content: [],
      stopReason: "error", usage: { output: 50, reasoning: 20 } };
    const reply = { ...failed, timestamp: 3000, model: "working", stopReason: "stop", usage: { output: 100, reasoning: 10 } };
    agg.applyPiEvent({ type: "message_start", message: user });
    for (const message of [failed, reply]) {
      agg.applyPiEvent({ type: "message_start", message });
      agg.applyPiEvent({ type: "message_end", message });
    }
    agg.applyPiEvent({ type: "agent_settled" });
    expect(agg.getTurns()[0]!.metrics?.outputTokens).toBe(150);
    const entries = [
      { id: "user", type: "message", message: user },
      { id: "failed", parentId: "user", type: "message", message: failed },
      { id: "omit", parentId: "failed", type: "context_edit", targetId: "failed", replacement: null },
      { id: "reply", parentId: "omit", type: "message", message: reply, timestamp: new Date(4500).toISOString() },
      { id: "timing", parentId: "reply", type: "custom", customType: "pi-studio:reply-timing",
        data: { version: 1, messageEntryId: "reply", llmMs: 1300, ttftMs: 300 } },
      { id: "bash", parentId: "timing", type: "message", message: { role: "bashExecution" }, timestamp: new Date(9000).toISOString() }
    ];
    agg.syncBranchEntries(entries, "bash");
    const finished = agg.getTurns()[0]!;
    expect(finished).toMatchObject({ completedAt: 4500, modelsUsed: [{ provider: "local", id: "working" }] });
    expect(finished.metrics).toMatchObject({ outputTokens: 100, reasoningTokens: 10, llmCallCount: 1, decodeTps: 100 });
    agg.loadFromAgentMessages([user, reply]);
    agg.syncBranchEntries(entries, "bash");
    expect(agg.getTurns()[0]!.metrics).toEqual(finished.metrics);
  });

  it("restores only captured model parameters even without output usage", () => {
    const agg = new TurnAggregator();
    const user = { role: "user", timestamp: 1000, content: "Request" };
    const reply = { role: "assistant", timestamp: 1200, model: "mock", provider: "local", content: "No usage reported." };
    agg.loadFromAgentMessages([user, reply]);
    agg.syncBranchEntries([
      { id: "user", type: "message", message: user },
      { id: "reply", parentId: "user", type: "message", message: reply },
      { id: "details", parentId: "reply", type: "custom", customType: "pi-studio:reply-timing", data: {
        version: 1, messageEntryId: "reply", llmMs: 100,
        model: { name: "Session model", contextWindow: 32000, maxTokens: -1, thinkingLevel: "low", ignored: true }
      } }
    ], "details");
    expect(agg.getTurns()[0]?.modelsUsed).toEqual([
      { id: "mock", provider: "local", name: "Session model", contextWindow: 32000, thinkingLevel: "low" }
    ]);
    expect(agg.getTurns()[0]?.metrics).toBeUndefined();
  });

  it("restores saved completion for a goal continuation", () => {
    const aggregator = new TurnAggregator();
    const start = new Date(10500).toISOString();
    const answer = { role: "assistant", content: "Done.", timestamp: 10800 };
    aggregator.loadFromAgentMessages([{ role: "custom", customType: GOAL_CONTINUE_CUSTOM_TYPE, timestamp: 10500 }, answer]);
    aggregator.syncBranchEntries([
      { id: "goal", type: "custom_message", customType: GOAL_CONTINUE_CUSTOM_TYPE, timestamp: start },
      { id: "reply", type: "message", parentId: "goal", message: answer, timestamp: new Date(22400).toISOString() }
    ], "reply");
    expect(aggregator.getTurns()[0]).toMatchObject({ startedAt: 10500, completedAt: 22400 });
  });
  it("restores answer completion from the saved messages on the active branch", () => {
    const aggregator = new TurnAggregator();
    const user = { role: "user", timestamp: 1000, content: "Check the project" };
    const assistantStart = {
      role: "assistant", timestamp: 1050,
      content: [{ type: "toolCall", id: "look", name: "bash", arguments: { command: "pwd" } }]
    };
    const result = { role: "toolResult", timestamp: 9000, toolCallId: "look", toolName: "bash", content: "ok" };
    const reply = { role: "assistant", timestamp: 9100, content: "Done." };
    const next = { role: "user", timestamp: 30000, content: "What changed?" };
    const entry = (id: string, parentId: string | null, timestamp: number, message: Record<string, unknown>) => ({
      id, parentId, type: "message", timestamp: new Date(timestamp).toISOString(), message
    });
    const entries = [
      entry("prompt", null, 1000, user),
      entry("working", "prompt", 5000, assistantStart),
      entry("tool", "working", 9000, result),
      entry("reply", "tool", 23400, reply),
      entry("unused-branch", "prompt", 90000, reply),
      entry("next", "reply", 30000, next)
    ];

    aggregator.loadFromAgentMessages([user, assistantStart, result, reply, next]);
    expect(aggregator.syncBranchEntries(entries, "next")).toBe(true);
    expect(aggregator.getTurns().map(turn => [turn.startedAt, turn.completedAt])).toEqual([
      [1000, 23400],
      [30000, undefined]
    ]);

    aggregator.loadFromAgentMessages([user, assistantStart, result, reply]);
    expect(aggregator.syncBranchEntries(entries, "reply")).toBe(true);
    expect(aggregator.getTurns()[0]).toMatchObject({ startedAt: 1000, completedAt: 23400 });
    expect(aggregator.syncBranchEntries(entries, "reply")).toBe(false);
  });

  it("uses the same recorded timestamps for a live round and its reloaded history", () => {
    const user = { role: "user", timestamp: 1000, content: "Check the project" };
    const answer = { role: "assistant", timestamp: 1200, content: "Done." };
    const entries = [
      { id: "prompt", type: "message", timestamp: new Date(1000).toISOString(), message: user },
      { id: "reply", parentId: "prompt", type: "message", timestamp: new Date(24000).toISOString(), message: answer }
    ];
    const live = new TurnAggregator();
    live.beginOptimisticTurn(user.content);
    live.applyPiEvent({ type: "message_start", message: user });
    live.applyPiEvent({ type: "message_start", message: answer });
    live.applyPiEvent({ type: "message_end", message: answer });
    live.applyPiEvent({ type: "agent_settled" });
    live.syncBranchEntries(entries, "reply");

    const restored = new TurnAggregator();
    restored.loadFromAgentMessages([user, answer]);
    restored.syncBranchEntries(entries, "reply");
    expect(live.getTurns()[0]).toMatchObject({ startedAt: 1000, completedAt: 24000 });
    expect(restored.getTurns()[0]).toMatchObject({ startedAt: 1000, completedAt: 24000 });
  });

  it("retains a skill's name and arguments in live and restored turns", () => {
    const aggregator = new TurnAggregator();
    const expanded = '<skill name="review-changes" location="/private/skills/review-changes/SKILL.md">\n'
      + 'References are relative to /private/skills/review-changes.\n\nPrivate instructions\n</skill>\n\n检查最近的改动\n保留两行。';
    const user = { role: "user", content: [{ type: "text", text: expanded }] };
    const expected = "/skill:review-changes 检查最近的改动\n保留两行。";
    expect(aggregator.applyPiEvent({ type: "message_start", message: user }).updatedTurn?.userMessage.text).toBe(expected);
    aggregator.loadFromAgentMessages([user]);
    expect(aggregator.getTurns()[0]?.userMessage.text).toBe(expected);
  });

  it("completes the same running image-command turn and restores one history entry", () => {
    const aggregator = new TurnAggregator();
    const command = "/generate-image A blue circle";
    const pending = aggregator.beginOptimisticTurn(command, undefined, "command");
    expect(pending).toMatchObject({ status: "running", userMessage: { text: command }, liveStatusText: "正在生成图片" });
    const result = { role: "custom", customType: "pi-studio-image", display: true, content: "图片已生成。",
      details: { prompt: "A blue circle", piStudioImages: [".pi-studio-images/84ba8b6a-9b48-4926-8196-8f3a94100700.png"] } };
    expect(aggregator.applyPiEvent({ type: "message_end", message: result }).updatedTurn).toMatchObject({ id: pending.id, status: "completed" });
    expect(aggregator.isImageCommandRunning).toBe(false);
    expect(aggregator.getTurns()).toHaveLength(1);

    aggregator.loadFromAgentMessages([{ role: "user", content: command }, result]);
    expect(aggregator.getTurns()).toMatchObject([{ status: "completed", userMessage: { text: command, kind: "command" } }]);
  });

  it("associates each model with the assistant message that actually used it", () => {
    const aggregator = new TurnAggregator();
    const configured = {
      provider: "local-models", id: "first-model", name: "First Model", contextWindow: 128_000,
      maxTokens: 4096, reasoning: true, input: ["text" as const], apiKey: "private"
    };
    const first = {
      role: "assistant", provider: configured.provider, model: configured.id, thinkingLevel: "high",
      content: [{ type: "text", text: "I checked." }], usage: { output: 3 }
    };
    const fallback = { ...first, provider: "other", model: "fallback-model", thinkingLevel: "off" };
    const next = { ...first, thinkingLevel: "low" };
    const before = { provider: configured.provider, id: configured.id, thinkingLevel: "high" };
    const fallbackInfo = { provider: "other", id: "fallback-model", thinkingLevel: "off" };
    const after = { ...before, thinkingLevel: "low" };
    const modelLimits = { name: configured.name, contextWindow: configured.contextWindow, maxTokens: configured.maxTokens };

    aggregator.beginOptimisticTurn("Check");
    for (const message of [first, first, fallback]) {
      aggregator.applyPiEvent({ type: "message_start", message: { role: "assistant" } }, configured);
      aggregator.applyPiEvent({ type: "message_end", message }, { ...configured, maxTokens: 8080 });
    }
    aggregator.applyPiEvent({ type: "agent_settled" });
    aggregator.beginOptimisticTurn("Continue");
    aggregator.applyPiEvent({ type: "message_start", message: { role: "assistant" } }, configured);
    aggregator.applyPiEvent({ type: "message_end", message: next });
    aggregator.applyPiEvent({ type: "agent_settled" });
    expect(aggregator.getTurns().map(turn => turn.modelsUsed)).toEqual([
      [{ ...before, ...modelLimits }, fallbackInfo], [{ ...after, ...modelLimits }]
    ]);

    aggregator.loadFromAgentMessages([
      { role: "user", content: "Check" }, first, first, fallback, { role: "user", content: "Continue" }, next,
      { role: "user", content: "Older" }, { role: "assistant", content: first.content }
    ]);
    expect(aggregator.getTurns().map(turn => turn.modelsUsed)).toEqual([[before, fallbackInfo], [after], undefined]);
  });

  it("keeps work after partial replies next to the subsequent reply in live and historical turns", () => {
    const aggregator = new TurnAggregator();
    aggregator.beginOptimisticTurn("Check the project");
    const first = [{ type: "thinking", thinking: "First thought" }, { type: "text", text: "I found the entry point." }];
    const second = [{ type: "thinking", thinking: "Second thought" }, { type: "toolCall", id: "check", name: "bash" }];
    const last = [{ type: "text", text: "The tests passed." }];
    for (const content of [first, second, last]) {
      aggregator.applyPiEvent({ type: "message_start", message: { role: "assistant" } });
      if (content === second) {
        aggregator.applyPiEvent({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Second" } });
      }
      aggregator.applyPiEvent({ type: "message_end", message: { role: "assistant", content } });
      if (content === second) {
        aggregator.applyPiEvent({ type: "tool_execution_start", toolCallId: "check", toolName: "bash" });
        const running = turnSequence(aggregator.getTurns()[0]!);
        expect(running.filter((entry) => "liveStatus" in entry)).toHaveLength(1);
        expect(running.at(-1)).toMatchObject({ kind: "process", liveStatus: "正在运行命令" });
        aggregator.applyPiEvent({ type: "tool_execution_end", toolCallId: "check", toolName: "bash" });
      }
    }
    aggregator.applyPiEvent({ type: "agent_settled" });
    const check = () => {
      const sequence = turnSequence(aggregator.getTurns()[0]!);
      expect(sequence).toMatchObject([
        { kind: "process", items: [{ kind: "thinking", block: { text: "First thought" } }] },
        { kind: "text", text: "I found the entry point." },
        { kind: "process", items: [{ kind: "thinking", block: { text: "Second thought" } }, { kind: "tool" }] },
        { kind: "text", text: "\n\nThe tests passed." }
      ]);
    };
    check();
    aggregator.loadFromAgentMessages([
      { role: "user", content: "Check the project" },
      { role: "assistant", content: first },
      { role: "assistant", content: second },
      { role: "toolResult", toolCallId: "check", toolName: "bash" },
      { role: "assistant", content: last }
    ]);
    check();
  });

  it("groups tool calls and thinking blocks into the turn, caps output, and supports chunked slicing", () => {
    const agg = new TurnAggregator();
    agg.beginOptimisticTurn("检查 README");

    agg.applyPiEvent({
      type: "message_start",
      message: { role: "user", content: "检查 README", timestamp: 1000 }
    });
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [], stopReason: "pending" } });
    agg.applyPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "先读 README。" }
    });
    agg.applyPiEvent({
      type: "tool_execution_start",
      toolCallId: "tc-1",
      toolName: "read",
      args: { path: "README.md" }
    });

    const bigOutput = "A".repeat(300 * 1024);
    agg.applyPiEvent({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "read",
      args: { path: "README.md" },
      result: { content: [{ type: "text", text: bigOutput }] },
      isError: false,
      durationMs: 12
    });
    agg.applyPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "检查完成。" }
    });
    agg.applyPiEvent({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "检查完成。" }],
        stopReason: "stop"
      }
    });
    agg.applyPiEvent({ type: "agent_settled", aborted: false });

    const turns = agg.getTurns();
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.status).toBe("completed");
    expect(turn.assistantText).toBe("检查完成。");
    expect(turn.thinkingBlocks).toHaveLength(1);
    expect(turn.toolCalls).toHaveLength(1);
    expect(turn.toolCalls[0]!.truncated).toBe(true);
    expect(turn.toolCalls[0]!.totalBytes).toBe(300 * 1024);
    expect(turn.toolCalls[0]!.bufferedBytes).toBe(256 * 1024);
    expect(turn.toolCalls[0]!.previewText.length).toBe(4096);
    expect(turn.summaryLabel).toContain("调用 1 次工具");
    expect(turn.summaryLabel).toContain("含思考摘要");

    const slice = agg.getToolOutputSlice("tc-1", 4096, 8192);
    expect(slice).not.toBeNull();
    expect(slice!.chunk.length).toBe(8192);
    expect(slice!.hasMore).toBe(true);
    expect(slice!.truncated).toBe(true);
  });

  it("omits thinking block when Pi provides none and records handled commands cleanly", () => {
    const agg = new TurnAggregator();
    const cmdTurn = agg.recordHandledCommand("/fast", "Fast mode enabled");
    expect(cmdTurn.status).toBe("completed");
    expect(cmdTurn.thinkingBlocks).toHaveLength(0);
    expect(cmdTurn.assistantText).toBe("Fast mode enabled");
  });

  it("reconstructs turns from AgentMessage history", () => {
    const agg = new TurnAggregator();
    agg.loadFromAgentMessages([
      { role: "user", content: "第一步", timestamp: 100 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "edit", arguments: { path: "a.ts" } }],
        stopReason: "toolUse",
        timestamp: 101
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "edit",
        content: [{ type: "text", text: "ok" }],
        isError: false,
        timestamp: 102
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "已修改 a.ts" }],
        stopReason: "stop",
        timestamp: 103
      }
    ]);
    const turns = agg.getTurns();
    expect(turns).toHaveLength(1);
    expect(turns[0]!.toolCalls).toHaveLength(1);
    expect(turns[0]!.assistantText).toBe("已修改 a.ts");
    // Grounded tool call count, never claimed as "modified files count"
    expect(turns[0]!.summaryLabel).toBe("调用 1 次工具");
  });

  it("attributes confirmed file changes to each turn and restores the original edit diff from history", () => {
    const diff = "  9 context\n-10 old value\n+10 new value\u2028+10 still part of line 10\n+11 +literal";
    const calls = [
      { id: "edit", name: "edit", path: "@src/main.ts" },
      { id: "write", name: "write", path: "notes.md" },
      { id: "read", name: "read", path: "input.txt" },
      { id: "failed", name: "edit", path: "locked.txt" },
      { id: "pending", name: "edit", path: "future.txt" }
    ];
    const target = { path: "/project/src/main.ts", unchangedSince: 90 };
    const agg = new TurnAggregator({ resolveEditTarget: path => "/project/" + path });
    const user = { role: "user", content: "change files", timestamp: 100 };
    const assistant = { role: "assistant", content: calls.map(({ id, name, path }) =>
      ({ type: "toolCall", id, name, arguments: { path } })), timestamp: 101 };
    const results = calls.slice(0, 4).map(({ id, name }) => ({
      role: "toolResult", toolCallId: id, toolName: name, isError: id === "failed",
      details: id === "write" ? {} : { diff }, content: [], timestamp: 102
    }));
    agg.beginOptimisticTurn("change files");
    for (const call of calls) agg.applyPiEvent({
      type: "tool_execution_start", toolCallId: call.id, toolName: call.name, args: { path: call.path }
    });
    for (const r of results) agg.applyPiEvent({
      type: "tool_execution_end", toolCallId: r.toolCallId, toolName: r.toolName,
      result: { content: [], details: r.details }, isError: r.isError
    });
    const verify = () => {
      const turn = agg.getTurns()[0]!;
      expect(turn.toolCalls.map(c => c.fileChange)).toEqual([{ lines: { added: 2, removed: 1 } }, {}, undefined, undefined, undefined]);
      expect(agg.getFileEdits(turn.id, "/project/src/main.ts", "/project", target)).toEqual({ diff, truncated: false, incomplete: false });
      expect(agg.getFileEdits(turn.id, "/project/notes.md", "/project", target)).toBeNull();
      expect(agg.getFileEdits(turn.id, "/project/locked.txt", "/project", target)).toBeNull();
      expect(agg.getFileEdits("other-turn", "/project/src/main.ts", "/project", target)).toBeNull();
    };
    verify();
    agg.loadFromAgentMessages([user, assistant, ...results, { role: "user", content: "later", timestamp: 200 }]);
    verify();
    expect(agg.getFileEdits(agg.getTurns()[0]!.id, target.path, "/project", { ...target, unchangedSince: 200 })).toBeNull();
    expect(agg.getFileEdits(agg.getTurns()[1]!.id, "/project/src/main.ts", "/project", target)).toBeNull();
  });

  it("keeps repeated provider call IDs distinct across assistant steps and user turns", () => {
    const agg = new TurnAggregator({ resolveEditTarget: () => "/repo/a.ts" });
    const target = { path: "/repo/a.ts", unchangedSince: 0 };
    const messages: Array<Record<string, unknown>> = [];
    for (const [turn, edits] of [["first", ["one", "two"]], ["second", ["three"]]] as const) {
      agg.beginOptimisticTurn(turn);
      messages.push({ role: "user", content: turn });
      for (const text of edits) {
        const args = { path: "a.ts" };
        const details = { diff: "+1 " + text };
        const content = [{ type: "text", text }];
        agg.applyPiEvent({ type: "tool_execution_start", toolCallId: "call0", toolName: "edit", args });
        agg.applyPiEvent({ type: "tool_execution_end", toolCallId: "call0", toolName: "edit", result: { content, details } });
        messages.push(
          { role: "assistant", content: [{ type: "toolCall", id: "call0", name: "edit", arguments: args }] },
          { role: "toolResult", toolCallId: "call0", toolName: "edit", timestamp: 1, content, details }
        );
      }
      agg.applyPiEvent({ type: "agent_settled", aborted: false });
    }
    const verify = () => {
      const [first, second] = agg.getTurns();
      expect(agg.getFileEdits(first!.id, target.path, "/repo", target)?.diff).toBe("+1 one\n\n+1 two");
      expect(agg.getFileEdits(second!.id, target.path, "/repo", target)?.diff).toBe("+1 three");
      const calls = [...first!.toolCalls, ...second!.toolCalls];
      expect(calls.map(call => agg.getToolOutputSlice(call.outputKey ?? call.toolCallId)?.chunk)).toEqual(["one", "two", "three"]);
    };
    verify();
    agg.loadFromAgentMessages(messages);
    verify();
  });

  it("groups confirmed live aliases without publishing the resolved filesystem path", () => {
    const target = { path: "/repo/actual.txt", unchangedSince: 0 };
    const agg = new TurnAggregator({ resolveEditTarget: () => target.path });
    const turn = agg.beginOptimisticTurn("edit twice");
    for (const file of ["first.txt", "alias.txt"]) {
      agg.applyPiEvent({ type: "tool_execution_start", toolCallId: file, toolName: "edit", args: { path: file } });
      agg.applyPiEvent({ type: "tool_execution_end", toolCallId: file, toolName: "edit",
        result: { content: [], details: { diff: "+1 " + file } } });
    }
    expect(agg.getTurns()[0]!.toolCalls[1]!.fileChange?.groupPath).toBe("first.txt");
    expect(agg.getFileEdits(turn.id, "/repo/first.txt", "/repo", target)?.diff).toBe("+1 first.txt\n\n+1 alias.txt");
  });

  it("binds Pi resized-image dimension note to the existing optimistic turn without duplicating user bubbles", () => {
    const agg = new TurnAggregator();
    agg.beginOptimisticTurn("你能看到这张图片吗？分析下你对他的理解", [
      { type: "image", data: "AAAA", mimeType: "image/png" }
    ]);

    const res = agg.applyPiEvent({
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text: "你能看到这张图片吗？分析下你对他的理解" },
          {
            type: "text",
            text: "[Image: original 3292x2146, displayed at 2000x1304. Multiply coordinates by 1.65 to map to original image.]"
          },
          { type: "image", data: "RESIZED", mimeType: "image/png" }
        ],
        timestamp: 2000
      }
    });

    expect(res.finalizedTurn).toBeUndefined();
    expect(res.updatedTurn).toBeDefined();
    expect(agg.getTurns()).toHaveLength(1);
    expect(agg.getTurns()[0]!.userMessage.text).toBe("你能看到这张图片吗？分析下你对他的理解");
    expect(agg.getTurns()[0]!.userMessage.images?.[0]?.data).toBe("RESIZED");

    expect(
      stripPiImageDimensionNotes(
        "你好\n[Image: original 4000x3000, displayed at 2000x1500. Multiply coordinates by 2.00 to map to original image.]"
      )
    ).toBe("你好");
  });

  it("emits finalizedTurn alongside updatedTurn when steer/followUp starts a new turn mid-run", () => {
    const agg = new TurnAggregator();
    agg.beginOptimisticTurn("第一问");
    agg.applyPiEvent({
      type: "message_start",
      message: { role: "user", content: "第一问", timestamp: 100 }
    });
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [] } });
    agg.applyPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "回答 1" }
    });

    const steerRes = agg.applyPiEvent({
      type: "message_start",
      message: { role: "user", content: "插话第二问", timestamp: 200 }
    });
    expect(steerRes.finalizedTurn).toBeDefined();
    expect(steerRes.finalizedTurn!.status).toBe("completed");
    expect(steerRes.updatedTurn!.userMessage.text).toBe("插话第二问");
    expect(agg.getTurns()).toHaveLength(2);
  });

  it("separates overlapping approvals, retry backoff and monotonic tool durations from wall time", () => {
    let now = 20;
    const agg = new TurnAggregator({nowMs: () => now});
    const turn = agg.beginOptimisticTurn("timing");
    agg.markWaitingInput(true);
    now = 200;
    agg.markWaitingInput(true);
    now = 320;
    agg.markWaitingInput(false);
    now = 500;
    agg.applyPiEvent({type:"auto_retry_start"});
    now = 1250;
    agg.applyPiEvent({type:"message_start",message:{role:"assistant",content:[]}});
    agg.applyPiEvent({type:"tool_execution_start",toolName:"bash",toolCallId:"1",args:{command:"npm test"}});
    now = 1450;
    agg.applyPiEvent({type:"tool_execution_end",toolName:"bash",toolCallId:"1",result:{content:[]}});
    agg.applyPiEvent({type:"agent_settled"});
    expect(turn).toMatchObject({inputWaitMs:300,retryWaitMs:750,retryCount:1});
    expect(turn.toolCalls[0]).toMatchObject({durationMs:200,completedAt:1450});
    expect(turn.toolCalls[0]!.recordedAt).toBeGreaterThan(1e12);
  });

  it("computes accurate decode TPS & E2E TPS excluding TTFT and tool execution duration without double-counting reasoning", () => {
    let now = 1000;
    const agg = new TurnAggregator({ nowMs: () => now });
    agg.beginOptimisticTurn("测速问题");
    agg.applyPiEvent({ type: "message_start", message: { role: "user", content: "测速问题", timestamp: 100 } });

    // Step 1: assistant starts at t=1000, first token at t=1500 (TTFT=500ms), toolcall ends at t=2000 (decode=500ms), output=40 (incl. 15 reasoning)
    now = 1000;
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [] } });
    now = 1500;
    agg.applyPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "think" }
    });
    now = 2000;
    agg.applyPiEvent({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "think" }],
        usage: { output: 40, reasoning: 15 },
        stopReason: "toolUse"
      }
    });

    // Tool execution takes 15,000ms (must NOT count into LLM decode or E2E time!)
    agg.applyPiEvent({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash", args: { command: "sleep 15" } });
    now = 17_000;
    agg.applyPiEvent({
      type: "tool_execution_end",
      toolCallId: "tc-1",
      toolName: "bash",
      result: { content: [{ type: "text", text: "done" }] },
      isError: false,
      durationMs: 15000
    });

    // Step 2: assistant starts at t=17000, first token at t=17300 (300ms wait), ends at t=18800 (decode=1500ms), output=160 (incl. 25 reasoning)
    now = 17_000;
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [] } });
    now = 17_300;
    agg.applyPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" }
    });
    now = 18_800;
    agg.applyPiEvent({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hello" }],
        usage: { output: 160, reasoning: 25 },
        stopReason: "stop"
      }
    });
    agg.applyPiEvent({ type: "agent_settled", aborted: false });

    const turn = agg.getTurns()[0]!;
    expect(turn.metrics).toBeDefined();
    // Total output = 40 + 160 = 200 (reasoning 40 is subset, never added)
    expect(turn.metrics!.outputTokens).toBe(200);
    expect(turn.metrics!.reasoningTokens).toBe(40);
    // Decode duration = 500 + 1500 = 2000ms -> 200 / 2.0 = 100.0 tok/s
    expect(turn.metrics!.decodeDurationMs).toBe(2000);
    expect(turn.metrics!.decodeTps).toBe(100);
    // LLM duration = (500+500) + (300+1500) = 2800ms -> 200 / 2.8 = 71.4 tok/s
    expect(turn.metrics!.llmDurationMs).toBe(2800);
    expect(turn.metrics!.e2eTps).toBe(71.4);
    expect(turn.metrics!.ttftMs).toBe(500);
    expect(turn.metrics!.llmCallCount).toBe(2);
  });

  it("keeps a failed reply marked as an error when the provider omits the diagnostic", () => {
    const agg = new TurnAggregator();
    agg.beginOptimisticTurn("Check build");
    agg.applyPiEvent({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error" } });
    agg.applyPiEvent({ type: "agent_settled", aborted: false });
    expect(agg.getTurns()[0]!.status).toBe("error");
  });

  it("ignores zero-output retry failures, skips sub-50ms duration spikes, and avoids fabricated TPS on JSONL reload", () => {
    let now = 1000;
    const agg = new TurnAggregator({ nowMs: () => now });
    agg.beginOptimisticTurn("重试测试");
    agg.applyPiEvent({ type: "message_start", message: { role: "user", content: "重试测试", timestamp: 1 } });

    // Failed step with output=0
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [] } });
    now = 1200;
    agg.applyPiEvent({
      type: "message_end",
      message: { role: "assistant", content: [], usage: { output: 0 }, stopReason: "error", errorMessage: "529" }
    });
    expect(agg.getTurns()[0]!.metrics).toBeUndefined();

    // Very fast < 50ms completion (no reliable timer window)
    now = 1250;
    agg.applyPiEvent({ type: "message_start", message: { role: "assistant", content: [] } });
    now = 1260;
    agg.applyPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" }
    });
    now = 1270;
    agg.applyPiEvent({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "ok" }], usage: { output: 5 }, stopReason: "stop" }
    });
    expect(agg.getTurns()[0]!.metrics?.outputTokens).toBe(5);
    expect(agg.getTurns()[0]!.metrics?.decodeTps).toBeUndefined();

    // Historical reload populates outputTokens without fabricating decodeTps
    agg.loadFromAgentMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "看图" },
          {
            type: "text",
            text: "[Image: original 2000x1000, displayed at 1000x500. Multiply coordinates by 2.00 to map to original image.]"
          }
        ],
        timestamp: 10
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "完成" }],
        usage: { output: 88, reasoning: 20 },
        stopReason: "stop",
        timestamp: 20
      }
    ]);
    const loaded = agg.getTurns()[0]!;
    expect(loaded.userMessage.text).toBe("看图");
    expect(loaded.metrics?.outputTokens).toBe(88);
    expect(loaded.metrics?.reasoningTokens).toBe(20);
    expect(loaded.metrics?.decodeTps).toBeUndefined();
  });

  it("counts added lines for completed write calls on both live events and historical JSONL reloads", () => {
    const agg = new TurnAggregator();
    const content = "line1\r\nline2\r\nline3\r\n";
    agg.loadFromAgentMessages([
      { role: "user", content: "create docs", timestamp: 100 },
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "w1", name: "write", arguments: { path: "guide.md", content } },
          { type: "toolCall", id: "w2", name: "write", arguments: { path: "empty.txt", content: "" } }
        ],
        timestamp: 101
      },
      { role: "toolResult", toolCallId: "w1", toolName: "write", isError: false, content: [], timestamp: 102 },
      { role: "toolResult", toolCallId: "w2", toolName: "write", isError: false, content: [], timestamp: 103 }
    ]);

    const turn = agg.getTurns()[0]!;
    expect(turn.toolCalls[0]!.fileChange).toEqual({ lines: { added: 3, removed: 0 } });
    expect(turn.toolCalls[1]!.fileChange).toEqual({ lines: { added: 0, removed: 0 } });
  });

  it("tolerates POSIX sub-ms ctime fractions and Windows NTFS 15.6ms clock granularity in historical verification", () => {
    expect(isHistoricalCtimeVerified(1000, 1000.9, "darwin")).toBe(true);
    expect(isHistoricalCtimeVerified(1000, 1015, "linux")).toBe(false);
    expect(isHistoricalCtimeVerified(1000, 1015.6, "win32")).toBe(true);
    expect(isHistoricalCtimeVerified(1000, 1100, "win32")).toBe(false);
    expect(isHistoricalCtimeVerified(undefined, 1000, "win32")).toBe(false);
  });

  it("nests parentToolCallId tool events under codemode, preserves live diff metadata, and restores nestedCalls from history", () => {
    let clock = 1_000;
    const agg = new TurnAggregator({ nowMs: () => clock });
    const turn = agg.beginOptimisticTurn("Batch inspect and edit");
    agg.applyPiEvent({ type: "message_start", message: { role: "user", content: "Batch inspect and edit", timestamp: 1_000 } });
    agg.applyPiEvent({
      type: "tool_execution_start",
      toolCallId: "cm-1",
      toolName: "codemode",
      args: { code: "await tools.read({ path: 'a.ts' }); await tools.edit({ path: 'b.ts', edits: [] });" }
    });
    clock = 1_050;
    agg.applyPiEvent({
      type: "tool_execution_start",
      parentToolCallId: "cm-1",
      toolCallId: "cm-1/1",
      toolName: "read",
      args: { path: "a.ts" }
    });
    clock = 1_090;
    agg.applyPiEvent({
      type: "tool_execution_end",
      parentToolCallId: "cm-1",
      toolCallId: "cm-1/1",
      toolName: "read",
      isError: false,
      durationMs: 40,
      result: { content: [{ type: "text", text: "export const a = 1;" }] }
    });
    clock = 1_100;
    agg.applyPiEvent({
      type: "tool_execution_start",
      parentToolCallId: "cm-1",
      toolCallId: "cm-1/2",
      toolName: "edit",
      args: { path: "b.ts" }
    });
    clock = 1_160;
    agg.applyPiEvent({
      type: "tool_execution_end",
      parentToolCallId: "cm-1",
      toolCallId: "cm-1/2",
      toolName: "edit",
      isError: false,
      durationMs: 60,
      result: { content: [{ type: "text", text: "ok" }], details: { diff: "-1 old\n+1 new" } }
    });
    clock = 1_200;
    agg.applyPiEvent({
      type: "tool_execution_end",
      toolCallId: "cm-1",
      toolName: "codemode",
      isError: false,
      durationMs: 200,
      result: { content: [{ type: "text", text: "Script completed\nDone" }] }
    });
    // Pi emits message_end with persisted nestedCalls summary (without live diff line counts)
    agg.applyPiEvent({
      type: "message_end",
      message: {
        role: "toolResult",
        toolCallId: "cm-1",
        toolName: "codemode",
        content: [{ type: "text", text: "Script completed\nDone" }],
        isError: false,
        nestedCalls: {
          complete: true,
          calls: [
            { id: "cm-1/1", name: "read", arguments: { path: "a.ts" }, status: "ok", durationMs: 40 },
            { id: "cm-1/2", name: "edit", arguments: { path: "b.ts" }, status: "ok", durationMs: 60 }
          ]
        }
      }
    });
    agg.applyPiEvent({ type: "agent_settled", aborted: false });

    const liveTurn = agg.getTurns()[0]!;
    expect(liveTurn.toolCalls).toHaveLength(1);
    expect(liveTurn.toolCalls[0]!.nestedCalls).toHaveLength(2);
    expect(liveTurn.toolCalls[0]!.nestedCalls![0]).toMatchObject({
      toolCallId: "cm-1/1",
      toolName: "read",
      filePath: "a.ts",
      status: "completed",
      durationMs: 40
    });
    // Live fileChange line counts survive message_end hydration
    expect(liveTurn.toolCalls[0]!.nestedCalls![1]).toMatchObject({
      toolCallId: "cm-1/2",
      toolName: "edit",
      filePath: "b.ts",
      status: "completed",
      fileChange: { lines: { added: 1, removed: 1 } }
    });
    expect(agg.findToolCall(liveTurn, "cm-1/2")?.filePath).toBe("b.ts");
    expect(agg.goalMutationTurns(["cm-1/2"])).toEqual({
      incomplete: false,
      turns: [{ id: turn.id, paths: ["b.ts"] }]
    });

    // Historical JSONL reload hydrates nestedCalls, errors, write line counts, and incomplete flag
    agg.loadFromAgentMessages([
      { role: "user", content: "Batch inspect and edit", timestamp: 1_000 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "cm-1", name: "codemode", arguments: { code: "return 1;" } }],
        timestamp: 1_010
      },
      {
        role: "toolResult",
        toolCallId: "cm-1",
        toolName: "codemode",
        content: [{ type: "text", text: "Script completed" }],
        isError: false,
        timestamp: 1_200,
        nestedCalls: {
          complete: false,
          calls: [
            { id: "cm-1/1", name: "write", arguments: { path: "new.ts", content: "a\nb\n" }, status: "ok", durationMs: 12 },
            { id: "cm-1/2", name: "bash", arguments: { command: "false" }, status: "error", error: "exit 1", durationMs: 8 }
          ]
        }
      }
    ]);
    const restored = agg.getTurns()[0]!;
    expect(restored.toolCalls).toHaveLength(1);
    expect(restored.toolCalls[0]!.nestedCallsIncomplete).toBe(true);
    expect(restored.toolCalls[0]!.nestedCalls).toMatchObject([
      { toolCallId: "cm-1/1", toolName: "write", filePath: "new.ts", status: "completed", fileChange: { lines: { added: 2, removed: 0 } } },
      { toolCallId: "cm-1/2", toolName: "bash", status: "error", isError: true, errorMessage: "exit 1", durationMs: 8 }
    ]);
  });
});

it("publishes a thinking block once, appends deltas by display index, and removes a redacted block immediately", () => {
  const aggregator = new TurnAggregator();
  const turn = aggregator.beginOptimisticTurn("test");
  const update = (type: string, index: number, other: object = {}) => aggregator.applyPiEvent({
    type: "message_update", assistantMessageEvent: { type, contentIndex: index, ...other }
  });
  update("text_delta", 0, { delta: "existing answer" });
  const initial = update("thinking_delta", 4, { delta: "one" });
  const block = initial.updatedTurn!.thinkingBlocks[0]!;
  expect(block.position?.offset).toBe("existing answer".length);
  expect(update("thinking_delta", 4, { delta: "two" })).toEqual({
    thinkingDelta: { turnId: turn.id, blockIndex: block.index, delta: "two" }
  });
  expect(update("thinking_end", 4, { content: "replacement" }).updatedTurn?.thinkingBlocks[0]?.text).toBe("replacement");
  expect(update("thinking_delta", 4, { redacted: true, delta: "hidden" }).updatedTurn?.thinkingBlocks).toEqual([]);
  expect(update("thinking_delta", 4, { delta: "still hidden" })).toEqual({});
  expect(aggregator.getTurnById(turn.id)?.assistantText).toBe("existing answer");
  expect(update("thinking_delta", 5, { delta: " " }).updatedTurn?.stats.thinkingBlockCount).toBe(0);
  expect(update("thinking_delta", 5, { delta: "visible" }).updatedTurn?.stats.thinkingBlockCount).toBe(1);
  update("thinking_delta", 6, { delta: "second" });
  update("thinking_end", 5, { redacted: true, content: "" });
  const next = update("thinking_delta", 7, { delta: "third" }).updatedTurn!;
  expect(new Set(next.thinkingBlocks.map(block => block.index)).size).toBe(2);
});

it("preserves tool-call initiation order for parallel generated images and records wall-clock timestamps", () => {
  let clock = 10_000;
  const aggregator = new TurnAggregator({ nowMs: () => clock });
  const turn = aggregator.beginOptimisticTurn("draw two");

  const img1 = ".pi-studio-images/622f8d55-693a-4cc9-a9ba-35907c8244ce.png";
  const img2 = ".pi-studio-images/306ff491-4ca4-4c44-bd7c-e9eeba29834b.png";

  clock = 10_000;
  aggregator.applyPiEvent({ type: "tool_execution_start", toolCallId: "c1", toolName: "generate_image", args: { prompt: "first" } });
  clock = 10_050;
  aggregator.applyPiEvent({ type: "tool_execution_start", toolCallId: "c2", toolName: "generate_image", args: { prompt: "second" } });

  // Second call finishes first
  clock = 55_050;
  aggregator.applyPiEvent({
    type: "tool_execution_end",
    toolCallId: "c2",
    toolName: "generate_image",
    isError: false,
    durationMs: 45_000,
    result: { content: [{ type: "text", text: `Generated images: ${img2}` }], details: { piStudioImages: [img2] } }
  });
  // First call finishes later
  clock = 60_000;
  aggregator.applyPiEvent({
    type: "tool_execution_end",
    toolCallId: "c1",
    toolName: "generate_image",
    isError: false,
    durationMs: 50_000,
    result: { content: [{ type: "text", text: `Generated images: ${img1}` }], details: { piStudioImages: [img1] } }
  });

  const updated = aggregator.getTurnById(turn.id)!;
  expect(updated.generatedImages).toEqual([img1, img2]);
  expect(updated.toolCalls[0]).toMatchObject({ toolCallId: "c1", startedAt: 10_000, completedAt: 60_000, durationMs: 50_000 });
  expect(updated.toolCalls[1]).toMatchObject({ toolCallId: "c2", startedAt: 10_050, completedAt: 55_050, durationMs: 45_000 });
});
