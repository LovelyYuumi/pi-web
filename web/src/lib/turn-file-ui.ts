import type {
  SessionFileChangeSummary,
  SessionSnapshot,
  Turn,
  TurnFileChangeKind,
  TurnFileChangeSummary,
  TurnRevertFileOutcome,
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

export function turnFileRevertLabel(
  item: Pick<TurnFileChangeSummary, "source" | "revertible" | "reverted" | "external">
): { label: string; detail: string } | null {
  if (item.reverted) return null;
  if (item.external) return { label: "仅可审阅", detail: "项目外文件不在自动撤销范围内。" };
  if (item.revertible) return { label: "有撤销快照", detail: "执行撤销前仍需核对磁盘内容。" };
  if (item.source === "shell") return { label: "Shell 变更 · 仅可审阅", detail: "Shell 变更记录不支持自动撤销。" };
  return { label: "仅可审阅", detail: "该变更无法自动撤销。" };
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

export type AuthorizedFolderRef = { folderId?: string; path: string; name?: string };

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
        existing.item.source = item.source;
      }
    }
  });
  return [...byKey.values()]
    .sort((a, b) => b.order - a.order || a.item.path.localeCompare(b.item.path))
    .map((x) => x.item);
}

function conflictResult(err: unknown, turnId: string): TurnRevertResponse | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  // A conflict-only result is HTTP 409, but a busy 409 contains only an error message.
  const res = err.payload as Partial<TurnRevertResponse> | undefined;
  if (res?.turnId !== turnId || !Array.isArray(res.revertedPaths) || res.revertedPaths.length !== 0 ||
      !Array.isArray(res.conflicts) || res.conflicts.length === 0 || !Array.isArray(res.outcomes) ||
      !Array.isArray(res.fileChanges)) return null;
  return res as TurnRevertResponse;
}

export function formatTurnFileRevertResult(res: TurnRevertResponse): {
  message: string;
  level: "info" | "warning" | "error";
} {
  const describe = (items: TurnRevertFileOutcome[]) => items.map(({ path, message }) =>
    message ? uiText("{0}（{1}）", path, serverText(message)) : path
  ).join(", ");
  const skipped = res.outcomes.filter((item) => item.status === "skipped");
  const failed = res.outcomes.filter((item) => item.status === "error");
  const parts: string[] = [];
  if (res.revertedPaths.length) parts.push(uiText("已撤销 {0} 个文件：{1}", res.revertedPaths.length, res.revertedPaths.join(", ")));
  if (skipped.length) parts.push(uiText("已跳过 {0} 个文件：{1}", skipped.length, describe(skipped)));
  if (res.conflicts.length) parts.push(uiText("冲突保护拦截 {0} 个文件：{1}", res.conflicts.length, describe(res.conflicts)));
  if (failed.length) parts.push(uiText("未能撤销 {0} 个文件：{1}", failed.length, describe(failed)));
  return {
    message: parts.join(" · ") || uiText("没有可撤销的文件改动"),
    level: failed.length ? "error" : skipped.length || res.conflicts.length || !res.revertedPaths.length ? "warning" : "info"
  };
}

export async function executeTurnFileRevert(params: {
  sessionKey: string;
  turnId: string;
  path?: string;
  folderId?: string;
  relPath?: string;
  expectedEntryId?: string;
  onReverted?: (res: TurnRevertResponse) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}): Promise<TurnRevertResponse | null> {
  const { sessionKey, turnId, path, folderId, relPath, expectedEntryId, onReverted, onNotify } = params;
  let res: TurnRevertResponse | null;
  try {
    res = await revertTurnFiles(
      sessionKey,
      turnId,
      path,
      folderId && relPath ? { folderId, relPath } : undefined,
      expectedEntryId
    );
  } catch (err) {
    res = conflictResult(err, turnId);
    if (!res) {
      onNotify?.(
        err instanceof Error ? err.message : uiText("撤销文件失败"),
        err instanceof ApiError && err.status === 409 ? "warning" : "error"
      );
      return null;
    }
  }
  if (res.revertedPaths.length > 0) onReverted?.(res);
  const { message, level } = formatTurnFileRevertResult(res);
  onNotify?.(message, level);
  return res;
}
