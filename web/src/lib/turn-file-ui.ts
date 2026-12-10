import type {
  SessionFileChangeSummary,
  SessionSnapshot,
  Turn,
  TurnFileChangeKind,
  TurnFileChangeSummary,
  TurnRevertResponse
} from "@shared/types";
import { isGeneratedImagePath } from "@shared/generated-images";
import { toolPath, workspaceFile, workspacePathKey, workspaceRelative } from "@shared/workspace-path";
import { ApiError, revertTurnFiles } from "./api";
import { serverText, uiText } from "./i18n";

export function turnFileStatusBadge(
  kind: TurnFileChangeKind,
  reverted?: boolean
): { label: "已创建" | "已编辑" | "已删除" | "已撤销"; cls: string } {
  if (reverted) return { label: "已撤销", cls: "is-reverted" };
  if (kind === "created") return { label: "已创建", cls: "is-created" };
  if (kind === "deleted") return { label: "已删除", cls: "is-deleted" };
  return { label: "已编辑", cls: "is-edited" };
}

export function splitDisplayPath(displayPath: string): { fileName: string; dirPath: string } {
  const normalized = displayPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return { fileName: normalized, dirPath: "" };
  return {
    fileName: normalized.slice(idx + 1) || normalized,
    dirPath: normalized.slice(0, idx)
  };
}

export function fileTypeTag(filePath: string): { label: string; tone: string } {
  const { fileName } = splitDisplayPath(filePath);
  const dot = fileName.lastIndexOf(".");
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return { label: "TS", tone: "tone-ts" };
    case "tsx":
      return { label: "TSX", tone: "tone-tsx" };
    case "js":
    case "mjs":
    case "cjs":
      return { label: "JS", tone: "tone-js" };
    case "jsx":
      return { label: "JSX", tone: "tone-js" };
    case "css":
    case "scss":
    case "less":
      return { label: "CSS", tone: "tone-css" };
    case "md":
    case "mdx":
      return { label: "MD", tone: "tone-md" };
    case "json":
    case "jsonc":
      return { label: "{}", tone: "tone-json" };
    case "html":
    case "htm":
      return { label: "HTM", tone: "tone-md" };
    case "sh":
    case "zsh":
    case "bash":
      return { label: "SH", tone: "tone-code" };
    case "py":
      return { label: "PY", tone: "tone-ts" };
    case "rs":
      return { label: "RS", tone: "tone-json" };
    case "go":
      return { label: "GO", tone: "tone-tsx" };
    case "yml":
    case "yaml":
      return { label: "YML", tone: "tone-code" };
    case "txt":
    case "log":
      return { label: "TXT", tone: "tone-code" };
    case "png":
      return { label: "PNG", tone: "tone-md" };
    case "jpg":
    case "jpeg":
      return { label: "JPG", tone: "tone-md" };
    case "webp":
      return { label: "WEBP", tone: "tone-md" };
    case "gif":
      return { label: "GIF", tone: "tone-md" };
    case "svg":
      return { label: "SVG", tone: "tone-md" };
    default:
      return { label: ext ? ext.slice(0, 3).toUpperCase() : "FILE", tone: "tone-code" };
  }
}

export type AuthorizedFolderRef = { folderId?: string; path: string };

export function normalizeLegacyTurnChanges(
  turn: Turn,
  cwd: string,
  folders?: ReadonlyArray<AuthorizedFolderRef>
): TurnFileChangeSummary[] {
  const files = new Map<string, TurnFileChangeSummary>();
  for (const call of turn.toolCalls) {
    if (!call.fileChange || !call.filePath || call.status !== "completed" || call.isError) continue;
    const absPath = toolPath(cwd, call.fileChange.groupPath ?? call.filePath);
    const key = workspacePathKey(absPath);
    const relInside = workspaceRelative(cwd, absPath);
    const wf = folders && folders.length > 0 ? workspaceFile({ folders: [...folders] }, cwd, absPath) : undefined;
    const isExternal =
      !wf &&
      relInside === undefined &&
      (absPath === "~" || absPath.startsWith("~/") || /^(?:\/|[A-Za-z]:\/)/.test(absPath));
    const existing = files.get(key) ?? {
      path: relInside ?? absPath,
      ...(wf?.folder.folderId ? { folderId: wf.folder.folderId } : {}),
      ...(wf?.relPath ? { relPath: wf.relPath } : {}),
      kind: call.toolName === "write" ? ("created" as const) : ("edited" as const),
      source: call.toolName === "write" ? ("write" as const) : ("edit" as const),
      added: 0,
      removed: 0,
      statsUnavailable: false,
      revertible: false,
      reverted: false,
      ...(isExternal ? { external: true } : {})
    };
    if (call.fileChange.lines) {
      if (call.toolName === "write") {
        existing.added = call.fileChange.lines.added;
        existing.removed = 0;
      } else {
        existing.added += call.fileChange.lines.added;
        existing.removed += call.fileChange.lines.removed;
      }
    } else if (existing.added === 0 && existing.removed === 0) {
      existing.statsUnavailable = true;
    }
    files.set(key, existing);
  }
  return [...files.values()];
}

export function isGeneratedImageChange(item: Pick<TurnFileChangeSummary, "path" | "relPath">): boolean {
  if (item.relPath && isGeneratedImagePath(item.relPath.replace(/\\/g, "/"))) return true;
  return isGeneratedImagePath(item.path.replace(/\\/g, "/"));
}

