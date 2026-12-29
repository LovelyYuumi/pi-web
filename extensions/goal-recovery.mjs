// Store only a category for provider failures. Error bodies may contain credentials.
export function modelFailure(message) {
  if (typeof message !== "string") return;
  const text = message.slice(0,4096);
  if (/\b(?:402|insufficient_quota|billing_hard_limit_reached)\b|(?:usage|spending) limit reached|quota exceeded|余额不足|额度已用完/i.test(text)) return "quota";
  if (/\b(?:401|403|invalid_api_key|unauthorized|forbidden)\b|invalid api key|authentication failed|token (?:has )?expired|sign-?in is no longer valid|please sign[- ]?in|sign[- ]?in(?: to [a-z0-9._-]+)? again|认证失败/i.test(text)) return "auth";
  if (/\b(?:429|rate_limit_exceeded)\b|rate limit|too many requests|请求过于频繁/i.test(text)) return "rate";
  if (/context_length_exceeded|context (?:window|length).{0,30}(?:full|exceed)|maximum context length|prompt is too long/i.test(text)) return "context";
  if (/\b(?:408|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN)\b|connection (?:error|reset|refused)|fetch failed|network error|timed? ?out|socket hang up|网络中断/i.test(text)) return "network";
  if (/\b(?:500|502|503|504|529|overloaded|model_not_found)\b|service unavailable|internal server error/i.test(text)) return "provider";
}

export function checkFailure(event) {
  const output = event.content?.find?.(item=>item?.type==="text")?.text;
  const text = typeof output === "string" ? output.slice(0,4096) : "";
  if (/\b(?:EACCES|EPERM|ENOSPC)\b|permission denied|access is denied|权限不足/i.test(text)) return "permission";
  if (/\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ModuleNotFoundError)\b|command not found|not recognized as an internal|cannot find module|no module named/i.test(text)) return "dependency";
  return "check";
}

// A failed shell or child can leave writes behind. Only successful direct
// edits with a unique call ID can be reconciled with the snapshot store.
export function trackEdit(calls, {toolName,toolCallId,isError}) {
  if (isError !== false || !["write","edit"].includes(toolName) ||
      typeof toolCallId !== "string" || !toolCallId || calls.length >= 128 || calls.includes(toolCallId)) return false;
  calls.push(toolCallId);
  return true;
}

// A crash can leave several tool calls after the last persisted goal state.
// Only inspect the current branch tail. Never replay a tool or import passing evidence.
export function interruptedWork(entries, start, reviewCalls, affectsFiles) {
  const pending = new Set();
  let partial = false;
  const limit = Math.max(start, entries.length - 2048);
  let uncertain = limit > start;
  for (let i=limit; i<entries.length; i++) {
    const message = entries[i]?.type === "message" && entries[i].message;
    if (!message) continue;
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type !== "toolCall" || (!affectsFiles(block.name) && block.name !== "codemode")) continue;
        if (typeof block.id === "string") pending.add(block.id);
        else uncertain = true;
      }
    } else if (message.role === "toolResult" && message.toolName === "codemode") {
      pending.delete(message.toolCallId);
      const nested = message.nestedCalls;
      if (nested && typeof nested === "object") {
        if (nested.complete !== true || !Array.isArray(nested.calls)) partial = true;
        if (Array.isArray(nested.calls)) {
          for (const call of nested.calls) {
            if (!call || typeof call !== "object" || !affectsFiles(call.name)) continue;
            if (!trackEdit(reviewCalls, { toolName: call.name, toolCallId: call.id, isError: call.status !== "ok" })) {
              partial = true;
            }
          }
        }
      }
    } else if (message.role === "toolResult" && affectsFiles(message.toolName)) {
      pending.delete(message.toolCallId);
      if (!trackEdit(reviewCalls,message)) partial = true;
    }
  }
  uncertain ||= pending.size > 0;
  return {uncertain,partial:partial || uncertain};
}
