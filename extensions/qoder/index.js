import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { permissionChoice, QoderAcp, QoderAuthRequired, qoderModels, selectQoderModel, selectQoderThinking } from "./acp.mjs";
import { findQoder, launchQoderLogin, QODER_MARKER, QODER_PROVIDER } from "./cli.mjs";
import { readQoderPermissionMode } from "./settings.mjs";
import { qoderWebMcpServers } from "./web-tools.mjs";

const API = "qoder-acp";
const HISTORY_LIMIT = 64_000;
const DISCONNECTED = "Install Qoder CLI or open Pi Studio → Settings → Third-party agents.";

function availableCommand() {
  const command = findQoder(getAgentDir());
  if (!command) throw new Error(DISCONNECTED);
  return command;
}

function modelCatalog(session, images) {
  return qoderModels(session).map(({ id, name, reasoning }) => ({
    id,
    name,
    provider: QODER_PROVIDER,
    api: API,
    baseUrl: "http://127.0.0.1",
    input: images ? ["text", "image"] : ["text"],
    reasoning: Boolean(reasoning),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // ACP does not provide context limits or prices in its model list.
    contextWindow: 128_000,
    maxTokens: 16_000,
  }));
}

async function discoverModels(command, cwd, signal) {
  const client = new QoderAcp(command, cwd);
  try {
    const { session, images } = await client.openSession(cwd, signal);
    return modelCatalog(session, images);
  } finally {
    client.close();
  }
}

function content(message) {
  return typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
}

function promptFor(messages, images) {
  const messagesToReplay = messages.filter(({ role }) => role === "user" || role === "assistant");
  const current = messagesToReplay.pop();
  if (current?.role !== "user") throw new Error("Qoder requires a user message to start a turn.");

  let prior = "";
  for (const message of messagesToReplay.reverse()) {
    const text = content(message).filter((block) => block.type === "text").map((block) => block.text).join("\n");
    if (!text) continue;
    const entry = JSON.stringify({ role: message.role, text }) + "\n";
    if (prior.length + entry.length > HISTORY_LIMIT) break;
    prior = entry + prior;
  }
  const prompt = prior ? [{
    type: "text",
    text: "Earlier Pi messages (context only, in order). Respond to the current request after this history.\n" + prior,
  }] : [];
  for (const block of content(current)) {
    if (block.type === "text") prompt.push({ type: "text", text: block.text });
    if (block.type === "image") {
      if (!images) throw new Error("This Qoder CLI does not accept images over ACP.");
      prompt.push({ type: "image", data: block.data, mimeType: block.mimeType });
    }
  }
  return prompt;
}

