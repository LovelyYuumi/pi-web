import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { openBrowserUrl } from "../platform/open-url.js";
import { resolvePiInvocation } from "../platform/pi-spawn.js";
import { spawnPtyProcess, type PtyProcessHandle } from "../platform/pty.js";
import { perfStart } from "../server/perf-log.js";
import type {
  ProviderLoginFlowState,
  ProviderStatusInfo,
  SafeModelInfo
} from "../shared/types.js";
import { managedAcpProviderIds } from "../shared/acp-agents.js";
import { resolveAgentDir } from "./discovery.js";
import { readCustomProvidersSafe } from "./settings-store.js";

const execFileAsync = promisify(execFile);

const FALLBACK_BUILTIN_PROVIDERS = [
  "openai",
  "anthropic",
  "google-ai-ultra",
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
  "google-ai-ultra": "Google AI Ultra",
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
  "google-ai-ultra",
  "anthropic",
  "github-copilot",
  "radius",
  "openrouter",
  "kimi-coding",
  "xai",
  "meta"
]);

// Pi selects a different login method for these providers with --no-browser.
const BROWSER_FIRST_PROVIDERS = new Set(["openai-codex", "google-ai-ultra", "anthropic", "radius"]);
const ACCOUNT_ONLY_PROVIDERS = new Set(["openai-codex", "google-ai-ultra"]);

const POPULAR_PRIORITY = new Map(
  [
    "openai-codex",
    "google-ai-ultra",
    "openai",
    "anthropic",
    "google",
    "deepseek",
    "openrouter",
    "github-copilot",
    "radius",
    "qwen-token-plan-individual-cn",
    "qwen-token-plan-individual",
    "azure",
    "xai",
    "groq"
  ].map((id, idx) => [id, idx])
);

const PROVIDER_ENV_VARS: Record<string, readonly string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  "google-vertex": ["GOOGLE_CLOUD_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"],
  "amazon-bedrock": ["AWS_PROFILE", "AWS_ACCESS_KEY_ID", "AWS_BEARER_TOKEN_BEDROCK", "AWS_WEB_IDENTITY_TOKEN_FILE"],
  deepseek: ["DEEPSEEK_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  radius: ["RADIUS_API_KEY"],
  typesafe: ["TYPESAFE_API_KEY"],
  "kimi-coding": ["KIMI_API_KEY", "MOONSHOT_API_KEY"],
  moonshotai: ["MOONSHOT_API_KEY"],
  "moonshotai-cn": ["MOONSHOT_API_KEY"],
  minimax: ["MINIMAX_API_KEY"],
  "minimax-cn": ["MINIMAX_CN_API_KEY", "MINIMAX_API_KEY"],
  zai: ["ZAI_API_KEY"],
  "zai-coding-cn": ["ZAI_CODING_CN_API_KEY", "ZAI_API_KEY"],
  together: ["TOGETHER_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  huggingface: ["HF_TOKEN", "HUGGINGFACE_HUB_TOKEN"],
  nvidia: ["NVIDIA_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY"],
  "vercel-ai-gateway": ["AI_GATEWAY_API_KEY"],
  "cloudflare-ai-gateway": ["CLOUDFLARE_API_KEY"],
  "cloudflare-workers-ai": ["CLOUDFLARE_API_KEY"],
  opencode: ["OPENCODE_API_KEY"],
  "opencode-go": ["OPENCODE_API_KEY"],
  xiaomi: ["XIAOMI_API_KEY"],
  baseten: ["BASETEN_API_KEY"],
  "ant-ling": ["ANT_LING_API_KEY"],
  meta: ["META_API_KEY"],
  "github-copilot": ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
  "qwen-token-plan": ["QWEN_TOKEN_PLAN_TEAM_API_KEY", "QWEN_TOKEN_PLAN_API_KEY", "TOKEN_PLAN_API_KEY", "DASHSCOPE_API_KEY"],
  "qwen-token-plan-cn": ["QWEN_TOKEN_PLAN_TEAM_CN_API_KEY", "QWEN_TOKEN_PLAN_CN_API_KEY", "TOKEN_PLAN_API_KEY", "DASHSCOPE_API_KEY"],
  "qwen-token-plan-individual": ["QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY", "QWEN_TOKEN_PLAN_API_KEY", "TOKEN_PLAN_API_KEY", "DASHSCOPE_API_KEY"],
  "qwen-token-plan-individual-cn": ["QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY", "QWEN_TOKEN_PLAN_CN_API_KEY", "TOKEN_PLAN_API_KEY", "DASHSCOPE_API_KEY"]
};

function readAuthAndModelsSignature(agentDir: string): string {
  return ["auth.json", "models.json"]
    .map((name) => {
      try {
        const st = statSync(path.join(agentDir, name));
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return "0";
      }
    })
    .join("|");
}

function readStoredAuthProviderIds(agentDir: string): Set<string> {
  const out = new Set<string>();
  const authPath = path.join(agentDir, "auth.json");
  if (!existsSync(authPath)) return out;
  try {
    const parsed = JSON.parse(readFileSync(authPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const key of Object.keys(parsed as Record<string, unknown>)) {
        out.add(key);
      }
    }
  } catch {
    // ignore malformed auth.json
  }
  return out;
}

function hasEnvCredentialForProvider(providerId: string): boolean {
  const vars = PROVIDER_ENV_VARS[providerId];
  if (!vars) return false;
  return vars.some((name) => Boolean(process.env[name]?.trim()));
}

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

/**
 * First URL printed on a line that reads like a login instruction, skipping
 * help/docs lines so a documentation link never hijacks the auto-open.
 */
const DOCS_LINE_RE = /docs|documentation|help|guide|文档|帮助/i;
const LOGIN_PROMPT_RE = /open|visit|browser|authoriz|login|sign in|登录|打开|授权/i;

export function selectAutoOpenUrl(lines: string[]): string | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (DOCS_LINE_RE.test(line)) continue;
    const match = /https:\/\/[^\s"'<>]+/.exec(line);
    if (!match) continue;
    if (LOGIN_PROMPT_RE.test(line)) return match[0];
    if (i > 0) {
      const prev = lines[i - 1]!;
      if (!DOCS_LINE_RE.test(prev) && LOGIN_PROMPT_RE.test(prev)) return match[0];
    }
  }
  return null;
}

