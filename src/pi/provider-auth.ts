import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { promisify } from "node:util";
import type {
  ProviderLoginFlowState,
  ProviderStatusInfo,
  SafeModelInfo
} from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { readCustomProvidersSafe } from "./settings-store.js";

const execFileAsync = promisify(execFile);

const FALLBACK_BUILTIN_PROVIDERS = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "openrouter",
  "github-copilot",
  "openai-codex",
  "radius",
  "qwen-token-plan-individual-cn",
  "qwen-token-plan-individual",
  "qwen-token-plan-cn",
  "qwen-token-plan",
  "azure",
  "amazon-bedrock",
  "google-vertex",
  "groq",
  "xai",
  "mistral",
  "kimi-coding",
  "moonshotai",
  "moonshotai-cn",
  "minimax",
  "minimax-cn",
  "zai",
  "zai-coding-cn",
  "together",
  "fireworks",
  "cerebras",
  "huggingface",
  "nvidia",
  "vercel-ai-gateway",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
  "opencode",
  "opencode-go",
  "xiaomi",
  "baseten",
  "ant-ling",
  "meta",
  "typesafe"
];

const PROVIDER_LABELS: Record<string, string> = {
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  anthropic: "Anthropic (Claude)",
  google: "Google Gemini",
  "google-vertex": "Google Vertex AI",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  "github-copilot": "GitHub Copilot",
  radius: "Radius",
  azure: "Azure OpenAI",
  "amazon-bedrock": "Amazon Bedrock",
  groq: "Groq",
  xai: "xAI (Grok)",
  mistral: "Mistral AI",
  "kimi-coding": "Kimi For Coding",
  moonshotai: "Moonshot AI",
  "moonshotai-cn": "Moonshot AI (China)",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax (China)",
  "qwen-token-plan": "Qwen Token Plan Team",
  "qwen-token-plan-cn": "Qwen Token Plan Team (CN)",
  "qwen-token-plan-individual": "Qwen Token Plan Individual",
  "qwen-token-plan-individual-cn": "Qwen Token Plan Individual (CN)",
  "antigravity-acp": "Google Antigravity (ACP)",
  "qoder-acp": "Qoder",
  zai: "ZAI Coding Plan",
  "zai-coding-cn": "ZAI Coding Plan (CN)",
  together: "Together AI",
  fireworks: "Fireworks AI",
  cerebras: "Cerebras",
  huggingface: "Hugging Face",
  nvidia: "NVIDIA NIM",
  "vercel-ai-gateway": "Vercel AI Gateway",
  "cloudflare-ai-gateway": "Cloudflare AI Gateway",
  "cloudflare-workers-ai": "Cloudflare Workers AI",
  opencode: "OpenCode Zen",
  "opencode-go": "OpenCode Go",
  xiaomi: "Xiaomi MiMo",
  baseten: "Baseten",
  "ant-ling": "Ant Ling",
  meta: "Meta",
  typesafe: "TypeSafe"
};

const OAUTH_CAPABLE_PROVIDERS = new Set([
  "openai",
  "openai-codex",
  "anthropic",
  "google",
  "github-copilot",
  "radius",
  "openrouter",
  "google-vertex",
  "huggingface"
]);

const POPULAR_PRIORITY = new Map(
  [
    "openai",
    "anthropic",
    "google",
    "deepseek",
    "openrouter",
    "github-copilot",
    "openai-codex",
    "radius",
    "qwen-token-plan-individual-cn",
    "qwen-token-plan-individual",
    "azure",
    "xai",
    "groq"
  ].map((id, idx) => [id, idx])
);

const VALID_PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ANSI_ESCAPE_RE = /(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_])/g;

