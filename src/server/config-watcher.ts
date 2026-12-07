import { existsSync, lstatSync, statSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { ConfigScope, RegisteredProject } from "../shared/types.js";

export interface ConfigWatchEvent {
  scope: ConfigScope;
  resource: string;
}

interface WatchedDirSpec {
  dir: string;
  scope: ConfigScope;
  fixedResource?: string;
  configRoot?: "project" | "compat";
}

const IGNORED_FILE_RE = /\.tmp\.|\.lock$|^\.DS_Store$|~$/i;
const CONFIG_DIRECTORY_RE = /^(?:agents|skills|prompts|themes|\.pi|\.agents|\.claude)$/i;
const PROJECT_ROOT_ENTRIES = ["AGENTS.md", "AGENTS.override.md", "CLAUDE.md", "SYSTEM.md", "APPEND_SYSTEM.md", ".pi", ".agents", ".claude"];
const COMPAT_ROOT_ENTRIES = ["skills", "agents"];
const PROJECT_POLL_INTERVAL_MS = 500;

/**
 * Maps a changed filename inside an agent/project config directory to its UI/runtime resource key.
 */
export function classifyConfigFilename(filename: string | null | undefined, fixedResource?: string): string | null {
  if (!filename) return fixedResource ?? null;
  const normalized = filename.replaceAll("\\", "/");
  if (normalized === "sessions" || normalized.startsWith("sessions/")) return null;
  if (fixedResource === "skills" && /(?:^|\/)(?:\.git|node_modules)(?:\/|$)/.test(normalized)) return null;
  const leaf = basename(normalized);
  if (!leaf || IGNORED_FILE_RE.test(leaf)) return null;
  if (fixedResource) return fixedResource;

  const lower = leaf.toLowerCase();
  if (lower === "models.json") return "models";
  if (lower === "settings.json") return "settings";
  if (lower === "auth.json" || lower === "mcp-auth.json") return "auth";
  if (lower === "mcp.json") return "mcp";
  if (lower === "trust.json") return "trust";
  if (lower === "keybindings.json") return "keybindings";
  if (
    lower === "agents.md" ||
    lower === "agents.override.md" ||
    lower === "claude.md" ||
    lower === "system.md" ||
    lower === "append_system.md"
  ) {
    return "context";
  }

  const head = normalized.split("/")[0]?.toLowerCase();
  if (head === "skills") return "skills";
  if (head === "prompts") return "prompts";
  if (head === "themes") return "themes";
  if (head === "agents") return "agents";
  return null;
}

function watchWindowsProjectConfig(spec: WatchedDirSpec, onChange: (name: string) => void): Pick<FSWatcher, "close"> {
  const rootEntries = spec.configRoot === "project" ? PROJECT_ROOT_ENTRIES
    : spec.configRoot === "compat" ? COMPAT_ROOT_ENTRIES : undefined;
  const scan = () => {
    const fingerprints = new Map<string, string>();
    const walk = (dir: string, prefix: string, depth: number) => {
      let entries: string[];
      try {
        if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
        entries = !prefix && rootEntries ? rootEntries : readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        const relativeName = prefix + name;
        if (!classifyConfigFilename(relativeName, spec.fixedResource) && !CONFIG_DIRECTORY_RE.test(name)) continue;
        const path = join(dir, name);
        try {
          const stat = lstatSync(path, { throwIfNoEntry: false });
          if (!stat) continue;
          fingerprints.set(relativeName, `${stat.ino}:${stat.size}:${stat.ctimeMs}:${stat.mtimeMs}`);
          if (spec.fixedResource === "skills" && stat.isDirectory() && depth < 5) {
            walk(path, `${relativeName}/`, depth + 1);
          }
        } catch {
          // Sync again on the next poll if an entry changes while it is being read.
        }
      }
    };
    walk(spec.dir, "", 0);
    return fingerprints;
  };

  let previous = scan();
  const timer = setInterval(() => {
    const current = scan();
    for (const [name, fingerprint] of current) {
      if (previous.get(name) !== fingerprint) onChange(name);
    }
    for (const name of previous.keys()) {
      if (!current.has(name)) onChange(name);
    }
    previous = current;
  }, PROJECT_POLL_INTERVAL_MS);
  timer.unref();
  return { close: () => clearInterval(timer) };
}

/**
 * Watches global `<agentDir>` and registered project `.pi/` / `.agents/` / `.claude/` directories
 * with recursive watches for nested Skill definitions. Windows polls project metadata so
 * directory handles do not block the user from moving a workspace.
 */
export class ConfigWatcher {
  private readonly watchers = new Map<string, Pick<FSWatcher, "close">>();
  private readonly debounceTimers = new Map<string, NodeJS.Timeout>();
  private readonly suppressedUntil = new Map<string, number>();
  private closed = false;
  private globalMcpSignature?: string;
  private readonly agentDir: string;
  private projects: ReadonlyArray<RegisteredProject> = [];
  private readonly onChange: (event: ConfigWatchEvent) => void;
  private readonly debounceMs: number;

  constructor(options: {
    agentDir: string;
    projects?: ReadonlyArray<RegisteredProject>;
    debounceMs?: number;
    onChange: (event: ConfigWatchEvent) => void;
  }) {
    this.agentDir = resolve(options.agentDir);
    this.globalMcpSignature = this.mcpSignature();
    this.projects = options.projects ?? [];
    this.debounceMs = options.debounceMs ?? 250;
    this.onChange = options.onChange;
    this.syncWatches();
  }

  private mcpSignature() {
    try {
      const stat = statSync(join(this.agentDir, "mcp.json"), { bigint: true });
      return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    } catch { return undefined; }
  }

  syncProjects(projects: ReadonlyArray<RegisteredProject>): void {
    if (this.closed) return;
    this.projects = projects;
    this.syncWatches();
  }

  markInternalWrite(resource: string, ttlMs = 600): void {
    this.suppressedUntil.set(resource, Date.now() + ttlMs);
  }

  private isSuppressed(resource: string): boolean {
    const until = this.suppressedUntil.get(resource);
    if (!until) return false;
    if (until > Date.now()) return true;
    this.suppressedUntil.delete(resource);
    return false;
  }

  private collectSpecs(): WatchedDirSpec[] {
    const home = homedir();
    const specs: WatchedDirSpec[] = [
      { dir: this.agentDir, scope: "global" },
      { dir: join(this.agentDir, "skills"), scope: "global", fixedResource: "skills" },
      { dir: join(this.agentDir, "prompts"), scope: "global", fixedResource: "prompts" },
      { dir: join(this.agentDir, "themes"), scope: "global", fixedResource: "themes" },
      { dir: join(this.agentDir, "agents"), scope: "global", fixedResource: "agents" },
      { dir: join(home, ".agents"), scope: "global", configRoot: "compat" },
      { dir: join(home, ".claude"), scope: "global", configRoot: "compat" },
      { dir: join(home, ".agents", "skills"), scope: "global", fixedResource: "skills" },
      { dir: join(home, ".agents", "agents"), scope: "global", fixedResource: "agents" },
      { dir: join(home, ".claude", "agents"), scope: "global", fixedResource: "agents" }
    ];

    for (const project of this.projects) {
      for (const folder of project.folders) {
        const root = resolve(folder.path);
        const piDir = join(root, ".pi");
        specs.push(
          { dir: root, scope: "project", configRoot: "project" },
          { dir: piDir, scope: "project" },
          { dir: join(root, ".agents"), scope: "project", configRoot: "compat" },
          { dir: join(root, ".claude"), scope: "project", configRoot: "compat" },
          { dir: join(piDir, "skills"), scope: "project", fixedResource: "skills" },
          { dir: join(piDir, "prompts"), scope: "project", fixedResource: "prompts" },
          { dir: join(piDir, "themes"), scope: "project", fixedResource: "themes" },
          { dir: join(piDir, "agents"), scope: "project", fixedResource: "agents" },
          { dir: join(root, ".agents", "skills"), scope: "project", fixedResource: "skills" },
          { dir: join(root, ".agents", "agents"), scope: "project", fixedResource: "agents" },
          { dir: join(root, ".claude", "agents"), scope: "project", fixedResource: "agents" }
        );
      }
    }
    return specs;
  }

  private syncWatches(): void {
    if (this.closed) return;
    const desired = new Map<string, WatchedDirSpec>();
    for (const spec of this.collectSpecs()) {
      const abs = resolve(spec.dir);
      if (!existsSync(abs)) continue;
      desired.set(`${spec.scope}:${abs}:${spec.fixedResource ?? spec.configRoot ?? ""}`, { ...spec, dir: abs });
    }

    for (const [key, watcher] of this.watchers.entries()) {
      if (!desired.has(key)) {
        watcher.close();
        this.watchers.delete(key);
      }
    }

    for (const [key, spec] of desired.entries()) {
      if (this.watchers.has(key)) continue;
      const onChange = (name?: string) => {
        if (!spec.fixedResource && name && CONFIG_DIRECTORY_RE.test(name)) this.syncWatches();
        const resource = classifyConfigFilename(name, spec.fixedResource);
        if (!resource) return;
        if (spec.configRoot === "project" && resource !== "context") return;
        if (spec.configRoot === "compat" && resource !== "skills" && resource !== "agents") return;
        if (spec.scope === "global" && resource === "mcp") {
          // macOS may deliver the initial setup write after the watcher subscribes.
          const signature = this.mcpSignature();
          if (signature === this.globalMcpSignature) return;
          this.globalMcpSignature = signature;
        }
        this.scheduleEmit(spec.scope, resource);
      };
      if (process.platform === "win32" && spec.scope === "project") {
        this.watchers.set(key, watchWindowsProjectConfig(spec, onChange));
        continue;
      }
      try {
        const watcher = watch(spec.dir, { persistent: false, recursive: spec.fixedResource === "skills" }, (_eventType, filename) => {
          onChange(typeof filename === "string" ? filename : filename ? String(filename) : undefined);
        });
        watcher.on("error", () => {
          watcher.close();
          this.watchers.delete(key);
        });
        this.watchers.set(key, watcher);
      } catch {
        // Ignore directories that cannot be watched in restricted sandboxes
      }
    }
  }

  private scheduleEmit(scope: ConfigScope, resource: string): void {
    if (this.closed || this.isSuppressed(resource)) return;
    const key = `${scope}:${resource}`;
    const existing = this.debounceTimers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      if (this.closed || this.isSuppressed(resource)) return;
      this.onChange({ scope, resource });
    }, this.debounceMs);
    timer.unref();
    this.debounceTimers.set(key, timer);
  }

  close(): void {
    this.closed = true;
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore close errors
      }
    }
    this.watchers.clear();
  }
}