interface ActiveFlowInternal {
  state: ProviderLoginFlowState;
  pty: PtyProcessHandle;
  timer: NodeJS.Timeout;
  rawBuffer: string;
  rawText: string;
  openedAuthUrl?: boolean;
  openingAuthUrl?: boolean;
  closed?: boolean;
  exited?: boolean;
  urlOpenTimer?: NodeJS.Timeout;
  cleanupTimer?: NodeJS.Timeout;
}

/**
 * Wraps Pi CLI's official `pi auth` and `pi update --models` commands.
 * - Reads only top-level provider IDs from `~/.pi/agent/auth.json` (never inspects or returns credential values to browser).
 * - Caches `pi auth check` results briefly with immediate invalidation on changes.
 */
export class ProviderAuthManager {
  private readonly piBin: string;
  private readonly agentDirOverride?: string;
  private discoveredBuiltins: string[] | null = null;
  private builtinsInFlight: Promise<string[]> | null = null;
  private statusCache: {
    expiresAt: number;
    sig: string;
    entries: Map<string, { status: ProviderStatusInfo["status"]; authType?: string; reason?: string }>;
  } | null = null;
  private statusInFlight: {
    key: string;
    promise: Promise<Map<string, { status: ProviderStatusInfo["status"]; authType?: string; reason?: string }>>;
  } | null = null;
  private activeFlows = new Map<string, ActiveFlowInternal>();
  private recentlyTouchedProviders = new Set<string>();

  constructor(options: { piBin: string; agentDirOverride?: string }) {
    this.piBin = options.piBin;
    this.agentDirOverride = options.agentDirOverride;
  }

  private execPi(args: string[], options: { cwd?: string; timeout?: number }) {
    const invocation = resolvePiInvocation(this.piBin, args);
    return execFileAsync(invocation.file, invocation.args, { windowsHide: true, ...options });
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
    this.statusInFlight = null;
  }

