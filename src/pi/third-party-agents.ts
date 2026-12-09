import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowsStudioModel } from "../../extensions/antigravity-policy.mjs";
import {
  normalizeAcpPermissionMode,
  readAcpPermissions,
  resolveAcpPermissionMode,
  toQoderCliMode,
  writeAcpPermissions
} from "../../extensions/acp-permissions.mjs";
import { checkQoderAccess, QoderAuthRequired } from "../../extensions/qoder/acp.mjs";
import { findQoder, QODER_PACKAGE, QODER_PROVIDER, qoderInstallDir, qoderScript } from "../../extensions/qoder/cli.mjs";
import { managedAcpProviders } from "../shared/acp-agents.js";
import { writeAtomicSecure } from "../server/state-files.js";
import type {
  AcpPermissionMode,
  AcpPermissionOverride,
  AcpPermissionsSettings,
  AgentSetupAction,
  AgentSetupError,
  AgentSetupState,
  QoderPermissionMode,
  ThirdPartyAgentId,
  ThirdPartyAgentStatus
} from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { pruneProviderFromModelSettings } from "./settings-store.js";
import { npmCommand, runSetupProcess } from "./setup-process.js";

const ANTIGRAVITY_PACKAGE = "pi-antigravity-acp-provider";
const ANTIGRAVITY_SOURCE = `npm:${ANTIGRAVITY_PACKAGE}@0.1.23`;
const QODER_CORE_FILES = ["cli.mjs", "settings.mjs", "acp.mjs", "index.js"] as const;
const QODER_WEB_FILES = ["web-tools.mjs", "filtered-web-mcp.mjs", "session-env.mjs"] as const;
const QODER_FILES = ["cli.mjs", "settings.mjs", "acp.mjs", ...QODER_WEB_FILES, "index.js"] as const;
const AGENTS = Object.keys(managedAcpProviders) as ThirdPartyAgentId[];

function qoderExtensionSource(file: typeof QODER_FILES[number]): string {
  return readFileSync(new URL(`../../extensions/qoder/${file}`, import.meta.url), "utf8");
}

interface AgentSetupOptions {
  piBin: string;
  agentDirOverride?: string;
  offline?: boolean;
  onReady: () => Promise<unknown>;
}

class SetupFailure extends Error {
  constructor(readonly code: AgentSetupError) {
    super(code);
  }
}

async function runInstaller(file: string, args: string[], cwd: string, signal: AbortSignal): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  if (!(await runSetupProcess(file, args, cwd, deadline, { env: { npm_config_ignore_scripts: "true" } }))) {
    throw new SetupFailure("install_failed");
  }
}

