#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("1.10.0\n");
  process.exit(0);
}
if (!args.includes("--mode") || args[args.indexOf("--mode") + 1] !== "rpc") {
  // This fixture does not implement provider/auth discovery; never hold stdin
  // (and the temporary agent working directory on Windows) open for a CLI probe.
  process.exit(1);
}

const requestedFile = args.includes("--session") ? args[args.indexOf("--session") + 1] : undefined;
const [header, ...entries] = requestedFile && existsSync(requestedFile)
  ? readFileSync(requestedFile, "utf8").trim().split("\n").map(JSON.parse)
  : [];
const sessionId = header?.id ?? randomUUID();
const sessionFile = requestedFile ?? join(args[args.indexOf("--session-dir") + 1], `draft_${sessionId}.jsonl`);
const commands = new Map();
const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const ctx = {
  model: { provider: process.env.TEST_PI_PERMISSION_PROVIDER || "fixture-native", id: "fixture" },
  sessionManager: { getBranch: () => entries },
  ui: {
    setStatus: (statusKey, statusText) => out({ type: "extension_ui_request", method: "setStatus", statusKey, statusText })
  }
};
// Use the extension passed by the daemon so this also tests packaged installs.
const guardFile = args.find((arg) => basename(arg) === "permission-guard.mjs");
if (guardFile) {
  const { default: permissionGuard } = await import(pathToFileURL(resolve(guardFile)).href);
  permissionGuard({
    on: (event, handler) => { if (event === "session_start") handler({}, ctx); },
    registerCommand: (name, command) => commands.set(name, command),
    appendEntry: (customType, data) => entries.push({ type: "custom", id: randomUUID(), customType, data })
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  const cmd = JSON.parse(line);
  const respond = (data) => out({ id: cmd.id, type: "response", command: cmd.type, success: true, data });
  switch (cmd.type) {
    case "get_state": respond({ sessionId, sessionFile, model: ctx.model }); break;
    case "get_available_models": respond({ models: [ctx.model] }); break;
    case "get_commands": respond({ commands: [...commands.keys()].map((name) => ({ name })) }); break;
    case "get_messages": respond({ messages: entries.flatMap((entry) => entry.message ? [entry.message] : []) }); break;
    case "get_entries": respond({ entries, leafId: entries.at(-1)?.id ?? null }); break;
    case "prompt": {
      const [name, ...rest] = cmd.message.trim().slice(1).split(" ");
      const command = commands.get(name);
      if (cmd.message.trim().startsWith("/") && command) {
        await command.handler(rest.join(" "), ctx);
        respond({ disposition: "handled" });
      } else {
        respond({ disposition: "started" });
      }
      break;
    }
    default: respond({});
  }
}
