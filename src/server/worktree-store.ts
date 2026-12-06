import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { canonicalRealpath, pathsEqual } from "../platform/paths.js";
import type { WorktreeRecord, WorktreeStatus } from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";

interface PersistedWorktreesFile {
  version: 1;
  worktrees: WorktreeRecord[];
}

function isValidStatus(v: unknown): v is WorktreeStatus {
  return v === "active" || v === "orphan" || v === "merged" || v === "removed";
}

function canonicalOrResolved(p: string): string {
  try {
    return existsSync(p) ? canonicalRealpath(p) : resolve(p);
  } catch {
    return resolve(p);
  }
}

export class WorktreeStore {
  private readonly filePath?: string;
  private readonly records = new Map<string, WorktreeRecord>();

  constructor(filePath?: string) {
    this.filePath = filePath;
    if (filePath) {
      this.loadFromDisk(filePath);
    }
  }

  private loadFromDisk(filePath: string): void {
    if (!existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedWorktreesFile>;
      if (!Array.isArray(parsed.worktrees)) return;
      for (const raw of parsed.worktrees) {
        if (!raw || typeof raw !== "object") continue;
        if (
          typeof raw.worktreeId !== "string" ||
          typeof raw.projectId !== "string" ||
          typeof raw.sourceFolderId !== "string" ||
          typeof raw.sourceRepoRoot !== "string" ||
          typeof raw.worktreePath !== "string" ||
          typeof raw.branchName !== "string" ||
          typeof raw.baseBranch !== "string" ||
          typeof raw.baseCommit !== "string"
        ) {
          continue;
        }
        const status: WorktreeStatus = isValidStatus(raw.status) ? raw.status : "active";
        if (status === "removed") continue;
        this.records.set(raw.worktreeId, {
          ...raw,
          authorizedRoot: typeof raw.authorizedRoot === "string" && raw.authorizedRoot ? raw.authorizedRoot : raw.worktreePath,
          status,
          createdAt: typeof raw.createdAt === "number" ? raw.createdAt : Date.now(),
          updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now()
        });
      }
    } catch {
      // Ignore corrupt store file gracefully
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    const payload: PersistedWorktreesFile = {
      version: 1,
      worktrees: Array.from(this.records.values()).sort((a, b) => b.createdAt - a.createdAt)
    };
    writeAtomicSecure(this.filePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  list(projectId?: string): WorktreeRecord[] {
    const all = Array.from(this.records.values()).filter((r) => r.status !== "removed");
    const filtered = projectId ? all.filter((r) => r.projectId === projectId) : all;
    return filtered.sort((a, b) => b.createdAt - a.createdAt);
  }

  get(worktreeId: string): WorktreeRecord | undefined {
    const rec = this.records.get(worktreeId);
    return rec && rec.status !== "removed" ? rec : undefined;
  }

  findByWorktreePath(targetPath: string): WorktreeRecord | undefined {
    const target = canonicalOrResolved(targetPath);
    for (const rec of this.records.values()) {
      if (rec.status === "removed") continue;
      if (pathsEqual(canonicalOrResolved(rec.worktreePath), target)) return rec;
    }
    return undefined;
  }

  findBySessionFile(sessionFile: string): WorktreeRecord | undefined {
    const target = canonicalOrResolved(sessionFile);
    for (const rec of this.records.values()) {
      if (rec.status === "removed" || !rec.nativeSessionFile) continue;
      if (pathsEqual(canonicalOrResolved(rec.nativeSessionFile), target)) return rec;
    }
    return undefined;
  }

  upsert(record: WorktreeRecord): WorktreeRecord {
    const next: WorktreeRecord = {
      ...record,
      authorizedRoot: record.worktreePath,
      updatedAt: Date.now()
    };
    this.records.set(next.worktreeId, next);
    this.persist();
    return next;
  }

  remove(worktreeId: string): boolean {
    const existed = this.records.delete(worktreeId);
    if (existed) this.persist();
    return existed;
  }

  /**
   * Scans persisted records and `<state-dir>/worktrees/<projectId>/<worktreeId>` on startup.
   * Marks missing or untracked worktree folders as `orphan` WITHOUT auto-deleting anything.
   */
  scanOrphans(worktreesBaseDir?: string): { orphanCount: number } {
    let changed = false;
    let orphanCount = 0;

    for (const rec of this.records.values()) {
      if (rec.status === "removed") continue;
      if (!existsSync(rec.worktreePath)) {
        if (rec.status !== "orphan") {
          rec.status = "orphan";
          rec.updatedAt = Date.now();
          changed = true;
        }
        orphanCount += 1;
      } else if (rec.status === "orphan") {
        orphanCount += 1;
      }
    }

    const baseDir = worktreesBaseDir ?? (this.filePath ? join(dirname(this.filePath), "worktrees") : undefined);
    if (baseDir && existsSync(baseDir)) {
      try {
        for (const projEntry of readdirSync(baseDir, { withFileTypes: true })) {
          if (!projEntry.isDirectory()) continue;
          const projectId = projEntry.name;
          const projDir = join(baseDir, projectId);
          for (const wtEntry of readdirSync(projDir, { withFileTypes: true })) {
            if (!wtEntry.isDirectory()) continue;
            const worktreeId = wtEntry.name;
            const wtPath = join(projDir, worktreeId);
            if (!this.records.has(worktreeId) && !this.findByWorktreePath(wtPath)) {
              const now = Date.now();
              this.records.set(worktreeId, {
                worktreeId,
                projectId,
                sourceFolderId: "",
                sourceRepoRoot: "",
                worktreePath: wtPath,
                branchName: `orphan/${worktreeId}`,
                baseBranch: "",
                baseCommit: "",
                authorizedRoot: wtPath,
                status: "orphan",
                createdAt: now,
                updatedAt: now
              });
              changed = true;
              orphanCount += 1;
            }
          }
        }
      } catch {
        // Non-fatal scan error
      }
    }

    if (changed) {
      this.persist();
    }
    return { orphanCount };
  }
}