  /**
   * Resolves a provider's OAuth bearer token (auto-refreshed if supported) via Pi CLI.
   * Returned token MUST only be used server-side in memory and never sent to the browser.
   */
  async resolveProviderBearerToken(providerId: string): Promise<string | null> {
    const cleanId = assertProviderId(providerId);
    const agentDir = this.getAgentDir();
    try {
      const { stdout } = await this.execPi(["--agent-dir", agentDir, "auth", "print-bearer-token", "--provider", cleanId],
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
      const { stdout } = await this.execPi(["--agent-dir", agentDir, "auth", "print-api-key", "--provider", cleanId],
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
    if (this.builtinsInFlight) return this.builtinsInFlight;
    const agentDir = this.getAgentDir();
    const endPerf = perfStart("provider-auth", "discoverBuiltins");
    const task = (async (): Promise<string[]> => {
      try {
        await this.execPi(["--agent-dir", agentDir, "auth", "login", "__probe_providers__"],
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
      } finally {
        endPerf();
        this.builtinsInFlight = null;
      }
    })();
    this.builtinsInFlight = task;
    return task;
  }

  private async checkOneProvider(
    providerId: string
  ): Promise<{ status: ProviderStatusInfo["status"]; authType?: string; reason?: string }> {
    const agentDir = this.getAgentDir();
    try {
      const { stdout } = await this.execPi(["--agent-dir", agentDir, "auth", "check", "--provider", providerId, "--json", "--no-refresh"],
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

    const agentDir = this.getAgentDir();
    const storedAuthIds = readStoredAuthProviderIds(agentDir);
    const diskSig = readAuthAndModelsSignature(agentDir);
    const modelProvidersSig = Array.from(modelCounts.keys()).sort().join(",");
    const cacheSig = `${diskSig}|${modelProvidersSig}`;
    const now = Date.now();

    let statusMap =
      !forceRefresh &&
      this.statusCache &&
      this.statusCache.expiresAt > now &&
      this.statusCache.sig === cacheSig
        ? this.statusCache.entries
        : null;

    if (!statusMap) {
      if (!forceRefresh && this.statusInFlight && this.statusInFlight.key === cacheSig) {
        statusMap = await this.statusInFlight.promise;
      } else {
        const checkPromise = (async () => {
          const endPerf = perfStart("provider-auth", "listProviders.check");
          const entries = new Map<string, { status: ProviderStatusInfo["status"]; authType?: string; reason?: string }>();
          // Only spawn `pi auth check` for providers that actually have a credential signal
          // (stored in auth.json, matching env var, or active runtime models) instead of spawning
          // 40+ ~100MB pi binaries on every refresh.
          const candidates: string[] = [];
          for (const id of allIds) {
            const custom = customMap.get(id);
            const isCustomOnlyReady = Boolean(custom && !builtinSet.has(id) && !storedAuthIds.has(id));
            if (isCustomOnlyReady) {
              entries.set(id, {
                status: custom!.hasApiKey || (modelCounts.get(id) ?? custom!.models.length) > 0 ? "ready" : "not_ready",
                authType: custom!.hasApiKey ? "models_json" : undefined
              });
              continue;
            }
            const hasSignal =
              storedAuthIds.has(id) ||
              this.recentlyTouchedProviders.has(id) ||
              hasEnvCredentialForProvider(id) ||
              modelCounts.has(id);
            if (!hasSignal) {
              entries.set(id, { status: "not_ready" });
              continue;
            }
            candidates.push(id);
          }

          if (candidates.length > 0) {
            const concurrency = 4;
            let idx = 0;
            const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
              while (idx < candidates.length) {
                const currentIdx = idx++;
                const id = candidates[currentIdx]!;
                const res = await this.checkOneProvider(id);
                entries.set(id, res);
              }
            });
            await Promise.all(workers);
          }

          this.statusCache = {
            expiresAt: Date.now() + 60_000,
            sig: cacheSig,
            entries
          };
          endPerf(`checked=${candidates.length}/${allIds.length}`);
          return entries;
        })().finally(() => {
          if (this.statusInFlight?.promise === checkPromise) {
            this.statusInFlight = null;
          }
        });

        this.statusInFlight = { key: cacheSig, promise: checkPromise };
        statusMap = await checkPromise;
      }
    }
    const results: ProviderStatusInfo[] = allIds.map((id) => {
      const check = statusMap!.get(id) ?? { status: "unknown" as const };
      const custom = customMap.get(id);
      const isBuiltin = builtinSet.has(id);
      const modelCount = modelCounts.get(id) ?? (custom ? custom.models.length : 0);

      // Custom providers in models.json, env-backed providers, and extension-registered providers
      // (e.g. qoder-acp, which may appear in Pi CLI probe output while `pi auth check` says
      // `not_ready`) expose active models in get_available_models.
      const isRuntimeAvailable = !custom && modelCount > 0;
      const effectiveStatus: ProviderStatusInfo["status"] =
        check.status === "ready"
          ? "ready"
          : (custom && (custom.hasApiKey || modelCount > 0) && check.status !== "invalid") ||
              (isRuntimeAvailable && check.status !== "invalid")
            ? "ready"
            : check.status;

      const resolvedAuthType =
        check.authType === "api_key" && !storedAuthIds.has(id)
          ? custom?.hasApiKey
            ? "models_json"
            : hasEnvCredentialForProvider(id) || isBuiltin
              ? "environment"
              : "api_key"
          : check.authType ||
            (custom?.hasApiKey
              ? "models_json"
              : isRuntimeAvailable && check.status !== "ready"
                ? "extension"
                : undefined);

      return {
        id,
        label: custom?.name || PROVIDER_LABELS[id] || id,
        source: isBuiltin && custom ? "both" : custom ? "custom" : "builtin",
        status: effectiveStatus,
        authType: resolvedAuthType,
        reason: check.reason,
        modelCount,
        supportsOAuth: OAUTH_CAPABLE_PROVIDERS.has(id),
        supportsApiKey: !ACCOUNT_ONLY_PROVIDERS.has(id),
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
    if (ACCOUNT_ONLY_PROVIDERS.has(cleanId)) throw new Error("此 Provider 请使用账号登录。");
    const trimmedKey = apiKey.replace(/[\r\n]/g, "").trim();
    if (!trimmedKey) {
      throw new Error("API Key 不能为空");
    }

    const agentDir = this.getAgentDir();
    await new Promise<void>((resolve, reject) => {
      const invocation = resolvePiInvocation(this.piBin, ["--agent-dir", agentDir, "auth", "login", cleanId, "--api-key"]);
      let pty: PtyProcessHandle;
      try {
        pty = spawnPtyProcess({
          file: invocation.file,
          args: invocation.args,
          cwd: agentDir,
          cols: 500, // wide enough that OAuth URLs are never hard-wrapped
          rows: 30,
          env: { ...process.env, TERM: "xterm-256color" }
        });
      } catch (err) {
        reject(new Error(`无法启动 PTY 登录进程：${err instanceof Error ? err.message : String(err)}`));
        return;
      }

      let output = "";
      let sent = false;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        pty.kill();
        reject(new Error("保存 API Key 超时，请确认该 Provider 支持 API Key 登录"));
      }, 15_000);

      // The secret is typed into the private PTY only after Pi prints its key prompt,
      // so it never touches CLI args, env, or logs.
      pty.onData((chunk) => {
        output += chunk.toString("utf8");
        if (!sent && (output.includes(":") || /key/i.test(output))) {
          sent = true;
          pty.write(`${trimmedKey}\r`);
        }
      });
      pty.onError((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`无法启动 PTY 登录进程：${err.message}`));
      });
      pty.onExit((code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) {
          resolve();
        } else {
          // Strip any accidental secret echo before surfacing an error message
          const safeMsg = stripAnsi(output)
            .replaceAll(trimmedKey, "***")
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(-2)
            .join(" ");
          reject(new Error(safeMsg || `pi auth login 退出码 ${code}`));
        }
      });
    });

    this.recentlyTouchedProviders.add(cleanId);
    this.invalidateCache();
    return { ok: true, message: `已通过 Pi auth 保存 ${PROVIDER_LABELS[cleanId] || cleanId} 凭据` };
  }

  /**
   * Launch an interactive `pi auth login <provider>` PTY flow
   * so OAuth URLs, device codes, or callback prompts can be completed from Web UI.
   */
  startAccountLoginFlow(
    providerId: string,
    onCompleted?: () => Promise<void> | void,
    opts: { autoOpenBrowser?: boolean } = {}
  ): ProviderLoginFlowState {
    const cleanId = assertProviderId(providerId);
    if (cleanId === "google") throw new Error("Google Gemini 使用 API Key；Google AI Ultra 订阅请选择 Google AI Ultra（google-ai-ultra）账号登录。");
    if (managedAcpProviderIds.has(cleanId)) throw new Error("请在 Provider 认证页通过 ACP 连接账号。");
    if (!OAUTH_CAPABLE_PROVIDERS.has(cleanId)) throw new Error("此 Provider 不支持账号登录。");
    this.cancelAll();

    const agentDir = this.getAgentDir();
    const flowId = crypto.randomUUID();
    // Let Pi open its own callback-based sign-in on the local desktop and
    // keep its authorization URL available in the UI as a fallback.
    const piOpensBrowser = opts.autoOpenBrowser === true && BROWSER_FIRST_PROVIDERS.has(cleanId);
    const args = ["--agent-dir", agentDir, "auth", "login", cleanId];
    if (!piOpensBrowser) args.push("--no-browser");
    const invocation = resolvePiInvocation(this.piBin, args);
    const pty = spawnPtyProcess({
      file: invocation.file,
      args: invocation.args,
      cwd: agentDir,
      cols: 500, // wide enough that OAuth URLs are never hard-wrapped
      rows: 30,
      env: { ...process.env, TERM: "xterm-256color" }
    });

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
        pty.kill();
      }
    }, 5 * 60_000);
    timer.unref();

