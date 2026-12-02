import { describe, expect, it } from "vitest";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";

describe("TurnAggregator", () => {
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
});
