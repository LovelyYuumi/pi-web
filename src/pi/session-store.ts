import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { stripPiImageDimensionNotes } from "../server/turn-aggregator.js";
import type { HistoricalSessionMeta } from "../shared/types.js";

const READ_BUFFER_SIZE = 256 * 1024;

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

function summarizeSessionFile(filePath: string): Omit<HistoricalSessionMeta, "isActiveInWeb"> | null {
  if (!existsSync(filePath)) return null;
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  let header: { id: string; timestamp?: string; cwd?: string } | null = null;
  let sessionName: string | undefined;
  let firstMessage = "";
  let messageCount = 0;

  const fd = openSync(filePath, "r");
  try {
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

      if (entry.type === "message" && entry.message && typeof entry.message === "object") {
        const msg = entry.message as Record<string, unknown>;
        const role = msg.role;
        if (role === "user" || role === "assistant") {
          messageCount++;
          if (role === "user" && !firstMessage) {
            const text = stripPiImageDimensionNotes(extractTextFromUserContent(msg.content))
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
  } finally {
    closeSync(fd);
  }

  if (!header) return null;
  const h = header as { id: string; timestamp?: string; cwd?: string };

  return {
    sessionId: h.id,
    filePath: resolve(filePath),
    fileName: basename(filePath),
    cwd: h.cwd || "",
    name: sessionName,
    firstMessage: firstMessage || "(无消息文本)",
    messageCount,
    createdAt: h.timestamp || stat.birthtime.toISOString(),
    modifiedAt: stat.mtime.toISOString()
  };
}

function isInsideDir(dir: string, candidateFile: string): boolean {
  const rel = relative(resolve(dir), resolve(candidateFile));
  return rel !== "" && !rel.startsWith("..") && !rel.includes(`..${sep}`) && !resolve(rel).startsWith(resolve(dir));
}

function pathsEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  return resolve(a) === resolve(b);
}

/**
 * List native Pi sessions belonging to `cwd` from `sessionDir`.
 * Read-only: uses documented Pi JSONL v1-v3 header & entry formats only.
 */
export function listProjectSessions(
  cwd: string,
  sessionDir: string,
  isCustomSharedDir = false
): Omit<HistoricalSessionMeta, "isActiveInWeb">[] {
  const resolvedDir = resolve(sessionDir);
  if (!existsSync(resolvedDir)) return [];

  let files: string[];
  try {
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
  isCustomSharedDir = false
): Omit<HistoricalSessionMeta, "isActiveInWeb"> | null {
  if (!sessionIdOrFile || sessionIdOrFile.includes("/") || sessionIdOrFile.includes("\\") || sessionIdOrFile.includes("..")) {
    return null;
  }

  const sessions = listProjectSessions(cwd, sessionDir, isCustomSharedDir);
  return (
    sessions.find((s) => s.sessionId === sessionIdOrFile || s.fileName === sessionIdOrFile) ?? null
  );
}
