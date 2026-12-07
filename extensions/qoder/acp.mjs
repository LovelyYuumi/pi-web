import { spawn } from "node:child_process";
import { DEFAULT_QODER_PERMISSION_MODE, normalizeQoderPermissionMode } from "./settings.mjs";

const MAX_FRAME = 8 * 1024 * 1024;
const SETUP_TIMEOUT = 15_000;
export const DEFAULT_MODEL = "pi-studio-qoder-default";

export class QoderAuthRequired extends Error {
  constructor() {
    super("Qoder needs sign-in. Run /login qoder-acp or open Pi Studio → Settings → Third-party agents.");
  }
}

export class QoderAcp {
  #child;
  #pending = new Map();
  #id = 0;
  #closed = false;
  #onUpdate;
  #onPermission;

  constructor(command, cwd, { onUpdate, onPermission, permissionMode } = {}) {
    this.#onUpdate = onUpdate;
    this.#onPermission = onPermission;
    const resolvedMode = normalizeQoderPermissionMode(permissionMode) ?? DEFAULT_QODER_PERMISSION_MODE;
    this.#child = spawn(command.file, [...command.args, "--acp", "--permission-mode", resolvedMode], {
      cwd,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let remaining = "";
    this.#child.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (remaining + chunk).split("\n");
      remaining = lines.pop();
      if (remaining.length > MAX_FRAME || lines.some((line) => line.length > MAX_FRAME)) {
        this.close(new Error("Qoder sent an oversized ACP message."));
        return;
      }
      for (const line of lines) this.#receive(line);
    });
    this.#child.stdin.on("error", () => this.close());
    this.#child.once("error", () => this.close(new Error("Could not start Qoder CLI.")));
    // Consume stdout up to EOF before rejecting pending requests.
    this.#child.once("close", () => this.close(new Error("Qoder CLI closed its ACP connection.")));
  }

  #write(message) {
    if (!this.#closed) this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  #receive(line) {
    if (this.#closed) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message?.jsonrpc !== "2.0") return;
    if (typeof message.method === "string") {
      if (message.id !== undefined) void this.#requestFromAgent(message);
      else if (message.method === "session/update") this.#onUpdate?.(message.params);
      return;
    }
    const incoming = this.#pending.get(message.id);
    if (!incoming) return;
    if (message.error) {
      incoming.reject(message.error.code === -32000
        ? new QoderAuthRequired()
        : new Error(`Qoder rejected the ACP request: ${incoming.method}.`));
    } else incoming.resolve(message.result);
  }

  async #requestFromAgent({ id, method, params }) {
    if (method !== "session/request_permission") {
      this.#write({ id, error: { code: -32601, message: "Unsupported client capability" } });
      return;
    }
    let optionId;
    try {
      optionId = await this.#onPermission?.(params);
    } catch {
      // Closing a dialog or a client failure cancels the request.
    }
    const outcome = optionId === undefined
      ? { outcome: "cancelled" }
      : { outcome: "selected", optionId };
    this.#write({ id, result: { outcome } });
  }

  request(method, params, signal) {
    if (this.#closed) return Promise.reject(new Error("Qoder ACP connection has ended."));
    const deadline = AbortSignal.timeout(method === "session/prompt" ? 45 * 60_000 : SETUP_TIMEOUT);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    requestSignal.throwIfAborted();
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const finish = (callback) => (value) => {
        this.#pending.delete(id);
        requestSignal.removeEventListener("abort", cancel);
        callback(value);
      };
      const fail = finish(reject);
      const cancel = () => {
        if (method === "session/prompt") {
          this.#write({ method: "session/cancel", params: { sessionId: params.sessionId } });
        }
        fail(new Error(method === "session/prompt" ? "Qoder prompt interrupted." : "Qoder ACP request timed out."));
      };
      this.#pending.set(id, { method, resolve: finish(resolve), reject: fail });
      requestSignal.addEventListener("abort", cancel, { once: true });
      this.#write({ id, method, params });
    });
  }

  async openSession(cwd, signal, mcpServers = []) {
    const handshake = await this.request("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "pi-studio", version: "1" },
      clientCapabilities: {},
    }, signal);
    if (handshake?.protocolVersion !== 1) throw new Error("Qoder CLI does not support ACP v1.");
    const servers = typeof mcpServers === "function" ? await mcpServers(handshake.agentCapabilities) : mcpServers;
    const session = await this.request("session/new", { cwd, mcpServers: servers }, signal);
    if (typeof session?.sessionId !== "string" || !session.sessionId) throw new Error("Qoder did not create a session.");
    return { session, images: handshake.agentCapabilities?.promptCapabilities?.image === true,
      cliVersion: handshake.agentInfo?.version };
  }

  close(error = new Error("Qoder ACP connection has ended.")) {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#child.stdin.end();
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      const kill = setTimeout(() => this.#child.kill("SIGKILL"), 1_000);
      kill.unref();
      this.#child.once("exit", () => clearTimeout(kill));
      this.#child.kill();
    }
  }
}

export async function checkQoderAccess(command, cwd, signal) {
  const client = new QoderAcp(command, cwd);
  try {
    await client.openSession(cwd, signal);
  } finally {
    client.close();
  }
}

function modelConfig(session) {
  return session.configOptions?.find((option) => option.type === "select" && option.category === "model");
}

export function qoderModels(session) {
  const config = modelConfig(session);
  const reported = config
    ? (config.options ?? []).flatMap((option) => Array.isArray(option.options) ? option.options : [option])
        .map((option) => ({ id: option.value, name: option.name }))
    : (session.models?.availableModels ?? []).map((option) => ({ id: option.modelId, name: option.name }));
  // Some ACP servers leave selection entirely to the CLI's configured default.
  if (reported.length === 0) return [{ id: DEFAULT_MODEL, name: "Qoder default model" }];
  const usable = reported.filter(({ id }) => typeof id === "string" && id.length > 0 && id.length <= 200 && !/[\s\x00-\x1f\x7f]/.test(id));
  if (usable.length === 0) throw new Error("Qoder returned no usable model IDs.");
  return [...new Map(usable.map(({ id, name }) => [id, {
    id,
    name: typeof name === "string" && name.trim() ? name.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 160) : id,
  }])).values()];
}

export async function selectQoderModel(client, session, id, signal) {
  if (id === DEFAULT_MODEL) return;
  if (!qoderModels(session).some((model) => model.id === id)) {
    throw new Error("This Qoder model is unavailable. Refresh model access in Settings.");
  }
  const config = modelConfig(session);
  if (config) {
    if (config.currentValue !== id) {
      await client.request("session/set_config_option", { sessionId: session.sessionId, configId: config.id, value: id }, signal);
    }
  } else if (session.models?.currentModelId !== id) {
    await client.request("session/set_model", { sessionId: session.sessionId, modelId: id }, signal);
  }
}

export function permissionChoice(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const optionId = (kind) => options.find((option) => option.kind === kind && typeof option.optionId === "string")?.optionId;
  const title = typeof params?.toolCall?.title === "string"
    ? params.toolCall.title.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 320)
    : "Tool request";
  const allowOnce = optionId("allow_once");
  const allowAlways = optionId("allow_always");
  return { title, allow: allowOnce ?? allowAlways, allowAlways, deny: optionId("reject_once") };
}
