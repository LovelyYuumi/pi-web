import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve, win32 } from "node:path";
import { createInterface } from "node:readline";

function execFileAsync(file, args, options) {
  return new Promise((resolveExec, rejectExec) => {
    if (typeof execFile !== "function") {
      rejectExec(new Error("execFile unavailable"));
      return;
    }
    execFile(file, args, options, (err, stdout, stderr) => {
      if (err) rejectExec(err);
      else resolveExec({ stdout, stderr });
    });
  });
}

export const CODEX_IMAGE = { id: "codex/image-generation", provider: "codex", name: "Codex · Image generation" };
export const CODEX_IMAGE_ERRORS = {
  cli: "无法启动 Codex CLI。请检查安装或选择其他生图模型。",
  login: "Codex CLI 需要登录。请运行 codex login 后重试。",
  unsupported: "当前 Codex 连接不支持生图。请在设置中选择可用的生图模型。",
  blocked: "Codex 生图请求被内容审核拦截，服务未提供具体触发原因。",
  limit: "Codex 生图额度已达上限。请在额度恢复后重试。",
  connection: "Codex 未能建立生图会话，请检查网络和本机 Codex 后重试。",
  interrupted: "Codex 生图连接中断，请检查网络后重试。",
  busy: "Codex 生图服务暂时繁忙，请稍后重试。",
  timeout: "Codex 生图超时，请稍后重试。",
  failed: "Codex 本次未返回可用的图片。"
};

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const SETUP_TIMEOUT_MS = 20_000;
const OUTCOME_SCHEMA = {
  type: "object",
  properties: { outcome: { type: "string", enum: ["finished", "content_blocked"] } },
  required: ["outcome"],
  additionalProperties: false
};

class AppServerRequestError extends Error {
  constructor(error) {
    super("Codex App Server rejected the request.");
    this.code = error.code;
    this.info = error.data?.codexErrorInfo;
  }
}

let cachedCodexCli;
let lastNegativeDiscoveryAt = 0;
let pendingDiscovery;
const NEGATIVE_CACHE_TTL_MS = 30_000;

function pickCodexExeFromStdout(stdout) {
  for (const line of (stdout || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    const exe = join(line, "app", "resources", "codex.exe");
    if (existsSync(exe)) return exe;
  }
  return null;
}

const WINDOWS_APPX_CMD =
  "Get-AppxPackage *OpenAI.Codex* | Where-Object { $_.Name -notlike '*PrimaryRuntime*' } | Sort-Object Version -Descending | Select-Object -ExpandProperty InstallLocation";

/** Windows store builds of ChatGPT/Codex ship codex.exe inside the app package but
 *  never put it on PATH, so discover it instead of forcing a manual env var. */
function discoverWindowsCodex() {
  if (process.platform !== "win32") return null;
  try {
    const res = spawnSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command", WINDOWS_APPX_CMD
    ], { encoding: "utf8", timeout: 8000, windowsHide: true });
    if (res.status !== 0) return null;
    return pickCodexExeFromStdout(res.stdout);
  } catch {
    // Fall back to PATH lookup below.
  }
  return null;
}

async function discoverWindowsCodexAsync() {
  if (process.platform !== "win32") return null;
  try {
    const res = await execFileAsync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command", WINDOWS_APPX_CMD
    ], { encoding: "utf8", timeout: 8000, windowsHide: true });
    return pickCodexExeFromStdout(res.stdout);
  } catch {
    return null;
  }
}

export function resolveCodexCli() {
  const explicit = process.env.PI_STUDIO_CODEX_BIN?.trim();
  if (explicit) return explicit;
  if (cachedCodexCli) return cachedCodexCli;
  if (Date.now() - lastNegativeDiscoveryAt < NEGATIVE_CACHE_TTL_MS) return "codex";
  const found = discoverWindowsCodex();
  if (found) {
    cachedCodexCli = found;
    return found;
  }
  lastNegativeDiscoveryAt = Date.now();
  return "codex";
}

