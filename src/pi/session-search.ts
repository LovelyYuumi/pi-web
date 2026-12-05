import { constants, type BigIntStats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { HistoricalSessionMeta, SessionTextMatch } from "../shared/types.js";
import { PROJECT_SCOPE_CUSTOM_TYPE } from "../../extensions/project-session-scope.mjs";
import { extractDisplayedUserText, extractTextContent } from "../server/turn-aggregator.js";

interface SearchMessage {
  role: "user" | "assistant";
  text: string;
  userTimestamp?: number;
  userOrdinal: number;
}

interface CachedFile {
  stat: BigIntStats;
  sessionId: string;
  projectId?: string;
  messages: SearchMessage[];
  bytes: number;
}

const cache = new Map<string, CachedFile>();
// While the user refines a query, a known miss also rules out any longer phrase containing it.
const misses = new Map<string, Pick<CachedFile, "stat" | "sessionId" | "projectId"> & { terms: string[] }>();
const MAX_BYTES = 32 * 1024 * 1024;
let cachedBytes = 0;

function sameRevision(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.size === b.size;
}

async function readMessages(meta: HistoricalSessionMeta, observed: BigIntStats, signal: AbortSignal): Promise<SearchMessage[] | undefined> {
  const cached = cache.get(meta.filePath);
  if (cached) {
    cache.delete(meta.filePath);
    if (cached.sessionId === meta.sessionId && cached.projectId === meta.projectId && sameRevision(observed, cached.stat)) {
      cache.set(meta.filePath, cached);
      return cached.messages;
    }
    cachedBytes -= cached.bytes;
  }
  const handle = await open(meta.filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || !sameRevision(observed, stat)) return;
    const nodes: { parent: number; text: string; role?: SearchMessage["role"]; timestamp?: number }[] = [];
    const byId = new Map<string, number>();
    let verified = false;
    let projectId: string | undefined;
    for await (const line of handle.readLines({ autoClose: false, signal })) {
      signal.throwIfAborted();
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!entry || typeof entry !== "object") continue;
      if (!verified) {
        if (entry.type !== "session" || entry.id !== meta.sessionId || (entry.cwd && entry.cwd !== meta.cwd)) return;
        verified = true;
        continue;
      }
      if (entry.type === "custom" && entry.customType === PROJECT_SCOPE_CUSTOM_TYPE && typeof entry.data?.projectId === "string" && entry.data.projectId.trim())
        projectId = entry.data.projectId.trim();
      const parent = entry.parentId === null ? -1 : typeof entry.parentId === "string" ? byId.get(entry.parentId) ?? -1 : nodes.length - 1;
      const message = entry.type === "message" ? entry.message : undefined;
      const role = message?.role === "user" || message?.role === "assistant" ? message.role as SearchMessage["role"] : undefined;
      const text = role === "user" ? extractDisplayedUserText(message.content)
        : role === "assistant" ? extractTextContent(message.content, "") : "";
      if (typeof entry.id === "string") byId.set(entry.id, nodes.length);
      nodes.push({ parent, role, text, timestamp: message?.timestamp });
    }
    if (!verified || projectId !== meta.projectId || !sameRevision(stat, await handle.stat({ bigint: true }))) return;
    const branch: number[] = [];
    for (let index = nodes.length - 1; index >= 0; index = nodes[index]!.parent) branch.push(index);
    const messages: SearchMessage[] = [];
    let userTimestamp: number | undefined;
    let userOrdinal = -1;
    let bytes = 0;
    for (const index of branch.reverse()) {
      const node = nodes[index]!;
      if (node.role === "user") {
        userTimestamp = typeof node.timestamp === "number" ? node.timestamp : undefined;
        userOrdinal++;
      }
      if (!node.role || !node.text || userOrdinal < 0) continue;
      messages.push({ role: node.role, text: node.text, userTimestamp, userOrdinal });
      bytes += 2 * node.text.length + 96;
    }
    if (bytes <= MAX_BYTES) {
      const concurrent = cache.get(meta.filePath);
      if (concurrent) { cachedBytes -= concurrent.bytes; cache.delete(meta.filePath); }
      cache.set(meta.filePath, { stat, projectId, sessionId: meta.sessionId, messages, bytes });
      cachedBytes += bytes;
      while (cachedBytes > MAX_BYTES || cache.size > 1024) {
        const oldest = cache.entries().next().value!;
        cache.delete(oldest[0]);
        cachedBytes -= oldest[1].bytes;
      }
    }
    return messages;
  } finally { await handle.close(); }
}

/** Candidate sessions come exclusively from the project-scoped native library. */
export async function searchSessionText(sessions: HistoricalSessionMeta[], query: string, signal: AbortSignal) {
  const needle = query.trim().toLowerCase();
  const matches: SessionTextMatch[] = [];
  if (!needle) return { matches, truncated: false };
  for (const session of sessions) {
    signal.throwIfAborted();
    let revision: BigIntStats;
    let messages: SearchMessage[] | undefined;
    let terms: string[] = [];
    try {
      revision = await lstat(session.filePath, { bigint: true });
      if (!revision.isFile()) continue;
      const previous = misses.get(session.filePath);
      if (previous && previous.sessionId === session.sessionId && previous.projectId === session.projectId && sameRevision(revision, previous.stat)) {
        terms = previous.terms;
        if (terms.some(term => needle.includes(term))) continue;
      }
      messages = await readMessages(session, revision, signal);
    } catch { signal.throwIfAborted(); continue; } // The CLI can move or delete a file mid-search.
    if (!messages) continue;
    const before = matches.length;
    for (const message of messages) {
      const index = message.text.toLowerCase().indexOf(needle);
      if (index < 0) continue;
      if (matches.length === 40) return { matches, truncated: true };
      matches.push({
        filePath: session.filePath, fileName: session.fileName, folderId: session.folderId, sessionId: session.sessionId,
        userTimestamp: message.userTimestamp, userOrdinal: message.userOrdinal, role: message.role,
        excerpt: message.text.slice(Math.max(0, index - 32), index + needle.length + 72).trim()
      });
    }
    if (matches.length === before) {
      misses.delete(session.filePath);
      misses.set(session.filePath, { stat: revision, sessionId: session.sessionId, projectId: session.projectId,
        terms: [...terms.filter(term => !term.includes(needle)).slice(-5), needle] });
      if (misses.size > 4096) misses.delete(misses.keys().next().value!);
    }
  }
  return { matches, truncated: false };
}