    const flow: ActiveFlowInternal = {
      state,
      pty,
      timer,
      rawBuffer: "",
      rawText: ""
    };
    this.activeFlows.set(flowId, flow);

    const scheduleCleanup = () => {
      if (flow.cleanupTimer) clearTimeout(flow.cleanupTimer);
      flow.cleanupTimer = setTimeout(() => {
        if (this.activeFlows.get(flowId) === flow) {
          this.activeFlows.delete(flowId);
        }
      }, 5 * 60_000);
      flow.cleanupTimer.unref();
    };

    const launchAutoOpen = (targetUrl: string) => {
      if (flow.closed || flow.openedAuthUrl || flow.openingAuthUrl) return;
      flow.openingAuthUrl = true;
      if (flow.urlOpenTimer) {
        clearTimeout(flow.urlOpenTimer);
        flow.urlOpenTimer = undefined;
      }
      void openBrowserUrl(targetUrl)
        .then((opened) => {
          if (opened) {
            flow.openedAuthUrl = true;
            state.browserOpened = true;
          }
        })
        .catch(() => {})
        .finally(() => {
          flow.openingAuthUrl = false;
        });
    };

    const processChunk = (chunk: string) => {
      if (flow.closed) return;
      flow.rawBuffer += chunk;
      if (flow.rawBuffer.length > 65_536) {
        flow.rawBuffer = flow.rawBuffer.slice(-65_536);
      }
      flow.rawText = stripAnsi(flow.rawBuffer);
      const lines = flow.rawText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      state.logLines = lines.slice(-12);

      const autoUrl = selectAutoOpenUrl(lines);
      const nonDocsLineUrl = lines
        .filter((l) => !DOCS_LINE_RE.test(l))
        .map((l) => /https:\/\/[^\s"'<>]+/.exec(l)?.[0])
        .find((u): u is string => Boolean(u));
      const fallbackUrl = /https:\/\/[^\s"'<>]+/.exec(flow.rawText)?.[0];
      const preferredUrl = autoUrl || nonDocsLineUrl || fallbackUrl;
      if (preferredUrl) {
        state.authUrl = preferredUrl;
      }

      if (autoUrl && opts.autoOpenBrowser && !piOpensBrowser && !flow.openedAuthUrl && !flow.openingAuthUrl) {
        const idx = flow.rawText.lastIndexOf(autoUrl);
        const nextChar = idx >= 0 ? flow.rawText[idx + autoUrl.length] : undefined;
        const isTerminated = nextChar !== undefined && /[\s"'<>)\]]/.test(nextChar);
        if (isTerminated) {
          launchAutoOpen(autoUrl);
        } else {
          if (flow.urlOpenTimer) clearTimeout(flow.urlOpenTimer);
          // Wait long enough for slow multi-chunk URLs to finish arriving before falling back.
          flow.urlOpenTimer = setTimeout(() => {
            flow.urlOpenTimer = undefined;
            if (flow.closed || flow.openedAuthUrl || flow.openingAuthUrl) return;
            if (state.status !== "running" && state.status !== "waiting_input") return;
            const currentLines = flow.rawText.split("\n").map((l) => l.trim()).filter(Boolean);
            const completeUrl = selectAutoOpenUrl(currentLines);
            if (completeUrl) launchAutoOpen(completeUrl);
          }, 1200);
          flow.urlOpenTimer.unref();
        }
      }

      // Pi prints device-code instructions as a complete line and then polls.
      // Its interactive prompts end in a colon without a trailing newline.
      const deviceCode = /^Open https:\/\/\S+ and enter code: ([A-Za-z0-9-]+)\s*$/im.exec(flow.rawText)?.[1];
      if (deviceCode) state.deviceCode = deviceCode;
      if (state.status === "running" || state.status === "waiting_input") {
        const prompt = flow.rawText.slice(flow.rawText.lastIndexOf("\n") + 1).trim();
        const expectsInput = prompt.endsWith(":") && !prompt.startsWith("Open ");
        state.status = expectsInput ? "waiting_input" : "running";
        state.promptMessage = expectsInput ? prompt : undefined;
        state.maskInput = expectsInput && /api key|token|password/i.test(prompt) && !/redirect|url|code/i.test(prompt);
      }
    };

    pty.onData((chunk) => processChunk(chunk.toString("utf8")));

    pty.onError((err) => {
      if (flow.closed || flow.exited) return;
      flow.exited = true;
      clearTimeout(timer);
      if (flow.urlOpenTimer) {
        clearTimeout(flow.urlOpenTimer);
        flow.urlOpenTimer = undefined;
      }
      state.status = "failed";
      state.error = err.message;
      scheduleCleanup();
    });

    pty.onExit((code) => {
      if (flow.closed || flow.exited) return;
      flow.exited = true;
      clearTimeout(timer);
      if (flow.urlOpenTimer) {
        clearTimeout(flow.urlOpenTimer);
        flow.urlOpenTimer = undefined;
      }
      if (state.status === "cancelled" || state.status === "failed") {
        scheduleCleanup();
        return;
      }
      if (code === 0) {
        state.promptMessage = undefined;
        this.recentlyTouchedProviders.add(state.provider);
        this.invalidateCache();
        if (onCompleted) {
          void Promise.resolve(onCompleted())
            .catch(() => {})
            .finally(() => {
              if (!flow.closed && state.status !== "cancelled" && state.status !== "failed") {
                state.status = "completed";
              }
              if (!flow.closed) scheduleCleanup();
            });
          return;
        }
        state.status = "completed";
      } else {
        state.status = "failed";
        if (!state.error) {
          state.error = state.logLines[state.logLines.length - 1] || `登录进程退出 (${code})`;
        }
      }
      scheduleCleanup();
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
    if (flow.exited || (flow.state.status !== "running" && flow.state.status !== "waiting_input")) {
      throw new Error("该登录流程已结束");
    }
    const clean = value.replace(/[\r\n]/g, "");
    flow.state.status = "running";
    flow.state.promptMessage = undefined;
    flow.pty.write(`${clean}\r`);
    return { ...flow.state, logLines: [...flow.state.logLines] };
  }

  cancelFlow(flowId: string): void {
    const flow = this.activeFlows.get(flowId);
    if (!flow) return;
    flow.closed = true;
    flow.rawBuffer = "";
    flow.rawText = "";
    clearTimeout(flow.timer);
    if (flow.urlOpenTimer) {
      clearTimeout(flow.urlOpenTimer);
      flow.urlOpenTimer = undefined;
    }
    if (flow.cleanupTimer) {
      clearTimeout(flow.cleanupTimer);
      flow.cleanupTimer = undefined;
    }
    if (flow.state.status === "running" || flow.state.status === "waiting_input") {
      flow.state.status = "cancelled";
      try {
        flow.pty.kill();
      } catch {
        // ignore
      }
    }
    this.activeFlows.delete(flowId);
  }

  cancelAll(): void {
    for (const flowId of [...this.activeFlows.keys()]) {
      this.cancelFlow(flowId);
    }
  }

  async logoutProvider(providerId: string): Promise<{ message: string }> {
    const cleanId = assertProviderId(providerId);
    const agentDir = this.getAgentDir();
    const { stdout, stderr } = await this.execPi(["--agent-dir", agentDir, "auth", "logout", cleanId],
      { cwd: agentDir, timeout: 10_000 }
    );
    this.recentlyTouchedProviders.delete(cleanId);
    this.invalidateCache();
    return {
      message: `${stdout}\n${stderr}`.trim() || `已登出 ${PROVIDER_LABELS[cleanId] || cleanId}`
    };
  }

  async refreshModelCatalog(): Promise<{ message: string }> {
    const agentDir = this.getAgentDir();
    const { stdout, stderr } = await this.execPi(["--agent-dir", agentDir, "update", "--models"],
      { cwd: agentDir, timeout: 30_000 }
    );
    this.invalidateCache();
    return {
      message: `${stdout}\n${stderr}`.trim() || "已刷新 Pi 模型目录"
    };
  }
}