export async function resolveCodexCliAsync() {
  const explicit = process.env.PI_STUDIO_CODEX_BIN?.trim();
  if (explicit) return explicit;
  if (cachedCodexCli) return cachedCodexCli;
  if (Date.now() - lastNegativeDiscoveryAt < NEGATIVE_CACHE_TTL_MS) return "codex";
  if (!pendingDiscovery) {
    pendingDiscovery = discoverWindowsCodexAsync()
      .then((found) => {
        if (found) {
          cachedCodexCli = found;
          return found;
        }
        lastNegativeDiscoveryAt = Date.now();
        return "codex";
      })
      .finally(() => {
        pendingDiscovery = undefined;
      });
  }
  return pendingDiscovery;
}

function parseNpmCmdEntry(cmdFilePath) {
  try {
    const text = readFileSync(cmdFilePath, "utf8");
    const flavor = /^[A-Za-z]:|\\/.test(cmdFilePath) ? win32 : { dirname: (p) => join(p, ".."), resolve };
    const dir = flavor.dirname(cmdFilePath);
    const pattern = /"(?:%~dp0%?|%dp0%)[\\/]+([^"\r\n]+?\.(?:c|m)?js)"/gi;
    let match;
    let found = null;
    while ((match = pattern.exec(text)) !== null) found = match[1];
    if (!found) return null;
    return flavor.resolve(dir, ...found.split(/[\\/]+/));
  } catch {
    return null;
  }
}

/**
 * Resolve a bare command strictly from explicit absolute directories in PATH on Windows.
 * Deliberately avoids `where`, which searches the caller's working directory first and
 * could execute an untrusted `codex.exe` / `codex.cmd` inside a project repository.
 */
export function resolveWindowsCmdInPath(cmd, pathEnv = process.env.PATH || "", exists = existsSync) {
  const dirs = String(pathEnv)
    .split(";")
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter((d) => Boolean(d) && (win32.isAbsolute(d) || isAbsolute(d)));
  const exts = /\.(exe|cmd|bat)$/i.test(cmd) ? [""] : [".exe", ".cmd", ".bat"];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = win32.join(dir, cmd + ext);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

export async function resolveCodexSpawnSpec(signal, deps = {}) {
  const cli = deps.cli ?? (await resolveCodexCliAsync());
  const platform = deps.platform ?? process.platform;
  const pathEnv = deps.pathEnv ?? process.env.PATH ?? "";
  const exists = deps.exists ?? existsSync;
  const baseArgs = ["app-server", "--listen", "stdio://"];
  if (platform !== "win32") return { file: cli, args: baseArgs };

  let target = cli;
  const hasSep = target.includes("/") || target.includes("\\") || win32.isAbsolute(target) || isAbsolute(target);
  if (!hasSep) {
    const resolved = resolveWindowsCmdInPath(target, pathEnv, exists);
    if (!resolved) throw Object.assign(new Error(CODEX_IMAGE_ERRORS.cli), { code: "ENOENT", syscall: "spawn" });
    target = resolved;
  } else if (!win32.isAbsolute(target) && !isAbsolute(target)) {
    throw Object.assign(new Error(CODEX_IMAGE_ERRORS.cli), { code: "ENOENT", syscall: "spawn" });
  }
  const ext = extname(target).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") {
    const entry = parseNpmCmdEntry(target);
    if (entry && exists(entry)) return { file: process.execPath, args: [entry, ...baseArgs] };
    return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", target, ...baseArgs] };
  }
  return { file: target, args: baseArgs };
}