async function installQoderCli(agentDir: string, signal: AbortSignal): Promise<void> {
  const destination = qoderInstallDir(agentDir);
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(dirname(destination), ".qoder-install-"));
  try {
    const args = [
      "install", "--prefix", staging, "--registry=https://registry.npmjs.org",
      "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", QODER_PACKAGE
    ];
    const npm = npmCommand(args);
    await runInstaller(npm.file, npm.args, agentDir, signal);
    signal.throwIfAborted();
    if (!existsSync(qoderScript(staging))) throw new SetupFailure("install_failed");
    try {
      renameSync(staging, destination);
    } catch (error) {
      if (!existsSync(qoderScript(destination))) throw error;
      // Another instance finished installing into the same profile first.
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

type CheckResult = { status: "ready"; models: ThirdPartyAgentStatus["models"] }
  | { status: "sign_in_required" | "failed" | "provider_missing" };

type SetupPipeMessage = CheckResult | { phase: "signing_in" };

function parseCheck(line: string): SetupPipeMessage | undefined {
  try {
    const data = JSON.parse(line);
    if (data?.type !== "pi_studio_agent_setup") return undefined;
    if (data.phase === "signing_in") return { phase: "signing_in" };
    if (data.status === "ready" && Array.isArray(data.models)) {
      const models: ThirdPartyAgentStatus["models"] = [];
      for (const model of data.models) {
        if (typeof model?.id === "string" && model.id.length <= 200 && typeof model.name === "string") {
          models.push({ id: model.id, name: model.name.slice(0, 200) });
        }
      }
      return { status: "ready", models };
    }
    if (data.status === "provider_missing" || data.status === "sign_in_required") return { status: data.status };
    return { status: "failed" };
  } catch {
    return undefined;
  }
}

function stripAuthProviderEntry(agentDir: string, providerId: string): void {
  const authPath = join(agentDir, "auth.json");
  if (!existsSync(authPath)) return;
  try {
    const raw = readFileSync(authPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const record = parsed as Record<string, unknown>;
    if (!(providerId in record)) return;
    delete record[providerId];
    writeAtomicSecure(authPath, JSON.stringify(record, null, 2) + "\n");
  } catch {
    // Best-effort cleanup if auth.json is unreadable.
  }
}

function findMatchingAntigravityPackages(agentDir: string): string[] {
  const settingsPath = join(agentDir, "settings.json");
  if (!existsSync(settingsPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    const pkgs = parsed.packages;
    if (!Array.isArray(pkgs)) return [];
    const matches: string[] = [];
    for (const item of pkgs) {
      const src = typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && typeof (item as Record<string, unknown>).source === "string"
          ? ((item as Record<string, unknown>).source as string).trim()
          : "";
      if (src && src.includes(ANTIGRAVITY_PACKAGE)) {
        matches.push(src);
      }
    }
    return matches;
  } catch {
    return [];
  }
}

function stripAntigravityPackagesFromSettings(agentDir: string): void {
  const settingsPath = join(agentDir, "settings.json");
  if (!existsSync(settingsPath)) return;
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(parsed.packages)) return;
    const nextPackages = parsed.packages.filter((item) => {
      const src = typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && typeof (item as Record<string, unknown>).source === "string"
          ? ((item as Record<string, unknown>).source as string).trim()
          : "";
      return !src.includes(ANTIGRAVITY_PACKAGE);
    });
    if (nextPackages.length === parsed.packages.length) return;
    parsed.packages = nextPackages;
    writeAtomicSecure(settingsPath, JSON.stringify(parsed, null, 2) + "\n");
  } catch {
    // Best-effort cleanup if settings.json is unreadable.
  }
}

export class ThirdPartyAgentManager {
  private readonly agentDir: string;
  private readonly qoderExtensionDir: string;
  private readonly setup = new Map<ThirdPartyAgentId, AgentSetupState>();
  private readonly models = new Map<ThirdPartyAgentId, ThirdPartyAgentStatus["models"]>();
  private active?: { id: ThirdPartyAgentId; controller: AbortController };
  private silentRefresh?: AbortController;

  constructor(private readonly options: AgentSetupOptions) {
    this.agentDir = resolveAgentDir(options.agentDirOverride);
    this.qoderExtensionDir = join(this.agentDir, "extensions", "pi-studio-qoder");
  }

  private hasExtension(id: ThirdPartyAgentId): boolean {
    if (id === "qoder") return QODER_CORE_FILES.every((file) => existsSync(join(this.qoderExtensionDir, file)));
    return existsSync(join(this.agentDir, "npm", "node_modules", ANTIGRAVITY_PACKAGE, "package.json"))
      || existsSync(join(this.agentDir, "git", "github.com", "zacbemis", ANTIGRAVITY_PACKAGE, "package.json"));
  }

  needsQoderExtensionUpdate(): boolean {
    if (!this.hasExtension("qoder")) return false;
    return QODER_FILES.some((file) => {
      const path = join(this.qoderExtensionDir, file);
      return !existsSync(path) || readFileSync(path, "utf8") !== qoderExtensionSource(file);
    });
  }

  updateInstalledQoder(): void {
    if (this.hasExtension("qoder")) this.syncQoderExtension();
  }

  refreshQoderModelsSilently(): void {
    if (this.options.offline || !this.hasExtension("qoder") || !findQoder(this.agentDir)) return;
    this.silentRefresh?.abort();
    const controller = new AbortController();
    this.silentRefresh = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]);
    void this.runPiSetup("qoder", "check", signal)
      .then(async (outcome) => {
        if (controller.signal.aborted || outcome.status !== "ready") return;
        const models = outcome.models.filter(({ id: modelId }) =>
          allowsStudioModel({ provider: QODER_PROVIDER, id: modelId })
        );
        if (models.length === 0) return;
        this.models.set("qoder", models);
        await this.options.onReady();
      })
      .catch(() => {
        // Best-effort catalog migration after syncing an updated Qoder extension.
      })
      .finally(() => {
        if (this.silentRefresh === controller) this.silentRefresh = undefined;
      });
  }

  private syncQoderExtension(): void {
    mkdirSync(this.qoderExtensionDir, { recursive: true, mode: 0o700 });
    // Write the entry point last so Pi sees the helpers when it loads the extension.
    for (const file of QODER_FILES) {
      const path = join(this.qoderExtensionDir, file);
      const content = qoderExtensionSource(file);
      if (!existsSync(path) || readFileSync(path, "utf8") !== content) writeAtomicSecure(path, content);
    }
  }

  getAcpPermissions(): AcpPermissionsSettings {
    return readAcpPermissions(this.agentDir);
  }

  updateAcpPermissions(update: {
    defaultMode?: AcpPermissionMode;
    providerId?: string;
    mode?: AcpPermissionOverride | null;
  }): { agents: ThirdPartyAgentStatus[]; acpPermissions: AcpPermissionsSettings } {
    const acpPermissions = writeAcpPermissions(this.agentDir, update);
    this.updateInstalledQoder();
    return { agents: this.list(), acpPermissions };
  }

  setQoderPermissionMode(mode: QoderPermissionMode): ThirdPartyAgentStatus[] {
    const canonical = normalizeAcpPermissionMode(mode);
    if (!canonical) throw new Error("无效的 Qoder 权限模式。");
    writeAcpPermissions(this.agentDir, { providerId: QODER_PROVIDER, mode: canonical });
    this.updateInstalledQoder();
    return this.list();
  }

  list(): ThirdPartyAgentStatus[] {
    const acp = readAcpPermissions(this.agentDir);
    return AGENTS.map((id) => {
      const providerId = managedAcpProviders[id];
      const state = this.setup.get(id);
      const extensionInstalled = this.hasExtension(id);
      const cliInstalled = id === "qoder" ? Boolean(findQoder(this.agentDir)) : undefined;
      const override: AcpPermissionOverride = acp.providers[providerId] ?? "inherit";
      const effective = resolveAcpPermissionMode(this.agentDir, providerId);
      return {
        id,
        providerId,
        extensionInstalled,
        cliInstalled,
        permissionMode: id === "qoder" ? toQoderCliMode(effective) : undefined,
        acpPermissionMode: override,
        effectiveAcpPermissionMode: effective,
        setup: state && { ...state },
        models: extensionInstalled && cliInstalled !== false ? this.models.get(id) ?? [] : []
      };
    });
  }

  start(id: ThirdPartyAgentId, action: AgentSetupAction): boolean {
    if (this.active) return false;
    const controller = new AbortController();
    const state: AgentSetupState = { action, phase: "checking" };
    this.active = { id, controller };
    this.setup.set(id, state);
    this.models.delete(id);
    void this.run(id, state, controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) state.phase = "cancelled";
      else {
        state.error = error instanceof SetupFailure ? error.code
          : state.phase === "installing" ? "install_failed"
          : state.phase === "signing_in" ? "sign_in_failed"
          : "check_failed";
        state.phase = "failed";
      }
    }).finally(() => { this.active = undefined; });
    return true;
  }

  cancel(id?: ThirdPartyAgentId): void {
    if (this.active && (!id || id === this.active.id)) this.active.controller.abort();
    if (!id || id === "qoder") this.silentRefresh?.abort();
  }

  /**
   * Uninstalls a managed ACP integration cleanly:
   * - Clears its Pi auth record (`auth.json`)
   * - For Qoder: removes Pi Studio's Qoder extension and managed CLI (never touches user's global PATH CLI)
   * - For Antigravity: removes `pi-antigravity-acp-provider` via `pi remove` plus any residual files/settings entries
   */
  async uninstall(id: ThirdPartyAgentId): Promise<ThirdPartyAgentStatus[]> {
    if (this.active) {
      if (this.active.id === id) {
        this.active.controller.abort();
      } else {
        throw new Error("已有一个 Agent 接入流程在运行，请等待完成后再卸载。");
      }
    }
    if (id === "qoder") {
      this.silentRefresh?.abort();
    }

    const providerId = managedAcpProviders[id];
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);

    // 1. Best-effort official Pi auth logout, followed by direct auth.json entry cleanup.
    if (this.options.piBin) {
      await runSetupProcess(
        this.options.piBin,
        ["--agent-dir", this.agentDir, "auth", "logout", providerId],
        this.agentDir,
        signal
      ).catch(() => false);
    }
    stripAuthProviderEntry(this.agentDir, providerId);

    // 2. Remove extension and Pi Studio-managed runtime artifacts.
    if (id === "qoder") {
      rmSync(this.qoderExtensionDir, { recursive: true, force: true });
      rmSync(qoderInstallDir(this.agentDir), { recursive: true, force: true });
    } else {
      const packageSpecs = new Set<string>([
        ...findMatchingAntigravityPackages(this.agentDir),
        ANTIGRAVITY_SOURCE,
        `npm:${ANTIGRAVITY_PACKAGE}`
      ]);
      if (this.options.piBin) {
        for (const spec of packageSpecs) {
          await runSetupProcess(
            this.options.piBin,
            ["--agent-dir", this.agentDir, "remove", spec],
            this.agentDir,
            signal
          ).catch(() => false);
        }
      }
      stripAntigravityPackagesFromSettings(this.agentDir);
      rmSync(join(this.agentDir, "npm", "node_modules", ANTIGRAVITY_PACKAGE), { recursive: true, force: true });
      rmSync(join(this.agentDir, "git", "github.com", "zacbemis", ANTIGRAVITY_PACKAGE), { recursive: true, force: true });
    }

    // 3. Prune stale enabledModels / defaultModel entries pointing to the uninstalled ACP provider.
    pruneProviderFromModelSettings(providerId, undefined, this.agentDir);

    this.models.delete(id);
    this.setup.delete(id);
    return this.list();
  }

  private async install(id: ThirdPartyAgentId, signal: AbortSignal): Promise<void> {
    if (id === "antigravity") {
      if (!this.hasExtension(id)) {
        await runInstaller(this.options.piBin, ["--agent-dir", this.agentDir, "install", ANTIGRAVITY_SOURCE], this.agentDir, signal);
      }
      return;
    }

    if (!findQoder(this.agentDir)) {
      await installQoderCli(this.agentDir, signal);
    }
    signal.throwIfAborted();
    if (!findQoder(this.agentDir)) throw new SetupFailure("install_failed");
    this.syncQoderExtension();
  }

  private async runPiSetup(
    id: ThirdPartyAgentId,
    action: "check" | "login",
    signal: AbortSignal,
    onPhase?: (phase: "signing_in") => void
  ): Promise<CheckResult> {
    signal.throwIfAborted();
    const worker = fileURLToPath(new URL("../../extensions/agent-setup.js", import.meta.url));
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(action === "login" ? 5 * 60_000 : 35_000)]);
    let result: CheckResult = { status: "failed" };
    const exited = await runSetupProcess(this.options.piBin, [
      "--agent-dir", this.agentDir, "--mode", "rpc", "--no-session", "--extension", worker
    ], this.agentDir, deadline, {
      env: { PI_STUDIO_SETUP_PROVIDER: managedAcpProviders[id], PI_STUDIO_SETUP_ACTION: action },
      onResultLine: (line) => {
        const parsed = parseCheck(line);
        if (!parsed) return;
        if ("phase" in parsed) onPhase?.(parsed.phase);
        else result = parsed;
      }
    });
    signal.throwIfAborted();
    return exited ? result : { status: "failed" };
  }

  private async validateQoder(result: CheckResult, signal: AbortSignal): Promise<CheckResult> {
    if (result.status !== "ready") return result;
    const command = findQoder(this.agentDir);
    if (!command) return { status: "failed" };
    try {
      await checkQoderAccess(command, this.agentDir, signal);
      return result;
    } catch (error) {
      if (error instanceof QoderAuthRequired) return { status: "sign_in_required" };
      throw error;
    }
  }

  private async run(id: ThirdPartyAgentId, state: AgentSetupState, signal: AbortSignal): Promise<void> {
    if (this.options.offline) throw new SetupFailure("offline");
    mkdirSync(this.agentDir, { recursive: true, mode: 0o700 });
    if (!this.hasExtension(id) || (id === "qoder" && !findQoder(this.agentDir))) {
      if (state.action === "check") throw new SetupFailure("install_required");
      state.phase = "installing";
      await this.install(id, signal);
      if (!this.hasExtension(id)) throw new SetupFailure("install_failed");
    } else if (id === "qoder") {
      this.syncQoderExtension();
    }
    state.phase = "checking";
    let outcome = await this.runPiSetup(id, "check", signal);
    if (id === "qoder") outcome = await this.validateQoder(outcome, signal);
    if (outcome.status === "sign_in_required") {
      if (state.action === "check") throw new SetupFailure("sign_in_required");
      signal.throwIfAborted();
      // Qoder can reuse an already signed-in local CLI session without opening a browser;
      // keep phase at "checking" until the worker explicitly signals browser sign-in has started.
      if (id !== "qoder") state.phase = "signing_in";
      outcome = await this.runPiSetup(id, "login", signal, (phase) => {
        state.phase = phase;
      });
      if (outcome.status !== "ready") {
        throw new SetupFailure(state.phase === "signing_in" ? "sign_in_failed" : "check_failed");
      }
    }
    state.phase = "checking";
    signal.throwIfAborted();
    if (outcome.status !== "ready") throw new SetupFailure("check_failed");
    const models = outcome.models.filter(({ id: modelId }) => allowsStudioModel({ provider: managedAcpProviders[id], id: modelId }));
    if (models.length === 0) throw new SetupFailure("no_models");
    await this.options.onReady();
    signal.throwIfAborted();
    this.models.set(id, models);
    state.phase = "ready";
  }
}

export function isThirdPartyAgentId(value: string): value is ThirdPartyAgentId {
  return AGENTS.some((id) => id === value);
}
