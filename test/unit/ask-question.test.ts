import { describe, expect, it } from "vitest";
import {
  ASK_QUESTION_PROTOCOL_PREFIX,
  formatAskQuestionResult,
  normalizeAskQuestionParams,
  parseAskQuestionProtocol,
  parseAskQuestionResponseValue
} from "../../extensions/ask-question.mjs";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";

describe("ask_question protocol, normalization, and TurnAggregator integration", () => {
  it("normalizes options, strips duplicate Other entries, and decodes the protocol prefix", () => {
    const normalized = normalizeAskQuestionParams({
      title: "Architecture Choice",
      questions: [
        {
          id: "q-scope",
          header: "Scope",
          question: "Which environments should be included?",
          isMultiSelect: true,
          options: [
            "Web",
            { label: "CLI", description: "Terminal workflows", recommended: true },
            { label: "Other (custom input)" }
          ]
        }
      ]
    });

    expect(normalized).toEqual({
      title: "Architecture Choice",
      questions: [
        {
          id: "q-scope",
          header: "Scope",
          question: "Which environments should be included?",
          multiSelect: true,
          allowCustom: true,
          options: [
            { label: "Web" },
            { label: "CLI", description: "Terminal workflows", recommended: true }
          ]
        }
      ]
    });

    const decoded = parseAskQuestionProtocol(`${ASK_QUESTION_PROTOCOL_PREFIX}${JSON.stringify(normalized)}`);
    expect(decoded).toEqual(normalized);
    expect(parseAskQuestionProtocol("plain placeholder")).toBeNull();
    expect(parseAskQuestionProtocol(`${ASK_QUESTION_PROTOCOL_PREFIX}{broken`)).toBeNull();
  });

  it("validates single-select, multi-select, custom answers, and size caps", () => {
    const payload = normalizeAskQuestionParams({
      questions: [
        {
          id: "single",
          question: "Pick one",
          multiSelect: false,
          options: [{ label: "A" }, { label: "B" }]
        },
        {
          id: "multi",
          question: "Pick many",
          multiSelect: true,
          allowCustom: false,
          options: [{ label: "X" }, { label: "Y" }]
        }
      ]
    })!;

    const valid = parseAskQuestionResponseValue(
      payload.questions,
      JSON.stringify({
        answers: [
          { id: "single", question: "Pick one", selected: ["A", "B"] },
          { id: "multi", question: "Pick many", selected: ["X", "Y", "Unknown"], customText: "ignored" }
        ]
      })
    );
    expect(valid).toEqual({
      answers: [
        { id: "single", question: "Pick one", selected: ["A"] },
        { id: "multi", question: "Pick many", selected: ["X", "Y"] }
      ]
    });

    expect(parseAskQuestionResponseValue(payload.questions, "{not-json")).toBeNull();
    expect(parseAskQuestionResponseValue(payload.questions, JSON.stringify({ answers: [] }))).toBeNull();
    expect(
      parseAskQuestionResponseValue(
        payload.questions,
        JSON.stringify({
          answers: [
            { id: "single", question: "Pick one", selected: [], customText: "Custom choice" },
            { id: "multi", question: "Pick many", selected: [] }
          ]
        })
      )
    ).toBeNull();

    const text = formatAskQuestionResult(payload, valid!.answers, false);
    expect(text).toContain("[single] Pick one -> A");
    expect(text).toContain("[multi] Pick many -> X, Y");
  });

  it("records askQuestion details on live and reloaded TurnToolCall records", () => {
    const agg = new TurnAggregator();
    const askQuestion = {
      title: "Select deploy target",
      questions: [
        {
          id: "env",
          question: "Target environment?",
          multiSelect: false,
          allowCustom: true,
          options: [{ label: "Staging" }, { label: "Production" }]
        }
      ],
      answers: [{ id: "env", question: "Target environment?", selected: ["Staging"] }],
      cancelled: false
    };

    agg.beginOptimisticTurn("deploy now");
    agg.applyPiEvent({
      type: "tool_execution_start",
      toolCallId: "aq-1",
      toolName: "ask_question",
      args: { questions: askQuestion.questions }
    });
    expect(agg.getTurns()[0]!.liveStatusText).toBe("等待你的选择");

    agg.applyPiEvent({
      type: "tool_execution_end",
      toolCallId: "aq-1",
      toolName: "ask_question",
      result: { content: [{ type: "text", text: "ok" }], details: { askQuestion } },
      isError: false
    });
    expect(agg.getTurns()[0]!.toolCalls[0]!.askQuestion).toEqual(askQuestion);

    agg.loadFromAgentMessages([
      { role: "user", content: "deploy now", timestamp: 100 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "aq-1", name: "ask_question", arguments: { questions: askQuestion.questions } }],
        timestamp: 101
      },
      {
        role: "toolResult",
        toolCallId: "aq-1",
        toolName: "ask_question",
        details: { askQuestion },
        content: [{ type: "text", text: "ok" }],
        isError: false,
        timestamp: 102
      }
    ]);
    expect(agg.getTurns()[0]!.toolCalls[0]!.askQuestion).toEqual(askQuestion);
  });
});
