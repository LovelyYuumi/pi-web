import { lookup } from "node:dns/promises";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BROWSER_LAUNCHER, BROWSER_VERSION, configuredWebTool, managedWebTools, SEARCH_ENTRY, WEB_VERSION, webToolsBundle
} from "../../extensions/qoder/web-tools.mjs";
import { writeAtomicSecure } from "../server/state-files.js";
import type { WebBrowserMode, WebToolsError, WebToolsStatus } from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { resolveProxyEnvForChild } from "./net-proxy.js";
import { readJsonObjectForWrite } from "./settings-store.js";
import { npmCommand, runSetupProcess } from "./setup-process.js";

const FAKE_IP_PREFIX = /^198\.(?:18|19)\./;

interface WebToolsOptions {
  piBin: string;
  agentDirOverride?: string;
  offline?: boolean;
  qoderNeedsUpdate?: () => boolean;
  prepareQoder?: () => void;
  refreshRuntimes: () => Promise<{ deferred: number }>;
}

class WebToolsFailure extends Error {
  constructor(readonly code: WebToolsError) {
    super(code);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function supportsNode(): boolean {
  const [major, minor] = process.versions.node.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 19);
}

async function hasFakeIpDns(): Promise<boolean> {
  // Some TUN proxies resolve public sites into the synthetic 198.18.0.0/15 range.
  const probes = Promise.all(["example.com", "www.rfc-editor.org"].map((host) => lookup(host, { family: 4 })))
    .then((addresses) => addresses.every(({ address }) => FAKE_IP_PREFIX.test(address)), () => false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 2500); });
  try {
    return await Promise.race([probes, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class WebToolsManager {
  private readonly agentDir: string;
  private readonly bundle: string;
  private active?: AbortController;
  private pending?: WebToolsStatus["pending"];
  private error?: WebToolsError;
  private deferredSessions?: number;

  constructor(private readonly options: WebToolsOptions) {
    this.agentDir = resolveAgentDir(options.agentDirOverride);
    this.bundle = webToolsBundle(this.agentDir);
  }

  private isInstalled(): boolean {
    return [SEARCH_ENTRY, BROWSER_LAUNCHER, "search/web-search.json"].every((path) => existsSync(join(this.bundle, path)));
  }

  private readConfig() {
    try {
      const configPath = join(this.agentDir, "mcp.json");
      const info = lstatSync(configPath, { throwIfNoEntry: false });
      const path = info?.isSymbolicLink() ? realpathSync(configPath) : configPath;
      if (info && !statSync(path).isFile()) throw new Error();
      const document = readJsonObjectForWrite(path, "mcp.json");
      const entries = document.mcpServers === undefined ? {} : document.mcpServers;
      if (!isRecord(entries)) throw new Error();
      for (const name of Object.keys(managedWebTools(this.agentDir))) {
        const alias = name.replaceAll("-", "_");
        if (Object.keys(entries).some((key) => key !== name && key.replaceAll("-", "_") === alias)) throw new Error();
        if (!Object.hasOwn(entries, name)) continue;
        if (!configuredWebTool(this.agentDir, name, entries[name])) throw new Error();
      }
      return { path, document, entries };
    } catch {
      throw new WebToolsFailure("config_conflict");
    }
  }

  status(): WebToolsStatus {
    const installed = this.isInstalled();
    try {
      const { entries } = this.readConfig();
      const browserMode = configuredWebTool(this.agentDir, "pi-studio-browser", entries["pi-studio-browser"])?.mode;
      const enabled = Object.keys(managedWebTools(this.agentDir))
        .map((name) => configuredWebTool(this.agentDir, name, entries[name]))
        .filter((state) => state?.enabled);
      const updateAvailable = enabled.length === 2 && (enabled.some((state) => state?.legacy) || this.options.qoderNeedsUpdate?.());
      const error = this.error ?? (this.options.offline ? "offline" : supportsNode() ? undefined : "node_unsupported");
      return { installed, enabledCount: enabled.length, browserMode, updateAvailable: updateAvailable || undefined, pending: this.pending, error, deferredSessions: this.deferredSessions };
    } catch {
      return { installed, enabledCount: 0, pending: this.pending, error: "config_conflict" };
    }
  }

  start(enabled: boolean, requestedMode?: WebBrowserMode): boolean {
    if (this.active) return false;
    const controller = new AbortController();
    this.active = controller;
    const mode = requestedMode ?? this.status().browserMode ?? "chrome";
    const needsDownload = !this.isInstalled() || (mode === "isolated" && !existsSync(join(this.bundle, "browsers")));
    this.pending = enabled ? (needsDownload ? "installing" : "checking") : "disabling";
    this.error = undefined;
    this.deferredSessions = undefined;
    void this.configure(enabled, mode, controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) this.error = error instanceof WebToolsFailure ? error.code : "save_failed";
    }).finally(() => {
      this.active = undefined;
      this.pending = undefined;
    });
    return true;
  }

  cancel(): void {
    this.active?.abort();
  }

  private async install(signal: AbortSignal): Promise<void> {
    const root = dirname(this.bundle);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(join(root, ".install-"));
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
    try {
      const env = await resolveProxyEnvForChild("https://registry.npmjs.org/");
      const npm = npmCommand([
        "install", "--prefix", staging, "--registry=https://registry.npmjs.org", "--ignore-scripts",
        "--no-audit", "--no-fund", "--save-exact", `pi-web-access@${WEB_VERSION}`, `@playwright/mcp@${BROWSER_VERSION}`
      ]);
      const packagesInstalled = await runSetupProcess(npm.file, npm.args, staging, deadline, { env });
      if (!packagesInstalled || !existsSync(join(staging, SEARCH_ENTRY))) throw new Error();
      mkdirSync(join(staging, "search"), { mode: 0o700 });
      const providers = ["exa", "duckduckgo"];
      const fakeIpDns = await hasFakeIpDns();
      writeAtomicSecure(join(staging, "search", "web-search.json"), JSON.stringify({
        retrievalOnly: true,
        allowBrowserCookies: false,
        webSearch: { allowedProviders: providers },
        searchRouting: { providers, fallbackOn: ["network", "transient", "quota", "invalid-response", "empty"] },
        fetchRouting: { providers: ["http"], allowRemoteHostedProviders: false },
        tools: { getSearchContent: { enabled: false }, sourceCheck: { enabled: false } },
        githubClone: { enabled: false },
        ...(fakeIpDns ? { ssrf: { allowRanges: ["198.18.0.0/15"] } } : {})
      }, null, 2) + "\n");
      // Keep the managed server on stdio and prevent inherited settings from attaching another browser.
      writeAtomicSecure(join(staging, BROWSER_LAUNCHER), [
        'for (const name of Object.keys(process.env)) {',
        '  if (name.startsWith("PLAYWRIGHT_MCP_")) delete process.env[name];',
        '}',
        'require("./node_modules/@playwright/mcp/cli.js");',
        ''
      ].join("\n"));
      signal.throwIfAborted();
      try {
        renameSync(staging, this.bundle);
      } catch (error) {
        if (!this.isInstalled()) throw error;
      }
    } catch {
      throw new WebToolsFailure("install_failed");
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  private async installChromium(signal: AbortSignal): Promise<void> {
    const target = join(this.bundle, "browsers");
    if (existsSync(target)) return;
    const staging = mkdtempSync(join(this.bundle, ".chromium-"));
    try {
      const env = await resolveProxyEnvForChild("https://cdn.playwright.dev/");
      const installed = await runSetupProcess(process.execPath, [
        join(this.bundle, "node_modules", "playwright", "cli.js"), "install", "chromium", "--no-shell", "--no-progress"
      ], this.bundle, AbortSignal.any([signal, AbortSignal.timeout(300_000)]), {
        env: { ...env, PLAYWRIGHT_BROWSERS_PATH: staging, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "" }
      });
      if (!installed) throw new Error();
      signal.throwIfAborted();
      if (!existsSync(target)) renameSync(staging, target);
    } catch {
      throw new WebToolsFailure("install_failed");
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  private async listServers(probe: string, signal: AbortSignal): Promise<unknown[] | undefined> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
    const chunks: Buffer[] = [];
    let size = 0;
    const ok = await runSetupProcess(this.options.piBin, ["--agent-dir", probe, "mcp", "list", "--json"], probe, deadline, {
      env: { PI_CODING_AGENT_DIR: probe },
      onStdout: (chunk) => {
        size += chunk.length;
        if (size <= 256 * 1024) chunks.push(chunk);
      }
    });
    if (!ok || size > 256 * 1024) return undefined;
    try {
      const output = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      return isRecord(output) && Array.isArray(output.servers) && Array.isArray(output.errors) && output.errors.length === 0
        ? output.servers : undefined;
    } catch {
      return undefined;
    }
  }

  private async configure(enabled: boolean, mode: WebBrowserMode, signal: AbortSignal): Promise<void> {
    this.readConfig();
    const definitions = managedWebTools(this.agentDir, mode);
    if (enabled) {
      if (this.options.offline) throw new WebToolsFailure("offline");
      if (!supportsNode()) throw new WebToolsFailure("node_unsupported");
      const probe = mkdtempSync(join(tmpdir(), "pi-studio-mcp-"));
      try {
        // Check MCP support in an empty profile before downloading anything.
        if (!(await this.listServers(probe, signal))) throw new WebToolsFailure("pi_unsupported");
        if (!this.isInstalled()) await this.install(signal);
        if (mode === "isolated") await this.installChromium(signal);
        this.pending = "checking";
        const file = join(probe, "mcp.json");
        writeAtomicSecure(file, JSON.stringify({ mcpServers: definitions }));
        const servers = await this.listServers(probe, signal);
        for (const [name, config] of Object.entries(definitions)) {
          const server = servers?.find((item) => isRecord(item) && item.name === name);
          if (!isRecord(server) || server.state !== "connected" || !Array.isArray(server.tools)) throw new WebToolsFailure("check_failed");
          const tools = new Set(server.tools);
          if (!Object.keys(config.toolExposure).every((tool) => tools.has(tool))) throw new WebToolsFailure("check_failed");
        }
      } finally {
        rmSync(probe, { recursive: true, force: true });
      }
    }

    signal.throwIfAborted();
    // Re-read immediately before the atomic write to preserve entries added during setup.
    const { path, document, entries } = this.readConfig();
    if (enabled) this.options.prepareQoder?.();
    let changed = false;
    for (const [name, definition] of Object.entries(definitions)) {
      const current = configuredWebTool(this.agentDir, name, entries[name]);
      if (current ? current.enabled === enabled && (!enabled || (!current.legacy && (name !== "pi-studio-browser" || current.mode === mode))) : !enabled) continue;
      entries[name] = { ...(enabled ? definition : current?.definition), enabled };
      changed = true;
    }
    if (changed) writeAtomicSecure(path, JSON.stringify({ ...document, mcpServers: entries }, null, 2) + "\n");
    this.deferredSessions = (await this.options.refreshRuntimes()).deferred;
  }
}