function stripAnsi(raw: string): string {
  return raw.replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function assertProviderId(providerId: string): string {
  const clean = providerId.trim();
  if (!VALID_PROVIDER_ID_RE.test(clean)) {
    throw new Error("无效的 Provider ID");
  }
  return clean;
}

const PTY_LOGIN_PYTHON_SCRIPT = `
import os, pty, select, signal, subprocess, sys

cmd = sys.argv[1:]
mode = os.environ.get("PI_WEB_PTY_MODE", "interactive")

master, slave = pty.openpty()
proc = subprocess.Popen(
    cmd,
    stdin=slave,
    stdout=slave,
    stderr=slave,
    close_fds=True,
    start_new_session=True,
)
os.close(slave)

def handle_sig(_signum, _frame):
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except Exception:
        pass
    sys.exit(130)

signal.signal(signal.SIGTERM, handle_sig)
signal.signal(signal.SIGINT, handle_sig)

if mode == "api_key":
    secret = sys.stdin.read().splitlines()[0] if not sys.stdin.closed else ""
    sent = False
    buf = b""
    while True:
        r, _, _ = select.select([master], [], [], 0.1)
        if r:
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
            if not sent and (b":" in buf or b"key" in buf.lower()):
                os.write(master, (secret + "\\r").encode("utf-8"))
                sent = True
        if proc.poll() is not None:
            break
    os.close(master)
    sys.exit(proc.wait())
else:
    # Interactive line relay: child PTY -> stdout; stdin lines -> child PTY
    stdin_fd = sys.stdin.fileno()
    os.set_blocking(stdin_fd, False)
    while True:
        watch = [master]
        if stdin_fd is not None:
            watch.append(stdin_fd)
        r, _, _ = select.select(watch, [], [], 0.1)
        if master in r:
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()
        if stdin_fd is not None and stdin_fd in r:
            try:
                data = os.read(stdin_fd, 4096)
            except OSError:
                data = b""
            if not data:
                stdin_fd = None
            else:
                os.write(master, data.replace(b"\\n", b"\\r"))
        if proc.poll() is not None:
            # Drain remaining master output
            while True:
                r2, _, _ = select.select([master], [], [], 0.05)
                if not r2:
                    break
                try:
                    chunk = os.read(master, 4096)
                except OSError:
                    break
                if not chunk:
                    break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
            break
    os.close(master)
    sys.exit(proc.wait())
`;

interface ActiveFlowInternal {
  state: ProviderLoginFlowState;
  child: ChildProcess;
  timer: NodeJS.Timeout;
  rawText: string;
}

/**
 * Wraps Pi CLI's official `pi auth` and `pi update --models` commands.
 * - Never reads `~/.pi/agent/auth.json` directly or returns credentials to browser.
 * - Caches `pi auth check` results briefly with immediate invalidation on changes.
 */
export class ProviderAuthManager {
  private readonly piBin: string;
  private readonly agentDirOverride?: string;
  private discoveredBuiltins: string[] | null = null;
  private statusCache: {
    expiresAt: number;
    entries: Map<string, { status: ProviderStatusInfo["status"]; authType?: string; reason?: string }>;
  } | null = null;
  private activeFlows = new Map<string, ActiveFlowInternal>();

  constructor(options: { piBin: string; agentDirOverride?: string }) {
    this.piBin = options.piBin;
    this.agentDirOverride = options.agentDirOverride;
  }

  private getAgentDir(): string {
    const dir = resolveAgentDir(this.agentDirOverride);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    return dir;
  }

  invalidateCache(): void {
    this.statusCache = null;
  }

  /**
   * Resolves a provider's OAuth bearer token (auto-refreshed if supported) via Pi CLI.
   * Returned token MUST only be used server-side in memory and never sent to the browser.
   */
  async resolveProviderBearerToken(providerId: string): Promise<string | null> {
    const cleanId = assertProviderId(providerId);
    const agentDir = this.getAgentDir();
    try {
      const { stdout } = await execFileAsync(
        this.piBin,
        ["--agent-dir", agentDir, "auth", "print-bearer-token", "--provider", cleanId],
        { cwd: agentDir, timeout: 8000 }
      );
      const token = stdout.trim();
      return token || null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves a provider's API key via Pi CLI.
   * Returned secret MUST only be used server-side in memory and never sent to the browser.
   */
  async resolveProviderApiKey(providerId: string): Promise<string | null> {
    const cleanId = assertProviderId(providerId);
    const agentDir = this.getAgentDir();
    try {
      const { stdout } = await execFileAsync(
        this.piBin,
        ["--agent-dir", agentDir, "auth", "print-api-key", "--provider", cleanId],
        { cwd: agentDir, timeout: 8000 }
      );
      const key = stdout.trim();
      return key || null;
    } catch {
      return null;
    }
  }

  private async discoverBuiltinProviders(): Promise<string[]> {
    if (this.discoveredBuiltins) return this.discoveredBuiltins;
    const agentDir = this.getAgentDir();
    try {
      await execFileAsync(
        this.piBin,
        ["--agent-dir", agentDir, "auth", "login", "__probe_providers__"],
        { cwd: agentDir, timeout: 6000 }
      );
      this.discoveredBuiltins = [...FALLBACK_BUILTIN_PROVIDERS];
      return this.discoveredBuiltins;
    } catch (err) {
      const output = `${(err as { stdout?: string }).stdout || ""}\n${(err as { stderr?: string }).stderr || ""}`;
      const match = /Providers:\s*([^\n]+)/i.exec(output);
      if (match && match[1]) {
        const parsed = match[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (parsed.length > 0) {
          this.discoveredBuiltins = parsed;
          return parsed;
        }
      }
      this.discoveredBuiltins = [...FALLBACK_BUILTIN_PROVIDERS];
      return this.discoveredBuiltins;
    }
  }

  private async checkOneProvider(
    providerId: string
  ): Promise<{ status: ProviderStatusInfo["status"]; authType?: string; reason?: string }> {
    const agentDir = this.getAgentDir();
    try {
      const { stdout } = await execFileAsync(
        this.piBin,
        ["--agent-dir", agentDir, "auth", "check", "--provider", providerId, "--json", "--no-refresh"],
        { cwd: agentDir, timeout: 6000 }
      );
      const parsed = JSON.parse(stdout.trim()) as {
        status?: string;
        authType?: string;
        reason?: string;
      };
      return {
        status:
          parsed.status === "ready" || parsed.status === "not_ready" || parsed.status === "invalid"
            ? parsed.status
            : "unknown",
        authType: typeof parsed.authType === "string" ? parsed.authType : undefined,
        reason: typeof parsed.reason === "string" ? parsed.reason : undefined
      };
    } catch (err) {
      const stdout = String((err as { stdout?: string }).stdout || "").trim();
      if (stdout.startsWith("{")) {
        try {
          const parsed = JSON.parse(stdout) as {
            status?: string;
            authType?: string;
            reason?: string;
          };
          return {
            status:
              parsed.status === "ready" || parsed.status === "not_ready" || parsed.status === "invalid"
                ? parsed.status
                : "unknown",
            authType: typeof parsed.authType === "string" ? parsed.authType : undefined,
            reason: typeof parsed.reason === "string" ? parsed.reason : undefined
          };
        } catch {
          // ignore parse error
        }
      }
      return { status: "unknown" };
    }
  }

  async listProviders(
    availableModels: SafeModelInfo[],
    forceRefresh = false
  ): Promise<ProviderStatusInfo[]> {
    const builtins = await this.discoverBuiltinProviders();
    const customList = readCustomProvidersSafe(this.agentDirOverride);
    const customMap = new Map(customList.map((c) => [c.providerId, c]));
    const modelCounts = new Map<string, number>();
    for (const m of availableModels) {
      modelCounts.set(m.provider, (modelCounts.get(m.provider) ?? 0) + 1);
    }

    const allIds = Array.from(
      new Set<string>([...builtins, ...customMap.keys(), ...modelCounts.keys()])
    );
    const builtinSet = new Set(builtins);

    const now = Date.now();
    let statusMap =
      !forceRefresh && this.statusCache && this.statusCache.expiresAt > now
        ? this.statusCache.entries
        : null;

    if (!statusMap) {
      statusMap = new Map();
      const concurrency = 8;
      let idx = 0;
      const workers = Array.from({ length: Math.min(concurrency, allIds.length) }, async () => {
        while (idx < allIds.length) {
          const currentIdx = idx++;
          const id = allIds[currentIdx]!;
          const res = await this.checkOneProvider(id);
          statusMap!.set(id, res);
        }
      });
      await Promise.all(workers);
      this.statusCache = {
        expiresAt: now + 15_000,
        entries: statusMap
      };
    }

    const results: ProviderStatusInfo[] = allIds.map((id) => {
      const check = statusMap!.get(id) ?? { status: "unknown" as const };
      const custom = customMap.get(id);
      const isBuiltin = builtinSet.has(id);
      const modelCount = modelCounts.get(id) ?? (custom ? custom.models.length : 0);

      // Custom providers in models.json, env-backed providers, and extension-registered providers
      // (e.g. antigravity-acp, which may appear in Pi CLI probe output while `pi auth check` says
      // `not_ready`) expose active models in get_available_models.
      const isRuntimeAvailable = !custom && modelCount > 0;
      const effectiveStatus: ProviderStatusInfo["status"] =
        check.status === "ready"
          ? "ready"
          : (custom && (custom.hasApiKey || modelCount > 0) && check.status !== "invalid") ||
              (isRuntimeAvailable && check.status !== "invalid")
            ? "ready"
            : check.status;

      return {
        id,
        label: custom?.name || PROVIDER_LABELS[id] || id,
        source: isBuiltin && custom ? "both" : custom ? "custom" : "builtin",
        status: effectiveStatus,
        authType:
          check.authType ||
          (custom?.hasApiKey
            ? "models_json"
            : isRuntimeAvailable && check.status !== "ready"
              ? "extension"
              : undefined),
        reason: check.reason,
        modelCount,
        supportsOAuth: OAUTH_CAPABLE_PROVIDERS.has(id),
        baseUrl: custom?.baseUrl,
        api: custom?.api
      };
    });

    results.sort((a, b) => {
      const rank = (s: ProviderStatusInfo["status"]) =>
        s === "ready" ? 0 : s === "invalid" ? 1 : 2;
      const rDiff = rank(a.status) - rank(b.status);
      if (rDiff !== 0) return rDiff;
      if (a.modelCount !== b.modelCount) return b.modelCount - a.modelCount;
      const pA = POPULAR_PRIORITY.get(a.id) ?? 999;
      const pB = POPULAR_PRIORITY.get(b.id) ?? 999;
      if (pA !== pB) return pA - pB;
      return a.label.localeCompare(b.label);
    });

    return results;
  }

  /**
   * Save an API key for `providerId` by driving `pi auth login <provider> --api-key`
   * through a private PTY. Secret never touches CLI args, env, or logs.
   */
  async saveProviderApiKey(providerId: string, apiKey: string): Promise<{ ok: true; message: string }> {
    const cleanId = assertProviderId(providerId);
    const trimmedKey = apiKey.replace(/[\r\n]/g, "").trim();
    if (!trimmedKey) {
      throw new Error("API Key 不能为空");
    }

    const agentDir = this.getAgentDir();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "python3",
        ["-c", PTY_LOGIN_PYTHON_SCRIPT, this.piBin, "--agent-dir", agentDir, "auth", "login", cleanId, "--api-key"],
        {
          cwd: agentDir,
          env: { ...process.env, PI_WEB_PTY_MODE: "api_key", TERM: "xterm-256color" },
          shell: false,
          stdio: ["pipe", "pipe", "pipe"]
        }
      );

      let stderr = "";
      let stdout = "";
      child.stdout?.on("data", (d) => {
        stdout += String(d);
      });
      child.stderr?.on("data", (d) => {
        stderr += String(d);
      });

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("保存 API Key 超时，请确认该 Provider 支持 API Key 登录"));
      }, 15_000);

      child.once("error", (err) => {
        clearTimeout(timer);
        reject(new Error(`无法启动 PTY 登录进程：${err.message}`));
      });

      child.once("exit", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          // Strip any accidental secret echo before surfacing an error message
          const safeMsg = stripAnsi(`${stderr}\n${stdout}`)
            .replaceAll(trimmedKey, "***")
            .trim()
            .split("\n")
            .filter(Boolean)
            .slice(-2)
            .join(" ");
          reject(new Error(safeMsg || `pi auth login 退出码 ${code}`));
        }
      });

      child.stdin?.end(`${trimmedKey}\n`);
    });

    this.invalidateCache();
    return { ok: true, message: `已通过 Pi auth 保存 ${PROVIDER_LABELS[cleanId] || cleanId} 凭据` };
  }

  /**
   * Launch an interactive `pi auth login <provider> --no-browser` PTY flow
   * so OAuth URLs, device codes, or callback prompts can be completed from Web UI.
   */
  startAccountLoginFlow(
    providerId: string,
    onCompleted?: () => Promise<void> | void
  ): ProviderLoginFlowState {
    const cleanId = assertProviderId(providerId);
    this.cancelAll();

    const agentDir = this.getAgentDir();
    const flowId = crypto.randomUUID();
    const child = spawn(
      "python3",
      ["-c", PTY_LOGIN_PYTHON_SCRIPT, this.piBin, "--agent-dir", agentDir, "auth", "login", cleanId, "--no-browser"],
      {
        cwd: agentDir,
        env: { ...process.env, PI_WEB_PTY_MODE: "interactive", TERM: "xterm-256color" },
        shell: false,
        stdio: ["pipe", "pipe", "pipe"]
      }
    );

    const state: ProviderLoginFlowState = {
      flowId,
      provider: cleanId,
      method: "account",
      status: "running",
      logLines: []
    };

    const timer = setTimeout(() => {
      if (state.status === "running" || state.status === "waiting_input") {
        state.status = "failed";
        state.error = "登录超时（超过 5 分钟）";
        child.kill("SIGTERM");
      }
    }, 5 * 60_000);
    timer.unref();

    const flow: ActiveFlowInternal = {
      state,
      child,
      timer,
      rawText: ""
    };
    this.activeFlows.set(flowId, flow);

    const processChunk = (chunk: string) => {
      flow.rawText += stripAnsi(chunk);
      const lines = flow.rawText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      state.logLines = lines.slice(-12);

      const urlMatch = /https:\/\/[^\s"'<>]+/.exec(flow.rawText);
      if (urlMatch) {
        state.authUrl = urlMatch[0];
      }

      const codeMatch = /(?:code|验证码)[^\n]{0,30}\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(flow.rawText) ||
        /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(flow.rawText);
      if (codeMatch && codeMatch[1]) {
        state.deviceCode = codeMatch[1];
      }

      const lastLine = lines[lines.length - 1] || "";
      const expectsInput =
        /:\s*$/.test(lastLine) ||
        /paste|enter|redirect|code|domain|api key/i.test(lastLine);
      if (expectsInput && (state.status === "running" || state.status === "waiting_input")) {
        state.status = "waiting_input";
        state.promptMessage = lastLine;
        state.maskInput = /api key|token|password/i.test(lastLine) && !/redirect|url|code/i.test(lastLine);
      }
    };

    child.stdout?.on("data", (d) => processChunk(String(d)));
    child.stderr?.on("data", (d) => processChunk(String(d)));

    child.once("error", (err) => {
      clearTimeout(timer);
      state.status = "failed";
      state.error = err.message;
    });

    child.once("exit", (code) => {
      clearTimeout(timer);
      if (state.status === "cancelled") return;
      if (code === 0) {
        state.status = "completed";
        state.promptMessage = undefined;
        this.invalidateCache();
        if (onCompleted) {
          void Promise.resolve(onCompleted()).catch(() => {});
        }
      } else {
        state.status = "failed";
        if (!state.error) {
          state.error = state.logLines[state.logLines.length - 1] || `登录进程退出 (${code})`;
        }
      }
    });

    return { ...state, logLines: [...state.logLines] };
  }

  getFlow(flowId: string): ProviderLoginFlowState | null {
    const flow = this.activeFlows.get(flowId);
    if (!flow) return null;
    return { ...flow.state, logLines: [...flow.state.logLines] };
  }

  submitFlowInput(flowId: string, value: string): ProviderLoginFlowState {
    const flow = this.activeFlows.get(flowId);
    if (!flow) {
      throw new Error("找不到进行中的登录流程");
    }
    if (flow.state.status !== "running" && flow.state.status !== "waiting_input") {
      throw new Error("该登录流程已结束");
    }
    const clean = value.replace(/[\r\n]/g, "");
    flow.state.status = "running";
    if (!flow.state.maskInput && clean) {
      flow.state.logLines = [...flow.state.logLines.slice(-11), `> ${clean}`];
    }
    flow.child.stdin?.write(`${clean}\n`);
    return { ...flow.state, logLines: [...flow.state.logLines] };
  }

  cancelFlow(flowId: string): void {
    const flow = this.activeFlows.get(flowId);
    if (!flow) return;
    clearTimeout(flow.timer);
    if (flow.state.status === "running" || flow.state.status === "waiting_input") {
      flow.state.status = "cancelled";
      try {
        flow.child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }

  cancelAll(): void {
    for (const flowId of this.activeFlows.keys()) {
      this.cancelFlow(flowId);
    }
  }

  async logoutProvider(providerId: string): Promise<{ message: string }> {
    const cleanId = assertProviderId(providerId);
    const agentDir = this.getAgentDir();
    const { stdout, stderr } = await execFileAsync(
      this.piBin,
      ["--agent-dir", agentDir, "auth", "logout", cleanId],
      { cwd: agentDir, timeout: 10_000 }
    );
    this.invalidateCache();
    return {
      message: `${stdout}\n${stderr}`.trim() || `已登出 ${PROVIDER_LABELS[cleanId] || cleanId}`
    };
  }

  async refreshModelCatalog(): Promise<{ message: string }> {
    const agentDir = this.getAgentDir();
    const { stdout, stderr } = await execFileAsync(
      this.piBin,
      ["--agent-dir", agentDir, "update", "--models"],
      { cwd: agentDir, timeout: 30_000 }
    );
    this.invalidateCache();
    return {
      message: `${stdout}\n${stderr}`.trim() || "已刷新 Pi 模型目录"
    };
  }
}
