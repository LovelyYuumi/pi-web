import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
  LegacyAntigravityStatus,
  QoderPermissionMode,
  ThirdPartyAgentId,
  ThirdPartyAgentStatus
} from "../shared/types.js";
import { resolveAgentDir } from "./discovery.js";
import { pruneProviderFromModelSettings } from "./settings-store.js";
import { npmCommand, runSetupProcess } from "./setup-process.js";

const QODER_CORE_FILES = ["cli.mjs", "settings.mjs", "acp.mjs", "index.js"] as const;
const QODER_WEB_FILES = ["web-tools.mjs", "filtered-web-mcp.mjs", "session-env.mjs"] as const;
const QODER_FILES = ["cli.mjs", "settings.mjs", "acp.mjs", ...QODER_WEB_FILES, "index.js"] as const;
const AGENTS = Object.keys(managedAcpProviders) as ThirdPartyAgentId[];
const LEGACY_ANTIGRAVITY_PROVIDER = "antigravity-acp" as const;
const LEGACY_ANTIGRAVITY_PACKAGE_NAME = "pi-antigravity-acp-provider";

function packageEntryMatchesLegacyAntigravity(entry: unknown): boolean {
  const src =
    typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string"
        ? String((entry as { source: string }).source)
        : "";
  return /(?:^|[/:@])pi-antigravity-acp-provider(?:@|$|\/)/i.test(src.trim());
}

function readJsonRecordSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stripLegacyAntigravityPackageEntries(agentDir: string): string[] {
  const settingsPath = join(agentDir, "settings.json");
  const record = readJsonRecordSafe(settingsPath);
  if (!record || !Array.isArray(record.packages)) return [];
  const removedSpecs: string[] = [];
  const kept = record.packages.filter((entry) => {
    if (!packageEntryMatchesLegacyAntigravity(entry)) return true;
    const src =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string"
          ? String((entry as { source: string }).source)
          : "";
    if (src.trim()) removedSpecs.push(src.trim());
    return false;
  });
  if (removedSpecs.length > 0) {
    record.packages = kept;
    writeAtomicSecure(settingsPath, JSON.stringify(record, null, 2) + "\n");
  }
  return removedSpecs;
}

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

  private hasExtension(_id: ThirdPartyAgentId): boolean {
    return QODER_CORE_FILES.every((file) => existsSync(join(this.qoderExtensionDir, file)));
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
        const models = outcome.models;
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
   * - Removes Pi Studio's Qoder extension and managed CLI (never touches user's global PATH CLI)
   */
  async uninstall(id: ThirdPartyAgentId): Promise<ThirdPartyAgentStatus[]> {
    if (this.active) {
      if (this.active.id === id) {
        this.active.controller.abort();
      } else {
        throw new Error("已有一个 Agent 接入流程在运行，请等待完成后再卸载。");
      }
    }
    this.silentRefresh?.abort();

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

    // 2. Remove Pi Studio's Qoder extension and managed CLI runtime artifacts.
    rmSync(this.qoderExtensionDir, { recursive: true, force: true });
    rmSync(qoderInstallDir(this.agentDir), { recursive: true, force: true });

    // 3. Prune stale enabledModels / defaultModel entries pointing to the uninstalled ACP provider.
    pruneProviderFromModelSettings(providerId, undefined, this.agentDir);

    this.models.delete(id);
    this.setup.delete(id);
    return this.list();
  }

  /**
   * Detects leftover legacy `pi-antigravity-acp-provider` artifacts from pre-1.9.0 Pi Studio installs.
   * Returns `null` when nothing is present so new users never see deprecated UI.
   */
  getLegacyAntigravityStatus(): LegacyAntigravityStatus | null {
    const pkgDir = join(this.agentDir, "npm", "node_modules", LEGACY_ANTIGRAVITY_PACKAGE_NAME);
    const settings = readJsonRecordSafe(join(this.agentDir, "settings.json"));
    const auth = readJsonRecordSafe(join(this.agentDir, "auth.json"));
    const packageInSettings =
      Array.isArray(settings?.packages) && settings.packages.some(packageEntryMatchesLegacyAntigravity);
    const packageInstalled = existsSync(pkgDir) || packageInSettings;
    const hasAuth = Boolean(auth && LEGACY_ANTIGRAVITY_PROVIDER in auth);
    const hasStaleDefault =
      typeof settings?.defaultProvider === "string" &&
      settings.defaultProvider.trim().toLowerCase() === LEGACY_ANTIGRAVITY_PROVIDER;
    const hasStaleEnabled =
      Array.isArray(settings?.enabledModels) &&
      settings.enabledModels.some(
        (m) => typeof m === "string" && m.trim().toLowerCase().startsWith(`${LEGACY_ANTIGRAVITY_PROVIDER}/`)
      );
    const hasStaleSettings = hasStaleDefault || hasStaleEnabled;
    if (!packageInstalled && !hasAuth && !hasStaleSettings) return null;
    return {
      providerId: LEGACY_ANTIGRAVITY_PROVIDER,
      packageInstalled,
      hasAuth,
      hasStaleSettings
    };
  }

  /**
   * One-click cleanup for users upgrading from pre-1.9.0 Pi Studio who installed
   * `pi-antigravity-acp-provider` through Pi Studio.
   */
  async uninstallLegacyAntigravity(): Promise<void> {
    if (this.active) {
      throw new Error("已有一个 Agent 接入流程在运行，请等待完成后再卸载。");
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);

    // 1. Logout & clean auth.json entry.
    if (this.options.piBin) {
      await runSetupProcess(
        this.options.piBin,
        ["--agent-dir", this.agentDir, "auth", "logout", LEGACY_ANTIGRAVITY_PROVIDER],
        this.agentDir,
        signal
      ).catch(() => false);
    }
    stripAuthProviderEntry(this.agentDir, LEGACY_ANTIGRAVITY_PROVIDER);

    // 2. Ask Pi to remove any configured package spec, then clean remaining settings.json entries & node_modules dir.
    const settingsBefore = readJsonRecordSafe(join(this.agentDir, "settings.json"));
    const configuredSpecs = Array.isArray(settingsBefore?.packages)
      ? settingsBefore.packages
          .filter(packageEntryMatchesLegacyAntigravity)
          .map((e) =>
            typeof e === "string"
              ? e.trim()
              : e && typeof e === "object" && typeof (e as { source?: unknown }).source === "string"
                ? String((e as { source: string }).source).trim()
                : ""
          )
          .filter(Boolean)
      : [];
    const specsToRemove = Array.from(new Set([...configuredSpecs, `npm:${LEGACY_ANTIGRAVITY_PACKAGE_NAME}`]));
    if (this.options.piBin) {
      for (const spec of specsToRemove) {
        await runSetupProcess(
          this.options.piBin,
          ["--agent-dir", this.agentDir, "remove", spec],
          this.agentDir,
          signal
        ).catch(() => false);
      }
    }
    stripLegacyAntigravityPackageEntries(this.agentDir);
    rmSync(join(this.agentDir, "npm", "node_modules", LEGACY_ANTIGRAVITY_PACKAGE_NAME), {
      recursive: true,
      force: true
    });

    // 3. Prune stale enabledModels / defaultProvider entries.
    pruneProviderFromModelSettings(LEGACY_ANTIGRAVITY_PROVIDER, undefined, this.agentDir);
  }

  private async install(_id: ThirdPartyAgentId, signal: AbortSignal): Promise<void> {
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
    // Pass --offline and --no-mcp so Pi's fire-and-forget background modelRuntime.refresh()
    // cannot race with ctx.shutdown() -> process.exit(0) and orphan models-store.json.lock;
    // agent-setup.js explicitly runs its own awaited single-provider refresh with allowNetwork: true.
    const exited = await runSetupProcess(this.options.piBin, [
      "--agent-dir", this.agentDir, "--mode", "rpc", "--offline", "--no-session", "--no-mcp", "--extension", worker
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
    const models = outcome.models;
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
