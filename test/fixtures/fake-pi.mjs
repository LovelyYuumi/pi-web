#!/usr/bin/env node
/**
 * Faithful Pi 1.10.0 RPC fake subprocess for deterministic automated testing.
 * Implements strict LF-only JSONL framing, Pi v3 session persistence (deferred until
 * first user message, matching Pi 1.10.0), streaming deltas, tool execution events,
 * extension UI dialogs, queue modes, /fast handled disposition, retries, and crash triggers.
 */
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { StringDecoder } from "node:string_decoder";
import { captureCheckBase, captureGitPreSnapshot, captureToolPreSnapshot } from "../../extensions/turn-file-tracker.mjs";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("1.12.0\n");
  process.exit(0);
}

const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const agentDir = getArg("--agent-dir") || process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const emptyCatalog = fs.existsSync(path.join(agentDir, '.fake-no-models'));
const fakeAuthPath = path.join(agentDir, ".fake-auth.json");

function readFakeAuth() {
  if (emptyCatalog) return {};
  const base = {
    "fake-anthropic": { status: "ready", authType: "oauth" },
    "fake-openai": { status: "ready", authType: "api_key" }
  };
  try {
    if (fs.existsSync(fakeAuthPath)) {
      return { ...base, ...JSON.parse(fs.readFileSync(fakeAuthPath, "utf8")) };
    }
  } catch {}
  return base;
}

function writeFakeAuth(map) {
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(fakeAuthPath, JSON.stringify(map, null, 2), "utf8");
}

const authIdx = args.indexOf("auth");
if (authIdx !== -1) {
  const sub = args[authIdx + 1];
  const map = readFakeAuth();
  if (sub === "check") {
    const prov = getArg("--provider") || "openai";
    const rec = map[prov];
    if (rec && rec.status === "ready") {
      process.stdout.write(JSON.stringify({ status: "ready", provider: prov, authType: rec.authType || "api_key" }) + "\n");
      process.exit(0);
    }
    process.stdout.write(JSON.stringify({ status: "not_ready", provider: prov, reason: "credentials_not_configured" }) + "\n");
    process.exit(1);
  }
  if (sub === "print-api-key") {
    const prov = getArg("--provider") || "";
    const rec = map[prov];
    if (rec && rec.status === "ready" && rec.apiKey) {
      process.stdout.write(String(rec.apiKey) + "\n");
      process.exit(0);
    }
    if (rec && rec.status === "ready" && rec.authType === "api_key") {
      process.stdout.write(`fake-key-${prov}\n`);
      process.exit(0);
    }
    process.exit(1);
  }
  if (sub === "print-bearer-token") {
    const prov = getArg("--provider") || "";
    const rec = map[prov];
    if (rec && rec.status === "ready" && rec.authType === "oauth") {
      const payload = Buffer.from(
        JSON.stringify({
          sub: `user-${prov}`,
          "https://api.openai.com/auth": { chatgpt_account_id: rec.accountId || "acct-fake-123" }
        })
      ).toString("base64url");
      process.stdout.write(`hdr.${payload}.sig\n`);
      process.exit(0);
    }
    process.exit(1);
  }
  if (sub === "logout") {
    const prov = args[authIdx + 2] || "openai";
    map[prov] = { status: "not_ready", reason: "credentials_not_configured" };
    writeFakeAuth(map);
    process.stdout.write(`Removed stored credentials for ${prov}.\n`);
    process.exit(0);
  }
  if (sub === "login") {
    const prov = args[authIdx + 2] || "";
    if (prov === "__probe_providers__") {
      process.stderr.write(`Unknown provider "${prov}".\nProviders: fake-anthropic, fake-openai, openai, openai-codex, google-ai-ultra, anthropic, google, deepseek, openrouter, radius, google-vertex, huggingface, kimi-coding, xai, meta\n`);
      process.exit(1);
    }
    if (args.includes("--api-key")) {
      process.stdout.write(`Enter ${prov} API key: `);
      process.stdin.setEncoding("utf8");
      process.stdin.once("data", (chunk) => {
        const val = String(chunk || "").trim();
        if (!val) process.exit(1);
        map[prov] = { status: "ready", authType: "api_key" };
        writeFakeAuth(map);
        process.stdout.write(`\nSaved API key for ${prov}.\n`);
        process.exit(0);
      });
    } else {
      process.stdout.write(`Open this URL to sign in:\n  https://auth.example.invalid/oauth/${prov}\nPaste redirect URL or code: `);
      process.stdin.setEncoding("utf8");
      process.stdin.once("data", () => {
        map[prov] = { status: "ready", authType: "oauth" };
        writeFakeAuth(map);
        process.stdout.write(`\nSigned in to ${prov}.\n`);
        process.exit(0);
      });
    }
  }
} else if (args.includes("update") && args.includes("--models")) {
  process.stdout.write("Model catalogs refreshed.\n");
  process.exit(0);
} else if (process.env.FAKE_PI_ALLOW_TUI === "1" && !args.includes("--mode")) {
  process.stdout.write(`Fake Pi TUI ready (${args.join(" ")})\r\n`);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    if (String(chunk).includes("exit-tui")) {
      process.exit(0);
    }
    process.stdout.write(String(chunk));
  });
  await new Promise(() => {});
} else {
  if (getArg("--mode") !== "rpc") {
    process.stderr.write("fake-pi: only --version, auth, update --models, and --mode rpc are supported\n");
    process.exit(1);
  }
}

