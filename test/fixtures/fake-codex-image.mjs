import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  const modeFile = process.env.PI_WEB_FAKE_CODEX_IMAGE_MODE_FILE;
  const mode = existsSync(modeFile) ? readFileSync(modeFile, "utf8") : "";
  if (method === "initialize") reply({});
  if (method === "account/read") {
    appendFileSync(`${modeFile}.calls`, "account/read\n");
    if (mode === "recover") writeFileSync(modeFile, "inline");
    if (mode === "recover" || mode === "setup-disconnect") process.exit(1);
    reply({ account: { type: "chatgpt" } });
  }
  if (method === "modelProvider/capabilities/read") reply({ imageGeneration: true });
  if (method === "thread/start") reply({ thread: { id: "image-thread" } });
  if (method !== "turn/start") return;

  appendFileSync(`${modeFile}.calls`, "turn/start\n");
  if (mode === "turn-disconnect") process.exit(1);
  const threadId = params.threadId;
  const turn = mode === "upstream-disconnect" ? {
    id: "image-turn", status: "failed", error: {
      codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: null } },
      message: "fixture-private-upstream-diagnostic"
    }
  } : { id: "image-turn", status: "completed" };
  reply({ turn });
  const emitItem = (item) => send({ method: "item/completed", params: { threadId, turnId: turn.id, item } });
  emitItem({
    type: "imageGeneration", id: "image-item", status: mode === "inline" ? "completed" : "failed",
    result: mode === "inline" ? process.env.PI_WEB_FAKE_CODEX_IMAGE : "", savedPath: null,
    failure: mode === "limit" ? { type: "usageLimitExceeded", limitId: "fixture-internal-id" } : null
  });
  emitItem({ type: "agentMessage", id: "final", phase: "final_answer",
    text: JSON.stringify({ outcome: mode === "blocked" ? "content_blocked" : "finished" }) });
  send({ method: "turn/completed", params: { threadId, turn } });
});