export function getTurnDisplayFileChanges(
  turn: Turn,
  cwd: string,
  folders?: ReadonlyArray<AuthorizedFolderRef>
): TurnFileChangeSummary[] {
  if (turn.fileChanges !== undefined) return turn.fileChanges;
  return normalizeLegacyTurnChanges(turn, cwd, folders);
}

/**
 * Returns turn file changes together with any generated image artifacts (`.pi-studio-images/...`)
 * for display in `TurnFiles`, deduplicated against tracked changes so images appear as created files
 * without entering code-diff review or revert flows.
 */
export function getTurnDisplayFileChangesWithImages(
  turn: Turn,
  cwd: string,
  folders?: ReadonlyArray<AuthorizedFolderRef>
): TurnFileChangeSummary[] {
  const base = getTurnDisplayFileChanges(turn, cwd, folders);
  const generated = turn.generatedImages;
  if (!generated || generated.length === 0) return base;

  const seenKeys = new Set<string>();
  for (const item of base) {
    seenKeys.add(workspacePathKey(toolPath(cwd, item.path)));
    if (item.relPath) seenKeys.add(workspacePathKey(toolPath(cwd, item.relPath)));
  }

  const extras: TurnFileChangeSummary[] = [];
  for (const imgPath of generated) {
    const absPath = toolPath(cwd, imgPath);
    const key = workspacePathKey(absPath);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const wf = folders && folders.length > 0 ? workspaceFile({ folders: [...folders] }, cwd, absPath) : undefined;
    extras.push({
      path: imgPath,
      ...(wf?.folder.folderId ? { folderId: wf.folder.folderId } : {}),
      ...(wf?.relPath ? { relPath: wf.relPath } : {}),
      kind: "created",
      source: "write",
      added: 0,
      removed: 0,
      statsUnavailable: true,
      isBinary: true,
      revertible: false,
      reverted: false
    });
  }

  return extras.length > 0 ? [...base, ...extras] : base;
}

export function summarizeChangeTotals(items: ReadonlyArray<TurnFileChangeSummary>): {
  totalAdded: number;
  totalRemoved: number;
  hasStats: boolean;
  activeCount: number;
} {
  let totalAdded = 0;
  let totalRemoved = 0;
  let hasStats = false;
  let activeCount = 0;
  for (const item of items) {
    if (item.reverted) continue;
    activeCount++;
    if (!item.statsUnavailable && !item.isBinary && !item.tooLarge) {
      totalAdded += item.added;
      totalRemoved += item.removed;
      hasStats = true;
    }
  }
  return { totalAdded, totalRemoved, hasStats, activeCount };
}

export function deriveSessionFileChanges(
  snapshot: SessionSnapshot,
  folders?: ReadonlyArray<AuthorizedFolderRef>
): SessionFileChangeSummary[] {
  if (snapshot.sessionFileChanges !== undefined) {
    return snapshot.sessionFileChanges;
  }
  const byKey = new Map<string, { order: number; item: SessionFileChangeSummary; seenTurns: Set<string> }>();
  snapshot.turns.forEach((turn, idx) => {
    const items = getTurnDisplayFileChanges(turn, snapshot.cwd, folders);
    for (const item of items) {
      if (item.reverted) continue;
      const key = item.folderId && item.relPath
        ? `${item.folderId}:${workspacePathKey(item.relPath)}`
        : workspacePathKey(toolPath(snapshot.cwd, item.path));
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          order: idx,
          seenTurns: new Set([turn.id]),
          item: {
            ...item,
            latestTurnId: turn.id,
            turnCount: 1
          }
        });
      } else {
        existing.order = idx;
        existing.item.latestTurnId = turn.id;
        existing.seenTurns.add(turn.id);
        existing.item.turnCount = existing.seenTurns.size;
        existing.item.added += item.added;
        existing.item.removed += item.removed;
        existing.item.revertible = item.revertible;
      }
    }
  });
  return [...byKey.values()]
    .sort((a, b) => b.order - a.order || a.item.path.localeCompare(b.item.path))
    .map((x) => x.item);
}

export async function executeTurnFileRevert(params: {
  sessionKey: string;
  turnId: string;
  path?: string;
  folderId?: string;
  relPath?: string;
  onReverted?: (res: TurnRevertResponse) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}): Promise<TurnRevertResponse | null> {
  const { sessionKey, turnId, path, folderId, relPath, onReverted, onNotify } = params;
  try {
    const res = await revertTurnFiles(
      sessionKey,
      turnId,
      path,
      folderId && relPath ? { folderId, relPath } : undefined
    );
    if (res.revertedPaths.length > 0) {
      onReverted?.(res);
      onNotify?.(
        path
          ? uiText("已撤销对 {0} 的修改", path)
          : uiText("已撤销本轮 {0} 个文件的修改", res.revertedPaths.length),
        "info"
      );
    }
    if (res.conflicts.length > 0) {
      const names = res.conflicts.map((c) => c.path).join("、");
      onNotify?.(
        uiText("冲突保护已拦截撤销（文件在本轮后已被修改）：{0}", names),
        "warning"
      );
    } else if (res.revertedPaths.length === 0) {
      const msg = res.outcomes[0]?.message;
      onNotify?.(msg ? serverText(msg) : uiText("没有可撤销的文件改动"), "warning");
    }
    return res;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      onNotify?.(err.message, "warning");
    } else {
      onNotify?.(err instanceof Error ? err.message : uiText("撤销文件失败"), "error");
    }
    return null;
  }
}
