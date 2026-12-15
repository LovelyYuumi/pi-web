import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const marker = process.env.PI_WEB_FAKE_QODER_ACCOUNT;
if (!marker) throw new Error("Test fixture requires a temporary account marker");

if (process.argv[2] === "--sdk") {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const message = JSON.parse(line);
    const method = message.request?.type;
    appendFileSync(`${marker}.quota-requests`, `${method}\n`);
    let response;
    if (method === "daemon.initialize" && message.request.auth?.type === "qodercli" && existsSync(marker)) {
      response = { capabilities: ["daemon_queries_v1"] };
    } else if (method === "daemon.get_usage_info") {
      response = {
        usage: {
          userId: "test-account-id",
          ...(existsSync(`${marker}.enterprise`) ? {
            orgResourcePackage: { cap: 1000, used: 240, unit: "credits", orgId: "test-private-org" }
          } : {}),
          userQuota: { total: 0, used: 0, remaining: 0 },
          addOnQuota: { total: 700, used: 0.22, remaining: 699.78, detailUrl: "https://qoder.com/account/usage?accountId=private" },
        }
      };
    } else if (method === "daemon.shutdown") {
      rl.close();
      process.stdin.destroy();
      return;
    } else {
      process.exitCode = 2;
      rl.close();
      process.stdin.destroy();
      return;
    }
    process.stdout.write(JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response }
    }) + "\n");
  });
} else if (process.argv.includes("--print")) {
  const args = process.argv.slice(2);
  const option = (name) => args[args.indexOf(name) + 1];
  if (option("--tools") !== "ImageGen" || option("--allowed-tools") !== "ImageGen"
    || option("--permission-mode") !== "dont_ask" || option("--output-format") !== "stream-json"
    || !args.includes("--strict-mcp-config") || !args.includes("--no-session-persistence")) {
    throw new Error("The image-only Qoder process must use a scoped tool set");
  }
  const prompt = readFileSync(0, "utf8").trim();
  if (!prompt || !existsSync(marker)) throw new Error("Fixture image request requires sign-in and a description");
  appendFileSync(`${marker}.images`, "ImageGen\n");
  const foreignResult = prompt.endsWith("Test an image outside the temporary directory");
  const filePath = foreignResult ? `${marker}.outside.png` : join(process.cwd(), "artifacts", "kite.png");
  if (!foreignResult) mkdirSync(join(process.cwd(), "artifacts"));
  writeFileSync(filePath, Buffer.from(process.env.PI_WEB_FAKE_QODER_IMAGE, "base64"));
  const emit = (message) => process.stdout.write(JSON.stringify(message) + "\n");
  emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "qoder-image-1", name: "ImageGen" }] } });
  emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "qoder-image-1" }] },
    tool_use_result: { filePath, requestId: "fixture-private-qoder-request-id" } });
} else if (process.argv[2] === "login") {
  // Guard the boundary: an official CLI can write private data to its console.
  console.log("fictional-device-token");
  writeFileSync(marker, "signed-in");
  process.exit(0);
} else {
  const args = process.argv.slice(2);
  const modeIndex = args.indexOf("--permission-mode");
  const permissionMode = modeIndex >= 0 ? args[modeIndex + 1] : "default";
  appendFileSync(`${marker}.modes`, `${permissionMode}\n`);
  const sessionId = "qoder-fixture-session";
  const option = {
    id: "model",
    category: "model",
    type: "select",
    currentValue: "auto",
    options: [
      { value: "auto", name: "Qoder Auto" },
      { group: "direct", name: "Direct models", options: [{ value: "test-selected", name: "Qoder Direct" }] },
    ],
  };
  let pending;
  let imageServer;
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const answer = (id, result) => send({ id, result });
  const chunk = (type, text) => send({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: type, content: { type: "text", text } } },
  });
  const updateTool = (update) => send({
    method: "session/update",
    params: { sessionId, update },
  });
  const editFixtureFiles = async () => {
    const mutate = async (toolCallId, toolName, filePath, contents) => {
      updateTool({
        sessionUpdate: "tool_call",
        toolCallId,
        status: "pending",
        kind: "edit",
        rawInput: { file_path: filePath },
        _meta: { qoder: { toolName } },
      });
      await delay(40);
      if (contents !== undefined) writeFileSync(filePath, contents);
      updateTool({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: contents === undefined ? "failed" : "completed",
      });
    };
    const document = join(process.cwd(), "design.md");
    await mutate("write-doc", "Write", document, "# Design\nDraft\n");
    writeFileSync(join(process.cwd(), "unrelated.md"), "External workspace change\n");
    await mutate("edit-doc", "Edit", document, "# Design\nFinal\n");
    await mutate("same-file", "Edit", join(process.cwd(), "unchanged.md"), "Unchanged\n");
    await mutate("failed-file", "Write", join(process.cwd(), "missing.md"));
  };

  const callImageTool = async () => {
    const headers = Object.fromEntries(imageServer.headers.map(({ name, value }) => [name, value]));
    const request = (method, params, extraHeaders = headers) => fetch(imageServer.url, {
      method: "POST",
      headers: { ...extraHeaders, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
    });
    if ((await request("tools/list", {}, {})).status !== 403 ||
      (await request("tools/list", {}, { ...headers, Origin: "http://test.invalid" })).status !== 403) {
      throw new Error("Fixture MCP authorization check failed");
    }
    await request("initialize", { protocolVersion: "2025-03-26" });
    const list = await (await request("tools/list", {})).json();
    if (!list.result.tools.some(tool => tool.name === "generate_image")) throw new Error("Image tool missing");
    const call = await request("tools/call", { name: "generate_image", arguments: { prompt: "A red kite" } });
    const { result } = await call.json();
    if (result?.isError || !result?.content[0]?.text.startsWith("Generated images:")) throw new Error("Image generation failed");
  };

  createInterface({ input: process.stdin }).on("line", async (line) => {
    const { id, method, params, result } = JSON.parse(line);
    if (method === "initialize") {
      answer(id, { protocolVersion: 1, agentInfo: { version: "1.1.102" },
        agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true } } });
    } else if (method === "session/new") {
      imageServer = params.mcpServers.find(server => server.name === "pi_studio_images");
      appendFileSync(`${marker}.mcp`, JSON.stringify(params.mcpServers.map(server =>
        server.type === "http" ? { name: server.name, type: server.type } : server
      )) + "\n");
      if (!existsSync(marker)) send({ id, error: { code: -32000, message: "sign-in required" } });
      else answer(id, { sessionId, configOptions: [option] });
    } else if (method === "session/set_config_option") {
      option.currentValue = params.value;
      answer(id, { configOptions: [option] });
    } else if (method === "session/prompt") {
      const prompt = params.prompt.at(-1).text;
      if (prompt === "Test Qoder session blocked") {
        chunk("agent_message_chunk", "Fixture answer before the block.");
        send({ id, error: {
          code: 500,
          message: "inference.remoteChat.stream failed (406): Session blocked, Please clear context try again",
          data: { requestId: "fixture-private-qoder-blocked-request-id" }
        } });
        return;
      }
      if (prompt === "Test Qoder unknown error") {
        send({ id, error: { code: 500, message: "Unrecognized error: fixture-private-qoder-error" } });
        return;
      }
      pending = { id, prompt, wantsImage: prompt === "帮我生成一张红色风筝的图片" };
      if (permissionMode === "bypass_permissions") {
        if (prompt === "Test Qoder file changes") await editFixtureFiles();
        if (pending.wantsImage) {
          try {
            await callImageTool();
          } catch {
            send({ id: pending.id, error: { code: -32603, message: "Test image bridge failed" } });
            return;
          }
        }
        chunk("agent_thought_chunk", "Fixture thinking");
        chunk("agent_message_chunk", `Qoder (${option.currentValue}, bypass): ${pending.prompt}`);
        answer(pending.id, { stopReason: "end_turn" });
        return;
      }
      send({
        id: "permission",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "tool-1", title: pending.wantsImage ? "Generate image" : "Read fixture.txt" },
          options: [
            { optionId: "yes", kind: "allow_once" },
            { optionId: "no", kind: "reject_once" },
            { optionId: "always", kind: "allow_always" },
          ],
        },
      });
    } else if (id === "permission" && pending) {
      if (pending.wantsImage && (result.outcome.optionId === "yes" || result.outcome.optionId === "always")) {
        try {
          await callImageTool();
        } catch {
          send({ id: pending.id, error: { code: -32603, message: "Test image bridge failed" } });
          return;
        }
      }
      chunk("agent_thought_chunk", "Fixture thinking");
      chunk("agent_message_chunk", `Qoder (${option.currentValue}, ${result.outcome.optionId}): ${pending.prompt}`);
      answer(pending.id, { stopReason: "end_turn" });
    }
  });
}
