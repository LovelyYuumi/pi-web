import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, type BigIntStats } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { compactSkillPrompt } from "../shared/prompt-invocations.js";
import { stripPiImageDimensionNotes } from "../server/turn-aggregator.js";
import type { HistoricalSessionMeta, SessionLocation } from "../shared/types.js";
import { PROJECT_SCOPE_CUSTOM_TYPE } from "../../extensions/project-session-scope.mjs";

const READ_BUFFER_SIZE = 256 * 1024;
const MAX_CACHED_SUMMARIES = 4096;
type SessionFileSummary = Omit<HistoricalSessionMeta, "isActiveInWeb">;

// Cache parsed file metadata only. Project ownership and live status are resolved on each request.
const summaries = new Map<string, { stat: BigIntStats; summary: SessionFileSummary }>();
export { PROJECT_SCOPE_CUSTOM_TYPE };

function extractTextFromUserContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (item && typeof item === "object" && (item as Record<string, unknown>).type === "text") {
        const text = (item as Record<string, unknown>).text;
        if (typeof text === "string" && text.trim()) {
          parts.push(text);
        }
      }
    }
    return parts.join(" ");
  }
  return "";
}

function sameFileRevision(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function summarizeSessionFile(filePath: string): SessionFileSummary | null {
  let observed: BigIntStats | undefined;
  try {
    observed = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
  } catch {
    return null;
  }
  if (!observed?.isFile()) {
    summaries.delete(filePath);
    return null;
  }

  const cached = summaries.get(filePath);
  if (cached) {
    summaries.delete(filePath);
    if (sameFileRevision(cached.stat, observed)) {
      summaries.set(filePath, cached);
      return { ...cached.summary };
    }
  }

  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  let stat: BigIntStats;
  let stable = false;

  let header: { id: string; timestamp?: string; cwd?: string } | null = null;
  let sessionName: string | undefined;
  let sessionProjectId: string | undefined;
  let firstMessage = "";
  let messageCount = 0;

  try {
    stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.dev !== observed.dev || stat.ino !== observed.ino) return null;
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.allocUnsafe(READ_BUFFER_SIZE);
    let pending = "";

    const processLine = (rawLine: string) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;
      let entry: Record<string, unknown>;
      try {
        entry = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (!header) {
        if (entry.type === "session" && typeof entry.id === "string") {
          header = {
            id: entry.id,
            timestamp: typeof entry.timestamp === "string" ? entry.timestamp : undefined,
            cwd: typeof entry.cwd === "string" ? entry.cwd : ""
          };
        }
        return;
      }

      if (entry.type === "session_info") {
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        sessionName = name || undefined;
        return;
      }

      if (
        entry.type === "custom" &&
        entry.customType === PROJECT_SCOPE_CUSTOM_TYPE &&
        entry.data &&
        typeof entry.data === "object"
      ) {
        const pid = (entry.data as Record<string, unknown>).projectId;
        if (typeof pid === "string" && pid.trim()) {
          sessionProjectId = pid.trim();
        }
        return;
      }

      if (entry.type === "message" && entry.message && typeof entry.message === "object") {
        const msg = entry.message as Record<string, unknown>;
        const role = msg.role;
        if (role === "user" || role === "assistant") {
          messageCount++;
          if (role === "user" && !firstMessage) {
            const text = compactSkillPrompt(stripPiImageDimensionNotes(extractTextFromUserContent(msg.content)))
              .replace(/\s+/g, " ")
              .trim();
            if (text) {
              firstMessage = text.length > 140 ? `${text.slice(0, 140)}…` : text;
            }
          }
        }
      }
    };

    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      const text = decoder.write(buffer.subarray(0, bytesRead));
      let start = 0;
      let idx = text.indexOf("\n", start);
      while (idx !== -1) {
        processLine(pending + text.slice(start, idx));
        pending = "";
        start = idx + 1;
        idx = text.indexOf("\n", start);
      }
      pending += text.slice(start);
    }
    const tail = pending + decoder.end();
    if (tail) processLine(tail);
    stable = sameFileRevision(stat, fstatSync(fd, { bigint: true }));
  } finally {
    closeSync(fd);
  }

  if (!header) return null;
  const h = header as { id: string; timestamp?: string; cwd?: string };

  const summary: SessionFileSummary = {
    sessionId: h.id,
    filePath: resolve(filePath),
    fileName: basename(filePath),
    cwd: h.cwd || "",
    ...(sessionProjectId ? { projectId: sessionProjectId } : {}),
    name: sessionName,
    firstMessage: firstMessage || "(无消息文本)",
    messageCount,
    createdAt: h.timestamp || stat.birthtime.toISOString(),
    modifiedAt: stat.mtime.toISOString()
  };
  if (stable) {
    if (summaries.size >= MAX_CACHED_SUMMARIES) summaries.delete(summaries.keys().next().value!);
    summaries.set(filePath, { stat, summary });
  }
  return { ...summary };
}