const cwd = process.cwd();
const sessionArg = getArg("--session");
const encodedCwd = `--${path.resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const sessionDir =
  getArg("--session-dir") || process.env.PI_CODING_AGENT_SESSION_DIR || path.join(agentDir, "sessions", encodedCwd);

const models = [
  {
    id: "fake-sonnet",
    name: "Fake Sonnet",
    api: "anthropic-messages",
    provider: "fake-anthropic",
    baseUrl: "https://internal.secret.invalid",
    apiKey: "sk-ant-should-never-leak",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 200000,
    maxTokens: 16384,
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
  },
  {
    id: "fake-fast",
    name: "Fake Fast",
    api: "openai-completions",
    provider: "fake-openai",
    baseUrl: "https://internal.openai.invalid",
    reasoning: false,
    input: ["text"],
    contextWindow: 128000,
    maxTokens: 8192,
    cost: { input: 0.5, output: 1.5, cacheRead: 0, cacheWrite: 0 }
  }
];

try {
  const modelsJsonPath = path.join(agentDir, "models.json");
  if (fs.existsSync(modelsJsonPath)) {
    const cfg = JSON.parse(fs.readFileSync(modelsJsonPath, "utf8"));
    if (cfg && cfg.providers && typeof cfg.providers === "object") {
      for (const [provId, provCfg] of Object.entries(cfg.providers)) {
        if (!provCfg || typeof provCfg !== "object") continue;
        if (provCfg.modelOverrides && typeof provCfg.modelOverrides === "object") {
          for (const [overrideId, overrideFields] of Object.entries(provCfg.modelOverrides)) {
            if (!overrideFields || typeof overrideFields !== "object") continue;
            const target = models.find((x) => x.provider === provId && x.id === overrideId);
            if (target) {
              if (typeof overrideFields.name === "string" && overrideFields.name.trim()) {
                target.name = overrideFields.name.trim();
              }
              if (typeof overrideFields.contextWindow === "number") {
                target.contextWindow = overrideFields.contextWindow;
              }
              if (typeof overrideFields.maxTokens === "number") {
                target.maxTokens = overrideFields.maxTokens;
              }
            }
          }
        }
        if (!Array.isArray(provCfg.models)) continue;
        for (const m of provCfg.models) {
          if (!m || !m.id) continue;
          const existing = models.find((x) => x.provider === provId && x.id === m.id);
          if (existing) {
            if (typeof m.contextWindow === "number") existing.contextWindow = m.contextWindow;
            if (typeof m.maxTokens === "number") existing.maxTokens = m.maxTokens;
            if (m.name) existing.name = m.name;
          } else {
            models.push({
              id: m.id,
              name: m.name || m.id,
              api: m.api || provCfg.api || "openai-completions",
              provider: provId,
              baseUrl: provCfg.baseUrl,
              apiKey: provCfg.apiKey,
              reasoning: Boolean(m.reasoning),
              input: Array.isArray(m.input) ? m.input : ["text"],
              contextWindow: m.contextWindow || 128000,
              maxTokens: m.maxTokens || 16384
            });
          }
        }
      }
    }
  }
} catch {}

let currentModel = models[0];
let thinkingLevel = "medium";
let steeringMode = "one-at-a-time";
let followUpMode = "one-at-a-time";
let autoCompactionEnabled = true;
let autoRetryEnabled = true;
let sessionId = crypto.randomUUID();
let sessionFile = undefined;
let sessionName = undefined;
let messages = [];
let leafId = null;
let persisted = false;
let isStreaming = false;
let isCompacting = false;
let fastMode = false;
let activeAbort = null;
let activeLoopPromise = null;
let activeCompactionPromise = null;
const steeringQueue = [];
const followUpQueue = [];
const getQueue = () => ({ steering: steeringQueue.map(({ message }) => message), followUp: [...followUpQueue] });
const pendingUi = new Map();

function loadExistingSession(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n").filter((l) => l.trim());
  const loadedMessages = [];
  for (const line of lines) {
    const entry = JSON.parse(line);
    if (entry.type === "session") {
      sessionId = entry.id;
    } else if (entry.type === "session_info") {
      sessionName = entry.name || undefined;
    } else if (entry.type === "model_change") {
      const m = models.find((x) => x.provider === entry.provider && x.id === entry.modelId);
      if (m) currentModel = m;
    } else if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
    } else if (entry.type === "message") {
      loadedMessages.push(entry.message);
      leafId = entry.id;
    }
  }
  messages = loadedMessages;
  sessionFile = filePath;
  persisted = true;
}

if (sessionArg && fs.existsSync(sessionArg)) {
  loadExistingSession(sessionArg);
}

function ensureSessionFile() {
  if (persisted && sessionFile) return;
  fs.mkdirSync(sessionDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  sessionFile = sessionFile || path.join(sessionDir, `${ts}_${sessionId}.jsonl`);
  const nowIso = new Date().toISOString();
  const header = {
    type: "session",
    version: 3,
    id: sessionId,
    timestamp: nowIso,
    cwd
  };
  let initialLines = `${JSON.stringify(header)}\n`;
  const scopeProjectId =
    typeof process.env.PI_STUDIO_PROJECT_ID === "string"
      ? process.env.PI_STUDIO_PROJECT_ID.trim()
      : "";
  if (scopeProjectId) {
    const scopeId = crypto.randomUUID().slice(0, 8);
    leafId = scopeId;
    const scopeEntry = {
      type: "custom",
      customType: "pi-studio:project",
      id: scopeId,
      parentId: null,
      timestamp: nowIso,
      data: { projectId: scopeProjectId }
    };
    initialLines += `${JSON.stringify(scopeEntry)}\n`;
  }
  fs.writeFileSync(sessionFile, initialLines, "utf8");
  persisted = true;
}

function appendSessionEntry(entry) {
  ensureSessionFile();
  const id = crypto.randomUUID().slice(0, 8);
  const full = {
    ...entry,
    id,
    parentId: leafId,
    timestamp: new Date().toISOString()
  };
  leafId = id;
  fs.appendFileSync(sessionFile, `${JSON.stringify(full)}\n`, "utf8");
  return id;
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function delay(ms, signal) {
  if (!signal) {
    return new Promise((r) => setTimeout(r, ms));
  }
  if (signal.aborted) {
    return Promise.reject(new Error("ABORTED"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("ABORTED"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function askUi(request) {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    let timer;
    if (request.timeout) {
      timer = setTimeout(() => {
        pendingUi.delete(id);
        resolve({ cancelled: true });
      }, request.timeout);
    }
    pendingUi.set(id, (resp) => {
      if (timer) clearTimeout(timer);
      resolve(resp);
    });
    out({ type: "extension_ui_request", id, ...request });
  });
}

async function runAgentLoop(initialUserText, images) {
  isStreaming = true;
  const controller = new AbortController();
  activeAbort = controller;

  let currentText = initialUserText;
  let currentImages = images;

  try {
    while (currentText !== null) {
      const userMsg = {
        role: "user",
        content: currentImages?.length
          ? [
              { type: "text", text: currentText },
              {
                type: "text",
                text: "[Image: original 3292x2146, displayed at 2000x1304. Multiply coordinates by 1.65 to map to original image.]"
              },
              ...currentImages
            ]
          : currentText,
        timestamp: Date.now()
      };
      messages.push(userMsg);
      appendSessionEntry({ type: "message", message: userMsg });

      out({ type: "agent_start" });
      out({ type: "turn_start" });
      out({ type: "message_start", message: userMsg });
      out({ type: "message_end", message: userMsg });

      if (currentText.includes("[CRASH]")) {
        // The test confirms only after receiving the prompt acknowledgement; child exit can precede stdout delivery.
        const response = await askUi({ method: "confirm", title: "Crash fixture" });
        if (response.confirmed) {
          process.stderr.write("fake-pi simulated fatal crash\n");
          process.exit(42);
        }
      }

      if (currentText.includes("[RETRY_ONCE]")) {
        const errMsg = {
          role: "assistant",
          content: [],
          api: currentModel.api,
          provider: currentModel.provider,
          model: currentModel.id,
          usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "error",
          errorMessage: "529 overloaded",
          timestamp: Date.now()
        };
        out({ type: "message_start", message: { ...errMsg, content: [], stopReason: "pending" } });
        out({ type: "message_end", message: errMsg });
        out({ type: "turn_end", message: errMsg, toolResults: [] });
        out({ type: "agent_end", messages: [userMsg, errMsg], willRetry: true });
        out({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 40, errorMessage: "529 overloaded" });
        await delay(40);
        out({ type: "auto_retry_end", success: true, attempt: 1 });
        out({ type: "agent_start" });
        out({ type: "turn_start" });
      }

      const content = [];
      const pendingAssistant = {
        role: "assistant",
        content: [],
        api: currentModel.api,
        provider: currentModel.provider,
        model: currentModel.id,
        usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "pending",
        timestamp: Date.now()
      };
      out({ type: "message_start", message: pendingAssistant });

      let blockIdx = 0;

      if (currentText.includes("[THINK]")) {
        const thinkingText = "Checking project structure before answering.";
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "thinking_start", contentIndex: blockIdx } });
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "thinking_delta", contentIndex: blockIdx, delta: "Checking project structure " } });
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "thinking_delta", contentIndex: blockIdx, delta: "before answering." } });
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "thinking_end", contentIndex: blockIdx, content: thinkingText } });
        content.push({ type: "thinking", thinking: thinkingText });
        blockIdx++;
      }

      let toolResults = [];
      const customOps = [];
      const markerRe = /\[(WRITE:relPath=([^\]]+?):b64=([^\]]+)|EDIT:relPath=([^\]]+?):find=([^\]:]+):replace=([^\]]+)|BASH_RUN:b64=([^\]]+)|BASH_APPEND:relPath=([^\]]+?):b64=([^\]]+)|BASH_READONLY)\]/g;
      let match;
      while ((match = markerRe.exec(currentText)) !== null) {
        if (match[2] && match[3] !== undefined) {
          customOps.push({ kind: "write", relPath: match[2], content: Buffer.from(match[3], "base64").toString("utf8") });
        } else if (match[4] && match[5] !== undefined && match[6] !== undefined) {
          customOps.push({
            kind: "edit",
            relPath: match[4],
            find: Buffer.from(match[5], "base64").toString("utf8"),
            replace: Buffer.from(match[6], "base64").toString("utf8")
          });
        } else if (match[7]) {
          customOps.push({ kind: "bash", command: Buffer.from(match[7], "base64").toString("utf8") });
        } else if (match[8] && match[9] !== undefined) {
          customOps.push({
            kind: "bash",
            command: `append ${match[8]}`,
            appendRelPath: match[8],
            appendContent: Buffer.from(match[9], "base64").toString("utf8")
          });
        } else if (match[1] === "BASH_READONLY") {
          customOps.push({ kind: "bash", command: "echo readonly-ok" });
        }
      }

      if (customOps.length > 0) {
        const snapDir = process.env.PI_STUDIO_TURN_SNAPSHOT_DIR;
        const rawEpoch = Number(process.env.PI_STUDIO_RUN_EPOCH);
        const runEpoch = Number.isFinite(rawEpoch) ? rawEpoch : undefined;
        let authorizedRoots = [cwd];
        try {
          if (process.env.PI_STUDIO_AUTHORIZED_ROOTS) {
            const parsed = JSON.parse(process.env.PI_STUDIO_AUTHORIZED_ROOTS);
            if (Array.isArray(parsed) && parsed.length > 0) authorizedRoots = parsed;
          }
        } catch {}
        let gitCaptured = false;

        for (const op of customOps) {
          const toolCallId = `call_${crypto.randomUUID().slice(0, 8)}`;
          const toolName = op.kind;
          const toolArgs = op.kind === "write"
            ? { path: op.relPath, content: op.content }
            : op.kind === "edit"
              ? { path: op.relPath, oldText: op.find, newText: op.replace }
              : { command: op.command };

          out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_start", contentIndex: blockIdx, id: toolCallId, toolName } });
          out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_delta", contentIndex: blockIdx, delta: JSON.stringify(toolArgs) } });
          const toolCallObj = { type: "toolCall", id: toolCallId, name: toolName, arguments: toolArgs };
          out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_end", contentIndex: blockIdx, toolCall: toolCallObj } });
          content.push(toolCallObj);

          const assistantWithTool = { ...pendingAssistant, content: [...content], stopReason: "toolUse" };
          messages.push(assistantWithTool);
          appendSessionEntry({ type: "message", message: assistantWithTool });
          out({ type: "message_end", message: assistantWithTool });

          out({ type: "tool_execution_start", toolCallId, toolName, args: toolArgs });

          let resultText = "ok";
          let details = {};
          let isError = false;
          if (op.kind === "write") {
            captureToolPreSnapshot({ snapDir, toolCallId, toolName: "write", rawPath: op.relPath, cwd, authorizedRoots, runEpoch });
            const abs = path.resolve(cwd, op.relPath);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, op.content, "utf8");
            resultText = `Wrote ${op.relPath}`;
          } else if (op.kind === "edit") {
            captureToolPreSnapshot({ snapDir, toolCallId, toolName: "edit", rawPath: op.relPath, cwd, authorizedRoots, runEpoch });
            const abs = path.resolve(cwd, op.relPath);
            const cur = fs.readFileSync(abs, "utf8");
            if (!cur.includes(op.find)) {
              isError = true;
              resultText = `Text not found in ${op.relPath}`;
            } else {
              const offset = cur.indexOf(op.find);
              const firstLine = cur.slice(0, offset).split("\n").length;
              const removedLines = op.find.split("\n").map((line, index) => `-${firstLine + index} ${line}`);
              const addedLines = op.replace.split("\n").map((line, index) => `+${firstLine + index} ${line}`);
              details = { diff: [...removedLines, ...addedLines].join("\n"), firstChangedLine: firstLine };
              fs.writeFileSync(abs, cur.replace(op.find, op.replace), "utf8");
              resultText = `Edited ${op.relPath}`;
            }
          } else if (op.kind === "bash") {
            if (!gitCaptured) {
              gitCaptured = true;
              captureGitPreSnapshot({ snapDir, cwd, authorizedRoots, runEpoch });
            }
            if (op.appendRelPath !== undefined) {
              const abs = path.resolve(cwd, op.appendRelPath);
              fs.mkdirSync(path.dirname(abs), { recursive: true });
              fs.appendFileSync(abs, op.appendContent, "utf8");
              resultText = `Appended ${op.appendRelPath}`;
            } else {
              try {
                resultText = execSync(op.command, { cwd, encoding: "utf8" });
              } catch (err) {
                isError = true;
                resultText = err instanceof Error ? err.message : String(err);
              }
            }
          }

          const toolResultMsg = {
            role: "toolResult",
            toolCallId,
            toolName,
            content: [{ type: "text", text: resultText }],
            isError,
            details,
            timestamp: Date.now()
          };
          messages.push(toolResultMsg);
          appendSessionEntry({ type: "message", message: toolResultMsg });
          toolResults.push(toolResultMsg);

          out({
            type: "tool_execution_end",
            toolCallId,
            toolName,
            args: toolArgs,
            result: { content: [{ type: "text", text: resultText }], details },
            isError,
            durationMs: 12
          });

          out({ type: "turn_end", message: { ...assistantWithTool }, toolResults: [...toolResults] });
          out({ type: "turn_start" });
          content.length = 0;
          toolResults = [];
          blockIdx = 0;
          out({ type: "message_start", message: { ...pendingAssistant, content: [], stopReason: "pending" } });
        }
      } else if (currentText.includes("[ASK_QUESTION]")) {
        const {
          ASK_QUESTION_PROTOCOL_PREFIX,
          formatAskQuestionResult,
          parseAskQuestionResponseValue
        } = await import("../../extensions/ask-question.mjs");
        const payload = {
          title: "确认发布方案",
          questions: [
            {
              id: "mode",
              header: "发布策略",
              question: "选择本次升级方式",
              multiSelect: false,
              allowCustom: true,
              options: [
                { label: "托管官方版 v1.8.0", description: "不依赖内网 npm 镜像", recommended: true },
                { label: "仅检查配置" }
              ]
            },
            {
              id: "targets",
              header: "目标系统",
              question: "包含哪些平台？",
              multiSelect: true,
              allowCustom: true,
              options: [
                { label: "macOS" },
                { label: "Windows" },
                { label: "Linux" }
              ]
            }
          ]
        };
        const toolCallId = `call_${crypto.randomUUID().slice(0, 6)}`;
        const toolName = "ask_question";
        const toolArgs = payload;

        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_start", contentIndex: blockIdx, id: toolCallId, toolName } });
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_delta", contentIndex: blockIdx, delta: JSON.stringify(toolArgs) } });
        const toolCallObj = { type: "toolCall", id: toolCallId, name: toolName, arguments: toolArgs };
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_end", contentIndex: blockIdx, toolCall: toolCallObj } });
        content.push(toolCallObj);

        const assistantWithTool = { ...pendingAssistant, content: [...content], stopReason: "toolUse" };
        messages.push(assistantWithTool);
        appendSessionEntry({ type: "message", message: assistantWithTool });
        out({ type: "message_end", message: assistantWithTool });

        out({ type: "tool_execution_start", toolCallId, toolName, args: toolArgs });
        const resp = await askUi({
          method: "input",
          title: payload.title,
          placeholder: `${ASK_QUESTION_PROTOCOL_PREFIX}${JSON.stringify(payload)}`,
          timeout: 30000
        });
        const cancelled = Boolean(resp.cancelled || typeof resp.value !== "string");
        const parsed = !cancelled ? parseAskQuestionResponseValue(payload.questions, resp.value) : null;
        const answers = parsed ? parsed.answers : [];
        const details = { askQuestion: { ...payload, answers, cancelled: !parsed } };
        const resultText = formatAskQuestionResult(payload, answers, !parsed);

        const toolResultMsg = {
          role: "toolResult",
          toolCallId,
          toolName,
          content: [{ type: "text", text: resultText }],
          details,
          isError: false,
          timestamp: Date.now()
        };
        messages.push(toolResultMsg);
        appendSessionEntry({ type: "message", message: toolResultMsg });
        toolResults.push(toolResultMsg);

        out({
          type: "tool_execution_end",
          toolCallId,
          toolName,
          args: toolArgs,
          result: { content: [{ type: "text", text: resultText }], details },
          isError: false,
          durationMs: 18
        });
        out({ type: "turn_end", message: { ...assistantWithTool }, toolResults: [...toolResults] });
        out({ type: "turn_start" });
        content.length = 0;
        toolResults = [];
        blockIdx = 0;
        out({ type: "message_start", message: { ...pendingAssistant, content: [], stopReason: "pending" } });
      } else if (currentText.includes("[TEST_FAIL]") || currentText.includes("[TOOL]") || currentText.includes("[LONG_TOOL]") || currentText.includes("[CONFIRM]") || currentText.includes("[SELECT]") || currentText.includes("[INPUT]") || currentText.includes("[EDITOR]") || currentText.includes("[UNKNOWN_UI]")) {
        const toolCallId = `call_${crypto.randomUUID().slice(0, 6)}`;
        const failedCheck = currentText.includes("[TEST_FAIL]");
        const toolName = failedCheck || currentText.includes("[LONG_TOOL]") ? "bash" : "read";
        const toolArgs = toolName === "bash" ? { command: failedCheck ? "vitest run composer-drafts.test.ts" : "seq 1 5000" } : { path: "README.md" };

        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_start", contentIndex: blockIdx, id: toolCallId, toolName } });
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_delta", contentIndex: blockIdx, delta: JSON.stringify(toolArgs) } });
        const toolCallObj = { type: "toolCall", id: toolCallId, name: toolName, arguments: toolArgs };
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "toolcall_end", contentIndex: blockIdx, toolCall: toolCallObj } });
        content.push(toolCallObj);

        const assistantWithTool = { ...pendingAssistant, content: [...content], stopReason: "toolUse" };
        messages.push(assistantWithTool);
        appendSessionEntry({ type: "message", message: assistantWithTool });
        out({ type: "message_end", message: assistantWithTool });

        out({ type: "tool_execution_start", toolCallId, toolName, args: toolArgs });

        if (currentText.includes("[CONFIRM]")) {
          const resp = await askUi({ method: "confirm", title: "确认写入", message: "是否允许修改目标文件？", timeout: 10000 });
          out({ type: "extension_ui_request", id: crypto.randomUUID(), method: "notify", message: resp.confirmed ? "用户已确认" : "用户已拒绝", notifyType: resp.confirmed ? "info" : "warning" });
        }
        if (currentText.includes("[SELECT]")) {
          const resp = await askUi({ method: "select", title: "选择策略", options: ["方案 A", "方案 B"], timeout: 10000 });
          out({ type: "extension_ui_request", id: crypto.randomUUID(), method: "notify", message: `选择了：${resp.value ?? "取消"}`, notifyType: "info" });
        }
        if (currentText.includes("[INPUT]")) {
          const resp = await askUi({ method: "input", title: "输入标签", placeholder: "v1.0.0", timeout: 10000 });
          out({ type: "extension_ui_request", id: crypto.randomUUID(), method: "notify", message: `输入了：${resp.value ?? "取消"}`, notifyType: "info" });
        }
        if (currentText.includes("[EDITOR]")) {
          const resp = await askUi({ method: "editor", title: "编辑摘要", prefill: "初始内容" });
          out({ type: "extension_ui_request", id: crypto.randomUUID(), method: "notify", message: `编辑结果：${resp.value ?? "取消"}`, notifyType: "info" });
        }
        if (currentText.includes("[UNKNOWN_UI]")) {
          await askUi({ method: "custom_tui_modal", title: "Unsupported", timeout: 2000 });
        }

        await delay(currentText.includes("[SLOW]") ? 300 : 25, controller.signal);
        if (controller.signal.aborted) throw new Error("ABORTED");

        if (failedCheck) await captureCheckBase(process.env.PI_STUDIO_TURN_SNAPSHOT_DIR,cwd,Number(process.env.PI_STUDIO_RUN_EPOCH),toolCallId,toolArgs.command);
        const resultText = failedCheck
          ? "FAIL composer-drafts.test.ts > restore text\nTests  1 failed | 7 passed (8)"
          : currentText.includes("[LONG_TOOL]")
          ? Array.from({ length: 12000 }, (_, i) => `line-${i}: payload-data-for-testing-chunking-and-scroll-discipline`).join("\n")
          : `Read README.md in ${path.basename(cwd)} ok`;

        out({
          type: "tool_execution_update",
          toolCallId,
          toolName,
          args: toolArgs,
          partialResult: { content: [{ type: "text", text: resultText.slice(0, 120) }], details: {} }
        });

        const toolResultMsg = {
          role: "toolResult",
          toolCallId,
          toolName,
          content: [{ type: "text", text: resultText }],
          isError: failedCheck,
          ...(failedCheck ? {details:{exitCode:1}} : {}),
          timestamp: Date.now()
        };
        messages.push(toolResultMsg);
        appendSessionEntry({ type: "message", message: toolResultMsg });
        toolResults.push(toolResultMsg);

        out({
          type: "tool_execution_end",
          toolCallId,
          toolName,
          result: { content: [{ type: "text", text: resultText }], details: failedCheck ? {exitCode:1} : {} },
          isError: failedCheck,
          durationMs: 25
        });

        const toolTurnEnd = { ...assistantWithTool };
        out({ type: "turn_end", message: toolTurnEnd, toolResults });

        // Follow-up assistant turn
        out({ type: "turn_start" });
        content.length = 0;
        blockIdx = 0;
        out({ type: "message_start", message: { ...pendingAssistant, content: [], stopReason: "pending" } });
      }

      let finalReply = `已处理：${currentText}（项目：${path.basename(cwd)}，模型：${currentModel.id}${fastMode ? "，fast=on" : ""}）`;
      if (currentText.includes("[U2028]")) {
        finalReply += "\u2028第二行内容\u2029第三行内容";
      }
      if (currentText.includes("[XSS]")) {
        finalReply += `\n\n<script>window.__xss=1</script>\n<img src=x onerror="alert(1)">\n[bad](javascript:alert(1))`;
      }
      if (currentText.includes("[RICH_MD]")) {
        finalReply = [
          "## 架构评审摘要",
          "",
          "已完成 AST Markdown、`lowlight` 语法高亮、快捷键与双模式工作台终端的集成检查。",
          "",
          "### 模块检查",
          "",
          "| 模块 | 状态 | 说明 |",
          "| --- | --- | --- |",
          "| Markdown 渲染 | 已通过 | 表格、代码块、Callout 与任务列表均可正常排版 |",
          "| 工作台终端 | 已通过 | 支持会话双向同步与独立 PTY 拖出悬浮 |",
          "| 快捷键 | 已通过 | `⌘B` / `⌥⌘B` / `⌘/` 均已接入作用域防抖 |",
          "",
          "```ts",
          "export function greet(name: string): string {",
          "  const label = name.trim() || \"Pi Studio\";",
          "  return `Hello, ${label}!`;",
          "}",
          "```",
          "",
          "```markdown",
          "# 嵌套预览示例",
          "",
          "这段内容用于测试 fenced **markdown** 代码块的 `预览排版 / 源码` 切换能力。",
          "",
          "- 条目一：支持实时排版预览",
          "- 条目二：支持一键切回源码视图",
          "```",
          "",
          "> [!TIP]",
          "> 使用 ⌘/ 查看全部快捷键。",
          "",
          "- [x] 已完成语法高亮与安全校验",
          "- [ ] 待验证右侧导览条跳转不回弹",
          "",
          "1. 段落一：用于拉长对话内容高度，确保滚动容器产生明显纵向溢出。",
          "2. 段落二：验证轻色模式下用户气泡边框与对比度清晰可读。",
          "3. 段落三：验证顶部面包屑展示人类可读标题而非机器会话 ID。",
          "4. 段落四：验证工作台去卡片嵌套与单行边界提示展示正常。",
          "5. 段落五：验证上下文用量环非零时呈现清晰主题色描边。",
          "6. 段落六：验证侧边导览条点击首条提问后平滑滚动到位。",
          "7. 段落七：验证滚动结束后不会因为近底监听重新回弹到底部。",
          "8. 段落八：验证长内容与多轮消息共存时的阅读边距（gutter >= 24px）。",
          "9. 段落九：验证深色主题下表格边框、代码块背景与文字对比度均衡。",
          "10. 段落十：全部长文测试锚点收尾。"
        ].join("\n");
      }

      if (currentText.includes("[CACHE_HIT]")) {
        Object.assign(pendingAssistant.usage,{ input:10, cacheRead:80, cacheWrite:10 });
      }
      if (currentText.includes("[TPS]")) {
        pendingAssistant.usage = {
          input: 240,
          output: 120,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 30,
          totalTokens: 360,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        };
        await delay(40, controller.signal);
      }

      const chunks = currentText.includes("[SLOW]")
        ? Array.from({ length: 12 }, (_, i) => `分段${i + 1} `)
        : currentText.includes("[TPS]")
          ? ["第一段输出 ", "第二段输出 ", "第三段输出"]
          : [finalReply.slice(0, Math.ceil(finalReply.length / 2)), finalReply.slice(Math.ceil(finalReply.length / 2))];

      out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "text_start", contentIndex: blockIdx } });
      for (const delta of chunks) {
        if (controller.signal.aborted) throw new Error("ABORTED");
        out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "text_delta", contentIndex: blockIdx, delta } });
        if (currentText.includes("[SLOW]")) await delay(120, controller.signal);
        else if (currentText.includes("[TPS]")) await delay(40, controller.signal);
      }
      const assembled = chunks.join("");
      out({ type: "message_update", usage: pendingAssistant.usage, assistantMessageEvent: { type: "text_end", contentIndex: blockIdx, content: assembled } });
      content.push({ type: "text", text: assembled });

      const finalMsg = {
        ...pendingAssistant,
        content,
        stopReason: "stop",
        timestamp: Date.now()
      };
      messages.push(finalMsg);
      appendSessionEntry({ type: "message", message: finalMsg });
      out({ type: "message_end", message: finalMsg });
      out({ type: "turn_end", message: finalMsg, toolResults: [] });
      out({ type: "agent_end", messages: [finalMsg], willRetry: false });

      if (steeringQueue.length > 0) {
        const steering = steeringQueue.shift();
        currentText = steering.message;
        currentImages = steering.images;
        out({ type: "queue_update", ...getQueue() });
      } else if (followUpQueue.length > 0) {
        currentText = followUpQueue.shift();
        currentImages = undefined;
        out({ type: "queue_update", ...getQueue() });
      } else {
        currentText = null;
      }
    }

    isStreaming = false;
    activeAbort = null;
    activeLoopPromise = null;
    out({ type: "agent_settled", aborted: false });
  } catch (err) {
    isStreaming = false;
    activeAbort = null;
    activeLoopPromise = null;
    const abortedMsg = {
      role: "assistant",
      content: [{ type: "text", text: "" }],
      api: currentModel.api,
      provider: currentModel.provider,
      model: currentModel.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "aborted",
      timestamp: Date.now()
    };
    out({ type: "message_end", message: abortedMsg });
    out({ type: "turn_end", message: abortedMsg, toolResults: [] });
    out({ type: "agent_end", messages: [abortedMsg], willRetry: false });
    out({ type: "agent_settled", aborted: true });
  }
}

