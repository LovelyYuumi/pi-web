#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { captureGitPreSnapshot, captureToolPreSnapshot } from "../../extensions/turn-file-tracker.mjs";

if (process.argv.includes("--version")) {
  process.stdout.write("1.10.0\n");
  process.exit(0);
}

const cwd = process.cwd();
const sessionId = randomUUID();
const sessionDir = process.argv[process.argv.indexOf("--session-dir") + 1];
const entries = [];
let sessionFile;
let pending;
const captureOptions = {
  cwd,
  snapDir: process.env.PI_STUDIO_TURN_SNAPSHOT_DIR,
  authorizedRoots: JSON.parse(process.env.PI_STUDIO_AUTHORIZED_ROOTS),
  runEpoch: Number(process.env.PI_STUDIO_RUN_EPOCH)
};
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const content = (text) => [{ type: "text", text }];
const leafId = () => entries.at(-1)?.id ?? null;

function append(message) {
  if (!sessionFile) {
    fs.mkdirSync(sessionDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    sessionFile = path.join(sessionDir, `${stamp}_${sessionId}.jsonl`);
    const header = { type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd };
    fs.writeFileSync(sessionFile, `${JSON.stringify(header)}\n`);
  }
  const entry = { type: "message", id: randomUUID().slice(0, 8), parentId: leafId(), timestamp: new Date().toISOString(), message };
  entries.push(entry);
  fs.appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`);
}

function assistant(blocks, stopReason) {
  return { role: "assistant", content: blocks, stopReason, timestamp: Date.now() };
}

function beginTurn(message, { steps, expectedRepoCount }) {
  const user = { role: "user", content: message, timestamp: Date.now() };
  append(user);
  out({ type: "agent_start" });
  out({ type: "turn_start" });
  out({ type: "message_start", message: user });
  out({ type: "message_end", message: user });

  let gitCaptured = false;
  for (const step of steps) {
    const toolCallId = `call_${randomUUID()}`;
    const toolName = step.kind === "edit" ? "edit" : "bash";
    const args = step.kind === "edit"
      ? { path: step.path, oldText: step.before, newText: step.after }
      : { command: step.kind === "git-status" ? "git status --short" : `append ${step.path}` };
    const toolCall = { type: "toolCall", id: toolCallId, name: toolName, arguments: args };
    const call = assistant([toolCall], "toolUse");
    append(call);
    out({ type: "message_start", message: assistant([], "pending") });
    out({ type: "message_end", message: call });
    out({ type: "tool_execution_start", toolCallId, toolName, args });

    let result = "ok";
    if (step.kind === "edit") {
      const capture = captureToolPreSnapshot({ ...captureOptions, toolCallId, toolName, rawPath: step.path });
      if (!capture.recorded) throw new Error(`Missing edit pre-snapshot: ${capture.reason}`);
      const target = path.resolve(cwd, step.path);
      const before = fs.readFileSync(target, "utf8");
      if (before !== step.before) throw new Error(`Unexpected edit baseline: ${step.path}`);
      fs.writeFileSync(target, step.after);
    } else {
      if (!gitCaptured) {
        const capture = captureGitPreSnapshot(captureOptions);
        if (capture.repoCount !== expectedRepoCount) {
          throw new Error(`Expected ${expectedRepoCount} Git baselines, got ${capture.repoCount ?? capture.reason}`);
        }
        gitCaptured = true;
      }
      if (step.kind === "git-status") {
        result = execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8" });
      } else if (step.kind === "shell-append") {
        fs.appendFileSync(path.resolve(cwd, step.path), step.text);
      } else {
        throw new Error(`Unknown tool step: ${step.kind}`);
      }
    }
    const emittedResult = { content: content(result) };
    const toolResult = { role: "toolResult", toolCallId, toolName, ...emittedResult, isError: false, timestamp: Date.now() };
    append(toolResult);
    out({ type: "tool_execution_end", toolCallId, toolName, args, result: emittedResult, isError: false });
    out({ type: "turn_end", message: call, toolResults: [toolResult] });
    out({ type: "turn_start" });
  }

  // Prior tool results reach SessionRuntime before this WS-visible gate. The
  // fixture cannot send agent_end or agent_settled until the test releases it.
  pending = { id: randomUUID(), user };
  out({ type: "extension_ui_request", id: pending.id, method: "confirm", title: "Ready to settle" });
}

function endTurn(aborted) {
  if (!pending) return;
  const { user } = pending;
  const reply = assistant(content("Done"), aborted ? "aborted" : "stop");
  append(reply);
  pending = undefined;
  out({ type: "message_start", message: assistant([], "pending") });
  out({ type: "message_end", message: reply });
  out({ type: "turn_end", message: reply, toolResults: [] });
  out({ type: "agent_end", messages: [user, reply] });
  out({ type: "agent_settled", aborted });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const cmd = JSON.parse(line);
  if (cmd.type === "extension_ui_response") {
    if (pending?.id === cmd.id) endTurn(cmd.confirmed !== true);
    return;
  }
  const respond = (data) => out({ id: cmd.id, type: "response", command: cmd.type, success: true, data });
  switch (cmd.type) {
    case "get_state": return respond({ sessionId, sessionFile, isStreaming: Boolean(pending), messageCount: entries.length });
    case "get_available_models": return respond({ models: [] });
    case "get_available_thinking_levels": return respond({ levels: [] });
    case "get_commands": return respond({ commands: [] });
    case "get_messages": return respond({ messages: entries.map((entry) => entry.message) });
    case "get_entries": return respond({ entries, leafId: leafId() });
    case "get_session_stats": return respond({ sessionId, sessionFile, totalMessages: entries.length });
    case "prompt": {
      const script = JSON.parse(cmd.message);
      respond({ disposition: "started" });
      return beginTurn(cmd.message, script);
    }
    case "abort":
      endTurn(true);
      return respond();
    default:
      return out({ id: cmd.id, type: "response", command: cmd.type, success: false, error: `Unexpected command: ${cmd.type}` });
  }
});
