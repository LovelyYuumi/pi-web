import http from "node:http";

/**
 * Local 127.0.0.1 mock OpenAI-completions SSE server for offline real-Pi E2E verification.
 * Supports multi-turn tool call (`read`) followed by a final assistant answer.
 */
export function startMockOpenAiServer({ responseDelayMs = 0, streamDelayMs = 0, toolFor, nextTool, toolReply, finalText, failureFor } = {}) {
  const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const requests = [];

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }

    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      requests.push(body);

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const lastMsg = messages[messages.length - 1];
      const hasToolResult = lastMsg?.role === "tool";

      const failure = failureFor?.(requests.length);
      if (failure) {
        if (failure === "hold") return; // The isolated client will exit mid-request.
        res.writeHead(failure.status,{"Content-Type":"application/json"});
        res.end(JSON.stringify({error:{message:failure.message,type:"fixture_error"}}));
        return;
      }
      if (responseDelayMs) await delay(responseDelayMs);
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });

      const sendChunk = (delta, finishReason = null, usage = null) => {
        const payload = {
          id: "chatcmpl-local-test",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: body.model || "test-model",
          choices: [
            {
              index: 0,
              delta,
              finish_reason: finishReason
            }
          ],
          ...(usage ? { usage } : {})
        };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      const rawUserContent = messages.findLast((m) => m.role === "user")?.content;
      const userPrompt = Array.isArray(rawUserContent)
        ? rawUserContent.map((p) => (p && typeof p.text === "string" ? p.text : "")).join(" ")
        : String(rawUserContent ?? "");

      const requestedTool = nextTool ? await nextTool(body,requests.length) : toolFor ? toolFor(userPrompt) : userPrompt.includes("USE_READ_TOOL")
        ? { name: "read", args: { path: "hello.txt" } }
        : userPrompt === "Generate an image of a red kite on a white background"
            || userPrompt.endsWith("</skill>\n\n/generate-image Draw an origami boat")
          ? { name: "generate_image", args: { prompt: "A red kite on a white background" } }
          : undefined;
      if ((!hasToolResult || nextTool) && requestedTool && body.tools?.some((tool) => tool.function?.name === requestedTool.name)) {
        sendChunk({ role: "assistant", content: "" });
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: `call_local_${requestedTool.name}_${nextTool ? requests.length : 1}`,
              type: "function",
              function: {
                name: requestedTool.name,
                arguments: JSON.stringify(requestedTool.args)
              }
            }
          ]
        });
        if (streamDelayMs) await delay(streamDelayMs);
        sendChunk({}, "tool_calls", { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      const toolText = hasToolResult ? String(lastMsg.content ?? "") : "";
      const customReply = typeof finalText === "function" ? await finalText(body, requests.length) : undefined;
      const replyText =
        typeof customReply === "string"
          ? customReply
          : (nextTool || toolFor) && hasToolResult
            ? (toolReply ?? "Fixture received tool output")
            : hasToolResult
              ? `Mock provider confirmed ${requestedTool?.name === "generate_image" ? "image generation" : "file content"}: ${toolText.trim()}`
              : `Mock provider reply to: ${userPrompt.trim()}`;

      sendChunk({ role: "assistant", content: "" });
      const mid = Math.ceil(replyText.length / 2);
      sendChunk({ content: replyText.slice(0, mid) });
      if (streamDelayMs) await delay(streamDelayMs);
      sendChunk({ content: replyText.slice(mid) });
      sendChunk({}, "stop", { prompt_tokens: 25, completion_tokens: 15, total_tokens: 40 });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        requests,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}
