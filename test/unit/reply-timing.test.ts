import { afterEach, expect, it, vi } from "vitest";
import replyTiming, { REPLY_TIMING_ENTRY } from "../../extensions/reply-timing.mjs";

afterEach(() => vi.restoreAllMocks());

it("adds one reply record to the native boundary proposal without copying credentials", () => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  replyTiming({ on: (event: string, handler: (...args: any[]) => unknown) => handlers.set(event, handler) });
  const now = vi.spyOn(performance, "now");
  const model = { id: "mock", provider: "test", name: "Mock", contextWindow: 10000, maxTokens: 800, apiKey: "fixture" };
  const message = { role: "assistant", model: "mock", provider: "test", usage: { output: 10 } };
  const entries = [{ type: "custom", customType: "another-extension" }];
  const run = () => {
    now.mockReturnValueOnce(100).mockReturnValueOnce(250).mockReturnValueOnce(750);
    handlers.get("turn_start")!({}, { model, thinkingLevel: "high" });
    handlers.get("message_update")!({ assistantMessageEvent: { type: "text_delta", delta: "first" } });
    handlers.get("message_end")!({ message }, {});
  };
  run();
  expect(handlers.get("turn_end")!({ message, entries })).toBeUndefined();
  run();
  expect(handlers.get("turn_end")!({ message, entries, messageEntryId: "assistant" })).toEqual({
    entries: [...entries, {
      type: "custom", customType: REPLY_TIMING_ENTRY,
      data: {
        version: 1, messageEntryId: "assistant", llmMs: 650, ttftMs: 150,
        model: { name: "Mock", contextWindow: 10000, maxTokens: 800, thinkingLevel: "high" }
      }
    }]
  });
  expect(handlers.get("turn_end")!({ message, entries, messageEntryId: "assistant" })).toBeUndefined();
});