export function sessionLocationPath(root: string, location: SessionLocation): string {
  return location === "active" ? resolve(root) : join(resolve(root), location === "archive" ? ".pi-studio-archive" : ".pi-studio-trash");
}

function sessionLocationDir(root: string, location: SessionLocation): string {
  const directory = sessionLocationPath(root, location);
  if (location === "active") return directory;
  const info = lstatSync(directory, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error("会话存放目录不可用。");
  return directory;
}

export function moveSessionFile(root: string, filename: string, from: SessionLocation, to: SessionLocation | "purge"): void {
  if (basename(filename) !== filename || !filename.endsWith(".jsonl")) throw new Error("无效的会话文件。");
  const source = join(sessionLocationDir(root, from), filename);
  if (!lstatSync(source).isFile()) throw new Error("找不到可操作的会话文件。");
  if (to === "purge") {
    unlinkSync(source);
    summaries.delete(source);
    return;
  }
  const directory = sessionLocationDir(root, to);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const destination = join(directory, filename);
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error("目标位置已有同名会话。");
  renameSync(source, destination);
  summaries.delete(source);
  summaries.delete(destination);
}

function isInsideDir(dir: string, candidateFile: string): boolean {
  const rel = relative(resolve(dir), resolve(candidateFile));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function pathsEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (resolve(a) === resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/**
 * List native Pi sessions belonging to `cwd` from `sessionDir`.
 * Read-only: uses documented Pi JSONL v1-v3 header & entry formats only.
 */
export function listProjectSessions(
  cwd: string,
  sessionDir: string,
  isCustomSharedDir = false,
  location: SessionLocation = "active"
): Omit<HistoricalSessionMeta, "isActiveInWeb">[] {
  let resolvedDir: string;

  let files: string[];
  try {
    resolvedDir = sessionLocationDir(sessionDir, location);
    if (!existsSync(resolvedDir)) return [];
    files = readdirSync(resolvedDir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return [];
  }

  const results: Omit<HistoricalSessionMeta, "isActiveInWeb">[] = [];
  for (const file of files) {
    const fullPath = join(resolvedDir, file);
    if (!isInsideDir(resolvedDir, fullPath)) continue;
    const meta = summarizeSessionFile(fullPath);
    if (!meta) continue;
    if (isCustomSharedDir && meta.cwd && !pathsEqual(meta.cwd, cwd)) {
      continue;
    }
    results.push(meta);
  }

  results.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  return results;
}

/**
 * Resolve and authorize a session file by sessionId (or fileName) inside a project's sessionDir.
 * Prevents path traversal and cross-project session access.
 */
export function resolveAuthorizedSessionFile(
  cwd: string,
  sessionDir: string,
  sessionIdOrFile: string,
  isCustomSharedDir = false,
  location: SessionLocation = "active",
  fileName?: string
): Omit<HistoricalSessionMeta, "isActiveInWeb"> | null {
  if (!sessionIdOrFile || sessionIdOrFile.includes("/") || sessionIdOrFile.includes("\\") || sessionIdOrFile.includes("..")) {
    return null;
  }

  const sessions = listProjectSessions(cwd, sessionDir, isCustomSharedDir, location);
  return sessions.find(fileName === undefined
    ? (s) => s.sessionId === sessionIdOrFile || s.fileName === sessionIdOrFile
    : (s) => s.sessionId === sessionIdOrFile && s.fileName === fileName) ?? null;
}
