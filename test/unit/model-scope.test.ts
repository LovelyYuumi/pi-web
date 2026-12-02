import { describe, expect, it } from "vitest";
import { filterModelsByEnabledPatterns } from "../../src/shared/model-scope.js";
import type { SafeModelInfo } from "../../src/shared/types.js";

const SAMPLE_MODELS: SafeModelInfo[] = [
  { id: "gpt-4o", name: "GPT-4o", provider: "openai", reasoning: false, input: ["text", "image"], contextWindow: 128000, maxTokens: 16384 },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", provider: "openai", reasoning: true, input: ["text", "image"], contextWindow: 400000, maxTokens: 32768 },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", provider: "openai", reasoning: true, input: ["text"], contextWindow: 400000, maxTokens: 32768 },
  { id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017", provider: "qwen-token-plan-individual-cn", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
  { id: "qwen4-max", name: "Qwen4 Max", provider: "qwen-token-plan-individual-cn", reasoning: true, input: ["text"], contextWindow: 256000, maxTokens: 16384 }
];

describe("filterModelsByEnabledPatterns", () => {
  it("returns all models when enabledModels is empty or undefined", () => {
    expect(filterModelsByEnabledPatterns(SAMPLE_MODELS, undefined)).toHaveLength(5);
    expect(filterModelsByEnabledPatterns(SAMPLE_MODELS, [])).toHaveLength(5);
  });

  it("matches exact provider/id, bare id, globs, and strips thinking suffixes in order", () => {
    const filtered = filterModelsByEnabledPatterns(SAMPLE_MODELS, [
      "qwen-token-plan-individual-cn/qwen4-max:high",
      "gpt-6.2-*",
      "deepseek-v4.1-flash-1017"
    ]);
    expect(filtered.map((m) => `${m.provider}/${m.id}`)).toEqual([
      "qwen-token-plan-individual-cn/qwen4-max",
      "openai/gpt-6.2-astra",
      "openai/gpt-6.2-sol",
      "qwen-token-plan-individual-cn/deepseek-v4.1-flash-1017"
    ]);
  });

  it("deduplicates repeated matches", () => {
    const filtered = filterModelsByEnabledPatterns(SAMPLE_MODELS, [
      "openai/gpt-4o",
      "gpt-4o",
      "openai/gpt-4o:medium"
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.id).toBe("gpt-4o");
  });
});