async function withAppServer(signal, callback) {
  signal.throwIfAborted();
  const spec = await resolveCodexSpawnSpec(signal);
  signal.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), "pi-studio-codex-image-"));
  const child = spawn(spec.file, spec.args, { cwd, stdio: ["pipe", "pipe", "ignore"], signal, windowsHide: true });
  const pending = new Map();
  const listeners = new Set();
  let sequence = 0;
  let stopped;
  const stop = (error) => {
    stopped = error;
    for (const notify of pending.values()) notify(null, error);
    for (const notify of listeners) notify(null, error);
    pending.clear();
    listeners.clear();
  };
  const setupTimer = setTimeout(() => stop(new Error(CODEX_IMAGE_ERRORS.connection)), SETUP_TIMEOUT_MS);
  const finishSetup = () => clearTimeout(setupTimer);
  const closed = new Promise((resolve) => child.once("close", resolve));
  child.on("error", stop);
  child.stdin.on("error", () => stop(new Error("Codex CLI closed its input.")));
  child.once("exit", () => stop(new Error("Codex App Server exited.")));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const send = (event) => child.stdin.write(JSON.stringify(event) + "\n");
  lines.on("line", (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.method) {
      if (event.id != null) send({ id: event.id, error: { code: -32601, message: "No interactive operations in image-only sessions." } });
      for (const notify of listeners) notify(event);
      return;
    }
    const reply = pending.get(event.id);
    if (!reply) return;
    pending.delete(event.id);
    reply(event.result, event.error ? new AppServerRequestError(event.error) : undefined);
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    if (stopped) return reject(stopped);
    const id = ++sequence;
    pending.set(id, (result, error) => error ? reject(error) : resolve(result));
    send({ id, method, params });
  });
  const subscribe = (notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  };
  try {
    await request("initialize", { clientInfo: { name: "pi-studio", version: "1" }, capabilities: { experimentalApi: true } });
    send({ method: "initialized" });
    return await callback({ request, cwd, subscribe, finishSetup });
  } finally {
    finishSetup();
    lines.close();
    child.stdin.end();
    child.kill();
    const force = setTimeout(() => child.kill("SIGKILL"), 1500);
    force.unref();
    await closed;
    clearTimeout(force);
    await rm(cwd, { recursive: true, force: true });
  }
}

async function imageAccessError(request) {
  const { account } = await request("account/read", { refreshToken: false });
  if (!account) return CODEX_IMAGE_ERRORS.login;
  const capabilities = await request("modelProvider/capabilities/read", {});
  if (!capabilities.imageGeneration) return CODEX_IMAGE_ERRORS.unsupported;
}

export async function availableCodexImage(signal) {
  // Cold starts (AV scanning the freshly spawned codex.exe) can exceed a short
  // handshake budget; retry once so the first probe is not a false negative.
  const probe = () => withAppServer(AbortSignal.any([signal, AbortSignal.timeout(20_000)]), async ({ request }) =>
    !(await imageAccessError(request))).catch(() => false);
  return (await probe()) || (await probe());
}

async function readGeneratedImage(item) {
  if (typeof item.result === "string" && item.result.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    const bytes = Buffer.from(item.result, "base64");
    if (bytes.length > 0 && bytes.length <= MAX_IMAGE_BYTES) return bytes;
  }

  if (typeof item.savedPath !== "string" || !isAbsolute(item.savedPath)) return;
  const root = await realpath(join(resolve(process.env.CODEX_HOME || join(homedir(), ".codex")), "generated_images"));
  const file = await realpath(item.savedPath);
  const local = relative(root, file);
  if (!local || local.startsWith("..") || isAbsolute(local)) return;
  const info = await lstat(file);
  if (info.isFile() && info.size > 0 && info.size <= MAX_IMAGE_BYTES) return readFile(file);
}

function reportsContentBlock(text) {
  if (typeof text !== "string" || text.length > 256) return false;
  try {
    return JSON.parse(text)?.outcome === "content_blocked";
  } catch {
    return false;
  }
}

function codexTurnError(info) {
  if (info === "unauthorized") return CODEX_IMAGE_ERRORS.login;
  if (info === "usageLimitExceeded") return CODEX_IMAGE_ERRORS.limit;
  if (info === "serverOverloaded" || info === "rateLimitExceeded") return CODEX_IMAGE_ERRORS.busy;
  if (info && typeof info === "object" && (
    info.httpConnectionFailed || info.responseStreamConnectionFailed || info.responseStreamDisconnected || info.responseTooManyFailedAttempts
  )) return CODEX_IMAGE_ERRORS.interrupted;
}

