import { lstatSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { SessionLocation } from "../shared/types.js";

export interface SessionWatchTarget {
  directory: string;
  projectId: string;
  location: SessionLocation;
}

interface WatchRule {
  target: SessionWatchTarget;
  child?: string;
}

interface WatchSpec {
  identity: string;
  rules: WatchRule[];
}

const NOTIFY_INTERVAL_MS = 150;
const MISSING_ROOT_CHECK_MS = 500;

function directoryIdentity(directory: string, followSymlinks: boolean): string | undefined {
  try {
    const readStat = followSymlinks ? statSync : lstatSync;
    const stat = readStat(directory, { bigint: true, throwIfNoEntry: false });
    return stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : undefined;
  } catch {
    return undefined;
  }
}

function sameName(a: string, b: string): boolean {
  return a === b || (process.platform === "win32" && a.toLowerCase() === b.toLowerCase());
}

/** Watch hints only. Session availability and ownership are checked again by the library reader. */
export class SessionLibraryWatcher {
  private targets: readonly SessionWatchTarget[] = [];
  private watches = new Map<string, WatchSpec & { handle: FSWatcher }>();
  private pending = new Map<string, Set<SessionLocation>>();
  private timer?: NodeJS.Timeout;
  private missingRoots = new Set<string>();
  private missingRootTimer?: NodeJS.Timeout;

  constructor(
    private readonly onChange: (projectId: string, locations: SessionLocation[]) => void,
    private readonly isStreamingFile: (file: string) => boolean
  ) {}

  sync(targets: readonly SessionWatchTarget[] = this.targets): void {
    this.targets = targets;
    const desired = new Map<string, WatchSpec>();
    const missingRoots = new Set<string>();
    for (const target of targets) {
      let directory = target.directory;
      let child: string | undefined;
      while (true) {
        const identity = directoryIdentity(directory, Boolean(child) || target.location === "active");
        if (identity) {
          const spec = desired.get(directory) ?? { identity, rules: [] };
          spec.rules.push({ target, child });
          desired.set(directory, spec);
          if (child) break;
        } else if (!child && target.location === "active") {
          missingRoots.add(directory);
        }
        // Watch the parent for directory creation/replacement. Missing archive and session
        // directories can appear for the first time while the browser is already connected.
        const parent = dirname(directory);
        if (parent === directory) break;
        child = basename(directory);
        directory = parent;
      }
    }

    for (const target of targets) {
      if (this.missingRoots.has(target.directory) && !missingRoots.has(target.directory)) this.queueChange(target);
    }
    this.missingRoots = missingRoots;
    if (missingRoots.size && !this.missingRootTimer) {
      // The first CLI session can create multiple directory levels before the parent watch starts delivering events.
      this.missingRootTimer = setInterval(() => {
        if ([...this.missingRoots].some((directory) => directoryIdentity(directory, true))) this.sync();
      }, MISSING_ROOT_CHECK_MS);
      this.missingRootTimer.unref();
    } else if (!missingRoots.size && this.missingRootTimer) {
      clearInterval(this.missingRootTimer);
      this.missingRootTimer = undefined;
    }

    for (const [directory, current] of this.watches) {
      if (desired.get(directory)?.identity === current.identity) continue;
      current.handle.close();
      this.watches.delete(directory);
    }
    for (const [directory, spec] of desired) {
      const current = this.watches.get(directory);
      if (current) {
        current.rules = spec.rules;
        continue;
      }
      try {
        const handle = watch(directory, { persistent: false }, (event, filename) => {
          const active = this.watches.get(directory);
          if (active?.handle !== handle) return;
          this.handleEvent(directory, active.rules, event, filename);
        });
        handle.on("error", () => {
          const active = this.watches.get(directory);
          if (active?.handle !== handle) return;
          handle.close();
          this.watches.delete(directory);
          for (const { target } of active.rules) this.queueChange(target);
          this.sync();
        });
        this.watches.set(directory, { ...spec, handle });
      } catch {
        // The session list is still read on demand when a filesystem cannot be watched.
      }
    }
  }

  private handleEvent(directory: string, rules: WatchRule[], event: string, filename: string | null): void {
    let syncWatches = !filename;
    for (const { target, child } of rules) {
      if (!filename || (child && sameName(filename, child))) {
        syncWatches = true;
        this.queueChange(target, true);
      } else if (!child && filename.endsWith(".jsonl")) {
        // Streaming Web runtimes already refresh the listing when the turn finishes.
        if (event !== "change" || !this.isStreamingFile(join(directory, filename))) this.queueChange(target, event === "rename");
      }
    }
    if (syncWatches) this.sync();
  }

  private queueChange({ projectId, location }: SessionWatchTarget, membershipChanged = false): void {
    const locations = this.pending.get(projectId) ?? new Set<SessionLocation>();
    locations.add(location);
    // A move into or out of the archive can arrive from only that side of the rename.
    if (membershipChanged && location !== "active") locations.add("active");
    this.pending.set(projectId, locations);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const [projectId, changed] of this.pending) this.onChange(projectId, [...changed]);
      this.pending.clear();
    }, NOTIFY_INTERVAL_MS);
    this.timer.unref();
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.missingRootTimer) clearInterval(this.missingRootTimer);
    this.missingRootTimer = undefined;
    this.missingRoots.clear();
    this.pending.clear();
    for (const { handle } of this.watches.values()) handle.close();
    this.watches.clear();
    this.targets = [];
  }
}
