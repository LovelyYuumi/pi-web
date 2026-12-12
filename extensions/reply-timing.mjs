import { observeContext } from "./context-reuse.mjs";

export const REPLY_TIMING_ENTRY = "pi-studio:reply-timing";

function modelParameters(model) {
  // Keep only fields rendered in Response details, never the complete provider model.
  return {
    ...(typeof model?.name === "string" && model.name ? { name: model.name.slice(0, 256) } : {}),
    ...(Number.isSafeInteger(model?.contextWindow) && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
    ...(Number.isSafeInteger(model?.maxTokens) && model.maxTokens > 0 ? { maxTokens: model.maxTokens } : {})
  };
}

export default function replyTiming(pi) {
  const finishContext = observeContext(pi);
  let startedAt;
  let firstTokenAt;
  let selectedModel;
  let pending;

  // message_start can arrive only after the response headers. Start before
  // the model request so the recorded first-token latency includes that wait.
  pi.on("turn_start", (_event, ctx) => {
    startedAt = performance.now();
    firstTokenAt = undefined;
    selectedModel = ctx.model && {
      ...modelParameters(ctx.model),
      provider: ctx.model.provider,
      id: ctx.model.id,
      thinkingLevel: ctx.thinkingLevel
    };
    pending = undefined;
  });

  pi.on("message_update", ({ assistantMessageEvent: event }) => {
    if (startedAt === undefined || firstTokenAt !== undefined) return;
    if (event.type === "thinking_delta" && (event.redacted || event.partial?.content?.[event.contentIndex]?.redacted)) return;
    if (event.type === "toolcall_start" ||
        (["text_delta", "thinking_delta", "toolcall_delta"].includes(event.type) && event.delta?.length)) {
      firstTokenAt = performance.now();
    }
  });

  pi.on("message_end", ({ message }, ctx) => {
    if (message.role !== "assistant" || startedAt === undefined) return;
    const llmMs = performance.now() - startedAt;
    const sameModel = selectedModel?.provider === message.provider && selectedModel?.id === message.model;
    // A virtual model can route to a different model. Use the recorded physical
    // ID, not the virtual selection's limits or default thinking level.
    const actualModel = sameModel ? selectedModel : ctx.modelRegistry?.find(message.provider, message.model);
    const model = modelParameters(actualModel);
    const thinkingLevel = message.thinkingLevel ?? (sameModel ? selectedModel?.thinkingLevel : undefined);
    if (typeof thinkingLevel === "string") model.thinkingLevel = thinkingLevel;
    const context = finishContext(message);
    pending = {
      ...(context ? { context } : {}),
      llmMs,
      ...(firstTokenAt !== undefined ? { ttftMs: firstTokenAt - startedAt } : {}),
      ...(Object.keys(model).length ? { model } : {})
    };
    startedAt = undefined;
  });

  pi.on("turn_end", (event) => {
    const timing = pending;
    pending = undefined;
    // Pi 1.8 supplies a stable ID here. Earlier versions can still show live TPS.
    if (!timing || typeof event.messageEntryId !== "string" ||
        (!(event.message.usage?.output > 0) && !timing.model)) return;
    return {
      entries: [...event.entries, {
        type: "custom",
        customType: REPLY_TIMING_ENTRY,
        data: { version: 1, messageEntryId: event.messageEntryId, ...timing }
      }]
    };
  });
}