function runCompletion(model, context, options, extensionContext, events) {
  const stream = createAssistantMessageEventStream();
  const output = {
    role: "assistant",
    content: [],
    api: API,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
  const controller = new AbortController();
  const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  let sessionId;
  let client;
  const fileCalls = new Map();
  const cwd = extensionContext?.cwd ?? process.cwd();

  const trackFileCall = (update) => {
    if (!process.env.PI_STUDIO_TURN_SNAPSHOT_DIR || typeof update?.toolCallId !== "string") return;
    const id = update.toolCallId;
    if (update.status === "completed" || update.status === "failed") {
      const call = fileCalls.get(id);
      fileCalls.delete(id);
      if (call) events.emit("pi-studio:acp-file-call", { ...call, status: update.status });
      return;
    }
    if (fileCalls.has(id) || fileCalls.size >= 200) return;
    const name = update._meta?.qoder?.toolName;
    if (name !== "Write" && name !== "Edit" && name !== "MultiEdit") return;
    const rawPath = update.rawInput?.file_path ?? update.rawInput?.path ??
      (update.locations?.length === 1 ? update.locations[0]?.path : undefined);
    if (typeof rawPath !== "string" || !rawPath || rawPath.length > 32768) return;
    // Identity is local to this ACP prompt, even when a later prompt reuses a tool ID.
    const call = { key: {}, toolName: name === "Write" ? "write" : "edit", rawPath, cwd };
    fileCalls.set(id, call);
    events.emit("pi-studio:acp-file-call", { ...call, status: "pending" });
  };

  const endBlock = () => {
    const contentIndex = output.content.length - 1;
    const block = output.content[contentIndex];
    if (block) stream.push({ type: `${block.type}_end`, contentIndex, content: block[block.type], partial: output });
  };

  const update = (event) => {
    if (signal.aborted || !sessionId || event?.sessionId !== sessionId) return;
    const kind = event.update?.sessionUpdate;
    if (kind === "tool_call" || kind === "tool_call_update") {
      trackFileCall(event.update);
      return;
    }
    const type = kind === "agent_message_chunk" ? "text"
      : kind === "agent_thought_chunk" ? "thinking" : undefined;
    const delta = event.update?.content;
    if (!type || delta?.type !== "text" || typeof delta.text !== "string" || !delta.text) return;
    if (output.content.at(-1)?.type !== type) {
      endBlock();
      output.content.push({ type, [type]: "" });
      stream.push({ type: `${type}_start`, contentIndex: output.content.length - 1, partial: output });
    }
    output.content.at(-1)[type] += delta.text;
    stream.push({ type: `${type}_delta`, contentIndex: output.content.length - 1, delta: delta.text, partial: output });
  };

  const forcedReadOnly = process.env.PI_STUDIO_FORCE_READ_ONLY === "1";
  const agentDir = getAgentDir();
  const configuredMode = forcedReadOnly ? "default" : readQoderPermissionMode(agentDir);

  const askPermission = async (event) => {
    if (signal.aborted || !sessionId || event?.sessionId !== sessionId) return undefined;
    const { title, allow, allowAlways, deny } = permissionChoice(event);
    if (!allow) return deny;
    if (forcedReadOnly) return deny;
    if (configuredMode === "bypass_permissions") {
      trackFileCall(event.toolCall);
      return allowAlways ?? allow;
    }
    if (!extensionContext?.hasUI) return deny;
    const confirmed = await extensionContext.ui.confirm("Qoder · Tool permission", title, { signal, timeout: 60_000 });
    if (!confirmed || signal.aborted) return deny;
    // Qoder can announce a permissioned tool through the permission request alone.
    trackFileCall(event.toolCall);
    return allow;
  };

  void (async () => {
    try {
      client = new QoderAcp(availableCommand(), cwd, {
        onUpdate: update,
        onPermission: askPermission,
        permissionMode: configuredMode,
      });
      const { session, images } = await client.openSession(cwd, signal, async (capabilities) => {
        const servers = qoderWebMcpServers(getAgentDir());
        if (extensionContext && capabilities?.mcpCapabilities?.http) {
          let desktop;
          events.emit("pi-studio:qoder-desktop-server", { ctx: extensionContext, signal, resolve: value => { desktop = value; } });
          if (desktop) {
            const bridge = await desktop.catch(() => undefined);
            if (bridge) servers.push(bridge);
          }
          let server;
          events.emit("pi-studio:qoder-image-server", { ctx: extensionContext, signal, resolve: (value) => { server = value; } });
          if (server) {
            const imageServer = await server.catch(() => undefined);
            if (imageServer) servers.push(imageServer);
          }
        }
        return servers;
      });
      sessionId = session.sessionId;
      const configOptions = await selectQoderModel(client, session, model.id, signal);
      if (model.reasoning) {
        await selectQoderThinking(client, session, configOptions, options?.reasoning, signal);
      }
      const initial = { sessionId, prompt: promptFor(context.messages, images) };
      const payload = (await options?.onPayload?.(initial, model)) ?? initial;
      await options?.onResponse?.({ status: 200, headers: {} }, model);
      stream.push({ type: "start", partial: output });
      const response = await client.request("session/prompt", payload, signal);
      endBlock();
      if (response?.stopReason === "cancelled") throw new Error("Qoder stopped the turn.");
      if (!output.content.some((block) => block.type === "text")) {
        throw new Error("Qoder ended the turn without returning a text answer.");
      }
      output.stopReason = ["max_tokens", "max_turn_requests"].includes(response?.stopReason) ? "length" : "stop";
      stream.push({ type: "done", reason: output.stopReason, message: output });
    } catch (error) {
      output.stopReason = signal.aborted ? "aborted" : "error";
      output.errorMessage = signal.aborted ? "Qoder turn interrupted." : error instanceof Error ? error.message : "Qoder request failed.";
      stream.push({ type: "error", reason: output.stopReason, error: output });
    } finally {
      controller.abort();
      for (const call of fileCalls.values()) events.emit("pi-studio:acp-file-call", { ...call, status: "failed" });
      client?.close();
      stream.end();
    }
  })();
  return stream;
}

export default function qoderExtension(pi) {
  let extensionContext;
  let models = [];
  pi.on("session_start", (_event, ctx) => { extensionContext = ctx; });
  pi.on("session_switch", (_event, ctx) => { extensionContext = ctx; });
  pi.on("session_shutdown", () => { extensionContext = undefined; });
  pi.registerProvider({
    id: QODER_PROVIDER,
    name: "Qoder (International)",
    auth: {
      oauth: {
        name: "Qoder Account",
        loginLabel: "Sign in with Qoder",
        isSubscription: true,
        async login(interaction) {
          const command = availableCommand();
          const cwd = getAgentDir();
          try {
            // An existing official CLI login can be reused without opening a browser.
            models = await discoverModels(command, cwd, interaction.signal);
          } catch (error) {
            if (!(error instanceof QoderAuthRequired)) throw error;
            interaction.notify({ type: "progress", message: "Starting Qoder browser sign-in…" });
            await launchQoderLogin(command, cwd, interaction.signal);
            models = await discoverModels(command, cwd, interaction.signal);
          }
          return { type: "oauth", access: QODER_MARKER, refresh: QODER_MARKER, expires: Number.MAX_SAFE_INTEGER };
        },
        async refresh(credential) { return credential; },
        async toAuth(credential) {
          if (credential.access !== QODER_MARKER) throw new QoderAuthRequired();
          return { apiKey: QODER_MARKER };
        },
      },
    },
    getModels: () => models,
    async refreshModels(context) {
      if (!context.allowNetwork) {
        const stored = context.stored?.models ?? [];
        if (stored.length > 0) await context.publish({ update: () => { models = stored; } });
        return;
      }
      if (context.credential?.type !== "oauth" || context.credential.access !== QODER_MARKER) return;
      const discovered = await discoverModels(availableCommand(), getAgentDir(), context.signal);
      await context.publish({
        persist: { catalogVersion: 2, models: discovered, checkedAt: Date.now() },
        update: () => { models = discovered; },
      });
    },
    stream: (model, context, options) => runCompletion(model, context, options, extensionContext, pi.events),
    streamSimple: (model, context, options) => runCompletion(model, context, options, extensionContext, pi.events),
  });
}
