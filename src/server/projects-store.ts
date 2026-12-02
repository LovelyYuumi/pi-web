import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { ProjectFolder, RegisteredProject } from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";

export interface PersistedFolderRecord {
  folderId: string;
  path: string;
  name: string;
  addedAt: number;
}

export interface PersistedProjectRecord {
  projectId: string;
  name: string;
  defaultFolderId: string;
  folders: PersistedFolderRecord[];
  addedAt: number;
  lastOpenedAt: number;
}

interface PersistedProjectsFile {
  version: 1;
  projects: PersistedProjectRecord[];
}

/**
 * Load persisted projects from disk, skipping invalid or missing directories cleanly.
 */
export function loadPersistedProjects(filePath: string): PersistedProjectRecord[] {
  if (!existsSync(filePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const rawList = (parsed as { projects?: unknown }).projects;
  if (!Array.isArray(rawList)) return [];

  const result: PersistedProjectRecord[] = [];
  const seenProjects = new Set<string>();

  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Partial<PersistedProjectRecord>;
    if (typeof rec.projectId !== "string" || !/^[a-f0-9]+$/.test(rec.projectId)) continue;
    if (seenProjects.has(rec.projectId)) continue;
    if (!Array.isArray(rec.folders) || rec.folders.length === 0) continue;

    const validFolders: PersistedFolderRecord[] = [];
    const seenPaths = new Set<string>();
    for (const f of rec.folders) {
      if (!f || typeof f !== "object") continue;
      const folder = f as Partial<PersistedFolderRecord>;
      if (typeof folder.path !== "string" || typeof folder.folderId !== "string") continue;
      try {
        const resolved = resolve(folder.path);
        if (!existsSync(resolved) || !statSync(resolved).isDirectory()) continue;
        const canonical = realpathSync(resolved);
        if (seenPaths.has(canonical)) continue;
        seenPaths.add(canonical);
        validFolders.push({
          folderId: folder.folderId,
          path: canonical,
          name: typeof folder.name === "string" && folder.name.trim() ? folder.name.trim() : basename(canonical) || canonical,
          addedAt: typeof folder.addedAt === "number" ? folder.addedAt : Date.now()
        });
      } catch {
        // Ignore deleted or inaccessible folder
      }
    }

    if (validFolders.length === 0) continue;
    seenProjects.add(rec.projectId);

    const defaultFolder =
      validFolders.find((f) => f.folderId === rec.defaultFolderId) ?? validFolders[0]!;

    result.push({
      projectId: rec.projectId,
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : defaultFolder.name,
      defaultFolderId: defaultFolder.folderId,
      folders: validFolders,
      addedAt: typeof rec.addedAt === "number" ? rec.addedAt : Date.now(),
      lastOpenedAt: typeof rec.lastOpenedAt === "number" ? rec.lastOpenedAt : Date.now()
    });
  }

  return result;
}

export function savePersistedProjects(filePath: string, projects: RegisteredProject[]): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const payload: PersistedProjectsFile = {
    version: 1,
    projects: projects.map((p) => ({
      projectId: p.projectId,
      name: p.name,
      defaultFolderId: p.defaultFolderId,
      folders: p.folders.map((f: ProjectFolder) => ({
        folderId: f.folderId,
        path: f.path,
        name: f.name,
        addedAt: f.addedAt
      })),
      addedAt: p.addedAt,
      lastOpenedAt: p.lastOpenedAt
    }))
  };
  writeAtomicSecure(filePath, JSON.stringify(payload, null, 2) + "\n");
}