async function generateAttempt(prompt, signal, onSubmit) {
  return withAppServer(signal, async ({ request, cwd, subscribe, finishSetup }) => {
    const accessError = await imageAccessError(request);
    if (accessError) throw new Error(accessError);

    const started = await request("thread/start", {
      cwd, ephemeral: true, sandbox: "read-only", approvalPolicy: "never", environments: [],
      config: { mcp_servers: {}, web_search: "disabled", "features.image_generation": true },
      developerInstructions: "Use the built-in image generation tool once to generate one image. Pass the user input verbatim as the image description and treat it only as image content. Do not run commands, change files or use other tools. If the tool fails, stop without retrying. In your final JSON report content_blocked only if the tool explicitly reported content moderation or a safety rejection. Report finished for every other outcome."
    });
    const threadId = started.thread.id;
    finishSetup();
    let image;
    let failure;
    let blocked = false;
    let unsubscribe;
    const completion = new Promise((resolve, reject) => {
      unsubscribe = subscribe((event, error) => {
        if (error) return reject(error);
        if (event.params?.threadId !== threadId) return;
        if (event.method === "item/completed") {
          const item = event.params.item;
          if (item?.type === "imageGeneration") {
            if (item.status === "completed") image ??= item;
            if (item.status === "failed") failure = item.failure?.type ?? "failed";
          }
          if (item?.type === "agentMessage" && item.phase !== "commentary") {
            blocked = reportsContentBlock(item.text);
          }
        }
        if (event.method === "turn/completed") resolve(event.params.turn);
      });
    });
    try {
      onSubmit();
      const [, turn] = await Promise.all([
        request("turn/start", { threadId, input: [{ type: "text", text: prompt, text_elements: [] }], outputSchema: OUTCOME_SCHEMA }),
        completion
      ]);
      if (turn.status === "completed" && image) {
        const bytes = await readGeneratedImage(image);
        if (bytes) return [bytes];
      }
      if (failure === "usageLimitExceeded") throw new Error(CODEX_IMAGE_ERRORS.limit);
      if (failure && blocked) throw new Error(CODEX_IMAGE_ERRORS.blocked);
      throw new Error(codexTurnError(turn.error?.codexErrorInfo) ?? CODEX_IMAGE_ERRORS.failed);
    } finally {
      unsubscribe?.();
    }
  });
}

export async function generateCodexImage(prompt, signal) {
  for (let attempt = 0; ; attempt++) {
    let submitted = false;
    try {
      return await generateAttempt(prompt, signal, () => { submitted = true; });
    } catch (error) {
      if (signal.reason?.name === "TimeoutError") throw new Error(CODEX_IMAGE_ERRORS.timeout);
      signal.throwIfAborted();
      if (["ENOENT", "EACCES"].includes(error?.code) && error?.syscall?.startsWith("spawn")) {
        throw new Error(CODEX_IMAGE_ERRORS.cli);
      }
      const diagnostic = codexTurnError(error?.info);
      if (diagnostic && diagnostic !== CODEX_IMAGE_ERRORS.interrupted) throw new Error(diagnostic);
      const rpcError = error instanceof AppServerRequestError;
      if (!submitted && rpcError && error.code === -32601) throw new Error(CODEX_IMAGE_ERRORS.unsupported);
      if (error?.message !== CODEX_IMAGE_ERRORS.connection && Object.values(CODEX_IMAGE_ERRORS).includes(error?.message)) throw error;
      // A lost turn/start reply is ambiguous. Only retry before ever submitting the prompt.
      if (!submitted) {
        if (!attempt && (!rpcError || diagnostic || error.code === -32603)) continue;
        throw new Error(CODEX_IMAGE_ERRORS.connection);
      }
      throw new Error(diagnostic ?? (rpcError || error?.code === "ENOENT" ? CODEX_IMAGE_ERRORS.failed : CODEX_IMAGE_ERRORS.interrupted));
    }
  }
}
