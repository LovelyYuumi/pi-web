import { describe, expect, it } from "vitest";
import { defaultThinkingOptions, filterModelsByEnabledPatterns } from "../../src/shared/model-scope.js";
import type { SafeModelInfo } from "../../src/shared/types.js";

const SAMPLE_MODELS: SafeModelInfo[] = [
  { id: "gpt-4o", name: "GPT-4o", provider: "openai", reasoning: false, input: ["text", "image"], contextWindow: 128000, maxTokens: 16384 },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", provider: "openai", reasoning: true, input: ["text", "image"], contextWindow: 400000, maxTokens: 32768 },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", provider: "openai", reasoning: true, input: ["text"], contextWindow: 400000, maxTokens: 32768 },
  { id: "deepseek-v4.1-flash-1017", name: "DeepSeek V4.1 Flash 1017", provider: "qwen-token-plan-individual-cn", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
  { id: "qwen4-max", name: "Qwen4 Max", provider: "qwen-token-plan-individual-cn", reasoning: true, input: ["text"], contextWindow: 256000, maxTokens: 16384 }
];

describe("defaultThinkingOptions", () => {
  const options = [{value:""}, {value:"off"}, {value:"low"}, {value:"medium"}, {value:"high"}, {value:"xhigh"}] as const;
  it("uses the selected provider's advertised levels, including sparse llama.cpp effort maps", () => {
    const models: SafeModelInfo[] = [
      ...SAMPLE_MODELS,
      { ...SAMPLE_MODELS[1]!, provider:"llama.cpp", thinkingLevels:["low", "medium", "xhigh"] }
    ];
    expect(defaultThinkingOptions(options, models, "llama.cpp", models.at(-1)!.id).map(o => o.value))
      .toEqual(["", "low", "medium", "xhigh"]);
    expect(defaultThinkingOptions(options, models, "openai", "gpt-4o").map(o => o.value)).toEqual(["", "off"]);
  });

  it("leaves global preferences available before model selection or without capability metadata", () => {
    expect(defaultThinkingOptions(options, SAMPLE_MODELS)).toBe(options);
    expect(defaultThinkingOptions(options, SAMPLE_MODELS, "openai", "unavailable")).toBe(options);
    expect(defaultThinkingOptions(options, SAMPLE_MODELS, "openai", "gpt-6.2-astra")).toBe(options);
  });
});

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