async function handleCommand(cmd) {
  const id = cmd.id;
  const ok = (data) => out(data === undefined ? { id, type: "response", command: cmd.type, success: true } : { id, type: "response", command: cmd.type, success: true, data });
  const fail = (error) => out({ id, type: "response", command: cmd.type, success: false, error });

  switch (cmd.type) {
    case "get_state":
      return ok({
        model: emptyCatalog ? undefined : currentModel,
        thinkingLevel,
        isStreaming,
        isCompacting,
        steeringMode,
        followUpMode,
        sessionFile,
        sessionId,
        sessionName,
        autoCompactionEnabled,
        messageCount: messages.length,
        pendingMessageCount: steeringQueue.length + followUpQueue.length
      });
    case "get_available_models":
      return ok({ models: emptyCatalog ? [] : models });
    case "set_model": {
      const m = models.find((x) => x.provider === cmd.provider && x.id === cmd.modelId);
      if (!m) return fail(`Model not found: ${cmd.provider}/${cmd.modelId}`);
      currentModel = m;
      if (persisted) appendSessionEntry({ type: "model_change", provider: m.provider, modelId: m.id });
      return ok(m);
    }
    case "get_available_thinking_levels":
      return ok({ levels: currentModel.reasoning ? ["off", "minimal", "low", "medium", "high"] : ["off"] });
    case "set_thinking_level":
      thinkingLevel = cmd.level;
      if (persisted) appendSessionEntry({ type: "thinking_level_change", thinkingLevel });
      out({ type: "thinking_level_changed", level: thinkingLevel });
      return ok();
    case "get_commands":
      return ok({
        commands: [
          {
            name: "fast",
            description: "Toggle fast mode",
            source: "extension",
            sourceInfo: { path: "/fake/ext/fast.ts", source: "local", scope: "user", origin: "top-level" }
          },
          {
            name: "grill-me",
            description: "深度需求访谈：逐分支提问与代码调研以厘清方案（配合 ask_question）",
            source: "extension",
            sourceInfo: { path: "/fake/ext/grill-me.mjs", source: "local", scope: "user", origin: "top-level" }
          }
        ]
      });
    case "get_messages":
      return ok({ messages });
    case "get_entries": {
      const entries = sessionFile && fs.existsSync(sessionFile)
        ? fs.readFileSync(sessionFile, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.type !== "session")
        : [];
      return ok({ entries, leafId });
    }
    case "get_session_stats":
      return ok({
        sessionFile,
        sessionId,
        userMessages: messages.filter((m) => m.role === "user").length,
        assistantMessages: messages.filter((m) => m.role === "assistant").length,
        toolCalls: 0,
        toolResults: messages.filter((m) => m.role === "toolResult").length,
        totalMessages: messages.length,
        tokens: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, total: 120 },
        cost: 0.001,
        contextUsage: { tokens: 120, contextWindow: currentModel.contextWindow, percent: 0.1 }
      });
    case "set_session_name": {
      const name = String(cmd.name || "").trim();
      if (!name) return fail("Session name cannot be empty");
      sessionName = name;
      if (persisted) appendSessionEntry({ type: "session_info", name });
      out({ type: "session_info_changed", name });
      return ok();
    }
    case "clone": {
      const clonedId = crypto.randomUUID();
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const targetFile = path.join(sessionDir, `${ts}_${clonedId}.jsonl`);
      fs.mkdirSync(sessionDir, { recursive: true });
      const existingLines =
        sessionFile && fs.existsSync(sessionFile)
          ? fs.readFileSync(sessionFile, "utf8").split("\n").filter((l) => l.trim())
          : [];
      const rewritten = existingLines.map((raw, idx) => {
        if (idx === 0) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.type === "session") {
              return JSON.stringify({ ...parsed, id: clonedId, timestamp: new Date().toISOString() });
            }
          } catch {}
        }
        return raw;
      });
      fs.writeFileSync(targetFile, rewritten.length ? `${rewritten.join("\n")}\n` : "", "utf8");
      sessionId = clonedId;
      sessionFile = targetFile;
      persisted = true;
      return ok({ cancelled: false });
    }
    case "compact": {
      const controller = new AbortController();
      const runCompact = (async () => {
        isCompacting = true;
        activeAbort = controller;
        out({ type: "compaction_start", reason: "manual" });
        const holdGate = path.join(agentDir, ".fake-hold-compaction");
        if (fs.existsSync(holdGate)) {
          const deadline = Date.now() + 15_000;
          while (!controller.signal.aborted && fs.existsSync(holdGate) && Date.now() < deadline) {
            await delay(20);
          }
        } else {
          await delay(20);
        }
        if (activeAbort === controller) activeAbort = null;
        isCompacting = false;
        if (controller.signal.aborted) {
          out({ type: "compaction_end", reason: "manual", aborted: true, willRetry: false });
          return fail("Compaction cancelled");
        }
        const result = {
          summary: "已压缩早期上下文。",
          firstKeptEntryId: leafId || "root",
          tokensBefore: 12000,
          estimatedTokensAfter: 2400
        };
        out({ type: "compaction_end", reason: "manual", result, aborted: false, willRetry: false });
        return ok(result);
      })();
      activeCompactionPromise = runCompact.finally(() => {
        if (activeCompactionPromise === runCompact) activeCompactionPromise = null;
      });
      return await runCompact;
    }
    case "prompt": {
      const msg = String(cmd.message || "");
      if (isCompacting) {
        return fail("Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.");
      }
      if (msg.includes("[COMPACT_BEFORE_ACK]")) {
        isCompacting = true;
        const controller = new AbortController();
        activeAbort = controller;
        out({ type: "compaction_start", reason: "threshold" });
        const deadline = Date.now() + 15_000;
        while (!controller.signal.aborted && fs.existsSync(path.join(agentDir, ".fake-hold-compaction")) && Date.now() < deadline) await delay(20);
        activeAbort = null;
        isCompacting = false;
        const aborted = controller.signal.aborted;
        out({ type: "compaction_end", reason: "threshold", aborted, willRetry: false });
        if (aborted) {
          ok({ disposition: "started" });
          out({ type: "agent_settled", aborted: true });
          return;
        }
      }
      if (msg.includes("[NO_PROMPT_ACK]")) return;
      if (msg.includes("[REJECT_PROMPT]")) return fail("fixture rejected the prompt");
      if (msg === "/fast" || msg.startsWith("/fast ")) {
        fastMode = !fastMode;
        out({
          type: "extension_ui_request",
          id: crypto.randomUUID(),
          method: "notify",
          message: `Fast mode ${fastMode ? "enabled" : "disabled"}`,
          notifyType: "info"
        });
        out({
          type: "extension_ui_request",
          id: crypto.randomUUID(),
          method: "setStatus",
          statusKey: "fast",
          statusText: fastMode ? "Fast: ON" : undefined
        });
        return ok({ disposition: "handled" });
      }
      if (msg === "/grill-me" || msg.startsWith("/grill-me ")) {
        if (isStreaming) {
          followUpQueue.push(msg);
          out({ type: "queue_update", ...getQueue() });
          return ok({ disposition: "handled" });
        }
        ok({ disposition: "handled" });
        activeLoopPromise = runAgentLoop(msg, cmd.images);
        return;
      }
      if (isStreaming) {
        if (!cmd.streamingBehavior) {
          return fail("Agent is streaming; specify streamingBehavior");
        }
        if (cmd.streamingBehavior === "steer") {
          steeringQueue.push({ message: msg, images: cmd.images });
        } else {
          followUpQueue.push(msg);
        }
        out({ type: "queue_update", ...getQueue() });
        return ok({ disposition: "queued" });
      }
      ok({ disposition: "started" });
      activeLoopPromise = runAgentLoop(msg, cmd.images);
      return;
    }
    case "steer":
      steeringQueue.push({ message: String(cmd.message || ""), images: cmd.images });
      out({ type: "queue_update", ...getQueue() });
      return ok({ disposition: "queued" });
    case "follow_up":
      followUpQueue.push(String(cmd.message || ""));
      out({ type: "queue_update", ...getQueue() });
      return ok({ disposition: "queued" });
    case "clear_queue": {
      const res = getQueue();
      steeringQueue.length = 0;
      followUpQueue.length = 0;
      out({ type: "queue_update", steering: [], followUp: [] });
      return ok(res);
    }
    case "abort":
      activeAbort?.abort();
      if (activeCompactionPromise) {
        await activeCompactionPromise;
      }
      if (activeLoopPromise) {
        await activeLoopPromise;
      }
      return ok();
    default:
      return fail(`Unknown command: ${cmd.type}`);
  }
}

const decoder = new StringDecoder("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
  let idx;
  while ((idx = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, idx).replace(/\r$/, "");
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      out({ type: "response", command: "parse", success: false, error: `Failed to parse command: ${e.message}` });
      continue;
    }
    if (parsed.type === "extension_ui_response") {
      const resolver = pendingUi.get(parsed.id);
      if (resolver) {
        pendingUi.delete(parsed.id);
        resolver(parsed);
      }
      continue;
    }
    void handleCommand(parsed);
  }
});

process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
